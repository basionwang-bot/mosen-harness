import { homedir } from "node:os";
import readline from "node:readline";
import type { LoopMessage, LoopMetrics, LoopThinkingLevel } from "@mosen/harness";
import { MosenAgentLoop } from "@mosen/harness";
import type { CliConfigOverrides, ResolvedCliConfig } from "./config.js";
import {
  globalSettingsPath,
  listPresetModelsForProvider,
  loadProjectInstructions,
  PROVIDER_PRESETS,
  resolveCliConfig,
  saveGlobalSettings,
} from "./config.js";
import type { SlashCommandItem } from "./prompt-input.js";
import { readPromptInput, selectOption } from "./prompt-input.js";
import {
  FileToolOutputStore,
  generateSessionId,
  listCliSessions,
  loadCliSession,
  saveCliSession,
} from "./session.js";
import type { ThemeMode } from "./theme.js";
import {
  computeDiffStats,
  formatDuration,
  formatTokens,
  getResolvedTheme,
  getThemeMode,
  hairline,
  ink,
  padEndDisplay,
  renderEditorialSection,
  renderSimpleDiff,
  renderToolRow,
  StreamingMarkdownPrinter,
  setThemeMode,
  spreadLine,
  terminalWidth,
  truncateDisplay,
} from "./theme.js";
import { CLI_TOOL_META, createCliTools, detectGitInfo } from "./tools.js";

export const CLI_VERSION = "0.2.0";

const SLASH_COMMANDS: readonly SlashCommandItem[] = [
  { name: "/model", description: "Switch active model (searchable picker)" },
  { name: "/thinking", description: "Adjust reasoning effort (off | low | medium | high)" },
  { name: "/theme", description: "Switch terminal palette (auto | dark | light)" },
  { name: "/metrics", description: "View Mosen Harness v2 speed & savings report" },
  { name: "/permissions", description: "Toggle edit/bash confirmation (ask | auto)" },
  { name: "/sessions", description: "List saved sessions in this directory" },
  { name: "/resume", description: "Resume a saved session" },
  { name: "/config", description: "Inspect or reconfigure provider credentials" },
  { name: "/clear", description: "Start a clean session" },
  { name: "/help", description: "Show commands and shortcuts" },
  { name: "/exit", description: "Save session and quit" },
];

const SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

class StatusSpinner {
  private timer?: ReturnType<typeof setInterval>;
  private frame = 0;
  private label = "";
  private startedAt = 0;
  private active = false;

  start(label: string): void {
    this.label = label;
    if (this.active) {
      this.render();
      return;
    }
    this.startedAt = Date.now();
    this.active = true;
    this.render();
    this.timer = setInterval(() => {
      this.frame = (this.frame + 1) % SPINNER_FRAMES.length;
      this.render();
    }, 85);
  }

  update(label: string): void {
    this.label = label;
    if (this.active) this.render();
  }

  stop(): void {
    if (!this.active) return;
    this.active = false;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    if (process.stdout.isTTY) {
      process.stdout.write("\r\x1b[2K");
    }
  }

  private render(): void {
    if (!process.stdout.isTTY) return;
    const width = terminalWidth();
    const glyph = ink.accent(SPINNER_FRAMES[this.frame]!);
    const secs = ((Date.now() - this.startedAt) / 1000).toFixed(1);
    const left = `  ${glyph} ${ink.secondary(truncateDisplay(this.label, Math.max(24, width - 24)))}`;
    const right = ink.dim(`${secs}s · Esc`);
    process.stdout.write(`\r\x1b[2K${spreadLine(left, right, width)}`);
  }
}

function shortHome(dirPath: string): string {
  const home = homedir();
  return dirPath.startsWith(home) ? `~${dirPath.slice(home.length)}` : dirPath;
}

function shortThinking(level: LoopThinkingLevel): string {
  if (level === "medium") return "med";
  return level;
}

function buildSystemPrompt(cwd: string, branch?: string): string {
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

async function runFirstTimeSetup(cwd: string): Promise<ResolvedCliConfig | undefined> {
  console.log("");
  console.log(
    renderEditorialSection(
      [
        ink.secondary("No API key found in environment or ~/.mosen/settings.json."),
        ink.dim(
          "You can also export DEEPSEEK_API_KEY, ANTHROPIC_API_KEY, OPENAI_API_KEY, or OPENROUTER_API_KEY.",
        ),
      ],
      { title: "MOSEN // Setup", subtitle: "first run", showBottomRule: true },
    ),
  );
  console.log("");

  const provider = await selectOption(
    "Select model provider",
    PROVIDER_PRESETS.map((p) => ({
      value: p.id,
      label: p.label,
      hint: p.defaultModel,
    })),
    { searchable: false },
  );

  const preset = PROVIDER_PRESETS.find((p) => p.id === provider)!;
  let baseUrl: string | undefined;
  if (provider === "openai-compatible") {
    const rawUrl = await readPromptInput({
      statusHint: "OpenAI-compatible base URL (e.g. https://api.example.com/v1)",
      history: [],
      slashCommands: [],
      placeholder: "https://api.example.com/v1",
      editorialEcho: false,
    });
    if (!rawUrl?.trim()) return undefined;
    baseUrl = rawUrl.trim();
  }

  const rawKey = await readPromptInput({
    statusHint: `${preset.label} API key · saved with 0600 to ~/.mosen/settings.json`,
    history: [],
    slashCommands: [],
    mask: true,
    placeholder: "sk-...",
    editorialEcho: false,
  });
  if (!rawKey?.trim()) return undefined;

  let modelId = preset.defaultModel;
  if (provider === "openai-compatible") {
    const rawModel = await readPromptInput({
      statusHint: "Default model ID for this endpoint",
      history: [],
      slashCommands: [],
      placeholder: preset.defaultModel,
      editorialEcho: false,
    });
    if (rawModel?.trim()) modelId = rawModel.trim();
  }

  const savedPath = saveGlobalSettings({
    provider,
    model: modelId,
    apiKey: rawKey.trim(),
    ...(baseUrl ? { baseUrl } : {}),
  });
  console.log(
    `\n  ${ink.ok("✓")} ${ink.primary("Saved config")} ${ink.dim(shortHome(savedPath))}\n`,
  );
  return resolveCliConfig(cwd);
}

export interface RunCliOptions {
  cwd: string;
  printPrompt?: string;
  continueLatest?: boolean;
  resumeId?: string;
  overrides: CliConfigOverrides;
}

interface CumulativeMetrics {
  turns: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  lastContextTokens: number;
  speculativeReused: number;
  overlapMs: number;
  argumentRepairs: number;
  retries: number;
  maskedChars: number;
  spilledChars: number;
  thrashingNudges: number;
}

function emptyCumulative(): CumulativeMetrics {
  return {
    turns: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    lastContextTokens: 0,
    speculativeReused: 0,
    overlapMs: 0,
    argumentRepairs: 0,
    retries: 0,
    maskedChars: 0,
    spilledChars: 0,
    thrashingNudges: 0,
  };
}

function accumulateMetrics(acc: CumulativeMetrics, m: LoopMetrics): void {
  acc.turns += m.modelTurns;
  acc.inputTokens += m.context.inputTokens;
  acc.outputTokens += m.context.outputTokens;
  acc.cacheReadTokens += m.context.cacheReadTokens;
  if (m.context.inputTokens > 0) acc.lastContextTokens = m.context.inputTokens;
  acc.speculativeReused += m.tools.speculativeReused;
  acc.overlapMs += m.overlapMs;
  acc.argumentRepairs += m.tools.argumentRepairs;
  acc.retries += m.tools.retries;
  acc.maskedChars += m.context.maskedChars;
  acc.spilledChars += m.context.spilledChars;
  acc.thrashingNudges += m.reliability.thrashingNudges;
}

function extractBashPreview(text: string): string[] {
  const lines = text
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith("[exit code:"));
  if (lines.length === 0) return [];
  if (lines.length <= 2) return lines;
  // Prefer error/test summary lines when present
  const highlights = lines.filter((l) => /pass|fail|error|warn|✓|✗|✖|ℹ/i.test(l));
  if (highlights.length > 0) return highlights.slice(-2);
  return lines.slice(-2);
}

export async function runMosenCli(opts: RunCliOptions): Promise<number> {
  if (opts.overrides.theme) {
    setThemeMode(opts.overrides.theme);
  }

  let config = resolveCliConfig(opts.cwd, opts.overrides);
  if (config) {
    setThemeMode(config.theme);
  }

  if (!config) {
    if (opts.printPrompt || !process.stdin.isTTY) {
      console.error(
        `${ink.err("Error:")} No API key configured. Set DEEPSEEK_API_KEY, ANTHROPIC_API_KEY, OPENAI_API_KEY, OPENROUTER_API_KEY, or run \`mosen\` interactively to configure.`,
      );
      return 1;
    }
    config = await runFirstTimeSetup(opts.cwd);
    if (!config) {
      console.log(ink.muted("Setup cancelled."));
      return 0;
    }
    setThemeMode(config.theme);
  }

  const gitInfo = await detectGitInfo(opts.cwd);
  let sessionId = generateSessionId();
  let sessionCreatedAt = Date.now();
  let sessionTitle = "";
  let sessionPermissionMode: "ask" | "auto" = config.permissionMode;
  const cumulative = emptyCumulative();
  const promptHistory: string[] = [];

  // Optional resume on startup (`mosen -c` or `mosen -r <id>`)
  let restoredMessages: LoopMessage[] | undefined;
  if (opts.continueLatest || opts.resumeId) {
    const target = opts.resumeId ?? "latest";
    const found = loadCliSession(opts.cwd, target);
    if (found) {
      sessionId = found.id;
      sessionCreatedAt = found.createdAt;
      sessionTitle = found.title;
      restoredMessages = found.messages;
    } else if (opts.resumeId) {
      console.error(
        `${ink.err("Error:")} Session "${opts.resumeId}" not found for this directory.`,
      );
      return 1;
    }
  }

  const outputStore = new FileToolOutputStore(sessionId);
  const spinner = new StatusSpinner();
  const mdPrinter = new StreamingMarkdownPrinter();
  const tools = createCliTools(opts.cwd, outputStore, sessionId, {
    requestApproval: async (toolName, args) => {
      if (sessionPermissionMode === "auto") return { allowed: true };
      if (opts.printPrompt || !process.stdin.isTTY) {
        return {
          allowed: false,
          reason:
            "Mutating tool blocked in non-interactive --print mode. Pass --dangerously-skip-permissions to allow.",
        };
      }
      spinner.stop();
      const meta = CLI_TOOL_META[toolName];
      const preview = meta?.previewApproval?.(opts.cwd, args);
      const verb = meta?.verb ?? toolName.toUpperCase();
      const summary = preview?.summary ?? meta?.targetLabel(args) ?? toolName;

      let statPill = "";
      if (preview?.oldText !== undefined && preview?.newText !== undefined) {
        const stats = computeDiffStats(preview.oldText, preview.newText);
        statPill = `${ink.ok(`+${stats.added}`)} ${ink.err(`-${stats.removed}`)}`;
      } else if (preview?.newText) {
        const lines = preview.newText.split("\n").length;
        statPill = ink.ok(`+${lines} lines`);
      }

      const bodyLines: string[] = [];
      if (preview?.warning) {
        bodyLines.push(`${ink.warn("▲")} ${ink.warn(preview.warning)}`);
        bodyLines.push("");
      }
      if (preview?.oldText !== undefined && preview?.newText !== undefined) {
        bodyLines.push(...renderSimpleDiff(preview.oldText, preview.newText, 18));
      } else if (preview?.newText) {
        const lines = preview.newText.split("\n").slice(0, 12);
        for (let i = 0; i < lines.length; i += 1) {
          bodyLines.push(ink.diffAdd(`+ ${String(i + 1).padStart(3)} │ ${lines[i] ?? ""}`));
        }
        const total = preview.newText.split("\n").length;
        if (total > 12) {
          bodyLines.push(ink.dim(`  ··· ${total - 12} more lines`));
        }
      } else {
        bodyLines.push(ink.codeBlock(summary));
      }

      console.log("");
      console.log(
        renderEditorialSection(bodyLines, {
          title: `${verb}  ${truncateDisplay(summary, Math.max(24, terminalWidth() - 28))}`,
          subtitle: statPill || "approval required",
          railColor: preview?.warning ? ink.warn : ink.accentBold,
          showBottomRule: true,
        }),
      );
      const choice = await selectOption<"once" | "session" | "deny">(
        "",
        [
          { value: "once", hotkey: "y", label: "Allow once" },
          { value: "session", hotkey: "a", label: "Allow all in this session" },
          { value: "deny", hotkey: "n", label: "Deny" },
        ],
        { searchable: false, clearOnDone: true },
      );
      if (choice === "session") {
        sessionPermissionMode = "auto";
        console.log(`  ${ink.ok("✓")} ${ink.muted("allowed (session auto-approve enabled)")}\n`);
        return { allowed: true };
      }
      if (choice === "once") {
        console.log(`  ${ink.ok("✓")} ${ink.muted("allowed once")}\n`);
        return { allowed: true };
      }
      console.log(`  ${ink.err("✗")} ${ink.muted("denied")}\n`);
      return { allowed: false, reason: "User denied permission for this action." };
    },
  });
  const systemPrompt = buildSystemPrompt(opts.cwd, gitInfo.branch);
  let lastRunMetrics: LoopMetrics | undefined;

  const createActiveLoop = (activeCfg: ResolvedCliConfig, seedMessages = restoredMessages) => {
    const loop = new MosenAgentLoop({
      sessionId,
      toolExecution: "parallel",
      streamFn: (m, ctx, streamOpts) =>
        activeCfg.models.streamSimple(m, ctx, {
          ...streamOpts,
          apiKey: activeCfg.apiKey,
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
        onThrashing: (ev) => {
          spinner.stop();
          console.log(
            `  ${ink.warn("▲")} ${ink.secondary(`loop guard (${ev.kind} on ${ev.toolName})`)} ${ink.dim("nudging strategy")}`,
          );
          return undefined;
        },
      },
      onMetrics: (m) => {
        lastRunMetrics = m;
        accumulateMetrics(cumulative, m);
      },
      initialState: {
        systemPrompt,
        model: activeCfg.model,
        thinkingLevel: activeCfg.thinkingLevel,
        tools,
        ...(seedMessages ? { messages: seedMessages } : {}),
      },
    });

    let printedTextInTurn = false;
    let printedToolsInTurn = false;
    const activeCalls = new Map<string, { verb: string; target: string; startedAt: number }>();

    loop.subscribe((ev) => {
      if (opts.printPrompt) {
        if (ev.type === "message_update" && ev.assistantMessageEvent.type === "text_delta") {
          process.stdout.write(ev.assistantMessageEvent.delta);
        } else if (
          ev.type === "message_end" &&
          ev.message.role === "assistant" &&
          ev.message.errorMessage
        ) {
          console.error(`Error: ${ev.message.errorMessage}`);
        }
        return;
      }

      if (ev.type === "turn_start") {
        printedTextInTurn = false;
        printedToolsInTurn = false;
        mdPrinter.reset();
        spinner.start("Thinking");
        return;
      }

      if (ev.type === "message_update") {
        const sub = ev.assistantMessageEvent;
        if (sub.type === "thinking_start" || sub.type === "thinking_delta") {
          spinner.update("Reasoning");
        } else if (sub.type === "toolcall_start") {
          spinner.update("Dispatching tool");
        } else if (sub.type === "text_delta" && sub.delta) {
          spinner.stop();
          if (!printedTextInTurn) {
            process.stdout.write("\n");
            printedTextInTurn = true;
          }
          mdPrinter.push(sub.delta, (s) => process.stdout.write(s));
        }
        return;
      }

      if (ev.type === "message_end" && ev.message.role === "assistant") {
        spinner.stop();
        mdPrinter.flush((s) => process.stdout.write(s));
        if (ev.message.errorMessage) {
          console.log(`\n  ${ink.err("✗")} ${ink.err(ev.message.errorMessage)}`);
        }
        return;
      }

      if (ev.type === "tool_execution_start") {
        spinner.stop();
        const meta = CLI_TOOL_META[ev.toolName];
        const argsObj = (ev.args ?? {}) as Record<string, unknown>;
        const verb = meta?.verb ?? ev.toolName.slice(0, 5).toUpperCase();
        const target = meta ? meta.targetLabel(argsObj) : ev.toolName;
        activeCalls.set(ev.toolCallId, { verb, target, startedAt: Date.now() });
        spinner.start(`${verb}  ${truncateDisplay(target, 56)}`);
        return;
      }

      if (ev.type === "tool_execution_end") {
        spinner.stop();
        const tracked = activeCalls.get(ev.toolCallId);
        activeCalls.delete(ev.toolCallId);

        const verb = tracked?.verb ?? ev.toolName.slice(0, 5).toUpperCase();
        const target = tracked?.target ?? ev.toolName;
        const uiElapsed = tracked ? Date.now() - tracked.startedAt : undefined;
        const speculative =
          !ev.isError &&
          ev.durationMs !== undefined &&
          uiElapsed !== undefined &&
          ev.durationMs >= 4 &&
          uiElapsed < ev.durationMs * 0.5;

        const detail = ev.result?.details as Record<string, unknown> | undefined;
        const firstText = String(ev.result?.content?.[0]?.text ?? "");
        let metaText: string | undefined;
        let previewLines: string[] | undefined;

        if (ev.isError) {
          previewLines = [firstText.replace(/\s+/g, " ").trim() || "tool failed"];
        } else if (
          detail &&
          typeof detail.added === "number" &&
          typeof detail.removed === "number"
        ) {
          metaText = `+${detail.added} -${detail.removed}`;
        } else if (detail && typeof detail.lines === "number") {
          metaText = `${detail.lines} lines`;
        } else if (detail && typeof detail.matches === "number") {
          metaText = `${detail.matches} ${detail.matches === 1 ? "match" : "matches"}`;
        } else if (detail && typeof detail.count === "number") {
          metaText = `${detail.count} ${detail.count === 1 ? "item" : "items"}`;
        } else if (detail && typeof detail.exitCode === "number") {
          metaText = `exit ${detail.exitCode}`;
          previewLines = extractBashPreview(firstText);
        }

        if (!printedToolsInTurn) {
          console.log("");
          printedToolsInTurn = true;
        }
        console.log(
          renderToolRow({
            verb,
            target,
            meta: metaText,
            durationMs: ev.durationMs,
            isError: ev.isError,
            speculative,
            previewLines,
          }),
        );
      }
    });

    return loop;
  };

  let loop = createActiveLoop(config);

  const persistSession = () => {
    try {
      saveCliSession({
        version: 1,
        id: sessionId,
        cwd: opts.cwd,
        provider: config!.provider,
        modelId: config!.modelId,
        title: sessionTitle || "Untitled session",
        createdAt: sessionCreatedAt,
        updatedAt: Date.now(),
        messages: loop.state.messages,
      });
    } catch {
      // Non-fatal persistence error.
    }
  };

  const runUserTurn = async (userText: string) => {
    if (!sessionTitle) sessionTitle = userText.replace(/\s+/g, " ").slice(0, 64);
    lastRunMetrics = undefined;

    let detachAbortKeys: (() => void) | undefined;
    if (!opts.printPrompt && process.stdin.isTTY) {
      const stdin = process.stdin;
      readline.emitKeypressEvents(stdin);
      const prevRaw = stdin.isRaw;
      stdin.setRawMode(true);
      stdin.resume();
      const onRunKey = (_str: string | undefined, key: readline.Key) => {
        if (key.name === "escape" || (key.ctrl && key.name === "c")) {
          spinner.stop();
          loop.abort();
        }
      };
      stdin.on("keypress", onRunKey);
      detachAbortKeys = () => {
        stdin.off("keypress", onRunKey);
        stdin.setRawMode(Boolean(prevRaw));
        stdin.pause();
      };
    }

    try {
      await loop.prompt(userText);
    } finally {
      spinner.stop();
      detachAbortKeys?.();
    }

    persistSession();

    if (opts.printPrompt) {
      process.stdout.write("\n");
      return;
    }

    // Understated Swiss editorial turn telemetry line
    const turnMetrics: LoopMetrics | undefined = loop.lastMetrics ?? lastRunMetrics;
    if (turnMetrics) {
      const m = turnMetrics;
      const leftParts: string[] = [
        ink.muted(formatDuration(m.wallMs)),
        ink.dim(
          `${formatTokens(m.context.inputTokens)} in · ${formatTokens(m.context.outputTokens)} out`,
        ),
      ];
      if (m.tools.logicalCalls > 0) {
        leftParts.push(
          ink.dim(`${m.tools.logicalCalls} ${m.tools.logicalCalls === 1 ? "tool" : "tools"}`),
        );
      }
      if (m.tools.speculativeReused > 0) {
        const saved = m.overlapMs > 0 ? ` -${m.overlapMs}ms` : "";
        leftParts.push(ink.accentSoft(`⚡${m.tools.speculativeReused} early${saved}`));
      }
      if (m.tools.retries > 0) leftParts.push(ink.dim(`${m.tools.retries} retried`));
      if (m.tools.argumentRepairs > 0)
        leftParts.push(ink.dim(`${m.tools.argumentRepairs} repaired`));
      if (m.context.maskedChars + m.context.spilledChars > 0) {
        leftParts.push(
          ink.dim(`-${formatTokens(m.context.maskedChars + m.context.spilledChars)} chars`),
        );
      }
      if (m.reliability.stopReason === "aborted") leftParts.push(ink.warn("aborted"));
      if (m.reliability.stopReason === "thrashing") leftParts.push(ink.warn("loop-guard stop"));

      console.log(`\n  ${leftParts.join(ink.dim("  ·  "))}\n`);
    }
  };

  // Non-interactive single-shot print mode (`mosen -p "..."`)
  if (opts.printPrompt) {
    await runUserTurn(opts.printPrompt);
    return loop.stopReason === "failed" ? 1 : 0;
  }

  // Monolith Editorial Masthead — zero box, pure Swiss typographic hierarchy
  const printMasthead = () => {
    const width = terminalWidth();
    const titleLeft = `${ink.strong("MOSEN")} ${ink.accentBold("//")} ${ink.muted(CLI_VERSION)}`;
    const titleRight = ink.dim("Harness v2");
    const branchLabel = gitInfo.branch
      ? ` ${ink.accent(`(${gitInfo.branch}${gitInfo.dirty ? "*" : ""})`)}`
      : "";
    const metaLeft = [
      ink.secondary(config!.modelId),
      ink.muted(config!.thinkingLevel),
      `${ink.secondary(shortHome(opts.cwd))}${branchLabel}`,
    ].join(ink.dim(" · "));
    const modeRight = sessionPermissionMode === "auto" ? ink.warn("auto-approve") : ink.dim("ask");

    console.log("");
    console.log(spreadLine(titleLeft, titleRight, width));
    console.log(spreadLine(metaLeft, modeRight, width));
    if (restoredMessages) {
      console.log(
        `${ink.ok("↺")} ${ink.muted(`resumed ${sessionId.slice(0, 14)} · ${restoredMessages.length} msgs`)}`,
      );
    }
    console.log(hairline(width));
    console.log("");
  };

  printMasthead();

  // Interactive REPL loop
  while (true) {
    const ctxWindow = config.model.contextWindow || 128_000;
    const ctxPct =
      cumulative.lastContextTokens > 0
        ? Math.min(100, Math.round((cumulative.lastContextTokens / ctxWindow) * 100))
        : 0;
    const ctxPart = ctxPct > 0 ? ` · ctx ${ctxPct}%` : "";
    const statusHint = `${config.modelId} · ${shortThinking(config.thinkingLevel)}${ctxPart} · ${sessionPermissionMode === "auto" ? "auto" : "ask"}`;

    const raw = await readPromptInput({
      statusHint,
      rightHint: "/help · Esc",
      history: promptHistory,
      slashCommands: SLASH_COMMANDS,
      placeholder: "Ask Mosen…",
    });

    if (raw === null) {
      console.log(`\n  ${ink.secondary("Session saved")}  ${ink.dim(`mosen -r ${sessionId}`)}\n`);
      return 0;
    }

    const input = raw.trim();
    if (!input) continue;

    promptHistory.push(input);
    if (promptHistory.length > 100) promptHistory.shift();

    // Handle slash commands
    if (input.startsWith("/")) {
      const [cmd, ...rest] = input.split(/\s+/);
      const arg = rest.join(" ").trim();

      if (cmd === "/exit" || cmd === "/quit") {
        persistSession();
        console.log(`\n  ${ink.secondary("Session saved")}  ${ink.dim(`mosen -r ${sessionId}`)}\n`);
        return 0;
      }

      if (cmd === "/help") {
        console.log(
          `\n${renderEditorialSection(
            [
              ...SLASH_COMMANDS.map(
                (item) =>
                  `${ink.accent(padEndDisplay(item.name, 14))}${ink.secondary(item.description)}`,
              ),
              "",
              ink.dim(
                "Keys:  / opens live menu · Tab completes · \\ + Enter multiline · Esc aborts",
              ),
            ],
            { title: "Commands", subtitle: `Mosen ${CLI_VERSION}`, showBottomRule: true },
          )}\n`,
        );
        continue;
      }

      if (cmd === "/clear") {
        sessionId = generateSessionId();
        sessionCreatedAt = Date.now();
        sessionTitle = "";
        restoredMessages = undefined;
        cumulative.lastContextTokens = 0;
        loop.reset();
        console.log(
          `\n  ${ink.ok("✓")} ${ink.secondary("Started clean session")} ${ink.dim(sessionId)}\n`,
        );
        continue;
      }

      if (cmd === "/permissions") {
        if (arg === "auto" || arg === "ask") {
          sessionPermissionMode = arg;
        } else {
          sessionPermissionMode = sessionPermissionMode === "ask" ? "auto" : "ask";
        }
        console.log(
          `\n  ${ink.ok("✓")} ${ink.secondary("Permission mode:")} ${ink.strong(sessionPermissionMode)}\n`,
        );
        continue;
      }

      if (cmd === "/theme") {
        const lower = arg.toLowerCase();
        const chosen: ThemeMode =
          lower === "auto" || lower === "dark" || lower === "light"
            ? lower
            : await selectOption<ThemeMode>(
                "Select terminal palette",
                [
                  { value: "auto", label: "auto", hint: `detected: ${getResolvedTheme()}` },
                  { value: "dark", label: "dark", hint: "Obsidian Ink + Warm Clay" },
                  { value: "light", label: "light", hint: "Warm Paper + Deep Terracotta" },
                ],
                {
                  defaultIndex: getThemeMode() === "dark" ? 1 : getThemeMode() === "light" ? 2 : 0,
                  searchable: false,
                },
              );
        setThemeMode(chosen);
        config = { ...config, theme: chosen };
        try {
          saveGlobalSettings({ theme: chosen });
        } catch {
          // Non-fatal persistence error.
        }
        console.log(
          `\n  ${ink.ok("✓")} ${ink.secondary("Theme:")} ${ink.strong(chosen)} ${ink.dim(`(${getResolvedTheme()})`)}\n`,
        );
        continue;
      }

      if (cmd === "/thinking") {
        const alias: Record<string, LoopThinkingLevel> = {
          off: "off",
          low: "low",
          med: "medium",
          medium: "medium",
          hi: "high",
          high: "high",
        };
        const chosen =
          alias[arg.toLowerCase()] ??
          (await selectOption<LoopThinkingLevel>(
            "Thinking effort",
            [
              { value: "off", label: "off", hint: "fastest" },
              { value: "low", label: "low", hint: "light reasoning" },
              { value: "medium", label: "medium", hint: "balanced" },
              { value: "high", label: "high", hint: "deep reasoning" },
            ],
            { searchable: false },
          ));
        config = { ...config, thinkingLevel: chosen };
        loop.state.thinkingLevel = chosen;
        console.log(`\n  ${ink.ok("✓")} ${ink.secondary("Thinking:")} ${ink.strong(chosen)}\n`);
        continue;
      }

      if (cmd === "/model") {
        let nextModelSpec = arg;
        if (!nextModelSpec) {
          if (config.configuredModels.length > 0) {
            const curIdx = Math.max(
              0,
              config.configuredModels.findIndex((e) => e.id === config!.modelId),
            );
            nextModelSpec = await selectOption(
              `Model (${config.provider})`,
              config.configuredModels.map((entry) => ({
                value: entry.id,
                label: entry.label ? `${entry.label}  ${entry.id}` : entry.id,
                hint: entry.id === config!.modelId ? "current" : entry.description,
              })),
              { defaultIndex: curIdx, searchable: true, maxVisible: 10 },
            );
          } else {
            const candidates = listPresetModelsForProvider(config.models, config.provider).slice(
              0,
              24,
            );
            const curIdx = Math.max(0, candidates.indexOf(config.modelId));
            nextModelSpec = await selectOption(
              `Model (${config.provider})`,
              candidates.map((id) => ({
                value: id,
                label: id,
                ...(id === config!.modelId ? { hint: "current" } : {}),
              })),
              { defaultIndex: curIdx, searchable: candidates.length > 6, maxVisible: 10 },
            );
          }
        }
        const knownProviderPrefix =
          nextModelSpec.includes("/") &&
          [
            "deepseek",
            "anthropic",
            "openai",
            "openrouter",
            "google",
            "gemini",
            "openai-compatible",
          ].includes(nextModelSpec.slice(0, nextModelSpec.indexOf("/")));
        const refreshed = resolveCliConfig(opts.cwd, {
          ...opts.overrides,
          provider: knownProviderPrefix ? undefined : config.provider,
          model: nextModelSpec,
          thinkingLevel: config.thinkingLevel,
          permissionMode: sessionPermissionMode,
          theme: config.theme,
        });
        if (!refreshed) {
          console.log(`\n  ${ink.err("✗")} Could not resolve credentials for ${nextModelSpec}.\n`);
          continue;
        }
        config = refreshed;
        loop = createActiveLoop(config, loop.state.messages);
        console.log(
          `\n  ${ink.ok("✓")} ${ink.secondary("Model:")} ${ink.strong(config.modelId)} ${ink.dim(`(${config.provider})`)}\n`,
        );
        continue;
      }

      if (cmd === "/metrics") {
        const kv = (k: string, v: string) => `${ink.muted(padEndDisplay(k, 20))}${v}`;
        console.log(
          `\n${renderEditorialSection(
            [
              kv("Model turns", ink.primary(String(cumulative.turns))),
              kv(
                "Tokens (in / out)",
                `${ink.primary(`${formatTokens(cumulative.inputTokens)} / ${formatTokens(cumulative.outputTokens)}`)}  ${ink.dim(`cache read ${formatTokens(cumulative.cacheReadTokens)}`)}`,
              ),
              kv(
                "Speculative early",
                `${ink.accentSoft(`⚡ ${cumulative.speculativeReused} reused`)}  ${ink.dim(`${cumulative.overlapMs}ms overlapped inside stream`)}`,
              ),
              kv(
                "Self-healing",
                ink.primary(
                  `${cumulative.argumentRepairs} schema repairs · ${cumulative.retries} micro-retries · ${cumulative.thrashingNudges} loop nudges`,
                ),
              ),
              kv(
                "Context saved",
                ink.primary(
                  `${formatTokens(cumulative.maskedChars)} masked · ${formatTokens(cumulative.spilledChars)} spilled`,
                ),
              ),
            ],
            {
              title: "Harness v2 Metrics",
              subtitle: `session ${sessionId.slice(0, 12)}`,
              showBottomRule: true,
            },
          )}\n`,
        );
        continue;
      }

      if (cmd === "/sessions" || cmd === "/resume") {
        const list = listCliSessions(opts.cwd, 12);
        if (list.length === 0) {
          console.log(`\n  ${ink.muted("No saved sessions in this directory yet.")}\n`);
          continue;
        }
        if (cmd === "/sessions" && !arg) {
          const width = terminalWidth();
          console.log(
            `\n${renderEditorialSection(
              list.map((s) =>
                spreadLine(
                  `${ink.accent(s.id.slice(0, 12))}  ${ink.primary(truncateDisplay(s.title, 44))}`,
                  ink.dim(`${s.messages.length} msgs`),
                  width - 2,
                ),
              ),
              { title: "Saved Sessions", subtitle: "use /resume", showBottomRule: true },
            )}\n`,
          );
          continue;
        }
        const chosenId =
          arg ||
          (await selectOption(
            "Resume session",
            list.map((s) => ({
              value: s.id,
              label: `${s.id.slice(0, 12)}  ${truncateDisplay(s.title, 42)}`,
              hint: `${s.messages.length} msgs`,
            })),
            { searchable: list.length > 6, maxVisible: 10 },
          ));
        const loaded = loadCliSession(opts.cwd, chosenId);
        if (!loaded) {
          console.log(`\n  ${ink.err("✗")} Session "${chosenId}" not found.\n`);
          continue;
        }
        sessionId = loaded.id;
        sessionCreatedAt = loaded.createdAt;
        sessionTitle = loaded.title;
        loop = createActiveLoop(config, loaded.messages);
        console.log(
          `\n  ${ink.ok("↺")} ${ink.secondary("Resumed")} ${ink.strong(loaded.id.slice(0, 14))} ${ink.dim(`(${loaded.messages.length} msgs)`)}\n`,
        );
        continue;
      }

      if (cmd === "/config") {
        const kv = (k: string, v: string) => `${ink.muted(padEndDisplay(k, 16))}${v}`;
        console.log(
          `\n${renderEditorialSection(
            [
              kv("Provider", ink.primary(config.provider)),
              kv("Model", ink.primary(config.modelId)),
              ...(config.baseUrl ? [kv("Endpoint", ink.primary(config.baseUrl))] : []),
              kv("Theme", `${ink.primary(config.theme)} ${ink.dim(`(${getResolvedTheme()})`)}`),
              kv("Credential", ink.primary(config.source)),
              kv("Settings", ink.dim(shortHome(globalSettingsPath()))),
            ],
            { title: "Configuration", showBottomRule: true },
          )}\n`,
        );
        const action = await selectOption<"keep" | "reconfigure">(
          "",
          [
            { value: "keep", hotkey: "k", label: "Keep current config" },
            { value: "reconfigure", hotkey: "r", label: "Configure new provider / API key" },
          ],
          { searchable: false, clearOnDone: true },
        );
        if (action === "reconfigure") {
          const next = await runFirstTimeSetup(opts.cwd);
          if (next) {
            config = next;
            setThemeMode(config.theme);
            loop = createActiveLoop(config, loop.state.messages);
          }
        }
        continue;
      }

      console.log(`\n  ${ink.warn("Unknown command:")} ${cmd}  ${ink.dim("— type /help")}\n`);
      continue;
    }

    await runUserTurn(input);
  }
}
