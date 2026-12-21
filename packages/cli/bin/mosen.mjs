#!/usr/bin/env node
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const bundlePath = path.resolve(here, "../dist/cli.mjs");

if (!existsSync(bundlePath)) {
  console.error("Mosen CLI bundle not built yet. Run: pnpm --filter @mosen/cli build");
  process.exit(1);
}

await import(pathToFileURL(bundlePath).href);
