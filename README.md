<div align="center">

<a href="https://github.com/basionwang-bot/mosen-harness">
  <img src="./docs/hero-banner.png" alt="Mosen Harness — Fast TypeScript Agent Harness and Monolith Editorial CLI" width="100%" />
</a>

<br />

<p>
  <a href="https://github.com/basionwang-bot/mosen-harness/actions/workflows/ci.yml">
    <img src="https://img.shields.io/github/actions/workflow/status/basionwang-bot/mosen-harness/ci.yml?branch=main&style=flat-square&label=CI&color=22C55E" alt="CI" />
  </a>
  <a href="https://github.com/basionwang-bot/mosen-harness/releases/latest">
    <img src="https://img.shields.io/github/v/release/basionwang-bot/mosen-harness?style=flat-square&label=Release&color=D97757" alt="Latest Release" />
  </a>
  <a href="./LICENSE">
    <img src="https://img.shields.io/badge/License-Apache--2.0-1F2430?style=flat-square" alt="Apache-2.0 License" />
  </a>
  <a href="https://nodejs.org">
    <img src="https://img.shields.io/badge/Node-%3E%3D22-1F2430?style=flat-square&logo=node.js&logoColor=white" alt="Node >= 22" />
  </a>
  <a href="https://github.com/basionwang-bot/mosen">
    <img src="https://img.shields.io/badge/Ecosystem-Mosen%20Workspace-1F2430?style=flat-square&logo=github" alt="Mosen Main Repo" />
  </a>
  <a href="https://github.com/basionwang-bot/mosen-harness/stargazers">
    <img src="https://img.shields.io/github/stars/basionwang-bot/mosen-harness?style=flat-square&label=Stars&color=D97757" alt="GitHub Stars" />
  </a>
</p>

🇺🇸 **English** · 🇨🇳 [简体中文](./README.zh-CN.md)

### [Quickstart](#quickstart) · [CLI Showcase](#monolith-editorial-cli) · [Benchmarks](#benchmarks-international-standard-3-track-evaluation) · [Architecture](#architecture) · [Mosen Main Repo](https://github.com/basionwang-bot/mosen)

<sub>Clean-room TypeScript Agent Harness (`@mosen/harness`) &amp; Monolith Editorial Terminal Coding Agent (`@mosen/cli`) — zero dependency on `@earendil-works/pi-agent-core`.</sub>

</div>

---

## Why Mosen Harness?

In real-world multi-turn coding and production agents, **60–80% of end-to-end latency, wasted tokens, and task failures** are caused by the harness, not the model: waiting for full assistant streams before running read-only tools, burning whole LLM turns on transient `ETIMEDOUT` errors or minor schema mismatches, losing `ERROR` lines inside oversized logs, and letting models thrash on failing loops.

| Capability | Traditional ReAct Loop | Mosen Harness (`@mosen/harness`) |
|---|---|---|
| **Streaming Early Tool Execution** | Waits until `message_end` before running any tool | Launches explicitly `speculativeSafe` read-only tools mid-stream as soon as closed JSON args arrive on `toolcall_delta` or `toolcall_end`, with sequential barriers, abort racing, and exact canonical event commit order |
| **Lazy Security-Safe Schema Repair** | Rejects minor formatting mistakes (`"15"`, `snake_case`, enum case) and wastes a full LLM turn | Runs zero-overhead lazy repair *after* `prepareArguments` only when validation fails — with prototype-pollution protection and zero silent corruption on ambiguous keys |
| **Idempotent Micro-Retry** | Sends transient `ETIMEDOUT`/`503` back to the LLM to burn another turn | Transparently micro-retries explicitly `readOnly`/`idempotent` tools with abort-aware backoff inside a single logical tool lifecycle |
| **Thrashing & Oscillation Guard** | Loops blindly until hitting turn caps or burning budget | Tracks cross-turn failing signatures (repeat, rolling window, error streak, A-B-A-B oscillation); injects prefix-cache-safe recovery guidance on strike 1 and halts cleanly (`stopReason: "thrashing"`) on persistent loops |
| **Cache-Preserving Context Optimization** | Either explodes token cost or mutates history and breaks provider KV prefix caches | Lossless projection-only stride observation masking + content-addressed `ToolOutputStore` spilling (>12 KB) preserving head, tail, and JSON-escaped `ERROR` diagnostic lines, paired with `read_tool_output` |
| **Pre-Turn Soft Budget Gate** | Hard-aborts mid-stream leaving dirty state | Native `beforeModelCall` gate can shrink `maxOutputTokens` or stop cleanly (`stopReason: "budget"`) before calling the provider |

---

## React 19 + Ink 8 Terminal UI

`@mosen/cli` (`mosen`) pairs Mosen Harness v2 with a **real React 19 + Ink 8 (Yoga Flexbox) differential TUI** — the same battle-tested terminal UI foundation behind Claude Code and Gemini CLI, plus code-split lazy loading so headless `--version` and `-p` commands never load React/Yoga (`~51 ms` cold start).

<p align="center">
  <img src="./docs/mosen-cli-preview.png" alt="Mosen Code CLI v0.3 — React 19 + Ink 8 TUI in Dark and Light modes" width="100%" />
  <br />
  <sub><strong>Dark &amp; Light React + Ink 8 TUI</strong> — <code>&lt;Static&gt;</code> native scrollback history, in-place updating tool cards (<code>⚡</code> speculative markers), always-mounted rounded bottom composer with type-ahead queueing, bracketed paste folding (<code>?2004h</code>), synchronized frames (<code>?2026h</code>), Kitty <code>Shift+Enter</code> multiline, LCS hunk-diff modals, and persistent bottom status bar.</sub>
</p>

- **Zero-flicker interactive feel**: Ink 8 incremental rendering (`?2026h` synchronized output) + `<Static>` scrollback + automatic `SIGWINCH` resize reflow.
- **Always-mounted composer & type-ahead queue**: The rounded input box and status bar never vanish while Mosen works; keep typing your next prompt to queue it automatically, paste large code blocks safely (`[Pasted #1 · 42 lines]`), or hit `Esc` to abort mid-stream.
- **Declarative modals & live `/` menu**: Type `/` for a live slash command menu (`↑↓` / `Tab` / `Enter`); `/model` opens a scrollable type-to-filter picker; `/theme <auto|dark|light>` adapts cleanly to Dark & Light terminals.
- **Claude Code-compatible configuration**: Works out of the box with `DEEPSEEK_API_KEY`, `ANTHROPIC_API_KEY` (+ `ANTHROPIC_BASE_URL`), `OPENAI_API_KEY`, `OPENROUTER_API_KEY`, `GEMINI_API_KEY`, or `~/.mosen/settings.json`.

---

## Benchmarks (International-Standard 3-Track Evaluation)

<p align="center">
  <img src="./docs/benchmark-chart.png" alt="Mosen Harness 3-Track International Benchmark Chart" width="100%" />
</p>

We evaluate Mosen across **three independent, reproducible tracks** following standard systems and coding-agent benchmarking methodology (`hyperfine`-style cold-start statistics, Terminal-Bench / SWE-bench-style hermetic held-out evaluation, and deterministic loopback / paired A/B harness profiling):

- Reproducible CLI evaluation script: [`benchmarks/cli-eval-suite.py`](./benchmarks/cli-eval-suite.py)
- Full raw 60-run + 9-CLI snapshot: [`benchmarks/results/2026-12-cli-benchmark.json`](./benchmarks/results/2026-12-cli-benchmark.json)
- Offline deterministic harness suite: `pnpm bench` ([`benchmarks/loopback-bench.ts`](./benchmarks/loopback-bench.ts))

### Track 1: CLI Cold-Start Latency (`hyperfine`-style across 9 CLIs)

2 warmup runs (discarded) + 10 timed `--version` runs on Apple Silicon macOS (`Node.js v26.3.0`).

| Rank | CLI | Version | Runtime Family | `p50` (Median) | `p95` | Mean ± StdDev |
|---:|---|---|---|---:|---:|---:|
| 1 | **Grok CLI** | `1.0.77` | Native binary | `10.1 ms` | `10.5 ms` | `10.1 ± 0.3 ms` |
| 2 | **Codex CLI** | `0.179.0-alpha.5.1` | Rust native binary | `10.2 ms` | `10.3 ms` | `10.2 ± 0.3 ms` |
| 3 | **Claude Code** | `2.1.346` | Native binary | `10.4 ms` | `19.7 ms` | `13.0 ± 4.3 ms` |
| 4 | **`mosen` (`@mosen/cli`)** | `0.1.0` | **Node.js (esbuild bundle)** | **`101.2 ms`** | **`131.9 ms`** | **`102.6 ± 27.7 ms`** |
| 5 | **OpenCode** | `1.17.11` | Go / Bun binary | `235.6 ms` | `265.8 ms` | `241.3 ± 15.8 ms` |
| 6 | **Qwen Code** | `0.18.3` | Node.js CLI | `390.6 ms` | `444.7 ms` | `386.2 ± 38.0 ms` |
| 7 | **Kimi CLI** | `0.38.0` | Python / uv binary | `453.2 ms` | `483.5 ms` | `443.3 ± 32.3 ms` |
| 8 | **Gemini CLI** | `0.46.0` | Node.js CLI | `604.1 ms` | `637.4 ms` | `594.5 ± 31.4 ms` |
| 9 | **Mimo CLI** | `0.1.1` | Node.js CLI | `623.7 ms` | `892.3 ms` | `675.1 ± 133.7 ms` |

### Track 2: Controlled End-to-End Coding Agent Benchmark (`N = 3` Randomized Rounds × 5 Hermetic Tasks)

> [!NOTE]
> **Strict Fairness Controls**: All contenders in the same-model track are pinned to **`gpt-6.2-sol`** at **`medium`** effort with external MCP servers, browser extensions, user hooks, subagents, and session persistence disabled (`--strict-mcp-config --no-chrome --no-session-persistence` on Claude Code; `--ignore-user-config --ephemeral --no-subagents` on Codex CLI). Every run gets a fresh `git init` workspace, shuffled order (`seed=20261221`), SHA-256 test-tamper check, and **hidden held-out test suites injected only after the agent exits** (`T3` and `T5`).

#### A. Same-Model Head-to-Head (`gpt-6.2-sol`, `medium` effort, 15 runs per CLI)

| Task (Objective Oracle) | **Mosen CLI** | **Claude Code `2.1.346`** | **Codex CLI `0.179.0`** | Mosen vs Claude (`p50`) | Mosen vs Codex (`p50`) |
|---|---|---|---|---:|---:|
| **T1: Multi-File Comprehension** *(4 constants, clean git)* | **3/3 · `11.97 s`** | 3/3 · `19.44 s` | 3/3 · `15.96 s` | **`-38.4%`** (`1.62×`) | **`-25.0%`** (`1.33×`) |
| **T2: Bug Fix + Unit Tests** *(8/8 tests, SHA-256 untouched)* | **3/3 · `37.49 s`** | 3/3 · `40.28 s` | 3/3 · `38.66 s` | **`-6.9%`** (`1.07×`) | **`-3.0%`** (`1.03×`) |
| **T3: Feature + Hidden Held-Out** *(2 public + 5 hidden tests)* | **3/3 · `44.70 s`** | 3/3 · `47.68 s` | 2/3 · `57.94 s` *(pass `67.25 s`)* | **`-6.3%`** (`1.07×`) | **`-22.9%`** + `+33 pp` |
| **T4: 64 KB Noisy Log RCA** *(4 exact facts, clean git)* | 3/3 · `9.88 s` | **3/3 · `9.42 s`** | 3/3 · `21.03 s` | `+4.9%` *(+0.46 s)* | **`-53.0%`** (`2.13×`) |
| **T5: Multi-File Refactor + Held-Out** *(legacy + 4 hidden tests)* | **3/3 · `66.66 s`** | 3/3 · `74.48 s` | 3/3 · `100.23 s` | **`-10.5%`** (`1.12×`) | **`-33.5%`** (`1.50×`) |
| **`Pass@1` (15 evaluations)** | **`15/15 (100.0%)`** | **`15/15 (100.0%)`** | `14/15 (93.3%)` | Tied `100%` | **`+6.7 pp`** |
| **GeoMean of Task Medians** *(SPEC-style aggregate)* | **`26.56 s`** | `30.45 s` | `37.63 s` | **`-12.8%`** (`1.15×`) | **`-29.4%`** (`1.42×`) |
| **Sum of Task Medians** *(full 5-task suite)* | **`170.69 s`** | `191.30 s` | `233.84 s` | **`-10.8%`** (`1.12×`) | **`-27.0%`** (`1.37×`) |
| **Overall Mean / `p95` (all 15 runs)** | `39.96 s` / `90.16 s` | **`39.60 s` / `80.39 s`** | `49.10 s` / `104.36 s` | Mean `+0.9%` *(Claude tighter tail)* | Mean **`-18.6%`** |
| **Paired Run-by-Run Win Rate** | — | Mosen faster **`10/15`** | Mosen faster **`10/15`** | `1.05×` paired geomean | `1.36×` paired geomean |

#### B. Native-Model Reference Track (Different Model — Reported Separately)

| Contender (Native Model) | `Pass@1` | T1 `p50` | T2 `p50` | T3 `p50` | T4 `p50` | T5 `p50` | GeoMean `p50` | Sum `p50` |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| **Grok CLI `1.0.77`** (`grok-4.7`) | `15/15 (100.0%)` | `11.62 s` | `20.58 s` | `40.87 s` | `13.81 s` | `44.37 s` | `22.67 s` | `131.25 s` |

<details>
<summary><strong>Track 3: Deterministic Loopback &amp; Live DeepSeek Engine Micro-Benchmarks + Honest Limitations</strong></summary>

#### Deterministic Offline Loopback (`pnpm bench`, Zero Provider Jitter)

| Scenario | Baseline Loop | Mosen Harness v2 | Delta |
|---|---:|---:|---:|
| Streaming Early Tools (3 × 200ms reads, 5 reps) | `532 ms` | **`436 ms`** | **`-18.0%`** (`overlapMs = 202 ms`) |
| Transient `ETIMEDOUT` Recovery (5 reps) | `1,072 ms` (3 turns) | **`796 ms` (2 turns)** | **`-25.7%`** (1 fewer LLM turn) |
| 6-Turn Bulky Logs Total LLM Input (3 reps) | `174 KB` | **`112 KB`** | **`-35.6%`** (canonical transcript 100% lossless) |
| Text-Only Baseline Overhead (5 reps) | `24 ms` | `25 ms` | `+1 ms` (within noise) |

#### Live Paired A/B Harness Stress Tests (`deepseek-flash`)

| Scenario | Baseline Loop | Mosen Harness v2 | Measured Gain |
|---|---:|---:|---|
| Malformed Tool Args Rescue (3 paired reps) | `2,020 ms` (3 turns) | **`1,101 ms` (2 turns)** | **`-45.5%` wall time** (`3/3` repaired) |
| Runaway Failing Tool Loop (2 paired reps) | `6,520 ms` (6.5 calls) | **`2,883 ms` (2 calls)** | **`-55.8%` wall time**, `-69%` wasted calls |
| 4-Step 16 KB Log Diagnosis (2 paired reps) | `20,831` inTok (`2/2` accurate) | **`5,454` inTok (`2/2` accurate)** | **`-73.8%` input tokens** with 100% accuracy |
| Flaky `ETIMEDOUT` Read API (5 paired reps) | `1,134 ms` · 3 turns · `593` inTok | **`1,023 ms` · 2 turns · `420` inTok** | **`-9.8%` wall**, **`-29.2%` input tokens** |
| Read (500ms) + Long Write Same Turn (5 paired reps) | `2,808 ms` | `2,910 ms` | **`502 ms` I/O overlapped inside stream** |

#### Honest Limitations & Methodology Notes

1. **Tail Latency (`p95`) vs Claude Code**: Mosen beat Claude Code on median (`p50`) in 4/5 tasks and on `10/15` paired runs (`-12.8%` GeoMean), while Claude Code showed tighter `p95` (`80.39 s` vs `90.16 s`) and arithmetic mean (`39.60 s` vs `39.96 s`) due to two Round 3 upstream outliers on Mosen.
2. **Compiled Native Cold Start**: `@mosen/cli` runs on Node.js (`101.2 ms`), slower on bare `--version` than native compiled binaries (`~10 ms`), though 2.3×–6.2× faster than every other non-native CLI tested and `<0.3%` of real multi-second agent tasks.
3. **Sample Size & Scope**: Track 2 covers `N = 3` rounds × 5 focused Node.js/JS tasks (`60` live runs) on a single macOS machine; larger multi-language suites (e.g., full SWE-bench Verified) are needed before generalizing to large C++/Rust/Python monorepos.
4. **Transport Note**: `Mosen CLI` and `Claude Code` shared the exact same Anthropic-compatible endpoint; `Codex CLI` used its native Responses API endpoint on the same `gpt-6.2-sol` model.

</details>

---

## Architecture

<p align="center">
  <img src="./docs/architecture.png" alt="Mosen Harness Six-Pillar Clean-Room Architecture" width="100%" />
</p>

---

## Quickstart

### 1. Build & Launch `mosen` Locally

```bash
git clone https://github.com/basionwang-bot/mosen-harness.git
cd mosen-harness
pnpm install
pnpm build
pnpm test

# Optional: run offline deterministic harness benchmarks
pnpm bench

# Link globally as `mosen`
ln -sf "$(pwd)/packages/cli/bin/mosen.mjs" ~/.local/bin/mosen
export DEEPSEEK_API_KEY="sk-..."   # or ANTHROPIC_API_KEY / OPENAI_API_KEY / OPENROUTER_API_KEY / GEMINI_API_KEY
mosen
```

### 2. CLI Flags & Interactive Commands

```bash
mosen                                           # Interactive Monolith Editorial TUI
mosen -p "summarize this repository"            # Single-shot headless print mode
mosen -c                                        # Resume latest session in current directory
mosen --model deepseek/deepseek-v4-pro --thinking high --theme light
```

| Command | Action |
|---|---|
| `/` | Live interactive slash command popover (`↑↓` navigate, `Tab` complete, `Enter` run) |
| `/model` | Scrollable, type-to-filter model switcher (supports curated pickers in `~/.mosen/settings.json`) |
| `/thinking <off\|low\|medium\|high>` | Adjust reasoning effort live |
| `/theme <auto\|dark\|light>` | Switch dark/light terminal palette and persist preference |
| `/metrics` | Inspect speculative early runs, overlapped ms, schema repairs, micro-retries, and context savings |
| `/permissions <ask\|auto>` | Toggle LCS hunk-diff & shell approval cards |
| `/sessions` · `/resume` | Browse and resume saved sessions in this directory |

### 3. Embed `@mosen/harness` as a TypeScript SDK

<details>
<summary><strong>Minimal runnable TypeScript SDK example</strong></summary>

```ts
import { builtinModels } from "@earendil-works/pi-ai/providers/all";
import { MosenAgentLoop, createReadToolOutputTool, InMemoryToolOutputStore } from "@mosen/harness";

const models = builtinModels();
const model = models.getModel("deepseek", "deepseek-flash")!;
const outputStore = new InMemoryToolOutputStore({ scopeId: "demo-run" });

const loop = new MosenAgentLoop({
  streamFn: (m, ctx, opts) =>
    models.streamSimple(m, ctx, { ...opts, apiKey: process.env.DEEPSEEK_API_KEY }),
  beforeModelCall: async ({ turnIndex }) =>
    turnIndex >= 12
      ? { allow: false, reason: "Turn budget reached", stopReason: "budget" }
      : { allow: true },
  contextOptimizer: { enabled: true, store: outputStore },
  thrashing: { enabled: true, repeatThreshold: 2, maxStrikes: 2 },
  onMetrics: (metrics) => console.log("Loop metrics:", metrics),
  initialState: {
    systemPrompt: "You are a concise engineering assistant.",
    model,
    thinkingLevel: "medium",
    tools: [
      {
        name: "read_status",
        label: "Read status",
        description: "Check service health",
        readOnly: true,
        idempotent: true,
        speculativeSafe: true,
        parameters: { type: "object", properties: {} } as never,
        execute: async () => ({
          content: [{ type: "text", text: '{"healthy":true}' }],
          details: { healthy: true },
        }),
      },
      createReadToolOutputTool(outputStore, { scopeId: "demo-run" }),
    ],
  },
});

await loop.prompt("Check service status and report in one line.");
```

</details>

---

## Mosen Open-Core Ecosystem

Mosen Harness is the open-source agent runtime & CLI foundation of [**Mosen**](https://github.com/basionwang-bot/mosen) — the cross-device persistent AI partner workspace across Web, macOS, Windows, Linux, iOS, and Android.

- **Main Product & Open-Core Frameworks**: [github.com/basionwang-bot/mosen](https://github.com/basionwang-bot/mosen) (`@mosen/sandbox-kit`, `@mosen/remote-voice-kit`, `@mosen/boopface`, `@mosen/node-sdk`, Mosen Phone Android terminal)
- **Website & Downloads**: [basion.wang/mosen](https://basion.wang/mosen/)
- **Contributing & Security**: [CONTRIBUTING.md](./CONTRIBUTING.md) · [SECURITY.md](./SECURITY.md)

## License & Acknowledgments

- Licensed under the **Apache License 2.0** ([LICENSE](./LICENSE)).
- Multi-provider streaming wire adapters and model catalog are powered by [`@earendil-works/pi-ai`](https://github.com/earendil-works/pi) (MIT License). `@mosen/harness` itself has **zero** dependency on `@earendil-works/pi-agent-core`.
