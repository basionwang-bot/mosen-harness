import type { LoopMetrics, LoopThinkingLevel } from "@mosen/harness";
import type { ThemeMode } from "../theme.js";

export interface SlashCommandItem {
  name: string;
  description: string;
}

export const SLASH_COMMANDS: readonly SlashCommandItem[] = [
  { name: "/login", description: "Sign in to Mosen Account or add DeepSeek / API Key" },
  { name: "/model", description: "Switch model across all connected providers" },
  { name: "/thinking", description: "Adjust reasoning effort (off | low | medium | high)" },
  { name: "/theme", description: "Switch Cobalt Blue terminal theme (auto | dark | light)" },
  { name: "/metrics", description: "View Mosen Harness v2 speed & savings report" },
  { name: "/permissions", description: "Toggle ask / auto mode (or press Shift+Tab)" },
  { name: "/sessions", description: "List saved sessions in this directory" },
  { name: "/resume", description: "Resume a saved session" },
  { name: "/config", description: "Inspect active credentials and saved providers" },
  { name: "/logout", description: "Sign out of Mosen Account" },
  { name: "/clear", description: "Start a clean session" },
  { name: "/help", description: "Show commands and shortcuts" },
  { name: "/exit", description: "Save session and exit" },
];

export interface ToolCallItem {
  id: string;
  toolName: string;
  label: string;
  verb: string;
  target: string;
  status: "running" | "done" | "error";
  meta?: string;
  durationMs?: number;
  speculative?: boolean;
  previewLines?: string[];
  startedAt: number;
}

export interface TurnSummaryData {
  wallMs: number;
  inputTokens: number;
  outputTokens: number;
  logicalCalls: number;
  speculativeReused: number;
  overlapMs: number;
  retries: number;
  argumentRepairs: number;
  savedChars: number;
  stopReason?: string;
}

export type HistoryEntry =
  | {
      id: string;
      kind: "banner";
      version: string;
      modelId: string;
      provider: string;
      thinkingLevel: LoopThinkingLevel;
      cwdDisplay: string;
      branch?: string;
      dirty?: boolean;
      accountLabel?: string;
      resumedNote?: string;
    }
  | {
      id: string;
      kind: "user";
      text: string;
      pasteSummary?: string;
    }
  | {
      id: string;
      kind: "turn";
      tools: ToolCallItem[];
      assistantText: string;
      errorMessage?: string;
      summary?: TurnSummaryData;
    }
  | {
      id: string;
      kind: "notice";
      tone: "ok" | "warn" | "err" | "info";
      text: string;
      detail?: string;
    }
  | {
      id: string;
      kind: "card";
      title: string;
      subtitle?: string;
      rows: Array<{ label: string; value: string; accent?: boolean }>;
      footer?: string;
    };

export interface PendingApproval {
  toolName: string;
  verb: string;
  summary: string;
  warning?: string;
  oldText?: string;
  newText?: string;
  resolve: (verdict: "once" | "session" | "deny") => void;
}

export interface PickerChoice<T extends string = string> {
  value: T;
  label: string;
  hint?: string;
  hotkey?: string;
}

export interface ActivePickerModal {
  title: string;
  subtitle?: string;
  choices: PickerChoice[];
  defaultIndex?: number;
  searchable?: boolean;
  onSelect: (value: string) => void;
  onCancel: () => void;
}

export interface CumulativeMetrics {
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

export function emptyCumulative(): CumulativeMetrics {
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

export function accumulateMetrics(acc: CumulativeMetrics, m: LoopMetrics): void {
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

export type ActiveThemeState = {
  mode: ThemeMode;
};
