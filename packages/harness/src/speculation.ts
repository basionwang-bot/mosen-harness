import type { AssistantMessage } from "@earendil-works/pi-ai";
import { validateToolArguments } from "@earendil-works/pi-ai";
import type { RepairKind } from "./schema-repair.js";
import { repairArgumentsAgainstSchema } from "./schema-repair.js";
import { canonicalizeJsonValue } from "./thrashing-guard.js";
import type {
  ArgumentRepairOptions,
  LoopTool,
  LoopToolCall,
  LoopToolExecutionMode,
  LoopToolResult,
  SpeculationOptions,
  TransientRetryOptions,
} from "./types.js";

export interface SpeculativeOutcome {
  result: LoopToolResult<any>;
  isError: boolean;
  durationMs: number;
  attempts: number;
  retries: number;
  retrySleepMs: number;
  thrownError?: unknown;
}

export type SpeculativeEntryState = "running" | "reused" | "discarded";

export interface SpeculativeEntry {
  callId: string;
  contentIndex: number;
  toolCall: LoopToolCall;
  tool: LoopTool<any>;
  validatedArgs: Record<string, unknown>;
  repairKinds: RepairKind[];
  startedAtMs: number;
  finishedAtMs?: number;
  childController: AbortController;
  detachAbortListener: () => void;
  bufferedUpdates: Array<LoopToolResult<any>>;
  completion: Promise<SpeculativeOutcome>;
  state: SpeculativeEntryState;
}

export interface SpeculationRunner {
  executeWithRetry: (
    tool: LoopTool<any>,
    toolCallId: string,
    args: Record<string, unknown>,
    signal: AbortSignal,
    onUpdate: (partial: LoopToolResult<any>) => void,
    useSpeculativeBody: boolean,
  ) => Promise<SpeculativeOutcome>;
}

function stableArgsEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  try {
    return JSON.stringify(canonicalizeJsonValue(a)) === JSON.stringify(canonicalizeJsonValue(b));
  } catch {
    return false;
  }
}

function hasArgumentsError(toolCall: LoopToolCall): boolean {
  return Boolean((toolCall as { argumentsError?: unknown }).argumentsError);
}

function isCompleteJsonObject(raw: string): Record<string, unknown> | undefined {
  const trimmed = raw.trim();
  if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) return undefined;
  try {
    const parsed = JSON.parse(trimmed);
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

/**
 * Per-turn speculative dispatch ledger listening to mid-stream `toolcall_delta` and
 * `toolcall_end` events.
 *
 * Why both `toolcall_delta` AND `toolcall_end`?
 * Some streaming transports (such as OpenAI Chat Completions) defer emitting `toolcall_end`
 * until the entire HTTP SSE response finishes. Because a closed top-level JSON object `{...}`
 * cannot legally accept further non-whitespace characters, detecting complete balanced JSON
 * on `toolcall_delta` unlocks true mid-stream I/O overlap across ALL providers, while final
 * reconciliation at `message_end` guarantees 100% correctness.
 */
export class SpeculativeDispatchLedger {
  private readonly entries = new Map<string, SpeculativeEntry>();
  private readonly rawJsonByIndex = new Map<number, string>();
  private readonly enabled: boolean;
  private readonly allowPureExecute: boolean;
  private readonly mode: LoopToolExecutionMode;
  private readonly hasBeforeToolCall: boolean;
  private readonly repairOptions: ArgumentRepairOptions;
  private readonly parentSignal: AbortSignal;
  private readonly tools: readonly LoopTool<any>[];
  private readonly runner: SpeculationRunner;

  private sequentialBarrierIndex = Number.POSITIVE_INFINITY;
  private disposed = false;

  eligibleCount = 0;
  startedCount = 0;
  reusedCount = 0;
  discardedCount = 0;

  constructor(params: {
    options?: SpeculationOptions;
    mode: LoopToolExecutionMode;
    hasBeforeToolCall: boolean;
    repairOptions?: ArgumentRepairOptions;
    retryOptions?: TransientRetryOptions;
    signal: AbortSignal;
    tools: readonly LoopTool<any>[];
    runner: SpeculationRunner;
  }) {
    this.enabled = params.options?.enabled !== false;
    this.allowPureExecute = params.options?.allowPureExecute !== false;
    this.mode = params.mode;
    this.hasBeforeToolCall = params.hasBeforeToolCall;
    this.repairOptions = params.repairOptions ?? {};
    this.parentSignal = params.signal;
    this.tools = params.tools;
    this.runner = params.runner;
  }

  /** Raises the sequential barrier immediately when a sequential tool starts streaming. */
  onToolCallStart(contentIndex: number, partial: AssistantMessage): void {
    if (this.disposed || !this.enabled || this.parentSignal.aborted) return;
    if (this.mode === "sequential" || this.hasBeforeToolCall) return;
    const block = partial.content[contentIndex];
    if (block?.type !== "toolCall" || !block.name) return;
    const tool = this.tools.find((candidate) => candidate.name === block.name);
    if (tool?.executionMode === "sequential") {
      this.sequentialBarrierIndex = Math.min(this.sequentialBarrierIndex, contentIndex);
    }
  }

  /**
   * Called on streaming `toolcall_start` / `toolcall_delta` to detect tool calls whose
   * top-level JSON arguments object has already closed on the wire (essential for
   * OpenAI Chat Completions transports that batch `toolcall_end` at stream EOF).
   */
  onToolCallDelta(contentIndex: number, delta: string, partial: AssistantMessage): void {
    if (this.disposed || !this.enabled || this.parentSignal.aborted) return;
    if (this.mode === "sequential" || this.hasBeforeToolCall) return;

    const prev = this.rawJsonByIndex.get(contentIndex) ?? "";
    const next = prev + delta;
    this.rawJsonByIndex.set(contentIndex, next);

    const block = partial.content[contentIndex];
    if (block?.type !== "toolCall" || !block.id || !block.name) return;

    // Enforce sequential barrier as soon as a sequential tool name appears on the wire.
    const tool = this.tools.find((candidate) => candidate.name === block.name);
    if (tool?.executionMode === "sequential") {
      this.sequentialBarrierIndex = Math.min(this.sequentialBarrierIndex, contentIndex);
      return;
    }
    if (contentIndex >= this.sequentialBarrierIndex) return;
    if (this.entries.has(block.id)) return;

    const parsed = isCompleteJsonObject(next);
    if (!parsed) return;

    this.onToolCallEnd(contentIndex, {
      ...block,
      arguments: parsed as LoopToolCall["arguments"],
    });
  }

  /** Called synchronously when `pi-ai` emits `{ type: "toolcall_end", contentIndex, toolCall }`. */
  onToolCallEnd(contentIndex: number, rawToolCall: LoopToolCall): void {
    if (this.disposed || !this.enabled || this.parentSignal.aborted) return;
    if (this.mode === "sequential" || this.hasBeforeToolCall) return;
    if (this.entries.has(rawToolCall.id)) return;

    const tool = this.tools.find((candidate) => candidate.name === rawToolCall.name);
    if (!tool || tool.executionMode === "sequential") {
      this.sequentialBarrierIndex = Math.min(this.sequentialBarrierIndex, contentIndex);
      return;
    }
    if (contentIndex >= this.sequentialBarrierIndex) return;
    if (hasArgumentsError(rawToolCall)) return;

    const hasSpeculativeBody = typeof tool.speculativeExecute === "function";
    const canUsePureExecute =
      this.allowPureExecute && tool.readOnly === true && !tool.commitSpeculative;
    if (tool.speculativeSafe !== true || (!hasSpeculativeBody && !canUsePureExecute)) {
      return;
    }

    this.eligibleCount += 1;

    const toolCall: LoopToolCall = { ...rawToolCall };
    let validatedArgs: Record<string, unknown>;
    let repairKinds: RepairKind[] = [];
    try {
      const preparedArgs = tool.prepareArguments
        ? tool.prepareArguments(toolCall.arguments)
        : toolCall.arguments;
      const preparedCall: LoopToolCall = {
        ...toolCall,
        arguments: preparedArgs as LoopToolCall["arguments"],
      };
      try {
        validatedArgs = validateToolArguments(tool, preparedCall) as Record<string, unknown>;
      } catch (validationError) {
        if (this.repairOptions.enabled === false) return;
        const repair = repairArgumentsAgainstSchema(
          tool.parameters,
          preparedArgs,
          this.repairOptions,
        );
        if (!repair.changed) return;
        const repairedCall: LoopToolCall = {
          ...toolCall,
          arguments: repair.repaired as LoopToolCall["arguments"],
        };
        try {
          validatedArgs = validateToolArguments(tool, repairedCall) as Record<string, unknown>;
          repairKinds = repair.kinds;
        } catch {
          void validationError;
          return;
        }
      }
    } catch {
      return;
    }

    const childController = new AbortController();
    const onParentAbort = () => childController.abort();
    if (this.parentSignal.aborted) {
      childController.abort();
      return;
    }
    this.parentSignal.addEventListener("abort", onParentAbort, { once: true });
    let detached = false;
    const detachAbortListener = () => {
      if (detached) return;
      detached = true;
      this.parentSignal.removeEventListener("abort", onParentAbort);
    };

    const bufferedUpdates: Array<LoopToolResult<any>> = [];
    const startedAtMs = performance.now();

    const entry: SpeculativeEntry = {
      callId: toolCall.id,
      contentIndex,
      toolCall,
      tool,
      validatedArgs,
      repairKinds,
      startedAtMs,
      childController,
      detachAbortListener,
      bufferedUpdates,
      completion: Promise.resolve({
        result: { content: [], details: {} },
        isError: false,
        durationMs: 0,
        attempts: 0,
        retries: 0,
        retrySleepMs: 0,
      }),
      state: "running",
    };

    entry.completion = this.runner
      .executeWithRetry(
        tool,
        toolCall.id,
        validatedArgs,
        childController.signal,
        (partial) => {
          if (!childController.signal.aborted && entry.state !== "discarded") {
            bufferedUpdates.push(partial);
          }
        },
        hasSpeculativeBody,
      )
      .then((outcome) => {
        entry.finishedAtMs = performance.now();
        detachAbortListener();
        return outcome;
      })
      .catch((error) => {
        entry.finishedAtMs = performance.now();
        detachAbortListener();
        return {
          result: {
            content: [
              {
                type: "text",
                text: error instanceof Error ? error.message : String(error),
              },
            ],
            details: {},
          },
          isError: true,
          durationMs: Math.max(0, Math.round(performance.now() - startedAtMs)),
          attempts: 1,
          retries: 0,
          retrySleepMs: 0,
          thrownError: error,
        };
      });

    this.entries.set(toolCall.id, entry);
    this.startedCount += 1;
  }

  private markDiscarded(entry: SpeculativeEntry): void {
    if (entry.state !== "running") return;
    entry.state = "discarded";
    entry.detachAbortListener();
    entry.childController.abort();
    this.discardedCount += 1;
  }

  /**
   * Reconciles a sealed final `toolCall` against any speculative entry started mid-stream.
   * Returns the matched entry (transitioning it to `"reused"`) or `undefined` if mismatched.
   */
  claim(
    finalMessage: AssistantMessage,
    finalToolCall: LoopToolCall,
    finalContentIndex: number,
  ): SpeculativeEntry | undefined {
    if (this.disposed) return undefined;
    if (
      finalMessage.stopReason === "length" ||
      finalMessage.stopReason === "error" ||
      finalMessage.stopReason === "aborted"
    ) {
      return undefined;
    }
    if (hasArgumentsError(finalToolCall)) return undefined;

    const entry = this.entries.get(finalToolCall.id);
    if (entry?.state !== "running") return undefined;
    if (
      entry.contentIndex !== finalContentIndex ||
      entry.toolCall.name !== finalToolCall.name ||
      !stableArgsEqual(entry.toolCall.arguments, finalToolCall.arguments)
    ) {
      this.markDiscarded(entry);
      return undefined;
    }

    entry.state = "reused";
    this.reusedCount += 1;
    return entry;
  }

  /** Computes true wall-clock overlap saved before `sealedAtMs` without double-counting parallel calls. */
  computeOverlapSavedMs(sealedAtMs: number): number {
    let maxSaved = 0;
    for (const entry of this.entries.values()) {
      if (entry.state !== "reused") continue;
      const effectiveEnd = Math.min(entry.finishedAtMs ?? sealedAtMs, sealedAtMs);
      const saved = Math.max(0, effectiveEnd - entry.startedAtMs);
      if (saved > maxSaved) maxSaved = saved;
    }
    return Math.round(maxSaved);
  }

  /** Immediately aborts, detaches listeners, and discards all unclaimed speculative entries. */
  discardUnclaimed(): void {
    this.disposed = true;
    for (const entry of this.entries.values()) {
      if (entry.state === "running") {
        this.markDiscarded(entry);
      } else {
        entry.detachAbortListener();
      }
    }
  }
}
