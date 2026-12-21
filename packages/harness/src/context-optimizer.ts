import { createHash } from "node:crypto";
import type {
  ImageContent,
  JsonValue,
  TextContent,
  ToolResultMessage,
} from "@earendil-works/pi-ai";
import {
  formatMaskedToolStub,
  formatSpilledToolOutput,
  InMemoryToolOutputStore,
} from "./tool-output-store.js";
import type { ContextOptimizerOptions, LoopMessage, ToolOutputStore } from "./types.js";

const DEFAULT_KEEP_RECENT_TOOL_TURNS = 3;
const DEFAULT_MASK_STRIDE_TURNS = 2;
const DEFAULT_MASK_STRIDE_CHARS = 24_000;
const DEFAULT_MAX_INLINE_CHARS = 12_000;

export interface ContextProjectionReport {
  messages: LoopMessage[];
  maskedToolResults: number;
  maskedChars: number;
  spilledOutputs: number;
  spilledChars: number;
  outputRefs: string[];
  watermark: number;
  prefixHash: string;
  projectionMs: number;
}

function finitePositiveInt(value: number | undefined, fallback: number, min: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.floor(value));
}

function textBlocksChars(content: readonly (TextContent | ImageContent)[]): number {
  let total = 0;
  for (const block of content) {
    if (block.type === "text") total += block.text.length;
  }
  return total;
}

function joinTextBlocks(content: readonly (TextContent | ImageContent)[]): string {
  return content
    .filter((block): block is TextContent => block.type === "text")
    .map((block) => block.text)
    .join("\n");
}

/**
 * Replaces text blocks in place while preserving the exact relative ordering of any
 * image blocks in multimodal tool results.
 */
function replaceTextInPlace(
  content: readonly (TextContent | ImageContent)[],
  replacementText: string,
): (TextContent | ImageContent)[] {
  const next: (TextContent | ImageContent)[] = [];
  let inserted = false;
  for (const block of content) {
    if (block.type === "text") {
      if (!inserted) {
        next.push({ type: "text", text: replacementText });
        inserted = true;
      }
    } else {
      next.push(block);
    }
  }
  if (!inserted) {
    next.unshift({ type: "text", text: replacementText });
  }
  return next;
}

function messageIdentity(msg: LoopMessage): string {
  if (msg.role === "toolResult") {
    return `tr:${msg.toolCallId}:${msg.toolName}:${msg.timestamp}`;
  }
  if (msg.role === "assistant") {
    const ids = msg.content
      .filter((b) => b.type === "toolCall")
      .map((b) => b.id)
      .join(",");
    return `a:${msg.timestamp}:${ids}`;
  }
  return `${msg.role}:${msg.timestamp}`;
}

function hashStablePrefix(messages: readonly LoopMessage[], upToExclusive: number): string {
  const hash = createHash("sha256");
  const limit = Math.min(messages.length, Math.max(1, upToExclusive));
  for (let i = 0; i < limit; i += 1) {
    const msg = messages[i]!;
    hash.update(msg.role);
    hash.update("\0");
    if (typeof msg.content === "string") {
      hash.update(msg.content);
    } else if (Array.isArray(msg.content)) {
      for (const block of msg.content) {
        hash.update(block.type);
        if (block.type === "text") hash.update(block.text);
        else if (block.type === "toolCall") {
          hash.update(block.id);
          hash.update(block.name);
        }
      }
    }
    hash.update("\n");
  }
  return hash.digest("hex").slice(0, 16);
}

/**
 * Lossless projection-only context optimizer.
 *
 * Never mutates the canonical `Transcript`. Before each model call:
 * 1. Detects non-append context replacements and rebases/resets its watermark cleanly.
 * 2. Spills oversized individual tool results (> `maxInlineToolOutputChars`) into `ToolOutputStore`
 *    and substitutes deterministic head + diagnostic + tail excerpts in place.
 * 3. Advances a monotonic observation-masking watermark in discrete strides so older bulky
 *    tool results collapse to byte-identical stubs without churning provider KV prefix caches.
 */
export class ContextOptimizer {
  private readonly enabled: boolean;
  private readonly keepRecentToolTurns: number;
  private readonly maskStrideTurns: number;
  private readonly maskStrideChars: number;
  private readonly maxInlineToolOutputChars: number;
  private readonly headChars?: number;
  private readonly diagnosticChars?: number;
  private readonly tailChars?: number;
  private readonly scopeId: string;
  readonly store: ToolOutputStore;

  private watermarkIndex = 0;
  private lastAdvanceToolTurn = 0;
  private watermarkPrefixIds: string[] = [];

  constructor(options: ContextOptimizerOptions = {}, scopeId = "default") {
    this.enabled = options.enabled !== false;
    this.keepRecentToolTurns = finitePositiveInt(
      options.keepRecentToolTurns,
      DEFAULT_KEEP_RECENT_TOOL_TURNS,
      1,
    );
    this.maskStrideTurns = finitePositiveInt(options.maskStrideTurns, DEFAULT_MASK_STRIDE_TURNS, 1);
    this.maskStrideChars = finitePositiveInt(
      options.maskStrideChars,
      DEFAULT_MASK_STRIDE_CHARS,
      1_000,
    );
    this.maxInlineToolOutputChars = finitePositiveInt(
      options.maxInlineToolOutputChars,
      DEFAULT_MAX_INLINE_CHARS,
      1_000,
    );
    this.headChars = options.headChars;
    this.diagnosticChars = options.diagnosticChars;
    this.tailChars = options.tailChars;
    this.scopeId = scopeId;
    this.store = options.store ?? new InMemoryToolOutputStore({ scopeId });
  }

  get watermark(): number {
    return this.watermarkIndex;
  }

  reset(clearStore = false): void {
    this.watermarkIndex = 0;
    this.lastAdvanceToolTurn = 0;
    this.watermarkPrefixIds = [];
    if (clearStore) {
      this.store.clear?.(this.scopeId);
    }
  }

  private reconcileWatermark(canonicalMessages: readonly LoopMessage[]): void {
    if (this.watermarkIndex === 0) return;
    if (canonicalMessages.length < this.watermarkIndex) {
      this.watermarkIndex = 0;
      this.lastAdvanceToolTurn = 0;
      this.watermarkPrefixIds = [];
      return;
    }
    for (let i = 0; i < this.watermarkPrefixIds.length; i += 1) {
      if (messageIdentity(canonicalMessages[i]!) !== this.watermarkPrefixIds[i]) {
        this.watermarkIndex = 0;
        this.lastAdvanceToolTurn = 0;
        this.watermarkPrefixIds = [];
        return;
      }
    }
  }

  async project(
    canonicalMessages: readonly LoopMessage[],
    signal?: AbortSignal,
  ): Promise<ContextProjectionReport> {
    const startedAt = performance.now();
    const hasToolResults = canonicalMessages.some((m) => m.role === "toolResult");
    if (!this.enabled || canonicalMessages.length === 0 || !hasToolResults) {
      return {
        messages: canonicalMessages.slice(),
        maskedToolResults: 0,
        maskedChars: 0,
        spilledOutputs: 0,
        spilledChars: 0,
        outputRefs: [],
        watermark: this.watermarkIndex,
        prefixHash: "",
        projectionMs: Math.round((performance.now() - startedAt) * 100) / 100,
      };
    }

    this.reconcileWatermark(canonicalMessages);

    const toolTurnEndIndices: number[] = [];
    for (let i = 0; i < canonicalMessages.length; i += 1) {
      if (canonicalMessages[i]!.role !== "toolResult") continue;
      while (i + 1 < canonicalMessages.length && canonicalMessages[i + 1]!.role === "toolResult") {
        i += 1;
      }
      toolTurnEndIndices.push(i);
    }

    const totalToolTurns = toolTurnEndIndices.length;
    const candidateTurnCount = Math.max(0, totalToolTurns - this.keepRecentToolTurns);
    const candidateBoundary =
      candidateTurnCount > 0 ? toolTurnEndIndices[candidateTurnCount - 1]! + 1 : 0;

    if (candidateBoundary > this.watermarkIndex) {
      const turnsSinceAdvance = totalToolTurns - this.lastAdvanceToolTurn;
      if (turnsSinceAdvance >= this.maskStrideTurns || this.lastAdvanceToolTurn === 0) {
        let newlyMaskableChars = 0;
        for (let i = this.watermarkIndex; i < candidateBoundary; i += 1) {
          const msg = canonicalMessages[i]!;
          if (msg.role === "toolResult") {
            newlyMaskableChars += textBlocksChars(msg.content);
          }
        }
        if (newlyMaskableChars >= this.maskStrideChars) {
          this.watermarkIndex = candidateBoundary;
          this.lastAdvanceToolTurn = totalToolTurns;
          this.watermarkPrefixIds = canonicalMessages
            .slice(0, this.watermarkIndex)
            .map(messageIdentity);
        }
      }
    }

    const projected: LoopMessage[] = [];
    const outputRefs: string[] = [];
    let maskedToolResults = 0;
    let maskedChars = 0;
    let spilledOutputs = 0;
    let spilledChars = 0;

    for (let i = 0; i < canonicalMessages.length; i += 1) {
      const msg = canonicalMessages[i]!;
      if (msg.role !== "toolResult") {
        projected.push(msg);
        continue;
      }

      const fullChars = textBlocksChars(msg.content);
      const isMaskedZone = i < this.watermarkIndex;
      const structuredContent = (msg as ToolResultMessage & { structuredContent?: JsonValue })
        .structuredContent;

      if (isMaskedZone && fullChars > 240) {
        const ref = await this.store.put(
          {
            toolCallId: msg.toolCallId,
            toolName: msg.toolName,
            content: msg.content,
            details: msg.details,
            ...(structuredContent === undefined ? {} : { structuredContent }),
            scopeId: this.scopeId,
          },
          signal,
        );
        const fullText = joinTextBlocks(msg.content);
        const stub = formatMaskedToolStub(ref, fullText);
        if (stub.length < fullChars) {
          const maskedMsg: ToolResultMessage = {
            ...msg,
            content: replaceTextInPlace(msg.content, stub),
          };
          projected.push(maskedMsg);
          outputRefs.push(ref.ref);
          maskedToolResults += 1;
          maskedChars += fullChars - stub.length;
          continue;
        }
      }

      if (fullChars > this.maxInlineToolOutputChars) {
        const ref = await this.store.put(
          {
            toolCallId: msg.toolCallId,
            toolName: msg.toolName,
            content: msg.content,
            details: msg.details,
            ...(structuredContent === undefined ? {} : { structuredContent }),
            scopeId: this.scopeId,
          },
          signal,
        );
        const fullText = joinTextBlocks(msg.content);
        const excerpt = formatSpilledToolOutput(fullText, ref, {
          headChars: this.headChars,
          diagnosticChars: this.diagnosticChars,
          tailChars: this.tailChars,
        });
        if (excerpt.length < fullChars) {
          const spilledMsg: ToolResultMessage = {
            ...msg,
            content: replaceTextInPlace(msg.content, excerpt),
          };
          projected.push(spilledMsg);
          outputRefs.push(ref.ref);
          spilledOutputs += 1;
          spilledChars += fullChars - excerpt.length;
          continue;
        }
      }

      projected.push(msg);
    }

    const stablePrefixBoundary = Math.max(
      1,
      this.watermarkIndex > 0 ? this.watermarkIndex : Math.min(projected.length, 4),
    );
    return {
      messages: projected,
      maskedToolResults,
      maskedChars,
      spilledOutputs,
      spilledChars,
      outputRefs,
      watermark: this.watermarkIndex,
      prefixHash: hashStablePrefix(projected, stablePrefixBoundary),
      projectionMs: Math.round((performance.now() - startedAt) * 100) / 100,
    };
  }
}
