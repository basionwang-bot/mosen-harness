# Mosen Harness

**Fast, production-grade TypeScript Agent Harness (`@mosen/harness`) and Claude Code-style terminal coding agent (`@mosen/cli`).**

[中文文档](./README.zh-CN.md)

![Mosen Code CLI — Monolith Editorial UI (Dark & Light)](./docs/mosen-cli-preview.png)

Mosen Harness is engineered for real-world multi-turn coding and production agents — where 60–80% of end-to-end latency, wasted tokens, and task failures come from waiting for full assistant streams before dispatching read-only tools, burning LLM round-trips on transient timeouts or malformed tool arguments, losing error lines inside oversized logs, and letting models thrash on failing tool calls.

---

## Why Mosen Harness?

| Capability | Traditional ReAct Loop | Mosen Harness (`@mosen/harness`) |
|---|---|---|
| **Streaming Early Tool Execution** | Waits until `message_end` before running any tool | Launches explicitly `speculativeSafe` read-only tools mid-stream as soon as closed JSON args arrive on `toolcall_delta` or `toolcall_end`, with sequential barriers, abort racing, and exact canonical event commit order |
| **Lazy Security-Safe Schema Repair** | Rejects minor formatting mistakes (`"15"`, `snake_case`, enum case) and wastes a full LLM turn | Runs zero-overhead lazy repair *after* `prepareArguments` only when validation fails — with prototype-pollution protection and zero silent corruption on ambiguous keys |
| **Idempotent Micro-Retry** | Sends transient `ETIMEDOUT`/`503` back to the LLM to burn another turn | Transparently micro-retries explicitly `readOnly`/`idempotent` tools with abort-aware backoff inside a single logical tool lifecycle |
| **Thrashing & Oscillation Guard** | Loops blindly until hitting turn caps or burning budget | Tracks cross-turn failing signatures (repeat, rolling window, error streak, A-B-A-B oscillation); injects prefix-cache-safe recovery guidance on strike 1 and halts cleanly (`stopReason: "thrashing"`) on persistent loops |
| **Cache-Preserving Context Optimization** | Either explodes token cost or mutates history and breaks provider KV prefix caches | Lossless projection-only stride observation masking + content-addressed `ToolOutputStore` spilling (>12 KB) preserving head, tail, and JSON-escaped `ERROR` diagnostic lines, paired with `read_tool_output` |
| **Pre-Turn Soft Budget Gate** | Hard-aborts mid-stream leaving dirty state | Native `beforeModelCall` gate can shrink `maxOutputTokens` or stop cleanly (`stopReason: "budget"`) before calling the provider |

---

## Architecture

```mermaid
flowchart TD
    CLI["@mosen/cli (`mosen` terminal agent)\nClaude Code-style TUI · Diff Approvals · Session Resume"]
    APP["Your Runtime / Cloud Worker / IDE Agent"]

    subgraph HARNESS["@mosen/harness (Clean-Room Discriminated Phase Engine)"]
        RC["RunCoordinator (`MosenAgentLoop`)\nidle → requesting → receiving → sealing → committing → follow_up"]
        SPEC["SpeculativeDispatchLedger\nMid-stream JSON & toolcall_end dispatch + sequential barrier"]
        SCHED["ToolScheduler\nLazy SchemaRepair + Idempotent Micro-Retry + Single-Settlement CAS"]
        THRASH["ThrashingGuard\nCross-turn repeat / streak / A-B-A-B detector"]
        CTX["ContextOptimizer + ToolOutputStore\nLossless projection · Stride masking · Spill + read_tool_output"]
        LEDGER["EventLedger + RunMetricsCollector\nState-first reduction + zero-PII LoopMetrics"]
    end

    WIRE["@earendil-works/pi-ai (MIT)\nMulti-provider streaming wire protocols"]

    CLI --> RC
    APP --> RC
    RC --> SPEC
    RC --> SCHED
    RC --> THRASH
    RC --> CTX
    RC --> LEDGER
    RC --> WIRE
```

---

## Benchmarks (International-Standard 3-Track Evaluation)

We evaluate Mosen across **three independent, reproducible tracks** following standard systems and coding-agent benchmarking conventions (`hyperfine`-style cold-start statistics, Terminal-Bench / SWE-bench-style hermetic held-out evaluation, and deterministic loopback / paired A/B harness profiling).

- Reproducible CLI evaluation script: [`benchmarks/cli-eval-suite.py`](./benchmarks/cli-eval-suite.py)
- Full raw 60-run + 9-CLI snapshot: [`benchmarks/results/2026-12-cli-benchmark.json`](./benchmarks/results/2026-12-cli-benchmark.json)
- Deterministic offline harness micro-benchmark: `pnpm bench` ([`benchmarks/loopback-bench.ts`](./benchmarks/loopback-bench.ts))

### Track 1: CLI Cold-Start Latency (`hyperfine`-style across 9 CLIs)

2 warmup runs (discarded) + 10 timed `--version` executions per CLI on Apple Silicon macOS (`Node.js v26.3.0`).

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

> **Takeaway**: Native compiled binaries (`grok`, `codex`, `claude`) lead raw process boot at ~10 ms. Among all non-native/Node/Python CLIs tested, **`mosen` ranks #1 at `101.2 ms`** — **2.3×–6.2× faster** than OpenCode, Qwen, Kimi, Gemini, and Mimo.

---

### Track 2: Controlled End-to-End Coding Agent Benchmark (`N = 3` Randomized Rounds × 5 Hermetic Tasks)

#### Fairness & Isolation Controls
- **Same-Model Head-to-Head Group**: `Mosen CLI`, `Claude Code`, and `Codex CLI` are all pinned to the exact same model (**`gpt-6.2-sol`**) and matched **`medium`** reasoning effort. `Mosen CLI` and `Claude Code` share the identical Anthropic-compatible API endpoint; `Codex CLI` uses the same model via its native Responses API endpoint.
- **Zero User-Customization Bias**: All external user MCP servers, browser plugins, hooks, subagents, and disk session persistence are explicitly disabled (`--strict-mcp-config --no-chrome --no-session-persistence` on Claude Code; `--ignore-user-config --ephemeral --no-subagents` on Codex CLI; `--no-subagents` on Grok CLI).
- **Hermetic Execution & Held-Out Oracles**: Every single `(round, task, contender)` run gets a fresh `git init` temporary repository, shuffled contender order (`seed=20261221`), SHA-256 test-integrity verification, clean-git verification on read-only tasks, and **hidden held-out test suites injected only after the agent exits** (`T3` and `T5`).

#### A. Same-Model Head-to-Head (`gpt-6.2-sol`, `medium` effort, 15 runs per CLI)

| Task (Objective Oracle) | **Mosen CLI `0.1.0`** | **Claude Code `2.1.346`** | **Codex CLI `0.179.0`** | Mosen vs Claude (`p50`) | Mosen vs Codex (`p50`) |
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

To illustrate why same-model control is essential in agent benchmarks, we also ran the exact same 15 randomized evaluations on **Grok CLI `1.0.77`** using its native **`grok-4.7`** model (`medium` effort):

| Contender (Native Model) | `Pass@1` | T1 `p50` | T2 `p50` | T3 `p50` | T4 `p50` | T5 `p50` | GeoMean `p50` | Sum `p50` |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| **Grok CLI `1.0.77`** (`grok-4.7`) | `15/15 (100.0%)` | `11.62 s` | `20.58 s` | `40.87 s` | `13.81 s` | `44.37 s` | `22.67 s` | `131.25 s` |

> *Because `grok-4.7` serves at higher token throughput (TPS) on its native backend than `gpt-6.2-sol`, cross-model latency reflects model serving speed rather than harness efficiency alone. Notice that even against a faster native model, Mosen's median on T4 (`9.88 s`) beat Grok (`13.81 s`), and T1 (`11.97 s`) was within 0.35 s.*

---

### Track 3: Harness Engine Micro-Benchmarks (`@mosen/harness` v2 vs Baseline ReAct Loop)

Every number below is measured in paired A/B runs with alternating execution order.

#### 1. Deterministic Offline Loopback (`pnpm bench`, Zero Provider Jitter)

| Scenario | Baseline Loop | Mosen Harness v2 | Delta |
|---|---:|---:|---:|
| Streaming Early Tools (3 × 200ms reads, 5 reps) | `532 ms` | **`436 ms`** | **`-18.0%`** (`overlapMs = 202 ms`) |
| Transient `ETIMEDOUT` Recovery (5 reps) | `1,072 ms` (3 turns) | **`796 ms` (2 turns)** | **`-25.7%`** (1 fewer LLM turn) |
| 6-Turn Bulky Logs Total LLM Input (3 reps) | `174 KB` | **`112 KB`** | **`-35.6%`** (canonical transcript 100% lossless) |
| Text-Only Baseline Overhead (5 reps) | `24 ms` | `25 ms` | `+1 ms` (within noise) |

#### 2. Live Paired A/B Harness Stress Tests (`deepseek-flash`)

| Scenario | Baseline Loop | Mosen Harness v2 | Measured Gain |
|---|---:|---:|---|
| Malformed Tool Args Rescue (3 paired reps) | `2,020 ms` (3 turns) | **`1,101 ms` (2 turns)** | **`-45.5%` wall time** (`3/3` repaired) |
| Runaway Failing Tool Loop (2 paired reps) | `6,520 ms` (6.5 calls) | **`2,883 ms` (2 calls)** | **`-55.8%` wall time**, `-69%` wasted calls |
| 4-Step 16 KB Log Diagnosis (2 paired reps) | `20,831` inTok (`2/2` accurate) | **`5,454` inTok (`2/2` accurate)** | **`-73.8%` input tokens** with 100% accuracy |
| Flaky `ETIMEDOUT` Read API (5 paired reps) | `1,134 ms` · 3 turns · `593` inTok | **`1,023 ms` · 2 turns · `420` inTok** | **`-9.8%` wall**, **`-29.2%` input tokens** |
| Read (500ms) + Long Write Same Turn (5 paired reps) | `2,808 ms` | `2,910 ms` *(note 1)* | **`502 ms` I/O overlapped inside stream** |

> *Note 1: On live hosted APIs, free-form markdown output length varies by ±500 ms across calls, masking a fixed 500 ms read overlap over 5 reps; on slower 1–3 s local grep/build/network reads, the full overlapped I/O latency is saved directly.*

---

### Honest Limitations & Methodology Notes

We publish full caveats alongside our wins so engineers can evaluate Mosen fairly:

1. **Tail Latency (`p95`) vs Claude Code**: While Mosen beat Claude Code on median (`p50`) in 4 of 5 tasks and on `10/15` paired runs (`-12.8%` GeoMean of task medians), Claude Code achieved tighter `p95` tail latency (`80.39 s` vs Mosen `90.16 s`) and slightly lower arithmetic mean (`39.60 s` vs `39.96 s`) due to two slow upstream Round 3 outliers on Mosen (`T3: 77.96 s`, `T5: 118.65 s`).
2. **Native Cold-Start Advantage**: Because `@mosen/cli` runs on Node.js (`101.2 ms`), compiled native CLIs (`grok`, `codex`, `claude` at `~10 ms`) start ~10× faster for bare `--version` invocations. Over real multi-second agent tasks, this ~90 ms startup delta is `<0.3%` of total wall time.
3. **Sample Size & Task Scope**: Track 2 covers `N = 3` rounds × 5 focused Node.js/JS tasks (`15` runs per CLI, `60` total) on a single macOS machine. Larger multi-language benchmarks (e.g., full SWE-bench Verified or Terminal-Bench 2.0 with hundreds of Dockerized tasks) are needed before generalizing to repository-scale C++/Rust/Python monorepos.
4. **Transport Asymmetry with Codex CLI**: `Mosen CLI` and `Claude Code` shared the exact same Anthropic-compatible endpoint, whereas `Codex CLI` used its native Responses API endpoint on the same `gpt-6.2-sol` model.

---

## Quickstart

### 1. Build & Run the `mosen` CLI Locally

```bash
git clone https://github.com/basionwang-bot/mosen-harness.git
cd mosen-harness
pnpm install
pnpm build
pnpm test

# Optional: run deterministic offline harness benchmarks
pnpm bench

# Optional: self-test or run the multi-CLI evaluation suite
python3 benchmarks/cli-eval-suite.py --verify-fixtures

# Launch interactive terminal coding agent
node packages/cli/bin/mosen.mjs
# Or link globally as `mosen`:
ln -sf "$(pwd)/packages/cli/bin/mosen.mjs" ~/.local/bin/mosen
mosen
```

### 2. Configure Your Model (Claude Code-Compatible)

`mosen` automatically detects standard environment variables or `~/.mosen/settings.json`:

```bash
# Any supported provider key works out of the box:
export DEEPSEEK_API_KEY="sk-..."
# or ANTHROPIC_API_KEY (+ optional ANTHROPIC_BASE_URL)
# or OPENAI_API_KEY (+ optional OPENAI_BASE_URL)
# or OPENROUTER_API_KEY
# or GEMINI_API_KEY

mosen                                  # Interactive TUI
mosen -p "summarize this repository"   # Single-shot print mode
mosen -c                               # Continue last session in this directory
mosen --model deepseek/deepseek-v4-pro --thinking high
```

Inside the interactive UI (**Monolith Editorial** design — box-less Swiss typography, Warm Clay accent, dark & light terminal adaptation):
- `/` — Opens a live interactive command popover right below the composer (navigate with ↑/↓, complete with Tab, execute with Enter)
- `/model` — Scrollable, type-to-filter model picker (supports custom curated pickers in `~/.mosen/settings.json`)
- `/thinking <off|low|medium|high>` — Adjust reasoning effort live
- `/theme <auto|dark|light>` — Switch terminal palette live (auto-detects light/dark terminals)
- `/metrics` — Inspect speculative early runs, overlapped ms, repairs, retries, and context savings
- `/permissions <ask|auto>` — Toggle LCS hunk-diff & bash approval cards
- `/sessions` / `/resume` — Browse and resume saved sessions
- `Esc` / `Ctrl+C` — Instant mid-stream abort

### 3. Use `@mosen/harness` as a TypeScript SDK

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

---

## License & Acknowledgments

- Licensed under the **Apache License 2.0** ([LICENSE](./LICENSE)).
- Multi-provider streaming wire adapters and model catalog are powered by [`@earendil-works/pi-ai`](https://github.com/earendil-works/pi) (MIT License). `@mosen/harness` itself has **zero** dependency on `@earendil-works/pi-agent-core`.
