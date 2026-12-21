const COLOR_ENABLED = !process.env.NO_COLOR && process.stdout.isTTY !== false;

function ansi(code: string, text: string): string {
  if (!COLOR_ENABLED) return text;
  return `\x1b[${code}m${text}\x1b[0m`;
}

/**
 * Calm monochrome ink palette + single warm clay accent (#D97757), inspired by
 * Claude Code's restrained terminal typography and Mosen's monochrome craft bar.
 */
export const ink = {
  // Primary warm accent (used sparingly: prompt glyph, header emblem, active selection)
  accent: (s: string) => ansi("38;2;217;119;87", s),
  accentBold: (s: string) => ansi("1;38;2;217;119;87", s),
  // Monochrome ink hierarchy
  primary: (s: string) => ansi("38;2;236;236;236", s),
  bold: (s: string) => ansi("1;38;2;245;245;245", s),
  muted: (s: string) => ansi("38;2;142;148;158", s),
  dim: (s: string) => ansi("38;2;96;102;112", s),
  rule: (s: string) => ansi("38;2;62;67;76", s),
  italic: (s: string) => ansi("3;38;2;165;170;178", s),
  // Semantic status colors only (diffs, errors, warnings, success check)
  ok: (s: string) => ansi("38;2;74;222;128", s),
  err: (s: string) => ansi("38;2;248;113;113", s),
  warn: (s: string) => ansi("38;2;251;191;36", s),
  code: (s: string) => ansi("38;2;218;224;232", s),
  diffAdd: (s: string) => ansi("38;2;134;239;172;48;2;22;52;34", s),
  diffDel: (s: string) => ansi("38;2;252;165;165;48;2;64;24;28", s),
  selectedBg: (s: string) => ansi("1;38;2;245;245;245;48;2;46;50;58", s),
};

const ANSI_STRIP_REGEX = new RegExp(`${String.fromCharCode(0x1b)}\\[[0-9;]*m`, "g");

export function stripAnsi(text: string): string {
  return text.replace(ANSI_STRIP_REGEX, "");
}

/** Visual terminal column width of a single Unicode code point (accurate for CJK & emoji). */
export function codePointWidth(cp: number): number {
  if (cp === 0) return 0;
  if (cp < 32 || (cp >= 0x7f && cp < 0xa0)) return 0;
  // Combining marks
  if (
    (cp >= 0x0300 && cp <= 0x036f) ||
    (cp >= 0x1ab0 && cp <= 0x1aff) ||
    (cp >= 0x20d0 && cp <= 0x20ff) ||
    (cp >= 0xfe20 && cp <= 0xfe2f)
  ) {
    return 0;
  }
  // Fullwidth CJK, Hangul, Kana, fullwidth punctuation, and common emoji blocks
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

export function truncateDisplay(text: string, maxWidth: number): string {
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

export function terminalWidth(): number {
  const cols = process.stdout.columns ?? 88;
  return Math.max(52, Math.min(120, cols));
}

export function hairline(width = terminalWidth()): string {
  return ink.rule("─".repeat(width));
}

export function renderBox(
  lines: readonly string[],
  options: { title?: string; width?: number; borderColor?: (s: string) => string } = {},
): string {
  const width = options.width ?? Math.min(terminalWidth(), 88);
  const inner = Math.max(20, width - 4);
  const border = options.borderColor ?? ink.rule;

  let top: string;
  if (options.title) {
    const titleLabel = ` ${options.title} `;
    const remain = Math.max(2, width - 3 - displayWidth(titleLabel));
    top = `${border("╭─")}${ink.accentBold(titleLabel)}${border(`${"─".repeat(remain)}╮`)}`;
  } else {
    top = border(`╭${"─".repeat(width - 2)}╮`);
  }

  const body = lines.map((line) => {
    const clipped = displayWidth(line) > inner ? truncateDisplay(line, inner) : line;
    return `${border("│")} ${padEndDisplay(clipped, inner)} ${border("│")}`;
  });
  const bottom = border(`╰${"─".repeat(width - 2)}╯`);
  return [top, ...body, bottom].join("\n");
}

/** Build a compact colorized unified diff snippet for edit/write approval cards. */
export function renderSimpleDiff(oldText: string, newText: string, maxLines = 18): string[] {
  const oldLines = oldText.split("\n");
  const newLines = newText.split("\n");

  let prefix = 0;
  while (
    prefix < oldLines.length &&
    prefix < newLines.length &&
    oldLines[prefix] === newLines[prefix]
  ) {
    prefix += 1;
  }

  let oldEnd = oldLines.length - 1;
  let newEnd = newLines.length - 1;
  while (oldEnd >= prefix && newEnd >= prefix && oldLines[oldEnd] === newLines[newEnd]) {
    oldEnd -= 1;
    newEnd -= 1;
  }

  const out: string[] = [];
  const ctxStart = Math.max(0, prefix - 1);
  for (let i = ctxStart; i < prefix; i += 1) {
    out.push(ink.dim(`  ${String(i + 1).padStart(3)} │ ${oldLines[i] ?? ""}`));
  }
  for (let i = prefix; i <= oldEnd; i += 1) {
    out.push(ink.diffDel(`- ${String(i + 1).padStart(3)} │ ${oldLines[i] ?? ""}`));
  }
  for (let i = prefix; i <= newEnd; i += 1) {
    out.push(ink.diffAdd(`+ ${String(i + 1).padStart(3)} │ ${newLines[i] ?? ""}`));
  }
  const ctxAfter = Math.min(newLines.length - 1, newEnd + 1);
  for (let i = newEnd + 1; i <= ctxAfter; i += 1) {
    out.push(ink.dim(`  ${String(i + 1).padStart(3)} │ ${newLines[i] ?? ""}`));
  }

  if (out.length > maxLines) {
    const hidden = out.length - maxLines;
    return [...out.slice(0, maxLines), ink.muted(`  ... (${hidden} more diff lines)`)];
  }
  return out;
}

/**
 * Lightweight line-buffered streaming Markdown formatter for calm terminal readability.
 * Preserves fenced code blocks with left guide bars, bold spans, inline code, and headings.
 */
export class StreamingMarkdownPrinter {
  private buffer = "";
  private inCodeBlock = false;
  private wroteAny = false;

  push(chunk: string, write: (text: string) => void): void {
    this.buffer += chunk;
    let newlineIdx = this.buffer.indexOf("\n");
    while (newlineIdx !== -1) {
      const line = this.buffer.slice(0, newlineIdx);
      this.buffer = this.buffer.slice(newlineIdx + 1);
      write(`${this.formatLine(line)}\n`);
      this.wroteAny = true;
      newlineIdx = this.buffer.indexOf("\n");
    }
  }

  flush(write: (text: string) => void): void {
    if (this.buffer.length > 0) {
      write(`${this.formatLine(this.buffer)}\n`);
      this.buffer = "";
      this.wroteAny = true;
    } else if (this.wroteAny) {
      // Already terminated with newline.
    }
  }

  reset(): void {
    this.buffer = "";
    this.inCodeBlock = false;
    this.wroteAny = false;
  }

  private formatLine(rawLine: string): string {
    const trimmed = rawLine.trim();
    if (trimmed.startsWith("```")) {
      this.inCodeBlock = !this.inCodeBlock;
      const lang = trimmed.slice(3).trim();
      return this.inCodeBlock
        ? ink.dim(`  ┌──${lang ? ` ${lang} ` : ""}${"─".repeat(Math.max(4, 36 - lang.length))}`)
        : ink.dim(`  └${"─".repeat(40)}`);
    }
    if (this.inCodeBlock) {
      return `${ink.dim("  │ ")}${ink.code(rawLine)}`;
    }
    if (/^#{1,3}\s+/.test(rawLine)) {
      const text = rawLine.replace(/^#{1,3}\s+/, "");
      return ink.bold(text);
    }
    // Render inline `code` and **bold** spans cleanly
    const formatted = rawLine
      .replace(/`([^`]+)`/g, (_, inner: string) => ink.code(inner))
      .replace(/\*\*([^*]+)\*\*/g, (_, inner: string) => ink.bold(inner));
    return ink.primary(formatted);
  }
}

export function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

export function formatTokens(n: number): string {
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}
