import { Box, Text, useInput, usePaste } from "ink";
import { useMemo, useRef, useState } from "react";
import type { InkColors } from "../theme.js";
import { padEndDisplay, truncateDisplay } from "../theme.js";
import type { SlashCommandItem } from "./types.js";

export interface ComposerProps {
  colors: InkColors;
  width: number;
  isActive: boolean;
  isBusy: boolean;
  queuedCount: number;
  history: readonly string[];
  slashCommands: readonly SlashCommandItem[];
  onSubmit: (text: string, pasteSummary?: string) => void;
  onAbort: () => void;
  onExit: () => void;
}

interface EditorState {
  chars: string[];
  cursor: number;
}

function getLineAndCol(
  chars: readonly string[],
  cursor: number,
): {
  lines: string[];
  lineIdx: number;
  colIdx: number;
} {
  const lines: string[] = [];
  let lineStart = 0;
  let lineIdx = 0;
  let colIdx = 0;
  for (let i = 0; i <= chars.length; i += 1) {
    if (i === cursor) {
      lineIdx = lines.length;
      colIdx = i - lineStart;
    }
    if (i === chars.length || chars[i] === "\n") {
      lines.push(chars.slice(lineStart, i).join(""));
      lineStart = i + 1;
    }
  }
  return { lines, lineIdx, colIdx };
}

function offsetFromLineCol(
  lines: readonly string[],
  targetLine: number,
  targetCol: number,
): number {
  let offset = 0;
  for (let i = 0; i < targetLine; i += 1) {
    offset += [...(lines[i] ?? "")].length + 1;
  }
  const lineChars = [...(lines[targetLine] ?? "")];
  return offset + Math.min(targetCol, lineChars.length);
}

/**
 * Always-mounted rounded Ink 8 multiline composer:
 * - Native bracketed paste (`usePaste`) with automatic folding for large pastes
 * - Kitty keyboard `Shift+Enter` / `Ctrl+J` / `\`+Enter multiline editing
 * - Accurate Unicode / CJK grapheme cursor movement + Up/Down history
 * - Live declarative `/` slash command menu directly below the box
 * - Type-ahead submission while agent is streaming
 */
export function Composer(props: ComposerProps) {
  const { colors, width, isActive, isBusy, queuedCount, history, slashCommands } = props;

  const [state, setState] = useState<EditorState>({ chars: [], cursor: 0 });
  const [historyIdx, setHistoryIdx] = useState<number>(history.length);
  const draftBackupRef = useRef<string>("");
  const [menuIdx, setMenuIdx] = useState<number>(0);
  const pasteMapRef = useRef<Map<string, { fullText: string; lines: number }>>(new Map());
  const pasteCounterRef = useRef<number>(0);

  // Sync history index when new history entries are appended externally
  const prevHistoryLenRef = useRef<number>(history.length);
  if (prevHistoryLenRef.current !== history.length) {
    prevHistoryLenRef.current = history.length;
    setHistoryIdx(history.length);
  }

  const rawText = state.chars.join("");

  const slashMatches = useMemo(() => {
    if (!rawText.startsWith("/") || rawText.includes("\n") || rawText.includes(" ")) {
      return [];
    }
    const lower = rawText.toLowerCase();
    return slashCommands.filter((c) => c.name.toLowerCase().startsWith(lower)).slice(0, 8);
  }, [rawText, slashCommands]);

  const safeMenuIdx = slashMatches.length > 0 ? Math.min(menuIdx, slashMatches.length - 1) : 0;

  // Native bracketed paste handler (Ink 8 automatically enables \x1b[?2004h)
  usePaste(
    (pasted) => {
      const normalized = pasted.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
      if (!normalized) return;
      const lineCount = normalized.split("\n").length;
      let insertStr = normalized;
      if (lineCount > 5 || normalized.length > 360) {
        pasteCounterRef.current += 1;
        const token = `[Pasted #${pasteCounterRef.current} · ${lineCount} lines]`;
        pasteMapRef.current.set(token, { fullText: normalized, lines: lineCount });
        insertStr = token;
      }
      const inserted = [...insertStr];
      setState((prev) => {
        const next = [...prev.chars];
        next.splice(prev.cursor, 0, ...inserted);
        return { chars: next, cursor: prev.cursor + inserted.length };
      });
      setMenuIdx(0);
    },
    { isActive },
  );

  useInput(
    (input, key) => {
      // Ctrl+C: clear draft -> abort running turn -> exit when idle & empty
      if (key.ctrl && input === "c") {
        if (state.chars.length > 0) {
          setState({ chars: [], cursor: 0 });
          pasteMapRef.current.clear();
          setMenuIdx(0);
          return;
        }
        if (isBusy) {
          props.onAbort();
          return;
        }
        props.onExit();
        return;
      }

      // Ctrl+D on empty idle prompt exits cleanly
      if (key.ctrl && input === "d" && state.chars.length === 0 && !isBusy) {
        props.onExit();
        return;
      }

      // Escape: abort running turn first, or clear input
      if (key.escape) {
        if (isBusy) {
          props.onAbort();
          return;
        }
        if (state.chars.length > 0) {
          setState({ chars: [], cursor: 0 });
          pasteMapRef.current.clear();
          setMenuIdx(0);
        }
        return;
      }

      // Shift+Enter (Kitty protocol) or Ctrl+J inserts a real newline
      if ((key.return && (key.shift || key.meta)) || (key.ctrl && input === "j")) {
        setState((prev) => {
          const next = [...prev.chars];
          next.splice(prev.cursor, 0, "\n");
          return { chars: next, cursor: prev.cursor + 1 };
        });
        return;
      }

      // Return / Enter: submit or select highlighted slash command
      if (key.return) {
        // Backslash-newline continuation fallback for non-Kitty terminals
        if (state.cursor > 0 && state.chars[state.cursor - 1] === "\\") {
          setState((prev) => {
            const next = [...prev.chars];
            next.splice(prev.cursor - 1, 1, "\n");
            return { chars: next, cursor: prev.cursor };
          });
          return;
        }

        if (slashMatches.length > 0) {
          const chosen = slashMatches[safeMenuIdx]!;
          setState({ chars: [], cursor: 0 });
          setMenuIdx(0);
          props.onSubmit(chosen.name);
          return;
        }

        const current = state.chars.join("");
        if (!current.trim()) return;

        // Expand any folded paste chips back into the full verbatim payload
        let expanded = current;
        let pasteSummary: string | undefined;
        if (pasteMapRef.current.size > 0) {
          const labels: string[] = [];
          for (const [token, info] of pasteMapRef.current.entries()) {
            if (expanded.includes(token)) {
              expanded = expanded.split(token).join(info.fullText);
              labels.push(token);
            }
          }
          if (labels.length > 0) {
            pasteSummary = current;
          }
        }
        pasteMapRef.current.clear();
        setState({ chars: [], cursor: 0 });
        setMenuIdx(0);
        props.onSubmit(expanded, pasteSummary);
        return;
      }

      // Tab completes highlighted slash command
      if (key.tab) {
        if (slashMatches.length > 0) {
          const picked = `${slashMatches[safeMenuIdx]!.name} `;
          const chars = [...picked];
          setState({ chars, cursor: chars.length });
          setMenuIdx(0);
        }
        return;
      }

      // Up arrow: slash menu -> move up within multiline -> prompt history
      if (key.upArrow) {
        if (slashMatches.length > 0) {
          setMenuIdx((idx) => (idx - 1 + slashMatches.length) % slashMatches.length);
          return;
        }
        const { lines, lineIdx, colIdx } = getLineAndCol(state.chars, state.cursor);
        if (lineIdx > 0) {
          const nextCursor = offsetFromLineCol(lines, lineIdx - 1, colIdx);
          setState((prev) => ({ ...prev, cursor: nextCursor }));
          return;
        }
        if (history.length > 0 && historyIdx > 0) {
          if (historyIdx === history.length) draftBackupRef.current = state.chars.join("");
          const nextIdx = historyIdx - 1;
          setHistoryIdx(nextIdx);
          const chars = [...(history[nextIdx] ?? "")];
          setState({ chars, cursor: chars.length });
        }
        return;
      }

      // Down arrow: slash menu -> move down within multiline -> prompt history
      if (key.downArrow) {
        if (slashMatches.length > 0) {
          setMenuIdx((idx) => (idx + 1) % slashMatches.length);
          return;
        }
        const { lines, lineIdx, colIdx } = getLineAndCol(state.chars, state.cursor);
        if (lineIdx < lines.length - 1) {
          const nextCursor = offsetFromLineCol(lines, lineIdx + 1, colIdx);
          setState((prev) => ({ ...prev, cursor: nextCursor }));
          return;
        }
        if (historyIdx < history.length) {
          const nextIdx = historyIdx + 1;
          setHistoryIdx(nextIdx);
          const nextText =
            nextIdx === history.length ? draftBackupRef.current : (history[nextIdx] ?? "");
          const chars = [...nextText];
          setState({ chars, cursor: chars.length });
        }
        return;
      }

      if (key.leftArrow) {
        setState((prev) => ({ ...prev, cursor: Math.max(0, prev.cursor - 1) }));
        return;
      }

      if (key.rightArrow) {
        setState((prev) => ({ ...prev, cursor: Math.min(prev.chars.length, prev.cursor + 1) }));
        return;
      }

      if (key.home || (key.ctrl && input === "a")) {
        setState((prev) => {
          const { lines, lineIdx } = getLineAndCol(prev.chars, prev.cursor);
          return { ...prev, cursor: offsetFromLineCol(lines, lineIdx, 0) };
        });
        return;
      }

      if (key.end || (key.ctrl && input === "e")) {
        setState((prev) => {
          const { lines, lineIdx } = getLineAndCol(prev.chars, prev.cursor);
          const len = [...(lines[lineIdx] ?? "")].length;
          return { ...prev, cursor: offsetFromLineCol(lines, lineIdx, len) };
        });
        return;
      }

      // Backspace / Delete
      if (key.backspace || key.delete) {
        setState((prev) => {
          if (key.delete && !key.backspace && prev.cursor < prev.chars.length) {
            const next = [...prev.chars];
            next.splice(prev.cursor, 1);
            return { chars: next, cursor: prev.cursor };
          }
          if (prev.cursor > 0) {
            const next = [...prev.chars];
            next.splice(prev.cursor - 1, 1);
            return { chars: next, cursor: prev.cursor - 1 };
          }
          return prev;
        });
        setMenuIdx(0);
        return;
      }

      // Ctrl+U clears back to line start
      if (key.ctrl && input === "u") {
        setState((prev) => {
          const { lines, lineIdx } = getLineAndCol(prev.chars, prev.cursor);
          const lineStart = offsetFromLineCol(lines, lineIdx, 0);
          const next = [...prev.chars];
          next.splice(lineStart, prev.cursor - lineStart);
          return { chars: next, cursor: lineStart };
        });
        setMenuIdx(0);
        return;
      }

      // Ctrl+W deletes previous word
      if (key.ctrl && input === "w") {
        setState((prev) => {
          let start = prev.cursor;
          while (start > 0 && prev.chars[start - 1] === " ") start -= 1;
          while (start > 0 && prev.chars[start - 1] !== " " && prev.chars[start - 1] !== "\n") {
            start -= 1;
          }
          const next = [...prev.chars];
          next.splice(start, prev.cursor - start);
          return { chars: next, cursor: start };
        });
        setMenuIdx(0);
        return;
      }

      // Printable text insertion (including full CJK characters & fast coalesced keystrokes)
      if (input && !key.ctrl && !key.meta) {
        if (input.includes("\r") && !input.includes("\n")) {
          const parts = input.split("\r");
          const beforeEnter = parts[0] ?? "";
          const nextChars = [...state.chars];
          if (beforeEnter.length > 0) {
            nextChars.splice(state.cursor, 0, ...[...beforeEnter]);
          }
          const fullText = nextChars.join("").trim();
          setState({ chars: [], cursor: 0 });
          setMenuIdx(0);
          if (fullText) {
            props.onSubmit(fullText);
          }
          return;
        }
        const cleaned = input.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
        const inserted = [...cleaned];
        if (inserted.length > 0) {
          setState((prev) => {
            const next = [...prev.chars];
            next.splice(prev.cursor, 0, ...inserted);
            return { chars: next, cursor: prev.cursor + inserted.length };
          });
          setMenuIdx(0);
        }
      }
    },
    { isActive },
  );

  const { lines, lineIdx, colIdx } = getLineAndCol(state.chars, state.cursor);
  const borderColor = queuedCount > 0 ? colors.warn : isActive ? colors.accent : colors.border;
  const placeholder = isBusy
    ? "Type your next message to queue while Mosen works…"
    : "Ask Mosen to read, debug, or edit this repo…";
  const innerWidth = Math.max(24, width - 6);

  return (
    <Box flexDirection="column" width={width}>
      <Box
        borderStyle="round"
        borderColor={borderColor}
        paddingX={1}
        flexDirection="column"
        width={width}
      >
        {state.chars.length === 0 ? (
          <Box>
            <Text color={colors.accent} bold>
              ❯{" "}
            </Text>
            {isActive ? (
              <Text inverse color={colors.primary}>
                {" "}
              </Text>
            ) : null}
            <Text color={colors.muted}>{truncateDisplay(placeholder, innerWidth - 2)}</Text>
          </Box>
        ) : (
          lines.map((lineText, idx) => {
            const lineChars = [...lineText];
            const isCursorLine = isActive && idx === lineIdx;
            const before = isCursorLine ? lineChars.slice(0, colIdx).join("") : lineText;
            const atCursor = isCursorLine ? (lineChars[colIdx] ?? " ") : "";
            const after = isCursorLine ? lineChars.slice(colIdx + 1).join("") : "";

            return (
              <Box key={`line-${idx}-${lineText.slice(0, 12)}`}>
                <Text color={idx === 0 ? colors.accent : colors.dim} bold={idx === 0}>
                  {idx === 0 ? "❯ " : "· "}
                </Text>
                <Box flexGrow={1}>
                  <Text color={colors.primary} wrap="wrap">
                    {before}
                    {isCursorLine ? (
                      <Text inverse color={colors.strong}>
                        {atCursor}
                      </Text>
                    ) : null}
                    {after}
                  </Text>
                </Box>
              </Box>
            );
          })
        )}
      </Box>

      {slashMatches.length > 0 && isActive ? (
        <Box
          borderStyle="round"
          borderColor={colors.border}
          paddingX={1}
          flexDirection="column"
          width={width}
        >
          {slashMatches.map((item, idx) => {
            const selected = idx === safeMenuIdx;
            const descMax = Math.max(16, width - 24);
            return (
              <Box key={item.name}>
                <Text color={selected ? colors.accent : colors.dim} bold={selected}>
                  {selected ? "❯ " : "  "}
                </Text>
                <Text
                  color={selected ? colors.selectedFg : colors.secondary}
                  backgroundColor={selected ? colors.selectedBg : undefined}
                  bold={selected}
                >
                  {padEndDisplay(item.name, 14)}
                </Text>
                <Text color={selected ? colors.primary : colors.muted}>
                  {" "}
                  {truncateDisplay(item.description, descMax)}
                </Text>
              </Box>
            );
          })}
        </Box>
      ) : null}
    </Box>
  );
}
