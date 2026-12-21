import readline from "node:readline";
import { displayWidth, hairline, ink, terminalWidth } from "./theme.js";

export interface PromptReadOptions {
  statusHint: string;
  history: readonly string[];
  slashCommands: readonly string[];
  mask?: boolean;
  placeholder?: string;
}

export interface SelectOption<T extends string> {
  value: T;
  label: string;
  hotkey?: string;
  hint?: string;
}

/**
 * Interactive single-line / backslash-multiline Claude Code-style prompt editor.
 * Supports accurate CJK double-width cursor movement, Up/Down history, Tab slash-command
 * completion, Ctrl+A/E/U/W editing, and clean Ctrl+C/Ctrl+D handling.
 */
export async function readPromptInput(options: PromptReadOptions): Promise<string | null> {
  if (!process.stdin.isTTY) {
    return new Promise((resolve) => {
      let data = "";
      process.stdin.setEncoding("utf8");
      process.stdin.on("data", (chunk) => {
        data += String(chunk);
      });
      process.stdin.on("end", () => resolve(data.trim() || null));
    });
  }

  const width = terminalWidth();
  const lines: string[] = [];

  while (true) {
    const isContinuation = lines.length > 0;
    const line = await readSingleLine({
      promptGlyph: isContinuation ? ink.dim("… ") : ink.accentBold("❯ "),
      prefixCols: 2,
      statusHint: isContinuation ? "multiline mode · press Enter to submit" : options.statusHint,
      history: isContinuation ? [] : options.history,
      slashCommands: isContinuation ? [] : options.slashCommands,
      mask: options.mask,
      placeholder: isContinuation ? undefined : options.placeholder,
      showTopRule: !isContinuation,
      width,
    });

    if (line === null) return null;
    if (line.endsWith("\\") && !options.mask) {
      lines.push(line.slice(0, -1));
      continue;
    }
    lines.push(line);
    return lines.join("\n");
  }
}

async function readSingleLine(params: {
  promptGlyph: string;
  prefixCols: number;
  statusHint: string;
  history: readonly string[];
  slashCommands: readonly string[];
  mask?: boolean;
  placeholder?: string;
  showTopRule: boolean;
  width: number;
}): Promise<string | null> {
  return new Promise((resolve) => {
    const stdin = process.stdin;
    const stdout = process.stdout;

    readline.emitKeypressEvents(stdin);
    const prevRaw = stdin.isRaw;
    if (stdin.isTTY) stdin.setRawMode(true);
    stdin.resume();

    let chars: string[] = [];
    let cursor = 0;
    let historyIdx = params.history.length;
    let draftBackup = "";
    let hintLine = params.statusHint;
    let footerRendered = false;
    let cursorRowFromTop = 0;
    let totalRenderedInputRows = 1;

    if (params.showTopRule) {
      stdout.write(`${hairline(params.width)}\n`);
    }

    const render = () => {
      const text = chars.join("");
      const plainShown = params.mask
        ? "•".repeat(chars.length)
        : text.length === 0 && params.placeholder
          ? params.placeholder
          : text;
      const shown = params.mask
        ? "•".repeat(chars.length)
        : text.length === 0 && params.placeholder
          ? ink.dim(params.placeholder)
          : ink.primary(text);

      // Build slash autocomplete suggestion hint when typing `/`
      if (!params.mask && text.startsWith("/") && !text.includes(" ")) {
        const matches = params.slashCommands.filter((c) => c.startsWith(text));
        hintLine =
          matches.length > 0
            ? `${ink.accent("Tab:")} ${matches.slice(0, 6).join("  ")}`
            : params.statusHint;
      } else {
        hintLine = params.statusHint;
      }

      if (footerRendered) {
        if (cursorRowFromTop > 0) stdout.write(`\x1b[${cursorRowFromTop}A`);
        stdout.write("\r\x1b[J");
      }
      stdout.write(`${params.promptGlyph}${shown}\n`);
      stdout.write(`${hairline(params.width)}\n`);
      stdout.write(`  ${ink.dim(hintLine)}`);
      footerRendered = true;

      const totalCols = params.prefixCols + displayWidth(plainShown);
      totalRenderedInputRows = Math.max(1, Math.ceil(Math.max(1, totalCols) / params.width));
      const beforeCursor = params.mask ? "•".repeat(cursor) : chars.slice(0, cursor).join("");
      const cursorCols = params.prefixCols + displayWidth(beforeCursor);
      cursorRowFromTop = Math.floor(cursorCols / params.width);
      const colInRow = cursorCols % params.width;

      // Move from hint line (2 rows below last input row) up to cursor's exact row & col
      const rowsUp = 2 + (totalRenderedInputRows - 1 - cursorRowFromTop);
      stdout.write(`\x1b[${rowsUp}A\r`);
      if (colInRow > 0) stdout.write(`\x1b[${colInRow}C`);
    };

    const cleanup = (result: string | null, echoFinal: boolean) => {
      stdin.off("keypress", onKeypress);
      if (stdin.isTTY) stdin.setRawMode(Boolean(prevRaw));
      stdin.pause();

      // Clear the temporary input + bottom rule + hint cleanly after submit
      if (footerRendered) {
        if (cursorRowFromTop > 0) stdout.write(`\x1b[${cursorRowFromTop}A`);
        stdout.write("\r\x1b[J");
        if (echoFinal && result !== null) {
          const shown = params.mask ? "•".repeat(result.length) : result;
          stdout.write(`${params.promptGlyph}${ink.primary(shown)}\n`);
        }
      }
      resolve(result);
    };

    const onKeypress = (str: string | undefined, key: readline.Key) => {
      if (key.ctrl && key.name === "c") {
        if (chars.length > 0) {
          chars = [];
          cursor = 0;
          render();
          return;
        }
        cleanup(null, false);
        return;
      }
      if (key.ctrl && key.name === "d" && chars.length === 0) {
        cleanup(null, false);
        return;
      }
      if (key.name === "return" || key.name === "enter") {
        cleanup(chars.join(""), true);
        return;
      }
      if (key.name === "backspace") {
        if (cursor > 0) {
          chars.splice(cursor - 1, 1);
          cursor -= 1;
          render();
        }
        return;
      }
      if (key.name === "delete") {
        if (cursor < chars.length) {
          chars.splice(cursor, 1);
          render();
        }
        return;
      }
      if (key.name === "left") {
        if (cursor > 0) {
          cursor -= 1;
          render();
        }
        return;
      }
      if (key.name === "right") {
        if (cursor < chars.length) {
          cursor += 1;
          render();
        }
        return;
      }
      if (key.name === "home" || (key.ctrl && key.name === "a")) {
        cursor = 0;
        render();
        return;
      }
      if (key.name === "end" || (key.ctrl && key.name === "e")) {
        cursor = chars.length;
        render();
        return;
      }
      if (key.ctrl && key.name === "u") {
        chars = chars.slice(cursor);
        cursor = 0;
        render();
        return;
      }
      if (key.ctrl && key.name === "w") {
        let start = cursor;
        while (start > 0 && chars[start - 1] === " ") start -= 1;
        while (start > 0 && chars[start - 1] !== " ") start -= 1;
        chars.splice(start, cursor - start);
        cursor = start;
        render();
        return;
      }
      if (key.name === "up" && params.history.length > 0) {
        if (historyIdx === params.history.length) draftBackup = chars.join("");
        if (historyIdx > 0) {
          historyIdx -= 1;
          chars = [...(params.history[historyIdx] ?? "")];
          cursor = chars.length;
          render();
        }
        return;
      }
      if (key.name === "down" && params.history.length > 0) {
        if (historyIdx < params.history.length) {
          historyIdx += 1;
          const nextText =
            historyIdx === params.history.length ? draftBackup : (params.history[historyIdx] ?? "");
          chars = [...nextText];
          cursor = chars.length;
          render();
        }
        return;
      }
      if (key.name === "tab" && !params.mask) {
        const text = chars.join("");
        if (text.startsWith("/") && !text.includes(" ")) {
          const matches = params.slashCommands.filter((c) => c.startsWith(text));
          if (matches.length === 1) {
            chars = [...`${matches[0]!} `];
            cursor = chars.length;
            render();
          }
        }
        return;
      }
      if (str && !key.ctrl && !key.meta) {
        const inserted = [...str.replace(/[\r\n]+/g, " ")];
        if (inserted.length > 0) {
          chars.splice(cursor, 0, ...inserted);
          cursor += inserted.length;
          render();
        }
      }
    };

    stdin.on("keypress", onKeypress);
    render();
  });
}

/** Interactive arrow-key + single-hotkey selector (for permissions, /model, and first-run setup). */
export async function selectOption<T extends string>(
  title: string,
  options: readonly SelectOption<T>[],
  defaultIndex = 0,
): Promise<T> {
  if (!process.stdin.isTTY) {
    return options[defaultIndex]?.value ?? options[0]!.value;
  }

  return new Promise((resolve) => {
    const stdin = process.stdin;
    const stdout = process.stdout;
    readline.emitKeypressEvents(stdin);
    const prevRaw = stdin.isRaw;
    stdin.setRawMode(true);
    stdin.resume();

    let selected = Math.max(0, Math.min(options.length - 1, defaultIndex));
    let drawnLines = 0;

    const render = () => {
      if (drawnLines > 0) {
        stdout.write(`\x1b[${drawnLines}A`);
      }
      const rows: string[] = [];
      if (title) rows.push(`  ${ink.bold(title)}`);
      options.forEach((opt, idx) => {
        const active = idx === selected;
        const bullet = active ? ink.accentBold("❯") : " ";
        const keyTag = opt.hotkey ? ink.dim(`[${opt.hotkey}] `) : "";
        const label = active ? ink.selectedBg(` ${opt.label} `) : ink.primary(opt.label);
        const hint = opt.hint ? `  ${ink.dim(opt.hint)}` : "";
        rows.push(`  ${bullet} ${keyTag}${label}${hint}`);
      });
      for (const row of rows) {
        stdout.write(`\r\x1b[2K${row}\n`);
      }
      drawnLines = rows.length;
    };

    const done = (val: T) => {
      stdin.off("keypress", onKey);
      stdin.setRawMode(Boolean(prevRaw));
      stdin.pause();
      resolve(val);
    };

    const onKey = (str: string | undefined, key: readline.Key) => {
      if (key.name === "up" || key.name === "k") {
        selected = (selected - 1 + options.length) % options.length;
        render();
        return;
      }
      if (key.name === "down" || key.name === "j") {
        selected = (selected + 1) % options.length;
        render();
        return;
      }
      if (key.name === "return" || key.name === "enter") {
        done(options[selected]!.value);
        return;
      }
      if (key.name === "escape" || (key.ctrl && key.name === "c")) {
        done(options[options.length - 1]!.value);
        return;
      }
      if (str) {
        const lower = str.toLowerCase();
        const match = options.find((o) => o.hotkey?.toLowerCase() === lower);
        if (match) {
          done(match.value);
        }
      }
    };

    stdin.on("keypress", onKey);
    render();
  });
}
