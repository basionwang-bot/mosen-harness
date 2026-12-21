import { createHash } from "node:crypto";
import type { ImageContent, JsonValue, TextContent } from "@earendil-works/pi-ai";
import type { LoopTool, ToolOutputDocument, ToolOutputRef, ToolOutputStore } from "./types.js";

const DIAGNOSTIC_LINE_PATTERN =
  /\b(error|err|fail(?:ed|ure)?|exception|traceback|panic|fatal|warn(?:ing)?|stderr|denied|timeout|timed out|status\s*[:=]\s*[45]\d\d)\b/i;

const DEFAULT_MAX_STORE_ENTRIES = 256;

function contentText(content: readonly (TextContent | ImageContent)[]): string {
  return content
    .filter((block): block is TextContent => block.type === "text")
    .map((block) => block.text)
    .join("\n");
}

function stableDocumentDigest(input: {
  scopeId: string;
  toolCallId: string;
  toolName: string;
  content: readonly (TextContent | ImageContent)[];
  details: unknown;
  structuredContent?: JsonValue;
}): string {
  const hash = createHash("sha256");
  hash.update(input.scopeId);
  hash.update("\0");
  hash.update(input.toolCallId);
  hash.update("\0");
  hash.update(input.toolName);
  hash.update("\0");
  for (const block of input.content) {
    hash.update(block.type);
    hash.update("\0");
    if (block.type === "text") {
      hash.update(block.text);
    } else {
      hash.update(block.mimeType);
      hash.update("\0");
      hash.update(block.data);
    }
    hash.update("\0");
  }
  try {
    hash.update(JSON.stringify(input.details) ?? "");
  } catch {
    hash.update(String(input.details));
  }
  hash.update("\0");
  if (input.structuredContent !== undefined) {
    hash.update(JSON.stringify(input.structuredContent) ?? "");
  }
  return hash.digest("hex");
}

interface StoredRecord {
  scopeId: string;
  doc: ToolOutputDocument;
}

/**
 * Default in-memory content-addressed store for spilled tool outputs with run-scope
 * ownership checks and bounded FIFO/LRU retention.
 */
export class InMemoryToolOutputStore implements ToolOutputStore {
  private readonly records = new Map<string, StoredRecord>();
  private readonly maxEntries: number;
  private readonly defaultScopeId: string;

  constructor(options: { maxEntries?: number; scopeId?: string } = {}) {
    const rawMax = options.maxEntries;
    this.maxEntries =
      typeof rawMax === "number" && Number.isFinite(rawMax) && rawMax >= 1
        ? Math.floor(rawMax)
        : DEFAULT_MAX_STORE_ENTRIES;
    this.defaultScopeId = options.scopeId ?? "default";
  }

  put(input: {
    toolCallId: string;
    toolName: string;
    content: readonly (TextContent | ImageContent)[];
    details: unknown;
    structuredContent?: JsonValue;
    scopeId?: string;
  }): ToolOutputRef {
    const scopeId = input.scopeId ?? this.defaultScopeId;
    const serialized = contentText(input.content);
    const sha256 = stableDocumentDigest({
      scopeId,
      toolCallId: input.toolCallId,
      toolName: input.toolName,
      content: input.content,
      details: input.details,
      structuredContent: input.structuredContent,
    });
    const refId = `out_${sha256.slice(0, 24)}`;
    const existing = this.records.get(refId);
    if (existing && existing.scopeId === scopeId) {
      // Refresh LRU position.
      this.records.delete(refId);
      this.records.set(refId, existing);
      return existing.doc.ref;
    }

    const ref: ToolOutputRef = {
      ref: refId,
      toolCallId: input.toolCallId,
      toolName: input.toolName,
      chars: serialized.length,
      bytes: Buffer.byteLength(serialized, "utf8"),
      sha256,
    };
    this.records.set(refId, {
      scopeId,
      doc: {
        ref,
        content: input.content.map((block) => ({ ...block })),
        details: input.details,
        ...(input.structuredContent === undefined
          ? {}
          : { structuredContent: input.structuredContent }),
      },
    });

    while (this.records.size > this.maxEntries) {
      const oldestKey = this.records.keys().next().value;
      if (oldestKey === undefined) break;
      this.records.delete(oldestKey);
    }

    return ref;
  }

  get(
    ref: string,
    range?: { offset?: number; limit?: number; scopeId?: string },
  ): ToolOutputDocument | undefined {
    const entry = this.records.get(ref);
    if (!entry) return undefined;
    const requestedScope = range?.scopeId;
    if (requestedScope !== undefined && entry.scopeId !== requestedScope) {
      return undefined;
    }
    const doc = entry.doc;
    if (!range || (range.offset === undefined && range.limit === undefined)) {
      return doc;
    }
    const fullText = contentText(doc.content);
    const offset = Math.max(0, Number.isFinite(range.offset) ? Math.floor(range.offset ?? 0) : 0);
    const limit = Math.max(
      1,
      Math.min(24_000, Number.isFinite(range.limit) ? Math.floor(range.limit ?? 8_000) : 8_000),
    );
    const slice = fullText.slice(offset, offset + limit);
    const hasMore = offset + slice.length < fullText.length;
    const footer = hasMore
      ? `\n\n[Showing chars ${offset}..${offset + slice.length} of ${fullText.length}; pass offset=${offset + slice.length} to read more]`
      : `\n\n[End of output ref=${ref}, total ${fullText.length} chars]`;
    return {
      ...doc,
      content: [{ type: "text", text: `${slice}${footer}` }],
    };
  }

  clear(scopeId?: string): void {
    if (!scopeId) {
      this.records.clear();
      return;
    }
    for (const [key, entry] of this.records.entries()) {
      if (entry.scopeId === scopeId) {
        this.records.delete(key);
      }
    }
  }

  get size(): number {
    return this.records.size;
  }
}

export interface SpillExcerptOptions {
  headChars?: number;
  diagnosticChars?: number;
  tailChars?: number;
}

function finiteBoundedInt(value: number | undefined, fallback: number, min: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.floor(value));
}

function extractDiagnosticSnippets(text: string, maxChars: number, maxSnippets = 12): string[] {
  if (maxChars <= 0 || !text) return [];
  // Split on real newlines AND JSON-escaped `\n` so stringified log fields stay searchable.
  const segments = text.split(/\r?\n|\\n/);
  const matched: string[] = [];
  const seen = new Set<string>();
  let collected = 0;

  for (const segment of segments) {
    if (matched.length >= maxSnippets) break;
    const match = DIAGNOSTIC_LINE_PATTERN.exec(segment);
    if (!match) continue;
    let snippet: string;
    if (segment.length <= 260) {
      snippet = segment.trim();
    } else {
      const start = Math.max(0, match.index - 80);
      const end = Math.min(segment.length, start + 260);
      snippet = `${start > 0 ? "..." : ""}${segment.slice(start, end).trim()}${end < segment.length ? "..." : ""}`;
    }
    if (!snippet || seen.has(snippet)) continue;
    if (collected + snippet.length + 1 > maxChars) break;
    seen.add(snippet);
    matched.push(snippet);
    collected += snippet.length + 1;
  }
  return matched;
}

/**
 * Deterministic head + diagnostic excerpts + tail formatter for oversized tool outputs.
 * Never embeds timestamps or non-deterministic IDs so prompt prefix caching stays stable.
 */
export function formatSpilledToolOutput(
  fullText: string,
  ref: ToolOutputRef,
  options: SpillExcerptOptions = {},
): string {
  const headChars = finiteBoundedInt(options.headChars, 3_200, 200);
  const diagnosticChars = finiteBoundedInt(options.diagnosticChars, 2_400, 0);
  const tailChars = finiteBoundedInt(options.tailChars, 2_400, 200);

  const head = fullText.slice(0, headChars);
  const tailStart = Math.max(headChars, fullText.length - tailChars);
  const tail = fullText.slice(tailStart);

  let diagnosticSection = "";
  if (diagnosticChars > 0 && tailStart > headChars) {
    const middle = fullText.slice(headChars, tailStart);
    const matchedLines = extractDiagnosticSnippets(middle, diagnosticChars);
    if (matchedLines.length > 0) {
      diagnosticSection = `\n\n--- Diagnostic lines from omitted middle ---\n${matchedLines.join("\n")}`;
    }
  }

  const omitted = Math.max(0, tailStart - headChars);
  return [
    `[Output spilled: tool=${ref.toolName}, chars=${ref.chars}, ref=${ref.ref}, sha256=${ref.sha256.slice(0, 12)}]`,
    head,
    omitted > 0
      ? `\n... [${omitted} chars omitted; use read_tool_output(ref="${ref.ref}") to inspect slices] ...`
      : "",
    diagnosticSection,
    tail ? `\n--- Tail ---\n${tail}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

/**
 * Deterministic stub used when stride observation masking folds an older tool result.
 * Preserves concise diagnostic lines (if any) so error codes are never lost across turns,
 * while remaining byte-identical across turns to preserve provider KV prefix caches.
 */
export function formatMaskedToolStub(ref: ToolOutputRef, fullText?: string): string {
  const compactPreview = fullText
    ? ` preview=${JSON.stringify(fullText.replace(/\s+/g, " ").trim().slice(0, 100))}`
    : "";
  const diagnostics = fullText ? extractDiagnosticSnippets(fullText, 280, 3) : [];
  const diagPart =
    diagnostics.length > 0 ? ` diagnostics=${JSON.stringify(diagnostics.join(" | "))}` : "";
  return `[Masked tool output: ${ref.toolName}, ${ref.chars} chars, ref=${ref.ref}, sha256=${ref.sha256.slice(0, 12)}${compactPreview}${diagPart}]`;
}

/**
 * Reusable CLI-ready read-only tool allowing the model to inspect bounded slices of
 * spilled or masked tool outputs by `ref` within the active run's scope.
 */
export function createReadToolOutputTool(
  store: ToolOutputStore,
  options: { scopeId?: string } = {},
): LoopTool<{ ref: string }> {
  return {
    name: "read_tool_output",
    label: "Read tool output",
    description:
      "Read a bounded character slice of a previously spilled or masked tool output by its ref ID.",
    readOnly: true,
    idempotent: true,
    speculativeSafe: true,
    parameters: {
      type: "object",
      properties: {
        ref: { type: "string", description: "Output reference ID such as out_1a2b3c4d5e6f." },
        offset: { type: "integer", description: "Zero-based character offset (default 0)." },
        limit: {
          type: "integer",
          description: "Maximum characters to return (default 8000, max 24000).",
        },
      },
      required: ["ref"],
    } as never,
    execute: async (_toolCallId, params, signal) => {
      const ref = String(params?.ref ?? "").trim();
      const offset = typeof params?.offset === "number" ? params.offset : 0;
      const limit = typeof params?.limit === "number" ? params.limit : 8_000;
      if (!ref) {
        return {
          content: [{ type: "text", text: "Missing required parameter: ref" }],
          details: { ref: "" },
          isError: true,
        };
      }
      const doc = await store.get(
        ref,
        { offset, limit, ...(options.scopeId ? { scopeId: options.scopeId } : {}) },
        signal,
      );
      if (!doc) {
        return {
          content: [
            {
              type: "text",
              text: `Output ref "${ref}" is unavailable in the active output store.`,
            },
          ],
          details: { ref },
          isError: true,
        };
      }
      return {
        content: [...doc.content],
        details: { ref },
      };
    },
  };
}
