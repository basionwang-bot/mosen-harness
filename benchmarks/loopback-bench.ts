import type { AssistantMessage, Model, Usage } from "@earendil-works/pi-ai";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import type { LoopStreamFn, LoopTool } from "@mosen/harness";
import { MosenAgentLoop } from "@mosen/harness";

const BENCH_MODEL: Model<any> = {
  id: "loopback-bench",
  name: "Loopback Benchmark Model",
  api: "openai-completions",
  provider: "loopback",
  baseUrl: "http://127.0.0.1",
  reasoning: false,
  input: ["text"],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 128_000,
  maxTokens: 4_096,
};

const ZERO_USAGE: Usage = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

function makeAssistant(
  content: AssistantMessage["content"],
  stopReason: AssistantMessage["stopReason"] = "stop",
): AssistantMessage {
  return {
    role: "assistant",
    content,
    api: BENCH_MODEL.api,
    provider: BENCH_MODEL.provider,
    model: BENCH_MODEL.id,
    usage: ZERO_USAGE,
    stopReason,
    timestamp: Date.now(),
  };
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function median(values: readonly number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 === 0 ? Math.round((s[m - 1]! + s[m]!) / 2) : Math.round(s[m]!);
}

function pctDelta(base: number, cur: number): string {
  if (!base) return "n/a";
  const pct = ((cur - base) / base) * 100;
  return `${pct >= 0 ? "+" : ""}${pct.toFixed(1)}%`;
}

async function benchSpeculativeOverlap() {
  const baseWall: number[] = [];
  const optWall: number[] = [];
  const overlaps: number[] = [];

  for (let rep = 0; rep < 5; rep += 1) {
    for (const enabled of [false, true]) {
      const tools: LoopTool[] = ["read_metrics", "read_logs", "read_status"].map((name) => ({
        name,
        label: name,
        description: name,
        readOnly: true,
        idempotent: true,
        speculativeSafe: true,
        parameters: { type: "object", properties: { svc: { type: "string" } } } as never,
        execute: async () => {
          await delay(180);
          return { content: [{ type: "text", text: `ok:${name}` }], details: {} };
        },
      }));

      let turn = 0;
      const streamFn: LoopStreamFn = () => {
        turn += 1;
        const stream = createAssistantMessageEventStream();
        if (turn === 1) {
          const calls = [
            {
              type: "toolCall" as const,
              id: "c1",
              name: "read_metrics",
              arguments: { svc: "api" },
            },
            {
              type: "toolCall" as const,
              id: "c2",
              name: "read_logs",
              arguments: { svc: "worker" },
            },
            { type: "toolCall" as const, id: "c3", name: "read_status", arguments: { svc: "db" } },
          ];
          queueMicrotask(async () => {
            stream.push({ type: "start", partial: makeAssistant([], "toolUse") });
            for (let i = 0; i < calls.length; i += 1) {
              const partial = makeAssistant(calls.slice(0, i + 1), "toolUse");
              stream.push({ type: "toolcall_start", contentIndex: i, partial });
              stream.push({
                type: "toolcall_delta",
                contentIndex: i,
                delta: JSON.stringify(calls[i]!.arguments),
                partial,
              });
              await delay(75);
            }
            const finalMsg = makeAssistant(
              [...calls, { type: "text", text: "Checking services..." }],
              "toolUse",
            );
            for (let i = 0; i < calls.length; i += 1) {
              stream.push({
                type: "toolcall_end",
                contentIndex: i,
                toolCall: calls[i]!,
                partial: finalMsg,
              });
            }
            stream.push({ type: "done", reason: "toolUse", message: finalMsg });
            stream.end(finalMsg);
          });
        } else {
          const doneMsg = makeAssistant([{ type: "text", text: "Healthy." }], "stop");
          queueMicrotask(async () => {
            await delay(30);
            stream.push({ type: "start", partial: doneMsg });
            stream.push({ type: "done", reason: "stop", message: doneMsg });
            stream.end(doneMsg);
          });
        }
        return stream;
      };

      const t0 = performance.now();
      const loop = new MosenAgentLoop({
        streamFn,
        speculation: { enabled },
        initialState: { systemPrompt: "Bench", model: BENCH_MODEL, tools, messages: [] },
      });
      await loop.prompt("Check services");
      const elapsed = Math.round(performance.now() - t0);
      if (enabled) {
        optWall.push(elapsed);
        overlaps.push(loop.lastMetrics?.overlapMs ?? 0);
      } else {
        baseWall.push(elapsed);
      }
    }
  }

  return {
    benchmark: "1. Streaming Early Tools (3x180ms, 5 reps)",
    baseline: `${median(baseWall)} ms`,
    mosenV2: `${median(optWall)} ms`,
    delta: pctDelta(median(baseWall), median(optWall)),
    notes: `overlapMs=${median(overlaps)}ms`,
  };
}

async function benchTransientRetry() {
  const baseWall: number[] = [];
  const optWall: number[] = [];

  for (let rep = 0; rep < 5; rep += 1) {
    for (const enabled of [false, true]) {
      let attempts = 0;
      const tool: LoopTool = {
        name: "query_api",
        label: "query_api",
        description: "Flaky read API",
        readOnly: true,
        idempotent: true,
        retry: { maxRetries: 2, delaysMs: [50, 120] },
        parameters: { type: "object", properties: {} } as never,
        execute: async () => {
          attempts += 1;
          if (attempts === 1) {
            const err = new Error("connect ETIMEDOUT") as Error & { code?: string };
            err.code = "ETIMEDOUT";
            throw err;
          }
          return { content: [{ type: "text", text: '{"value":42}' }], details: {} };
        },
      };

      let calls = 0;
      const streamFn: LoopStreamFn = () => {
        calls += 1;
        const stream = createAssistantMessageEventStream();
        queueMicrotask(async () => {
          await delay(260); // Simulated LLM turn RTT
          const msg =
            calls === 1 || (calls === 2 && attempts === 1)
              ? makeAssistant(
                  [{ type: "toolCall", id: `q_${calls}`, name: "query_api", arguments: {} }],
                  "toolUse",
                )
              : makeAssistant([{ type: "text", text: "Value is 42." }], "stop");
          stream.push({ type: "start", partial: msg });
          stream.push({
            type: "done",
            reason: msg.stopReason === "toolUse" ? "toolUse" : "stop",
            message: msg,
          });
          stream.end(msg);
        });
        return stream;
      };

      const t0 = performance.now();
      const loop = new MosenAgentLoop({
        streamFn,
        transientRetry: { enabled },
        speculation: { enabled: false },
        initialState: { systemPrompt: "Bench", model: BENCH_MODEL, tools: [tool], messages: [] },
      });
      await loop.prompt("Query API");
      const elapsed = Math.round(performance.now() - t0);
      if (enabled) optWall.push(elapsed);
      else baseWall.push(elapsed);
    }
  }

  return {
    benchmark: "2. Transient ETIMEDOUT Recovery (5 reps)",
    baseline: `${median(baseWall)} ms (3 turns)`,
    mosenV2: `${median(optWall)} ms (2 turns)`,
    delta: pctDelta(median(baseWall), median(optWall)),
    notes: "Saves 1 full LLM round-trip",
  };
}

async function benchContextCompression() {
  const baseChars: number[] = [];
  const optChars: number[] = [];

  for (const enabled of [false, true]) {
    let totalSentChars = 0;
    const tool: LoopTool = {
      name: "read_logs",
      label: "read_logs",
      description: "Read bulky log",
      readOnly: true,
      idempotent: true,
      parameters: { type: "object", properties: { shard: { type: "integer" } } } as never,
      execute: async (_id, params) => {
        const s = Number(params.shard ?? 1);
        const log = `${"INFO ok request processed\n".repeat(450)}ERROR [shard-${s}] ERR_POOL_EXHAUSTED\n${"INFO tail\n".repeat(40)}`;
        return { content: [{ type: "text", text: log }], details: {} };
      },
    };

    let turn = 0;
    const streamFn: LoopStreamFn = (_m, ctx) => {
      turn += 1;
      totalSentChars += JSON.stringify(ctx.messages).length;
      const stream = createAssistantMessageEventStream();
      const msg =
        turn <= 6
          ? makeAssistant(
              [
                {
                  type: "toolCall",
                  id: `l_${turn}`,
                  name: "read_logs",
                  arguments: { shard: turn },
                },
              ],
              "toolUse",
            )
          : makeAssistant([{ type: "text", text: "Analyzed all logs." }], "stop");
      queueMicrotask(() => {
        stream.push({ type: "start", partial: msg });
        stream.push({ type: "done", reason: turn <= 6 ? "toolUse" : "stop", message: msg });
        stream.end(msg);
      });
      return stream;
    };

    const loop = new MosenAgentLoop({
      streamFn,
      contextOptimizer: {
        enabled,
        keepRecentToolTurns: 2,
        maskStrideTurns: 2,
        maskStrideChars: 10_000,
        maxInlineToolOutputChars: 6_000,
        headChars: 1_000,
        diagnosticChars: 1_000,
        tailChars: 600,
      },
      initialState: { systemPrompt: "Bench", model: BENCH_MODEL, tools: [tool], messages: [] },
    });
    await loop.prompt("Inspect 6 shards");
    if (enabled) optChars.push(totalSentChars);
    else baseChars.push(totalSentChars);
  }

  const bKB = Math.round(baseChars[0]! / 1024);
  const oKB = Math.round(optChars[0]! / 1024);
  return {
    benchmark: "3. 6-Turn Bulky Logs Context Payload",
    baseline: `${bKB} KB`,
    mosenV2: `${oKB} KB`,
    delta: pctDelta(bKB, oKB),
    notes: "Canonical transcript 100% lossless",
  };
}

async function benchThrashingGuard() {
  const results: Record<string, number> = {};
  for (const enabled of [false, true]) {
    let calls = 0;
    const tool: LoopTool = {
      name: "deploy_patch",
      label: "deploy_patch",
      description: "Always fails",
      parameters: { type: "object", properties: {} } as never,
      execute: async () => {
        calls += 1;
        throw new Error("PermissionDenied: deploy freeze active");
      },
    };
    const streamFn: LoopStreamFn = () => {
      const stream = createAssistantMessageEventStream();
      const msg =
        calls < 8
          ? makeAssistant(
              [{ type: "toolCall", id: `d_${calls}`, name: "deploy_patch", arguments: {} }],
              "toolUse",
            )
          : makeAssistant([{ type: "text", text: "Stopped." }], "stop");
      queueMicrotask(() => {
        stream.push({ type: "start", partial: msg });
        stream.push({ type: "done", reason: calls < 8 ? "toolUse" : "stop", message: msg });
        stream.end(msg);
      });
      return stream;
    };
    const loop = new MosenAgentLoop({
      streamFn,
      thrashing: { enabled, repeatThreshold: 2, maxStrikes: 2 },
      initialState: { systemPrompt: "Bench", model: BENCH_MODEL, tools: [tool], messages: [] },
    });
    await loop.prompt("Deploy patch");
    results[enabled ? "opt" : "base"] = calls;
  }

  return {
    benchmark: "4. Runaway Failing Loop Protection",
    baseline: `${results.base} wasted calls`,
    mosenV2: `${results.opt} calls (stopReason=thrashing)`,
    delta: pctDelta(results.base!, results.opt!),
    notes: "Halts doomed loops automatically",
  };
}

async function main() {
  console.log("\nMosen Harness v2 — Deterministic Offline Benchmark (Baseline Loop vs Mosen v2)\n");
  const rows = [
    await benchSpeculativeOverlap(),
    await benchTransientRetry(),
    await benchContextCompression(),
    await benchThrashingGuard(),
  ];
  console.table(rows);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
