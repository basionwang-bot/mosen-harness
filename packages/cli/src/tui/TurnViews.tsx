import { Box, Text } from "ink";
import { useMemo } from "react";
import type { InkColors } from "../theme.js";
import {
  formatDuration,
  formatTokens,
  padEndDisplay,
  StreamingMarkdownPrinter,
  truncateDisplay,
} from "../theme.js";
import type { HistoryEntry, ToolCallItem, TurnSummaryData } from "./types.js";

const SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

export function renderMarkdownToAnsi(markdown: string): string {
  const printer = new StreamingMarkdownPrinter();
  let out = "";
  printer.push(markdown, (s) => {
    out += s;
  });
  printer.flush((s) => {
    out += s;
  });
  return out.replace(/\n$/, "");
}

/**
 * Claude Code-style open welcome header featuring Mosen's signature Cobalt Blue
 * pixel companion sprite (`Boopface`) alongside crisp 4-line session metadata.
 */
export function WelcomeCard(props: {
  entry: Extract<HistoryEntry, { kind: "banner" }>;
  colors: InkColors;
  width: number;
}) {
  const { entry, colors, width } = props;
  const branchText = entry.branch ? ` (${entry.branch}${entry.dirty ? "*" : ""})` : "";
  const maxDir = Math.max(24, width - 28);

  return (
    <Box flexDirection="column" marginTop={1} marginBottom={1} width={width}>
      <Box>
        {/* Mosen Cobalt Blue Pixel Companion */}
        <Box flexDirection="column" marginRight={2}>
          <Text color={colors.accent}> ▄▄████▄▄ </Text>
          <Text>
            <Text color={colors.accent}> █▀ </Text>
            <Text color={colors.accentSoft}>▗▖▗▖</Text>
            <Text color={colors.accent}> ▀█ </Text>
          </Text>
          <Text color={colors.accent}> ▀█▄▄▄▄▄▄█▀ </Text>
          <Text color={colors.accentSoft}> ▘▘ ▝▝ </Text>
        </Box>

        {/* Crisp Claude Code-style session summary */}
        <Box flexDirection="column" flexGrow={1}>
          <Text>
            <Text color={colors.strong} bold>
              Mosen Code
            </Text>{" "}
            <Text color={colors.muted}>v{entry.version}</Text>
            <Text color={colors.dim}> · </Text>
            <Text color={colors.accent}>Mosen Harness v2</Text>
          </Text>
          <Text color={colors.secondary}>
            {entry.modelId}
            <Text color={colors.dim}> · </Text>
            <Text color={colors.muted}>{entry.thinkingLevel}</Text>
            <Text color={colors.dim}> · </Text>
            <Text color={entry.accountLabel ? colors.accentSoft : colors.muted}>
              {entry.accountLabel ?? entry.provider}
            </Text>
          </Text>
          <Text color={colors.muted}>
            {truncateDisplay(entry.cwdDisplay, maxDir)}
            {branchText ? <Text color={colors.accent}>{branchText}</Text> : null}
          </Text>
          <Text color={colors.dim}>
            {entry.resumedNote
              ? `↺ ${entry.resumedNote}`
              : "/login (Mosen Account · DeepSeek Key) · /model · /help"}
          </Text>
        </Box>
      </Box>
    </Box>
  );
}

/** Claude Code-style natural tool row (`● Read(path)` + `⎿` quiet preview). */
export function ToolCallRow(props: {
  tool: ToolCallItem;
  colors: InkColors;
  width: number;
  spinnerFrame?: number;
  nowMs?: number;
}) {
  const { tool, colors, width, spinnerFrame = 0, nowMs = Date.now() } = props;
  const isRunning = tool.status === "running";
  const isError = tool.status === "error";

  const icon = isRunning ? SPINNER_FRAMES[spinnerFrame % SPINNER_FRAMES.length]! : "●";
  const iconColor = isRunning ? colors.accent : isError ? colors.err : colors.ok;

  const durationText = isRunning
    ? `${((nowMs - tool.startedAt) / 1000).toFixed(1)}s`
    : tool.durationMs !== undefined
      ? formatDuration(tool.durationMs)
      : "";

  const rightWidth = (tool.speculative ? 3 : 0) + durationText.length + 3;
  const metaText = tool.meta ? ` · ${tool.meta}` : "";
  const maxLabel = Math.max(20, width - 8 - metaText.length - rightWidth);

  return (
    <Box flexDirection="column" width={width}>
      <Box justifyContent="space-between">
        <Text>
          <Text color={iconColor}>{icon}</Text>{" "}
          <Text color={colors.strong} bold>
            {truncateDisplay(tool.label, maxLabel)}
          </Text>
          {metaText ? <Text color={colors.muted}>{metaText}</Text> : null}
        </Text>
        <Text>
          {tool.speculative && !isError ? <Text color={colors.accent}>⚡ </Text> : null}
          <Text color={colors.muted}>{durationText.padStart(5, " ")}</Text>
        </Text>
      </Box>
      {tool.previewLines && tool.previewLines.length > 0
        ? tool.previewLines.slice(0, 2).map((line, i) => (
            <Text
              key={`peek-${tool.id}-${i}-${line.slice(0, 12)}`}
              color={isError ? colors.err : colors.muted}
            >
              {"  ⎿  "}
              {truncateDisplay(line, Math.max(20, width - 6))}
            </Text>
          ))
        : null}
    </Box>
  );
}

export function TurnFooter(props: { summary: TurnSummaryData; colors: InkColors }) {
  const { summary, colors } = props;
  return (
    <Box marginTop={1}>
      <Text color={colors.dim}>
        {"  "}
        {formatDuration(summary.wallMs)} · {formatTokens(summary.inputTokens)} in /{" "}
        {formatTokens(summary.outputTokens)} out
        {summary.logicalCalls > 0
          ? ` · ${summary.logicalCalls} ${summary.logicalCalls === 1 ? "tool" : "tools"}`
          : ""}
        {summary.speculativeReused > 0 ? (
          <Text color={colors.accent}>
            {" "}
            · ⚡{summary.speculativeReused} early
            {summary.overlapMs > 0 ? ` -${summary.overlapMs}ms` : ""}
          </Text>
        ) : null}
        {summary.retries > 0 ? ` · ${summary.retries} retried` : ""}
        {summary.argumentRepairs > 0 ? ` · ${summary.argumentRepairs} repaired` : ""}
        {summary.savedChars > 0 ? ` · -${formatTokens(summary.savedChars)} chars` : ""}
        {summary.stopReason === "aborted" ? <Text color={colors.warn}> · aborted</Text> : null}
        {summary.stopReason === "thrashing" ? (
          <Text color={colors.warn}> · stopped by loop-guard</Text>
        ) : null}
      </Text>
    </Box>
  );
}

export function MarkdownBlock(props: { text: string; width: number }) {
  const formatted = useMemo(() => renderMarkdownToAnsi(props.text), [props.text]);
  if (!formatted.trim()) return null;
  return (
    <Box flexDirection="column" paddingLeft={2} width={props.width}>
      <Text wrap="wrap">{formatted}</Text>
    </Box>
  );
}

export function HistoryItemView(props: { entry: HistoryEntry; colors: InkColors; width: number }) {
  const { entry, colors, width } = props;

  if (entry.kind === "banner") {
    return <WelcomeCard entry={entry} colors={colors} width={width} />;
  }

  if (entry.kind === "user") {
    const shown = entry.pasteSummary ?? entry.text;
    const lines = shown.split("\n");
    return (
      <Box flexDirection="column" marginTop={1} width={width}>
        {lines.map((line, i) => (
          <Box key={`u-${entry.id}-${i}`}>
            <Text color={colors.accent} bold>
              {i === 0 ? "❯ " : "  "}
            </Text>
            <Text color={colors.strong} bold wrap="wrap">
              {line}
            </Text>
          </Box>
        ))}
      </Box>
    );
  }

  if (entry.kind === "turn") {
    return (
      <Box flexDirection="column" marginTop={1} marginBottom={1} width={width}>
        {entry.tools.length > 0 ? (
          <Box flexDirection="column" marginBottom={entry.assistantText ? 1 : 0}>
            {entry.tools.map((tool) => (
              <ToolCallRow key={tool.id} tool={tool} colors={colors} width={width} />
            ))}
          </Box>
        ) : null}
        {entry.assistantText ? <MarkdownBlock text={entry.assistantText} width={width} /> : null}
        {entry.errorMessage ? (
          <Box paddingLeft={2} marginTop={1}>
            <Text color={colors.err}>✗ {entry.errorMessage}</Text>
          </Box>
        ) : null}
        {entry.summary ? <TurnFooter summary={entry.summary} colors={colors} /> : null}
      </Box>
    );
  }

  if (entry.kind === "notice") {
    const glyph =
      entry.tone === "ok" ? "✓" : entry.tone === "warn" ? "▲" : entry.tone === "err" ? "✗" : "·";
    const color =
      entry.tone === "ok"
        ? colors.ok
        : entry.tone === "warn"
          ? colors.warn
          : entry.tone === "err"
            ? colors.err
            : colors.accent;
    return (
      <Box marginTop={1} width={width}>
        <Text color={color}>{glyph} </Text>
        <Text color={colors.primary}>{entry.text}</Text>
        {entry.detail ? <Text color={colors.muted}> {entry.detail}</Text> : null}
      </Box>
    );
  }

  // Open Claude Code-style hairline section for /help, /metrics, /sessions, /config
  const ruleLine = "─".repeat(Math.max(20, width));
  return (
    <Box flexDirection="column" marginTop={1} marginBottom={1} width={width}>
      <Box justifyContent="space-between">
        <Text color={colors.strong} bold>
          <Text color={colors.accent}>●</Text> {entry.title}
        </Text>
        {entry.subtitle ? <Text color={colors.muted}>{entry.subtitle}</Text> : null}
      </Box>
      <Box flexDirection="column" marginTop={1} paddingLeft={2}>
        {entry.rows.map((row, idx) => (
          <Box key={`card-${row.label}-${idx}`}>
            <Text color={row.accent ? colors.accent : colors.muted}>
              {padEndDisplay(row.label, 18)}
            </Text>
            <Text color={colors.primary} wrap="wrap">
              {row.value}
            </Text>
          </Box>
        ))}
      </Box>
      {entry.footer ? (
        <Box marginTop={1} paddingLeft={2}>
          <Text color={colors.dim}>{entry.footer}</Text>
        </Box>
      ) : null}
      <Text color={colors.border}>{ruleLine}</Text>
    </Box>
  );
}

export function LiveTurnView(props: {
  phase: string;
  phaseStartedAt: number;
  tools: readonly ToolCallItem[];
  streamingText: string;
  queuedPrompts: readonly string[];
  colors: InkColors;
  width: number;
  spinnerFrame: number;
  nowMs: number;
}) {
  const {
    phase,
    phaseStartedAt,
    tools,
    streamingText,
    queuedPrompts,
    colors,
    width,
    spinnerFrame,
    nowMs,
  } = props;

  const elapsed = ((nowMs - phaseStartedAt) / 1000).toFixed(1);
  const spinnerGlyph = SPINNER_FRAMES[spinnerFrame % SPINNER_FRAMES.length]!;
  const hasRunningTool = tools.some((t) => t.status === "running");

  return (
    <Box flexDirection="column" marginTop={1} marginBottom={1} width={width}>
      {tools.length > 0 ? (
        <Box flexDirection="column" marginBottom={streamingText ? 1 : 0}>
          {tools.map((tool) => (
            <ToolCallRow
              key={tool.id}
              tool={tool}
              colors={colors}
              width={width}
              spinnerFrame={spinnerFrame}
              nowMs={nowMs}
            />
          ))}
        </Box>
      ) : null}

      {streamingText ? <MarkdownBlock text={streamingText} width={width} /> : null}

      {!hasRunningTool ? (
        <Box marginTop={streamingText || tools.length > 0 ? 1 : 0}>
          <Text color={colors.accent}>{spinnerGlyph} </Text>
          <Text color={colors.secondary}>{phase}…</Text>
          <Text color={colors.dim}> ({elapsed}s · esc to interrupt)</Text>
        </Box>
      ) : null}

      {queuedPrompts.length > 0 ? (
        <Box marginTop={1}>
          <Text color={colors.warn}>
            ↳ Queued ({queuedPrompts.length}):{" "}
            {truncateDisplay(queuedPrompts[0]!, Math.max(20, width - 22))}
          </Text>
        </Box>
      ) : null}
    </Box>
  );
}

/** Claude Code-style bottom status line with Shift+Tab auto mode badge & Mosen Cobalt Blue accent. */
export function StatusBar(props: {
  modelId: string;
  providerLabel: string;
  thinkingLevel: string;
  permissionMode: "ask" | "auto";
  ctxPct: number;
  isBusy: boolean;
  colors: InkColors;
  width: number;
}) {
  const { modelId, providerLabel, thinkingLevel, permissionMode, ctxPct, isBusy, colors, width } =
    props;
  const shortThink = thinkingLevel === "medium" ? "med" : thinkingLevel;
  const ctxColor = ctxPct >= 90 ? colors.err : ctxPct >= 75 ? colors.warn : colors.muted;

  return (
    <Box justifyContent="space-between" paddingX={1} width={width}>
      <Text>
        {permissionMode === "auto" ? (
          <>
            <Text color={colors.accent} bold>
              ⏵⏵ auto mode on
            </Text>
            <Text color={colors.dim}> (shift+tab to cycle)</Text>
          </>
        ) : (
          <>
            <Text color={colors.muted}>permissions: ask</Text>
            <Text color={colors.dim}> (shift+tab to cycle)</Text>
          </>
        )}
        <Text color={colors.dim}> · </Text>
        <Text color={colors.accentSoft}>◉ {shortThink}</Text>
      </Text>
      <Text>
        {isBusy ? (
          <Text color={colors.muted}>esc to interrupt · type to queue</Text>
        ) : (
          <>
            <Text color={colors.secondary}>{modelId}</Text>
            <Text color={colors.dim}> · </Text>
            <Text color={colors.muted}>{providerLabel}</Text>
            {ctxPct > 0 ? (
              <>
                <Text color={colors.dim}> · </Text>
                <Text color={ctxColor}>ctx {ctxPct}%</Text>
              </>
            ) : null}
          </>
        )}
      </Text>
    </Box>
  );
}
