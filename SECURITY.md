# Security Policy

## Reporting a Vulnerability

If you discover a security vulnerability in `@mosen/harness` or `@mosen/cli` (such as prototype pollution in schema repair, command approval bypasses, path traversal, or credential leakage), please report it responsibly via GitHub Security Advisories on this repository rather than opening a public issue.

## Security Design Principles

- **Explicit Mutating Approval Gate**: Interactive `@mosen/cli` sessions gate `edit_file`, `write_file`, and `bash` behind explicit approval cards unless `--dangerously-skip-permissions` or `/permissions auto` is explicitly enabled.
- **No Speculative Side Effects**: Only tools explicitly marked `readOnly: true`, `idempotent: true`, and `speculativeSafe: true` are eligible for mid-stream speculative execution.
- **Safe Schema Repair**: Lazy argument repair blocks `__proto__`, `constructor`, and `prototype` keys and refuses ambiguous field mappings.
- **Local Credential Permissions**: `~/.mosen/settings.json` is written with POSIX `0600` permissions inside a `0700` directory.
