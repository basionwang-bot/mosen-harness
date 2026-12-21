import type { LoopMessage } from "@mosen/harness";
import { MosenAgentLoop } from "@mosen/harness";
import type { CliConfigOverrides } from "./config.js";
import { loadProjectInstructions, resolveCliConfig } from "./config.js";
import {
  FileToolOutputStore,
  generateSessionId,
  loadCliSession,
  saveCliSession,
} from "./session.js";
import { createCliTools, detectGitBranch } from "./tools.js";

export const CLI_VERSION = "0.3.0";

export function buildSystemPrompt(cwd: string, branch?: string): string {
  const projectDoc = loadProjectInstructions(cwd);
  const parts = [
    "You are Mosen Code, a fast, calm, high-precision terminal coding agent running on Mosen Harness v2.",
    `Working directory: ${cwd}${branch ? ` (git branch: ${branch})` : ""}`,
    "Principles:",
    "- Read relevant files before editing; never guess paths or symbols.",
    "- Issue independent read-only tool calls (read_file, grep_search, glob_files, git_status, git_diff) in parallel so streaming speculation overlaps I/O.",
    "- Keep changes minimal, clean, and verified with tests/checks when appropriate.",
    "- If a tool output is spilled or masked with a ref ID, call read_tool_output(ref, offset, limit) when you need exact lines.",
    "- Keep terminal responses concise, structured, and direct. Match the user's language.",
  ];
  if (projectDoc.content) {
    parts.push(`\nProject instructions loaded from ${projectDoc.filename}:\n${projectDoc.content}`);
  }
  return parts.join("\n");
}

export interface RunPrintOptions {
  cwd: string;
  prompt: string;
  continueLatest?: boolean;
  resumeId?: string;
  overrides: CliConfigOverrides;
}

/**
 * Lightweight zero-React headless `-p` / `--print` runner.
 * Preserves ~100ms cold start for scripts, CI, and benchmarks.
 */
export async function runPrintMode(opts: RunPrintOptions): Promise<number> {
  const config = resolveCliConfig(opts.cwd, opts.overrides);
  if (!config) {
    console.error(
      "Error: No API key configured. Set DEEPSEEK_API_KEY, ANTHROPIC_API_KEY, OPENAI_API_KEY, OPENROUTER_API_KEY, or run `mosen` interactively to configure.",
    );
    return 1;
  }

  const branch = await detectGitBranch(opts.cwd);
  let sessionId = generateSessionId();
  let sessionCreatedAt = Date.now();
  let sessionTitle = opts.prompt.replace(/\s+/g, " ").slice(0, 64);
  let restoredMessages: LoopMessage[] | undefined;

  if (opts.continueLatest || opts.resumeId) {
    const found = loadCliSession(opts.cwd, opts.resumeId ?? "latest");
    if (found) {
      sessionId = found.id;
      sessionCreatedAt = found.createdAt;
      sessionTitle = found.title;
      restoredMessages = found.messages;
    } else if (opts.resumeId) {
      console.error(`Error: Session "${opts.resumeId}" not found for this directory.`);
      return 1;
    }
  }

  const outputStore = new FileToolOutputStore(sessionId);
  const tools = createCliTools(opts.cwd, outputStore, sessionId, {
    requestApproval: async () => {
      if (config.permissionMode === "auto") return { allowed: true };
      return {
        allowed: false,
        reason:
          "Mutating tool blocked in non-interactive --print mode. Pass --dangerously-skip-permissions to allow.",
      };
    },
  });

  const loop = new MosenAgentLoop({
    sessionId,
    toolExecution: "parallel",
    streamFn: (m, ctx, streamOpts) =>
      config.models.streamSimple(m, ctx, {
        ...streamOpts,
        apiKey: config.apiKey,
      }),
    contextOptimizer: {
      enabled: true,
      keepRecentToolTurns: 3,
      maskStrideTurns: 2,
      maskStrideChars: 20_000,
      maxInlineToolOutputChars: 12_000,
      store: outputStore,
    },
    thrashing: {
      enabled: true,
      repeatThreshold: 2,
      maxStrikes: 2,
    },
    initialState: {
      systemPrompt: buildSystemPrompt(opts.cwd, branch),
      model: config.model,
      thinkingLevel: config.thinkingLevel,
      tools,
      ...(restoredMessages ? { messages: restoredMessages } : {}),
    },
  });

  loop.subscribe((ev) => {
    if (ev.type === "message_update" && ev.assistantMessageEvent.type === "text_delta") {
      process.stdout.write(ev.assistantMessageEvent.delta);
    } else if (
      ev.type === "message_end" &&
      ev.message.role === "assistant" &&
      ev.message.errorMessage
    ) {
      console.error(`Error: ${ev.message.errorMessage}`);
    }
  });

  await loop.prompt(opts.prompt);
  process.stdout.write("\n");

  try {
    saveCliSession({
      version: 1,
      id: sessionId,
      cwd: opts.cwd,
      provider: config.provider,
      modelId: config.modelId,
      title: sessionTitle || "Untitled session",
      createdAt: sessionCreatedAt,
      updatedAt: Date.now(),
      messages: loop.state.messages,
    });
  } catch {
    // Non-fatal persistence error.
  }

  return loop.stopReason === "failed" ? 1 : 0;
}
