import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import type { Api, Model, Models } from "@earendil-works/pi-ai";
import { builtinModels } from "@earendil-works/pi-ai/providers/all";
import type { LoopThinkingLevel } from "@mosen/harness";
import type { ThemeMode } from "./theme.js";

export type CliProviderPreset =
  | "deepseek"
  | "anthropic"
  | "openai"
  | "openrouter"
  | "google"
  | "openai-compatible";

export interface CustomModelOption {
  id: string;
  label?: string;
  description?: string;
  reasoning?: boolean;
  contextWindow?: number;
  maxTokens?: number;
}

export interface MosenCliSettings {
  provider?: string;
  model?: string;
  apiKey?: string;
  baseUrl?: string;
  reasoning?: boolean;
  contextWindow?: number;
  maxTokens?: number;
  thinkingLevel?: LoopThinkingLevel;
  permissionMode?: "ask" | "auto";
  theme?: ThemeMode;
  /** Optional curated model list displayed in `/model`. */
  models?: CustomModelOption[];
  /** Claude Code-compatible `env` block inside settings.json. */
  env?: Record<string, string>;
}

export interface ResolvedCliConfig {
  provider: string;
  modelId: string;
  apiKey: string;
  baseUrl?: string;
  thinkingLevel: LoopThinkingLevel;
  permissionMode: "ask" | "auto";
  theme: ThemeMode;
  configuredModels: CustomModelOption[];
  models: Models;
  model: Model<Api>;
  source: string;
}

export interface ProviderPresetInfo {
  id: CliProviderPreset;
  label: string;
  defaultModel: string;
  envKeys: readonly string[];
  baseUrlEnv?: string;
  modelEnv?: string;
  defaultBaseUrl?: string;
  sampleModels: readonly string[];
}

export const PROVIDER_PRESETS: readonly ProviderPresetInfo[] = [
  {
    id: "deepseek",
    label: "DeepSeek",
    defaultModel: "deepseek-flash",
    envKeys: ["DEEPSEEK_API_KEY"],
    baseUrlEnv: "DEEPSEEK_BASE_URL",
    modelEnv: "DEEPSEEK_MODEL",
    defaultBaseUrl: "https://api.deepseek.com",
    sampleModels: ["deepseek-flash", "deepseek-v4-pro"],
  },
  {
    id: "anthropic",
    label: "Anthropic (Claude)",
    defaultModel: "claude-sonnet-4-5",
    envKeys: ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"],
    baseUrlEnv: "ANTHROPIC_BASE_URL",
    modelEnv: "ANTHROPIC_MODEL",
    sampleModels: ["claude-sonnet-4-5", "claude-haiku-4-5", "claude-opus-4-5"],
  },
  {
    id: "openai",
    label: "OpenAI",
    defaultModel: "gpt-4.1",
    envKeys: ["OPENAI_API_KEY"],
    baseUrlEnv: "OPENAI_BASE_URL",
    modelEnv: "OPENAI_MODEL",
    sampleModels: ["gpt-4.1", "gpt-4.1-mini", "gpt-4o"],
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    defaultModel: "anthropic/claude-sonnet-4.5",
    envKeys: ["OPENROUTER_API_KEY"],
    modelEnv: "OPENROUTER_MODEL",
    sampleModels: [
      "anthropic/claude-sonnet-4.5",
      "deepseek/deepseek-chat",
      "openai/gpt-4.1",
      "google/gemini-2.5-pro",
    ],
  },
  {
    id: "google",
    label: "Google Gemini",
    defaultModel: "gemini-2.5-flash",
    envKeys: ["GEMINI_API_KEY", "GOOGLE_API_KEY"],
    modelEnv: "GEMINI_MODEL",
    sampleModels: ["gemini-2.5-flash", "gemini-2.5-pro"],
  },
  {
    id: "openai-compatible",
    label: "Custom OpenAI-Compatible Endpoint",
    defaultModel: "gpt-4o-mini",
    envKeys: ["MOSEN_API_KEY"],
    baseUrlEnv: "MOSEN_BASE_URL",
    modelEnv: "MOSEN_MODEL",
    sampleModels: ["custom-model"],
  },
];

export function mosenHomeDir(): string {
  return process.env.MOSEN_HOME?.trim() || path.join(homedir(), ".mosen");
}

export function globalSettingsPath(): string {
  return path.join(mosenHomeDir(), "settings.json");
}

function readJsonFile(filePath: string): MosenCliSettings {
  if (!existsSync(filePath)) return {};
  try {
    const raw = JSON.parse(readFileSync(filePath, "utf8"));
    return raw && typeof raw === "object" ? (raw as MosenCliSettings) : {};
  } catch {
    return {};
  }
}

export function loadMergedSettings(cwd: string): MosenCliSettings {
  const globalCfg = readJsonFile(globalSettingsPath());
  const projectCfg = readJsonFile(path.join(cwd, ".mosen", "settings.json"));
  const localCfg = readJsonFile(path.join(cwd, ".mosen", "settings.local.json"));
  return {
    ...globalCfg,
    ...projectCfg,
    ...localCfg,
    env: {
      ...(globalCfg.env ?? {}),
      ...(projectCfg.env ?? {}),
      ...(localCfg.env ?? {}),
    },
  };
}

export function saveGlobalSettings(patch: Partial<MosenCliSettings>): string {
  const dir = mosenHomeDir();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const filePath = globalSettingsPath();
  const existing = readJsonFile(filePath);
  const next: MosenCliSettings = {
    ...existing,
    ...patch,
    ...(patch.env ? { env: { ...(existing.env ?? {}), ...patch.env } } : {}),
  };
  writeFileSync(filePath, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
  try {
    chmodSync(filePath, 0o600);
  } catch {
    // Ignore on filesystems that don't support POSIX modes.
  }
  return filePath;
}

/** Load project instructions from MOSEN.md, AGENTS.md, or CLAUDE.md (just like Claude Code). */
export function loadProjectInstructions(cwd: string): { filename?: string; content: string } {
  for (const name of ["MOSEN.md", "AGENTS.md", "CLAUDE.md"]) {
    const full = path.join(cwd, name);
    if (!existsSync(full)) continue;
    try {
      const text = readFileSync(full, "utf8").trim();
      if (text) {
        return {
          filename: name,
          content: text.length > 12_000 ? `${text.slice(0, 12_000)}\n...(truncated)` : text,
        };
      }
    } catch {
      // Continue trying next filename.
    }
  }
  return { content: "" };
}

function buildModelObject(
  models: Models,
  provider: string,
  modelId: string,
  options: {
    baseUrl?: string;
    reasoning?: boolean;
    contextWindow?: number;
    maxTokens?: number;
  } = {},
): Model<Api> {
  const normalizedProvider = provider === "gemini" ? "google" : provider;
  const builtin = models.getModel(normalizedProvider, modelId);
  if (builtin) {
    return {
      ...builtin,
      ...(options.baseUrl ? { baseUrl: options.baseUrl } : {}),
      ...(options.reasoning !== undefined ? { reasoning: options.reasoning } : {}),
      ...(options.contextWindow !== undefined ? { contextWindow: options.contextWindow } : {}),
      ...(options.maxTokens !== undefined ? { maxTokens: options.maxTokens } : {}),
    };
  }

  // Fallback to first matching sibling from provider catalog or generic OpenAI-completions model
  const providerList = models.getModels(normalizedProvider);
  if (providerList.length > 0) {
    const sibling = providerList[0]!;
    return {
      ...sibling,
      id: modelId,
      name: modelId,
      ...(options.baseUrl ? { baseUrl: options.baseUrl } : {}),
      ...(options.reasoning !== undefined ? { reasoning: options.reasoning } : {}),
      ...(options.contextWindow !== undefined ? { contextWindow: options.contextWindow } : {}),
      ...(options.maxTokens !== undefined ? { maxTokens: options.maxTokens } : {}),
    };
  }

  return {
    id: modelId,
    name: modelId,
    api: normalizedProvider === "anthropic" ? "anthropic-messages" : "openai-completions",
    provider: normalizedProvider,
    baseUrl: options.baseUrl || "https://api.openai.com/v1",
    reasoning: options.reasoning ?? false,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: options.contextWindow ?? 128_000,
    maxTokens: options.maxTokens ?? 16_384,
  };
}

export interface CliConfigOverrides {
  provider?: string;
  model?: string;
  baseUrl?: string;
  apiKey?: string;
  thinkingLevel?: LoopThinkingLevel;
  permissionMode?: "ask" | "auto";
  theme?: ThemeMode;
}

function parseProviderAndModel(
  rawModel?: string,
  explicitProvider?: string,
): {
  provider?: string;
  modelId?: string;
} {
  if (!rawModel) return { provider: explicitProvider };
  if (!explicitProvider && rawModel.includes("/")) {
    const idx = rawModel.indexOf("/");
    const head = rawModel.slice(0, idx);
    const tail = rawModel.slice(idx + 1);
    const known = new Set([
      "deepseek",
      "anthropic",
      "openai",
      "openrouter",
      "google",
      "gemini",
      "openai-compatible",
    ]);
    if (known.has(head) && tail) {
      return { provider: head === "gemini" ? "google" : head, modelId: tail };
    }
  }
  return { provider: explicitProvider, modelId: rawModel };
}

/**
 * Resolves active provider, model, API key, and thinking level using layered precedence:
 * CLI flags > MOSEN_* env vars > explicit ~/.mosen/settings.json (when no different provider
 * was requested via CLI/MOSEN_PROVIDER) > standard Claude Code / multi-provider env vars.
 */
export function resolveCliConfig(
  cwd: string,
  overrides: CliConfigOverrides = {},
  env: NodeJS.ProcessEnv = process.env,
): ResolvedCliConfig | undefined {
  const settings = loadMergedSettings(cwd);
  const mergedEnv: Record<string, string | undefined> = {
    ...(settings.env ?? {}),
    ...env,
  };

  const explicitProviderOverride = overrides.provider ?? mergedEnv.MOSEN_PROVIDER;
  const parsed = parseProviderAndModel(
    overrides.model ?? mergedEnv.MOSEN_MODEL,
    explicitProviderOverride,
  );

  const settingsMatchesRequestedProvider =
    Boolean(settings.apiKey?.trim()) &&
    (!parsed.provider || !settings.provider || parsed.provider === settings.provider);

  let provider = parsed.provider ?? settings.provider;
  let modelId = parsed.modelId;
  let apiKey = overrides.apiKey ?? mergedEnv.MOSEN_API_KEY;
  let baseUrl = overrides.baseUrl ?? mergedEnv.MOSEN_BASE_URL;
  let source = "cli";

  // Prefer explicit ~/.mosen/settings.json credentials/endpoint when not overridden by CLI or MOSEN_* env
  if (!apiKey && settingsMatchesRequestedProvider) {
    apiKey = settings.apiKey!.trim();
    baseUrl = baseUrl ?? settings.baseUrl;
    source = "~/.mosen/settings.json";
  }

  // Otherwise auto-detect from standard Claude Code / multi-provider env vars
  if (!apiKey) {
    if (provider) {
      const preset = PROVIDER_PRESETS.find((p) => p.id === provider);
      if (preset) {
        for (const k of preset.envKeys) {
          if (mergedEnv[k]?.trim()) {
            apiKey = mergedEnv[k]!.trim();
            source = `env:${k}`;
            break;
          }
        }
        if (!baseUrl && preset.baseUrlEnv && mergedEnv[preset.baseUrlEnv]?.trim()) {
          baseUrl = mergedEnv[preset.baseUrlEnv]!.trim();
        }
        if (!modelId && preset.modelEnv && mergedEnv[preset.modelEnv]?.trim()) {
          modelId = mergedEnv[preset.modelEnv]!.trim();
        }
      }
    } else {
      const scanOrder: CliProviderPreset[] = [
        "anthropic",
        "deepseek",
        "openrouter",
        "openai",
        "google",
      ];
      for (const id of scanOrder) {
        const preset = PROVIDER_PRESETS.find((p) => p.id === id)!;
        const foundKey = preset.envKeys.find((k) => Boolean(mergedEnv[k]?.trim()));
        if (foundKey) {
          provider = id;
          apiKey = mergedEnv[foundKey]!.trim();
          source = `env:${foundKey}`;
          if (!baseUrl && preset.baseUrlEnv && mergedEnv[preset.baseUrlEnv]?.trim()) {
            baseUrl = mergedEnv[preset.baseUrlEnv]!.trim();
          }
          if (!modelId && preset.modelEnv && mergedEnv[preset.modelEnv]?.trim()) {
            modelId = mergedEnv[preset.modelEnv]!.trim();
          }
          if (!modelId && id === "anthropic" && mergedEnv.ANTHROPIC_DEFAULT_SONNET_MODEL?.trim()) {
            modelId = mergedEnv.ANTHROPIC_DEFAULT_SONNET_MODEL.trim();
          }
          break;
        }
      }
    }
  }

  if (!apiKey) {
    return undefined;
  }

  provider = provider || (baseUrl ? "openai-compatible" : "deepseek");
  const preset = PROVIDER_PRESETS.find((p) => p.id === provider);
  const configuredModels = settingsMatchesRequestedProvider ? (settings.models ?? []) : [];
  modelId =
    modelId ||
    (settingsMatchesRequestedProvider ? settings.model : undefined) ||
    preset?.defaultModel ||
    "deepseek-flash";

  const customEntry = configuredModels.find((entry) => entry.id === modelId);
  const models = builtinModels();
  const model = buildModelObject(models, provider, modelId, {
    baseUrl,
    reasoning:
      customEntry?.reasoning ?? (settingsMatchesRequestedProvider ? settings.reasoning : undefined),
    contextWindow:
      customEntry?.contextWindow ??
      (settingsMatchesRequestedProvider ? settings.contextWindow : undefined),
    maxTokens:
      customEntry?.maxTokens ?? (settingsMatchesRequestedProvider ? settings.maxTokens : undefined),
  });
  const thinkingRaw =
    overrides.thinkingLevel ??
    (mergedEnv.MOSEN_THINKING as LoopThinkingLevel | undefined) ??
    settings.thinkingLevel ??
    (model.reasoning ? "medium" : "off");

  const validThinking = new Set<LoopThinkingLevel>([
    "off",
    "minimal",
    "low",
    "medium",
    "high",
    "xhigh",
  ]);
  const thinkingLevel: LoopThinkingLevel = validThinking.has(thinkingRaw)
    ? model.reasoning
      ? thinkingRaw
      : "off"
    : "off";

  const rawTheme =
    overrides.theme ?? (mergedEnv.MOSEN_THEME as ThemeMode | undefined) ?? settings.theme;
  const theme: ThemeMode =
    rawTheme === "dark" || rawTheme === "light" || rawTheme === "auto" ? rawTheme : "auto";

  return {
    provider,
    modelId,
    apiKey,
    ...(baseUrl ? { baseUrl } : {}),
    thinkingLevel,
    permissionMode: overrides.permissionMode ?? settings.permissionMode ?? "ask",
    theme,
    configuredModels,
    models,
    model,
    source,
  };
}

export function listPresetModelsForProvider(models: Models, provider: string): string[] {
  const norm = provider === "gemini" ? "google" : provider;
  const builtin = models.getModels(norm).map((m) => m.id);
  if (builtin.length > 0) return builtin;
  const preset = PROVIDER_PRESETS.find((p) => p.id === provider);
  return preset ? [...preset.sampleModels] : [];
}
