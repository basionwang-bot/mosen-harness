import type { Message, SystemMessage, ToolResultMessage } from "@earendil-works/pi-ai";
import {
  createInitialSystemMessage,
  getCurrentSystemMessage,
  getCurrentSystemPrompt,
  getCurrentTools,
  getToolStateChanges,
  toToolDeclaration,
} from "@earendil-works/pi-ai";
import type { LoopMessage, LoopTool } from "./types.js";

const NO_CHANGES = { toolsAdded: [], toolsRemoved: [] };

/**
 * Pure helper for leading system message initialization:
 * creates a leading system message carrying `systemPrompt` and declared tools unless
 * the transcript already begins with a `system` message.
 */
export function createInitialTranscriptMessages(
  systemPrompt: string | undefined,
  tools: readonly LoopTool<any>[],
  initialMessages: readonly LoopMessage[] | undefined,
): LoopMessage[] {
  const messages = initialMessages ? initialMessages.slice() : [];
  const initialMessage = createInitialSystemMessage(systemPrompt, tools.map(toToolDeclaration));
  if (messages[0]?.role !== "system" && initialMessage) {
    messages.unshift(initialMessage);
  }
  return messages;
}

/**
 * Copy a system message with its tool delta fields replaced; omit empty arrays so
 * Prompt Cache prefixes stay byte-stable.
 */
function withToolChanges(
  message: SystemMessage,
  changes: {
    toolsAdded: ReturnType<typeof getToolStateChanges>["toolsAdded"];
    toolsRemoved: ReturnType<typeof getToolStateChanges>["toolsRemoved"];
  },
): SystemMessage {
  const { toolsAdded: _added, toolsRemoved: _removed, ...rest } = message;
  return {
    ...rest,
    ...(changes.toolsAdded.length > 0 ? { toolsAdded: changes.toolsAdded } : {}),
    ...(changes.toolsRemoved.length > 0 ? { toolsRemoved: changes.toolsRemoved } : {}),
  };
}

/**
 * Pure helper computing append-only tool declaration deltas.
 *
 * Computes the diff between tools currently active in `committedMessages` + `pendingMessages`
 * (excluding any tool fields on the last pending system message) and the runtime's executable
 * `tools`. Inserts or updates a system message before the first non-system pending message so
 * replay always converges to the exact executable tool set without breaking Prompt Cache prefix
 * stability across dynamic tool set switches.
 */
export function declareToolChanges(
  committedMessages: readonly LoopMessage[],
  tools: readonly LoopTool<any>[] | undefined,
  pendingMessages: readonly LoopMessage[],
): LoopMessage[] {
  let systemIndex = -1;
  for (let i = pendingMessages.length - 1; i >= 0; i -= 1) {
    if (pendingMessages[i]?.role === "system") {
      systemIndex = i;
      break;
    }
  }
  const pending = systemIndex >= 0 ? (pendingMessages[systemIndex] as SystemMessage) : undefined;
  const baseline = pending
    ? pendingMessages.map((message, index) =>
        index === systemIndex ? withToolChanges(pending, NO_CHANGES) : message,
      )
    : pendingMessages;
  const currentTools = getCurrentTools([...committedMessages, ...baseline]);
  const changes = getToolStateChanges(currentTools, (tools ?? []).map(toToolDeclaration));
  const unchanged = changes.toolsAdded.length === 0 && changes.toolsRemoved.length === 0;
  if (pending) {
    if (unchanged && !pending.toolsAdded?.length && !pending.toolsRemoved?.length) {
      return [...pendingMessages];
    }
    return baseline.map((message, index) =>
      index === systemIndex ? withToolChanges(pending, changes) : message,
    );
  }
  if (unchanged) {
    return [...pendingMessages];
  }
  const update = withToolChanges({ role: "system", content: "", timestamp: Date.now() }, changes);
  const insertIndex = pendingMessages.findIndex((message) => message.role !== "system");
  const index = insertIndex === -1 ? pendingMessages.length : insertIndex;
  return [...pendingMessages.slice(0, index), update, ...pendingMessages.slice(index)];
}

export interface CheckpointSnapshotInput {
  /** Optional pruned prefix returned by `runtime-context.ts` for the latest model call. */
  sentContext?: { messages: readonly Message[]; sourceLength: number };
  /** The call currently pausing for approval / interaction. */
  pendingToolCallId: string;
  /** Already-completed parallel sibling results, keyed by toolCallId. */
  completedSiblings?: ReadonlyMap<string, ToolResultMessage>;
  /** Unresolved tool call ids from the trailing assistant message. */
  unresolvedToolCallIds?: ReadonlySet<string>;
}

/**
 * Pure in-memory canonical transcript state.
 *
 * Intentionally owns NO disk I/O, NO database calls, NO redaction side effects, and NO
 * context-pruning policy — those stay cleanly injected at the runtime boundary.
 */
export class Transcript {
  private _messages: LoopMessage[];

  constructor(initialMessages: readonly LoopMessage[] = []) {
    this._messages = initialMessages.slice();
  }

  get messages(): LoopMessage[] {
    return this._messages;
  }

  set messages(next: LoopMessage[]) {
    this._messages = next.slice();
  }

  get systemPrompt(): string {
    return getCurrentSystemPrompt(this._messages);
  }

  append(message: LoopMessage): void {
    this._messages.push(message);
  }

  replaceLast(message: LoopMessage): void {
    if (this._messages.length === 0) {
      this._messages.push(message);
    } else {
      this._messages[this._messages.length - 1] = message;
    }
  }

  resetToBaseline(): void {
    const baseline = getCurrentSystemMessage(this._messages);
    this._messages = baseline ? [baseline] : [];
  }

  /**
   * Build the checkpoint message list while preserving `sentContext` pruning boundaries:
   * reuses `sentContext.messages` + messages appended since `sourceLength`, and appends
   * completed parallel siblings in assistant declaration order.
   */
  snapshotForCheckpoint(input: CheckpointSnapshotInput): Message[] {
    const base: Message[] = input.sentContext
      ? [...input.sentContext.messages, ...this._messages.slice(input.sentContext.sourceLength)]
      : [...this._messages];

    if (!input.completedSiblings || input.completedSiblings.size === 0) {
      return base;
    }

    const siblings: ToolResultMessage[] = [];
    for (const message of base) {
      if (message.role !== "assistant") continue;
      for (const block of message.content) {
        if (block.type !== "toolCall") continue;
        if (block.id === input.pendingToolCallId) continue;
        if (input.unresolvedToolCallIds && !input.unresolvedToolCallIds.has(block.id)) continue;
        const completed = input.completedSiblings.get(block.id);
        if (completed) siblings.push(completed);
      }
    }

    return siblings.length > 0 ? [...base, ...siblings] : base;
  }
}
