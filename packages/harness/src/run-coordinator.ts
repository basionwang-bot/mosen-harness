import type {
  AssistantMessage,
  ClientIdentity,
  ImageContent,
  Message,
  Model,
  SimpleStreamOptions,
  ThinkingBudgets,
  ThinkingLevel,
  ToolResultMessage,
  Transport,
  Usage,
} from "@earendil-works/pi-ai";
import { mergeClientIdentity, normalizeContext } from "@earendil-works/pi-ai";
import { ContextOptimizer } from "./context-optimizer.js";
import { EventLedger, RunMetricsCollector } from "./event-ledger.js";
import { SpeculativeDispatchLedger } from "./speculation.js";
import { buildRecoveryGuidanceMessage, ThrashingGuard } from "./thrashing-guard.js";
import { commitToolPlan, createSpeculationRunner } from "./tool-scheduler.js";
import { createInitialTranscriptMessages, declareToolChanges, Transcript } from "./transcript.js";
import type {
  AfterToolCallContext,
  AfterToolCallResult,
  ArgumentRepairOptions,
  BeforeToolCallContext,
  BeforeToolCallResult,
  LoopBeforeModelCall,
  LoopContext,
  LoopEvent,
  LoopEventListener,
  LoopFinishTurn,
  LoopInitialState,
  LoopMessage,
  LoopMetrics,
  LoopPort,
  LoopPortOptions,
  LoopPrepareNextTurn,
  LoopPrepareRequest,
  LoopQueueMode,
  LoopState,
  LoopStopReason,
  LoopStreamFn,
  LoopTool,
  LoopToolExecutionMode,
  LoopTurnContext,
  LoopTurnUpdate,
  SpeculationOptions,
  TransientRetryOptions,
} from "./types.js";

export const DEFAULT_HARNESS_IDENTITY: ClientIdentity = {
  attribution: {
    name: "Mosen Harness",
    url: "https://github.com/basionwang-bot/mosen-harness",
  },
};

export type RunPhase =
  | "idle"
  | "requesting_model"
  | "receiving_model"
  | "sealing_assistant"
  | "committing_tools"
  | "awaiting_follow_up"
  | "stopped";

const ZERO_USAGE: Usage = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

const PLACEHOLDER_MODEL: Model<any> = {
  id: "unknown",
  name: "unknown",
  api: "unknown",
  provider: "unknown",
  baseUrl: "",
  reasoning: false,
  input: [],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 0,
  maxTokens: 0,
};

function filterLlmRoles(messages: LoopMessage[]): Message[] {
  return messages.filter(
    (msg) =>
      msg.role === "system" ||
      msg.role === "user" ||
      msg.role === "assistant" ||
      msg.role === "toolResult",
  );
}

class MessageMailbox {
  private readonly items: LoopMessage[] = [];
  mode: LoopQueueMode;

  constructor(mode: LoopQueueMode) {
    this.mode = mode;
  }

  push(message: LoopMessage): void {
    this.items.push(message);
  }

  get isEmpty(): boolean {
    return this.items.length === 0;
  }

  peekBatch(): LoopMessage[] {
    if (this.items.length === 0) return [];
    return this.mode === "all" ? this.items.slice() : [this.items[0]!];
  }

  takeBatch(): LoopMessage[] {
    if (this.items.length === 0) return [];
    return this.mode === "all" ? this.items.splice(0, this.items.length) : [this.items.shift()!];
  }

  clear(): void {
    this.items.length = 0;
  }
}

interface RunSlot {
  done: Promise<void>;
  release: () => void;
  controller: AbortController;
}

interface TurnRuntimeSettings {
  model: Model<any>;
  reasoning?: ThinkingLevel;
  maxTokens?: number;
  sessionId?: string;
  transport: Transport;
  thinkingBudgets?: ThinkingBudgets;
  maxRetryDelayMs?: number;
  toolExecution: LoopToolExecutionMode;
  identity?: ClientIdentity;
  onPayload?: SimpleStreamOptions["onPayload"];
  onResponse?: SimpleStreamOptions["onResponse"];
  onProviderStreamEvent?: SimpleStreamOptions["onProviderStreamEvent"];
}

/**
 * Mosen Harness v2 coordinator (`MosenAgentLoop`).
 *
 * Clean-room discriminated-phase runtime implementing `LoopPort` with:
 * - Mid-stream speculative execution on `toolcall_end` with sequential barriers & cancellation
 * - Lazy security-safe JSON-Schema argument repair
 * - Abort-aware transient micro-retry for read-only / idempotent tools
 * - Run-local thrashing & oscillation detection with prefix-cache-safe recovery guidance
 * - Lossless projection-only stride observation masking & oversized output spilling
 * - Native `beforeModelCall` pre-turn soft budget circuit-breaker & structured `LoopMetrics`
 */
export class MosenAgentLoop implements LoopPort {
  private readonly transcript: Transcript;
  private readonly ledger = new EventLedger();
  private readonly steeringBox: MessageMailbox;
  private readonly followUpBox: MessageMailbox;
  private readonly completedSiblings = new Map<string, ToolResultMessage>();
  private readonly contextOptimizer: ContextOptimizer;
  private readonly thrashingGuard: ThrashingGuard;

  private toolsList: LoopTool<any>[];
  private readonly liveState: LoopState;
  private activeSlot?: RunSlot;
  private currentPhase: RunPhase = "idle";
  private finalStopReason?: LoopStopReason;
  private latestMetrics?: LoopMetrics;

  convertToLlm: (messages: LoopMessage[]) => Message[] | Promise<Message[]>;
  transformContext?: (messages: LoopMessage[], signal?: AbortSignal) => Promise<LoopMessage[]>;
  streamFunction: LoopStreamFn;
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
  prepareNextTurn?: LoopPortOptions["prepareNextTurn"];
  prepareNextTurnWithContext?: LoopPrepareNextTurn;
  beforeModelCall?: LoopBeforeModelCall;
  sessionId?: string;
  thinkingBudgets?: ThinkingBudgets;
  transport: Transport;
  maxRetryDelayMs?: number;
  toolExecution: LoopToolExecutionMode;
  identity?: ClientIdentity;
  speculation?: SpeculationOptions;
  argumentRepair?: ArgumentRepairOptions;
  transientRetry?: TransientRetryOptions;
  onMetrics?: (metrics: LoopMetrics) => void;

  constructor(options: LoopPortOptions) {
    const initial: LoopInitialState | undefined = options.initialState;
    this.toolsList = initial?.tools ? initial.tools.slice() : [];
    this.transcript = new Transcript(
      createInitialTranscriptMessages(initial?.systemPrompt, this.toolsList, initial?.messages),
    );

    const coordinator = this;
    this.liveState = {
      get systemPrompt() {
        return coordinator.transcript.systemPrompt;
      },
      model: initial?.model ?? PLACEHOLDER_MODEL,
      thinkingLevel: initial?.thinkingLevel ?? "off",
      get tools() {
        return coordinator.toolsList;
      },
      set tools(next: LoopTool<any>[]) {
        coordinator.toolsList = next.slice();
      },
      get messages() {
        return coordinator.transcript.messages;
      },
      set messages(next: LoopMessage[]) {
        coordinator.transcript.messages = next;
      },
      isStreaming: false,
      streamingMessage: undefined,
      pendingToolCalls: new Set(),
      errorMessage: undefined,
    };

    this.convertToLlm = options.convertToLlm ?? filterLlmRoles;
    this.transformContext = options.transformContext;
    this.streamFunction = options.streamFn;
    this.getApiKey = options.getApiKey;
    this.onPayload = options.onPayload;
    this.onResponse = options.onResponse;
    this.onProviderStreamEvent = options.onProviderStreamEvent;
    this.beforeToolCall = options.beforeToolCall;
    this.afterToolCall = options.afterToolCall;
    this.finishTurn = options.finishTurn;
    this.prepareRequest = options.prepareRequest;
    this.prepareNextTurn = options.prepareNextTurn;
    this.prepareNextTurnWithContext = options.prepareNextTurnWithContext;
    this.beforeModelCall = options.beforeModelCall;
    this.steeringBox = new MessageMailbox(options.steeringMode ?? "one-at-a-time");
    this.followUpBox = new MessageMailbox(options.followUpMode ?? "one-at-a-time");
    this.sessionId = options.sessionId;
    this.thinkingBudgets = options.thinkingBudgets;
    this.transport = options.transport ?? "auto";
    this.maxRetryDelayMs = options.maxRetryDelayMs;
    this.toolExecution = options.toolExecution ?? "parallel";
    this.identity = options.identity;
    this.speculation = options.speculation;
    this.argumentRepair = options.argumentRepair;
    this.transientRetry = options.transientRetry;
    this.onMetrics = options.onMetrics;

    const runScope = options.sessionId || `mosen-loop-${Date.now().toString(36)}`;
    this.contextOptimizer = new ContextOptimizer(options.contextOptimizer, runScope);
    this.thrashingGuard = new ThrashingGuard(options.thrashing, runScope);
  }

  get state(): LoopState {
    return this.liveState;
  }

  get phase(): RunPhase {
    return this.currentPhase;
  }

  get stopReason(): LoopStopReason | undefined {
    return this.finalStopReason;
  }

  get lastMetrics(): LoopMetrics | undefined {
    return this.latestMetrics;
  }

  get outputStore() {
    return this.contextOptimizer.store;
  }

  get completedBatchCalls(): ReadonlyMap<string, ToolResultMessage> {
    return this.completedSiblings;
  }

  get steeringMode(): LoopQueueMode {
    return this.steeringBox.mode;
  }

  set steeringMode(mode: LoopQueueMode) {
    this.steeringBox.mode = mode;
  }

  get followUpMode(): LoopQueueMode {
    return this.followUpBox.mode;
  }

  set followUpMode(mode: LoopQueueMode) {
    this.followUpBox.mode = mode;
  }

  get signal(): AbortSignal | undefined {
    return this.activeSlot?.controller.signal;
  }

  subscribe(listener: LoopEventListener): () => void {
    return this.ledger.subscribe(listener);
  }

  steer(message: LoopMessage): void {
    this.steeringBox.push(message);
    this.thrashingGuard.onUserIntervention();
  }

  followUp(message: LoopMessage): void {
    this.followUpBox.push(message);
  }

  clearSteeringQueue(): void {
    this.steeringBox.clear();
  }

  clearFollowUpQueue(): void {
    this.followUpBox.clear();
  }

  clearAllQueues(): void {
    this.steeringBox.clear();
    this.followUpBox.clear();
  }

  hasQueuedMessages(): boolean {
    return !this.steeringBox.isEmpty || !this.followUpBox.isEmpty;
  }

  peekQueuedMessages(): LoopMessage[] {
    const steering = this.steeringBox.peekBatch();
    return steering.length > 0 ? steering : this.followUpBox.peekBatch();
  }

  abort(): void {
    this.activeSlot?.controller.abort();
  }

  waitForIdle(): Promise<void> {
    return this.activeSlot?.done ?? Promise.resolve();
  }

  reset(): void {
    if (this.activeSlot) {
      throw new Error("Cannot reset loop while a run is active.");
    }
    this.transcript.resetToBaseline();
    this.liveState.isStreaming = false;
    this.liveState.streamingMessage = undefined;
    this.liveState.pendingToolCalls = new Set();
    this.liveState.errorMessage = undefined;
    this.completedSiblings.clear();
    this.clearAllQueues();
    this.contextOptimizer.reset(true);
    this.thrashingGuard.reset();
    this.finalStopReason = undefined;
    this.currentPhase = "idle";
  }

  async prompt(input: string, images?: ImageContent[]): Promise<void>;
  async prompt(input: LoopMessage | LoopMessage[]): Promise<void>;
  async prompt(
    input: string | LoopMessage | LoopMessage[],
    images?: ImageContent[],
  ): Promise<void> {
    if (this.activeSlot) {
      throw new Error(
        "Agent is already processing a prompt. Use steer() or followUp() to queue messages, or wait for completion.",
      );
    }
    const entries = this.normalizePromptInput(input, images);
    await this.executeRun(entries);
  }

  async continue(): Promise<void> {
    if (this.activeSlot) {
      throw new Error("Agent is already processing. Wait for completion before continuing.");
    }
    const messages = this.transcript.messages;
    if (messages.length === 0) {
      throw new Error("No messages to continue from");
    }
    if (messages[messages.length - 1]?.role === "assistant") {
      const queued = this.takeNextQueuedMessages();
      if (queued.length > 0) {
        await this.executeRun(queued, { skipInitialSteering: true });
        return;
      }
      throw new Error("Cannot continue from message role: assistant");
    }
    await this.executeRun([]);
  }

  private normalizePromptInput(
    input: string | LoopMessage | LoopMessage[],
    images?: ImageContent[],
  ): LoopMessage[] {
    if (Array.isArray(input)) return input.slice();
    if (typeof input !== "string") return [input];
    const content: Array<{ type: "text"; text: string } | ImageContent> = [
      { type: "text", text: input },
      ...(images ?? []),
    ];
    return [{ role: "user", content, timestamp: Date.now() }];
  }

  private takeNextQueuedMessages(): LoopMessage[] {
    const steering = this.steeringBox.takeBatch();
    return steering.length > 0 ? steering : this.followUpBox.takeBatch();
  }

  private readRuntimeSettings(): TurnRuntimeSettings {
    return {
      model: this.liveState.model,
      reasoning: this.liveState.thinkingLevel === "off" ? undefined : this.liveState.thinkingLevel,
      sessionId: this.sessionId,
      transport: this.transport,
      thinkingBudgets: this.thinkingBudgets,
      maxRetryDelayMs: this.maxRetryDelayMs,
      toolExecution: this.toolExecution,
      identity: this.identity,
      onPayload: this.onPayload,
      onResponse: this.onResponse,
      onProviderStreamEvent: this.onProviderStreamEvent,
    };
  }

  private syncExternalMutations(settings: TurnRuntimeSettings): TurnRuntimeSettings {
    return {
      ...settings,
      model: this.liveState.model,
      reasoning: this.liveState.thinkingLevel === "off" ? undefined : this.liveState.thinkingLevel,
    };
  }

  private applyTurnOverrides(
    settings: TurnRuntimeSettings,
    update: Pick<LoopTurnUpdate, "model" | "thinkingLevel">,
  ): TurnRuntimeSettings {
    if (update.model) this.liveState.model = update.model;
    if (update.thinkingLevel !== undefined) this.liveState.thinkingLevel = update.thinkingLevel;
    return {
      ...settings,
      model: update.model ?? settings.model,
      reasoning:
        update.thinkingLevel === undefined
          ? settings.reasoning
          : update.thinkingLevel === "off"
            ? undefined
            : update.thinkingLevel,
    };
  }

  private async publish(
    event: LoopEvent,
    signal: AbortSignal,
    metrics: RunMetricsCollector,
  ): Promise<void> {
    await this.ledger.publish(event, this.liveState, this.transcript, signal, metrics);
  }

  private async executeRun(
    seedMessages: readonly LoopMessage[],
    options: { skipInitialSteering?: boolean } = {},
  ): Promise<void> {
    if (this.activeSlot) {
      throw new Error("Agent is already processing.");
    }
    const controller = new AbortController();
    let release = () => {};
    const done = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.activeSlot = { done, release, controller };
    this.liveState.isStreaming = true;
    this.liveState.streamingMessage = undefined;
    this.liveState.errorMessage = undefined;
    this.finalStopReason = undefined;
    this.completedSiblings.clear();
    this.thrashingGuard.reset();

    const metrics = new RunMetricsCollector();
    metrics.modelProvider = this.liveState.model.provider;
    metrics.modelId = this.liveState.model.id;

    try {
      await this.drivePhases(seedMessages, options, controller.signal, metrics);
    } catch (error) {
      await this.emitFailure(error, controller.signal, metrics);
    } finally {
      const thrashStats = this.thrashingGuard.stats;
      metrics.thrashingEvents = thrashStats.events;
      metrics.thrashingNudges = thrashStats.nudges;
      metrics.thrashingBreaks = thrashStats.breaks;
      metrics.modelProvider = this.liveState.model.provider;
      metrics.modelId = this.liveState.model.id;

      this.latestMetrics = metrics.finalize(this.transcript.messages, this.finalStopReason);
      this.currentPhase = "idle";
      this.liveState.isStreaming = false;
      this.liveState.streamingMessage = undefined;
      this.liveState.pendingToolCalls = new Set();
      this.completedSiblings.clear();
      this.activeSlot?.release();
      this.activeSlot = undefined;
      try {
        this.onMetrics?.(this.latestMetrics);
      } catch {
        // Metrics observers are non-fatal.
      }
    }
  }

  private async emitFailure(
    error: unknown,
    signal: AbortSignal,
    metrics: RunMetricsCollector,
  ): Promise<void> {
    this.currentPhase = "stopped";
    this.finalStopReason = signal.aborted ? "aborted" : "failed";
    const assistantError: AssistantMessage = {
      role: "assistant",
      content: [{ type: "text", text: "" }],
      api: this.liveState.model.api,
      provider: this.liveState.model.provider,
      model: this.liveState.model.id,
      usage: ZERO_USAGE,
      stopReason: signal.aborted ? "aborted" : "error",
      errorMessage: error instanceof Error ? error.message : String(error),
      timestamp: Date.now(),
    };
    await this.publish({ type: "message_start", message: assistantError }, signal, metrics);
    await this.publish({ type: "message_end", message: assistantError }, signal, metrics);
    await this.publish(
      { type: "turn_end", message: assistantError, toolResults: [] },
      signal,
      metrics,
    );
    await this.publish({ type: "agent_end", messages: [assistantError] }, signal, metrics);
  }

  /**
   * Explicit phase-driven run coordinator (`idle -> requesting_model -> receiving_model
   * -> sealing_assistant -> committing_tools -> awaiting_follow_up -> stopped`).
   */
  private async drivePhases(
    seedMessages: readonly LoopMessage[],
    options: { skipInitialSteering?: boolean },
    signal: AbortSignal,
    metrics: RunMetricsCollector,
  ): Promise<void> {
    const workingMessages = this.transcript.messages.slice();
    let currentTools = this.toolsList.slice();
    const emittedSeed =
      seedMessages.length > 0
        ? declareToolChanges(workingMessages, currentTools, seedMessages)
        : [];

    let context: LoopContext = {
      messages: [...workingMessages, ...emittedSeed],
      tools: currentTools,
    };
    const runDelta: LoopMessage[] = [...emittedSeed];
    let settings = this.readRuntimeSettings();

    await this.publish({ type: "agent_start" }, signal, metrics);
    await this.publish({ type: "turn_start" }, signal, metrics);
    for (const msg of emittedSeed) {
      await this.publish({ type: "message_start", message: msg }, signal, metrics);
      await this.publish({ type: "message_end", message: msg }, signal, metrics);
    }

    let previousTurn: LoopTurnContext | undefined;
    let turnNumber = 0;
    let queuedMessages: LoopMessage[] = options.skipInitialSteering
      ? []
      : this.steeringBox.takeBatch();
    let forcedContinuation = false;
    let phase: RunPhase = "requesting_model";

    while (phase !== "stopped") {
      this.currentPhase = phase;

      if (phase === "requesting_model") {
        let preparedMessages: LoopMessage[] = [];
        if (previousTurn) {
          settings = this.syncExternalMutations(settings);
          currentTools = this.toolsList.slice();
          context = { ...context, tools: currentTools };
          const nextTurnUpdate = this.prepareNextTurnWithContext
            ? await this.prepareNextTurnWithContext(previousTurn, signal)
            : this.prepareNextTurn
              ? await this.prepareNextTurn(signal)
              : undefined;
          if (nextTurnUpdate) {
            context = nextTurnUpdate.context ?? context;
            preparedMessages = nextTurnUpdate.messages ?? [];
            settings = this.applyTurnOverrides(settings, nextTurnUpdate);
          }
          if (queuedMessages.length === 0) {
            queuedMessages = this.steeringBox.takeBatch();
          }
          await this.publish({ type: "turn_start" }, signal, metrics);
        }

        const inbound = declareToolChanges(context.messages, context.tools, [
          ...preparedMessages,
          ...queuedMessages,
        ]);
        for (const msg of inbound) {
          await this.publish({ type: "message_start", message: msg }, signal, metrics);
          await this.publish({ type: "message_end", message: msg }, signal, metrics);
          context.messages.push(msg);
          runDelta.push(msg);
        }
        queuedMessages = [];

        settings = this.syncExternalMutations(settings);
        const reqUpdate = await this.prepareRequest?.(
          {
            context,
            model: settings.model,
            thinkingLevel: settings.reasoning ?? "off",
          },
          signal,
        );
        if (reqUpdate) {
          context = reqUpdate.context ?? context;
          settings = this.applyTurnOverrides(settings, reqUpdate);
        }

        if (this.beforeModelCall) {
          const gate = await this.beforeModelCall(
            { turnIndex: turnNumber, model: settings.model, context },
            signal,
          );
          if (!gate.allow) {
            this.finalStopReason = gate.stopReason ?? "budget";
            phase = "stopped";
            break;
          }
          if (gate.maxOutputTokens !== undefined) {
            settings = { ...settings, maxTokens: gate.maxOutputTokens };
          }
        }

        turnNumber += 1;
        metrics.modelTurns = turnNumber;
        phase = "receiving_model";
        continue;
      }

      if (phase === "receiving_model") {
        const speculation = new SpeculativeDispatchLedger({
          options: this.speculation,
          mode: settings.toolExecution,
          hasBeforeToolCall: Boolean(this.beforeToolCall),
          repairOptions: this.argumentRepair,
          retryOptions: this.transientRetry,
          signal,
          tools: context.tools ?? [],
          runner: createSpeculationRunner(this.transientRetry),
        });

        const modelStart = performance.now();
        let assistantMessage: AssistantMessage;
        try {
          assistantMessage = await this.receiveAssistantStream(
            context,
            settings,
            signal,
            speculation,
            metrics,
          );
        } catch (error) {
          speculation.discardUnclaimed();
          throw error;
        } finally {
          metrics.modelMs += performance.now() - modelStart;
        }

        this.currentPhase = "sealing_assistant";
        const sealedAtMs = performance.now();
        runDelta.push(assistantMessage);

        if (assistantMessage.stopReason === "error" || assistantMessage.stopReason === "aborted") {
          speculation.discardUnclaimed();
          metrics.speculativeEligible += speculation.eligibleCount;
          metrics.speculativeStarted += speculation.startedCount;
          metrics.speculativeDiscarded += speculation.discardedCount;
          this.finalStopReason = assistantMessage.stopReason === "aborted" ? "aborted" : "failed";
          previousTurn = {
            message: assistantMessage,
            toolResults: [],
            context,
            newMessages: runDelta,
          };
          await this.finishTurn?.(previousTurn, signal);
          await this.publish(
            { type: "turn_end", message: assistantMessage, toolResults: [] },
            signal,
            metrics,
          );
          phase = "stopped";
          break;
        }

        this.currentPhase = "committing_tools";
        const hasTools = assistantMessage.content.some((block) => block.type === "toolCall");
        const toolResults: ToolResultMessage[] = [];
        let continueForTools = false;
        let thrashingStop = false;

        if (hasTools) {
          this.completedSiblings.clear();
          const batch = await commitToolPlan({
            context,
            assistantMessage,
            mode: settings.toolExecution,
            signal,
            emit: (ev) => this.publish(ev, signal, metrics),
            beforeToolCall: this.beforeToolCall,
            afterToolCall: this.afterToolCall,
            completedByCallId: this.completedSiblings,
            speculation,
            repairOptions: this.argumentRepair,
            retryOptions: this.transientRetry,
            metrics,
          });
          metrics.speculativeEligible += speculation.eligibleCount;
          metrics.speculativeStarted += speculation.startedCount;
          metrics.speculativeReused += speculation.reusedCount;
          metrics.speculativeDiscarded += speculation.discardedCount;
          metrics.overlapMs += speculation.computeOverlapSavedMs(sealedAtMs);

          toolResults.push(...batch.messages);
          continueForTools = !batch.terminate;
          if (batch.terminate) {
            this.finalStopReason = "terminated";
          }
          for (const msg of toolResults) {
            context.messages.push(msg);
            runDelta.push(msg);
          }
          this.completedSiblings.clear();

          // Evaluate thrashing only when the batch did not already terminate the run.
          if (continueForTools && !signal.aborted) {
            const assessment = await this.thrashingGuard.recordTurn(
              batch.settledRecords,
              turnNumber,
              signal,
            );
            if (assessment.triggered && assessment.decision) {
              if (assessment.decision.action === "stop") {
                this.finalStopReason = "thrashing";
                continueForTools = false;
                thrashingStop = true;
              } else if (assessment.decision.action === "nudge") {
                queuedMessages.push(buildRecoveryGuidanceMessage(assessment.decision.text));
              } else if (
                assessment.decision.action === "continue" &&
                assessment.decision.steering?.length
              ) {
                queuedMessages.push(...assessment.decision.steering);
              }
            }
          }
        } else {
          speculation.discardUnclaimed();
        }

        previousTurn = {
          message: assistantMessage,
          toolResults,
          context,
          newMessages: runDelta,
        };
        const turnDecision = await this.finishTurn?.(previousTurn, signal);
        await this.publish(
          { type: "turn_end", message: assistantMessage, toolResults },
          signal,
          metrics,
        );

        if (thrashingStop || turnDecision?.action === "end") {
          this.finalStopReason = this.finalStopReason ?? "complete";
          phase = "stopped";
          break;
        }

        const freshSteering = this.steeringBox.takeBatch();
        if (freshSteering.length > 0) {
          queuedMessages.push(...freshSteering);
        }
        forcedContinuation = turnDecision?.action === "continue";
        if (continueForTools || queuedMessages.length > 0) {
          forcedContinuation = false;
          phase = "requesting_model";
        } else {
          phase = "awaiting_follow_up";
        }
        continue;
      }

      if (phase === "awaiting_follow_up") {
        const followUps = this.followUpBox.takeBatch();
        if (followUps.length > 0) {
          forcedContinuation = false;
          queuedMessages = followUps;
          phase = "requesting_model";
          continue;
        }
        if (forcedContinuation) {
          forcedContinuation = false;
          phase = "requesting_model";
          continue;
        }
        this.finalStopReason = this.finalStopReason ?? "complete";
        phase = "stopped";
      }
    }

    this.currentPhase = "stopped";
    this.finalStopReason = this.finalStopReason ?? "complete";
    await this.publish({ type: "agent_end", messages: runDelta }, signal, metrics);
  }

  private async receiveAssistantStream(
    context: LoopContext,
    settings: TurnRuntimeSettings,
    signal: AbortSignal,
    speculation: SpeculativeDispatchLedger,
    metrics: RunMetricsCollector,
  ): Promise<AssistantMessage> {
    let viewMessages = context.messages;
    if (this.transformContext) {
      viewMessages = await this.transformContext(viewMessages, signal);
    }

    const projection = await this.contextOptimizer.project(viewMessages, signal);
    metrics.maskedToolResults += projection.maskedToolResults;
    metrics.maskedChars += projection.maskedChars;
    metrics.spilledOutputs += projection.spilledOutputs;
    metrics.spilledChars += projection.spilledChars;
    metrics.projectionMs += projection.projectionMs;
    metrics.prefixHash = projection.prefixHash;

    const llmMessages = await this.convertToLlm(projection.messages);
    const normalized = normalizeContext({ messages: llmMessages });
    const apiKey = this.getApiKey ? await this.getApiKey(settings.model.provider) : undefined;

    const stream = await this.streamFunction(settings.model, normalized, {
      reasoning: settings.reasoning,
      sessionId: settings.sessionId,
      onPayload: settings.onPayload,
      onResponse: settings.onResponse,
      onProviderStreamEvent: settings.onProviderStreamEvent,
      transport: settings.transport,
      thinkingBudgets: settings.thinkingBudgets,
      maxRetryDelayMs: settings.maxRetryDelayMs,
      ...(settings.maxTokens !== undefined ? { maxTokens: settings.maxTokens } : {}),
      apiKey,
      identity: mergeClientIdentity(DEFAULT_HARNESS_IDENTITY, settings.identity),
      signal,
    });

    // Preserve exact `finalMessage.content` array identity (WeakMap key in `cutReplies`/`providerFailures`).
    const sealFinal = async (): Promise<AssistantMessage> =>
      Object.assign(await stream.result(), { thinkingLevel: settings.reasoning ?? "off" });

    let livePartial: AssistantMessage | undefined;
    let pushedPartial = false;

    for await (const ev of stream) {
      if (ev.type === "start") {
        livePartial = ev.partial;
        context.messages.push(livePartial);
        pushedPartial = true;
        await this.publish({ type: "message_start", message: { ...livePartial } }, signal, metrics);
        continue;
      }

      if (ev.type === "done" || ev.type === "error") {
        const sealed = await sealFinal();
        if (pushedPartial) {
          context.messages[context.messages.length - 1] = sealed;
        } else {
          context.messages.push(sealed);
          await this.publish({ type: "message_start", message: { ...sealed } }, signal, metrics);
        }
        await this.publish({ type: "message_end", message: sealed }, signal, metrics);
        return sealed;
      }

      if (livePartial) {
        livePartial = ev.partial;
        context.messages[context.messages.length - 1] = livePartial;
        if (ev.type === "toolcall_start") {
          speculation.onToolCallStart(ev.contentIndex, livePartial);
        } else if (ev.type === "toolcall_delta") {
          speculation.onToolCallDelta(ev.contentIndex, ev.delta, livePartial);
        } else if (ev.type === "toolcall_end") {
          speculation.onToolCallEnd(ev.contentIndex, ev.toolCall);
        }
        await this.publish(
          {
            type: "message_update",
            assistantMessageEvent: ev,
            message: { ...livePartial },
          },
          signal,
          metrics,
        );
      }
    }

    const sealed = await sealFinal();
    if (pushedPartial) {
      context.messages[context.messages.length - 1] = sealed;
    } else {
      context.messages.push(sealed);
      await this.publish({ type: "message_start", message: { ...sealed } }, signal, metrics);
    }
    await this.publish({ type: "message_end", message: sealed }, signal, metrics);
    return sealed;
  }
}
