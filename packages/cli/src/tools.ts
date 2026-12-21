import { execFile, spawn } from "node:child_process";
import type { Dirent } from "node:fs";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import type { LoopTool, ToolOutputStore } from "@mosen/harness";
import { createReadToolOutputTool } from "@mosen/harness";

const execFileAsync = promisify(execFile);

const IGNORED_DIRS = new Set([
  ".git",
  "node_modules",
  ".next",
  "dist",
  "build",
  ".turbo",
  ".cache",
  "coverage",
  ".venv",
  "__pycache__",
]);

const DANGEROUS_BASH_PATTERNS = [
  /\brm\s+-[^\s]*r[^\s]*f/i,
  /\bgit\s+push\s+.*--force/i,
  /\bgit\s+reset\s+--hard/i,
  /\bmkfs\b|\bdd\s+if=/i,
  /\bsudo\b/i,
  /\bchmod\s+777\b/i,
  /\bcurl\b[^|]*\|\s*(sh|bash|zsh)\b/i,
];

export function isDangerousCommand(command: string): boolean {
  return DANGEROUS_BASH_PATTERNS.some((pattern) => pattern.test(command));
}

export function resolveSafePath(cwd: string, rawPath: string): string {
  if (!rawPath || rawPath === ".") return cwd;
  return path.isAbsolute(rawPath) ? path.normalize(rawPath) : path.resolve(cwd, rawPath);
}

function relPath(cwd: string, fullPath: string): string {
  const rel = path.relative(cwd, fullPath);
  return rel && !rel.startsWith("..") ? rel : fullPath;
}

function isProbablyBinary(buf: Buffer): boolean {
  const sample = buf.subarray(0, Math.min(buf.length, 4096));
  for (const byte of sample) {
    if (byte === 0) return true;
  }
  return false;
}

function globToRegex(glob: string): RegExp {
  const escaped = glob
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*\//g, "(?:.*/)?")
    .replace(/\*\*/g, ".*")
    .replace(/\*/g, "[^/]*")
    .replace(/\?/g, "[^/]");
  return new RegExp(`^${escaped}$`);
}

function walkFiles(
  root: string,
  baseDir: string,
  maxFiles: number,
  out: string[],
  maxDepth = 12,
  depth = 0,
): void {
  if (depth > maxDepth || out.length >= maxFiles) return;
  let entries: Dirent[];
  try {
    entries = readdirSync(root, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (out.length >= maxFiles) return;
    if (entry.isDirectory()) {
      if (IGNORED_DIRS.has(entry.name)) continue;
      walkFiles(path.join(root, entry.name), baseDir, maxFiles, out, maxDepth, depth + 1);
    } else if (entry.isFile()) {
      out.push(path.relative(baseDir, path.join(root, entry.name)));
    }
  }
}

export async function detectGitBranch(cwd: string): Promise<string | undefined> {
  try {
    const { stdout } = await execFileAsync("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
      cwd,
      timeout: 1500,
    });
    const branch = stdout.trim();
    return branch || undefined;
  } catch {
    return undefined;
  }
}

export async function detectGitInfo(cwd: string): Promise<{ branch?: string; dirty?: boolean }> {
  const branch = await detectGitBranch(cwd);
  if (!branch) return {};
  try {
    const { stdout } = await execFileAsync("git", ["status", "--porcelain"], {
      cwd,
      timeout: 1000,
    });
    return { branch, dirty: stdout.trim().length > 0 };
  } catch {
    return { branch };
  }
}

export interface CliToolMetadata {
  mutating: boolean;
  verb: string;
  targetLabel: (args: Record<string, unknown>) => string;
  displayLabel: (args: Record<string, unknown>) => string;
  previewApproval?: (
    cwd: string,
    args: Record<string, unknown>,
  ) => { summary: string; oldText?: string; newText?: string; warning?: string };
}

export const CLI_TOOL_META: Record<string, CliToolMetadata> = {
  read_file: {
    mutating: false,
    verb: "READ",
    targetLabel: (a) => String(a.path ?? ""),
    displayLabel: (a) => `Read(${String(a.path ?? "")})`,
  },
  list_dir: {
    mutating: false,
    verb: "LIST",
    targetLabel: (a) => String(a.path ?? "."),
    displayLabel: (a) => `List(${String(a.path ?? ".")})`,
  },
  glob_files: {
    mutating: false,
    verb: "GLOB",
    targetLabel: (a) => String(a.pattern ?? "*"),
    displayLabel: (a) => `Glob(${String(a.pattern ?? "*")})`,
  },
  grep_search: {
    mutating: false,
    verb: "GREP",
    targetLabel: (a) =>
      `${JSON.stringify(String(a.pattern ?? ""))}${a.path ? ` in ${String(a.path)}` : ""}`,
    displayLabel: (a) => `Grep(${JSON.stringify(String(a.pattern ?? ""))})`,
  },
  git_status: {
    mutating: false,
    verb: "GIT",
    targetLabel: () => "status",
    displayLabel: () => "Git(status)",
  },
  git_diff: {
    mutating: false,
    verb: "GIT",
    targetLabel: (a) => `diff${a.path ? ` ${String(a.path)}` : ""}`,
    displayLabel: (a) => `Git(diff${a.path ? ` ${String(a.path)}` : ""})`,
  },
  read_tool_output: {
    mutating: false,
    verb: "OUT",
    targetLabel: (a) => String(a.ref ?? ""),
    displayLabel: (a) => `ReadOutput(${String(a.ref ?? "")})`,
  },
  edit_file: {
    mutating: true,
    verb: "EDIT",
    targetLabel: (a) => String(a.path ?? ""),
    displayLabel: (a) => `Edit(${String(a.path ?? "")})`,
    previewApproval: (cwd, a) => {
      const target = resolveSafePath(cwd, String(a.path ?? ""));
      const oldStr = String(a.old_string ?? "");
      const newStr = String(a.new_string ?? "");
      let current = "";
      if (existsSync(target)) {
        try {
          current = readFileSync(target, "utf8");
        } catch {
          current = "";
        }
      }
      const previewOld = oldStr;
      const previewNew = newStr;
      const warn =
        current && !current.includes(oldStr)
          ? "Target old_string not found verbatim in file (edit will return an error)."
          : undefined;
      return {
        summary: `Edit ${relPath(cwd, target)}`,
        oldText: previewOld,
        newText: previewNew,
        ...(warn ? { warning: warn } : {}),
      };
    },
  },
  write_file: {
    mutating: true,
    verb: "WRITE",
    targetLabel: (a) => String(a.path ?? ""),
    displayLabel: (a) => `Write(${String(a.path ?? "")})`,
    previewApproval: (cwd, a) => {
      const target = resolveSafePath(cwd, String(a.path ?? ""));
      const existed = existsSync(target);
      const oldText = existed ? readFileSync(target, "utf8").slice(0, 2000) : "";
      const newText = String(a.content ?? "").slice(0, 2000);
      return {
        summary: `${existed ? "Overwrite" : "Create"} ${relPath(cwd, target)}`,
        ...(existed ? { oldText } : {}),
        newText,
      };
    },
  },
  bash: {
    mutating: true,
    verb: "BASH",
    targetLabel: (a) =>
      String(a.command ?? "")
        .replace(/\s+/g, " ")
        .trim(),
    displayLabel: (a) => {
      const cmd = String(a.command ?? "")
        .replace(/\s+/g, " ")
        .trim();
      return `Bash(${cmd.length > 56 ? `${cmd.slice(0, 56)}…` : cmd})`;
    },
    previewApproval: (_cwd, a) => {
      const cmd = String(a.command ?? "");
      const danger = isDangerousCommand(cmd);
      return {
        summary: cmd,
        ...(danger
          ? { warning: "Potentially destructive command detected — review carefully!" }
          : {}),
      };
    },
  },
};

export type CliApprovalHook = (
  toolName: string,
  args: Record<string, unknown>,
) => Promise<{ allowed: boolean; reason?: string }>;

/**
 * Creates the full local coding toolset powered by Mosen Harness v2.
 * All read-only tools declare `readOnly: true, idempotent: true, speculativeSafe: true`
 * so `MosenAgentLoop` launches them immediately mid-stream on closed JSON tool calls.
 * Mutating tools (`edit_file`, `write_file`, `bash`) are sequential and gated via `requestApproval`.
 */
export function createCliTools(
  cwd: string,
  outputStore: ToolOutputStore,
  scopeId: string,
  options: { requestApproval?: CliApprovalHook } = {},
): LoopTool<any>[] {
  const gateMutation = async (
    toolName: string,
    params: unknown,
  ): Promise<{
    content: [{ type: "text"; text: string }];
    details: { denied: true };
    isError: true;
  } | null> => {
    if (!options.requestApproval) return null;
    const verdict = await options.requestApproval(
      toolName,
      (params && typeof params === "object" ? params : {}) as Record<string, unknown>,
    );
    if (verdict.allowed) return null;
    return {
      content: [{ type: "text", text: verdict.reason || "Permission denied by user." }],
      details: { denied: true },
      isError: true,
    };
  };
  const readFileTool: LoopTool = {
    name: "read_file",
    label: "Read file",
    description:
      "Read a text file with line numbers. Supports optional 1-based start_line and limit (default 250 lines).",
    readOnly: true,
    idempotent: true,
    speculativeSafe: true,
    parameters: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description: "File path relative to working directory or absolute.",
        },
        start_line: {
          type: "integer",
          description: "1-based line number to start from (default 1).",
        },
        limit: { type: "integer", description: "Max number of lines to read (default 250)." },
      },
      required: ["path"],
    } as never,
    execute: async (_id, params) => {
      const target = resolveSafePath(cwd, String(params.path ?? ""));
      if (!existsSync(target)) {
        return {
          content: [{ type: "text", text: `File not found: ${relPath(cwd, target)}` }],
          details: { error: "ENOENT" },
          isError: true,
        };
      }
      const stat = statSync(target);
      if (stat.isDirectory()) {
        return {
          content: [
            {
              type: "text",
              text: `Path is a directory, use list_dir instead: ${relPath(cwd, target)}`,
            },
          ],
          details: { error: "EISDIR" },
          isError: true,
        };
      }
      const buf = readFileSync(target);
      if (isProbablyBinary(buf)) {
        return {
          content: [
            { type: "text", text: `Binary file (${stat.size} bytes): ${relPath(cwd, target)}` },
          ],
          details: { bytes: stat.size, binary: true },
        };
      }
      const lines = buf.toString("utf8").split("\n");
      const start = Math.max(1, Math.floor(Number(params.start_line ?? 1)));
      const limit = Math.max(1, Math.min(800, Math.floor(Number(params.limit ?? 250))));
      const slice = lines.slice(start - 1, start - 1 + limit);
      const formatted = slice
        .map((line, i) => `${String(start + i).padStart(4)} │ ${line}`)
        .join("\n");
      const header = `File: ${relPath(cwd, target)} (lines ${start}–${Math.min(lines.length, start + slice.length - 1)} of ${lines.length})`;
      return {
        content: [{ type: "text", text: `${header}\n${formatted}` }],
        details: { lines: slice.length, totalLines: lines.length },
      };
    },
  };

  const listDirTool: LoopTool = {
    name: "list_dir",
    label: "List directory",
    description: "List files and subdirectories in a directory (skipping node_modules and .git).",
    readOnly: true,
    idempotent: true,
    speculativeSafe: true,
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Directory path (default '.')." },
      },
    } as never,
    execute: async (_id, params) => {
      const target = resolveSafePath(cwd, String(params.path ?? "."));
      if (!existsSync(target)) {
        return {
          content: [{ type: "text", text: `Directory not found: ${relPath(cwd, target)}` }],
          details: { error: "ENOENT" },
          isError: true,
        };
      }
      const entries = readdirSync(target, { withFileTypes: true })
        .filter((e) => !IGNORED_DIRS.has(e.name))
        .sort(
          (a, b) =>
            Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name),
        );
      const lines = entries.slice(0, 200).map((e) => (e.isDirectory() ? `${e.name}/` : e.name));
      return {
        content: [{ type: "text", text: lines.join("\n") || "(empty directory)" }],
        details: { count: entries.length },
      };
    },
  };

  const globFilesTool: LoopTool = {
    name: "glob_files",
    label: "Glob files",
    description: "Find files matching a glob pattern (e.g. '**/*.ts', 'src/**/*.tsx').",
    readOnly: true,
    idempotent: true,
    speculativeSafe: true,
    parameters: {
      type: "object",
      properties: {
        pattern: { type: "string", description: "Glob pattern." },
        path: { type: "string", description: "Base directory (default '.')." },
      },
      required: ["pattern"],
    } as never,
    execute: async (_id, params) => {
      const base = resolveSafePath(cwd, String(params.path ?? "."));
      const pattern = String(params.pattern ?? "*");
      const rx = globToRegex(pattern);
      const all: string[] = [];
      walkFiles(base, base, 4000, all);
      const matched = all.filter((f) => rx.test(f) || rx.test(path.basename(f))).slice(0, 200);
      return {
        content: [
          {
            type: "text",
            text: matched.length > 0 ? matched.join("\n") : `No files matched "${pattern}".`,
          },
        ],
        details: { count: matched.length },
      };
    },
  };

  const grepSearchTool: LoopTool = {
    name: "grep_search",
    label: "Grep search",
    description: "Search for a regex or text pattern across files in the workspace.",
    readOnly: true,
    idempotent: true,
    speculativeSafe: true,
    parameters: {
      type: "object",
      properties: {
        pattern: { type: "string", description: "Search pattern (regex or plain text)." },
        path: { type: "string", description: "Subdirectory or file to search (default '.')." },
        glob: { type: "string", description: "Optional filename glob filter (e.g. '*.ts')." },
        max_matches: { type: "integer", description: "Maximum matching lines (default 60)." },
      },
      required: ["pattern"],
    } as never,
    execute: async (_id, params, signal) => {
      const target = resolveSafePath(cwd, String(params.path ?? "."));
      const pattern = String(params.pattern ?? "");
      const maxMatches = Math.max(1, Math.min(200, Math.floor(Number(params.max_matches ?? 60))));

      // Fast path: ripgrep (`rg`) when installed
      try {
        const rgArgs = [
          "--line-number",
          "--no-heading",
          "--color=never",
          "--max-count",
          String(maxMatches),
          ...(params.glob ? ["--glob", String(params.glob)] : []),
          pattern,
          target,
        ];
        const { stdout } = await execFileAsync("rg", rgArgs, {
          cwd,
          maxBuffer: 2 * 1024 * 1024,
          timeout: 10_000,
          signal,
        });
        const lines = stdout.trim().split("\n").filter(Boolean).slice(0, maxMatches);
        return {
          content: [{ type: "text", text: lines.join("\n") || "No matches found." }],
          details: { matches: lines.length },
        };
      } catch (err) {
        const code = (err as { code?: unknown }).code;
        if (code === 1) {
          return {
            content: [{ type: "text", text: "No matches found." }],
            details: { matches: 0 },
          };
        }
        // Fallback to pure Node search if `rg` is not installed
      }

      const rx = new RegExp(pattern, "i");
      const files: string[] = [];
      walkFiles(target, target, 1500, files);
      const globRx = params.glob ? globToRegex(String(params.glob)) : undefined;
      const matches: string[] = [];
      for (const rel of files) {
        if (matches.length >= maxMatches) break;
        if (globRx && !globRx.test(rel) && !globRx.test(path.basename(rel))) continue;
        const full = path.join(target, rel);
        try {
          const buf = readFileSync(full);
          if (buf.length > 512_000 || isProbablyBinary(buf)) continue;
          const lines = buf.toString("utf8").split("\n");
          for (let i = 0; i < lines.length; i += 1) {
            if (rx.test(lines[i]!)) {
              matches.push(`${rel}:${i + 1}:${lines[i]!.trim().slice(0, 200)}`);
              if (matches.length >= maxMatches) break;
            }
          }
        } catch {
          // Skip unreadable file.
        }
      }
      return {
        content: [{ type: "text", text: matches.join("\n") || "No matches found." }],
        details: { matches: matches.length },
      };
    },
  };

  const gitStatusTool: LoopTool = {
    name: "git_status",
    label: "Git status",
    description: "Inspect git branch and working tree status (`git status --short -b`).",
    readOnly: true,
    idempotent: true,
    speculativeSafe: true,
    parameters: { type: "object", properties: {} } as never,
    execute: async (_id, _params, signal) => {
      const { stdout } = await execFileAsync("git", ["status", "--short", "-b"], {
        cwd,
        timeout: 5000,
        signal,
      });
      return {
        content: [{ type: "text", text: stdout.trim() || "(clean)" }],
        details: { ok: true },
      };
    },
  };

  const gitDiffTool: LoopTool = {
    name: "git_diff",
    label: "Git diff",
    description: "Show git diff for the working tree or staged changes.",
    readOnly: true,
    idempotent: true,
    speculativeSafe: true,
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Optional path filter." },
        staged: { type: "boolean", description: "Show staged diff (--cached)." },
      },
    } as never,
    execute: async (_id, params, signal) => {
      const args = [
        "diff",
        ...(params.staged ? ["--cached"] : []),
        ...(params.path ? ["--", String(params.path)] : []),
      ];
      const { stdout } = await execFileAsync("git", args, {
        cwd,
        maxBuffer: 4 * 1024 * 1024,
        timeout: 8000,
        signal,
      });
      return {
        content: [{ type: "text", text: stdout.trim() || "(no diff)" }],
        details: { bytes: stdout.length },
      };
    },
  };

  const editFileTool: LoopTool = {
    name: "edit_file",
    label: "Edit file",
    description:
      "Replace an exact target snippet (`old_string`) with `new_string` inside an existing file.",
    readOnly: false,
    executionMode: "sequential",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "File path to modify." },
        old_string: { type: "string", description: "Exact existing text to replace." },
        new_string: { type: "string", description: "Replacement text." },
        replace_all: { type: "boolean", description: "Replace all occurrences (default false)." },
      },
      required: ["path", "old_string", "new_string"],
    } as never,
    execute: async (_id, params) => {
      const denied = await gateMutation("edit_file", params);
      if (denied) return denied;
      const target = resolveSafePath(cwd, String(params.path ?? ""));
      if (!existsSync(target)) {
        return {
          content: [{ type: "text", text: `File not found: ${relPath(cwd, target)}` }],
          details: { error: "ENOENT" },
          isError: true,
        };
      }
      const oldStr = String(params.old_string ?? "");
      const newStr = String(params.new_string ?? "");
      const content = readFileSync(target, "utf8");
      if (!oldStr || !content.includes(oldStr)) {
        return {
          content: [
            {
              type: "text",
              text: `old_string not found verbatim in ${relPath(cwd, target)}. Read the file first to verify exact text.`,
            },
          ],
          details: { error: "NOT_FOUND" },
          isError: true,
        };
      }
      const occurrences = content.split(oldStr).length - 1;
      if (occurrences > 1 && !params.replace_all) {
        return {
          content: [
            {
              type: "text",
              text: `old_string matched ${occurrences} times in ${relPath(cwd, target)}. Include more surrounding lines or pass replace_all=true.`,
            },
          ],
          details: { error: "AMBIGUOUS", occurrences },
          isError: true,
        };
      }
      const updated = params.replace_all
        ? content.split(oldStr).join(newStr)
        : content.replace(oldStr, newStr);
      writeFileSync(target, updated, "utf8");
      const oldLineCount = oldStr.split("\n").length;
      const newLineCount = newStr.split("\n").length;
      const mult = params.replace_all ? occurrences : 1;
      return {
        content: [
          {
            type: "text",
            text: `Updated ${relPath(cwd, target)} (${mult} replacement${mult > 1 ? "s" : ""}).`,
          },
        ],
        details: {
          path: relPath(cwd, target),
          replacements: mult,
          added: newLineCount * mult,
          removed: oldLineCount * mult,
        },
      };
    },
  };

  const writeFileTool: LoopTool = {
    name: "write_file",
    label: "Write file",
    description: "Create a new file or overwrite an existing file with the provided content.",
    readOnly: false,
    executionMode: "sequential",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Target file path." },
        content: { type: "string", description: "Full file contents." },
      },
      required: ["path", "content"],
    } as never,
    execute: async (_id, params) => {
      const denied = await gateMutation("write_file", params);
      if (denied) return denied;
      const target = resolveSafePath(cwd, String(params.path ?? ""));
      mkdirSync(path.dirname(target), { recursive: true });
      const text = String(params.content ?? "");
      writeFileSync(target, text, "utf8");
      const lineCount = text.length > 0 ? text.split("\n").length : 0;
      return {
        content: [{ type: "text", text: `Wrote ${relPath(cwd, target)} (${text.length} chars).` }],
        details: { path: relPath(cwd, target), chars: text.length, lines: lineCount },
      };
    },
  };

  const bashTool: LoopTool = {
    name: "bash",
    label: "Run shell command",
    description:
      "Execute a shell command in the workspace directory and return stdout/stderr + exit code.",
    readOnly: false,
    executionMode: "sequential",
    parameters: {
      type: "object",
      properties: {
        command: { type: "string", description: "Shell command to run." },
        cwd: { type: "string", description: "Optional subdirectory." },
        timeout_ms: { type: "integer", description: "Timeout in milliseconds (default 60000)." },
      },
      required: ["command"],
    } as never,
    execute: async (_id, params, signal, onUpdate) => {
      const denied = await gateMutation("bash", params);
      if (denied) return denied;
      const command = String(params.command ?? "");
      const runCwd = params.cwd ? resolveSafePath(cwd, String(params.cwd)) : cwd;
      const timeoutMs = Math.max(
        1000,
        Math.min(300_000, Math.floor(Number(params.timeout_ms ?? 60_000))),
      );
      const shell = process.env.SHELL || "/bin/zsh";

      return new Promise((resolve) => {
        const child = spawn(shell, ["-lc", command], {
          cwd: runCwd,
          env: process.env,
          stdio: ["ignore", "pipe", "pipe"],
        });

        let stdout = "";
        let stderr = "";
        let settled = false;
        let killedByAbort = false;
        let killedByTimeout = false;

        const finish = (code: number | null) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          signal?.removeEventListener("abort", onAbort);
          const combined = [
            stdout.trimEnd(),
            stderr.trimEnd() ? `STDERR:\n${stderr.trimEnd()}` : "",
            killedByTimeout ? `[Timed out after ${timeoutMs}ms]` : "",
            killedByAbort ? "[Command aborted by user]" : "",
            `[exit code: ${code ?? -1}]`,
          ]
            .filter(Boolean)
            .join("\n");
          resolve({
            content: [{ type: "text", text: combined }],
            details: { exitCode: code ?? -1 },
            isError: killedByAbort || killedByTimeout || (code !== null && code !== 0),
          });
        };

        const terminateChild = () => {
          try {
            child.kill("SIGTERM");
            setTimeout(() => {
              if (!settled) {
                try {
                  child.kill("SIGKILL");
                } catch {
                  // Already exited.
                }
              }
            }, 800).unref();
          } catch {
            // Already exited.
          }
        };

        const onAbort = () => {
          killedByAbort = true;
          terminateChild();
        };
        if (signal?.aborted) {
          onAbort();
        } else {
          signal?.addEventListener("abort", onAbort, { once: true });
        }

        const timer = setTimeout(() => {
          killedByTimeout = true;
          terminateChild();
        }, timeoutMs);

        child.stdout.on("data", (chunk: Buffer) => {
          const text = chunk.toString("utf8");
          stdout += text;
          onUpdate?.({ content: [{ type: "text", text }], details: {} });
        });
        child.stderr.on("data", (chunk: Buffer) => {
          const text = chunk.toString("utf8");
          stderr += text;
          onUpdate?.({ content: [{ type: "text", text }], details: {} });
        });
        child.on("error", (err) => {
          stderr += `\n${err.message}`;
          finish(-1);
        });
        child.on("close", (code) => finish(code));
      });
    },
  };

  return [
    readFileTool,
    listDirTool,
    globFilesTool,
    grepSearchTool,
    gitStatusTool,
    gitDiffTool,
    createReadToolOutputTool(outputStore, { scopeId }),
    editFileTool,
    writeFileTool,
    bashTool,
  ];
}
