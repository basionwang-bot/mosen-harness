import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import type { Api, Model, Models } from "@earendil-works/pi-ai";
import { builtinModels } from "@earendil-works/pi-ai/providers/all";
import type { LoopThinkingLevel } from "@mosen/harness";
import type { ThemeMode } from "./theme.js";

export type CliProviderPreset =
  | "mosen-cloud"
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
  provider?: string;
  reasoning?: boolean;
  contextWindow?: number;
  maxTokens?: number;
}

export interface ProviderProfile {
  apiKey: string;
  baseUrl?: string;
  defaultModel?: string;
  models?: CustomModelOption[];
}

export interface MosenAccountSession {
  gatewayUrl: string;
  token: string;
  email?: string;
  plan?: string;
  expiresAt?: string;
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
  /** Multi-provider saved API keys so users can switch freely between DeepSeek, OpenRouter, etc. */
  providers?: Record<string, ProviderProfile>;
  /** Signed-in Mosen subscription account session (zero BYOK key required). */
  account?: MosenAccountSession;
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
  savedProviders: string[];
  account?: { email?: string; plan?: string; gatewayUrl: string };
  models: Models;
  model: Model<Api>;
  source: string;
}

export interface ProviderPresetInfo {
  id: CliProviderPreset;
  label: string;
  shortTag: string;
  defaultModel: string;
  envKeys: readonly string[];
  baseUrlEnv?: string;
  modelEnv?: string;
  defaultBaseUrl?: string;
  sampleModels: readonly string[];
}

export const DEFAULT_MOSEN_CLOUD_URL = "https://app.mosen.ai";

export const PROVIDER_PRESETS: readonly ProviderPresetInfo[] = [
  {
    id: "mosen-cloud",
    label: "Mosen Account (Subscription · 39 Models)",
    shortTag: "Mosen",
    defaultModel: "claude-sonnet-4-5",
    envKeys: ["MOSEN_CLOUD_TOKEN"],
    baseUrlEnv: "MOSEN_CLOUD_URL",
    defaultBaseUrl: DEFAULT_MOSEN_CLOUD_URL,
    sampleModels: [
      "claude-sonnet-4-5",
      "deepseek-chat",
      "deepseek-reasoner",
      "gpt-5.4",
      "gemini-2.5-pro",
    ],
  },
  {
    id: "deepseek",
    label: "DeepSeek API (BYOK · 官方直连)",
    shortTag: "DeepSeek",
    defaultModel: "deepseek-chat",
    envKeys: ["DEEPSEEK_API_KEY"],
    baseUrlEnv: "DEEPSEEK_BASE_URL",
    modelEnv: "DEEPSEEK_MODEL",
    defaultBaseUrl: "https://api.deepseek.com/v1",
    sampleModels: ["deepseek-chat", "deepseek-reasoner", "deepseek-flash", "deepseek-v4-pro"],
  },
  {
    id: "anthropic",
    label: "Anthropic (Claude · BYOK)",
    shortTag: "Anthropic",
    defaultModel: "claude-sonnet-4-5",
    envKeys: ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"],
    baseUrlEnv: "ANTHROPIC_BASE_URL",
    modelEnv: "ANTHROPIC_MODEL",
    sampleModels: ["claude-sonnet-4-5", "claude-haiku-4-5", "claude-opus-4-5"],
  },
  {
    id: "openrouter",
    label: "OpenRouter (Multi-Model · BYOK)",
    shortTag: "OpenRouter",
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
    id: "openai",
    label: "OpenAI (BYOK)",
    shortTag: "OpenAI",
    defaultModel: "gpt-4.1",
    envKeys: ["OPENAI_API_KEY"],
    baseUrlEnv: "OPENAI_BASE_URL",
    modelEnv: "OPENAI_MODEL",
    sampleModels: ["gpt-4.1", "gpt-4.1-mini", "gpt-4o"],
  },
  {
    id: "google",
    label: "Google Gemini (BYOK)",
    shortTag: "Gemini",
    defaultModel: "gemini-2.5-flash",
    envKeys: ["GEMINI_API_KEY", "GOOGLE_API_KEY"],
    modelEnv: "GEMINI_MODEL",
    sampleModels: ["gemini-2.5-flash", "gemini-2.5-pro"],
  },
  {
    id: "openai-compatible",
    label: "Custom OpenAI-Compatible Endpoint",
    shortTag: "Custom",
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
    providers: {
      ...(globalCfg.providers ?? {}),
      ...(projectCfg.providers ?? {}),
      ...(localCfg.providers ?? {}),
    },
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
    ...(patch.providers
      ? { providers: { ...(existing.providers ?? {}), ...patch.providers } }
      : {}),
    ...(patch.env ? { env: { ...(existing.env ?? {}), ...patch.env } } : {}),
  };
  writeFileSync(filePath, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
  try {
    chmodSync(filePath, 0o600);
  } catch {
    // Ignore on filesystems without POSIX modes.
  }
  return filePath;
}

/**
 * Save a provider API key into `~/.mosen/settings.json`'s multi-provider registry
 * WITHOUT clobbering existing providers (e.g. adding DeepSeek keeps existing Anthropic/proxy intact!).
 */
export function saveProviderProfile(
  provider: string,
  profile: ProviderProfile,
  activate = true,
): string {
  const existing = readJsonFile(globalSettingsPath());
  const nextProviders: Record<string, ProviderProfile> = { ...(existing.providers ?? {}) };

  // Migrate legacy top-level provider credentials into `providers` before switching active provider
  if (existing.provider && existing.apiKey && !nextProviders[existing.provider]) {
    nextProviders[existing.provider] = {
      apiKey: existing.apiKey,
      ...(existing.baseUrl ? { baseUrl: existing.baseUrl } : {}),
      ...(existing.model ? { defaultModel: existing.model } : {}),
      ...(existing.models ? { models: existing.models } : {}),
    };
  }

  nextProviders[provider] = profile;

  return saveGlobalSettings({
    providers: nextProviders,
    ...(activate
      ? {
          provider,
          model:
            profile.defaultModel ?? PROVIDER_PRESETS.find((p) => p.id === provider)?.defaultModel,
          apiKey: profile.apiKey,
          baseUrl: profile.baseUrl,
        }
      : {}),
  });
}

export function saveAccountSession(account: MosenAccountSession, activate = true): string {
  const existing = readJsonFile(globalSettingsPath());
  const nextProviders: Record<string, ProviderProfile> = { ...(existing.providers ?? {}) };
  if (existing.provider && existing.apiKey && !nextProviders[existing.provider]) {
    nextProviders[existing.provider] = {
      apiKey: existing.apiKey,
      ...(existing.baseUrl ? { baseUrl: existing.baseUrl } : {}),
      ...(existing.model ? { defaultModel: existing.model } : {}),
      ...(existing.models ? { models: existing.models } : {}),
    };
  }
  return saveGlobalSettings({
    providers: nextProviders,
    account,
    ...(activate
      ? {
          provider: "mosen-cloud",
          model: "claude-sonnet-4-5",
          apiKey: account.token,
          baseUrl: `${account.gatewayUrl.replace(/\/$/, "")}/api/v1/cli/v1`,
        }
      : {}),
  });
}

export function clearAccountSession(): string {
  const dir = mosenHomeDir();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const filePath = globalSettingsPath();
  const existing = readJsonFile(filePath);
  const { account: _removed, ...rest } = existing;
  if (rest.provider === "mosen-cloud") {
    const fallbackProvider = Object.keys(rest.providers ?? {})[0];
    if (fallbackProvider && rest.providers?.[fallbackProvider]) {
      const fp = rest.providers[fallbackProvider]!;
      rest.provider = fallbackProvider;
      rest.apiKey = fp.apiKey;
      rest.baseUrl = fp.baseUrl;
      rest.model = fp.defaultModel;
    } else {
      delete rest.provider;
      delete rest.apiKey;
      delete rest.baseUrl;
      delete rest.model;
    }
  }
  writeFileSync(filePath, `${JSON.stringify(rest, null, 2)}\n`, { mode: 0o600 });
  return filePath;
}

/** Load project instructions from MOSEN.md, AGENTS.md, or CLAUDE.md. */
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
  if (normalizedProvider === "mosen-cloud") {
    const gateway = (options.baseUrl || `${DEFAULT_MOSEN_CLOUD_URL}/api/v1/cli/v1`).replace(
      /\/$/,
      "",
    );
    return {
      id: modelId,
      name: modelId,
      api: "openai-completions",
      provider: "mosen-cloud",
      baseUrl: gateway,
      reasoning: options.reasoning ?? true,
      input: ["text"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: options.contextWindow ?? 200_000,
      maxTokens: options.maxTokens ?? 16_384,
    };
  }

  // DeepSeek official API handles both deepseek-chat / deepseek-reasoner and deepseek-flash / v4-pro cleanly
  if (normalizedProvider === "deepseek") {
    const builtin = models.getModel("deepseek", modelId);
    if (builtin) {
      return {
        ...builtin,
        ...(options.baseUrl ? { baseUrl: options.baseUrl } : {}),
        ...(options.reasoning !== undefined ? { reasoning: options.reasoning } : {}),
        ...(options.contextWindow !== undefined ? { contextWindow: options.contextWindow } : {}),
        ...(options.maxTokens !== undefined ? { maxTokens: options.maxTokens } : {}),
      };
    }
    return {
      id: modelId,
      name: modelId,
      api: "openai-completions",
      provider: "deepseek",
      baseUrl: options.baseUrl || "https://api.deepseek.com/v1",
      reasoning: options.reasoning ?? modelId.includes("reasoner"),
      input: ["text"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: options.contextWindow ?? 128_000,
      maxTokens: options.maxTokens ?? 8_192,
    };
  }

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

const KNOWN_PROVIDERS = new Set([
  "mosen-cloud",
  "deepseek",
  "anthropic",
  "openai",
  "openrouter",
  "google",
  "gemini",
  "openai-compatible",
]);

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
    if (KNOWN_PROVIDERS.has(head) && tail) {
      return { provider: head === "gemini" ? "google" : head, modelId: tail };
    }
  }
  return { provider: explicitProvider, modelId: rawModel };
}

/**
 * Resolves active provider, model, API key, and thinking level across:
 * CLI flags > MOSEN_* env vars > saved multi-provider profiles & Mosen Account in ~/.mosen/settings.json
 * > standard Claude Code / DeepSeek / OpenAI / OpenRouter / Gemini env vars.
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

  const savedProvidersSet = new Set<string>(Object.keys(settings.providers ?? {}));
  if (settings.provider && settings.apiKey) savedProvidersSet.add(settings.provider);
  if (settings.account?.token) savedProvidersSet.add("mosen-cloud");

  let provider = parsed.provider ?? settings.provider;
  let modelId = parsed.modelId;
  let apiKey = overrides.apiKey ?? mergedEnv.MOSEN_API_KEY;
  let baseUrl = overrides.baseUrl ?? mergedEnv.MOSEN_BASE_URL;
  let source = "cli";

  // 1. Check signed-in Mosen Cloud account when requested or active
  if (!apiKey && provider === "mosen-cloud" && settings.account?.token) {
    apiKey = settings.account.token;
    baseUrl = baseUrl ?? `${settings.account.gatewayUrl.replace(/\/$/, "")}/api/v1/cli/v1`;
    source = `Mosen Account (${settings.account.email ?? settings.account.plan ?? "signed in"})`;
  }

  // 2. Check multi-provider profile map in ~/.mosen/settings.json
  const providerProfile = provider ? settings.providers?.[provider] : undefined;
  if (!apiKey && providerProfile?.apiKey?.trim()) {
    apiKey = providerProfile.apiKey.trim();
    baseUrl = baseUrl ?? providerProfile.baseUrl;
    modelId = modelId ?? providerProfile.defaultModel;
    source = `~/.mosen/settings.json (${provider})`;
  }

  // 3. Check legacy top-level settings.json credentials when matching active/requested provider
  const settingsMatchesRequestedProvider =
    Boolean(settings.apiKey?.trim()) &&
    (!provider || !settings.provider || provider === settings.provider);
  if (!apiKey && settingsMatchesRequestedProvider) {
    apiKey = settings.apiKey!.trim();
    baseUrl = baseUrl ?? settings.baseUrl;
    source = "~/.mosen/settings.json";
  }

  // 4. Fallback to standard environment variables (DEEPSEEK_API_KEY, ANTHROPIC_API_KEY, etc.)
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
        "mosen-cloud",
        "deepseek",
        "anthropic",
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

  // Build unified model catalog across ALL saved providers + active provider!
  const unifiedModels: CustomModelOption[] = [];
  const seen = new Set<string>();
  const addOption = (opt: CustomModelOption) => {
    const key = `${opt.provider ?? provider}::${opt.id}`;
    if (seen.has(key)) return;
    seen.add(key);
    unifiedModels.push(opt);
  };

  if (settingsMatchesRequestedProvider && settings.models) {
    for (const m of settings.models) {
      addOption({ ...m, provider: m.provider ?? settings.provider ?? provider });
    }
  }
  if (providerProfile?.models) {
    for (const m of providerProfile.models) {
      addOption({ ...m, provider });
    }
  }
  // Include all other saved providers (e.g. DeepSeek + Mosen Account + Anthropic) in `/model`!
  for (const [provId, prof] of Object.entries(settings.providers ?? {})) {
    const pInfo = PROVIDER_PRESETS.find((p) => p.id === provId);
    if (prof.models && prof.models.length > 0) {
      for (const m of prof.models) addOption({ ...m, provider: provId });
    } else if (pInfo) {
      for (const mid of pInfo.sampleModels) {
        addOption({ id: mid, label: mid, description: pInfo.shortTag, provider: provId });
      }
    }
  }
  if (settings.account?.token) {
    const mc = PROVIDER_PRESETS.find((p) => p.id === "mosen-cloud")!;
    for (const mid of mc.sampleModels) {
      addOption({ id: mid, label: mid, description: "Mosen Cloud", provider: "mosen-cloud" });
    }
  }
  // Also surface env-configured DeepSeek models if DEEPSEEK_API_KEY is present in env
  if (mergedEnv.DEEPSEEK_API_KEY?.trim()) {
    savedProvidersSet.add("deepseek");
    const ds = PROVIDER_PRESETS.find((p) => p.id === "deepseek")!;
    for (const mid of ds.sampleModels) {
      addOption({ id: mid, label: mid, description: "DeepSeek", provider: "deepseek" });
    }
  }

  modelId =
    modelId ||
    providerProfile?.defaultModel ||
    (settingsMatchesRequestedProvider ? settings.model : undefined) ||
    preset?.defaultModel ||
    "deepseek-chat";

  const customEntry = unifiedModels.find(
    (entry) => entry.id === modelId && (!entry.provider || entry.provider === provider),
  );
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
    configuredModels: unifiedModels,
    savedProviders: [...savedProvidersSet],
    ...(settings.account?.token
      ? {
          account: {
            email: settings.account.email,
            plan: settings.account.plan,
            gatewayUrl: settings.account.gatewayUrl,
          },
        }
      : {}),
    models,
    model,
    source,
  };
}

export function listPresetModelsForProvider(models: Models, provider: string): string[] {
  const norm = provider === "gemini" ? "google" : provider;
  const preset = PROVIDER_PRESETS.find((p) => p.id === provider);
  if (provider === "deepseek" || provider === "mosen-cloud") {
    return preset ? [...preset.sampleModels] : [];
  }
  const builtin = models.getModels(norm).map((m) => m.id);
  if (builtin.length > 0) return builtin;
  return preset ? [...preset.sampleModels] : [];
}
