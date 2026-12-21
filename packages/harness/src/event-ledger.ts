import { createHash } from "node:crypto";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { RepairKind } from "./schema-repair.js";
import type { Transcript } from "./transcript.js";
import type {
  LoopEvent,
  LoopEventListener,
  LoopMessage,
  LoopMetrics,
  LoopState,
  LoopStopReason,
} from "./types.js";

/**
 * Collects zero-PII, hash-based timing, tool, context, and reliability telemetry for
 * reproducible A/B comparisons between harness engines.
 */
export class RunMetricsCollector {
  private readonly startedAtMs = performance.now();
  private readonly traceHash = createHash("sha256");

  modelProvider = "";
  modelId = "";
  modelMs = 0;
  toolMs = 0;
  retrySleepMs = 0;
  overlapMs = 0;
  modelTurns = 0;

  timeToFirstTextMs?: number;
  timeToFirstToolcallEndMs?: number;
  timeToAssistantMessageEndMs?: number;
  timeToLastToolEndMs?: number;

  logicalCalls = 0;
  committedCalls = 0;
  speculativeEligible = 0;
  speculativeStarted = 0;
  speculativeReused = 0;
  speculativeDiscarded = 0;
  attempts = 0;
  retries = 0;
  validationFailures = 0;
  argumentRepairs = 0;
  readonly repairKinds: Record<string, number> = {};
  failures = 0;

  inputTokens = 0;
  outputTokens = 0;
  reasoningTokens = 0;
  cacheReadTokens = 0;
  cacheWriteTokens = 0;
  maskedToolResults = 0;
  maskedChars = 0;
  spilledOutputs = 0;
  spilledChars = 0;
  projectionMs = 0;
  prefixHash = "";

  thrashingEvents = 0;
  thrashingNudges = 0;
  thrashingBreaks = 0;

  private elapsed(): number {
    return Math.max(0, Math.round(performance.now() - this.startedAtMs));
  }

  recordEvent(event: LoopEvent): void {
    this.traceHash.update(event.type);
    if (event.type === "tool_execution_start" || event.type === "tool_execution_end") {
      this.traceHash.update(`:${event.toolName}:${event.toolCallId}`);
    } else if (event.type === "message_end") {
      this.traceHash.update(`:${event.message.role}`);
    }
    this.traceHash.update("\n");

    if (event.type === "message_update") {
      const evType = event.assistantMessageEvent.type;
      if (evType === "text_delta" && this.timeToFirstTextMs === undefined) {
        this.timeToFirstTextMs = this.elapsed();
      } else if (evType === "toolcall_end" && this.timeToFirstToolcallEndMs === undefined) {
        this.timeToFirstToolcallEndMs = this.elapsed();
      }
    } else if (event.type === "message_end" && event.message.role === "assistant") {
      if (this.timeToAssistantMessageEndMs === undefined) {
        this.timeToAssistantMessageEndMs = this.elapsed();
      }
      this.recordUsage(event.message);
    } else if (event.type === "tool_execution_end") {
      this.timeToLastToolEndMs = this.elapsed();
    }
  }

  recordRepairs(kinds: readonly RepairKind[]): void {
    if (kinds.length === 0) return;
    this.argumentRepairs += 1;
    for (const kind of kinds) {
      this.repairKinds[kind] = (this.repairKinds[kind] ?? 0) + 1;
    }
  }

  private recordUsage(message: AssistantMessage): void {
    const usage = message.usage;
    if (!usage) return;
    this.inputTokens += usage.input ?? 0;
    this.outputTokens += usage.output ?? 0;
    this.cacheReadTokens += usage.cacheRead ?? 0;
    this.cacheWriteTokens += usage.cacheWrite ?? 0;
    const reasoning = (usage as { reasoning?: number }).reasoning;
    if (typeof reasoning === "number") {
      this.reasoningTokens += reasoning;
    }
  }

  finalize(messages: readonly LoopMessage[], stopReason?: LoopStopReason): LoopMetrics {
    const transcriptHash = createHash("sha256");
    for (const msg of messages) {
      transcriptHash.update(msg.role);
      transcriptHash.update("\0");
      if (msg.role === "toolResult") {
        transcriptHash.update(msg.toolCallId);
        transcriptHash.update(msg.isError ? ":err" : ":ok");
      } else if (msg.role === "assistant") {
        transcriptHash.update(msg.stopReason ?? "");
        for (const block of msg.content) {
          transcriptHash.update(block.type);
          if (block.type === "toolCall") transcriptHash.update(`:${block.id}:${block.name}`);
        }
      }
      transcriptHash.update("\n");
    }

    return {
      schema: "mosen.harness.metrics.v1",
      engine: "mosen-v2",
      modelProvider: this.modelProvider,
      modelId: this.modelId,
      wallMs: this.elapsed(),
      modelMs: Math.round(this.modelMs),
      toolMs: Math.round(this.toolMs),
      retrySleepMs: Math.round(this.retrySleepMs),
      overlapMs: Math.round(this.overlapMs),
      modelTurns: this.modelTurns,
      ...(this.timeToFirstTextMs === undefined
        ? {}
        : { timeToFirstTextMs: this.timeToFirstTextMs }),
      ...(this.timeToFirstToolcallEndMs === undefined
        ? {}
        : { timeToFirstToolcallEndMs: this.timeToFirstToolcallEndMs }),
      ...(this.timeToAssistantMessageEndMs === undefined
        ? {}
        : { timeToAssistantMessageEndMs: this.timeToAssistantMessageEndMs }),
      ...(this.timeToLastToolEndMs === undefined
        ? {}
        : { timeToLastToolEndMs: this.timeToLastToolEndMs }),
      tools: {
        logicalCalls: this.logicalCalls,
        committedCalls: this.committedCalls,
        speculativeEligible: this.speculativeEligible,
        speculativeStarted: this.speculativeStarted,
        speculativeReused: this.speculativeReused,
        speculativeDiscarded: this.speculativeDiscarded,
        attempts: this.attempts,
        retries: this.retries,
        validationFailures: this.validationFailures,
        argumentRepairs: this.argumentRepairs,
        repairKinds: { ...this.repairKinds },
        failures: this.failures,
      },
      context: {
        inputTokens: this.inputTokens,
        outputTokens: this.outputTokens,
        reasoningTokens: this.reasoningTokens,
        cacheReadTokens: this.cacheReadTokens,
        cacheWriteTokens: this.cacheWriteTokens,
        maskedToolResults: this.maskedToolResults,
        maskedChars: this.maskedChars,
        spilledOutputs: this.spilledOutputs,
        spilledChars: this.spilledChars,
        projectionMs: Math.round(this.projectionMs * 100) / 100,
        prefixHash: this.prefixHash,
      },
      reliability: {
        thrashingEvents: this.thrashingEvents,
        thrashingNudges: this.thrashingNudges,
        thrashingBreaks: this.thrashingBreaks,
        ...(stopReason === undefined ? {} : { stopReason }),
      },
      eventTraceHash: this.traceHash.digest("hex").slice(0, 16),
      canonicalTranscriptHash: transcriptHash.digest("hex").slice(0, 16),
    };
  }
}

/**
 * Ordered event publisher that reduces canonical `LoopState` BEFORE invoking subscribers.
 * Guarantees checkpoint callbacks and UI listeners always observe up-to-date messages and
 * `pendingToolCalls`.
 */
export class EventLedger {
  private readonly subscribers = new Set<LoopEventListener>();

  subscribe(listener: LoopEventListener): () => void {
    this.subscribers.add(listener);
    return () => this.subscribers.delete(listener);
  }

  async publish(
    event: LoopEvent,
    state: LoopState,
    transcript: Transcript,
    signal: AbortSignal,
    metrics?: RunMetricsCollector,
  ): Promise<void> {
    this.reduceState(event, state, transcript);
    metrics?.recordEvent(event);
    for (const listener of this.subscribers) {
      await listener(event, signal);
    }
  }

  private reduceState(event: LoopEvent, state: LoopState, transcript: Transcript): void {
    if (event.type === "message_start" || event.type === "message_update") {
      state.streamingMessage = event.message;
      return;
    }
    if (event.type === "message_end") {
      state.streamingMessage = undefined;
      transcript.append(event.message);
      return;
    }
    if (event.type === "tool_execution_start") {
      const next = new Set(state.pendingToolCalls);
      next.add(event.toolCallId);
      state.pendingToolCalls = next;
      return;
    }
    if (event.type === "tool_execution_end") {
      const next = new Set(state.pendingToolCalls);
      next.delete(event.toolCallId);
      state.pendingToolCalls = next;
      return;
    }
    if (event.type === "turn_end") {
      if (event.message.role === "assistant" && event.message.errorMessage) {
        state.errorMessage = event.message.errorMessage;
      }
      return;
    }
    if (event.type === "agent_end") {
      state.streamingMessage = undefined;
    }
  }
}
