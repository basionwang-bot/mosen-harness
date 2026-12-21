import type { LoopThinkingLevel } from "@mosen/harness";
import { CLI_VERSION, runMosenCli } from "./app.js";
import type { CliConfigOverrides } from "./config.js";
import type { ThemeMode } from "./theme.js";

function printHelp(): void {
  console.log(`Mosen Code v${CLI_VERSION} — Terminal coding agent powered by Mosen Harness v2

Usage:
  mosen [options] [prompt]

Options:
  -p, --print <prompt>            Run a single non-interactive turn and print the answer
  -c, --continue                  Resume the most recent session in this directory
  -r, --resume <session-id>       Resume a specific saved session
  -m, --model <provider/model>    Override model (e.g. deepseek/deepseek-flash, claude-sonnet-4-5)
      --provider <name>           Override provider (deepseek, anthropic, openai, openrouter, google)
      --base-url <url>            Override API base URL
      --thinking <level>          Thinking depth: off | low | medium | high
      --theme <mode>              Terminal theme: auto | dark | light
      --dangerously-skip-permissions  Auto-approve file edits and shell commands
  -v, --version                   Show CLI version
  -h, --help                      Show this help

Environment variables (Claude Code-compatible):
  DEEPSEEK_API_KEY / ANTHROPIC_API_KEY / OPENAI_API_KEY / OPENROUTER_API_KEY / GEMINI_API_KEY
  ANTHROPIC_BASE_URL / OPENAI_BASE_URL / MOSEN_BASE_URL / MOSEN_MODEL / MOSEN_THINKING

Settings files:
  ~/.mosen/settings.json, ./.mosen/settings.json, ./.mosen/settings.local.json
`);
}

function parseArgs(argv: readonly string[]): {
  help?: boolean;
  version?: boolean;
  printPrompt?: string;
  continueLatest?: boolean;
  resumeId?: string;
  overrides: CliConfigOverrides;
} {
  const overrides: CliConfigOverrides = {};
  let printPrompt: string | undefined;
  let continueLatest = false;
  let resumeId: string | undefined;
  const positional: string[] = [];

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === "-h" || arg === "--help") return { help: true, overrides };
    if (arg === "-v" || arg === "--version") return { version: true, overrides };
    if (arg === "-c" || arg === "--continue") {
      continueLatest = true;
      continue;
    }
    if (arg === "--dangerously-skip-permissions") {
      overrides.permissionMode = "auto";
      continue;
    }
    if (arg === "-p" || arg === "--print") {
      printPrompt = argv[i + 1] ?? "";
      i += 1;
      continue;
    }
    if (arg === "-r" || arg === "--resume") {
      resumeId = argv[i + 1];
      i += 1;
      continue;
    }
    if (arg === "-m" || arg === "--model") {
      overrides.model = argv[i + 1];
      i += 1;
      continue;
    }
    if (arg === "--provider") {
      overrides.provider = argv[i + 1];
      i += 1;
      continue;
    }
    if (arg === "--base-url") {
      overrides.baseUrl = argv[i + 1];
      i += 1;
      continue;
    }
    if (arg === "--thinking") {
      overrides.thinkingLevel = argv[i + 1] as LoopThinkingLevel | undefined;
      i += 1;
      continue;
    }
    if (arg === "--theme") {
      const val = argv[i + 1];
      if (val === "auto" || val === "dark" || val === "light") {
        overrides.theme = val as ThemeMode;
      }
      i += 1;
      continue;
    }
    positional.push(arg);
  }

  // If positional prompt passed without -p and stdin is non-TTY, treat as single-shot prompt
  if (!printPrompt && positional.length > 0) {
    printPrompt = positional.join(" ");
  }

  return { printPrompt, continueLatest, resumeId, overrides };
}

async function main(): Promise<void> {
  const parsed = parseArgs(process.argv.slice(2));
  if (parsed.help) {
    printHelp();
    process.exit(0);
  }
  if (parsed.version) {
    console.log(`mosen ${CLI_VERSION} (Mosen Harness v2)`);
    process.exit(0);
  }

  const exitCode = await runMosenCli({
    cwd: process.cwd(),
    printPrompt: parsed.printPrompt,
    continueLatest: parsed.continueLatest,
    resumeId: parsed.resumeId,
    overrides: parsed.overrides,
  });
  process.exit(exitCode);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
