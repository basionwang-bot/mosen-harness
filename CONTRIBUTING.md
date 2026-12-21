# Contributing to Mosen Harness

Thank you for your interest in contributing to **Mosen Harness** (`@mosen/harness` and `@mosen/cli`).

## Development Workflow

```bash
pnpm install
pnpm lint
pnpm build
pnpm check
pnpm test
pnpm bench
```

## Guidelines

1. **Zero dependency on `@earendil-works/pi-agent-core`**: Keep `@mosen/harness` clean-room and self-contained; multi-provider wire protocols live in `@earendil-works/pi-ai`.
2. **Evidence-backed performance changes**: Any change claiming latency or token improvements should include reproducible before/after numbers via `pnpm bench` or `benchmarks/cli-eval-suite.py`.
3. **Deterministic offline tests**: Keep unit and conformance tests deterministic and offline by default.
4. **Formatting**: Run `pnpm format` (Biome) before opening a pull request.
5. **Security & privacy**: Never commit API keys, local paths, or private endpoints.
