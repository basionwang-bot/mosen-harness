import readline from "node:readline";
import {
  displayWidth,
  hairline,
  ink,
  padEndDisplay,
  renderUserQuote,
  spreadLine,
  terminalWidth,
  truncateDisplay,
} from "./theme.js";

export interface SlashCommandItem {
  name: string;
  description: string;
}

export interface PromptReadOptions {
  statusHint: string;
  rightHint?: string;
  history: readonly string[];
  slashCommands: readonly (string | SlashCommandItem)[];
  mask?: boolean;
  placeholder?: string;
  /** Render submitted user message with Monolith `▌` editorial rail (default true when unmasked). */
  editorialEcho?: boolean;
}

export interface SelectOption<T extends string> {
  value: T;
  label: string;
  hotkey?: string;
  hint?: string;
}

export interface SelectOptionConfig {
  defaultIndex?: number;
  maxVisible?: number;
  searchable?: boolean;
  clearOnDone?: boolean;
}

function normalizeSlashCommands(items: readonly (string | SlashCommandItem)[]): SlashCommandItem[] {
  return items.map((item) => (typeof item === "string" ? { name: item, description: "" } : item));
}

/**
 * Monolith Editorial prompt composer:
 * - Box-less floating hairline layout with right-aligned micro metadata
 * - Live interactive `/` command popover navigable with Up/Down + Tab/Enter
 * - Accurate CJK double-width cursor tracking, Up/Down history, backslash multiline
 * - Renders submitted messages cleanly with signature Warm Clay `▌` editorial rail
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
  const slashItems = normalizeSlashCommands(options.slashCommands);
  const lines: string[] = [];

  while (true) {
    const isContinuation = lines.length > 0;
    const line = await readSingleLine({
      promptGlyph: isContinuation ? ink.dim("· ") : ink.accentBold("❯ "),
      prefixCols: 2,
      statusHint: isContinuation ? "multiline · Enter submits · \\ continues" : options.statusHint,
      rightHint: isContinuation ? "Ctrl+C clears" : (options.rightHint ?? "/help · Esc"),
      history: isContinuation ? [] : options.history,
      slashCommands: isContinuation ? [] : slashItems,
      mask: options.mask,
      placeholder: isContinuation ? undefined : options.placeholder,
      width,
    });

    if (line === null) return null;
    if (line.endsWith("\\") && !options.mask) {
      lines.push(line.slice(0, -1));
      continue;
    }
    lines.push(line);
    const full = lines.join("\n");
    const trimmed = full.trim();
    if (trimmed.length > 0) {
      if (options.mask) {
        process.stdout.write(`${ink.accentBold("❯")} ${ink.muted("•".repeat(trimmed.length))}\n`);
      } else if (options.editorialEcho !== false && !trimmed.startsWith("/")) {
        process.stdout.write(`${renderUserQuote(trimmed, width)}\n`);
      } else if (trimmed.startsWith("/")) {
        process.stdout.write(`${ink.dim("›")} ${ink.accent(trimmed)}\n`);
      }
    }
    return full;
  }
}

async function readSingleLine(params: {
  promptGlyph: string;
  prefixCols: number;
  statusHint: string;
  rightHint: string;
  history: readonly string[];
  slashCommands: readonly SlashCommandItem[];
  mask?: boolean;
  placeholder?: string;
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
    let popoverIndex = 0;
    let footerRendered = false;
    let cursorRowFromTop = 0;
    let totalRenderedInputRows = 1;
    let renderedBelowRows = 0;

    const matchingCommands = (): SlashCommandItem[] => {
      if (params.mask || params.slashCommands.length === 0) return [];
      const text = chars.join("");
      if (!text.startsWith("/") || text.includes(" ")) return [];
      const lower = text.toLowerCase();
      return params.slashCommands.filter((c) => c.name.toLowerCase().startsWith(lower)).slice(0, 7);
    };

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

      const matches = matchingCommands();
      if (popoverIndex >= matches.length) popoverIndex = Math.max(0, matches.length - 1);

      if (footerRendered) {
        if (cursorRowFromTop > 0) stdout.write(`\x1b[${cursorRowFromTop}A`);
        stdout.write("\r\x1b[J");
      }

      stdout.write(`${params.promptGlyph}${shown}\n`);
      stdout.write(`${hairline(params.width)}\n`);

      if (matches.length > 0) {
        for (let i = 0; i < matches.length; i += 1) {
          const item = matches[i]!;
          const active = i === popoverIndex;
          const caret = active ? ink.accentBold("❯") : " ";
          const namePad = padEndDisplay(item.name, 14);
          const nameStyled = active ? ink.accentBold(namePad) : ink.secondary(namePad);
          const descMax = Math.max(16, params.width - 20);
          const descStyled = item.description
            ? active
              ? ink.primary(truncateDisplay(item.description, descMax))
              : ink.muted(truncateDisplay(item.description, descMax))
            : "";
          const suffix = i < matches.length - 1 ? "\n" : "";
          stdout.write(`  ${caret} ${nameStyled}${descStyled}${suffix}`);
        }
        renderedBelowRows = 1 + matches.length;
      } else {
        const footer = spreadLine(
          ink.dim(params.statusHint),
          ink.dim(params.rightHint),
          params.width,
        );
        stdout.write(footer);
        renderedBelowRows = 2;
      }
      footerRendered = true;

      const totalCols = params.prefixCols + displayWidth(plainShown);
      totalRenderedInputRows = Math.max(1, Math.ceil(Math.max(1, totalCols) / params.width));
      const beforeCursor = params.mask ? "•".repeat(cursor) : chars.slice(0, cursor).join("");
      const cursorCols = params.prefixCols + displayWidth(beforeCursor);
      cursorRowFromTop = Math.floor(cursorCols / params.width);
      const colInRow = cursorCols % params.width;

      const rowsUp = renderedBelowRows + (totalRenderedInputRows - 1 - cursorRowFromTop);
      stdout.write(`\x1b[${rowsUp}A\r`);
      if (colInRow > 0) stdout.write(`\x1b[${colInRow}C`);
    };

    const cleanup = (result: string | null) => {
      stdin.off("keypress", onKeypress);
      if (stdin.isTTY) stdin.setRawMode(Boolean(prevRaw));
      stdin.pause();

      if (footerRendered) {
        if (cursorRowFromTop > 0) stdout.write(`\x1b[${cursorRowFromTop}A`);
        stdout.write("\r\x1b[J");
      }
      resolve(result);
    };

    const onKeypress = (str: string | undefined, key: readline.Key) => {
      const matches = matchingCommands();

      if (key.ctrl && key.name === "c") {
        if (chars.length > 0) {
          chars = [];
          cursor = 0;
          popoverIndex = 0;
          render();
          return;
        }
        cleanup(null);
        return;
      }
      if (key.ctrl && key.name === "d" && chars.length === 0) {
        cleanup(null);
        return;
      }
      if (key.name === "escape") {
        if (chars.length > 0) {
          chars = [];
          cursor = 0;
          popoverIndex = 0;
          render();
        }
        return;
      }
      if (key.name === "return" || key.name === "enter") {
        const current = chars.join("");
        if (matches.length > 0 && current !== matches[popoverIndex]!.name) {
          cleanup(matches[popoverIndex]!.name);
          return;
        }
        cleanup(current);
        return;
      }
      if (key.name === "backspace") {
        if (cursor > 0) {
          chars.splice(cursor - 1, 1);
          cursor -= 1;
          popoverIndex = 0;
          render();
        }
        return;
      }
      if (key.name === "delete") {
        if (cursor < chars.length) {
          chars.splice(cursor, 1);
          popoverIndex = 0;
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
        popoverIndex = 0;
        render();
        return;
      }
      if (key.ctrl && key.name === "w") {
        let start = cursor;
        while (start > 0 && chars[start - 1] === " ") start -= 1;
        while (start > 0 && chars[start - 1] !== " ") start -= 1;
        chars.splice(start, cursor - start);
        cursor = start;
        popoverIndex = 0;
        render();
        return;
      }
      if (key.name === "up") {
        if (matches.length > 0) {
          popoverIndex = (popoverIndex - 1 + matches.length) % matches.length;
          render();
          return;
        }
        if (params.history.length > 0) {
          if (historyIdx === params.history.length) draftBackup = chars.join("");
          if (historyIdx > 0) {
            historyIdx -= 1;
            chars = [...(params.history[historyIdx] ?? "")];
            cursor = chars.length;
            render();
          }
        }
        return;
      }
      if (key.name === "down") {
        if (matches.length > 0) {
          popoverIndex = (popoverIndex + 1) % matches.length;
          render();
          return;
        }
        if (params.history.length > 0 && historyIdx < params.history.length) {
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
        if (matches.length > 0) {
          const picked = matches[popoverIndex]!.name;
          chars = [...`${picked} `];
          cursor = chars.length;
          popoverIndex = 0;
          render();
        }
        return;
      }
      if (str && !key.ctrl && !key.meta) {
        const inserted = [...str.replace(/[\r\n]+/g, " ")];
        if (inserted.length > 0) {
          chars.splice(cursor, 0, ...inserted);
          cursor += inserted.length;
          popoverIndex = 0;
          render();
        }
      }
    };

    stdin.on("keypress", onKeypress);
    render();
  });
}

/**
 * Monolith Editorial interactive selector:
 * - Clean borderless vertical list with Warm Clay active caret
 * - Viewport scrolling (`maxVisible`) for long lists (e.g. 17+ models)
 * - Optional live type-to-filter search (`searchable: true`)
 * - Single-key hotkeys (`y`/`a`/`n`) when not searching
 */
export async function selectOption<T extends string>(
  title: string,
  options: readonly SelectOption<T>[],
  defaultIndexOrConfig: number | SelectOptionConfig = 0,
): Promise<T> {
  const cfg: SelectOptionConfig =
    typeof defaultIndexOrConfig === "number"
      ? { defaultIndex: defaultIndexOrConfig }
      : defaultIndexOrConfig;

  const defaultIndex = cfg.defaultIndex ?? 0;
  const maxVisible = Math.max(4, cfg.maxVisible ?? 10);
  const searchable = cfg.searchable ?? options.length > 10;
  const clearOnDone = cfg.clearOnDone ?? true;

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

    const width = terminalWidth();
    let query = "";
    let selected = Math.max(0, Math.min(options.length - 1, defaultIndex));
    let scrollOffset = 0;
    let drawnLines = 0;

    const getFiltered = (): readonly SelectOption<T>[] => {
      if (!searchable || !query.trim()) return options;
      const q = query.trim().toLowerCase();
      return options.filter(
        (o) =>
          o.label.toLowerCase().includes(q) ||
          o.value.toLowerCase().includes(q) ||
          (o.hint?.toLowerCase().includes(q) ?? false),
      );
    };

    const render = () => {
      const list = getFiltered();
      if (selected >= list.length) selected = Math.max(0, list.length - 1);
      if (selected < scrollOffset) scrollOffset = selected;
      if (selected >= scrollOffset + maxVisible) {
        scrollOffset = Math.max(0, selected - maxVisible + 1);
      }

      if (drawnLines > 0) {
        stdout.write(`\x1b[${drawnLines}A\r\x1b[J`);
      }

      const rows: string[] = [];
      if (title) {
        const rightMeta = searchable
          ? ink.dim(query ? `filter: ${query}` : "type to filter · ↑↓ · Enter")
          : ink.dim("↑↓ · Enter · Esc");
        rows.push(spreadLine(`${ink.accentBold("▌")} ${ink.strong(title)}`, rightMeta, width));
      } else if (searchable && query) {
        rows.push(`  ${ink.muted("filter:")} ${ink.primary(query)}`);
      }

      if (scrollOffset > 0) {
        rows.push(`  ${ink.dim(`↑ ${scrollOffset} more`)}`);
      }

      if (list.length === 0) {
        rows.push(`  ${ink.muted("No matching options (Backspace to clear filter)")}`);
      } else {
        const visible = list.slice(scrollOffset, scrollOffset + maxVisible);
        visible.forEach((opt, i) => {
          const idx = scrollOffset + i;
          const active = idx === selected;
          const bullet = active ? ink.accentBold("❯") : " ";
          const keyTag = opt.hotkey ? ink.dim(`${opt.hotkey} `) : "";
          const hintStr = opt.hint ? ink.muted(truncateDisplay(opt.hint, 28)) : "";
          const maxLabel = Math.max(20, width - 10 - (opt.hint ? displayWidth(hintStr) + 3 : 0));
          const labelPlain = truncateDisplay(opt.label, maxLabel);
          const labelStyled = active ? ink.selectedBg(` ${labelPlain} `) : ink.primary(labelPlain);
          const left = `  ${bullet} ${keyTag}${labelStyled}`;
          rows.push(hintStr ? spreadLine(left, hintStr, width) : left);
        });
      }

      const below = Math.max(0, list.length - (scrollOffset + maxVisible));
      if (below > 0) {
        rows.push(`  ${ink.dim(`↓ ${below} more`)}`);
      }

      for (const row of rows) {
        stdout.write(`\r\x1b[2K${row}\n`);
      }
      drawnLines = rows.length;
    };

    const done = (val: T) => {
      stdin.off("keypress", onKey);
      stdin.setRawMode(Boolean(prevRaw));
      stdin.pause();
      if (clearOnDone && drawnLines > 0) {
        stdout.write(`\x1b[${drawnLines}A\r\x1b[J`);
      }
      resolve(val);
    };

    const onKey = (str: string | undefined, key: readline.Key) => {
      const list = getFiltered();
      if (key.name === "up" || (!searchable && key.name === "k")) {
        if (list.length > 0) {
          selected = (selected - 1 + list.length) % list.length;
          render();
        }
        return;
      }
      if (key.name === "down" || (!searchable && key.name === "j")) {
        if (list.length > 0) {
          selected = (selected + 1) % list.length;
          render();
        }
        return;
      }
      if (key.name === "return" || key.name === "enter") {
        if (list.length > 0) {
          done(list[selected]!.value);
        }
        return;
      }
      if (key.name === "escape" || (key.ctrl && key.name === "c")) {
        if (searchable && query.length > 0 && key.name === "escape") {
          query = "";
          selected = 0;
          scrollOffset = 0;
          render();
          return;
        }
        done(options[options.length - 1]!.value);
        return;
      }
      if (searchable && key.name === "backspace") {
        if (query.length > 0) {
          query = query.slice(0, -1);
          selected = 0;
          scrollOffset = 0;
          render();
        }
        return;
      }
      if (str && !key.ctrl && !key.meta) {
        if (!searchable) {
          const lower = str.toLowerCase();
          const match = options.find((o) => o.hotkey?.toLowerCase() === lower);
          if (match) {
            done(match.value);
          }
          return;
        }
        if (str.length === 1 && str >= " " && str !== "\x7f") {
          query += str;
          selected = 0;
          scrollOffset = 0;
          render();
        }
      }
    };

    stdin.on("keypress", onKey);
    render();
  });
}
