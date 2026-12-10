# Implementation / release readiness report

Date: 2026-12-10. Everything below was executed on one Windows 11 machine unless a row says otherwise.
Labels: **VERIFIED** = executed here with the evidence named; **NOT TESTED** = code exists, not executed in that
setting; **BLOCKED** = needs the owner or an external system.

## Status

- Current version / commit: `0.4.0-beta.0`, branch `main`, local repository only (nothing pushed or published).
- Phase 0: done. Research, competitor and name check, provider matrix, ADR 0001–0006 (`docs/research/`, `docs/decisions/`).
- v0.1: done. Local verification engine and CLI (commit `1b493d1`).
- v0.2: done for contract level. Claude Code and Codex Stop-hook adapters, experimental Antigravity adapter, bounded
  feedback loop, claims import (commit `a08be9d`). Live provider sessions NOT TESTED.
- v0.3: done. Dashboard, MCP server, GitHub Action and CI matrix, library entry, JSON Schemas, demo, docs
  (commits `6b244da` … `581df9f`). CI on GitHub NOT TESTED (not pushed).
- v0.4: done. Adversarial suite, packaging smoke, threat model with T01–T38 traceability, benchmark
  (commits `6840a51` … `d679747`).
- v1.0 candidate: **not claimed**. The version stays `0.4.0-beta.0` because these stable-release gates are unmet: live
  provider smoke, Linux/macOS runs, a GitHub-hosted CI run, an MCP client smoke, and the owner's choice of name and
  license.

## What works (with evidence)

| Capability | Status | Test / command / evidence path | Limitation |
|---|---|---|---|
| Policy validation (strict YAML + schema) | VERIFIED | `tests/unit/policy.test.ts` | — |
| Human approval, revocation, changed-policy denial | VERIFIED | `tests/integration/verify.test.ts` (T13, policy edit), `ci-approval.test.ts` | Same-user process can edit the state dir |
| Git scope (staged, unstaged, untracked, renames, deletes, junction/symlink escape) | VERIFIED | `verify.test.ts` T10–T12, T15, symlink test | Linux/macOS NOT TESTED |
| Safe command runner (no shell, PATH hardening, timeout tree-kill, redaction) | VERIFIED | `verify.test.ts` T14, T17, T18; `negative.test.ts` T17 grandchild | Ctrl+C path manual only |
| JUnit evidence (fresh dir, min tests, skips, XXE) | VERIFIED | `verify.test.ts` T03–T05, T09; unit JUnit tests | JUnit only (no pytest/Go adapters yet) |
| Test-integrity heuristics | VERIFIED | `negative.test.ts`, benchmark V03–V06 | Misses edited expectations (benchmark U02) |
| Regression proof (fail-before / pass-after) | VERIFIED | `negative.test.ts` T06–T08 | Snapshot has no `node_modules`; env-failure detection is heuristic |
| Artifact manifest, ZIP guards, i18n parity, receipts | VERIFIED | `negative.test.ts` T24–T26, T38; unit ZIP tests | trustbut receipts stay UNVERIFIED by design |
| Reports: terminal, JSON, Markdown, HTML | VERIFIED | `verify.test.ts` report test; `negative.test.ts` T28; `docs/assets/report-*.png` | — |
| Claims import (claim vs evidence) | VERIFIED | `unit/feedback.test.ts`; demo; benchmark (5 contradictions) | Three claim kinds only |
| Claude Code / Codex hook adapters + installer | VERIFIED (contract) | `tests/contract/providers.test.ts`, `tests/integration/hook.test.ts` | Live session NOT TESTED |
| Antigravity adapter | Experimental | contract tests against an assumed schema | Docs unreachable; NOT TESTED live |
| Bounded feedback loop (budget, dedupe, no-progress, interrupt, fail-open) | VERIFIED (simulated provider) | `hook.test.ts` T19, T20, T36; `negative.test.ts` T37 | Live NOT TESTED |
| Dashboard (loopback, token cookie, Host/Origin, CSP) | VERIFIED | `tests/integration/dashboard.test.ts`; manual browser check; `docs/assets/dashboard-overview.png` | Read-only by design |
| MCP server (stdio, read-only default) | VERIFIED (protocol) | `tests/integration/mcp.test.ts` incl. built-CLI stdout test | No real MCP client smoke |
| GitHub Action with pinned policy hash | VERIFIED locally | `ci-approval.test.ts`; local dogfood run in `docs/ci.md` | Never ran on GitHub |
| Packaging and offline install | VERIFIED | `npm run smoke:pack` (tarball installed with `npm --offline`, verify → VERIFIED) | Windows only |
| Demo | VERIFIED | `npm run demo`, `tests/integration/demo.test.ts` | Synthetic project |
| Benchmark | VERIFIED | `benchmarks/run-benchmark.mjs`, `benchmarks/results/2026-12-10-win32.{json,csv}` | 25 synthetic scenarios, one machine |

## Verification actually executed

| Command | Environment | Exit | Tests / results | Evidence |
|---|---|---|---|---|
| `npm run check` (typecheck, build, schema check, tests) | Windows 11, Node 24.22.1, Git 2.48.1 | 0 | 12 files, 127 tests passed | This run and a fresh clone (below) |
| Fresh clone: `git clone` → `npm ci --offline` → `npm run check` | Same machine, `%TEMP%\al-clean-clone` | 0 | 127 passed, 1.3 min total | Commit `d679747` |
| Fresh clone: `npm run demo` | Same | 0 | honest-agent VERIFIED; overclaiming-agent FAILED, claim CONTRADICTED | Demo stdout, `summary.json` |
| Fresh clone: `node scripts/smoke-pack.mjs` | Same | 0 | Offline tarball install, verify VERIFIED, doctor exit 0 | Tarball SHA-256 printed per run |
| Tarball content scan for user paths, e-mail, company names | Same | — | 0 matches | Pack of commit `d679747` |
| `node benchmarks/run-benchmark.mjs --iterations 3` | Same | 0 | Gate passed: 0 detectable violations VERIFIED | `benchmarks/results/2026-12-10-win32.json` |
| Dogfood: `verify --ci --base HEAD --profile full` on this repo | Same | 1 | FAILED by design (policy + workflow edited in that change) | `docs/ci.md` |
| Dashboard in a browser on a demo repo | Same | — | Overview and run pages render; screenshots taken | `docs/assets/dashboard-overview.png` |

## Provider and OS compatibility

| Provider | Version | OS | Contract test | Live smoke | Support status |
|---|---|---|---|---|---|
| Claude Code | docs read 2026-12-10 | Windows 11 | Yes | NOT TESTED | Supported (contract), live pending |
| Codex CLI | docs read 2026-12-10 | Windows 11 | Yes | NOT TESTED | Supported (contract), live pending |
| Antigravity | docs unreachable | — | Assumed schema | NOT TESTED | Experimental, opt-in |
| Any agent via CLI / CI / MCP | — | Windows 11 | n/a | CLI VERIFIED; CI and MCP client NOT TESTED | Supported |

| OS | Status |
|---|---|
| Windows 11 x64 | VERIFIED (all of the above) |
| Linux, macOS | NOT TESTED (in CI matrix, never run) |

## Decisions / deviations from plan

| ADR | Change | Why | Impact |
|---|---|---|---|
| 0001 | TypeScript ESM, Node ≥ 20.19, three runtime deps | Small install, strict types | No native deps |
| 0002 | Approval fingerprint includes resolved executables, stored outside repo | Agent can edit the repo | Re-approve after toolchain changes |
| 0003 | Evidence store per repo in the user state dir with retention | Keep repo clean; bounded disk | Evidence not shared between machines |
| 0004 | `shell: false`, cmd wrapper only with safe args | Injection resistance on Windows | Some `.cmd` invocations refused |
| 0005 | Dashboard read-only, vanilla JS, no build step | Small attack surface | Fewer UI features |
| 0006 | Hand-rolled MCP stdio server, no SDK dependency | Small dependency tree, full control of stdout | Must track protocol changes manually |
| 0007 | CI approval via portable policy hash pinned in the workflow | Local fingerprint is machine-specific | Pin must be updated with policy/engine changes |
| — | trustbut not bundled; receipts recorded as UNVERIFIED | Schema not pinned/reviewed | No credit taken for upstream detection |
| — | Plan's Antigravity-first priority swapped for Claude/Codex first | Antigravity docs unreachable | Antigravity stays experimental |

## Security / privacy / resource review

- Remaining risks: not a sandbox; same-user tampering; heuristic test-integrity; live hooks unverified; CI pin trusts
  runner `PATH`. Full list: [threat model](architecture/threat-model.md), [known limitations](known-limitations.md).
- Package: 104 files, 101 KB packed, 370 KB unpacked; 10 runtime packages (MIT/ISC).
- Runtime (benchmark, tiny project): `verify` median 827 ms (p95 960 ms), AgentLens overhead median 558 ms, peak RSS
  median 66.2 MB, ~11 KB evidence per run. No daemon, GPU, network or LLM.
- Benchmark source and raw results: `benchmarks/run-benchmark.mjs`, `benchmarks/scenarios.mjs`,
  `benchmarks/results/2026-12-10-win32.json` and `.csv`.
- No telemetry, no network calls in core. Tests use temp repos and synthetic data only.

## Blockers and unverified claims

| Blocker | Impact | Safe workaround / owner action |
|---|---|---|
| Live Claude Code / Codex smoke not run | Feedback loop proven only against documented contracts | Follow [live-smoke.md](verification/live-smoke.md) in a throwaway repo and record results |
| Antigravity hook docs unreachable | Adapter shape unconfirmed | Keep `--experimental`; recheck docs later |
| Nothing pushed | CI matrix (Linux/macOS) and Action never ran | Owner creates the remote and pushes; then read the CI results |
| Name and license not chosen | Cannot publish; npm name `agentlens` is taken | Owner picks a name (candidates in `docs/research/landscape.md`) and a license; then update `package.json` |
| `implement_plan.md` is tracked and mentions the owner's employer projects | Should not be public as is | Owner decides: remove from the repo, or redact before publishing |
| No real MCP client smoke | Protocol tested by tests only | Add `agentlens mcp` to an MCP client in a throwaway repo and call `get_task_status` |
| Ctrl+C (exit 130) and disk-full paths not automated | Covered by code review only | Manual check, or add tests later |

## Run locally

```powershell
npm ci
npm run check
npm run demo
npm run smoke:pack
node benchmarks/run-benchmark.mjs --iterations 3
node dist/cli/main.js dashboard          # inside a repo that has AgentLens runs
node dist/cli/main.js mcp                # stdio; for an MCP client config
node dist/cli/main.js integrate claude --dry-run
```

## Release checklist

- Prepared: source, README, docs, CHANGELOG, THIRD_PARTY_NOTICES, SECURITY, CONTRIBUTING, GitHub Action, CI workflow,
  JSON Schemas, demo, benchmark with raw data, packaging smoke script, portfolio material in `docs/portfolio/`.
- Needs owner review and approval before publication: final name and npm scope, LICENSE file, whether
  `implement_plan.md` stays, creating the public repository, `git push`, any npm publish or GitHub release.
- Nothing has been pushed or published.
