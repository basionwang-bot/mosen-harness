import type {
  AssistantMessage,
  Message,
  Model,
  ToolResultMessage,
  Usage,
} from "@earendil-works/pi-ai";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import { describe, expect, it } from "vitest";
import type { LoopEvent, LoopMetrics, LoopStreamFn, LoopTool } from "./index.js";
import {
  ContextOptimizer,
  createReadToolOutputTool,
  InMemoryToolOutputStore,
  MosenAgentLoop,
  repairArgumentsAgainstSchema,
  ThrashingGuard,
} from "./index.js";

const TEST_MODEL: Model<any> = {
  id: "harness-v2-fixture",
  name: "Harness V2 Fixture",
  api: "openai-completions",
  provider: "fixture",
  baseUrl: "http://127.0.0.1",
  reasoning: false,
  input: ["text"],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 128_000,
  maxTokens: 4_096,
};

const ZERO_USAGE: Usage = {
  input: 100,
  output: 40,
  cacheRead: 20,
  cacheWrite: 0,
  totalTokens: 140,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

function makeAssistant(
  content: AssistantMessage["content"],
  stopReason: AssistantMessage["stopReason"] = "stop",
): AssistantMessage {
  return {
    role: "assistant",
    content,
    api: TEST_MODEL.api,
    provider: TEST_MODEL.provider,
    model: TEST_MODEL.id,
    usage: ZERO_USAGE,
    stopReason,
    timestamp: Date.now(),
  };
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe("Mosen Harness v2 optimizations & invariants", () => {
  it("runs speculative read-only tools mid-stream on toolcall_end, overlaps wall time, and preserves canonical event order", async () => {
    const timeline: string[] = [];
    let toolInvocations = 0;
    let speculativeStartMs = 0;
    let assistantEndMs = 0;

    const readTool: LoopTool<{ ok: boolean }> = {
      name: "fetch_doc",
      label: "fetch_doc",
      description: "Read-only document fetch",
      readOnly: true,
      idempotent: true,
      speculativeSafe: true,
      parameters: {
        type: "object",
        properties: { id: { type: "string" } },
        required: ["id"],
      } as never,
      execute: async (_callId, params, _signal, onUpdate) => {
        toolInvocations += 1;
        speculativeStartMs = performance.now();
        timeline.push("tool_body_start");
        onUpdate?.({ content: [{ type: "text", text: "halfway" }], details: { ok: false } });
        await delay(90);
        timeline.push("tool_body_end");
        return {
          content: [{ type: "text", text: `doc:${String(params.id)}` }],
          details: { ok: true },
        };
      },
    };

    let turn = 0;
    const streamFn: LoopStreamFn = () => {
      turn += 1;
      const stream = createAssistantMessageEventStream();
      if (turn === 1) {
        const call = {
          type: "toolCall" as const,
          id: "call_spec_1",
          name: "fetch_doc",
          arguments: { id: "alpha" },
        };
        const partial = makeAssistant([call], "toolUse");
        queueMicrotask(async () => {
          stream.push({ type: "start", partial: makeAssistant([], "toolUse") });
          stream.push({ type: "toolcall_start", contentIndex: 0, partial });
          stream.push({ type: "toolcall_end", contentIndex: 0, toolCall: call, partial });
          // Simulate model continuing to stream explanation text for 110ms AFTER toolcall_end.
          await delay(110);
          const finalMsg = makeAssistant(
            [call, { type: "text", text: "Checking doc alpha..." }],
            "toolUse",
          );
          stream.push({ type: "done", reason: "toolUse", message: finalMsg });
          stream.end(finalMsg);
        });
      } else {
        const doneMsg = makeAssistant([{ type: "text", text: "All done with doc:alpha." }], "stop");
        queueMicrotask(() => {
          stream.push({ type: "start", partial: doneMsg });
          stream.push({ type: "done", reason: "stop", message: doneMsg });
          stream.end(doneMsg);
        });
      }
      return stream;
    };

    let capturedMetrics: LoopMetrics | undefined;
    const events: LoopEvent[] = [];
    const loop = new MosenAgentLoop({
      streamFn,
      onMetrics: (m) => {
        capturedMetrics = m;
      },
      initialState: {
        systemPrompt: "Test",
        model: TEST_MODEL,
        tools: [readTool],
        messages: [],
      },
    });
    loop.subscribe((ev) => {
      events.push(ev);
      if (ev.type === "message_end" && ev.message.role === "assistant" && turn === 1) {
        assistantEndMs = performance.now();
        timeline.push("assistant_message_end");
      } else if (ev.type === "tool_execution_start") {
        timeline.push("event_tool_start");
      } else if (ev.type === "tool_execution_update") {
        timeline.push("event_tool_update");
      } else if (ev.type === "tool_execution_end") {
        timeline.push("event_tool_end");
      }
    });

    await loop.prompt("Fetch alpha.");

    // Tool executed ONCE, started BEFORE assistant message ended, and finished BEFORE or right at message_end!
    expect(toolInvocations).toBe(1);
    expect(speculativeStartMs).toBeLessThan(assistantEndMs);
    expect(timeline.indexOf("tool_body_start")).toBeLessThan(
      timeline.indexOf("assistant_message_end"),
    );
    // Visible loop event order remained 100% canonical!
    expect(timeline.indexOf("assistant_message_end")).toBeLessThan(
      timeline.indexOf("event_tool_start"),
    );
    expect(timeline.indexOf("event_tool_start")).toBeLessThan(
      timeline.indexOf("event_tool_update"),
    );
    expect(timeline.indexOf("event_tool_update")).toBeLessThan(timeline.indexOf("event_tool_end"));

    expect(capturedMetrics?.tools.speculativeStarted).toBe(1);
    expect(capturedMetrics?.tools.speculativeReused).toBe(1);
    expect(capturedMetrics?.tools.speculativeDiscarded).toBe(0);
    expect(capturedMetrics?.overlapMs ?? 0).toBeGreaterThanOrEqual(50);
  });

  it("aborts and discards in-flight speculative tools on abort, provider error, and stopReason=length", async () => {
    for (const failureMode of ["abort", "error", "length"] as const) {
      let abortedObserved = false;
      const tool: LoopTool = {
        name: "slow_read",
        label: "slow_read",
        description: "Slow read",
        readOnly: true,
        idempotent: true,
        speculativeSafe: true,
        parameters: { type: "object", properties: {} } as never,
        execute: async (_id, _args, signal) => {
          await new Promise<void>((resolve) => {
            const t = setTimeout(resolve, 400);
            signal?.addEventListener(
              "abort",
              () => {
                abortedObserved = true;
                clearTimeout(t);
                resolve();
              },
              { once: true },
            );
          });
          return { content: [{ type: "text", text: "never" }], details: {} };
        },
      };

      let calls = 0;
      const streamFn: LoopStreamFn = (_m, _ctx, opts) => {
        calls += 1;
        const stream = createAssistantMessageEventStream();
        if (calls === 1) {
          const call = {
            type: "toolCall" as const,
            id: `call_${failureMode}`,
            name: "slow_read",
            arguments: {},
          };
          const partial = makeAssistant([call], "toolUse");
          queueMicrotask(async () => {
            stream.push({ type: "start", partial: makeAssistant([], "toolUse") });
            stream.push({ type: "toolcall_end", contentIndex: 0, toolCall: call, partial });
            await delay(25);
            if (failureMode === "abort") {
              loop.abort();
              await delay(10);
              const msg = makeAssistant([call], "aborted");
              stream.push({ type: "error", reason: "aborted", error: msg });
              stream.end(msg);
            } else if (failureMode === "error") {
              const msg = { ...makeAssistant([call], "error"), errorMessage: "stream exploded" };
              stream.push({ type: "error", reason: "error", error: msg });
              stream.end(msg);
            } else {
              const msg = makeAssistant([call], "length");
              stream.push({ type: "done", reason: "length", message: msg });
              stream.end(msg);
            }
          });
        } else {
          // Turn 2 after length truncated tool result
          const doneMsg = makeAssistant(
            [{ type: "text", text: "Recovered after length." }],
            "stop",
          );
          queueMicrotask(() => {
            stream.push({ type: "start", partial: doneMsg });
            stream.push({ type: "done", reason: "stop", message: doneMsg });
            stream.end(doneMsg);
          });
        }
        void opts;
        return stream;
      };

      const seenToolStarts: string[] = [];
      const loop = new MosenAgentLoop({
        streamFn,
        initialState: { systemPrompt: "Test", model: TEST_MODEL, tools: [tool], messages: [] },
      });
      loop.subscribe((ev) => {
        if (ev.type === "tool_execution_start") seenToolStarts.push(ev.toolCallId);
      });

      await loop.prompt(`Trigger ${failureMode}`);
      expect(abortedObserved).toBe(true);
      if (failureMode === "length") {
        const toolResults = loop.state.messages.filter(
          (m): m is ToolResultMessage => m.role === "toolResult",
        );
        expect(toolResults).toHaveLength(1);
        expect(toolResults[0]?.isError).toBe(true);
        expect(JSON.stringify(toolResults[0]?.content)).toContain("output token limit");
      } else {
        expect(seenToolStarts).toHaveLength(0);
      }
      expect(loop.lastMetrics?.tools.speculativeDiscarded ?? 0).toBeGreaterThanOrEqual(1);
    }
  });

  it("enforces sequential barrier: speculates call 1 before sequential call 2, never speculates call 2 or 3", async () => {
    const order: string[] = [];
    const readTool: LoopTool = {
      name: "r1",
      label: "r1",
      description: "Read 1",
      readOnly: true,
      idempotent: true,
      speculativeSafe: true,
      parameters: { type: "object", properties: {} } as never,
      execute: async (id) => {
        order.push(`exec:${id}`);
        await delay(30);
        return { content: [{ type: "text", text: `ok:${id}` }], details: {} };
      },
    };
    const seqTool: LoopTool = {
      name: "w_seq",
      label: "w_seq",
      description: "Sequential write",
      executionMode: "sequential",
      parameters: { type: "object", properties: {} } as never,
      execute: async (id) => {
        order.push(`exec:${id}`);
        return { content: [{ type: "text", text: "written" }], details: {} };
      },
    };

    let turn = 0;
    const streamFn: LoopStreamFn = () => {
      turn += 1;
      const stream = createAssistantMessageEventStream();
      if (turn === 1) {
        const c1 = { type: "toolCall" as const, id: "c1", name: "r1", arguments: {} };
        const c2 = { type: "toolCall" as const, id: "c2", name: "w_seq", arguments: {} };
        const c3 = { type: "toolCall" as const, id: "c3", name: "r1", arguments: {} };
        const finalMsg = makeAssistant([c1, c2, c3], "toolUse");
        queueMicrotask(async () => {
          stream.push({ type: "start", partial: makeAssistant([], "toolUse") });
          stream.push({ type: "toolcall_end", contentIndex: 0, toolCall: c1, partial: finalMsg });
          stream.push({ type: "toolcall_end", contentIndex: 1, toolCall: c2, partial: finalMsg });
          stream.push({ type: "toolcall_end", contentIndex: 2, toolCall: c3, partial: finalMsg });
          await delay(50);
          order.push("stream_done");
          stream.push({ type: "done", reason: "toolUse", message: finalMsg });
          stream.end(finalMsg);
        });
      } else {
        const doneMsg = makeAssistant([{ type: "text", text: "Done." }], "stop");
        queueMicrotask(() => {
          stream.push({ type: "start", partial: doneMsg });
          stream.push({ type: "done", reason: "stop", message: doneMsg });
          stream.end(doneMsg);
        });
      }
      return stream;
    };

    const loop = new MosenAgentLoop({
      streamFn,
      initialState: {
        systemPrompt: "Test",
        model: TEST_MODEL,
        tools: [readTool, seqTool],
        messages: [],
      },
    });
    await loop.prompt("Run 3 calls.");

    // c1 ran BEFORE stream_done; c2 & c3 ran strictly AFTER stream_done in exact order!
    expect(order).toEqual(["exec:c1", "stream_done", "exec:c2", "exec:c3"]);
    expect(loop.lastMetrics?.tools.speculativeStarted).toBe(1);
    expect(loop.lastMetrics?.tools.speculativeReused).toBe(1);
  });

  it("lazily repairs malformed tool arguments against JSON Schema without breaking valid calls or ambiguous collisions", () => {
    const schema = {
      type: "object",
      additionalProperties: false,
      properties: {
        maxItems: { type: "integer" },
        includeArchived: { type: "boolean" },
        tags: { type: "array", items: { type: "string" } },
        mode: { type: "string", enum: ["fast", "accurate"] },
      },
      required: ["maxItems", "includeArchived", "tags", "mode"],
    };

    const repaired = repairArgumentsAgainstSchema(
      schema,
      {
        max_items: "25",
        include_archived: "TRUE",
        tags: '["alpha","beta"]',
        mode: "  FAST ",
        extraNoise: "drop-me",
      },
      { stripUnknownProperties: true },
    );

    expect(repaired.changed).toBe(true);
    expect(repaired.repaired).toEqual({
      maxItems: 25,
      includeArchived: true,
      tags: ["alpha", "beta"],
      mode: "fast",
    });
    expect(repaired.kinds).toContain("key_case_map");
    expect(repaired.kinds).toContain("integer_from_string");
    expect(repaired.kinds).toContain("boolean_from_string");
    expect(repaired.kinds).toContain("json_parse_container");
    expect(repaired.kinds).toContain("enum_normalize");
    expect(repaired.kinds).toContain("strip_unknown_property");

    // Ambiguous collision: both fooBar and foo_bar declared -> must NOT remap arbitrarily.
    const ambiguous = repairArgumentsAgainstSchema(
      {
        type: "object",
        properties: { fooBar: { type: "string" }, foo_bar: { type: "string" } },
      },
      { "foo-bar": "x" },
    );
    expect(ambiguous.changed).toBe(false);
  });

  it("transparently micro-retries transient network errors on read-only tools without extra LLM turns, and never retries write tools", async () => {
    let readAttempts = 0;
    let writeAttempts = 0;

    const flakyRead: LoopTool = {
      name: "flaky_read",
      label: "flaky_read",
      description: "Flaky read",
      readOnly: true,
      idempotent: true,
      retry: { maxRetries: 2, delaysMs: [10, 20] },
      parameters: { type: "object", properties: {} } as never,
      execute: async () => {
        readAttempts += 1;
        if (readAttempts === 1) {
          const err = new Error("connect ETIMEDOUT") as Error & { code?: string };
          err.code = "ETIMEDOUT";
          throw err;
        }
        if (readAttempts === 2) {
          const err = new Error("Service Unavailable") as Error & { status?: number };
          err.status = 503;
          throw err;
        }
        return { content: [{ type: "text", text: "healthy" }], details: { ok: true } };
      },
    };

    const flakyWrite: LoopTool = {
      name: "flaky_write",
      label: "flaky_write",
      description: "Non-idempotent write",
      readOnly: false,
      parameters: { type: "object", properties: {} } as never,
      execute: async () => {
        writeAttempts += 1;
        const err = new Error("socket hang up");
        throw err;
      },
    };

    let turns = 0;
    const streamFn: LoopStreamFn = () => {
      turns += 1;
      const stream = createAssistantMessageEventStream();
      const msg =
        turns === 1
          ? makeAssistant(
              [
                { type: "toolCall", id: "r_1", name: "flaky_read", arguments: {} },
                { type: "toolCall", id: "w_1", name: "flaky_write", arguments: {} },
              ],
              "toolUse",
            )
          : makeAssistant([{ type: "text", text: "Finished." }], "stop");
      queueMicrotask(() => {
        stream.push({ type: "start", partial: msg });
        stream.push({ type: "done", reason: turns === 1 ? "toolUse" : "stop", message: msg });
        stream.end(msg);
      });
      return stream;
    };

    let starts = 0;
    const loop = new MosenAgentLoop({
      streamFn,
      initialState: {
        systemPrompt: "Test",
        model: TEST_MODEL,
        tools: [flakyRead, flakyWrite],
        messages: [],
      },
    });
    loop.subscribe((ev) => {
      if (ev.type === "tool_execution_start") starts += 1;
    });

    await loop.prompt("Test retry");

    expect(turns).toBe(2);
    expect(starts).toBe(2); // Single logical start per call!
    expect(readAttempts).toBe(3); // Initial + 2 micro-retries -> succeeded!
    expect(writeAttempts).toBe(1); // Write tool NEVER retried!
    expect(loop.lastMetrics?.tools.retries).toBe(2);

    const results = loop.state.messages.filter(
      (m): m is ToolResultMessage => m.role === "toolResult",
    );
    expect(results.find((r) => r.toolCallId === "r_1")?.isError).toBe(false);
    expect(results.find((r) => r.toolCallId === "w_1")?.isError).toBe(true);
  });

  it("detects repeat thrashing, injects recovery guidance on strike 1, and cleanly stops with stopReason=thrashing on strike 2", async () => {
    const brokenTool: LoopTool = {
      name: "bad_query",
      label: "bad_query",
      description: "Always fails",
      parameters: { type: "object", properties: { q: { type: "string" } } } as never,
      execute: async () => {
        throw new Error("Syntax error in query");
      },
    };

    const seenMessagesPerTurn: number[] = [];
    let llmCalls = 0;
    const streamFn: LoopStreamFn = (_m, ctx) => {
      llmCalls += 1;
      seenMessagesPerTurn.push(ctx.messages.length);
      const stream = createAssistantMessageEventStream();
      const msg = makeAssistant(
        [
          {
            type: "toolCall",
            id: `c_${llmCalls}`,
            name: "bad_query",
            arguments: { q: "SELECT *" },
          },
        ],
        "toolUse",
      );
      queueMicrotask(() => {
        stream.push({ type: "start", partial: msg });
        stream.push({ type: "done", reason: "toolUse", message: msg });
        stream.end(msg);
      });
      return stream;
    };

    const loop = new MosenAgentLoop({
      streamFn,
      thrashing: { repeatThreshold: 2, maxStrikes: 2 },
      initialState: {
        systemPrompt: "Test",
        model: TEST_MODEL,
        tools: [brokenTool],
        messages: [],
      },
    });

    await loop.prompt("Run query.");

    // Turn 1 fails (count 1) -> Turn 2 fails (count 2, strike 1 -> nudge injected) -> Turn 3 fails (count 3, strike 2 -> stopReason=thrashing!)
    expect(llmCalls).toBe(3);
    expect(loop.stopReason).toBe("thrashing");
    expect(loop.lastMetrics?.reliability.thrashingNudges).toBe(1);
    expect(loop.lastMetrics?.reliability.thrashingBreaks).toBe(1);
    const hasNudge = loop.state.messages.some(
      (m) =>
        m.role === "user" && JSON.stringify(m.content).includes("Repeated tool failure detected"),
    );
    expect(hasNudge).toBe(true);

    // Also verify A-B-A-B oscillation detection directly on ThrashingGuard.
    const guard = new ThrashingGuard({ repeatThreshold: 5, errorStreakThreshold: 10 });
    await guard.recordTurn([{ toolName: "toolA", args: { x: 1 }, isError: true }], 1);
    await guard.recordTurn([{ toolName: "toolB", args: { y: 2 }, isError: true }], 2);
    await guard.recordTurn([{ toolName: "toolA", args: { x: 1 }, isError: true }], 3);
    const osc = await guard.recordTurn([{ toolName: "toolB", args: { y: 2 }, isError: true }], 4);
    expect(osc.triggered).toBe(true);
    expect(osc.event?.kind).toBe("oscillation");
  });

  it("projects spilled outputs and stride-masked old tool turns without mutating canonical transcript, and serves slices via read_tool_output", async () => {
    const store = new InMemoryToolOutputStore();
    const optimizer = new ContextOptimizer({
      keepRecentToolTurns: 1,
      maskStrideTurns: 2,
      maskStrideChars: 2_000,
      maxInlineToolOutputChars: 3_000,
      headChars: 400,
      diagnosticChars: 400,
      tailChars: 400,
      store,
    });

    const bigLog = [
      "HEADER: service boot ok",
      "x".repeat(2_000),
      "ERROR: connection pool exhausted on shard-7",
      "y".repeat(2_000),
      "FOOTER: exited with code 1",
    ].join("\n");

    const makeToolTurn = (idx: number, payload: string): Message[] => [
      makeAssistant(
        [{ type: "toolCall", id: `tc_${idx}`, name: "read_logs", arguments: {} }],
        "toolUse",
      ),
      {
        role: "toolResult",
        toolCallId: `tc_${idx}`,
        toolName: "read_logs",
        content: [{ type: "text", text: payload }],
        details: {},
        isError: false,
        timestamp: 1_000 + idx,
      },
    ];

    const canonical: Message[] = [
      { role: "system", content: "You are a debugger.", timestamp: 1 },
      { role: "user", content: [{ type: "text", text: "Check logs" }], timestamp: 2 },
      ...makeToolTurn(1, bigLog),
      ...makeToolTurn(2, bigLog),
      ...makeToolTurn(3, "recent small output"),
    ];

    const proj1 = await optimizer.project(canonical);
    // Canonical transcript remained 100% untouched!
    const canonicalFirstTool = canonical.find(
      (m): m is ToolResultMessage => m.role === "toolResult" && m.toolCallId === "tc_1",
    );
    expect(canonicalFirstTool?.content[0]).toEqual({ type: "text", text: bigLog });

    // Older turns (tc_1 & tc_2) were masked; watermark advanced cleanly.
    expect(proj1.maskedToolResults).toBe(2);
    expect(proj1.maskedChars).toBeGreaterThan(5_000);
    expect(proj1.outputRefs.length).toBe(2);

    // Calling project again with 1 more turn (stride=2 not elapsed) keeps watermark & prefixHash identical!
    const canonicalPlus1 = [...canonical, ...makeToolTurn(4, bigLog)];
    const proj2 = await optimizer.project(canonicalPlus1);
    expect(proj2.watermark).toBe(proj1.watermark);
    expect(proj2.prefixHash).toBe(proj1.prefixHash);
    // Turn 4 (newest, > maxInlineToolOutputChars) was spilled with diagnostic line preserved!
    expect(proj2.spilledOutputs).toBe(1);
    const spilledMsg = proj2.messages.find(
      (m): m is ToolResultMessage => m.role === "toolResult" && m.toolCallId === "tc_4",
    );
    const spilledText = spilledMsg?.content[0]?.type === "text" ? spilledMsg.content[0].text : "";
    expect(spilledText).toContain("ERROR: connection pool exhausted on shard-7");
    expect(spilledText).toContain("read_tool_output");

    // Verify companion CLI tool `createReadToolOutputTool(store)` reads exact slices!
    const readerTool = createReadToolOutputTool(store);
    const sliceRes = await readerTool.execute("r_slice", {
      ref: proj1.outputRefs[0]!,
      offset: 0,
      limit: 60,
    });
    expect(sliceRes.isError).not.toBe(true);
    expect(sliceRes.content[0]?.type === "text" ? sliceRes.content[0].text : "").toContain(
      "HEADER: service boot ok",
    );

    const missingRes = await readerTool.execute("r_miss", { ref: "out_does_not_exist" });
    expect(missingRes.isError).toBe(true);
  });

  it("aborts a hung non-cooperative speculative tool immediately without blocking or leaking", async () => {
    const hungTool: LoopTool = {
      name: "hung_read",
      label: "hung_read",
      description: "Never resolves and ignores AbortSignal",
      readOnly: true,
      idempotent: true,
      speculativeSafe: true,
      parameters: { type: "object", properties: {} } as never,
      execute: () => new Promise(() => undefined),
    };

    const streamFn: LoopStreamFn = (_m, _ctx, opts) => {
      const stream = createAssistantMessageEventStream();
      if (opts?.signal?.aborted) {
        const abortedMsg = makeAssistant([{ type: "text", text: "" }], "aborted");
        queueMicrotask(() => {
          stream.push({ type: "error", reason: "aborted", error: abortedMsg });
          stream.end(abortedMsg);
        });
        return stream;
      }
      const call = { type: "toolCall" as const, id: "call_hung", name: "hung_read", arguments: {} };
      const partial = makeAssistant([call], "toolUse");
      queueMicrotask(async () => {
        stream.push({ type: "start", partial: makeAssistant([], "toolUse") });
        stream.push({ type: "toolcall_end", contentIndex: 0, toolCall: call, partial });
        await delay(20);
        stream.push({ type: "done", reason: "toolUse", message: partial });
        stream.end(partial);
        // Trigger parent abort shortly after commit starts awaiting the hung tool.
        await delay(25);
        loop.abort();
      });
      return stream;
    };

    const loop = new MosenAgentLoop({
      streamFn,
      initialState: { systemPrompt: "Test", model: TEST_MODEL, tools: [hungTool], messages: [] },
    });

    const t0 = performance.now();
    await loop.prompt("Call hung read.");
    const elapsed = performance.now() - t0;
    expect(elapsed).toBeLessThan(300);
  });

  it("blocks prototype pollution in schema repair, avoids false thrashing on parallel siblings, and enforces scoped output store + watermark rebase", async () => {
    // 1. Prototype pollution guard
    const malicious = JSON.parse('{"__proto__":{"polluted":true},"max_items":"7"}');
    const repaired = repairArgumentsAgainstSchema(
      { type: "object", properties: { maxItems: { type: "integer" } } },
      malicious,
    );
    expect(repaired.changed).toBe(true);
    expect((repaired.repaired as Record<string, unknown>).maxItems).toBe(7);
    expect((repaired.repaired as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.getPrototypeOf(repaired.repaired)).toBe(Object.prototype);

    // 2. Parallel siblings in one turn must NOT self-trigger repeat thrashing, and clean turn resets strikes
    const guard = new ThrashingGuard({
      repeatThreshold: 2,
      errorStreakThreshold: 2,
      maxStrikes: 2,
    });
    const sameTurn = await guard.recordTurn(
      [
        { toolName: "read", args: { id: 1 }, isError: true },
        { toolName: "read", args: { id: 1 }, isError: true },
        { toolName: "read", args: { id: 1 }, isError: true },
      ],
      1,
    );
    expect(sameTurn.triggered).toBe(false);
    const turn2 = await guard.recordTurn([{ toolName: "read", args: { id: 1 }, isError: true }], 2);
    expect(turn2.triggered).toBe(true);
    expect(turn2.decision?.action).toBe("nudge");
    // Clean turn resets strikes so a later isolated failure doesn't immediately stop
    await guard.recordTurn([{ toolName: "read", args: { id: 2 }, isError: false }], 3);
    const turn4 = await guard.recordTurn([{ toolName: "read", args: { id: 3 }, isError: true }], 4);
    expect(turn4.triggered).toBe(false);

    // 3. ContextOptimizer: NaN fallback, non-append watermark reset, multimodal order preservation, run-scoped store
    const sharedStore = new InMemoryToolOutputStore({ maxEntries: 4 });
    const optA = new ContextOptimizer(
      {
        keepRecentToolTurns: 1,
        maskStrideTurns: Number.NaN,
        maskStrideChars: Number.NaN,
        maxInlineToolOutputChars: 1_000,
        headChars: 200,
        diagnosticChars: 200,
        tailChars: 200,
        store: sharedStore,
      },
      "scope-A",
    );
    const multimodalMsg: ToolResultMessage = {
      role: "toolResult",
      toolCallId: "mm_1",
      toolName: "snap",
      content: [
        { type: "image", data: "AAAA", mimeType: "image/png" },
        { type: "text", text: "Z".repeat(2_000) },
      ],
      details: {},
      isError: false,
      timestamp: 100,
    };
    const proj = await optA.project([
      { role: "system", content: "sys", timestamp: 1 },
      { role: "user", content: [{ type: "text", text: "go" }], timestamp: 2 },
      makeAssistant([{ type: "toolCall", id: "mm_1", name: "snap", arguments: {} }], "toolUse"),
      multimodalMsg,
    ]);
    expect(proj.spilledOutputs).toBe(1);
    const projectedTool = proj.messages[3] as ToolResultMessage;
    // Image must stay at index 0 (in-place text replacement, not reordered!)
    expect(projectedTool.content[0]?.type).toBe("image");
    expect(projectedTool.content[1]?.type).toBe("text");
    // Scope isolation: scope-B cannot read scope-A's output ref!
    const refId = proj.outputRefs[0]!;
    expect(sharedStore.get(refId, { scopeId: "scope-A" })).toBeDefined();
    expect(sharedStore.get(refId, { scopeId: "scope-B" })).toBeUndefined();

    // 4. JSON-escaped `\n` logs still preserve diagnostic lines in BOTH spilled excerpts AND masked stubs!
    const jsonLogPayload = JSON.stringify({
      shard: 3,
      log: `${"INFO ok\n".repeat(400)}ERROR [shard-3] FATAL ERR_POOL_EXHAUSTED_SHARD_3\n${"INFO ok\n".repeat(400)}`,
    });
    const optJson = new ContextOptimizer(
      {
        keepRecentToolTurns: 1,
        maskStrideTurns: 1,
        maskStrideChars: 2_000,
        maxInlineToolOutputChars: 2_500,
        headChars: 400,
        diagnosticChars: 400,
        tailChars: 400,
      },
      "scope-json",
    );
    const jsonProj = await optJson.project([
      { role: "system", content: "sys", timestamp: 1 },
      { role: "user", content: [{ type: "text", text: "go" }], timestamp: 2 },
      makeAssistant([{ type: "toolCall", id: "j1", name: "log", arguments: {} }], "toolUse"),
      {
        role: "toolResult",
        toolCallId: "j1",
        toolName: "log",
        content: [{ type: "text", text: jsonLogPayload }],
        details: {},
        isError: false,
        timestamp: 3,
      },
      makeAssistant([{ type: "toolCall", id: "j2", name: "log", arguments: {} }], "toolUse"),
      {
        role: "toolResult",
        toolCallId: "j2",
        toolName: "log",
        content: [{ type: "text", text: jsonLogPayload }],
        details: {},
        isError: false,
        timestamp: 4,
      },
    ]);
    const maskedFirst = jsonProj.messages[3] as ToolResultMessage;
    const spilledSecond = jsonProj.messages[5] as ToolResultMessage;
    expect(maskedFirst.content[0]?.type === "text" ? maskedFirst.content[0].text : "").toContain(
      "ERR_POOL_EXHAUSTED_SHARD_3",
    );
    expect(
      spilledSecond.content[0]?.type === "text" ? spilledSecond.content[0].text : "",
    ).toContain("ERR_POOL_EXHAUSTED_SHARD_3");
  });
});
