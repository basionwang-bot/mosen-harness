import type { LoopMessage } from "@mosen/harness";
import { render } from "ink";
import type { CliConfigOverrides } from "../config.js";
import { resolveCliConfig } from "../config.js";
import { loadCliSession } from "../session.js";
import { setThemeMode } from "../theme.js";
import { detectGitInfo } from "../tools.js";
import { MosenTuiApp } from "./App.js";

export interface LaunchTuiOptions {
  cwd: string;
  continueLatest?: boolean;
  resumeId?: string;
  startInLogin?: boolean;
  initialLoginProvider?: string;
  overrides: CliConfigOverrides;
}

export async function launchInteractiveTui(opts: LaunchTuiOptions): Promise<number> {
  if (opts.overrides.theme) {
    setThemeMode(opts.overrides.theme);
  }

  const config = resolveCliConfig(opts.cwd, opts.overrides);
  if (config) {
    setThemeMode(config.theme);
  }

  let initialSession:
    | { id: string; createdAt: number; title: string; messages: LoopMessage[] }
    | undefined;
  if (opts.continueLatest || opts.resumeId) {
    const found = loadCliSession(opts.cwd, opts.resumeId ?? "latest");
    if (found) {
      initialSession = {
        id: found.id,
        createdAt: found.createdAt,
        title: found.title,
        messages: found.messages,
      };
    } else if (opts.resumeId) {
      console.error(`Error: Session "${opts.resumeId}" not found for this directory.`);
      return 1;
    }
  }

  const gitInfo = await detectGitInfo(opts.cwd);
  let exitCode = 0;

  const instance = render(
    <MosenTuiApp
      cwd={opts.cwd}
      initialConfig={config}
      overrides={opts.overrides}
      gitBranch={gitInfo.branch}
      gitDirty={gitInfo.dirty}
      startInLogin={opts.startInLogin}
      initialLoginProvider={opts.initialLoginProvider}
      initialSession={initialSession}
      onExitCode={(code) => {
        exitCode = code;
      }}
    />,
    {
      exitOnCtrlC: false,
      incrementalRendering: true,
      maxFps: 30,
      kittyKeyboard: { mode: "auto" },
    },
  );

  await instance.waitUntilExit();
  return exitCode;
}
