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
import { readPromptInput, selectOption } from "./prompt-input.js";
import {
  FileToolOutputStore,
  generateSessionId,
  listCliSessions,
  loadCliSession,
  saveCliSession,
} from "./session.js";
import {
  formatDuration,
  formatTokens,
  ink,
  renderBox,
  renderSimpleDiff,
  StreamingMarkdownPrinter,
  terminalWidth,
  truncateDisplay,
} from "./theme.js";
import { CLI_TOOL_META, createCliTools, detectGitBranch } from "./tools.js";

export const CLI_VERSION = "0.1.0";

const SLASH_COMMANDS = [
  "/help",
  "/model",
  "/thinking",
  "/metrics",
  "/permissions",
  "/sessions",
  "/resume",
  "/config",
  "/clear",
  "/exit",
] as const;

const SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

class StatusSpinner {
  private timer?: ReturnType<typeof setInterval>;
  private frame = 0;
  private label = "";
  private startedAt = 0;
  private active = false;

  start(label: string): void {
    this.label = label;
    if (this.active) return;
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
    const glyph = ink.accent(SPINNER_FRAMES[this.frame]!);
    const secs = ((Date.now() - this.startedAt) / 1000).toFixed(1);
    process.stdout.write(
      `\r\x1b[2K${glyph} ${ink.muted(`${this.label} (${secs}s · Esc to stop)`)}`,
    );
  }
}

function shortHome(dirPath: string): string {
  const home = homedir();
  return dirPath.startsWith(home) ? `~${dirPath.slice(home.length)}` : dirPath;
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
    renderBox(
      [
        `${ink.accentBold("✦ Mosen Code")}  ${ink.muted("First-run setup")}`,
        ink.muted("No API key found in environment or ~/.mosen/settings.json."),
        ink.dim(
          "Tip: Just like Claude Code, you can also set DEEPSEEK_API_KEY, ANTHROPIC_API_KEY, OPENAI_API_KEY, or OPENROUTER_API_KEY.",
        ),
      ],
      { width: Math.min(terminalWidth(), 84) },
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
  );

  const preset = PROVIDER_PRESETS.find((p) => p.id === provider)!;
  let baseUrl: string | undefined;
  if (provider === "openai-compatible") {
    const rawUrl = await readPromptInput({
      statusHint: "Enter OpenAI-compatible base URL (e.g. https://api.example.com/v1)",
      history: [],
      slashCommands: [],
      placeholder: "https://api.example.com/v1",
    });
    if (!rawUrl?.trim()) return undefined;
    baseUrl = rawUrl.trim();
  }

  const rawKey = await readPromptInput({
    statusHint: `Paste your ${preset.label} API key (saved with 0600 to ~/.mosen/settings.json)`,
    history: [],
    slashCommands: [],
    mask: true,
    placeholder: "sk-...",
  });
  if (!rawKey?.trim()) return undefined;

  let modelId = preset.defaultModel;
  if (provider === "openai-compatible") {
    const rawModel = await readPromptInput({
      statusHint: "Enter default model ID for this endpoint",
      history: [],
      slashCommands: [],
      placeholder: preset.defaultModel,
    });
    if (rawModel?.trim()) modelId = rawModel.trim();
  }

  const savedPath = saveGlobalSettings({
    provider,
    model: modelId,
    apiKey: rawKey.trim(),
    ...(baseUrl ? { baseUrl } : {}),
  });
  console.log(`${ink.ok("✓")} Saved config to ${ink.muted(shortHome(savedPath))}\n`);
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
  acc.speculativeReused += m.tools.speculativeReused;
  acc.overlapMs += m.overlapMs;
  acc.argumentRepairs += m.tools.argumentRepairs;
  acc.retries += m.tools.retries;
  acc.maskedChars += m.context.maskedChars;
  acc.spilledChars += m.context.spilledChars;
  acc.thrashingNudges += m.reliability.thrashingNudges;
}

export async function runMosenCli(opts: RunCliOptions): Promise<number> {
  let config = resolveCliConfig(opts.cwd, opts.overrides);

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
  }

  const branch = await detectGitBranch(opts.cwd);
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
      const boxLines: string[] = [
        ink.bold(preview?.summary ?? meta?.displayLabel(args) ?? toolName),
      ];
      if (preview?.warning) {
        boxLines.push(`${ink.warn("⚠")} ${ink.warn(preview.warning)}`);
      }
      if (preview?.oldText !== undefined && preview?.newText !== undefined) {
        boxLines.push("");
        boxLines.push(...renderSimpleDiff(preview.oldText, preview.newText, 14));
      } else if (preview?.newText) {
        const lines = preview.newText.split("\n").slice(0, 10);
        boxLines.push("");
        for (const l of lines) boxLines.push(ink.diffAdd(`+ ${l}`));
        if (preview.newText.split("\n").length > 10) {
          boxLines.push(ink.dim("  ... (truncated preview)"));
        }
      }
      console.log("");
      console.log(
        renderBox(boxLines, {
          title: "Permission required",
          borderColor: preview?.warning ? ink.warn : ink.rule,
        }),
      );
      const choice = await selectOption<"once" | "session" | "deny">("", [
        { value: "once", hotkey: "y", label: "Allow once" },
        { value: "session", hotkey: "a", label: "Allow all edits & commands in this session" },
        { value: "deny", hotkey: "n", label: "Deny" },
      ]);
      console.log("");
      if (choice === "session") {
        sessionPermissionMode = "auto";
        return { allowed: true };
      }
      if (choice === "once") return { allowed: true };
      return { allowed: false, reason: "User denied permission for this action." };
    },
  });
  const systemPrompt = buildSystemPrompt(opts.cwd, branch);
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
            `  ${ink.warn("⚠")} ${ink.muted(`Loop guard (${ev.kind} on ${ev.toolName}): nudging model to change strategy`)}`,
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

    // Attach clean streaming UI subscriber
    let printedTextInTurn = false;
    const callLabelById = new Map<string, string>();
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
        mdPrinter.reset();
        spinner.start("Thinking");
        return;
      }

      if (ev.type === "message_update") {
        const sub = ev.assistantMessageEvent;
        if (sub.type === "thinking_start" || sub.type === "thinking_delta") {
          spinner.update("Thinking");
        } else if (sub.type === "toolcall_start") {
          spinner.update("Preparing tool call");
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
          console.log(`${ink.err("✗")} ${ink.err(ev.message.errorMessage)}`);
        }
        return;
      }

      if (ev.type === "tool_execution_start") {
        spinner.stop();
        const meta = CLI_TOOL_META[ev.toolName];
        const label = meta
          ? meta.displayLabel((ev.args ?? {}) as Record<string, unknown>)
          : `${ev.toolName}()`;
        callLabelById.set(ev.toolCallId, label);
        spinner.start(truncateDisplay(label, 68));
        return;
      }

      if (ev.type === "tool_execution_end") {
        spinner.stop();
        const detail = ev.result?.details as Record<string, unknown> | undefined;
        const duration =
          ev.durationMs !== undefined ? ink.dim(` ${formatDuration(ev.durationMs)}`) : "";
        const icon = ev.isError ? ink.err("✗") : ink.ok("✓");
        let summary = "";
        if (ev.isError) {
          const firstText = ev.result?.content?.[0]?.text ?? "failed";
          summary = ` ${ink.err(truncateDisplay(String(firstText).replace(/\s+/g, " "), 64))}`;
        } else if (detail && typeof detail.lines === "number") {
          summary = ink.dim(` · ${detail.lines} lines`);
        } else if (detail && typeof detail.matches === "number") {
          summary = ink.dim(` · ${detail.matches} matches`);
        } else if (detail && typeof detail.exitCode === "number") {
          summary = ink.dim(` · exit ${detail.exitCode}`);
        }
        const label = truncateDisplay(callLabelById.get(ev.toolCallId) ?? ev.toolName, 64);
        callLabelById.delete(ev.toolCallId);
        console.log(`  ${icon} ${ink.muted(label)}${duration}${summary}`);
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

    // Bind Esc / Ctrl+C to instant mid-stream abort while a turn is running!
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

    // Ultra-calm single-line telemetry footer after each turn
    const turnMetrics: LoopMetrics | undefined = loop.lastMetrics ?? lastRunMetrics;
    if (turnMetrics) {
      const m = turnMetrics;
      const parts: string[] = [
        formatDuration(m.wallMs),
        `${formatTokens(m.context.inputTokens)} in / ${formatTokens(m.context.outputTokens)} out`,
      ];
      if (m.tools.logicalCalls > 0) {
        const earlyNote =
          m.tools.speculativeReused > 0
            ? ` · ⚡${m.tools.speculativeReused} early${m.overlapMs > 0 ? ` -${m.overlapMs}ms` : ""}`
            : "";
        parts.push(
          `${m.tools.logicalCalls} ${m.tools.logicalCalls === 1 ? "tool" : "tools"}${earlyNote}`,
        );
      }
      if (m.tools.retries > 0) parts.push(`${m.tools.retries} micro-retries`);
      if (m.tools.argumentRepairs > 0) parts.push(`${m.tools.argumentRepairs} schema-repairs`);
      if (m.context.maskedChars + m.context.spilledChars > 0) {
        parts.push(`-${formatTokens(m.context.maskedChars + m.context.spilledChars)} chars saved`);
      }
      if (m.reliability.stopReason === "aborted") parts.push("aborted");
      if (m.reliability.stopReason === "thrashing") parts.push("stopped by loop-guard");
      console.log(`\n${ink.dim(`  ─ ${parts.join(" · ")} ─`)}\n`);
    }
  };

  // Non-interactive single-shot print mode (`mosen -p "..."`)
  if (opts.printPrompt) {
    await runUserTurn(opts.printPrompt);
    return loop.stopReason === "failed" ? 1 : 0;
  }

  // Interactive Claude Code-style banner
  const printBanner = () => {
    const modeTag =
      sessionPermissionMode === "auto" ? ink.warn("permissions:auto") : ink.dim("permissions:ask");
    const headerLines = [
      `${ink.accentBold("✦ Mosen Code")} ${ink.dim(`v${CLI_VERSION}`)}   ${ink.dim("·")}   ${ink.muted("Mosen Harness v2")}`,
      `${ink.muted("Model:")} ${ink.primary(`${config!.provider} / ${config!.modelId}`)}   ${ink.dim("·")}   ${ink.muted("Thinking:")} ${ink.primary(config!.thinkingLevel)}   ${ink.dim("·")}   ${modeTag}`,
      `${ink.muted("Dir:")}   ${ink.primary(shortHome(opts.cwd))}${branch ? `  ${ink.accent(`(${branch})`)}` : ""}`,
    ];
    if (restoredMessages) {
      headerLines.push(
        `${ink.ok("↺")} ${ink.muted(`Resumed session ${sessionId} (${restoredMessages.length} messages)`)}`,
      );
    }
    console.log("");
    console.log(renderBox(headerLines, { width: Math.min(terminalWidth(), 88) }));
    console.log(
      `  ${ink.dim("Type a coding task, or /model · /thinking · /metrics · /resume · /help · Ctrl+C to exit")}\n`,
    );
  };

  printBanner();

  // Interactive REPL loop
  while (true) {
    const statusHint = `${config.modelId} · thinking:${config.thinkingLevel} · ${sessionPermissionMode === "auto" ? "auto-approve" : "ask"} · /help`;
    const raw = await readPromptInput({
      statusHint,
      history: promptHistory,
      slashCommands: SLASH_COMMANDS,
      placeholder: "Ask Mosen to read, debug, or edit this repo…",
    });

    if (raw === null) {
      console.log(
        `\n${ink.muted("Session saved.")} ${ink.dim(`Resume anytime with: mosen -r ${sessionId}`)}\n`,
      );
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
        console.log(
          `\n${ink.muted("Goodbye.")} ${ink.dim(`Resume with: mosen -r ${sessionId}`)}\n`,
        );
        return 0;
      }

      if (cmd === "/help") {
        console.log(
          `\n${renderBox(
            [
              `${ink.accent("/model")} [provider/model]    Switch active model (interactive picker if omitted)`,
              `${ink.accent("/thinking")} <off|low|med|hi> Adjust reasoning depth`,
              `${ink.accent("/metrics")}                   View Mosen Harness v2 speed & savings report`,
              `${ink.accent("/permissions")} <ask|auto>    Toggle edit/bash confirmation prompts`,
              `${ink.accent("/sessions")} / ${ink.accent("/resume")} [id]   List or resume saved sessions in this directory`,
              `${ink.accent("/config")}                    Show active config or re-run provider/key setup`,
              `${ink.accent("/clear")}                     Start a clean session`,
              `${ink.accent("/exit")}                      Save session and exit`,
              "",
              ink.dim(
                "Shortcuts: Tab completes /commands · \\ + Enter for multiline · Esc aborts mid-stream",
              ),
            ],
            { title: "Commands" },
          )}\n`,
        );
        continue;
      }

      if (cmd === "/clear") {
        sessionId = generateSessionId();
        sessionCreatedAt = Date.now();
        sessionTitle = "";
        restoredMessages = undefined;
        loop.reset();
        console.log(`\n${ink.ok("✓")} Started fresh session ${ink.dim(sessionId)}\n`);
        continue;
      }

      if (cmd === "/permissions") {
        if (arg === "auto" || arg === "ask") {
          sessionPermissionMode = arg;
        } else {
          sessionPermissionMode = sessionPermissionMode === "ask" ? "auto" : "ask";
        }
        console.log(`\n${ink.ok("✓")} Permission mode set to ${ink.bold(sessionPermissionMode)}\n`);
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
          (await selectOption<LoopThinkingLevel>("Select thinking level", [
            { value: "off", label: "off", hint: "fastest" },
            { value: "low", label: "low" },
            { value: "medium", label: "medium", hint: "balanced" },
            { value: "high", label: "high", hint: "deep reasoning" },
          ]));
        config = { ...config, thinkingLevel: chosen };
        loop.state.thinkingLevel = chosen;
        console.log(`\n${ink.ok("✓")} Thinking level: ${ink.bold(chosen)}\n`);
        continue;
      }

      if (cmd === "/model") {
        let nextModelSpec = arg;
        if (!nextModelSpec) {
          if (config.configuredModels.length > 0) {
            nextModelSpec = await selectOption(
              `Select model (${config.provider})`,
              config.configuredModels.map((entry) => ({
                value: entry.id,
                label: entry.label ? `${entry.label} (${entry.id})` : entry.id,
                hint: entry.id === config!.modelId ? "current" : entry.description,
              })),
            );
          } else {
            const candidates = listPresetModelsForProvider(config.models, config.provider).slice(
              0,
              12,
            );
            nextModelSpec = await selectOption(
              `Select model (${config.provider})`,
              candidates.map((id) => ({
                value: id,
                label: id,
                ...(id === config!.modelId ? { hint: "current" } : {}),
              })),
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
        });
        if (!refreshed) {
          console.log(`\n${ink.err("✗")} Could not resolve credentials for ${nextModelSpec}.\n`);
          continue;
        }
        config = refreshed;
        loop = createActiveLoop(config, loop.state.messages);
        console.log(
          `\n${ink.ok("✓")} Switched model to ${ink.bold(`${config.provider} / ${config.modelId}`)}\n`,
        );
        continue;
      }

      if (cmd === "/metrics") {
        console.log(
          `\n${renderBox(
            [
              `${ink.muted("Model turns:")}          ${ink.primary(String(cumulative.turns))}`,
              `${ink.muted("Tokens (in / out):")}    ${ink.primary(`${formatTokens(cumulative.inputTokens)} / ${formatTokens(cumulative.outputTokens)}`)}  ${ink.dim(`(cache read: ${formatTokens(cumulative.cacheReadTokens)})`)}`,
              `${ink.muted("Speculative early:")}    ${ink.ok(`${cumulative.speculativeReused} ${cumulative.speculativeReused === 1 ? "tool" : "tools"} reused`)}  ${ink.dim(`(${cumulative.overlapMs}ms I/O overlapped inside stream)`)}`,
              `${ink.muted("Auto self-healing:")}    ${ink.primary(`${cumulative.argumentRepairs} schema repairs · ${cumulative.retries} micro-retries · ${cumulative.thrashingNudges} loop nudges`)}`,
              `${ink.muted("Context saved:")}        ${ink.primary(`${formatTokens(cumulative.maskedChars)} masked · ${formatTokens(cumulative.spilledChars)} spilled`)}`,
            ],
            { title: "Mosen Harness v2 Session Metrics" },
          )}\n`,
        );
        continue;
      }

      if (cmd === "/sessions" || cmd === "/resume") {
        const list = listCliSessions(opts.cwd, 10);
        if (list.length === 0) {
          console.log(`\n${ink.muted("No saved sessions in this directory yet.")}\n`);
          continue;
        }
        if (cmd === "/sessions" && !arg) {
          console.log(
            `\n${renderBox(
              list.map(
                (s) =>
                  `${ink.accent(s.id.slice(0, 14))}  ${ink.primary(truncateDisplay(s.title, 42))}  ${ink.dim(`${s.messages.length} msgs`)}`,
              ),
              { title: "Saved Sessions (use /resume <id>)" },
            )}\n`,
          );
          continue;
        }
        const chosenId =
          arg ||
          (await selectOption(
            "Select session to resume",
            list.map((s) => ({
              value: s.id,
              label: `${s.id.slice(0, 14)} · ${truncateDisplay(s.title, 40)}`,
              hint: `${s.messages.length} msgs`,
            })),
          ));
        const loaded = loadCliSession(opts.cwd, chosenId);
        if (!loaded) {
          console.log(`\n${ink.err("✗")} Session "${chosenId}" not found.\n`);
          continue;
        }
        sessionId = loaded.id;
        sessionCreatedAt = loaded.createdAt;
        sessionTitle = loaded.title;
        loop = createActiveLoop(config, loaded.messages);
        console.log(
          `\n${ink.ok("↺")} Resumed session ${ink.bold(loaded.id)} (${loaded.messages.length} messages)\n`,
        );
        continue;
      }

      if (cmd === "/config") {
        console.log(
          `\n${renderBox(
            [
              `${ink.muted("Provider:")}     ${ink.primary(config.provider)}`,
              `${ink.muted("Model:")}        ${ink.primary(config.modelId)}`,
              ...(config.baseUrl
                ? [`${ink.muted("Endpoint:")}     ${ink.primary(config.baseUrl)}`]
                : []),
              `${ink.muted("Credential:")}   ${ink.primary(config.source)}`,
              `${ink.muted("Settings:")}     ${ink.dim(shortHome(globalSettingsPath()))}`,
            ],
            { title: "Active Configuration" },
          )}\n`,
        );
        const action = await selectOption<"keep" | "reconfigure">("", [
          { value: "keep", hotkey: "k", label: "Keep current config" },
          { value: "reconfigure", hotkey: "r", label: "Configure new provider / API key" },
        ]);
        if (action === "reconfigure") {
          const next = await runFirstTimeSetup(opts.cwd);
          if (next) {
            config = next;
            loop = createActiveLoop(config, loop.state.messages);
          }
        }
        continue;
      }

      console.log(
        `\n${ink.warn("Unknown command:")} ${cmd}. Type ${ink.accent("/help")} for commands.\n`,
      );
      continue;
    }

    await runUserTurn(input);
  }
}
