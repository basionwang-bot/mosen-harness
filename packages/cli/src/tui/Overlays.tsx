import { execFile } from "node:child_process";
import { Box, Text, useInput, usePaste } from "ink";
import { useMemo, useState } from "react";
import type { ResolvedCliConfig } from "../config.js";
import {
  DEFAULT_MOSEN_CLOUD_URL,
  PROVIDER_PRESETS,
  resolveCliConfig,
  saveAccountSession,
  saveProviderProfile,
} from "../config.js";
import type { InkColors } from "../theme.js";
import { computeDiffStats, renderSimpleDiff, truncateDisplay } from "../theme.js";
import type { ActivePickerModal, PendingApproval } from "./types.js";

function openBrowserUrl(url: string): void {
  const cmd =
    process.platform === "darwin" ? "open" : process.platform === "win32" ? "start" : "xdg-open";
  try {
    execFile(cmd, [url], () => {});
  } catch {
    // Ignore if headless.
  }
}

// ---------------------------------------------------------------------------
// Claude Code-style Clean Hairline Approval Diff Panel
// ---------------------------------------------------------------------------

export function ApprovalModal(props: {
  approval: PendingApproval;
  colors: InkColors;
  width: number;
}) {
  const { approval, colors, width } = props;
  const [selected, setSelected] = useState<number>(0);

  const options = [
    { value: "once" as const, hotkey: "y", label: "Yes, allow once" },
    {
      value: "session" as const,
      hotkey: "a",
      label: "Yes, allow all edits & commands this session",
    },
    { value: "deny" as const, hotkey: "n", label: "No, deny" },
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
    if (hot) approval.resolve(hot.value);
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

  const accent = approval.warning ? colors.warn : colors.accent;
  const ruleLine = "─".repeat(Math.max(20, width));

  return (
    <Box flexDirection="column" width={width}>
      <Text color={accent}>{ruleLine}</Text>
      <Box justifyContent="space-between" paddingX={1}>
        <Text color={colors.strong} bold>
          <Text color={accent}>● {approval.verb}</Text>{" "}
          {truncateDisplay(approval.summary, Math.max(24, width - 26))}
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
        <Box paddingX={1} marginTop={1}>
          <Text color={colors.warn} bold>
            ▲ {approval.warning}
          </Text>
        </Box>
      ) : null}

      {diffLines.length > 0 ? (
        <Box flexDirection="column" paddingX={1} marginTop={1}>
          {diffLines.map((line, idx) => (
            <Text key={`diff-${idx}-${line.slice(0, 16)}`} wrap="truncate-end">
              {line}
            </Text>
          ))}
        </Box>
      ) : (
        <Box paddingX={1} marginTop={1}>
          <Text color={colors.secondary}>{truncateDisplay(approval.summary, width - 4)}</Text>
        </Box>
      )}

      <Box flexDirection="column" paddingX={1} marginTop={1} marginBottom={1}>
        {options.map((opt, idx) => {
          const active = idx === selected;
          return (
            <Box key={opt.value}>
              <Text color={active ? colors.accent : colors.dim} bold={active}>
                {active ? "❯ " : "  "}
              </Text>
              <Text color={colors.muted}>[{opt.hotkey}] </Text>
              <Text color={active ? colors.accent : colors.primary} bold={active}>
                {opt.label}
              </Text>
            </Box>
          );
        })}
      </Box>
      <Text color={colors.border}>{ruleLine}</Text>
    </Box>
  );
}

// ---------------------------------------------------------------------------
// Clean Hairline Searchable + Scrollable Picker (/model, /theme, /thinking, /resume)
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
      if (filtered.length > 0) setSelected((s) => (s - 1 + filtered.length) % filtered.length);
      return;
    }
    if (key.downArrow || (!searchable && input === "j")) {
      if (filtered.length > 0) setSelected((s) => (s + 1) % filtered.length);
      return;
    }
    if (key.return) {
      if (filtered.length > 0) modal.onSelect(filtered[safeSelected]!.value);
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

  const ruleLine = "─".repeat(Math.max(20, width));

  return (
    <Box flexDirection="column" width={width}>
      <Text color={colors.accent}>{ruleLine}</Text>
      <Box justifyContent="space-between" paddingX={1}>
        <Text color={colors.strong} bold>
          {modal.title}
        </Text>
        <Text color={colors.muted}>
          {searchable
            ? query
              ? `filter: ${query}`
              : "type to filter · ↑↓ · enter · esc"
            : (modal.subtitle ?? "↑↓ · enter · esc")}
        </Text>
      </Box>

      {scrollOffset > 0 ? (
        <Box paddingX={1}>
          <Text color={colors.dim}> ↑ {scrollOffset} more</Text>
        </Box>
      ) : null}

      <Box flexDirection="column" paddingX={1} marginTop={1}>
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
                    {truncateDisplay(choice.hint, 26)}
                  </Text>
                ) : null}
              </Box>
            );
          })
        )}
      </Box>

      {belowCount > 0 ? (
        <Box paddingX={1}>
          <Text color={colors.dim}> ↓ {belowCount} more</Text>
        </Box>
      ) : null}
      <Text color={colors.border}>{ruleLine}</Text>
    </Box>
  );
}

// ---------------------------------------------------------------------------
// Unified `/login` & First-Run Account / DeepSeek / Multi-Provider BYOK Wizard
// ---------------------------------------------------------------------------

export function LoginModal(props: {
  cwd: string;
  colors: InkColors;
  width: number;
  initialProvider?: string;
  title?: string;
  onComplete: (config: ResolvedCliConfig, notice: string) => void;
  onCancel: () => void;
}) {
  const { cwd, colors, width, initialProvider, onComplete, onCancel } = props;

  const initialIdx = initialProvider
    ? Math.max(
        0,
        PROVIDER_PRESETS.findIndex((p) => p.id === initialProvider),
      )
    : 1; // Default highlight DeepSeek BYOK or Mosen Account cleanly

  const [step, setStep] = useState<
    "provider" | "mosen-method" | "mosen-device" | "baseUrl" | "apiKey" | "model"
  >(
    initialProvider === "mosen-cloud"
      ? "mosen-method"
      : initialProvider && initialProvider !== "openai-compatible"
        ? "apiKey"
        : initialProvider === "openai-compatible"
          ? "baseUrl"
          : "provider",
  );
  const [providerIdx, setProviderIdx] = useState(initialIdx);
  const [mosenMethodIdx, setMosenMethodIdx] = useState(0);
  const [gatewayUrl] = useState(process.env.MOSEN_CLOUD_URL?.trim() || DEFAULT_MOSEN_CLOUD_URL);
  const [deviceStatus, setDeviceStatus] = useState<string>("");
  const [deviceCode, setDeviceCode] = useState<string>("");
  const [verifyUrl, setVerifyUrl] = useState<string>("");
  const [baseUrl, setBaseUrl] = useState("https://api.openai.com/v1");
  const [apiKey, setApiKey] = useState("");
  const [customModel, setCustomModel] = useState("gpt-4o-mini");
  const [errorMsg, setErrorMsg] = useState("");

  const preset = PROVIDER_PRESETS[providerIdx]!;

  const startDeviceLogin = async (targetGateway: string) => {
    const cleanUrl = targetGateway.replace(/\/$/, "");
    setStep("mosen-device");
    setErrorMsg("");
    setDeviceStatus("Contacting Mosen gateway…");
    try {
      const resp = await fetch(`${cleanUrl}/api/v1/cli-auth/device`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ client: "mosen-cli" }),
        signal: AbortSignal.timeout(8000),
      });
      if (!resp.ok) {
        setDeviceStatus(
          `Gateway returned HTTP ${resp.status}. Press Enter to paste a CLI token manually, or Esc to go back.`,
        );
        return;
      }
      const data = (await resp.json()) as {
        deviceCode?: string;
        userCode?: string;
        verificationUri?: string;
        interval?: number;
      };
      if (!data.deviceCode || !data.verificationUri) {
        setDeviceStatus("Gateway did not return a device code. Press Enter to paste a CLI token.");
        return;
      }
      setDeviceCode(data.userCode ?? data.deviceCode.slice(0, 8));
      setVerifyUrl(data.verificationUri);
      setDeviceStatus("Browser opened — approve sign-in to activate Mosen CLI automatically…");
      openBrowserUrl(data.verificationUri);

      const pollMs = Math.max(2000, (data.interval ?? 3) * 1000);
      for (let attempt = 0; attempt < 60; attempt += 1) {
        await new Promise((r) => setTimeout(r, pollMs));
        const poll = await fetch(`${cleanUrl}/api/v1/cli-auth/poll`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ deviceCode: data.deviceCode }),
          signal: AbortSignal.timeout(8000),
        });
        if (!poll.ok) continue;
        const pData = (await poll.json()) as {
          status?: string;
          token?: string;
          email?: string;
          plan?: string;
        };
        if (pData.status === "approved" && pData.token) {
          saveAccountSession(
            {
              gatewayUrl: cleanUrl,
              token: pData.token,
              email: pData.email,
              plan: pData.plan,
            },
            true,
          );
          const resolved = resolveCliConfig(cwd, { provider: "mosen-cloud" });
          if (resolved) {
            onComplete(
              resolved,
              `Signed into Mosen Account (${pData.email ?? pData.plan ?? "Active"})`,
            );
          }
          return;
        }
      }
      setDeviceStatus("Sign-in timed out. Press Enter to paste a CLI token or Esc to retry.");
    } catch {
      setDeviceStatus(
        "Mosen Cloud device login endpoint is not reachable yet. Press Enter to paste a token directly, or Esc to choose DeepSeek BYOK.",
      );
    }
  };

  // Support pasting API keys cleanly via Cmd+V bracketed paste!
  usePaste((pasted) => {
    const clean = pasted.replace(/[\r\n\s]+/g, "");
    if (!clean) return;
    if (step === "apiKey") setApiKey((v) => v + clean);
    else if (step === "baseUrl") setBaseUrl((v) => v + clean);
    else if (step === "model") setCustomModel((v) => v + clean);
  });

  useInput((input, key) => {
    if (key.escape || (key.ctrl && input === "c")) {
      if (step !== "provider" && !initialProvider) {
        setStep("provider");
        setErrorMsg("");
        return;
      }
      onCancel();
      return;
    }

    if (step === "provider") {
      if (key.upArrow || input === "k") {
        setProviderIdx((i) => (i - 1 + PROVIDER_PRESETS.length) % PROVIDER_PRESETS.length);
      } else if (key.downArrow || input === "j") {
        setProviderIdx((i) => (i + 1) % PROVIDER_PRESETS.length);
      } else if (key.return) {
        setErrorMsg("");
        if (preset.id === "mosen-cloud") {
          setStep("mosen-method");
        } else if (preset.id === "openai-compatible") {
          setStep("baseUrl");
        } else {
          setStep("apiKey");
        }
      }
      return;
    }

    if (step === "mosen-method") {
      if (key.upArrow || input === "k") setMosenMethodIdx((i) => (i + 1) % 2);
      else if (key.downArrow || input === "j") setMosenMethodIdx((i) => (i + 1) % 2);
      else if (key.return) {
        if (mosenMethodIdx === 0) {
          void startDeviceLogin(gatewayUrl);
        } else {
          setStep("apiKey");
        }
      }
      return;
    }

    if (step === "mosen-device") {
      if (key.return) {
        setStep("apiKey");
      }
      return;
    }

    const setter = step === "baseUrl" ? setBaseUrl : step === "apiKey" ? setApiKey : setCustomModel;

    if (key.return) {
      if (step === "baseUrl") {
        if (!baseUrl.trim()) {
          setErrorMsg("Please enter a valid Base URL.");
          return;
        }
        setErrorMsg("");
        setStep("apiKey");
        return;
      }

      if (step === "apiKey") {
        const trimmedKey = apiKey.trim();
        if (!trimmedKey) {
          setErrorMsg("Please paste your API key (Cmd+V supported) before pressing Enter.");
          return;
        }
        setErrorMsg("");
        if (preset.id === "mosen-cloud") {
          saveAccountSession({ gatewayUrl, token: trimmedKey, plan: "Mosen Cloud" }, true);
          const resolved = resolveCliConfig(cwd, { provider: "mosen-cloud" });
          if (resolved) {
            onComplete(
              resolved,
              "Connected to Mosen Account (token saved to ~/.mosen/settings.json)",
            );
          }
          return;
        }
        if (preset.id === "openai-compatible") {
          setStep("model");
          return;
        }
        saveProviderProfile(
          preset.id,
          {
            apiKey: trimmedKey,
            ...(preset.defaultBaseUrl ? { baseUrl: preset.defaultBaseUrl } : {}),
            defaultModel: preset.defaultModel,
          },
          true,
        );
        const resolved = resolveCliConfig(cwd, {
          provider: preset.id,
          model: preset.defaultModel,
        });
        if (resolved) {
          onComplete(
            resolved,
            `Connected ${preset.shortTag} (${resolved.modelId}) · saved with 0600 to ~/.mosen/settings.json`,
          );
        }
        return;
      }

      if (step === "model") {
        const modelName = customModel.trim() || preset.defaultModel;
        saveProviderProfile(
          preset.id,
          {
            apiKey: apiKey.trim(),
            baseUrl: baseUrl.trim(),
            defaultModel: modelName,
          },
          true,
        );
        const resolved = resolveCliConfig(cwd, { provider: preset.id, model: modelName });
        if (resolved) {
          onComplete(resolved, `Connected custom endpoint (${modelName})`);
        }
      }
      return;
    }

    if (key.backspace || key.delete) {
      setter((v) => v.slice(0, -1));
      return;
    }

    if (input && !key.ctrl && !key.meta) {
      const cleaned = input.replace(/[\r\n]/g, "");
      if (cleaned) setter((v) => v + cleaned);
    }
  });

  const ruleLine = "─".repeat(Math.max(20, width));

  return (
    <Box flexDirection="column" width={width}>
      <Text color={colors.accent}>{ruleLine}</Text>
      <Box justifyContent="space-between" paddingX={1}>
        <Text color={colors.strong} bold>
          <Text color={colors.accent}>●</Text>{" "}
          {props.title ?? "Connect Account or API Key (/login)"}
        </Text>
        <Text color={colors.muted}>saved 0600 · keeps existing providers</Text>
      </Box>

      <Box flexDirection="column" paddingX={1} marginTop={1} marginBottom={1}>
        {step === "provider" ? (
          <>
            <Text color={colors.secondary}>Choose how to connect (↑↓ · enter · esc):</Text>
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
        ) : step === "mosen-method" ? (
          <>
            <Text color={colors.strong} bold>
              Mosen Subscription Account
            </Text>
            <Text color={colors.muted}>
              Use your Mosen Pro / Max / Ultra unified quota across 39 models without managing API
              keys.
            </Text>
            <Box flexDirection="column" marginTop={1}>
              {[
                { label: "Sign in via Browser (Device Code Flow)", hint: gatewayUrl },
                { label: "Paste Mosen CLI Access Token directly", hint: "manual token" },
              ].map((opt, idx) => (
                <Box key={opt.label} justifyContent="space-between">
                  <Text>
                    <Text color={idx === mosenMethodIdx ? colors.accent : colors.dim}>
                      {idx === mosenMethodIdx ? "❯ " : "  "}
                    </Text>
                    <Text
                      color={idx === mosenMethodIdx ? colors.accent : colors.primary}
                      bold={idx === mosenMethodIdx}
                    >
                      {opt.label}
                    </Text>
                  </Text>
                  <Text color={colors.muted}>{opt.hint}</Text>
                </Box>
              ))}
            </Box>
          </>
        ) : step === "mosen-device" ? (
          <>
            <Text color={colors.strong} bold>
              Mosen Browser Sign-In
            </Text>
            {verifyUrl ? <Text color={colors.accent}> URL: {verifyUrl}</Text> : null}
            {deviceCode ? (
              <Text color={colors.strong} bold>
                {"  Code: "}
                {deviceCode}
              </Text>
            ) : null}
            <Box marginTop={1}>
              <Text color={colors.secondary}>{deviceStatus}</Text>
            </Box>
          </>
        ) : step === "baseUrl" ? (
          <>
            <Text color={colors.secondary}>
              Enter OpenAI-compatible Base URL (Enter to continue):
            </Text>
            <Text color={colors.primary}>
              <Text color={colors.accent}>❯ </Text>
              {baseUrl}
              <Text inverse> </Text>
            </Text>
          </>
        ) : step === "apiKey" ? (
          <>
            <Text color={colors.secondary}>
              Paste your{" "}
              <Text color={colors.accent} bold>
                {preset.label}
              </Text>{" "}
              {preset.id === "mosen-cloud" ? "CLI Access Token" : "API key"} (Cmd+V · Enter to
              save):
            </Text>
            {preset.id === "deepseek" ? (
              <Text color={colors.muted}>
                Get a key at platform.deepseek.com · Unlocks deepseek-chat &amp; deepseek-reasoner
                immediately
              </Text>
            ) : null}
            <Box marginTop={1}>
              <Text color={colors.primary}>
                <Text color={colors.accent}>❯ </Text>
                {apiKey.length > 0
                  ? `${apiKey.slice(0, 4)}${"•".repeat(Math.max(0, apiKey.length - 4))}`
                  : ""}
                <Text inverse> </Text>
              </Text>
            </Box>
          </>
        ) : (
          <>
            <Text color={colors.secondary}>Enter default model ID (Enter to finish):</Text>
            <Text color={colors.primary}>
              <Text color={colors.accent}>❯ </Text>
              {customModel}
              <Text inverse> </Text>
            </Text>
          </>
        )}

        {errorMsg ? (
          <Box marginTop={1}>
            <Text color={colors.err}>✗ {errorMsg}</Text>
          </Box>
        ) : null}
      </Box>
      <Text color={colors.border}>{ruleLine}</Text>
    </Box>
  );
}
