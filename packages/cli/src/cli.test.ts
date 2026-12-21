import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { AssistantMessage, Model, Usage } from "@earendil-works/pi-ai";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import type { LoopStreamFn } from "@mosen/harness";
import { MosenAgentLoop } from "@mosen/harness";
import { describe, expect, it } from "vitest";
import { resolveCliConfig } from "./config.js";
import { FileToolOutputStore } from "./session.js";
import { displayWidth, renderSimpleDiff, stripAnsi } from "./theme.js";
import { createCliTools, isDangerousCommand } from "./tools.js";

const FIXTURE_MODEL: Model<any> = {
  id: "cli-fixture",
  name: "CLI Fixture",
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
  input: 50,
  output: 20,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 70,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

function makeAssistant(
  content: AssistantMessage["content"],
  stopReason: AssistantMessage["stopReason"] = "stop",
): AssistantMessage {
  return {
    role: "assistant",
    content,
    api: FIXTURE_MODEL.api,
    provider: FIXTURE_MODEL.provider,
    model: FIXTURE_MODEL.id,
    usage: ZERO_USAGE,
    stopReason,
    timestamp: Date.now(),
  };
}

describe("@mosen/cli core modules", () => {
  it("resolves Claude Code-compatible env vars and custom settings.json endpoint precedence cleanly", () => {
    const tmp = mkdtempSync(path.join(tmpdir(), "mosen-cli-cfg-"));
    const prevHome = process.env.MOSEN_HOME;
    process.env.MOSEN_HOME = path.join(tmp, ".mosen-empty");
    try {
      const ds = resolveCliConfig(tmp, {}, { DEEPSEEK_API_KEY: "test-ds-key" });
      expect(ds?.provider).toBe("deepseek");
      expect(ds?.modelId).toBe("deepseek-flash");
      expect(ds?.source).toBe("env:DEEPSEEK_API_KEY");

      const claude = resolveCliConfig(
        tmp,
        { model: "anthropic/claude-haiku-4-5" },
        { ANTHROPIC_API_KEY: "test-ant-key", ANTHROPIC_BASE_URL: "https://proxy.example.com" },
      );
      expect(claude?.provider).toBe("anthropic");
      expect(claude?.modelId).toBe("claude-haiku-4-5");
      expect(claude?.baseUrl).toBe("https://proxy.example.com");

      // Explicit ~/.mosen/settings.json with custom endpoint & models takes precedence over stale shell ANTHROPIC_BASE_URL
      const homeWithCfg = path.join(tmp, ".mosen-custom");
      process.env.MOSEN_HOME = homeWithCfg;
      mkdirSync(homeWithCfg, { recursive: true });
      writeFileSync(
        path.join(homeWithCfg, "settings.json"),
        JSON.stringify({
          provider: "anthropic",
          baseUrl: "https://custom-proxy.example.test",
          apiKey: "local-proxy-token",
          model: "custom/model-a",
          reasoning: true,
          models: [{ id: "custom/model-a", label: "Model A" }],
        }),
        "utf8",
      );
      const custom = resolveCliConfig(
        tmp,
        {},
        { ANTHROPIC_API_KEY: "stale", ANTHROPIC_BASE_URL: "http://127.0.0.1:9999" },
      );
      expect(custom?.baseUrl).toBe("https://custom-proxy.example.test");
      expect(custom?.modelId).toBe("custom/model-a");
      expect(custom?.configuredModels).toHaveLength(1);
    } finally {
      if (prevHome === undefined) delete process.env.MOSEN_HOME;
      else process.env.MOSEN_HOME = prevHome;
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("computes accurate CJK double-width columns and clean unified diffs", () => {
    expect(displayWidth("hello")).toBe(5);
    expect(displayWidth("你好Mosen")).toBe(9);
    const diff = renderSimpleDiff("line1\nconst a = 1;\nline3", "line1\nconst a = 2;\nline3");
    const plain = diff.map(stripAnsi).join("\n");
    expect(plain).toContain("-   2 │ const a = 1;");
    expect(plain).toContain("+   2 │ const a = 2;");
    expect(isDangerousCommand("rm -rf /")).toBe(true);
    expect(isDangerousCommand("pnpm test")).toBe(false);
  });

  it("executes local read/edit/grep tools and runs speculative read_file inside MosenAgentLoop", async () => {
    const tmp = mkdtempSync(path.join(tmpdir(), "mosen-cli-ws-"));
    const prevHome = process.env.MOSEN_HOME;
    process.env.MOSEN_HOME = path.join(tmp, ".mosen-home");
    try {
      const sampleFile = path.join(tmp, "hello.ts");
      writeFileSync(sampleFile, "export const greeting = 'hello';\n", "utf8");

      const store = new FileToolOutputStore("test-scope");
      const tools = createCliTools(tmp, store, "test-scope");

      // Direct edit_file test
      const editTool = tools.find((t) => t.name === "edit_file")!;
      const editRes = await editTool.execute("e1", {
        path: "hello.ts",
        old_string: "'hello'",
        new_string: "'mosen'",
      });
      expect(editRes.isError).not.toBe(true);
      expect(readFileSync(sampleFile, "utf8")).toContain("'mosen'");

      // End-to-end MosenAgentLoop turn with streaming speculative read_file
      let turn = 0;
      const streamFn: LoopStreamFn = () => {
        turn += 1;
        const stream = createAssistantMessageEventStream();
        if (turn === 1) {
          const call = {
            type: "toolCall" as const,
            id: "c_read_1",
            name: "read_file",
            arguments: { path: "hello.ts" },
          };
          const partial = makeAssistant([call], "toolUse");
          queueMicrotask(async () => {
            stream.push({ type: "start", partial: makeAssistant([], "toolUse") });
            stream.push({ type: "toolcall_start", contentIndex: 0, partial });
            stream.push({
              type: "toolcall_delta",
              contentIndex: 0,
              delta: '{"path":"hello.ts"}',
              partial,
            });
            await new Promise((r) => setTimeout(r, 30));
            stream.push({ type: "toolcall_end", contentIndex: 0, toolCall: call, partial });
            stream.push({ type: "done", reason: "toolUse", message: partial });
            stream.end(partial);
          });
        } else {
          const doneMsg = makeAssistant([{ type: "text", text: "Greeting is mosen." }], "stop");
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
          systemPrompt: "Test CLI",
          model: FIXTURE_MODEL,
          tools,
          messages: [],
        },
      });
      await loop.prompt("Read hello.ts");

      expect(loop.lastMetrics?.tools.speculativeStarted).toBe(1);
      expect(loop.lastMetrics?.tools.speculativeReused).toBe(1);
      const toolResult = loop.state.messages.find((m) => m.role === "toolResult");
      expect(JSON.stringify(toolResult)).toContain("export const greeting = 'mosen';");
    } finally {
      if (prevHome === undefined) delete process.env.MOSEN_HOME;
      else process.env.MOSEN_HOME = prevHome;
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
