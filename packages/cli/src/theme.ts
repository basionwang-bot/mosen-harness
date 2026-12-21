export type ThemeMode = "auto" | "dark" | "light";
export type ResolvedTheme = "dark" | "light";

export interface InkColors {
  accent: string;
  accentSoft: string;
  strong: string;
  primary: string;
  secondary: string;
  muted: string;
  dim: string;
  border: string;
  borderFocus: string;
  ok: string;
  err: string;
  warn: string;
  selectedBg: string;
  selectedFg: string;
}

const DARK_INK_COLORS: InkColors = {
  // Mosen Cobalt Blue (#3B82F6 / #60A5FA) brand identity
  accent: "#60A5FA",
  accentSoft: "#93C5FD",
  strong: "#F8FAFC",
  primary: "#E5E7EB",
  secondary: "#9CA3AF",
  muted: "#888888",
  dim: "#6B7280",
  border: "#4B5563",
  borderFocus: "#60A5FA",
  ok: "#4ADE80",
  err: "#F87171",
  warn: "#FBBF24",
  selectedBg: "#1E293B",
  selectedFg: "#F8FAFC",
};

const LIGHT_INK_COLORS: InkColors = {
  // Deep Mosen Cobalt (#2563EB) on Warm Paper / Light terminal
  accent: "#2563EB",
  accentSoft: "#3B82F6",
  strong: "#0F172A",
  primary: "#1E293B",
  secondary: "#475569",
  muted: "#64748B",
  dim: "#94A3B8",
  border: "#CBD5E1",
  borderFocus: "#2563EB",
  ok: "#15803D",
  err: "#DC2626",
  warn: "#B45309",
  selectedBg: "#DBEAFE",
  selectedFg: "#0F172A",
};

export function getInkColors(theme: ResolvedTheme = getResolvedTheme()): InkColors {
  return theme === "light" ? LIGHT_INK_COLORS : DARK_INK_COLORS;
}

interface ThemePalette {
  accent: string;
  accentBold: string;
  accentSoft: string;
  accentPill: string;
  strong: string;
  primary: string;
  secondary: string;
  muted: string;
  dim: string;
  rule: string;
  italic: string;
  verb: string;
  ok: string;
  err: string;
  warn: string;
  code: string;
  codeBlock: string;
  diffAdd: string;
  diffDel: string;
  diffHunk: string;
  selectedRow: string;
  synKeyword: string;
  synString: string;
  synNumber: string;
  synComment: string;
  synType: string;
}

const DARK_PALETTE: ThemePalette = {
  // Mosen Cobalt Blue (#60A5FA / #3B82F6) single editorial accent
  accent: "38;2;96;165;250",
  accentBold: "1;38;2;96;165;250",
  accentSoft: "38;2;147;197;253",
  accentPill: "1;38;2;147;197;253;48;2;23;37;64",
  // Clean Claude Code-inspired monochrome ink hierarchy
  strong: "1;38;2;248;250;252",
  primary: "38;2;229;231;235",
  secondary: "38;2;156;163;175",
  muted: "38;2;136;136;136",
  dim: "38;2;107;114;128",
  rule: "38;2;75;85;99",
  italic: "3;38;2;164;170;180",
  verb: "1;38;2;148;163;184",
  // Semantic status only
  ok: "38;2;74;222;128",
  err: "38;2;248;113;113",
  warn: "38;2;251;191;36",
  // Code & diffs
  code: "38;2;191;219;254;48;2;30;41;59",
  codeBlock: "38;2;226;232;240",
  diffAdd: "38;2;134;239;172;48;2;20;48;32",
  diffDel: "38;2;252;165;165;48;2;60;24;28",
  diffHunk: "38;2;125;211;252",
  selectedRow: "1;38;2;248;250;252;48;2;30;41;59",
  // Restrained Cobalt-tinted syntax tones
  synKeyword: "38;2;125;180;252",
  synString: "38;2;158;212;176",
  synNumber: "38;2;232;196;130",
  synComment: "3;38;2;112;122;138",
  synType: "38;2;165;180;252",
};

const LIGHT_PALETTE: ThemePalette = {
  // Deep Mosen Cobalt (#2563EB) for WCAG AA contrast on light terminals
  accent: "38;2;37;99;235",
  accentBold: "1;38;2;37;99;235",
  accentSoft: "38;2;59;130;246",
  accentPill: "1;38;2;29;78;216;48;2;219;234;254",
  // High-contrast ink on light background
  strong: "1;38;2;15;23;42",
  primary: "38;2;30;41;59",
  secondary: "38;2;71;85;105",
  muted: "38;2;100;116;139",
  dim: "38;2;148;163;184",
  rule: "38;2;203;213;225",
  italic: "3;38;2;71;85;105",
  verb: "1;38;2;71;85;105",
  // Semantic status
  ok: "38;2;21;128;61",
  err: "38;2;220;38;38",
  warn: "38;2;180;83;9",
  // Code & diffs
  code: "38;2;30;64;175;48;2;239;246;255",
  codeBlock: "38;2;30;41;59",
  diffAdd: "38;2;20;83;45;48;2;220;252;231",
  diffDel: "38;2;127;29;29;48;2;254;226;226",
  diffHunk: "38;2;37;99;235",
  selectedRow: "1;38;2;15;23;42;48;2;219;234;254",
  // Restrained light syntax tones
  synKeyword: "38;2;37;99;235",
  synString: "38;2;21;128;61",
  synNumber: "38;2;161;98;7",
  synComment: "3;38;2;134;144;160",
  synType: "38;2;79;70;229",
};

let activeThemeMode: ThemeMode = "auto";

export function detectTerminalTheme(env: NodeJS.ProcessEnv = process.env): ResolvedTheme {
  const explicit = (env.MOSEN_THEME ?? env.TERM_BACKGROUND ?? "").toLowerCase();
  if (explicit === "light") return "light";
  if (explicit === "dark") return "dark";
  // Standard terminal convention: COLORFGBG="fg;bg" (bg >= 7 indicates light canvas)
  const fgbg = env.COLORFGBG;
  if (fgbg) {
    const parts = fgbg.split(";").map((n) => Number.parseInt(n, 10));
    const bg = parts[parts.length - 1];
    if (bg !== undefined && !Number.isNaN(bg) && (bg === 7 || bg >= 15)) {
      return "light";
    }
  }
  return "dark";
}

export function setThemeMode(mode: ThemeMode): void {
  activeThemeMode = mode;
}

export function getThemeMode(): ThemeMode {
  return activeThemeMode;
}

export function getResolvedTheme(): ResolvedTheme {
  return activeThemeMode === "auto" ? detectTerminalTheme() : activeThemeMode;
}

function isColorEnabled(): boolean {
  if (process.env.FORCE_COLOR === "1" || process.env.FORCE_COLOR === "true") return true;
  if (process.env.NO_COLOR) return false;
  return process.stdout.isTTY !== false;
}

function palette(): ThemePalette {
  return getResolvedTheme() === "light" ? LIGHT_PALETTE : DARK_PALETTE;
}

function ansi(code: string, text: string): string {
  if (!isColorEnabled() || !text) return text;
  return `\x1b[${code}m${text}\x1b[0m`;
}

/**
 * Monolith Editorial ink tokens — Swiss monochrome hierarchy + Warm Clay (#D97757) single accent.
 * Adapts automatically between dark and light terminals.
 */
export const ink = {
  accent: (s: string) => ansi(palette().accent, s),
  accentBold: (s: string) => ansi(palette().accentBold, s),
  accentSoft: (s: string) => ansi(palette().accentSoft, s),
  accentPill: (s: string) => ansi(palette().accentPill, s),
  strong: (s: string) => ansi(palette().strong, s),
  bold: (s: string) => ansi(palette().strong, s),
  primary: (s: string) => ansi(palette().primary, s),
  secondary: (s: string) => ansi(palette().secondary, s),
  muted: (s: string) => ansi(palette().muted, s),
  dim: (s: string) => ansi(palette().dim, s),
  rule: (s: string) => ansi(palette().rule, s),
  italic: (s: string) => ansi(palette().italic, s),
  verb: (s: string) => ansi(palette().verb, s),
  ok: (s: string) => ansi(palette().ok, s),
  err: (s: string) => ansi(palette().err, s),
  warn: (s: string) => ansi(palette().warn, s),
  code: (s: string) => ansi(palette().code, s),
  codeBlock: (s: string) => ansi(palette().codeBlock, s),
  diffAdd: (s: string) => ansi(palette().diffAdd, s),
  diffDel: (s: string) => ansi(palette().diffDel, s),
  diffHunk: (s: string) => ansi(palette().diffHunk, s),
  selectedBg: (s: string) => ansi(palette().selectedRow, s),
  synKeyword: (s: string) => ansi(palette().synKeyword, s),
  synString: (s: string) => ansi(palette().synString, s),
  synNumber: (s: string) => ansi(palette().synNumber, s),
  synComment: (s: string) => ansi(palette().synComment, s),
  synType: (s: string) => ansi(palette().synType, s),
};

const ANSI_STRIP_REGEX = new RegExp(`${String.fromCharCode(0x1b)}\\[[0-9;]*m`, "g");

export function stripAnsi(text: string): string {
  return text.replace(ANSI_STRIP_REGEX, "");
}

/** Visual terminal column width of a single Unicode code point (accurate for CJK & emoji). */
export function codePointWidth(cp: number): number {
  if (cp === 0) return 0;
  if (cp < 32 || (cp >= 0x7f && cp < 0xa0)) return 0;
  if (
    (cp >= 0x0300 && cp <= 0x036f) ||
    (cp >= 0x1ab0 && cp <= 0x1aff) ||
    (cp >= 0x20d0 && cp <= 0x20ff) ||
    (cp >= 0xfe20 && cp <= 0xfe2f)
  ) {
    return 0;
  }
  if (
    cp >= 0x1100 &&
    (cp <= 0x115f ||
      cp === 0x2329 ||
      cp === 0x232a ||
      (cp >= 0x2e80 && cp <= 0xa4cf && cp !== 0x303f) ||
      (cp >= 0xac00 && cp <= 0xd7a3) ||
      (cp >= 0xf900 && cp <= 0xfaff) ||
      (cp >= 0xfe10 && cp <= 0xfe19) ||
      (cp >= 0xfe30 && cp <= 0xfe6f) ||
      (cp >= 0xff00 && cp <= 0xff60) ||
      (cp >= 0xffe0 && cp <= 0xffe6) ||
      (cp >= 0x1f300 && cp <= 0x1fbff) ||
      (cp >= 0x20000 && cp <= 0x3fffd))
  ) {
    return 2;
  }
  return 1;
}

/** Visual column width of a string (ignoring ANSI escape codes). */
export function displayWidth(text: string): number {
  const plain = stripAnsi(text);
  let width = 0;
  for (const ch of plain) {
    const cp = ch.codePointAt(0);
    if (cp !== undefined) width += codePointWidth(cp);
  }
  return width;
}

export function padEndDisplay(text: string, targetWidth: number): string {
  const pad = Math.max(0, targetWidth - displayWidth(text));
  return `${text}${" ".repeat(pad)}`;
}

export function padStartDisplay(text: string, targetWidth: number): string {
  const pad = Math.max(0, targetWidth - displayWidth(text));
  return `${" ".repeat(pad)}${text}`;
}

export function truncateDisplay(text: string, maxWidth: number): string {
  if (maxWidth <= 1) return "…";
  if (displayWidth(text) <= maxWidth) return text;
  const plain = stripAnsi(text);
  let out = "";
  let w = 0;
  for (const ch of plain) {
    const cw = codePointWidth(ch.codePointAt(0) ?? 0);
    if (w + cw + 1 > maxWidth) break;
    out += ch;
    w += cw;
  }
  return `${out}…`;
}

/** CJK-aware soft wrap of plain text to fit within `maxWidth` columns. */
export function wrapPlainText(text: string, maxWidth: number): string[] {
  const limit = Math.max(16, maxWidth);
  const out: string[] = [];
  for (const paragraph of text.split("\n")) {
    if (paragraph.length === 0) {
      out.push("");
      continue;
    }
    let line = "";
    let lineW = 0;
    for (const ch of paragraph) {
      const cw = codePointWidth(ch.codePointAt(0) ?? 0);
      if (lineW + cw > limit && line.length > 0) {
        // Prefer breaking at last ASCII space for clean English wrapping
        const lastSpace = line.lastIndexOf(" ");
        if (lastSpace > Math.floor(line.length * 0.45) && ch !== " ") {
          out.push(line.slice(0, lastSpace));
          const tail = line.slice(lastSpace + 1);
          line = `${tail}${ch}`;
          lineW = displayWidth(line);
        } else {
          out.push(line);
          line = ch === " " ? "" : ch;
          lineW = ch === " " ? 0 : cw;
        }
      } else {
        line += ch;
        lineW += cw;
      }
    }
    out.push(line);
  }
  return out;
}

export function terminalWidth(): number {
  const cols = process.stdout.columns ?? 88;
  return Math.max(56, Math.min(112, cols));
}

export function hairline(width = terminalWidth()): string {
  return ink.rule("─".repeat(Math.max(12, width)));
}

/** Swiss editorial two-column spread: left flush-left, right flush-right on a single row. */
export function spreadLine(left: string, right: string, width = terminalWidth()): string {
  const rightW = displayWidth(right);
  const leftW = displayWidth(left);
  const minGap = 2;
  if (leftW + minGap + rightW <= width) {
    return `${left}${" ".repeat(width - leftW - rightW)}${right}`;
  }
  const availLeft = Math.max(12, width - rightW - minGap);
  const clipped = truncateDisplay(left, availLeft);
  const gap = Math.max(1, width - displayWidth(clipped) - rightW);
  return `${clipped}${" ".repeat(gap)}${right}`;
}

/** Signature Monolith Editorial prompt block: thick Warm Clay `▌` rail + wrapped ink text. */
export function renderUserQuote(text: string, width = terminalWidth()): string {
  const bar = ink.accentBold("▌");
  const lines = wrapPlainText(text, Math.max(24, width - 3));
  return lines.map((line) => `${bar} ${ink.strong(line)}`).join("\n");
}

/**
 * Box-less Monolith Editorial section block:
 * replaces clunky rounded boxes with a crisp thick left rail (`▌`) header,
 * breathable indentation, and a whisper hairline footer.
 */
export function renderEditorialSection(
  lines: readonly string[],
  options: {
    title?: string;
    subtitle?: string;
    width?: number;
    railColor?: (s: string) => string;
    showBottomRule?: boolean;
  } = {},
): string {
  const width = options.width ?? terminalWidth();
  const rail = options.railColor ?? ink.accentBold;
  const out: string[] = [];

  if (options.title) {
    const headerLeft = `${rail("▌")} ${ink.strong(options.title)}`;
    const headerRight = options.subtitle
      ? options.subtitle.includes("\x1b[")
        ? options.subtitle
        : ink.dim(options.subtitle)
      : "";
    out.push(headerRight ? spreadLine(headerLeft, headerRight, width) : headerLeft);
    out.push("");
  }

  for (const line of lines) {
    out.push(line.length > 0 ? `  ${line}` : "");
  }

  if (options.showBottomRule) {
    out.push("");
    out.push(hairline(width));
  }

  return out.join("\n");
}

/** Backwards-compatible alias routed to Monolith Editorial section styling. */
export function renderBox(
  lines: readonly string[],
  options: { title?: string; width?: number; borderColor?: (s: string) => string } = {},
): string {
  return renderEditorialSection(lines, {
    title: options.title,
    width: options.width,
    railColor: options.borderColor === ink.warn ? ink.warn : ink.accentBold,
    showBottomRule: true,
  });
}

export interface ToolRowParams {
  verb: string;
  target: string;
  meta?: string;
  durationMs?: number;
  isError?: boolean;
  speculative?: boolean;
  previewLines?: readonly string[];
  width?: number;
}

/** Render a single tabular Monolith Editorial tool execution row + optional indented peek lines. */
export function renderToolRow(params: ToolRowParams): string {
  const width = params.width ?? terminalWidth();
  const verbCol = padEndDisplay(params.verb.toUpperCase(), 5);
  const verbStyled = params.isError ? ink.err(verbCol) : ink.verb(verbCol);

  const statusGlyph = params.isError ? ink.err("✗") : ink.ok("✓");
  const timingParts: string[] = [];
  if (params.speculative && !params.isError) {
    timingParts.push(ink.accent("⚡"));
  }
  if (params.durationMs !== undefined) {
    timingParts.push(ink.muted(padStartDisplay(formatDuration(params.durationMs), 5)));
  }
  timingParts.push(statusGlyph);
  const right = timingParts.join("  ");

  const metaSuffix = params.meta ? `  ${ink.dim("·")}  ${ink.muted(params.meta)}` : "";
  const maxTarget = Math.max(
    18,
    width - 2 - 5 - 2 - displayWidth(right) - 2 - displayWidth(metaSuffix),
  );
  const targetStyled = ink.primary(truncateDisplay(params.target, maxTarget));
  const left = `  ${verbStyled}  ${targetStyled}${metaSuffix}`;
  const rows = [spreadLine(left, right, width)];

  if (params.previewLines && params.previewLines.length > 0) {
    const guide = params.isError ? ink.err("│") : ink.rule("│");
    const maxPreview = Math.max(20, width - 12);
    for (const raw of params.previewLines.slice(0, 3)) {
      const clipped = truncateDisplay(raw.replace(/\s+/g, " ").trim(), maxPreview);
      if (!clipped) continue;
      rows.push(`         ${guide} ${params.isError ? ink.err(clipped) : ink.muted(clipped)}`);
    }
  }

  return rows.join("\n");
}

// ---------------------------------------------------------------------------
// Real LCS Hunk Diff Engine
// ---------------------------------------------------------------------------

type DiffOp =
  | { type: "eq"; oldLine: number; newLine: number; text: string }
  | { type: "del"; oldLine: number; text: string }
  | { type: "add"; newLine: number; text: string };

function computeLineOps(oldLines: readonly string[], newLines: readonly string[]): DiffOp[] {
  // Fast trim identical prefix & suffix before DP
  let start = 0;
  while (
    start < oldLines.length &&
    start < newLines.length &&
    oldLines[start] === newLines[start]
  ) {
    start += 1;
  }
  let oldEnd = oldLines.length - 1;
  let newEnd = newLines.length - 1;
  while (oldEnd >= start && newEnd >= start && oldLines[oldEnd] === newLines[newEnd]) {
    oldEnd -= 1;
    newEnd -= 1;
  }

  const ops: DiffOp[] = [];
  for (let i = 0; i < start; i += 1) {
    ops.push({ type: "eq", oldLine: i + 1, newLine: i + 1, text: oldLines[i]! });
  }

  const m = oldEnd - start + 1;
  const n = newEnd - start + 1;

  if (m > 0 && n > 0 && m * n <= 160_000) {
    // Standard LCS table on the changed middle slice
    const dp: Int32Array[] = Array.from({ length: m + 1 }, () => new Int32Array(n + 1));
    for (let i = m - 1; i >= 0; i -= 1) {
      const row = dp[i]!;
      const next = dp[i + 1]!;
      const a = oldLines[start + i];
      for (let j = n - 1; j >= 0; j -= 1) {
        if (a === newLines[start + j]) {
          row[j] = next[j + 1]! + 1;
        } else {
          row[j] = Math.max(next[j]!, row[j + 1]!);
        }
      }
    }
    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (oldLines[start + i] === newLines[start + j]) {
        ops.push({
          type: "eq",
          oldLine: start + i + 1,
          newLine: start + j + 1,
          text: oldLines[start + i]!,
        });
        i += 1;
        j += 1;
      } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
        ops.push({ type: "del", oldLine: start + i + 1, text: oldLines[start + i]! });
        i += 1;
      } else {
        ops.push({ type: "add", newLine: start + j + 1, text: newLines[start + j]! });
        j += 1;
      }
    }
    while (i < m) {
      ops.push({ type: "del", oldLine: start + i + 1, text: oldLines[start + i]! });
      i += 1;
    }
    while (j < n) {
      ops.push({ type: "add", newLine: start + j + 1, text: newLines[start + j]! });
      j += 1;
    }
  } else {
    for (let i = start; i <= oldEnd; i += 1) {
      ops.push({ type: "del", oldLine: i + 1, text: oldLines[i]! });
    }
    for (let j = start; j <= newEnd; j += 1) {
      ops.push({ type: "add", newLine: j + 1, text: newLines[j]! });
    }
  }

  for (let i = oldEnd + 1, j = newEnd + 1; i < oldLines.length; i += 1, j += 1) {
    ops.push({ type: "eq", oldLine: i + 1, newLine: j + 1, text: oldLines[i]! });
  }
  return ops;
}

export function computeDiffStats(
  oldText: string,
  newText: string,
): { added: number; removed: number } {
  const ops = computeLineOps(
    oldText.length > 0 ? oldText.split("\n") : [],
    newText.length > 0 ? newText.split("\n") : [],
  );
  let added = 0;
  let removed = 0;
  for (const op of ops) {
    if (op.type === "add") added += 1;
    else if (op.type === "del") removed += 1;
  }
  return { added, removed };
}

/**
 * Hunk-based LCS unified diff with ±2 context lines, accurate line numbers,
 * and `···` collapse dividers between distant edits.
 */
export function renderSimpleDiff(
  oldText: string,
  newText: string,
  maxLines = 22,
  contextLines = 2,
): string[] {
  const oldLines = oldText.length > 0 ? oldText.split("\n") : [];
  const newLines = newText.length > 0 ? newText.split("\n") : [];
  const ops = computeLineOps(oldLines, newLines);

  const changeIndices: number[] = [];
  for (let i = 0; i < ops.length; i += 1) {
    if (ops[i]!.type !== "eq") changeIndices.push(i);
  }
  if (changeIndices.length === 0) {
    return [ink.muted("  (no line changes)")];
  }

  // Merge neighboring change indices into hunks separated by > 2*contextLines unchanged lines
  const hunks: Array<{ start: number; end: number }> = [];
  for (const idx of changeIndices) {
    const start = Math.max(0, idx - contextLines);
    const end = Math.min(ops.length - 1, idx + contextLines);
    const last = hunks[hunks.length - 1];
    if (last && start <= last.end + 1) {
      last.end = Math.max(last.end, end);
    } else {
      hunks.push({ start, end });
    }
  }

  const out: string[] = [];
  const maxContentW = Math.max(30, terminalWidth() - 14);
  for (let h = 0; h < hunks.length; h += 1) {
    if (h > 0) {
      out.push(ink.dim("     ···"));
    }
    const { start, end } = hunks[h]!;
    for (let i = start; i <= end; i += 1) {
      const op = ops[i]!;
      const clipped = truncateDisplay(op.text, maxContentW);
      if (op.type === "eq") {
        out.push(ink.dim(`  ${String(op.newLine).padStart(3)} │ ${clipped}`));
      } else if (op.type === "del") {
        out.push(ink.diffDel(`- ${String(op.oldLine).padStart(3)} │ ${clipped}`));
      } else {
        out.push(ink.diffAdd(`+ ${String(op.newLine).padStart(3)} │ ${clipped}`));
      }
    }
  }

  if (out.length > maxLines) {
    const hidden = out.length - maxLines;
    return [...out.slice(0, maxLines), ink.muted(`  ··· ${hidden} more diff lines`)];
  }
  return out;
}

// ---------------------------------------------------------------------------
// Restrained Editorial Syntax Highlighter & Streaming Markdown Printer
// ---------------------------------------------------------------------------

const CODE_KEYWORDS = new Set([
  "async",
  "await",
  "break",
  "case",
  "catch",
  "class",
  "const",
  "continue",
  "def",
  "default",
  "do",
  "elif",
  "else",
  "enum",
  "export",
  "extends",
  "false",
  "finally",
  "fn",
  "for",
  "from",
  "func",
  "function",
  "if",
  "impl",
  "import",
  "in",
  "interface",
  "let",
  "match",
  "mut",
  "new",
  "nil",
  "none",
  "null",
  "of",
  "package",
  "private",
  "pub",
  "public",
  "readonly",
  "return",
  "self",
  "static",
  "struct",
  "switch",
  "throw",
  "trait",
  "true",
  "try",
  "type",
  "typeof",
  "undefined",
  "use",
  "var",
  "void",
  "while",
  "yield",
]);

const TOKEN_REGEX =
  /(\/\/.*$|#.*$|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b\d+(?:\.\d+)?\b|\b[A-Za-z_][A-Za-z0-9_]*\b)/g;

export function highlightCodeLine(line: string, lang = ""): string {
  const normLang = lang.toLowerCase();
  const hashComment =
    normLang === "py" ||
    normLang === "python" ||
    normLang === "sh" ||
    normLang === "bash" ||
    normLang === "zsh" ||
    normLang === "yaml" ||
    normLang === "yml" ||
    normLang === "toml";

  let result = "";
  let lastIndex = 0;
  for (const match of line.matchAll(TOKEN_REGEX)) {
    const idx = match.index ?? 0;
    const tok = match[0]!;
    if (idx > lastIndex) {
      result += ink.codeBlock(line.slice(lastIndex, idx));
    }
    if (tok.startsWith("//") || (hashComment && tok.startsWith("#"))) {
      result += ink.synComment(tok);
    } else if (tok.startsWith("#")) {
      result += ink.codeBlock(tok);
    } else if (tok.startsWith('"') || tok.startsWith("'") || tok.startsWith("`")) {
      result += ink.synString(tok);
    } else if (/^\d/.test(tok)) {
      result += ink.synNumber(tok);
    } else if (CODE_KEYWORDS.has(tok)) {
      result += ink.synKeyword(tok);
    } else if (/^[A-Z][A-Za-z0-9_]+$/.test(tok)) {
      result += ink.synType(tok);
    } else {
      result += ink.codeBlock(tok);
    }
    lastIndex = idx + tok.length;
  }
  if (lastIndex < line.length) {
    result += ink.codeBlock(line.slice(lastIndex));
  }
  return result || ink.codeBlock(line);
}

function formatInlineMarkdown(raw: string): string {
  // Split inline code spans first so bold/link patterns never touch code contents
  const parts = raw.split(/(`[^`]+`)/g);
  return parts
    .map((part) => {
      if (part.startsWith("`") && part.endsWith("`") && part.length >= 2) {
        return ink.code(` ${part.slice(1, -1)} `);
      }
      const styled = part
        .replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_, label: string, url: string) => {
          return `${ink.strong(label)} ${ink.dim(`(${url})`)}`;
        })
        .replace(/\*\*([^*]+)\*\*/g, (_, inner: string) => ink.strong(inner))
        .replace(
          /(^|[\s(])\*([^*\s][^*]*?)\*(?=[\s.,;:!?)]|$)/g,
          (_, pre: string, inner: string) => {
            return `${pre}${ink.italic(inner)}`;
          },
        );
      return ink.primary(styled);
    })
    .join("");
}

function parseTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  return trimmed.split("|").map((cell) => cell.trim());
}

function isTableSeparator(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes("|")) return false;
  const cells = parseTableRow(trimmed);
  return cells.length > 0 && cells.every((c) => /^:?-{2,}:?$/.test(c));
}

function renderEditorialTable(rawRows: readonly string[], width: number): string {
  const sepIdx = rawRows.findIndex((r) => isTableSeparator(r));
  const dataRows = rawRows.filter((_, idx) => idx !== sepIdx).map((r) => parseTableRow(r));
  if (dataRows.length === 0) return "";

  const colCount = Math.max(...dataRows.map((r) => r.length));
  const alignments: Array<"left" | "right"> = Array.from({ length: colCount }, () => "left");
  if (sepIdx >= 0) {
    const sepCells = parseTableRow(rawRows[sepIdx]!);
    for (let c = 0; c < colCount; c += 1) {
      const s = sepCells[c] ?? "";
      if (s.endsWith(":") && !s.startsWith(":")) alignments[c] = "right";
    }
  }

  const colWidths = Array.from({ length: colCount }, () => 3);
  const formattedRows = dataRows.map((row) =>
    Array.from({ length: colCount }, (_, c) => {
      const cell = row[c] ?? "";
      const rendered = formatInlineMarkdown(cell);
      const w = displayWidth(rendered);
      if (w > colWidths[c]!) colWidths[c] = w;
      return { raw: cell, rendered };
    }),
  );

  // Shrink wide columns proportionally if table exceeds terminal width
  const totalGap = 2 + (colCount - 1) * 3;
  const maxContent = Math.max(24, width - totalGap);
  const sumW = colWidths.reduce((a, b) => a + b, 0);
  if (sumW > maxContent) {
    const scale = maxContent / sumW;
    for (let c = 0; c < colCount; c += 1) {
      colWidths[c] = Math.max(6, Math.floor(colWidths[c]! * scale));
    }
  }

  const lines: string[] = [];
  const totalRuleW = Math.min(width - 2, colWidths.reduce((a, b) => a + b, 0) + (colCount - 1) * 3);

  formattedRows.forEach((row, rIdx) => {
    const cells = row.map((cell, c) => {
      const targetW = colWidths[c]!;
      const content =
        rIdx === 0 && sepIdx >= 0
          ? ink.strong(truncateDisplay(stripAnsi(cell.rendered), targetW))
          : displayWidth(cell.rendered) > targetW
            ? ink.primary(truncateDisplay(stripAnsi(cell.rendered), targetW))
            : cell.rendered;
      return alignments[c] === "right"
        ? padStartDisplay(content, targetW)
        : padEndDisplay(content, targetW);
    });
    lines.push(`  ${cells.join("   ")}`);
    if (rIdx === 0 && sepIdx >= 0) {
      lines.push(`  ${ink.rule("─".repeat(Math.max(8, totalRuleW)))}`);
    }
  });

  return `${lines.join("\n")}\n`;
}

/**
 * Monolith Editorial streaming Markdown renderer:
 * - Syntax-highlighted code blocks with clean left guide bar (zero right border for easy copy)
 * - Borderless-outer Markdown tables with CJK-accurate column alignment
 * - Editorial headings, warm-clay bullets, numbered lists, blockquotes, and inline spans
 */
export class StreamingMarkdownPrinter {
  private buffer = "";
  private inCodeBlock = false;
  private codeLang = "";
  private tableBuffer: string[] = [];

  push(chunk: string, write: (text: string) => void): void {
    this.buffer += chunk;
    let newlineIdx = this.buffer.indexOf("\n");
    while (newlineIdx !== -1) {
      const line = this.buffer.slice(0, newlineIdx);
      this.buffer = this.buffer.slice(newlineIdx + 1);
      this.emitLine(line, write);
      newlineIdx = this.buffer.indexOf("\n");
    }
  }

  flush(write: (text: string) => void): void {
    if (this.buffer.length > 0) {
      this.emitLine(this.buffer, write);
      this.buffer = "";
    }
    this.flushTable(write);
  }

  reset(): void {
    this.buffer = "";
    this.inCodeBlock = false;
    this.codeLang = "";
    this.tableBuffer = [];
  }

  private flushTable(write: (text: string) => void): void {
    if (this.tableBuffer.length === 0) return;
    if (this.tableBuffer.length >= 2 && this.tableBuffer.some((r) => isTableSeparator(r))) {
      write(renderEditorialTable(this.tableBuffer, terminalWidth()));
    } else {
      for (const row of this.tableBuffer) {
        write(`${formatInlineMarkdown(row)}\n`);
      }
    }
    this.tableBuffer = [];
  }

  private emitLine(rawLine: string, write: (text: string) => void): void {
    const trimmed = rawLine.trim();

    if (trimmed.startsWith("```")) {
      this.flushTable(write);
      this.inCodeBlock = !this.inCodeBlock;
      if (this.inCodeBlock) {
        this.codeLang = trimmed.slice(3).trim();
        const tag = this.codeLang ? ink.muted(this.codeLang) : "";
        write(tag ? `  ${ink.rule("┌")} ${tag}\n` : `  ${ink.rule("┌───")}\n`);
      } else {
        this.codeLang = "";
        write(`  ${ink.rule("└───")}\n`);
      }
      return;
    }

    if (this.inCodeBlock) {
      write(`  ${ink.rule("│")} ${highlightCodeLine(rawLine, this.codeLang)}\n`);
      return;
    }

    // Buffer contiguous markdown table rows
    if (trimmed.startsWith("|") && trimmed.endsWith("|") && trimmed.length > 2) {
      this.tableBuffer.push(rawLine);
      return;
    }
    if (this.tableBuffer.length > 0) {
      this.flushTable(write);
    }

    if (trimmed === "") {
      write("\n");
      return;
    }

    if (/^[-*_]{3,}$/.test(trimmed)) {
      write(`${hairline(Math.min(terminalWidth(), 72))}\n`);
      return;
    }

    const headingMatch = rawLine.match(/^(#{1,3})\s+(.*)$/);
    if (headingMatch) {
      const level = headingMatch[1]!.length;
      const text = headingMatch[2]!;
      const prefix = level === 1 ? `${ink.accentBold("▌")} ` : "";
      write(`${prefix}${ink.strong(text)}\n`);
      return;
    }

    const quoteMatch = rawLine.match(/^\s*>\s?(.*)$/);
    if (quoteMatch) {
      write(`  ${ink.accent("│")} ${ink.italic(quoteMatch[1]!)}\n`);
      return;
    }

    const bulletMatch = rawLine.match(/^(\s*)[-*+]\s+(.*)$/);
    if (bulletMatch) {
      const indent = " ".repeat(Math.min(6, bulletMatch[1]!.length));
      write(`${indent}  ${ink.accent("•")} ${formatInlineMarkdown(bulletMatch[2]!)}\n`);
      return;
    }

    const orderedMatch = rawLine.match(/^(\s*)(\d+)\.\s+(.*)$/);
    if (orderedMatch) {
      const indent = " ".repeat(Math.min(6, orderedMatch[1]!.length));
      write(
        `${indent}  ${ink.muted(`${orderedMatch[2]!}.`)} ${formatInlineMarkdown(orderedMatch[3]!)}\n`,
      );
      return;
    }

    write(`${formatInlineMarkdown(rawLine)}\n`);
  }
}

export function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

export function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}
