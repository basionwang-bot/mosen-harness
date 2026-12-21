import { Box, Text, useInput } from "ink";
import { useMemo, useState } from "react";
import type { ResolvedCliConfig } from "../config.js";
import { PROVIDER_PRESETS, resolveCliConfig, saveGlobalSettings } from "../config.js";
import type { InkColors } from "../theme.js";
import { computeDiffStats, renderSimpleDiff, truncateDisplay } from "../theme.js";
import type { ActivePickerModal, PendingApproval } from "./types.js";

// ---------------------------------------------------------------------------
// Declarative Approval Diff Modal (Zero scrollback pollution)
// ---------------------------------------------------------------------------

export function ApprovalModal(props: {
  approval: PendingApproval;
  colors: InkColors;
  width: number;
}) {
  const { approval, colors, width } = props;
  const [selected, setSelected] = useState<number>(0);

  const options = [
    { value: "once" as const, hotkey: "y", label: "Allow once" },
    { value: "session" as const, hotkey: "a", label: "Allow all edits & commands in this session" },
    { value: "deny" as const, hotkey: "n", label: "Deny" },
  ];

  useInput((input, key) => {
    if (key.upArrow || input === "k") {
      setSelected((s) => (s - 1 + options.length) % options.length);
      return;
    }
    if (key.downArrow || input === "j") {
      setSelected((s) => (s + 1) % options.length);
      return;
    }
    if (key.return) {
      approval.resolve(options[selected]!.value);
      return;
    }
    if (key.escape || (key.ctrl && input === "c")) {
      approval.resolve("deny");
      return;
    }
    const lower = input.toLowerCase();
    const hot = options.find((o) => o.hotkey === lower);
    if (hot) {
      approval.resolve(hot.value);
    }
  });

  const stats = useMemo(() => {
    if (approval.oldText !== undefined && approval.newText !== undefined) {
      return computeDiffStats(approval.oldText, approval.newText);
    }
    if (approval.newText) {
      return { added: approval.newText.split("\n").length, removed: 0 };
    }
    return undefined;
  }, [approval.oldText, approval.newText]);

  const diffLines = useMemo(() => {
    if (approval.oldText !== undefined && approval.newText !== undefined) {
      return renderSimpleDiff(approval.oldText, approval.newText, 14, 2);
    }
    if (approval.newText) {
      const raw = approval.newText.split("\n");
      const preview = raw.slice(0, 10).map((line, i) => `+ ${String(i + 1).padStart(3)} │ ${line}`);
      if (raw.length > 10) preview.push(`  ··· ${raw.length - 10} more lines`);
      return preview;
    }
    return [];
  }, [approval.oldText, approval.newText]);

  const borderColor = approval.warning ? colors.warn : colors.accent;

  return (
    <Box
      borderStyle="round"
      borderColor={borderColor}
      paddingX={1}
      flexDirection="column"
      width={width}
    >
      <Box justifyContent="space-between">
        <Text color={colors.strong} bold>
          <Text color={borderColor}>{approval.verb}</Text>{" "}
          {truncateDisplay(approval.summary, Math.max(24, width - 24))}
        </Text>
        {stats ? (
          <Text>
            <Text color={colors.ok}>+{stats.added}</Text>{" "}
            <Text color={colors.err}>-{stats.removed}</Text>
          </Text>
        ) : (
          <Text color={colors.muted}>approval required</Text>
        )}
      </Box>

      {approval.warning ? (
        <Box marginTop={1}>
          <Text color={colors.warn} bold>
            ▲ {approval.warning}
          </Text>
        </Box>
      ) : null}

      {diffLines.length > 0 ? (
        <Box flexDirection="column" marginTop={1}>
          {diffLines.map((line, idx) => (
            <Text key={`diff-${idx}-${line.slice(0, 16)}`} wrap="truncate-end">
              {line}
            </Text>
          ))}
        </Box>
      ) : (
        <Box marginTop={1}>
          <Text color={colors.secondary}>{truncateDisplay(approval.summary, width - 6)}</Text>
        </Box>
      )}

      <Box flexDirection="column" marginTop={1}>
        {options.map((opt, idx) => {
          const active = idx === selected;
          return (
            <Box key={opt.value}>
              <Text color={active ? colors.accent : colors.dim} bold={active}>
                {active ? "❯ " : "  "}
              </Text>
              <Text color={colors.muted}>[{opt.hotkey}] </Text>
              <Text
                color={active ? colors.selectedFg : colors.primary}
                backgroundColor={active ? colors.selectedBg : undefined}
                bold={active}
              >
                {active ? ` ${opt.label} ` : opt.label}
              </Text>
            </Box>
          );
        })}
      </Box>
    </Box>
  );
}

// ---------------------------------------------------------------------------
// Scrollable + Type-to-Filter Picker Modal (/model, /theme, /thinking, /resume)
// ---------------------------------------------------------------------------

export function PickerModal(props: {
  modal: ActivePickerModal;
  colors: InkColors;
  width: number;
  maxVisible?: number;
}) {
  const { modal, colors, width, maxVisible = 10 } = props;
  const searchable = modal.searchable ?? modal.choices.length > 8;
  const [query, setQuery] = useState<string>("");
  const [selected, setSelected] = useState<number>(
    Math.max(0, Math.min(modal.choices.length - 1, modal.defaultIndex ?? 0)),
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!searchable || !q) return modal.choices;
    return modal.choices.filter(
      (c) =>
        c.label.toLowerCase().includes(q) ||
        c.value.toLowerCase().includes(q) ||
        (c.hint?.toLowerCase().includes(q) ?? false),
    );
  }, [modal.choices, query, searchable]);

  const safeSelected = filtered.length > 0 ? Math.min(selected, filtered.length - 1) : 0;
  const scrollOffset =
    safeSelected >= maxVisible
      ? Math.min(safeSelected - maxVisible + 1, Math.max(0, filtered.length - maxVisible))
      : 0;
  const visible = filtered.slice(scrollOffset, scrollOffset + maxVisible);
  const belowCount = Math.max(0, filtered.length - (scrollOffset + visible.length));

  useInput((input, key) => {
    if (key.upArrow || (!searchable && input === "k")) {
      if (filtered.length > 0) {
        setSelected((s) => (s - 1 + filtered.length) % filtered.length);
      }
      return;
    }
    if (key.downArrow || (!searchable && input === "j")) {
      if (filtered.length > 0) {
        setSelected((s) => (s + 1) % filtered.length);
      }
      return;
    }
    if (key.return) {
      if (filtered.length > 0) {
        modal.onSelect(filtered[safeSelected]!.value);
      }
      return;
    }
    if (key.escape || (key.ctrl && input === "c")) {
      if (searchable && query.length > 0 && key.escape) {
        setQuery("");
        setSelected(0);
        return;
      }
      modal.onCancel();
      return;
    }
    if (searchable && (key.backspace || key.delete)) {
      if (query.length > 0) {
        setQuery((q) => q.slice(0, -1));
        setSelected(0);
      }
      return;
    }
    if (input && !key.ctrl && !key.meta) {
      if (!searchable) {
        const match = modal.choices.find((c) => c.hotkey?.toLowerCase() === input.toLowerCase());
        if (match) modal.onSelect(match.value);
        return;
      }
      setQuery((q) => q + input);
      setSelected(0);
    }
  });

  return (
    <Box
      borderStyle="round"
      borderColor={colors.accent}
      paddingX={1}
      flexDirection="column"
      width={width}
    >
      <Box justifyContent="space-between">
        <Text color={colors.strong} bold>
          {modal.title}
        </Text>
        <Text color={colors.muted}>
          {searchable
            ? query
              ? `filter: ${query}`
              : "type to filter · ↑↓ · Enter · Esc"
            : (modal.subtitle ?? "↑↓ · Enter · Esc")}
        </Text>
      </Box>

      {scrollOffset > 0 ? <Text color={colors.dim}> ↑ {scrollOffset} more</Text> : null}

      <Box flexDirection="column" marginTop={1}>
        {visible.length === 0 ? (
          <Text color={colors.muted}> No matching items (Backspace to clear filter)</Text>
        ) : (
          visible.map((choice, idx) => {
            const actualIdx = scrollOffset + idx;
            const active = actualIdx === safeSelected;
            const maxLabel = Math.max(20, width - 32);
            return (
              <Box key={choice.value} justifyContent="space-between">
                <Text>
                  <Text color={active ? colors.accent : colors.dim} bold={active}>
                    {active ? "❯ " : "  "}
                  </Text>
                  {choice.hotkey ? <Text color={colors.muted}>[{choice.hotkey}] </Text> : null}
                  <Text
                    color={active ? colors.selectedFg : colors.primary}
                    backgroundColor={active ? colors.selectedBg : undefined}
                    bold={active}
                  >
                    {active
                      ? ` ${truncateDisplay(choice.label, maxLabel)} `
                      : truncateDisplay(choice.label, maxLabel)}
                  </Text>
                </Text>
                {choice.hint ? (
                  <Text color={choice.hint === "current" ? colors.accent : colors.muted}>
                    {truncateDisplay(choice.hint, 24)}
                  </Text>
                ) : null}
              </Box>
            );
          })
        )}
      </Box>

      {belowCount > 0 ? <Text color={colors.dim}> ↓ {belowCount} more</Text> : null}
    </Box>
  );
}

// ---------------------------------------------------------------------------
// Declarative First-Run Setup Wizard
// ---------------------------------------------------------------------------

export function FirstRunSetupModal(props: {
  cwd: string;
  colors: InkColors;
  width: number;
  onComplete: (config: ResolvedCliConfig) => void;
  onCancel: () => void;
}) {
  const { cwd, colors, width, onComplete, onCancel } = props;
  const [step, setStep] = useState<"provider" | "baseUrl" | "apiKey" | "model">("provider");
  const [providerIdx, setProviderIdx] = useState(0);
  const [baseUrl, setBaseUrl] = useState("https://api.openai.com/v1");
  const [apiKey, setApiKey] = useState("");
  const [customModel, setCustomModel] = useState("gpt-4o-mini");

  const preset = PROVIDER_PRESETS[providerIdx]!;

  useInput((input, key) => {
    if (key.escape || (key.ctrl && input === "c")) {
      onCancel();
      return;
    }

    if (step === "provider") {
      if (key.upArrow || input === "k") {
        setProviderIdx((i) => (i - 1 + PROVIDER_PRESETS.length) % PROVIDER_PRESETS.length);
      } else if (key.downArrow || input === "j") {
        setProviderIdx((i) => (i + 1) % PROVIDER_PRESETS.length);
      } else if (key.return) {
        setStep(preset.id === "openai-compatible" ? "baseUrl" : "apiKey");
      }
      return;
    }

    const setter = step === "baseUrl" ? setBaseUrl : step === "apiKey" ? setApiKey : setCustomModel;
    if (key.return) {
      if (step === "baseUrl") {
        setStep("apiKey");
        return;
      }
      if (step === "apiKey") {
        if (!apiKey.trim()) return;
        if (preset.id === "openai-compatible") {
          setStep("model");
          return;
        }
        saveGlobalSettings({
          provider: preset.id,
          model: preset.defaultModel,
          apiKey: apiKey.trim(),
        });
        const resolved = resolveCliConfig(cwd);
        if (resolved) onComplete(resolved);
        return;
      }
      if (step === "model") {
        saveGlobalSettings({
          provider: preset.id,
          model: customModel.trim() || preset.defaultModel,
          apiKey: apiKey.trim(),
          baseUrl: baseUrl.trim(),
        });
        const resolved = resolveCliConfig(cwd);
        if (resolved) onComplete(resolved);
      }
      return;
    }

    if (key.backspace || key.delete) {
      setter((v) => v.slice(0, -1));
      return;
    }

    if (input && !key.ctrl && !key.meta) {
      setter((v) => v + input);
    }
  });

  return (
    <Box
      borderStyle="round"
      borderColor={colors.accent}
      paddingX={2}
      paddingY={1}
      flexDirection="column"
      width={width}
    >
      <Text color={colors.strong} bold>
        <Text color={colors.accent}>✦</Text> Mosen Code — First-Run Setup
      </Text>
      <Text color={colors.muted}>
        Credentials are saved with 0600 permissions to ~/.mosen/settings.json
      </Text>

      <Box marginTop={1} flexDirection="column">
        {step === "provider" ? (
          <>
            <Text color={colors.secondary}>Select model provider (↑↓ · Enter · Esc):</Text>
            <Box flexDirection="column" marginTop={1}>
              {PROVIDER_PRESETS.map((p, idx) => {
                const active = idx === providerIdx;
                return (
                  <Box key={p.id} justifyContent="space-between">
                    <Text>
                      <Text color={active ? colors.accent : colors.dim}>
                        {active ? "❯ " : "  "}
                      </Text>
                      <Text
                        color={active ? colors.selectedFg : colors.primary}
                        backgroundColor={active ? colors.selectedBg : undefined}
                        bold={active}
                      >
                        {active ? ` ${p.label} ` : p.label}
                      </Text>
                    </Text>
                    <Text color={colors.muted}>{p.defaultModel}</Text>
                  </Box>
                );
              })}
            </Box>
          </>
        ) : step === "baseUrl" ? (
          <>
            <Text color={colors.secondary}>
              Enter OpenAI-compatible Base URL (Enter to continue):
            </Text>
            <Text color={colors.primary}>❯ {baseUrl}█</Text>
          </>
        ) : step === "apiKey" ? (
          <>
            <Text color={colors.secondary}>Paste your {preset.label} API key (Enter to save):</Text>
            <Text color={colors.primary}>❯ {"•".repeat(apiKey.length)}█</Text>
          </>
        ) : (
          <>
            <Text color={colors.secondary}>Enter default model ID (Enter to finish):</Text>
            <Text color={colors.primary}>❯ {customModel}█</Text>
          </>
        )}
      </Box>
    </Box>
  );
}
