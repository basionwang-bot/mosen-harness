import type {
  Api,
  AssistantMessage,
  AssistantMessageEvent,
  AssistantMessageEventStream,
  ClientIdentity,
  ImageContent,
  JsonValue,
  Message,
  Model,
  SimpleStreamOptions,
  TextContent,
  ThinkingBudgets,
  ThinkingLevel,
  Tool,
  ToolResultMessage,
  TranscriptContext,
  Transport,
  Usage,
} from "@earendil-works/pi-ai";

/** Execution engine selector. Production defaults to `"pi"` until explicitly switched. */
export type LoopEngineKind = "pi" | "mosen";

/** Stream provider contract consumed by the loop (compatible with `Models.streamSimple`). */
export type LoopStreamFn = (
  model: Model<Api>,
  context: TranscriptContext,
  options?: SimpleStreamOptions,
) => AssistantMessageEventStream | Promise<AssistantMessageEventStream>;

export type LoopThinkingLevel = ThinkingLevel | "off";
export type LoopToolExecutionMode = "sequential" | "parallel";
export type LoopQueueMode = "all" | "one-at-a-time";

export type LoopToolCall = Extract<AssistantMessage["content"][number], { type: "toolCall" }>;

/** Canonical message union stored in the run transcript. */
export type LoopMessage = Message;

export interface LoopToolResult<TDetails = unknown> {
  content: (TextContent | ImageContent)[];
  details: TDetails;
  structuredContent?: JsonValue;
  isError?: boolean;
  usage?: Usage;
  /** Signals the loop to stop after the active tool batch when every call agrees. */
  terminate?: boolean;
}

export type LoopToolUpdateCallback<TDetails = unknown> = (
  partialResult: LoopToolResult<TDetails>,
) => void;

export type LoopToolExecute<TDetails = unknown> = (
  toolCallId: string,
  params: any,
  signal?: AbortSignal,
  onUpdate?: LoopToolUpdateCallback<TDetails>,
) => Promise<LoopToolResult<TDetails>>;

export interface LoopRetryPolicy {
  /** Maximum additional attempts after the initial attempt fails with a transient error. */
  maxRetries?: 0 | 1 | 2;
  /** Deterministic abort-aware backoff schedule in milliseconds (default `[80, 200]`). */
  delaysMs?: readonly number[];
  /** Optional custom predicate to recognize additional transient failure classes. */
  isTransient?: (error: unknown) => boolean;
}

export interface SpeculativeCommitInput<TDetails = unknown> {
  toolCallId: string;
  toolName: string;
  args: Record<string, unknown>;
  /**
   * Resolves the in-flight (or already-finished) speculative execution.
   * Calling pre-execution lifecycle checks (checkpoint, budget, UI event) BEFORE
   * awaiting `awaitExecution()` guarantees exact source-order parity with `execute()`.
   */
  awaitExecution: () => Promise<{
    result: LoopToolResult<TDetails>;
    isError: boolean;
    durationMs: number;
    thrownError?: unknown;
  }>;
  signal?: AbortSignal;
}

export interface LoopTool<TDetails = unknown> extends Tool {
  label: string;
  executionMode?: LoopToolExecutionMode;
  prepareArguments?: (args: unknown) => unknown;
  execute: LoopToolExecute<TDetails>;
  /** Explicit purity/safety metadata used by v2 retry and streaming speculation. */
  readOnly?: boolean;
  idempotent?: boolean;
  /**
   * Opt-in marker confirming this tool has zero external or host lifecycle side effects
   * when launched mid-stream on `toolcall_end` before `message_end` seals the turn.
   */
  speculativeSafe?: boolean;
  /** Pure execution body invoked during mid-stream speculation (no checkpoints or queue pushes). */
  speculativeExecute?: LoopToolExecute<TDetails>;
  /**
   * Runs once during post-`message_end` commit to record lifecycle effects (budget, audit,
   * UI events, checkpoint guards) without re-executing the underlying tool body.
   */
  commitSpeculative?: (
    input: SpeculativeCommitInput<TDetails>,
  ) => Promise<LoopToolResult<TDetails> | undefined> | LoopToolResult<TDetails> | undefined;
  /** Per-tool transient retry policy (only honored when `readOnly` or `idempotent` is true). */
  retry?: LoopRetryPolicy;
}

export interface LoopContext {
  messages: LoopMessage[];
  tools?: LoopTool<any>[];
}

export interface BeforeToolCallContext {
  assistantMessage: AssistantMessage;
  toolCall: LoopToolCall;
  args: unknown;
  context: LoopContext;
}

export interface BeforeToolCallResult {
  block?: boolean;
  reason?: string;
  terminate?: boolean;
}

export interface AfterToolCallContext {
  assistantMessage: AssistantMessage;
  toolCall: LoopToolCall;
  args: unknown;
  result: LoopToolResult<any>;
  isError: boolean;
  context: LoopContext;
}

export interface AfterToolCallResult {
  content?: (TextContent | ImageContent)[];
  details?: unknown;
  structuredContent?: JsonValue;
  isError?: boolean;
  usage?: Usage;
  terminate?: boolean;
}

export interface LoopTurnContext {
  message: AssistantMessage;
  toolResults: ToolResultMessage[];
  context: LoopContext;
  newMessages: LoopMessage[];
}

export type LoopTurnDecision = { action: "continue" } | { action: "end" };

export type LoopFinishTurn = (
  turn: LoopTurnContext,
  signal?: AbortSignal,
) => LoopTurnDecision | void | Promise<LoopTurnDecision | undefined> | Promise<void>;

export interface LoopTurnUpdate {
  context?: LoopContext;
  messages?: LoopMessage[];
  model?: Model<any>;
  thinkingLevel?: LoopThinkingLevel;
}

export interface LoopPrepareRequestContext {
  context: LoopContext;
  model: Model<any>;
  thinkingLevel: LoopThinkingLevel;
}

export type LoopRequestUpdate = Omit<LoopTurnUpdate, "messages">;

export type LoopPrepareRequest = (
  request: LoopPrepareRequestContext,
  signal?: AbortSignal,
) => LoopRequestUpdate | void | Promise<LoopRequestUpdate | undefined> | Promise<void>;

export type LoopPrepareNextTurn = (
  context: LoopTurnContext,
  signal?: AbortSignal,
) => LoopTurnUpdate | undefined | Promise<LoopTurnUpdate | undefined>;

export type LoopBeforeModelCallDecision =
  | { allow: true; maxOutputTokens?: number }
  | { allow: false; reason: string; stopReason?: "budget" | "paused" | "terminated" };

export type LoopBeforeModelCall = (
  input: {
    turnIndex: number;
    model: Model<any>;
    context: LoopContext;
  },
  signal?: AbortSignal,
) => LoopBeforeModelCallDecision | Promise<LoopBeforeModelCallDecision>;

export type LoopStopReason =
  | "complete"
  | "paused"
  | "terminated"
  | "budget"
  | "thrashing"
  | "aborted"
  | "failed";

export interface SpeculationOptions {
  enabled?: boolean;
  /**
   * Allow tools declaring `readOnly: true` + `speculativeSafe: true` without a separate
   * `speculativeExecute` method to launch `execute` mid-stream (for pure CLI/standalone tools).
   */
  allowPureExecute?: boolean;
}

export interface ArgumentRepairOptions {
  enabled?: boolean;
  stripUnknownProperties?: boolean;
  maxDepth?: number;
}

export interface TransientRetryOptions {
  enabled?: boolean;
  maxRetries?: 0 | 1 | 2;
  delaysMs?: readonly number[];
  isTransient?: (error: unknown) => boolean;
}

export interface ThrashingEvent {
  kind: "repeat" | "window" | "streak" | "oscillation";
  toolName: string;
  argsHash: string;
  turnIndex: number;
  repeatCount: number;
  errorStreak: number;
  strike: number;
}

export type ThrashingDecision =
  | { action: "nudge"; text?: string }
  | { action: "stop"; text?: string }
  | { action: "continue"; steering?: LoopMessage[] };

export interface ThrashingGuardOptions {
  enabled?: boolean;
  repeatThreshold?: number;
  windowThreshold?: number;
  windowSize?: number;
  errorStreakThreshold?: number;
  /** Number of thrashing detections before escalating from nudge to clean stop (default 2). */
  maxStrikes?: number;
  onThrashing?: (
    event: ThrashingEvent,
    signal?: AbortSignal,
  ) => Promise<ThrashingDecision | undefined> | ThrashingDecision | undefined;
}

export interface ToolOutputRef {
  ref: string;
  toolCallId: string;
  toolName: string;
  chars: number;
  bytes: number;
  sha256: string;
}

export interface ToolOutputDocument {
  ref: ToolOutputRef;
  content: readonly (TextContent | ImageContent)[];
  details: unknown;
  structuredContent?: JsonValue;
}

export interface ToolOutputStore {
  put(
    input: {
      toolCallId: string;
      toolName: string;
      content: readonly (TextContent | ImageContent)[];
      details: unknown;
      structuredContent?: JsonValue;
      scopeId?: string;
    },
    signal?: AbortSignal,
  ): Promise<ToolOutputRef> | ToolOutputRef;
  get(
    ref: string,
    range?: { offset?: number; limit?: number; scopeId?: string },
    signal?: AbortSignal,
  ): Promise<ToolOutputDocument | undefined> | ToolOutputDocument | undefined;
  clear?(scopeId?: string): void;
}

export interface ContextOptimizerOptions {
  enabled?: boolean;
  /** Number of newest tool-bearing turns kept completely unmasked (default 3). */
  keepRecentToolTurns?: number;
  /** Minimum tool-bearing turns between watermark advances to preserve KV prefix cache (default 2). */
  maskStrideTurns?: number;
  /** Unmasked old tool-result character threshold before advancing watermark (default 24_000). */
  maskStrideChars?: number;
  /** Inline character threshold above which a single tool result is excerpted & spilled (default 12_000). */
  maxInlineToolOutputChars?: number;
  headChars?: number;
  diagnosticChars?: number;
  tailChars?: number;
  store?: ToolOutputStore;
}

export interface LoopMetrics {
  schema: "mosen.harness.metrics.v1";
  engine: "pi" | "mosen-v2";
  modelProvider: string;
  modelId: string;

  wallMs: number;
  modelMs: number;
  toolMs: number;
  retrySleepMs: number;
  overlapMs: number;

  modelTurns: number;
  timeToFirstTextMs?: number;
  timeToFirstToolcallEndMs?: number;
  timeToAssistantMessageEndMs?: number;
  timeToLastToolEndMs?: number;

  tools: {
    logicalCalls: number;
    committedCalls: number;
    speculativeEligible: number;
    speculativeStarted: number;
    speculativeReused: number;
    speculativeDiscarded: number;
    attempts: number;
    retries: number;
    validationFailures: number;
    argumentRepairs: number;
    repairKinds: Record<string, number>;
    failures: number;
  };

  context: {
    inputTokens: number;
    outputTokens: number;
    reasoningTokens: number;
    cacheReadTokens: number;
    cacheWriteTokens: number;
    maskedToolResults: number;
    maskedChars: number;
    spilledOutputs: number;
    spilledChars: number;
    projectionMs: number;
    prefixHash: string;
  };

  reliability: {
    thrashingEvents: number;
    thrashingNudges: number;
    thrashingBreaks: number;
    stopReason?: LoopStopReason;
  };

  eventTraceHash: string;
  canonicalTranscriptHash: string;
}

export type LoopEvent =
  | { type: "agent_start" }
  | { type: "agent_end"; messages: LoopMessage[] }
  | { type: "turn_start" }
  | { type: "turn_end"; message: LoopMessage; toolResults: ToolResultMessage[] }
  | { type: "message_start"; message: LoopMessage }
  | {
      type: "message_update";
      message: LoopMessage;
      assistantMessageEvent: AssistantMessageEvent;
    }
  | { type: "message_end"; message: LoopMessage }
  | {
      type: "tool_execution_start";
      toolCallId: string;
      toolName: string;
      args: unknown;
    }
  | {
      type: "tool_execution_update";
      toolCallId: string;
      toolName: string;
      args: unknown;
      partialResult: unknown;
    }
  | {
      type: "tool_execution_end";
      toolCallId: string;
      toolName: string;
      result: any;
      isError: boolean;
      durationMs?: number;
    };

export type LoopEventListener = (event: LoopEvent, signal: AbortSignal) => Promise<void> | void;

export interface LoopState {
  readonly systemPrompt: string;
  model: Model<any>;
  thinkingLevel: LoopThinkingLevel;
  tools: LoopTool<any>[];
  messages: LoopMessage[];
  isStreaming: boolean;
  streamingMessage?: LoopMessage;
  pendingToolCalls: Set<string>;
  errorMessage?: string;
}

export type LoopInitialState = Partial<
  Omit<LoopState, "pendingToolCalls" | "isStreaming" | "streamingMessage" | "errorMessage">
>;

export interface LoopPortOptions {
  initialState?: LoopInitialState;
  convertToLlm?: (messages: LoopMessage[]) => Message[] | Promise<Message[]>;
  transformContext?: (messages: LoopMessage[], signal?: AbortSignal) => Promise<LoopMessage[]>;
  streamFn: LoopStreamFn;
  getApiKey?: (provider: string) => Promise<string | undefined> | string | undefined;
  onPayload?: SimpleStreamOptions["onPayload"];
  onResponse?: SimpleStreamOptions["onResponse"];
  onProviderStreamEvent?: SimpleStreamOptions["onProviderStreamEvent"];
  beforeToolCall?: (
    context: BeforeToolCallContext,
    signal?: AbortSignal,
  ) => Promise<BeforeToolCallResult | undefined>;
  afterToolCall?: (
    context: AfterToolCallContext,
    signal?: AbortSignal,
  ) => Promise<AfterToolCallResult | undefined>;
  finishTurn?: LoopFinishTurn;
  prepareRequest?: LoopPrepareRequest;
  prepareNextTurn?: (
    signal?: AbortSignal,
  ) => Promise<LoopTurnUpdate | undefined> | LoopTurnUpdate | undefined;
  prepareNextTurnWithContext?: LoopPrepareNextTurn;
  /** Pre-turn budget/credit gate running before each model request. */
  beforeModelCall?: LoopBeforeModelCall;
  steeringMode?: LoopQueueMode;
  followUpMode?: LoopQueueMode;
  sessionId?: string;
  thinkingBudgets?: ThinkingBudgets;
  transport?: Transport;
  maxRetryDelayMs?: number;
  toolExecution?: LoopToolExecutionMode;
  identity?: ClientIdentity;
  /** Mosen Harness v2 speed & reliability modules (safe defaults on `MosenAgentLoop`). */
  speculation?: SpeculationOptions;
  argumentRepair?: ArgumentRepairOptions;
  transientRetry?: TransientRetryOptions;
  thrashing?: ThrashingGuardOptions;
  contextOptimizer?: ContextOptimizerOptions;
  onMetrics?: (metrics: LoopMetrics) => void;
}

/** Provider-neutral lifecycle handle held by parents for child subagents (`Set<LoopHandle>`). */
export interface LoopHandle {
  abort(): void;
  waitForIdle(): Promise<void>;
}

/** Stable boundary decoupling runtimes and future CLIs from the underlying loop engine. */
export interface LoopPort extends LoopHandle {
  readonly state: LoopState;
  readonly signal: AbortSignal | undefined;
  readonly stopReason?: LoopStopReason;
  readonly completedBatchCalls?: ReadonlyMap<string, ToolResultMessage>;
  readonly lastMetrics?: LoopMetrics;
  steeringMode: LoopQueueMode;
  followUpMode: LoopQueueMode;
  subscribe(listener: LoopEventListener): () => void;
  steer(message: LoopMessage): void;
  followUp(message: LoopMessage): void;
  clearSteeringQueue(): void;
  clearFollowUpQueue(): void;
  clearAllQueues(): void;
  hasQueuedMessages(): boolean;
  peekQueuedMessages(): LoopMessage[];
  reset(): void;
  prompt(message: LoopMessage | LoopMessage[]): Promise<void>;
  prompt(input: string, images?: ImageContent[]): Promise<void>;
  continue(): Promise<void>;
}
