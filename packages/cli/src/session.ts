import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { ImageContent, JsonValue, TextContent } from "@earendil-works/pi-ai";
import type {
  LoopMessage,
  ToolOutputDocument,
  ToolOutputRef,
  ToolOutputStore,
} from "@mosen/harness";
import { mosenHomeDir } from "./config.js";

export interface SavedCliSession {
  version: 1;
  id: string;
  cwd: string;
  provider: string;
  modelId: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  messages: LoopMessage[];
}

function projectSlug(cwd: string): string {
  return createHash("sha256").update(path.resolve(cwd)).digest("hex").slice(0, 12);
}

function sessionsDirFor(cwd: string): string {
  return path.join(mosenHomeDir(), "sessions", projectSlug(cwd));
}

export function generateSessionId(): string {
  const stamp = new Date()
    .toISOString()
    .replace(/[-:T.Z]/g, "")
    .slice(0, 12);
  return `${stamp}-${randomBytes(3).toString("hex")}`;
}

export function saveCliSession(session: SavedCliSession): string {
  const dir = sessionsDirFor(session.cwd);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const filePath = path.join(dir, `${session.id}.json`);
  const tmpPath = `${filePath}.tmp`;
  writeFileSync(tmpPath, JSON.stringify(session), { mode: 0o600 });
  // Atomic rename
  writeFileSync(filePath, readFileSync(tmpPath), { mode: 0o600 });
  rmSync(tmpPath, { force: true });
  return filePath;
}

export function listCliSessions(cwd: string, limit = 12): SavedCliSession[] {
  const dir = sessionsDirFor(cwd);
  if (!existsSync(dir)) return [];
  const sessions: SavedCliSession[] = [];
  for (const name of readdirSync(dir)) {
    if (!name.endsWith(".json")) continue;
    try {
      const parsed = JSON.parse(readFileSync(path.join(dir, name), "utf8")) as SavedCliSession;
      if (parsed && parsed.version === 1 && Array.isArray(parsed.messages)) {
        sessions.push(parsed);
      }
    } catch {
      // Skip corrupted session file.
    }
  }
  return sessions.sort((a, b) => b.updatedAt - a.updatedAt).slice(0, limit);
}

export function loadCliSession(cwd: string, idOrPrefix: string): SavedCliSession | undefined {
  const sessions = listCliSessions(cwd, 50);
  if (idOrPrefix === "latest") return sessions[0];
  return sessions.find((s) => s.id === idOrPrefix || s.id.startsWith(idOrPrefix));
}

function contentText(content: readonly (TextContent | ImageContent)[]): string {
  return content
    .filter((b): b is TextContent => b.type === "text")
    .map((b) => b.text)
    .join("\n");
}

/**
 * File-backed content-addressed `ToolOutputStore` for the CLI.
 * Spilled test/build logs persist under `~/.mosen/outputs/<scopeId>/` so the agent can
 * inspect slices via `read_tool_output` without holding megabytes in RAM or context.
 */
export class FileToolOutputStore implements ToolOutputStore {
  private readonly baseDir: string;
  private readonly defaultScope: string;
  private readonly memoryIndex = new Map<
    string,
    { scopeId: string; filePath: string; ref: ToolOutputRef }
  >();

  constructor(scopeId: string) {
    this.defaultScope = scopeId;
    this.baseDir = path.join(mosenHomeDir(), "outputs", scopeId.replace(/[^a-zA-Z0-9_-]/g, "_"));
  }

  put(input: {
    toolCallId: string;
    toolName: string;
    content: readonly (TextContent | ImageContent)[];
    details: unknown;
    structuredContent?: JsonValue;
    scopeId?: string;
  }): ToolOutputRef {
    const scopeId = input.scopeId ?? this.defaultScope;
    const text = contentText(input.content);
    const sha256 = createHash("sha256")
      .update(scopeId)
      .update("\0")
      .update(input.toolCallId)
      .update("\0")
      .update(input.toolName)
      .update("\0")
      .update(text)
      .digest("hex");
    const refId = `out_${sha256.slice(0, 20)}`;
    const existing = this.memoryIndex.get(refId);
    if (existing && existing.scopeId === scopeId) return existing.ref;

    mkdirSync(this.baseDir, { recursive: true, mode: 0o700 });
    const filePath = path.join(this.baseDir, `${refId}.json`);
    const ref: ToolOutputRef = {
      ref: refId,
      toolCallId: input.toolCallId,
      toolName: input.toolName,
      chars: text.length,
      bytes: Buffer.byteLength(text, "utf8"),
      sha256,
    };
    const doc: ToolOutputDocument = {
      ref,
      content: input.content.map((b) => ({ ...b })),
      details: input.details,
      ...(input.structuredContent === undefined
        ? {}
        : { structuredContent: input.structuredContent }),
    };
    writeFileSync(filePath, JSON.stringify(doc), { mode: 0o600 });
    this.memoryIndex.set(refId, { scopeId, filePath, ref });
    return ref;
  }

  get(
    ref: string,
    range?: { offset?: number; limit?: number; scopeId?: string },
  ): ToolOutputDocument | undefined {
    const indexed = this.memoryIndex.get(ref);
    if (indexed && range?.scopeId && indexed.scopeId !== range.scopeId) return undefined;
    const filePath = indexed?.filePath ?? path.join(this.baseDir, `${path.basename(ref)}.json`);
    if (!existsSync(filePath)) return undefined;
    let doc: ToolOutputDocument;
    try {
      doc = JSON.parse(readFileSync(filePath, "utf8")) as ToolOutputDocument;
    } catch {
      return undefined;
    }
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
    const more = offset + slice.length < fullText.length;
    const footer = more
      ? `\n\n[Showing chars ${offset}..${offset + slice.length} of ${fullText.length}; pass offset=${offset + slice.length} to read more]`
      : `\n\n[End of output ref=${ref}, total ${fullText.length} chars]`;
    return {
      ...doc,
      content: [{ type: "text", text: `${slice}${footer}` }],
    };
  }

  clear(): void {
    this.memoryIndex.clear();
    rmSync(this.baseDir, { recursive: true, force: true });
  }
}
