import type { LoopThinkingLevel } from "@mosen/harness";
import type { CliConfigOverrides } from "./config.js";
import { CLI_VERSION, runPrintMode } from "./print.js";
import type { ThemeMode } from "./theme.js";

function printHelp(): void {
  console.log(`Mosen Code v${CLI_VERSION} — Terminal coding agent powered by Mosen Harness v2

Usage:
  mosen [options] [prompt]
  mosen login [--deepseek | --mosen]

Options:
  -p, --print <prompt>            Run a single non-interactive turn and print the answer
  -c, --continue                  Resume the most recent session in this directory
  -r, --resume <session-id>       Resume a specific saved session
  -m, --model <provider/model>    Override model (e.g. deepseek/deepseek-chat, claude-sonnet-4-5)
      --provider <name>           Override provider (mosen-cloud, deepseek, anthropic, openai, openrouter, google)
      --base-url <url>            Override API base URL
      --thinking <level>          Thinking depth: off | low | medium | high
      --theme <mode>              Mosen Cobalt Blue theme: auto | dark | light
      --dangerously-skip-permissions  Auto-approve file edits and shell commands
  -v, --version                   Show CLI version
  -h, --help                      Show this help

Environment variables (Claude Code-compatible):
  DEEPSEEK_API_KEY / ANTHROPIC_API_KEY / OPENAI_API_KEY / OPENROUTER_API_KEY / GEMINI_API_KEY
  MOSEN_CLOUD_TOKEN / MOSEN_CLOUD_URL / ANTHROPIC_BASE_URL / OPENAI_BASE_URL / MOSEN_MODEL

Settings files:
  ~/.mosen/settings.json, ./.mosen/settings.json, ./.mosen/settings.local.json
`);
}

function parseArgs(argv: readonly string[]): {
  help?: boolean;
  version?: boolean;
  login?: boolean;
  loginProvider?: string;
  printPrompt?: string;
  continueLatest?: boolean;
  resumeId?: string;
  overrides: CliConfigOverrides;
} {
  const overrides: CliConfigOverrides = {};
  let printPrompt: string | undefined;
  let continueLatest = false;
  let resumeId: string | undefined;
  let login = false;
  let loginProvider: string | undefined;
  const positional: string[] = [];

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === "-h" || arg === "--help") return { help: true, overrides };
    if (arg === "-v" || arg === "--version") return { version: true, overrides };
    if (i === 0 && arg === "login") {
      login = true;
      continue;
    }
    if (login && arg === "--deepseek") {
      loginProvider = "deepseek";
      continue;
    }
    if (login && (arg === "--mosen" || arg === "--cloud")) {
      loginProvider = "mosen-cloud";
      continue;
    }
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

  if (!login && !printPrompt && positional.length > 0) {
    printPrompt = positional.join(" ");
  }

  return { login, loginProvider, printPrompt, continueLatest, resumeId, overrides };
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

  if (!parsed.login && (parsed.printPrompt || !process.stdin.isTTY)) {
    let prompt = parsed.printPrompt;
    if (!prompt && !process.stdin.isTTY) {
      const chunks: Buffer[] = [];
      for await (const chunk of process.stdin) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
      }
      prompt = Buffer.concat(chunks).toString("utf8").trim();
    }
    if (!prompt) {
      printHelp();
      process.exit(0);
    }
    const code = await runPrintMode({
      cwd: process.cwd(),
      prompt,
      continueLatest: parsed.continueLatest,
      resumeId: parsed.resumeId,
      overrides: parsed.overrides,
    });
    process.exit(code);
  }

  const { launchInteractiveTui } = await import("./tui/index.js");
  const exitCode = await launchInteractiveTui({
    cwd: process.cwd(),
    continueLatest: parsed.continueLatest,
    resumeId: parsed.resumeId,
    startInLogin: parsed.login,
    initialLoginProvider: parsed.loginProvider,
    overrides: parsed.overrides,
  });
  process.exit(exitCode);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
