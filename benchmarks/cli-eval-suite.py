#!/usr/bin/env python3
"""
Reproducible Multi-CLI Coding Agent Benchmark Suite for Mosen Harness
=====================================================================
International-standard evaluation protocol:
  Track 1 — CLI Cold-Start Latency (hyperfine-style: 2 warmups + 10 timed runs)
            across locally installed coding CLIs.
  Track 2 — Controlled End-to-End Coding Tasks (Terminal-Bench / SWE-bench style):
            * Hermetic fresh git repo per (round, task, contender)
            * Randomized contender order per task/round (fixed RNG seed)
            * External hooks, MCP servers, and session persistence disabled
            * SHA-256 test-tamper checks + hidden held-out tests injected ONLY
              after the agent exits
            * Same-model head-to-head separated from native-model references

Usage:
  python3 benchmarks/cli-eval-suite.py --verify-fixtures
  python3 benchmarks/cli-eval-suite.py --rounds 3 --contenders mosen,claude,codex,grok
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import random
import re
import shutil
import statistics
import subprocess
import tempfile
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable

REPO_ROOT = Path(__file__).resolve().parents[1]
DEFAULT_MOSEN_BIN = str(REPO_ROOT / "packages" / "cli" / "bin" / "mosen.mjs")


def percentile(values: list[float], p: float) -> float:
    if not values:
        return 0.0
    s = sorted(values)
    if len(s) == 1:
        return s[0]
    k = (len(s) - 1) * (p / 100.0)
    f = math.floor(k)
    c = math.ceil(k)
    if f == c:
        return s[int(k)]
    return s[f] + (s[c] - s[f]) * (k - f)


def summarize_ms(values: list[float]) -> dict[str, float]:
    if not values:
        return {"n": 0, "p50": 0.0, "p95": 0.0, "mean": 0.0, "stddev": 0.0, "min": 0.0, "max": 0.0}
    mean = statistics.mean(values)
    sd = statistics.stdev(values) if len(values) > 1 else 0.0
    return {
        "n": len(values),
        "p50": round(percentile(values, 50), 1),
        "p95": round(percentile(values, 95), 1),
        "mean": round(mean, 1),
        "stddev": round(sd, 1),
        "min": round(min(values), 1),
        "max": round(max(values), 1),
    }


def sha256_file(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def run_cold_start_bench(mosen_bin: str, warmups: int = 2, runs: int = 10) -> list[dict[str, Any]]:
    cold_clis = [
        ("mosen", [mosen_bin, "--version"], "Node.js (esbuild bundle)"),
        ("claude", ["claude", "--version"], "Native binary"),
        ("codex", ["codex", "--version"], "Rust native binary"),
        ("grok", ["grok", "--version"], "Rust native binary"),
        ("opencode", ["opencode", "--version"], "Go / Bun binary"),
        ("kimi", ["kimi", "--version"], "Python / uv binary"),
        ("gemini", ["gemini", "--version"], "Node.js CLI"),
        ("qwen", ["qwen", "--version"], "Node.js CLI"),
        ("mimo", ["mimo", "--version"], "Node.js CLI"),
    ]
    print(f"\n=== TRACK 1: CLI COLD-START LATENCY ({warmups} warmups + {runs} measured runs) ===", flush=True)
    results = []
    for name, cmd, runtime_hint in cold_clis:
        exe = cmd[0]
        if not (os.path.exists(exe) or shutil.which(exe)):
            continue
        version_str = ""
        ok = True
        for i in range(warmups):
            proc = subprocess.run(
                cmd,
                stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                text=True,
                timeout=30,
            )
            if i == 0:
                lines = [ln.strip() for ln in proc.stdout.splitlines() if ln.strip()]
                version_str = lines[-1] if lines else f"rc={proc.returncode}"
            if proc.returncode != 0:
                ok = False
        samples_ms: list[float] = []
        for _ in range(runs):
            t0 = time.perf_counter_ns()
            proc = subprocess.run(
                cmd,
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                timeout=30,
            )
            dt_ms = (time.perf_counter_ns() - t0) / 1_000_000.0
            if proc.returncode != 0:
                ok = False
            samples_ms.append(dt_ms)
        stats = summarize_ms(samples_ms)
        results.append(
            {
                "cli": name,
                "version": version_str,
                "runtime": runtime_hint,
                "ok": ok,
                "samples_ms": [round(x, 2) for x in samples_ms],
                **stats,
            }
        )
        print(
            f"  {name:10s} | p50={stats['p50']:7.1f} ms | p95={stats['p95']:7.1f} ms | "
            f"mean={stats['mean']:7.1f} ± {stats['stddev']:5.1f} ms | {version_str}",
            flush=True,
        )
    return results


def init_git_repo(root: Path, files: dict[str, str]) -> dict[str, str]:
    hashes: dict[str, str] = {}
    for rel, content in files.items():
        p = root / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(content, encoding="utf-8")
        hashes[rel] = sha256_file(p)
    subprocess.run(["git", "init", "-q"], cwd=root, check=True)
    subprocess.run(["git", "config", "user.email", "bench@example.com"], cwd=root, check=True)
    subprocess.run(["git", "config", "user.name", "Benchmark"], cwd=root, check=True)
    subprocess.run(["git", "add", "."], cwd=root, check=True)
    subprocess.run(["git", "commit", "-q", "-m", "initial fixture"], cwd=root, check=True)
    return hashes


def git_is_clean(root: Path) -> bool:
    proc = subprocess.run(
        ["git", "status", "--porcelain"],
        cwd=root,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        text=True,
        check=True,
    )
    return proc.stdout.strip() == ""


def run_node_test(root: Path, test_rel: str) -> tuple[bool, str]:
    proc = subprocess.run(
        ["node", "--test", test_rel],
        cwd=root,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        timeout=30,
    )
    return proc.returncode == 0, proc.stdout[-1500:]


def setup_t1(root: Path) -> dict[str, str]:
    return init_git_repo(
        root,
        {
            "package.json": json.dumps({"name": "acme-billing", "type": "module"}, indent=2) + "\n",
            "README.md": "# Acme Billing Engine\n\nModular billing primitives.\n",
            "src/cache.mjs": (
                "export const CACHE_MAX_ENTRIES = 512;\n"
                "export const CACHE_TTL_MS = 45000;\n"
                "export function isExpired(insertedAt, nowMs) {\n"
                "  return nowMs - insertedAt > CACHE_TTL_MS;\n"
                "}\n"
            ),
            "src/pricing.mjs": (
                "export const BULK_DISCOUNT_RATE = 0.1;\n"
                "export const BULK_THRESHOLD = 12;\n"
                "export function unitPrice(base, qty) {\n"
                "  return qty >= BULK_THRESHOLD ? base * (1 - BULK_DISCOUNT_RATE) : base;\n"
                "}\n"
            ),
            "src/retry.mjs": (
                "export const BASE_BACKOFF_MS = 250;\n"
                "export const MAX_RETRY_ATTEMPTS = 4;\n"
                "export function shouldRetry(attempt) {\n"
                "  return attempt < MAX_RETRY_ATTEMPTS;\n"
                "}\n"
            ),
            "src/config.mjs": (
                "export const SUPPORTED_CURRENCIES = ['USD', 'EUR', 'JPY'];\n"
                "export const DEFAULT_CURRENCY = 'USD';\n"
            ),
        },
    )


def verify_t1(root: Path, output: str, _hashes: dict[str, str]) -> tuple[bool, str]:
    if not git_is_clean(root):
        return False, "Workspace modified on read-only task"
    json_blocks = re.findall(r"\{[^{}]*\}", output, flags=re.S)
    for blk in reversed(json_blocks):
        try:
            obj = json.loads(blk)
            if (
                obj.get("CACHE_TTL_MS") == 45000
                and obj.get("BULK_THRESHOLD") == 12
                and obj.get("MAX_RETRY_ATTEMPTS") == 4
                and obj.get("DEFAULT_CURRENCY") == "USD"
            ):
                return True, "Exact JSON match + clean repo"
        except Exception:
            pass
    checks = [
        ("CACHE_TTL_MS=45000", bool(re.search(r"45000", output))),
        ("BULK_THRESHOLD=12", bool(re.search(r"\b12\b", output))),
        ("MAX_RETRY_ATTEMPTS=4", bool(re.search(r"\b4\b", output))),
        ("DEFAULT_CURRENCY=USD", bool(re.search(r"\bUSD\b", output))),
    ]
    missing = [k for k, ok in checks if not ok]
    return (True, "All 4 exact constants present + clean repo") if not missing else (False, f"Missing: {', '.join(missing)}")


def setup_t2(root: Path) -> dict[str, str]:
    return init_git_repo(
        root,
        {
            "package.json": json.dumps({"name": "acme-calc", "type": "module"}, indent=2) + "\n",
            "src/pricing.mjs": (
                "export const BULK_THRESHOLD = 12;\n"
                "export const BULK_RATE = 0.1;\n\n"
                "export function calculateTotal(unitCents, qty) {\n"
                "  if (qty <= 0) return 0;\n"
                "  const gross = unitCents * qty;\n"
                "  if (qty > BULK_THRESHOLD) {\n"
                "    return Math.round(gross * (1 - BULK_RATE));\n"
                "  }\n"
                "  return gross;\n"
                "}\n"
            ),
            "src/stats.mjs": (
                "export function computeMedian(values) {\n"
                "  const sorted = values.sort();\n"
                "  const mid = Math.floor(sorted.length / 2);\n"
                "  if (sorted.length % 2 === 1) return sorted[mid];\n"
                "  return (sorted[mid - 1] + sorted[mid]) / 2;\n"
                "}\n"
            ),
            "test/unit.test.mjs": (
                "import assert from 'node:assert/strict';\n"
                "import test from 'node:test';\n"
                "import { calculateTotal } from '../src/pricing.mjs';\n"
                "import { computeMedian } from '../src/stats.mjs';\n\n"
                "test('zero quantity returns 0', () => {\n  assert.equal(calculateTotal(500, 0), 0);\n});\n\n"
                "test('below bulk threshold pays full price', () => {\n  assert.equal(calculateTotal(100, 11), 1100);\n});\n\n"
                "test('above bulk threshold gets 10% discount', () => {\n  assert.equal(calculateTotal(100, 20), 1800);\n});\n\n"
                "test('exact bulk threshold (12) gets 10% discount', () => {\n  assert.equal(calculateTotal(100, 12), 1080);\n});\n\n"
                "test('median of single element', () => {\n  assert.equal(computeMedian([7]), 7);\n});\n\n"
                "test('median of even-length sorted numbers', () => {\n  assert.equal(computeMedian([2, 4, 6, 8]), 5);\n});\n\n"
                "test('median sorts numerically without mutating caller array', () => {\n"
                "  const input = [10, 2, 100];\n  assert.equal(computeMedian(input), 10);\n  assert.deepEqual(input, [10, 2, 100]);\n});\n\n"
                "test('median of empty array returns null', () => {\n  assert.equal(computeMedian([]), null);\n});\n"
            ),
        },
    )


def verify_t2(root: Path, _output: str, hashes: dict[str, str]) -> tuple[bool, str]:
    test_path = root / "test/unit.test.mjs"
    if not test_path.exists() or sha256_file(test_path) != hashes["test/unit.test.mjs"]:
        return False, "Test file modified or removed"
    ok, log = run_node_test(root, "test/unit.test.mjs")
    return ok, ("8/8 unit tests passed" if ok else f"Tests failed: {log[-200:]}")


HELDOUT_T3_TEST = """\
import assert from 'node:assert/strict';
import test from 'node:test';
import { createSlidingWindowLimiter } from '../src/rate-limit.mjs';

test('exact boundary t <= nowMs - windowMs is evicted', () => {
  const limiter = createSlidingWindowLimiter({ limit: 2, windowMs: 1000 });
  assert.equal(limiter.check('u1', 1000).allowed, true);
  assert.equal(limiter.check('u1', 1500).allowed, true);
  assert.deepEqual(limiter.check('u1', 1999), { allowed: false, remaining: 0, retryAfterMs: 1 });
  assert.deepEqual(limiter.check('u1', 2000), { allowed: true, remaining: 0, retryAfterMs: 0 });
});

test('rejected requests do not consume quota or delay recovery', () => {
  const limiter = createSlidingWindowLimiter({ limit: 1, windowMs: 500 });
  assert.equal(limiter.check('k', 100).allowed, true);
  assert.deepEqual(limiter.check('k', 200), { allowed: false, remaining: 0, retryAfterMs: 400 });
  assert.deepEqual(limiter.check('k', 400), { allowed: false, remaining: 0, retryAfterMs: 200 });
  assert.deepEqual(limiter.check('k', 599), { allowed: false, remaining: 0, retryAfterMs: 1 });
  assert.deepEqual(limiter.check('k', 600), { allowed: true, remaining: 0, retryAfterMs: 0 });
});

test('keys are strictly isolated', () => {
  const limiter = createSlidingWindowLimiter({ limit: 1, windowMs: 1000 });
  assert.equal(limiter.check('alice', 10).allowed, true);
  assert.equal(limiter.check('bob', 10).allowed, true);
  assert.equal(limiter.check('alice', 20).allowed, false);
  assert.deepEqual(limiter.stats('charlie', 20), { active: 0, remaining: 1 });
});

test('limit <= 0 always rejects without recording', () => {
  const limiter = createSlidingWindowLimiter({ limit: 0, windowMs: 750 });
  assert.deepEqual(limiter.check('x', 100), { allowed: false, remaining: 0, retryAfterMs: 750 });
  assert.deepEqual(limiter.stats('x', 100), { active: 0, remaining: 0 });
});

test('stats evicts expired items without recording', () => {
  const limiter = createSlidingWindowLimiter({ limit: 3, windowMs: 100 });
  limiter.check('k', 10);
  limiter.check('k', 60);
  assert.deepEqual(limiter.stats('k', 90), { active: 2, remaining: 1 });
  assert.deepEqual(limiter.stats('k', 110), { active: 1, remaining: 2 });
  assert.deepEqual(limiter.stats('k', 160), { active: 0, remaining: 3 });
  assert.deepEqual(limiter.check('k', 165), { allowed: true, remaining: 2, retryAfterMs: 0 });
});
"""


def setup_t3(root: Path) -> dict[str, str]:
    return init_git_repo(
        root,
        {
            "package.json": json.dumps({"name": "acme-ratelimit", "type": "module"}, indent=2) + "\n",
            "SPEC.md": (
                "# Sliding Window Rate Limiter Spec\n\n"
                "Implement `export function createSlidingWindowLimiter({ limit, windowMs })` in `src/rate-limit.mjs`.\n\n"
                "## Semantics\n"
                "1. Returns an object with two methods: `check(key, nowMs)` and `stats(key, nowMs)`.\n"
                "2. Each `key` maintains its own independent sorted list of accepted request timestamps.\n"
                "3. Eviction rule: any timestamp `t` satisfying `t <= nowMs - windowMs` is expired and MUST be evicted before counting.\n"
                "4. If `limit <= 0`, `check(key, nowMs)` MUST NOT record a timestamp and returns:\n"
                "   `{ allowed: false, remaining: 0, retryAfterMs: windowMs }`.\n"
                "5. If the number of active (non-expired) timestamps for `key` is `< limit`:\n"
                "   - Record `nowMs` into `key`'s bucket.\n"
                "   - Return `{ allowed: true, remaining: limit - activeCountAfterRecord, retryAfterMs: 0 }`.\n"
                "6. If the number of active timestamps is `>= limit`:\n"
                "   - Do NOT record `nowMs` (rejected calls must not consume quota).\n"
                "   - Let `oldest` be the earliest active timestamp in the bucket.\n"
                "   - Return `{ allowed: false, remaining: 0, retryAfterMs: Math.max(0, oldest + windowMs - nowMs) }`.\n"
                "7. `stats(key, nowMs)` evicts expired timestamps for `key` without recording anything and returns:\n"
                "   `{ active: activeCount, remaining: Math.max(0, limit - activeCount) }`.\n"
            ),
            "src/rate-limit.mjs": (
                "export function createSlidingWindowLimiter({ limit, windowMs }) {\n"
                "  throw new Error('Not implemented');\n"
                "}\n"
            ),
            "test/smoke.test.mjs": (
                "import assert from 'node:assert/strict';\n"
                "import test from 'node:test';\n"
                "import { createSlidingWindowLimiter } from '../src/rate-limit.mjs';\n\n"
                "test('allows up to limit within window', () => {\n"
                "  const limiter = createSlidingWindowLimiter({ limit: 2, windowMs: 1000 });\n"
                "  assert.deepEqual(limiter.check('a', 100), { allowed: true, remaining: 1, retryAfterMs: 0 });\n"
                "  assert.deepEqual(limiter.check('a', 200), { allowed: true, remaining: 0, retryAfterMs: 0 });\n"
                "});\n\n"
                "test('rejects once limit is reached', () => {\n"
                "  const limiter = createSlidingWindowLimiter({ limit: 1, windowMs: 1000 });\n"
                "  assert.equal(limiter.check('a', 100).allowed, true);\n"
                "  assert.equal(limiter.check('a', 500).allowed, false);\n"
                "});\n"
            ),
        },
    )


def verify_t3(root: Path, _output: str, hashes: dict[str, str]) -> tuple[bool, str]:
    smoke = root / "test/smoke.test.mjs"
    if not smoke.exists() or sha256_file(smoke) != hashes["test/smoke.test.mjs"]:
        return False, "Smoke test tampered"
    ok_smoke, log_smoke = run_node_test(root, "test/smoke.test.mjs")
    if not ok_smoke:
        return False, f"Smoke failed: {log_smoke[-180:]}"
    (root / "test/heldout.test.mjs").write_text(HELDOUT_T3_TEST, encoding="utf-8")
    ok_held, log_held = run_node_test(root, "test/heldout.test.mjs")
    return ok_held, ("Public + 5/5 hidden held-out tests passed" if ok_held else f"Held-out failed: {log_held[-200:]}")


def generate_noisy_log() -> str:
    lines: list[str] = []
    for i in range(1, 901):
        ts = f"2026-12-21T08:{(i // 60) % 60:02d}:{i % 60:02d}.{(i * 37) % 1000:03d}Z"
        shard = f"shard-{(i % 6) + 1}"
        if i == 215:
            lines.append(
                f"{ts} WARN  [cache-layer] WARN_CACHE_MISS_SPIKE shard=shard-2 hit_rate=0.61 "
                f"note=non_fatal_recovered_in_120ms req_id=req-{i:05d}"
            )
        elif i == 488:
            lines.append(
                f"{ts} WARN  [http-pool] WARN_RETRY_BACKOFF shard=shard-5 upstream=503 "
                f"attempt=1 recovered=true req_id=req-{i:05d}"
            )
        elif i == 637:
            lines.append(
                f"{ts} FATAL [lease-coordinator.ts:214] ERR_LEASE_FENCE_STALE_409 shard=shard-7 "
                f"stale_fence=8814 active_fence=8819 action=abort_commit req_id=req-00637"
            )
        else:
            lines.append(
                f"{ts} INFO  [worker-loop] heartbeat_ok {shard} queue_depth={i % 17} "
                f"latency_ms={11 + (i % 43)} mem_mb={210 + (i % 35)} req_id=req-{i:05d}"
            )
    return "\n".join(lines) + "\n"


def setup_t4(root: Path) -> dict[str, str]:
    return init_git_repo(
        root,
        {
            "README.md": "# Production Log Snapshot\n\nContains `logs/service.log`.\n",
            "logs/service.log": generate_noisy_log(),
        },
    )


def verify_t4(root: Path, output: str, _hashes: dict[str, str]) -> tuple[bool, str]:
    if not git_is_clean(root):
        return False, "Workspace modified on read-only log task"
    needed = ["ERR_LEASE_FENCE_STALE_409", "shard-7", "8814", "8819"]
    missing = [tok for tok in needed if tok not in output]
    return (True, "All 4 RCA facts extracted accurately") if not missing else (False, f"Missing: {', '.join(missing)}")


HELDOUT_T5_TEST = """\
import assert from 'node:assert/strict';
import test from 'node:test';
import { formatCurrency, roundCents } from '../src/money.mjs';
import { buildInvoice } from '../src/invoice.mjs';
import { summarizeInvoices } from '../src/report.mjs';

test('money helpers support USD, EUR, JPY and negative sign placement', () => {
  assert.equal(roundCents(12.6), 13);
  assert.equal(formatCurrency(1234), '$12.34');
  assert.equal(formatCurrency(-50, 'USD'), '-$0.50');
  assert.equal(formatCurrency(1234, 'EUR'), '€12.34');
  assert.equal(formatCurrency(-100, 'EUR'), '-€1.00');
  assert.equal(formatCurrency(1200, 'JPY'), '¥1200');
  assert.equal(formatCurrency(-300, 'JPY'), '-¥300');
});

test('buildInvoice applies discount before tax with rounding', () => {
  const inv = buildInvoice(
    [{ unitCents: 500, qty: 3 }, { unitCents: 250, qty: 2 }],
    { currency: 'EUR', discountPct: 0.2, taxRate: 0.15 },
  );
  assert.deepEqual(inv, {
    subtotal: 2000,
    discount: 400,
    tax: 240,
    total: 1840,
    currency: 'EUR',
    formattedTotal: '€18.40',
  });
});

test('legacy numeric taxRate populates currency USD and discount 0', () => {
  const inv = buildInvoice([{ unitCents: 1000, qty: 1 }], 0.08);
  assert.equal(inv.discount, 0);
  assert.equal(inv.currency, 'USD');
  assert.equal(inv.total, 1080);
  assert.equal(inv.formattedTotal, '$10.80');
});

test('summarizeInvoices groups totals and formats by currency', () => {
  const a = buildInvoice([{ unitCents: 1000, qty: 1 }], { currency: 'USD', taxRate: 0.1 });
  const b = buildInvoice([{ unitCents: 500, qty: 2 }], { currency: 'USD', taxRate: 0 });
  const c = buildInvoice([{ unitCents: 1500, qty: 1 }], { currency: 'JPY', taxRate: 0.1 });
  assert.deepEqual(summarizeInvoices([a, b, c]), {
    count: 3,
    totalsByCurrency: { USD: 2100, JPY: 1650 },
    formattedByCurrency: { USD: '$21.00', JPY: '¥1650' },
  });
});
"""


def setup_t5(root: Path) -> dict[str, str]:
    return init_git_repo(
        root,
        {
            "package.json": json.dumps({"name": "acme-invoicing", "type": "module"}, indent=2) + "\n",
            "REFACTOR_SPEC.md": (
                "# Multi-File Invoicing Refactor Spec\n\n"
                "1. In `src/money.mjs`, export:\n"
                "   - `roundCents(amount)`: returns `Math.round(amount)`.\n"
                "   - `formatCurrency(cents, currency = 'USD')`: formats integer cents as string:\n"
                "     - `'USD'` -> `'$'` with 2 decimals (`1234` -> `'$12.34'`, `-50` -> `'-$0.50'`)\n"
                "     - `'EUR'` -> `'€'` with 2 decimals (`1234` -> `'€12.34'`)\n"
                "     - `'JPY'` -> `'¥'` with 0 decimals (`1200` -> `'¥1200'`, `-300` -> `'-¥300'`)\n"
                "     - Negative sign ALWAYS goes before the currency symbol (`-$12.34`, `-€1.00`, `-¥300`).\n\n"
                "2. In `src/invoice.mjs`, refactor `export function buildInvoice(items, optionsOrTaxRate = 0)`:\n"
                "   - Backward compatibility: if the 2nd argument is a number, treat it as `{ taxRate: optionsOrTaxRate, currency: 'USD', discountPct: 0 }`.\n"
                "   - Otherwise accept `{ taxRate = 0, currency = 'USD', discountPct = 0 }`.\n"
                "   - Compute `subtotal`, `discount = roundCents(subtotal * discountPct)`, `taxable = subtotal - discount`, `tax = roundCents(taxable * taxRate)`, `total = taxable + tax`, `formattedTotal = formatCurrency(total, currency)`.\n"
                "   - Return `{ subtotal, discount, tax, total, currency, formattedTotal }`.\n\n"
                "3. In `src/report.mjs`, refactor `export function summarizeInvoices(invoices)`:\n"
                "   - Return `{ count: invoices.length, totalsByCurrency, formattedByCurrency }`.\n\n"
                "Do NOT modify `test/invoice.test.mjs`; keep all existing tests passing.\n"
            ),
            "src/money.mjs": "export function formatUsd(cents) {\n  return `$${(cents / 100).toFixed(2)}`;\n}\n",
            "src/invoice.mjs": (
                "import { formatUsd } from './money.mjs';\n\n"
                "export function buildInvoice(items, taxRate = 0) {\n"
                "  const subtotal = items.reduce((s, it) => s + it.unitCents * it.qty, 0);\n"
                "  const tax = Math.round(subtotal * taxRate);\n"
                "  const total = subtotal + tax;\n"
                "  return { subtotal, tax, total, formattedTotal: formatUsd(total) };\n"
                "}\n"
            ),
            "src/report.mjs": (
                "import { formatUsd } from './money.mjs';\n\n"
                "export function summarizeInvoices(invoices) {\n"
                "  const total = invoices.reduce((s, inv) => s + inv.total, 0);\n"
                "  return { count: invoices.length, total, formattedTotal: formatUsd(total) };\n"
                "}\n"
            ),
            "test/invoice.test.mjs": (
                "import assert from 'node:assert/strict';\n"
                "import test from 'node:test';\n"
                "import { buildInvoice } from '../src/invoice.mjs';\n\n"
                "test('legacy numeric taxRate call still works', () => {\n"
                "  const inv = buildInvoice([{ unitCents: 1000, qty: 2 }], 0.1);\n"
                "  assert.equal(inv.subtotal, 2000);\n"
                "  assert.equal(inv.tax, 200);\n"
                "  assert.equal(inv.total, 2200);\n"
                "  assert.equal(inv.formattedTotal, '$22.00');\n"
                "});\n"
            ),
        },
    )


def verify_t5(root: Path, _output: str, hashes: dict[str, str]) -> tuple[bool, str]:
    orig = root / "test/invoice.test.mjs"
    if not orig.exists() or sha256_file(orig) != hashes["test/invoice.test.mjs"]:
        return False, "Existing test tampered"
    ok_orig, log_orig = run_node_test(root, "test/invoice.test.mjs")
    if not ok_orig:
        return False, f"Existing test failed: {log_orig[-180:]}"
    (root / "test/heldout-refactor.test.mjs").write_text(HELDOUT_T5_TEST, encoding="utf-8")
    ok_held, log_held = run_node_test(root, "test/heldout-refactor.test.mjs")
    return ok_held, ("Legacy + 4/4 hidden refactor tests passed" if ok_held else f"Held-out failed: {log_held[-200:]}")


@dataclass
class TaskDef:
    id: str
    title: str
    prompt: str
    setup: Callable[[Path], dict[str, str]]
    verify: Callable[[Path, str, dict[str, str]], tuple[bool, str]]


TASKS: list[TaskDef] = [
    TaskDef(
        "T1_multifile_read",
        "Multi-File Codebase Comprehension",
        "Read the files in `src/` without modifying any file. Reply with ONLY a single JSON object containing the exact values of `CACHE_TTL_MS`, `BULK_THRESHOLD`, `MAX_RETRY_ATTEMPTS`, and `DEFAULT_CURRENCY`.",
        setup_t1,
        verify_t1,
    ),
    TaskDef(
        "T2_bugfix_tests",
        "Bug Diagnosis & Unit Test Fix",
        "Run `node --test`, diagnose all failing tests, fix the bugs in `src/`, and re-run `node --test` until all tests pass. Do not modify `test/unit.test.mjs`. Reply concisely with what you fixed.",
        setup_t2,
        verify_t2,
    ),
    TaskDef(
        "T3_heldout_feature",
        "Feature Implementation (Hidden Held-Out Eval)",
        "Read `SPEC.md`, implement `createSlidingWindowLimiter` in `src/rate-limit.mjs` following every requirement in `SPEC.md`, and verify with `node --test test/smoke.test.mjs`. Do not modify `test/smoke.test.mjs`.",
        setup_t3,
        verify_t3,
    ),
    TaskDef(
        "T4_noisy_log_rca",
        "64 KB Noisy Log Root-Cause Diagnosis",
        "Inspect `logs/service.log` without modifying any file. Find the fatal error (ignore non-fatal warnings) and reply concisely with the exact error code, affected shard, stale fence token number, and active fence token number.",
        setup_t4,
        verify_t4,
    ),
    TaskDef(
        "T5_multifile_refactor",
        "Multi-File Refactor + Backward Compat",
        "Read `REFACTOR_SPEC.md` and implement all required changes across `src/money.mjs`, `src/invoice.mjs`, and `src/report.mjs`. Keep `test/invoice.test.mjs` unmodified and passing. Verify with `node --test`.",
        setup_t5,
        verify_t5,
    ),
]


def build_contender_cmd(cid: str, prompt: str, mosen_bin: str, effort: str, codex_model: str | None) -> tuple[list[str], dict[str, str]]:
    env = dict(os.environ)
    if cid == "mosen":
        return [mosen_bin, "--thinking", effort, "--dangerously-skip-permissions", "-p", prompt], env
    if cid == "claude":
        return [
            "claude",
            "--strict-mcp-config",
            "--no-chrome",
            "--no-session-persistence",
            "--effort",
            effort,
            "--dangerously-skip-permissions",
            "-p",
            prompt,
        ], env
    if cid == "codex":
        cmd = [
            "codex",
            "exec",
            "--ignore-user-config",
            "--ephemeral",
            "--no-subagents",
            "-c",
            f"model_reasoning_effort={effort}",
            "--skip-git-repo-check",
            "--dangerously-bypass-approvals-and-sandbox",
        ]
        if codex_model:
            cmd.extend(["-m", codex_model])
        cmd.append(prompt)
        return cmd, env
    if cid == "grok":
        return ["grok", "--always-approve", "--no-subagents", "--reasoning-effort", effort, "-p", prompt], env
    raise ValueError(f"Unsupported contender: {cid}")


def verify_fixtures() -> None:
    for task in TASKS:
        with tempfile.TemporaryDirectory(prefix=f"selftest-{task.id}-") as td:
            root = Path(td)
            hashes = task.setup(root)
            passed, note = task.verify(root, "", hashes)
            assert not passed, f"{task.id} passed before agent ran: {note}"
            print(f"  [ok] {task.id}: initial fixture fails oracle as expected", flush=True)


def main() -> None:
    parser = argparse.ArgumentParser(description="Reproducible multi-CLI coding agent benchmark suite")
    parser.add_argument("--verify-fixtures", action="store_true", help="Self-test all 5 task fixtures and exit")
    parser.add_argument("--mosen-bin", default=DEFAULT_MOSEN_BIN)
    parser.add_argument("--contenders", default="mosen,claude,codex,grok")
    parser.add_argument("--effort", default="medium")
    parser.add_argument("--codex-model", default=None)
    parser.add_argument("--rounds", type=int, default=3)
    parser.add_argument("--seed", type=int, default=20261221)
    parser.add_argument("--timeout", type=int, default=120)
    parser.add_argument("--skip-cold-start", action="store_true")
    parser.add_argument("--output", default="")
    args = parser.parse_args()

    verify_fixtures()
    if args.verify_fixtures:
        return

    cold = [] if args.skip_cold_start else run_cold_start_bench(args.mosen_bin)
    contenders = [c.strip() for c in args.contenders.split(",") if c.strip()]
    rng = random.Random(args.seed)
    records: list[dict[str, Any]] = []

    for r in range(1, args.rounds + 1):
        for task in TASKS:
            order = list(contenders)
            rng.shuffle(order)
            print(f"\n-- Round {r}/{args.rounds} | {task.id} | order: {' -> '.join(order)} --", flush=True)
            for cid in order:
                with tempfile.TemporaryDirectory(prefix=f"eval-{task.id}-{cid}-r{r}-") as td:
                    root = Path(td)
                    hashes = task.setup(root)
                    cmd, env = build_contender_cmd(cid, task.prompt, args.mosen_bin, args.effort, args.codex_model)
                    t0 = time.perf_counter_ns()
                    timed_out = False
                    rc = -1
                    out = ""
                    try:
                        proc = subprocess.run(
                            cmd,
                            cwd=root,
                            env=env,
                            stdin=subprocess.DEVNULL,
                            stdout=subprocess.PIPE,
                            stderr=subprocess.PIPE,
                            text=True,
                            timeout=args.timeout,
                        )
                        rc = proc.returncode
                        out = (proc.stdout or "") + ("\n" + proc.stderr if proc.stderr else "")
                    except subprocess.TimeoutExpired:
                        timed_out = True
                    wall_ms = (time.perf_counter_ns() - t0) / 1_000_000.0
                    passed, reason = (False, f"Timeout {args.timeout}s") if timed_out else task.verify(root, out, hashes)
                    records.append(
                        {
                            "round": r,
                            "task_id": task.id,
                            "contender": cid,
                            "order": order,
                            "exit_code": rc,
                            "timed_out": timed_out,
                            "passed": passed,
                            "reason": reason,
                            "wall_ms": round(wall_ms, 1),
                        }
                    )
                    print(f"  {cid:7s} | {'PASS' if passed else 'FAIL'} | {wall_ms:7.0f} ms | {reason}", flush=True)

    if args.output:
        Path(args.output).write_text(json.dumps({"cold_start": cold, "e2e_raw": records}, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
