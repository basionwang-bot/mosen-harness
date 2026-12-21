import type { AssistantMessage, ToolResultMessage } from "@earendil-works/pi-ai";
import { validateToolArguments } from "@earendil-works/pi-ai";
import type { RunMetricsCollector } from "./event-ledger.js";
import type { RepairKind } from "./schema-repair.js";
import { repairArgumentsAgainstSchema } from "./schema-repair.js";
import type {
  SpeculationRunner,
  SpeculativeDispatchLedger,
  SpeculativeEntry,
  SpeculativeOutcome,
} from "./speculation.js";
import type {
  AfterToolCallContext,
  AfterToolCallResult,
  ArgumentRepairOptions,
  BeforeToolCallContext,
  BeforeToolCallResult,
  LoopContext,
  LoopEvent,
  LoopRetryPolicy,
  LoopTool,
  LoopToolCall,
  LoopToolExecutionMode,
  LoopToolResult,
  TransientRetryOptions,
} from "./types.js";

export type ToolEventPublisher = (event: LoopEvent) => Promise<void> | void;

export interface ToolLifecycleHooks {
  beforeToolCall?: (
    context: BeforeToolCallContext,
    signal?: AbortSignal,
  ) => Promise<BeforeToolCallResult | undefined>;
  afterToolCall?: (
    context: AfterToolCallContext,
    signal?: AbortSignal,
  ) => Promise<AfterToolCallResult | undefined>;
}

export interface ToolPlanRequest extends ToolLifecycleHooks {
  context: LoopContext;
  assistantMessage: AssistantMessage;
  mode: LoopToolExecutionMode;
  signal?: AbortSignal;
  emit: ToolEventPublisher;
  completedByCallId?: Map<string, ToolResultMessage>;
  speculation?: SpeculativeDispatchLedger;
  repairOptions?: ArgumentRepairOptions;
  retryOptions?: TransientRetryOptions;
  metrics?: RunMetricsCollector;
}

export interface ToolPlanOutcome {
  messages: ToolResultMessage[];
  terminate: boolean;
  settledRecords: Array<{ toolName: string; args: unknown; isError: boolean }>;
}

export interface SettledToolCall {
  toolCall: LoopToolCall;
  validatedArgs: unknown;
  result: LoopToolResult<any>;
  isError: boolean;
  durationMs?: number;
}

const DEFAULT_RETRY_DELAYS_MS: readonly number[] = [80, 200];
const TRANSIENT_CODE_SET = new Set(["ETIMEDOUT", "ECONNRESET", "ECONNREFUSED", "EAI_AGAIN"]);
const TRANSIENT_STATUS_SET = new Set([429, 502, 503, 504]);
const TRANSIENT_MESSAGE_PATTERN =
  /\b(etimedout|econnreset|econnrefused|eai_again|fetch failed|socket hang up|network error|temporarily unavailable|too many requests|429|502|503|504)\b/i;

export function isDefaultTransientToolError(error: unknown): boolean {
  const queue: unknown[] = [error];
  const visited = new Set<unknown>();
  while (queue.length > 0) {
    const current = queue.shift();
    if (!current || visited.has(current)) continue;
    visited.add(current);
    if (typeof current === "string") {
      if (TRANSIENT_MESSAGE_PATTERN.test(current)) return true;
      continue;
    }
    if (typeof current !== "object") continue;
    const obj = current as {
      name?: unknown;
      code?: unknown;
      status?: unknown;
      statusCode?: unknown;
      message?: unknown;
      cause?: unknown;
    };
    if (obj.name === "AbortError") return false;
    if (typeof obj.code === "string" && TRANSIENT_CODE_SET.has(obj.code.toUpperCase())) {
      return true;
    }
    const status = typeof obj.status === "number" ? obj.status : obj.statusCode;
    if (typeof status === "number" && TRANSIENT_STATUS_SET.has(status)) {
      return true;
    }
    if (typeof obj.message === "string" && TRANSIENT_MESSAGE_PATTERN.test(obj.message)) {
      return true;
    }
    if (obj.cause !== undefined) queue.push(obj.cause);
  }
  return false;
}

async function abortableDelay(ms: number, signal?: AbortSignal): Promise<boolean> {
  if (ms <= 0) return !signal?.aborted;
  if (signal?.aborted) return false;
  return new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve(true);
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve(false);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export function buildErrorToolResult(text: string): LoopToolResult<Record<string, never>> {
  return { content: [{ type: "text", text }], details: {} };
}

export function toToolResultMessage(settled: SettledToolCall): ToolResultMessage {
  return {
    role: "toolResult",
    toolCallId: settled.toolCall.id,
    toolName: settled.toolCall.name,
    content: settled.result.content ?? [],
    details: settled.result.details,
    usage: settled.result.usage,
    isError: settled.isError,
    ...(settled.durationMs === undefined ? {} : { durationMs: settled.durationMs }),
    timestamp: Date.now(),
  };
}

function resolveRetryPolicy(
  tool: LoopTool<any>,
  globalOptions?: TransientRetryOptions,
): { maxRetries: number; delaysMs: readonly number[]; isTransient: (err: unknown) => boolean } {
  if (globalOptions?.enabled === false) {
    return { maxRetries: 0, delaysMs: [], isTransient: () => false };
  }
  const eligible = tool.readOnly === true || tool.idempotent === true;
  if (!eligible) {
    return { maxRetries: 0, delaysMs: [], isTransient: () => false };
  }
  const toolPolicy: LoopRetryPolicy | undefined = tool.retry;
  const maxRetries = Math.min(
    2,
    Math.max(0, toolPolicy?.maxRetries ?? globalOptions?.maxRetries ?? 2),
  );
  const delaysMs = toolPolicy?.delaysMs ?? globalOptions?.delaysMs ?? DEFAULT_RETRY_DELAYS_MS;
  const isTransient = (err: unknown) =>
    isDefaultTransientToolError(err) ||
    Boolean(globalOptions?.isTransient?.(err)) ||
    Boolean(toolPolicy?.isTransient?.(err));
  return { maxRetries, delaysMs, isTransient };
}

async function raceWithAbort<T>(
  work: Promise<T>,
  signal?: AbortSignal,
): Promise<{ aborted: true } | { aborted: false; value: T }> {
  if (!signal) {
    return { aborted: false, value: await work };
  }
  if (signal.aborted) {
    void work.catch(() => undefined);
    return { aborted: true };
  }
  return new Promise<{ aborted: true } | { aborted: false; value: T }>((resolve, reject) => {
    let settled = false;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      void work.catch(() => undefined);
      resolve({ aborted: true });
    };
    signal.addEventListener("abort", onAbort, { once: true });
    work.then(
      (value) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", onAbort);
        resolve({ aborted: false, value });
      },
      (error) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

/**
 * Executes a single logical tool attempt with optional abort-aware micro-retry for
 * explicitly read-only / idempotent tools throwing transient network/5xx errors.
 *
 * Races execution against `signal` so hung/non-cooperative tools cannot block abort,
 * and flushes partial updates via `allSettled` outside the retry catch block so sink
 * errors never re-execute a completed tool.
 */
export async function executeToolWithMicroRetry(params: {
  tool: LoopTool<any>;
  toolCallId: string;
  args: Record<string, unknown>;
  signal?: AbortSignal;
  onUpdate: (partial: LoopToolResult<any>) => Promise<void> | void;
  useSpeculativeBody?: boolean;
  raceAbort?: boolean;
  retryOptions?: TransientRetryOptions;
}): Promise<SpeculativeOutcome> {
  const policy = resolveRetryPolicy(params.tool, params.retryOptions);
  const execFn =
    params.useSpeculativeBody && params.tool.speculativeExecute
      ? params.tool.speculativeExecute
      : params.tool.execute;

  const startedAt = performance.now();
  let attempts = 0;
  let retries = 0;
  let retrySleepMs = 0;

  while (true) {
    attempts += 1;
    const pendingUpdates: Promise<void>[] = [];
    let allowUpdates = true;
    let bodyResult: LoopToolResult<any> | undefined;
    let bodyError: unknown;
    let didThrow = false;
    let didAbort = false;

    try {
      const work = Promise.resolve().then(() =>
        execFn(params.toolCallId, params.args, params.signal, (partial) => {
          if (!allowUpdates || params.signal?.aborted) return;
          pendingUpdates.push(Promise.resolve().then(() => params.onUpdate(partial)));
        }),
      );
      if (params.raceAbort) {
        const raced = await raceWithAbort(work, params.signal);
        if (raced.aborted) {
          didAbort = true;
        } else {
          bodyResult = raced.value;
        }
      } else {
        bodyResult = await work;
      }
    } catch (error) {
      didThrow = true;
      bodyError = error;
    } finally {
      allowUpdates = false;
    }

    if (pendingUpdates.length > 0 && !didAbort) {
      await raceWithAbort(Promise.allSettled(pendingUpdates), params.signal);
    }

    if (didAbort) {
      return {
        result: buildErrorToolResult("Operation aborted"),
        isError: true,
        durationMs: Math.max(0, Math.round(performance.now() - startedAt)),
        attempts,
        retries,
        retrySleepMs,
        thrownError: new Error("Operation aborted"),
      };
    }

    if (!didThrow && bodyResult !== undefined) {
      return {
        result: bodyResult,
        isError: bodyResult.isError === true,
        durationMs: Math.max(0, Math.round(performance.now() - startedAt)),
        attempts,
        retries,
        retrySleepMs,
      };
    }

    const canRetry =
      retries < policy.maxRetries && !params.signal?.aborted && policy.isTransient(bodyError);

    if (!canRetry) {
      return {
        result: buildErrorToolResult(
          bodyError instanceof Error ? bodyError.message : String(bodyError),
        ),
        isError: true,
        durationMs: Math.max(0, Math.round(performance.now() - startedAt)),
        attempts,
        retries,
        retrySleepMs,
        thrownError: bodyError,
      };
    }

    const delay = policy.delaysMs[retries] ?? DEFAULT_RETRY_DELAYS_MS[retries] ?? 200;
    const slept = await abortableDelay(delay, params.signal);
    if (!slept) {
      return {
        result: buildErrorToolResult("Operation aborted"),
        isError: true,
        durationMs: Math.max(0, Math.round(performance.now() - startedAt)),
        attempts,
        retries,
        retrySleepMs,
        thrownError: new Error("Operation aborted"),
      };
    }
    retrySleepMs += delay;
    retries += 1;
  }
}

export function createSpeculationRunner(retryOptions?: TransientRetryOptions): SpeculationRunner {
  return {
    executeWithRetry: (tool, toolCallId, args, signal, onUpdate, useSpeculativeBody) =>
      executeToolWithMicroRetry({
        tool,
        toolCallId,
        args,
        signal,
        onUpdate,
        useSpeculativeBody,
        raceAbort: true,
        retryOptions,
      }),
  };
}

type PreparedStep =
  | { kind: "blocked"; result: LoopToolResult<any>; isError: boolean }
  | {
      kind: "ready";
      toolCall: LoopToolCall;
      tool: LoopTool<any>;
      args: Record<string, unknown>;
      repairKinds: RepairKind[];
      speculative?: SpeculativeEntry;
    };

function validateWithLazyRepair(
  tool: LoopTool<any>,
  toolCall: LoopToolCall,
  repairOptions?: ArgumentRepairOptions,
  metrics?: RunMetricsCollector,
): { args: Record<string, unknown>; repairKinds: RepairKind[] } {
  const preparedArgs = tool.prepareArguments
    ? tool.prepareArguments(toolCall.arguments)
    : toolCall.arguments;
  const preparedCall: LoopToolCall =
    preparedArgs === toolCall.arguments
      ? toolCall
      : { ...toolCall, arguments: preparedArgs as LoopToolCall["arguments"] };

  try {
    const validated = validateToolArguments(tool, preparedCall) as Record<string, unknown>;
    return { args: validated, repairKinds: [] };
  } catch (firstError) {
    if (metrics) metrics.validationFailures += 1;
    const hasParseError = Boolean((toolCall as { argumentsError?: unknown }).argumentsError);
    if (repairOptions?.enabled === false || hasParseError) {
      throw firstError;
    }
    const repair = repairArgumentsAgainstSchema(tool.parameters, preparedArgs, repairOptions);
    if (!repair.changed) {
      throw firstError;
    }
    const repairedCall: LoopToolCall = {
      ...toolCall,
      arguments: repair.repaired as LoopToolCall["arguments"],
    };
    const validated = validateToolArguments(tool, repairedCall) as Record<string, unknown>;
    return { args: validated, repairKinds: repair.kinds };
  }
}

async function prepareStep(params: {
  context: LoopContext;
  assistantMessage: AssistantMessage;
  toolCall: LoopToolCall;
  contentIndex: number;
  hooks: ToolLifecycleHooks;
  signal?: AbortSignal;
  tools: readonly LoopTool<any>[];
  speculation?: SpeculativeDispatchLedger;
  repairOptions?: ArgumentRepairOptions;
  metrics?: RunMetricsCollector;
}): Promise<PreparedStep> {
  if (params.signal?.aborted) {
    return { kind: "blocked", result: buildErrorToolResult("Operation aborted"), isError: true };
  }

  const tool = params.tools.find((candidate) => candidate.name === params.toolCall.name);
  if (!tool) {
    return {
      kind: "blocked",
      result: buildErrorToolResult(`Tool ${params.toolCall.name} not found`),
      isError: true,
    };
  }

  const claimed = params.speculation?.claim(
    params.assistantMessage,
    params.toolCall,
    params.contentIndex,
  );

  try {
    let args: Record<string, unknown>;
    let repairKinds: RepairKind[];
    if (claimed) {
      args = claimed.validatedArgs;
      repairKinds = claimed.repairKinds;
      if (repairKinds.length > 0) params.metrics?.recordRepairs(repairKinds);
    } else {
      const validated = validateWithLazyRepair(
        tool,
        params.toolCall,
        params.repairOptions,
        params.metrics,
      );
      args = validated.args;
      repairKinds = validated.repairKinds;
      if (repairKinds.length > 0) params.metrics?.recordRepairs(repairKinds);
    }

    if (params.hooks.beforeToolCall) {
      const gate = await params.hooks.beforeToolCall(
        {
          assistantMessage: params.assistantMessage,
          toolCall: params.toolCall,
          args,
          context: params.context,
        },
        params.signal,
      );
      if (params.signal?.aborted) {
        claimed?.childController.abort();
        return {
          kind: "blocked",
          result: buildErrorToolResult("Operation aborted"),
          isError: true,
        };
      }
      if (gate?.block) {
        claimed?.childController.abort();
        const blocked = buildErrorToolResult(gate.reason || "Tool execution was blocked");
        if (gate.terminate === true) blocked.terminate = true;
        return { kind: "blocked", result: blocked, isError: true };
      }
    }

    return {
      kind: "ready",
      toolCall: params.toolCall,
      tool,
      args,
      repairKinds,
      speculative: claimed,
    };
  } catch (error) {
    claimed?.childController.abort();
    return {
      kind: "blocked",
      result: buildErrorToolResult(error instanceof Error ? error.message : String(error)),
      isError: true,
    };
  }
}

async function runReadyStep(params: {
  step: Extract<PreparedStep, { kind: "ready" }>;
  context: LoopContext;
  assistantMessage: AssistantMessage;
  hooks: ToolLifecycleHooks;
  signal?: AbortSignal;
  emitUpdate: (partial: LoopToolResult<any>) => Promise<void> | void;
  retryOptions?: TransientRetryOptions;
  metrics?: RunMetricsCollector;
}): Promise<SettledToolCall> {
  let outcome: SpeculativeOutcome;

  if (params.step.speculative) {
    const spec = params.step.speculative;
    if (params.step.tool.commitSpeculative) {
      let rawOutcome: SpeculativeOutcome | undefined;
      try {
        const committed = await params.step.tool.commitSpeculative({
          toolCallId: params.step.toolCall.id,
          toolName: params.step.toolCall.name,
          args: params.step.args,
          awaitExecution: async () => {
            rawOutcome = await spec.completion;
            for (const partial of spec.bufferedUpdates) {
              await params.emitUpdate(partial);
            }
            return {
              result: rawOutcome.result,
              isError: rawOutcome.isError,
              durationMs: rawOutcome.durationMs,
              ...(rawOutcome.thrownError === undefined
                ? {}
                : { thrownError: rawOutcome.thrownError }),
            };
          },
          signal: params.signal,
        });
        if (!rawOutcome) {
          // commitSpeculative short-circuited (e.g. pausePending or budget exceeded) before awaiting.
          spec.childController.abort();
          outcome = {
            result: committed ?? buildErrorToolResult("Tool execution skipped"),
            isError: committed?.isError === true,
            durationMs: 0,
            attempts: 0,
            retries: 0,
            retrySleepMs: 0,
          };
        } else if (committed) {
          outcome = {
            ...rawOutcome,
            result: committed,
            isError: committed.isError ?? rawOutcome.isError,
          };
        } else {
          outcome = rawOutcome;
        }
      } catch (error) {
        spec.childController.abort();
        outcome = {
          result: buildErrorToolResult(error instanceof Error ? error.message : String(error)),
          isError: true,
          durationMs: rawOutcome?.durationMs ?? 0,
          attempts: rawOutcome?.attempts ?? 1,
          retries: rawOutcome?.retries ?? 0,
          retrySleepMs: rawOutcome?.retrySleepMs ?? 0,
        };
      }
    } else {
      outcome = await spec.completion;
      for (const partial of spec.bufferedUpdates) {
        await params.emitUpdate(partial);
      }
    }
  } else {
    outcome = await executeToolWithMicroRetry({
      tool: params.step.tool,
      toolCallId: params.step.toolCall.id,
      args: params.step.args,
      signal: params.signal,
      onUpdate: params.emitUpdate,
      retryOptions: params.retryOptions,
    });
  }

  if (params.metrics) {
    params.metrics.attempts += outcome.attempts;
    params.metrics.retries += outcome.retries;
    params.metrics.retrySleepMs += outcome.retrySleepMs;
  }

  let result = outcome.result;
  let isError = outcome.isError;

  if (params.hooks.afterToolCall) {
    try {
      const override = await params.hooks.afterToolCall(
        {
          assistantMessage: params.assistantMessage,
          toolCall: params.step.toolCall,
          args: params.step.args,
          result,
          isError,
          context: params.context,
        },
        params.signal,
      );
      if (override) {
        const nextStructured =
          override.structuredContent ?? (override.content ? undefined : result.structuredContent);
        result = {
          ...result,
          content: override.content ?? result.content,
          details: override.details ?? result.details,
          usage: override.usage ?? result.usage,
          terminate: override.terminate ?? result.terminate,
        };
        if (nextStructured === undefined) delete result.structuredContent;
        else result.structuredContent = nextStructured;
        isError = override.isError ?? isError;
      }
    } catch (error) {
      result = buildErrorToolResult(error instanceof Error ? error.message : String(error));
      isError = true;
    }
  }

  return {
    toolCall: params.step.toolCall,
    validatedArgs: params.step.args,
    result,
    isError,
    durationMs: outcome.durationMs,
  };
}

function allCallsRequestTermination(settled: readonly SettledToolCall[]): boolean {
  return settled.length > 0 && settled.every((entry) => entry.result.terminate === true);
}

/**
 * Clean-room tool batch planner & committer.
 *
 * Guarantees:
 * - Truncated (`stopReason === "length"`) tool calls fail deterministically without execution.
 * - Any `executionMode === "sequential"` tool in the batch switches commit ordering to sequential
 *   while still safely reusing any pre-barrier speculative read-only calls.
 * - Single-settlement CAS ensures `tool_execution_end` emits exactly once per call (in completion
 *   order for parallel batches), while `toolResult` messages always commit in assistant source order.
 */
export async function commitToolPlan(request: ToolPlanRequest): Promise<ToolPlanOutcome> {
  const indexedCalls: Array<{ call: LoopToolCall; contentIndex: number }> = [];
  for (let idx = 0; idx < request.assistantMessage.content.length; idx += 1) {
    const block = request.assistantMessage.content[idx]!;
    if (block.type === "toolCall") {
      indexedCalls.push({ call: block, contentIndex: idx });
    }
  }
  if (indexedCalls.length === 0) {
    request.speculation?.discardUnclaimed();
    return { messages: [], terminate: false, settledRecords: [] };
  }

  if (request.assistantMessage.stopReason === "length") {
    request.speculation?.discardUnclaimed();
    const messages: ToolResultMessage[] = [];
    const settledRecords: ToolPlanOutcome["settledRecords"] = [];
    for (const { call } of indexedCalls) {
      await request.emit({
        type: "tool_execution_start",
        toolCallId: call.id,
        toolName: call.name,
        args: call.arguments,
      });
      const settled: SettledToolCall = {
        toolCall: call,
        validatedArgs: call.arguments,
        result: buildErrorToolResult(
          `Tool call "${call.name}" was not executed: the response hit the output token limit, so its arguments may be truncated. Re-issue the tool call with complete arguments.`,
        ),
        isError: true,
      };
      await request.emit({
        type: "tool_execution_end",
        toolCallId: call.id,
        toolName: call.name,
        result: settled.result,
        isError: true,
      });
      const msg = toToolResultMessage(settled);
      await request.emit({ type: "message_start", message: msg });
      await request.emit({ type: "message_end", message: msg });
      messages.push(msg);
      settledRecords.push({ toolName: call.name, args: call.arguments, isError: true });
    }
    return { messages, terminate: false, settledRecords };
  }

  const tools = request.context.tools ?? [];
  const sequentialBatch =
    request.mode === "sequential" ||
    indexedCalls.some(
      ({ call }) => tools.find((t) => t.name === call.name)?.executionMode === "sequential",
    );

  const startedAt = performance.now();
  try {
    const outcome = sequentialBatch
      ? await runSequentialPlan(request, indexedCalls, tools)
      : await runParallelPlan(request, indexedCalls, tools);

    if (request.metrics) {
      request.metrics.toolMs += performance.now() - startedAt;
      request.metrics.logicalCalls += indexedCalls.length;
      request.metrics.committedCalls += outcome.messages.length;
      request.metrics.failures += outcome.settledRecords.filter((r) => r.isError).length;
    }
    return outcome;
  } finally {
    request.speculation?.discardUnclaimed();
  }
}

async function runSequentialPlan(
  request: ToolPlanRequest,
  indexedCalls: readonly Array<{ call: LoopToolCall; contentIndex: number }>[number][],
  tools: readonly LoopTool<any>[],
): Promise<ToolPlanOutcome> {
  const settledAll: SettledToolCall[] = [];
  const messages: ToolResultMessage[] = [];

  for (const { call, contentIndex } of indexedCalls) {
    await request.emit({
      type: "tool_execution_start",
      toolCallId: call.id,
      toolName: call.name,
      args: call.arguments,
    });
    const step = await prepareStep({
      context: request.context,
      assistantMessage: request.assistantMessage,
      toolCall: call,
      contentIndex,
      hooks: request,
      signal: request.signal,
      tools,
      speculation: request.speculation,
      repairOptions: request.repairOptions,
      metrics: request.metrics,
    });

    const settled: SettledToolCall =
      step.kind === "blocked"
        ? {
            toolCall: call,
            validatedArgs: call.arguments,
            result: step.result,
            isError: step.isError,
          }
        : await runReadyStep({
            step,
            context: request.context,
            assistantMessage: request.assistantMessage,
            hooks: request,
            signal: request.signal,
            emitUpdate: (partial) =>
              request.emit({
                type: "tool_execution_update",
                toolCallId: call.id,
                toolName: call.name,
                args: call.arguments,
                partialResult: partial,
              }),
            retryOptions: request.retryOptions,
            metrics: request.metrics,
          });

    await request.emit({
      type: "tool_execution_end",
      toolCallId: call.id,
      toolName: call.name,
      result: settled.result,
      isError: settled.isError,
      ...(settled.durationMs === undefined ? {} : { durationMs: settled.durationMs }),
    });
    const msg = toToolResultMessage(settled);
    if (!settled.result.terminate) {
      request.completedByCallId?.set(call.id, msg);
    }
    await request.emit({ type: "message_start", message: msg });
    await request.emit({ type: "message_end", message: msg });
    settledAll.push(settled);
    messages.push(msg);
  }

  return {
    messages,
    terminate: allCallsRequestTermination(settledAll),
    settledRecords: settledAll.map((s) => ({
      toolName: s.toolCall.name,
      args: s.validatedArgs,
      isError: s.isError,
    })),
  };
}

async function runParallelPlan(
  request: ToolPlanRequest,
  indexedCalls: readonly Array<{ call: LoopToolCall; contentIndex: number }>[number][],
  tools: readonly LoopTool<any>[],
): Promise<ToolPlanOutcome> {
  const batchController = new AbortController();
  const onParentAbort = () => batchController.abort();
  if (request.signal?.aborted) {
    batchController.abort();
  } else {
    request.signal?.addEventListener("abort", onParentAbort, { once: true });
  }
  const batchSignal = batchController.signal;
  let batchAbortedByFailure = false;

  const settledOnce = new Set<string>();
  const finalizeOnce = async (settled: SettledToolCall): Promise<SettledToolCall> => {
    if (settledOnce.has(settled.toolCall.id)) return settled;
    settledOnce.add(settled.toolCall.id);
    if (batchAbortedByFailure) return settled;
    if (!settled.result.terminate) {
      request.completedByCallId?.set(settled.toolCall.id, toToolResultMessage(settled));
    }
    await request.emit({
      type: "tool_execution_end",
      toolCallId: settled.toolCall.id,
      toolName: settled.toolCall.name,
      result: settled.result,
      isError: settled.isError,
      ...(settled.durationMs === undefined ? {} : { durationMs: settled.durationMs }),
    });
    return settled;
  };

  const tasks: Array<SettledToolCall | (() => Promise<SettledToolCall>)> = [];
  const launchedPromises: Promise<SettledToolCall>[] = [];

  try {
    for (const { call, contentIndex } of indexedCalls) {
      await request.emit({
        type: "tool_execution_start",
        toolCallId: call.id,
        toolName: call.name,
        args: call.arguments,
      });
      const step = await prepareStep({
        context: request.context,
        assistantMessage: request.assistantMessage,
        toolCall: call,
        contentIndex,
        hooks: request,
        signal: batchSignal,
        tools,
        speculation: request.speculation,
        repairOptions: request.repairOptions,
        metrics: request.metrics,
      });

      if (step.kind === "blocked") {
        tasks.push(
          await finalizeOnce({
            toolCall: call,
            validatedArgs: call.arguments,
            result: step.result,
            isError: step.isError,
          }),
        );
        continue;
      }

      tasks.push(async () => {
        if (batchSignal.aborted) {
          step.speculative?.childController.abort();
          return finalizeOnce({
            toolCall: call,
            validatedArgs: step.args,
            result: buildErrorToolResult("Operation aborted"),
            isError: true,
          });
        }
        const settled = await runReadyStep({
          step,
          context: request.context,
          assistantMessage: request.assistantMessage,
          hooks: request,
          signal: batchSignal,
          emitUpdate: (partial) => {
            if (batchAbortedByFailure) return;
            return request.emit({
              type: "tool_execution_update",
              toolCallId: call.id,
              toolName: call.name,
              args: call.arguments,
              partialResult: partial,
            });
          },
          retryOptions: request.retryOptions,
          metrics: request.metrics,
        });
        return finalizeOnce(settled);
      });
    }

    for (const task of tasks) {
      launchedPromises.push(typeof task === "function" ? task() : Promise.resolve(task));
    }
    const results = await Promise.allSettled(launchedPromises);
    const firstRejected = results.find((r): r is PromiseRejectedResult => r.status === "rejected");
    if (firstRejected) {
      batchAbortedByFailure = true;
      batchController.abort();
      throw firstRejected.reason;
    }

    const orderedSettled = results.map((r) => (r as PromiseFulfilledResult<SettledToolCall>).value);

    const messages: ToolResultMessage[] = [];
    for (const settled of orderedSettled) {
      const msg = toToolResultMessage(settled);
      await request.emit({ type: "message_start", message: msg });
      await request.emit({ type: "message_end", message: msg });
      messages.push(msg);
    }

    return {
      messages,
      terminate: allCallsRequestTermination(orderedSettled),
      settledRecords: orderedSettled.map((s) => ({
        toolName: s.toolCall.name,
        args: s.validatedArgs,
        isError: s.isError,
      })),
    };
  } catch (error) {
    batchAbortedByFailure = true;
    batchController.abort();
    if (launchedPromises.length > 0) {
      await Promise.allSettled(launchedPromises);
    }
    throw error;
  } finally {
    request.signal?.removeEventListener("abort", onParentAbort);
  }
}

/** Compatibility facade exporting `executeToolBatch` for direct callers and tests. */
export const executeToolBatch = commitToolPlan;

/**
 * Executes a single tool call (e.g., checkpoint resume) through the exact same lazy schema
 * repair, transient micro-retry, and hook pipeline without mutating loop transcript state.
 */
export async function runSingleToolCall(
  toolCall: LoopToolCall,
  options: ToolLifecycleHooks & {
    tools: readonly LoopTool<any>[];
    assistantMessage: AssistantMessage;
    context: LoopContext;
    signal?: AbortSignal;
    onUpdate?: (partialResult: LoopToolResult<any>) => Promise<void> | void;
    repairOptions?: ArgumentRepairOptions;
    retryOptions?: TransientRetryOptions;
  },
): Promise<SettledToolCall> {
  const step = await prepareStep({
    context: options.context,
    assistantMessage: options.assistantMessage,
    toolCall,
    contentIndex: 0,
    hooks: options,
    signal: options.signal,
    tools: options.tools,
    repairOptions: options.repairOptions,
  });

  if (step.kind === "blocked") {
    return {
      toolCall,
      validatedArgs: toolCall.arguments,
      result: step.result,
      isError: step.isError,
    };
  }
  return runReadyStep({
    step,
    context: options.context,
    assistantMessage: options.assistantMessage,
    hooks: options,
    signal: options.signal,
    emitUpdate: options.onUpdate ?? (() => undefined),
    retryOptions: options.retryOptions,
  });
}
