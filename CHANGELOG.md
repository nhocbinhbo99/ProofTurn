# Changelog

All notable changes are listed here. The project is pre-release; nothing has been published.

## [Unreleased] — 0.4.0-beta.0

### Changed
- License changed from Apache-2.0 to MIT (ADR 0009). `NOTICE` removed.

### Added
- `command.report.format: jest-json`: test counts from `jest --json --outputFile` (and Vitest `--reporter=json`),
  with the same freshness, minimum, skip and failure rules as JUnit. Claims like "170/170 tests" and a pasted
  "Tests: N passed" line are now extracted.
- `behavior-diff` check: an approved probe runs on the base commit and on the change; every changed output record is
  listed, with `allowChanged` for intended changes and `onChange: fail | review` (ADR 0008).
- CodeQL code scanning workflow (JavaScript/TypeScript; weekly and on pull requests).
- Community files: CODEOWNERS, issue forms, pull request template, Code of Conduct, Dependabot (npm and GitHub Actions).
- Local read-only dashboard (`proofturn dashboard`) with token cookie bootstrap, Host/Origin checks and strict CSP.
- MCP server over stdio (`proofturn mcp`) with read-only tools; `run_verification` behind `--allow-run`.
- GitHub composite Action and CI matrix; CI approval through a pinned portable policy hash (`policy approve --policy-hash`).
- Library entry point (`src/index.ts`) and generated JSON Schemas for policy and task files.
- `examples/tiny-node` and `npm run demo` (honest vs. overclaiming agent).
- README, CLI reference, known limitations, security policy.
- Threat model with T01–T38 test traceability; adversarial integration suite.
- Benchmark (25 synthetic scenarios, three baselines) with raw results; offline packaging smoke test.
- Implementation status report, live provider smoke checklist, portfolio material.

### Fixed
- Artifact findings now name repo-relative source paths and `<artifact>!/<entry>` paths.

## 0.2 — provider integrations

### Changed
- License changed from Apache-2.0 to MIT (ADR 0009). `NOTICE` removed.

### Added
- Hook adapters for Claude Code and Codex (`Stop` event), experimental Antigravity adapter.
- `proofturn integrate` with preview, backup, marked entries and clean removal.
- Bounded feedback controller (manual / balanced / strict), persisted budget, dedupe, no-progress stop, fail-open.
- `proofturn claims import`: compare an agent's completion text with observed evidence.

## 0.1 — local verification engine

### Changed
- License changed from Apache-2.0 to MIT (ADR 0009). `NOTICE` removed.

### Added
- Policy schema with strict YAML loading, human approval fingerprint stored outside the repo.
- Task contracts with criteria, waivers, human finish/reject.
- Checks: git-scope, command (+ JUnit), test-integrity, regression-proof, json-key-parity, file-exists, file-hash,
  artifact-manifest (ZIP), receipt, manual.
- Safe runner (no shell, minimal env, PATH hardening, tree kill, bounded capture, redaction).
- Evidence store with locking, atomic writes, retention; terminal, JSON, Markdown and HTML reports.
