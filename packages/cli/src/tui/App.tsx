import { homedir } from "node:os";
import type { LoopMessage, LoopMetrics, LoopThinkingLevel } from "@mosen/harness";
import { MosenAgentLoop } from "@mosen/harness";
import { Box, Static, useApp, useWindowSize } from "ink";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CliConfigOverrides, ResolvedCliConfig } from "../config.js";
import {
  globalSettingsPath,
  listPresetModelsForProvider,
  resolveCliConfig,
  saveGlobalSettings,
} from "../config.js";
import { buildSystemPrompt, CLI_VERSION } from "../print.js";
import {
  FileToolOutputStore,
  generateSessionId,
  listCliSessions,
  loadCliSession,
  saveCliSession,
} from "../session.js";
import type { ThemeMode } from "../theme.js";
import {
  formatTokens,
  getInkColors,
  getResolvedTheme,
  setThemeMode,
  truncateDisplay,
} from "../theme.js";
import { CLI_TOOL_META, createCliTools } from "../tools.js";
import { Composer } from "./Composer.js";
import { ApprovalModal, FirstRunSetupModal, PickerModal } from "./Overlays.js";
import { HistoryItemView, LiveTurnView, StatusBar } from "./TurnViews.js";
import type {
  ActivePickerModal,
  CumulativeMetrics,
  HistoryEntry,
  PendingApproval,
  ToolCallItem,
} from "./types.js";
import { accumulateMetrics, emptyCumulative, SLASH_COMMANDS } from "./types.js";

function shortHome(dirPath: string): string {
  const home = homedir();
  return dirPath.startsWith(home) ? `~${dirPath.slice(home.length)}` : dirPath;
}

function extractBashPreview(text: string): string[] {
  const lines = text
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith("[exit code:"));
  if (lines.length === 0) return [];
  if (lines.length <= 2) return lines;
  const highlights = lines.filter((l) => /pass|fail|error|warn|✓|✗|✖|ℹ/i.test(l));
  return (highlights.length > 0 ? highlights : lines).slice(-2);
}

export interface MosenTuiAppProps {
  cwd: string;
  initialConfig?: ResolvedCliConfig;
  overrides: CliConfigOverrides;
  gitBranch?: string;
  gitDirty?: boolean;
  initialSession?: {
    id: string;
    createdAt: number;
    title: string;
    messages: LoopMessage[];
  };
  onExitCode: (code: number) => void;
}

export function MosenTuiApp(props: MosenTuiAppProps) {
  const { cwd, overrides, gitBranch, gitDirty, onExitCode } = props;
  const { exit } = useApp();
  const { columns } = useWindowSize();
  const width = Math.max(58, Math.min(114, (columns || 92) - 1));

  const nextIdRef = useRef(1);
  const nextId = useCallback(() => {
    const id = `h-${nextIdRef.current}`;
    nextIdRef.current += 1;
    return id;
  }, []);

  const [config, setConfig] = useState<ResolvedCliConfig | undefined>(props.initialConfig);
  const [needsSetup, setNeedsSetup] = useState<boolean>(!props.initialConfig);
  const [themeVersion, setThemeVersion] = useState<number>(0);
  const [permissionMode, setPermissionMode] = useState<"ask" | "auto">(
    props.initialConfig?.permissionMode ?? "ask",
  );
  const permissionModeRef = useRef<"ask" | "auto">(permissionMode);
  permissionModeRef.current = permissionMode;

  const sessionRef = useRef({
    id: props.initialSession?.id ?? generateSessionId(),
    createdAt: props.initialSession?.createdAt ?? Date.now(),
    title: props.initialSession?.title ?? "",
  });

  const cumulativeRef = useRef<CumulativeMetrics>(emptyCumulative());
  const [ctxTokens, setCtxTokens] = useState<number>(0);
  const [promptHistory, setPromptHistory] = useState<string[]>([]);

  const [history, setHistory] = useState<HistoryEntry[]>(() => {
    if (!props.initialConfig) return [];
    return [
      {
        id: "h-0",
        kind: "banner",
        version: CLI_VERSION,
        modelId: props.initialConfig.modelId,
        provider: props.initialConfig.provider,
        thinkingLevel: props.initialConfig.thinkingLevel,
        cwdDisplay: shortHome(cwd),
        branch: gitBranch,
        dirty: gitDirty,
        ...(props.initialSession
          ? {
              resumedNote: `Resumed session ${props.initialSession.id.slice(0, 14)} (${props.initialSession.messages.length} msgs)`,
            }
          : {}),
      },
    ];
  });

  const pushHistory = useCallback((...entries: HistoryEntry[]) => {
    setHistory((prev) => [...prev, ...entries]);
  }, []);

  // Live streaming turn state
  const [isBusy, setIsBusy] = useState<boolean>(false);
  const isBusyRef = useRef<boolean>(false);
  const [phase, setPhase] = useState<string>("Thinking");
  const [phaseStartedAt, setPhaseStartedAt] = useState<number>(Date.now());
  const [liveTools, setLiveTools] = useState<ToolCallItem[]>([]);
  const liveToolsRef = useRef<ToolCallItem[]>([]);
  const [streamingText, setStreamingText] = useState<string>("");
  const streamingTextRef = useRef<string>("");
  const turnErrorRef = useRef<string | undefined>(undefined);
  const lastRunMetricsRef = useRef<LoopMetrics | undefined>(undefined);

  // Type-ahead queue while streaming
  const [queuedPrompts, setQueuedPrompts] = useState<string[]>([]);
  const queuedPromptsRef = useRef<Array<{ text: string; pasteSummary?: string }>>([]);

  // Declarative overlays
  const [pendingApproval, setPendingApproval] = useState<PendingApproval | undefined>(undefined);
  const [activePicker, setActivePicker] = useState<ActivePickerModal | undefined>(undefined);

  // Smooth spinner timer ONLY while busy (zero idle CPU!)
  const [spinnerTick, setSpinnerTick] = useState<{ frame: number; now: number }>({
    frame: 0,
    now: Date.now(),
  });
  useEffect(() => {
    if (!isBusy) return;
    const timer = setInterval(() => {
      setSpinnerTick((prev) => ({ frame: prev.frame + 1, now: Date.now() }));
    }, 90);
    return () => clearInterval(timer);
  }, [isBusy]);

  const colors = getInkColors(getResolvedTheme());
  void themeVersion;

  const systemPrompt = useMemo(() => buildSystemPrompt(cwd, gitBranch), [cwd, gitBranch]);
  const outputStoreRef = useRef<FileToolOutputStore>(
    new FileToolOutputStore(sessionRef.current.id),
  );
  const loopRef = useRef<MosenAgentLoop | undefined>(undefined);

  const buildLoop = useCallback(
    (activeCfg: ResolvedCliConfig, seedMessages?: LoopMessage[]) => {
      const store = new FileToolOutputStore(sessionRef.current.id);
      outputStoreRef.current = store;

      const tools = createCliTools(cwd, store, sessionRef.current.id, {
        requestApproval: async (toolName, args) => {
          if (permissionModeRef.current === "auto") return { allowed: true };
          const meta = CLI_TOOL_META[toolName];
          const preview = meta?.previewApproval?.(cwd, args);
          const verb = meta?.verb ?? toolName.toUpperCase();
          const summary = preview?.summary ?? meta?.targetLabel(args) ?? toolName;

          const verdict = await new Promise<"once" | "session" | "deny">((resolve) => {
            setPendingApproval({
              toolName,
              verb,
              summary,
              warning: preview?.warning,
              oldText: preview?.oldText,
              newText: preview?.newText,
              resolve,
            });
          });
          setPendingApproval(undefined);

          if (verdict === "session") {
            permissionModeRef.current = "auto";
            setPermissionMode("auto");
            return { allowed: true };
          }
          if (verdict === "once") return { allowed: true };
          return { allowed: false, reason: "User denied permission for this action." };
        },
      });

      const loop = new MosenAgentLoop({
        sessionId: sessionRef.current.id,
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
          store,
        },
        thrashing: {
          enabled: true,
          repeatThreshold: 2,
          maxStrikes: 2,
          onThrashing: (ev) => {
            pushHistory({
              id: nextId(),
              kind: "notice",
              tone: "warn",
              text: `Loop guard (${ev.kind} on ${ev.toolName})`,
              detail: "nudging strategy",
            });
            return undefined;
          },
        },
        onMetrics: (m) => {
          lastRunMetricsRef.current = m;
          accumulateMetrics(cumulativeRef.current, m);
          if (m.context.inputTokens > 0) setCtxTokens(m.context.inputTokens);
        },
        initialState: {
          systemPrompt,
          model: activeCfg.model,
          thinkingLevel: activeCfg.thinkingLevel,
          tools,
          ...(seedMessages ? { messages: seedMessages } : {}),
        },
      });

      loop.subscribe((ev) => {
        if (ev.type === "turn_start") {
          setPhase("Thinking");
          setPhaseStartedAt(Date.now());
          if (
            streamingTextRef.current.trim().length > 0 &&
            !streamingTextRef.current.endsWith("\n\n")
          ) {
            streamingTextRef.current = `${streamingTextRef.current.trimEnd()}\n\n`;
            setStreamingText(streamingTextRef.current);
          }
          return;
        }
        if (ev.type === "message_update") {
          const sub = ev.assistantMessageEvent;
          if (sub.type === "thinking_start" || sub.type === "thinking_delta") {
            setPhase("Reasoning");
          } else if (sub.type === "toolcall_start") {
            setPhase("Preparing tool");
          } else if (sub.type === "text_delta" && sub.delta) {
            setPhase("Streaming");
            streamingTextRef.current += sub.delta;
            setStreamingText(streamingTextRef.current);
          }
          return;
        }
        if (ev.type === "message_end" && ev.message.role === "assistant") {
          if (ev.message.errorMessage) {
            turnErrorRef.current = ev.message.errorMessage;
          }
          return;
        }
        if (ev.type === "tool_execution_start") {
          const meta = CLI_TOOL_META[ev.toolName];
          const argsObj = (ev.args ?? {}) as Record<string, unknown>;
          const verb = meta?.verb ?? ev.toolName.slice(0, 5).toUpperCase();
          const target = meta ? meta.targetLabel(argsObj) : ev.toolName;
          const item: ToolCallItem = {
            id: ev.toolCallId,
            toolName: ev.toolName,
            verb,
            target,
            status: "running",
            startedAt: Date.now(),
          };
          liveToolsRef.current = [...liveToolsRef.current, item];
          setLiveTools(liveToolsRef.current);
          setPhase(`${verb} ${truncateDisplay(target, 42)}`);
          return;
        }
        if (ev.type === "tool_execution_end") {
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

          liveToolsRef.current = liveToolsRef.current.map((t) => {
            if (t.id !== ev.toolCallId) return t;
            const uiElapsed = Date.now() - t.startedAt;
            const speculative =
              !ev.isError &&
              ev.durationMs !== undefined &&
              ev.durationMs >= 4 &&
              uiElapsed < ev.durationMs * 0.5;
            return {
              ...t,
              status: ev.isError ? "error" : "done",
              meta: metaText,
              durationMs: ev.durationMs,
              speculative,
              previewLines,
            };
          });
          setLiveTools(liveToolsRef.current);
        }
      });

      loopRef.current = loop;
      return loop;
    },
    [cwd, nextId, pushHistory, systemPrompt],
  );

  // Initialize loop once on mount when config is available
  useEffect(() => {
    if (config && !loopRef.current) {
      buildLoop(config, props.initialSession?.messages);
    }
  }, [buildLoop, config, props.initialSession?.messages]);

  const persistSession = useCallback(() => {
    if (!config || !loopRef.current) return;
    try {
      saveCliSession({
        version: 1,
        id: sessionRef.current.id,
        cwd,
        provider: config.provider,
        modelId: config.modelId,
        title: sessionRef.current.title || "Untitled session",
        createdAt: sessionRef.current.createdAt,
        updatedAt: Date.now(),
        messages: loopRef.current.state.messages,
      });
    } catch {
      // Non-fatal persistence error.
    }
  }, [config, cwd]);

  const handleExit = useCallback(() => {
    persistSession();
    pushHistory({
      id: nextId(),
      kind: "notice",
      tone: "info",
      text: "Session saved",
      detail: `mosen -r ${sessionRef.current.id}`,
    });
    onExitCode(0);
    setTimeout(() => exit(), 30);
  }, [exit, nextId, onExitCode, persistSession, pushHistory]);

  const runUserTurn = useCallback(
    async (userText: string, pasteSummary?: string) => {
      const loop = loopRef.current;
      if (!loop) return;
      if (!sessionRef.current.title) {
        sessionRef.current.title = userText.replace(/\s+/g, " ").slice(0, 64);
      }

      pushHistory({
        id: nextId(),
        kind: "user",
        text: userText,
        ...(pasteSummary ? { pasteSummary } : {}),
      });

      isBusyRef.current = true;
      setIsBusy(true);
      setPhase("Thinking");
      setPhaseStartedAt(Date.now());
      liveToolsRef.current = [];
      setLiveTools([]);
      streamingTextRef.current = "";
      setStreamingText("");
      turnErrorRef.current = undefined;
      lastRunMetricsRef.current = undefined;

      try {
        await loop.prompt(userText);
      } catch (err) {
        turnErrorRef.current = err instanceof Error ? err.message : String(err);
      } finally {
        const m = loop.lastMetrics ?? lastRunMetricsRef.current;
        pushHistory({
          id: nextId(),
          kind: "turn",
          tools: liveToolsRef.current,
          assistantText: streamingTextRef.current,
          errorMessage: turnErrorRef.current,
          ...(m
            ? {
                summary: {
                  wallMs: m.wallMs,
                  inputTokens: m.context.inputTokens,
                  outputTokens: m.context.outputTokens,
                  logicalCalls: m.tools.logicalCalls,
                  speculativeReused: m.tools.speculativeReused,
                  overlapMs: m.overlapMs,
                  retries: m.tools.retries,
                  argumentRepairs: m.tools.argumentRepairs,
                  savedChars: m.context.maskedChars + m.context.spilledChars,
                  stopReason: m.reliability.stopReason,
                },
              }
            : {}),
        });

        liveToolsRef.current = [];
        setLiveTools([]);
        streamingTextRef.current = "";
        setStreamingText("");
        isBusyRef.current = false;
        setIsBusy(false);
        persistSession();

        // Drain next queued follow-up if the user typed ahead while streaming
        const nextQueued = queuedPromptsRef.current.shift();
        setQueuedPrompts(queuedPromptsRef.current.map((q) => q.pasteSummary ?? q.text));
        if (nextQueued) {
          void runUserTurn(nextQueued.text, nextQueued.pasteSummary);
        }
      }
    },
    [nextId, persistSession, pushHistory],
  );

  const handleAbort = useCallback(() => {
    queuedPromptsRef.current = [];
    setQueuedPrompts([]);
    loopRef.current?.abort();
  }, []);

  const applyModelSwitch = useCallback(
    (nextModelSpec: string) => {
      if (!config) return;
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

      const refreshed = resolveCliConfig(cwd, {
        ...overrides,
        provider: knownProviderPrefix ? undefined : config.provider,
        model: nextModelSpec,
        thinkingLevel: config.thinkingLevel,
        permissionMode: permissionModeRef.current,
        theme: config.theme,
      });

      if (!refreshed) {
        pushHistory({
          id: nextId(),
          kind: "notice",
          tone: "err",
          text: `Could not resolve credentials for ${nextModelSpec}`,
        });
        return;
      }
      const existingMsgs = loopRef.current?.state.messages;
      setConfig(refreshed);
      buildLoop(refreshed, existingMsgs);
      pushHistory({
        id: nextId(),
        kind: "notice",
        tone: "ok",
        text: `Switched model to ${refreshed.modelId}`,
        detail: refreshed.provider,
      });
    },
    [buildLoop, config, cwd, nextId, overrides, pushHistory],
  );

  const handleSlashCommand = useCallback(
    (input: string) => {
      if (!config) return;
      const [cmd, ...rest] = input.split(/\s+/);
      const arg = rest.join(" ").trim();

      if (cmd === "/exit" || cmd === "/quit") {
        handleExit();
        return;
      }

      if (cmd === "/help") {
        pushHistory({
          id: nextId(),
          kind: "card",
          title: "Commands",
          subtitle: `Mosen Code v${CLI_VERSION}`,
          rows: SLASH_COMMANDS.map((c) => ({
            label: c.name,
            value: c.description,
            accent: true,
          })),
          footer:
            "Shortcuts: / live menu · Tab complete · Shift+Enter newline · Cmd+V paste · Esc abort",
        });
        return;
      }

      if (cmd === "/clear") {
        sessionRef.current = { id: generateSessionId(), createdAt: Date.now(), title: "" };
        cumulativeRef.current.lastContextTokens = 0;
        setCtxTokens(0);
        loopRef.current?.reset();
        pushHistory({
          id: nextId(),
          kind: "notice",
          tone: "ok",
          text: "Started fresh session",
          detail: sessionRef.current.id,
        });
        return;
      }

      if (cmd === "/permissions") {
        const nextMode: "ask" | "auto" =
          arg === "auto" || arg === "ask"
            ? arg
            : permissionModeRef.current === "ask"
              ? "auto"
              : "ask";
        permissionModeRef.current = nextMode;
        setPermissionMode(nextMode);
        pushHistory({
          id: nextId(),
          kind: "notice",
          tone: "ok",
          text: `Permission mode set to ${nextMode}`,
        });
        return;
      }

      if (cmd === "/theme") {
        const applyTheme = (chosen: ThemeMode) => {
          setThemeMode(chosen);
          setConfig((prev) => (prev ? { ...prev, theme: chosen } : prev));
          setThemeVersion((v) => v + 1);
          try {
            saveGlobalSettings({ theme: chosen });
          } catch {
            // Non-fatal persistence error.
          }
          pushHistory({
            id: nextId(),
            kind: "notice",
            tone: "ok",
            text: `Theme set to ${chosen}`,
            detail: `resolved: ${getResolvedTheme()}`,
          });
        };
        const lower = arg.toLowerCase();
        if (lower === "auto" || lower === "dark" || lower === "light") {
          applyTheme(lower);
          return;
        }
        setActivePicker({
          title: "Select terminal palette",
          searchable: false,
          defaultIndex: config.theme === "dark" ? 1 : config.theme === "light" ? 2 : 0,
          choices: [
            { value: "auto", label: "auto", hint: `detected: ${getResolvedTheme()}` },
            { value: "dark", label: "dark", hint: "Obsidian Ink + Warm Clay" },
            { value: "light", label: "light", hint: "Warm Paper + Terracotta" },
          ],
          onSelect: (val) => {
            setActivePicker(undefined);
            applyTheme(val as ThemeMode);
          },
          onCancel: () => setActivePicker(undefined),
        });
        return;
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
        const applyThink = (chosen: LoopThinkingLevel) => {
          setConfig((prev) => (prev ? { ...prev, thinkingLevel: chosen } : prev));
          if (loopRef.current) loopRef.current.state.thinkingLevel = chosen;
          pushHistory({
            id: nextId(),
            kind: "notice",
            tone: "ok",
            text: `Thinking effort set to ${chosen}`,
          });
        };
        const direct = alias[arg.toLowerCase()];
        if (direct) {
          applyThink(direct);
          return;
        }
        setActivePicker({
          title: "Select thinking effort",
          searchable: false,
          defaultIndex: ["off", "low", "medium", "high"].indexOf(config.thinkingLevel),
          choices: [
            { value: "off", label: "off", hint: "fastest" },
            { value: "low", label: "low", hint: "light reasoning" },
            { value: "medium", label: "medium", hint: "balanced" },
            { value: "high", label: "high", hint: "deep reasoning" },
          ],
          onSelect: (val) => {
            setActivePicker(undefined);
            applyThink(val as LoopThinkingLevel);
          },
          onCancel: () => setActivePicker(undefined),
        });
        return;
      }

      if (cmd === "/model") {
        if (arg) {
          applyModelSwitch(arg);
          return;
        }
        if (config.configuredModels.length > 0) {
          const curIdx = Math.max(
            0,
            config.configuredModels.findIndex((e) => e.id === config.modelId),
          );
          setActivePicker({
            title: `Select Model (${config.provider})`,
            searchable: true,
            defaultIndex: curIdx,
            choices: config.configuredModels.map((entry) => ({
              value: entry.id,
              label: entry.label ? `${entry.label}  ${entry.id}` : entry.id,
              hint: entry.id === config.modelId ? "current" : entry.description,
            })),
            onSelect: (val) => {
              setActivePicker(undefined);
              applyModelSwitch(val);
            },
            onCancel: () => setActivePicker(undefined),
          });
          return;
        }
        const candidates = listPresetModelsForProvider(config.models, config.provider).slice(0, 24);
        const curIdx = Math.max(0, candidates.indexOf(config.modelId));
        setActivePicker({
          title: `Select Model (${config.provider})`,
          searchable: candidates.length > 6,
          defaultIndex: curIdx,
          choices: candidates.map((id) => ({
            value: id,
            label: id,
            ...(id === config.modelId ? { hint: "current" } : {}),
          })),
          onSelect: (val) => {
            setActivePicker(undefined);
            applyModelSwitch(val);
          },
          onCancel: () => setActivePicker(undefined),
        });
        return;
      }

      if (cmd === "/metrics") {
        const c = cumulativeRef.current;
        pushHistory({
          id: nextId(),
          kind: "card",
          title: "Mosen Harness v2 Metrics",
          subtitle: `session ${sessionRef.current.id.slice(0, 12)}`,
          rows: [
            { label: "Model turns", value: String(c.turns) },
            {
              label: "Tokens (in / out)",
              value: `${formatTokens(c.inputTokens)} / ${formatTokens(c.outputTokens)}  (cache read: ${formatTokens(c.cacheReadTokens)})`,
            },
            {
              label: "Speculative early",
              value: `⚡ ${c.speculativeReused} reused  (${c.overlapMs}ms I/O overlapped inside stream)`,
              accent: true,
            },
            {
              label: "Self-healing",
              value: `${c.argumentRepairs} schema repairs · ${c.retries} micro-retries · ${c.thrashingNudges} loop nudges`,
            },
            {
              label: "Context saved",
              value: `${formatTokens(c.maskedChars)} masked · ${formatTokens(c.spilledChars)} spilled`,
            },
          ],
        });
        return;
      }

      if (cmd === "/sessions" || cmd === "/resume") {
        const list = listCliSessions(cwd, 12);
        if (list.length === 0) {
          pushHistory({
            id: nextId(),
            kind: "notice",
            tone: "info",
            text: "No saved sessions in this directory yet.",
          });
          return;
        }
        const doResume = (id: string) => {
          const loaded = loadCliSession(cwd, id);
          if (!loaded) {
            pushHistory({
              id: nextId(),
              kind: "notice",
              tone: "err",
              text: `Session "${id}" not found.`,
            });
            return;
          }
          sessionRef.current = { id: loaded.id, createdAt: loaded.createdAt, title: loaded.title };
          buildLoop(config, loaded.messages);
          pushHistory({
            id: nextId(),
            kind: "notice",
            tone: "ok",
            text: `Resumed session ${loaded.id.slice(0, 14)}`,
            detail: `${loaded.messages.length} msgs`,
          });
        };
        if (cmd === "/sessions" && !arg) {
          pushHistory({
            id: nextId(),
            kind: "card",
            title: "Saved Sessions",
            subtitle: "use /resume",
            rows: list.map((s) => ({
              label: s.id.slice(0, 14),
              value: `${truncateDisplay(s.title, 44)}  (${s.messages.length} msgs)`,
              accent: true,
            })),
          });
          return;
        }
        if (arg) {
          doResume(arg);
          return;
        }
        setActivePicker({
          title: "Resume saved session",
          searchable: list.length > 6,
          choices: list.map((s) => ({
            value: s.id,
            label: `${s.id.slice(0, 12)}  ${truncateDisplay(s.title, 42)}`,
            hint: `${s.messages.length} msgs`,
          })),
          onSelect: (val) => {
            setActivePicker(undefined);
            doResume(val);
          },
          onCancel: () => setActivePicker(undefined),
        });
        return;
      }

      if (cmd === "/config") {
        pushHistory({
          id: nextId(),
          kind: "card",
          title: "Active Configuration",
          rows: [
            { label: "Provider", value: config.provider },
            { label: "Model", value: config.modelId },
            ...(config.baseUrl ? [{ label: "Endpoint", value: config.baseUrl }] : []),
            { label: "Theme", value: `${config.theme} (${getResolvedTheme()})` },
            { label: "Credential", value: config.source },
            { label: "Settings", value: shortHome(globalSettingsPath()) },
          ],
        });
        setActivePicker({
          title: "Configuration Action",
          searchable: false,
          choices: [
            { value: "keep", hotkey: "k", label: "Keep current configuration" },
            { value: "reconfigure", hotkey: "r", label: "Configure new provider / API key" },
          ],
          onSelect: (val) => {
            setActivePicker(undefined);
            if (val === "reconfigure") setNeedsSetup(true);
          },
          onCancel: () => setActivePicker(undefined),
        });
        return;
      }

      pushHistory({
        id: nextId(),
        kind: "notice",
        tone: "warn",
        text: `Unknown command: ${cmd}`,
        detail: "type /help",
      });
    },
    [applyModelSwitch, buildLoop, config, cwd, handleExit, nextId, pushHistory],
  );

  const handleSubmit = useCallback(
    (text: string, pasteSummary?: string) => {
      const trimmed = text.trim();
      if (!trimmed) return;

      setPromptHistory((prev) => {
        const next = [...prev, pasteSummary ?? trimmed];
        return next.length > 100 ? next.slice(-100) : next;
      });

      if (trimmed.startsWith("/")) {
        if (isBusyRef.current && trimmed !== "/exit" && trimmed !== "/quit") {
          pushHistory({
            id: nextId(),
            kind: "notice",
            tone: "warn",
            text: "Wait for the current turn to finish (or press Esc) before running slash commands.",
          });
          return;
        }
        handleSlashCommand(trimmed);
        return;
      }

      if (isBusyRef.current) {
        queuedPromptsRef.current.push({ text: trimmed, pasteSummary });
        setQueuedPrompts(queuedPromptsRef.current.map((q) => q.pasteSummary ?? q.text));
        return;
      }

      void runUserTurn(trimmed, pasteSummary);
    },
    [handleSlashCommand, nextId, pushHistory, runUserTurn],
  );

  const ctxWindow = config?.model.contextWindow || 128_000;
  const ctxPct = ctxTokens > 0 ? Math.min(100, Math.round((ctxTokens / ctxWindow) * 100)) : 0;

  if (needsSetup) {
    return (
      <Box flexDirection="column" paddingTop={1} width={width}>
        <FirstRunSetupModal
          cwd={cwd}
          colors={colors}
          width={width}
          onComplete={(resolved) => {
            setThemeMode(resolved.theme);
            setConfig(resolved);
            setPermissionMode(resolved.permissionMode);
            setNeedsSetup(false);
            buildLoop(resolved);
            pushHistory({
              id: nextId(),
              kind: "banner",
              version: CLI_VERSION,
              modelId: resolved.modelId,
              provider: resolved.provider,
              thinkingLevel: resolved.thinkingLevel,
              cwdDisplay: shortHome(cwd),
              branch: gitBranch,
              dirty: gitDirty,
            });
          }}
          onCancel={() => {
            if (config) {
              setNeedsSetup(false);
            } else {
              onExitCode(0);
              exit();
            }
          }}
        />
      </Box>
    );
  }

  const hasModal = Boolean(pendingApproval || activePicker);

  return (
    <Box flexDirection="column" width={width}>
      {/* Immutable scrollback history — rendered once natively into terminal scrollback */}
      <Static items={history}>
        {(entry) => <HistoryItemView key={entry.id} entry={entry} colors={colors} width={width} />}
      </Static>

      {/* Active live turn (in-place tool cards + smooth streaming Markdown + spinner) */}
      {isBusy ? (
        <LiveTurnView
          phase={phase}
          phaseStartedAt={phaseStartedAt}
          tools={liveTools}
          streamingText={streamingText}
          queuedPrompts={queuedPrompts}
          colors={colors}
          width={width}
          spinnerFrame={spinnerTick.frame}
          nowMs={spinnerTick.now}
        />
      ) : null}

      {/* Interactive Modal (Approval Diff or Searchable Picker) OR Always-Mounted Composer */}
      {pendingApproval ? (
        <ApprovalModal approval={pendingApproval} colors={colors} width={width} />
      ) : activePicker ? (
        <PickerModal modal={activePicker} colors={colors} width={width} />
      ) : (
        <Composer
          colors={colors}
          width={width}
          isActive={!hasModal}
          isBusy={isBusy}
          queuedCount={queuedPrompts.length}
          history={promptHistory}
          slashCommands={SLASH_COMMANDS}
          onSubmit={handleSubmit}
          onAbort={handleAbort}
          onExit={handleExit}
        />
      )}

      {/* Persistent single-line bottom status bar */}
      {config ? (
        <StatusBar
          modelId={config.modelId}
          thinkingLevel={config.thinkingLevel}
          permissionMode={permissionMode}
          ctxPct={ctxPct}
          isBusy={isBusy}
          colors={colors}
          width={width}
        />
      ) : null}
    </Box>
  );
}
