import { createHash } from "node:crypto";
import type {
  LoopMessage,
  ThrashingDecision,
  ThrashingEvent,
  ThrashingGuardOptions,
} from "./types.js";

const DEFAULT_RECOVERY_NUDGE =
  "Repeated tool failure detected. Stop repeating the same call. Re-read the latest error carefully, change your arguments or strategy, or ask the user for clarification.";

interface TurnFailureRecord {
  key: string;
  toolName: string;
  argsHash: string;
  isError: boolean;
  turnIndex: number;
}

export function canonicalizeJsonValue(value: unknown, depth = 0): unknown {
  if (depth > 8 || value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((item) => canonicalizeJsonValue(item, depth + 1));
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(value as Record<string, unknown>).sort()) {
    sorted[key] = canonicalizeJsonValue((value as Record<string, unknown>)[key], depth + 1);
  }
  return sorted;
}

export function hashCanonicalToolArgs(
  toolName: string,
  args: unknown,
  salt: string,
): { key: string; argsHash: string } {
  const serialized = JSON.stringify(canonicalizeJsonValue(args)) ?? "";
  const argsHash = createHash("sha256")
    .update(salt)
    .update("\0")
    .update(toolName)
    .update("\0")
    .update(serialized)
    .digest("hex")
    .slice(0, 16);
  return { key: `${toolName}:${argsHash}`, argsHash };
}

export interface ThrashingAssessment {
  triggered: boolean;
  event?: ThrashingEvent;
  decision?: ThrashingDecision;
}

/**
 * Run-local detector for repetitive failing tool loops, consecutive failure turns,
 * and A-B-A-B cross-turn failure oscillations.
 *
 * Counts failing tool signatures across DISTINCT turns (never penalizing legitimate
 * same-turn parallel sibling multiplicity), resets streaks and strikes after clean
 * successful turns or explicit user intervention.
 */
export class ThrashingGuard {
  private readonly enabled: boolean;
  private readonly repeatThreshold: number;
  private readonly windowThreshold: number;
  private readonly windowSize: number;
  private readonly errorStreakThreshold: number;
  private readonly maxStrikes: number;
  private readonly onThrashing?: ThrashingGuardOptions["onThrashing"];
  private readonly runSalt: string;

  private readonly turnHistory: TurnFailureRecord[] = [];
  private consecutiveErrorTurns = 0;
  private strikes = 0;
  private totalEvents = 0;
  private totalNudges = 0;
  private totalBreaks = 0;

  constructor(options: ThrashingGuardOptions = {}, runSalt = "mosen-run") {
    this.enabled = options.enabled !== false;
    this.repeatThreshold = Math.max(2, options.repeatThreshold ?? 2);
    this.windowThreshold = Math.max(2, options.windowThreshold ?? 3);
    this.windowSize = Math.max(4, options.windowSize ?? 8);
    this.errorStreakThreshold = Math.max(2, options.errorStreakThreshold ?? 3);
    this.maxStrikes = Math.max(1, options.maxStrikes ?? 2);
    this.onThrashing = options.onThrashing;
    this.runSalt = runSalt;
  }

  get stats() {
    return {
      events: this.totalEvents,
      nudges: this.totalNudges,
      breaks: this.totalBreaks,
    };
  }

  reset(): void {
    this.turnHistory.length = 0;
    this.consecutiveErrorTurns = 0;
    this.strikes = 0;
    this.totalEvents = 0;
    this.totalNudges = 0;
    this.totalBreaks = 0;
  }

  /** Clears transient thrashing evidence when the user explicitly steers the agent. */
  onUserIntervention(): void {
    this.consecutiveErrorTurns = 0;
    this.strikes = 0;
  }

  /**
   * Record all settled logical tool calls from one completed turn and assess thrashing.
   * Deduplicates same-turn sibling keys so parallel calls within one turn never self-trigger.
   */
  async recordTurn(
    calls: readonly Array<{ toolName: string; args: unknown; isError: boolean }>[number][],
    turnIndex: number,
    signal?: AbortSignal,
  ): Promise<ThrashingAssessment> {
    if (!this.enabled || calls.length === 0) {
      return { triggered: false };
    }

    const failedInTurn = new Map<string, { toolName: string; argsHash: string }>();
    let anySuccess = false;

    for (const call of calls) {
      if (!call.isError) {
        anySuccess = true;
        continue;
      }
      const { key, argsHash } = hashCanonicalToolArgs(call.toolName, call.args, this.runSalt);
      if (!failedInTurn.has(key)) {
        failedInTurn.set(key, { toolName: call.toolName, argsHash });
      }
    }

    // A fully clean turn resets both consecutive error turns and accumulated strikes.
    if (failedInTurn.size === 0) {
      this.consecutiveErrorTurns = 0;
      this.strikes = 0;
      this.turnHistory.push({
        key: "__ok__",
        toolName: "__ok__",
        argsHash: "",
        isError: false,
        turnIndex,
      });
      this.trimHistory();
      return { triggered: false };
    }

    // Only increment error-turn streak when the turn had no successful tool calls.
    if (anySuccess) {
      this.consecutiveErrorTurns = 0;
    } else {
      this.consecutiveErrorTurns += 1;
    }

    let detected: Omit<ThrashingEvent, "strike"> | undefined;

    for (const [key, info] of failedInTurn.entries()) {
      this.turnHistory.push({
        key,
        toolName: info.toolName,
        argsHash: info.argsHash,
        isError: true,
        turnIndex,
      });
      this.trimHistory();

      const consecutiveSameTurns = this.countTrailingDistinctTurns(key);
      if (consecutiveSameTurns >= this.repeatThreshold) {
        detected = {
          kind: "repeat",
          toolName: info.toolName,
          argsHash: info.argsHash,
          turnIndex,
          repeatCount: consecutiveSameTurns,
          errorStreak: this.consecutiveErrorTurns,
        };
        continue;
      }

      if (this.detectCrossTurnOscillation()) {
        detected = {
          kind: "oscillation",
          toolName: info.toolName,
          argsHash: info.argsHash,
          turnIndex,
          repeatCount: 2,
          errorStreak: this.consecutiveErrorTurns,
        };
        continue;
      }

      const recentSameTurns = this.countWindowDistinctTurns(key);
      if (recentSameTurns >= this.windowThreshold) {
        detected = {
          kind: "window",
          toolName: info.toolName,
          argsHash: info.argsHash,
          turnIndex,
          repeatCount: recentSameTurns,
          errorStreak: this.consecutiveErrorTurns,
        };
        continue;
      }

      if (this.consecutiveErrorTurns >= this.errorStreakThreshold) {
        detected = {
          kind: "streak",
          toolName: info.toolName,
          argsHash: info.argsHash,
          turnIndex,
          repeatCount: recentSameTurns,
          errorStreak: this.consecutiveErrorTurns,
        };
      }
    }

    if (!detected) {
      return { triggered: false };
    }

    this.strikes += 1;
    this.totalEvents += 1;
    const event: ThrashingEvent = { ...detected, strike: this.strikes };

    const customDecision = await this.onThrashing?.(event, signal);
    const decision: ThrashingDecision =
      customDecision ??
      (this.strikes >= this.maxStrikes
        ? { action: "stop", text: DEFAULT_RECOVERY_NUDGE }
        : { action: "nudge", text: DEFAULT_RECOVERY_NUDGE });

    if (decision.action === "nudge") {
      this.totalNudges += 1;
    } else if (decision.action === "stop") {
      this.totalBreaks += 1;
    }

    return { triggered: true, event, decision };
  }

  private trimHistory(): void {
    const cap = Math.max(this.windowSize * 2, 16);
    while (this.turnHistory.length > cap) {
      this.turnHistory.shift();
    }
  }

  private countTrailingDistinctTurns(key: string): number {
    const turns = new Set<number>();
    for (let i = this.turnHistory.length - 1; i >= 0; i -= 1) {
      const entry = this.turnHistory[i]!;
      if (entry.isError && entry.key === key) {
        turns.add(entry.turnIndex);
      } else if (!turns.has(entry.turnIndex)) {
        break;
      }
    }
    return turns.size;
  }

  private countWindowDistinctTurns(key: string): number {
    const start = Math.max(0, this.turnHistory.length - this.windowSize);
    const turns = new Set<number>();
    for (let i = start; i < this.turnHistory.length; i += 1) {
      const entry = this.turnHistory[i]!;
      if (entry.isError && entry.key === key) turns.add(entry.turnIndex);
    }
    return turns.size;
  }

  private detectCrossTurnOscillation(): boolean {
    if (this.turnHistory.length < 4) return false;
    const n = this.turnHistory.length;
    const a1 = this.turnHistory[n - 4]!;
    const b1 = this.turnHistory[n - 3]!;
    const a2 = this.turnHistory[n - 2]!;
    const b2 = this.turnHistory[n - 1]!;
    return (
      a1.isError &&
      b1.isError &&
      a2.isError &&
      b2.isError &&
      a1.key === a2.key &&
      b1.key === b2.key &&
      a1.key !== b1.key &&
      a1.turnIndex !== b1.turnIndex &&
      b1.turnIndex !== a2.turnIndex &&
      a2.turnIndex !== b2.turnIndex
    );
  }
}

/** Builds a synthetic recovery user message appended at the turn boundary (preserving prefix cache). */
export function buildRecoveryGuidanceMessage(text?: string): LoopMessage {
  return {
    role: "user",
    content: [{ type: "text", text: text?.trim() || DEFAULT_RECOVERY_NUDGE }],
    timestamp: Date.now(),
  };
}
