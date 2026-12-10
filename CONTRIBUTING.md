# Contributing

## Setup

```bash
npm ci
npm run check   # typecheck, build, schema freshness, full test suite
npm run demo    # end-to-end demo on a synthetic project
```

Node.js ≥ 20.19 and Git are required. Tests create real temporary Git repositories and spawn real child processes;
they need no network.

## Ground rules

- **No network, no LLM calls, no telemetry in core.** ProofTurn must work offline with no credentials.
- **Never weaken a test or a safety check to make it pass.** If a test fails, fix the code or explain in the PR why the
  expectation was wrong.
- **Evidence over claims.** Anything not executed is marked `NOT TESTED` or `UNVERIFIED` in docs and reports.
- **Do not install ProofTurn hooks into this repository's own agent settings** (self-trigger risk). Use temp fixtures.
- Untrusted input (policy, task files, agent text, JUnit, ZIPs, hook payloads) is validated with size limits and strict
  schemas. New input paths need a negative test.
- Use synthetic fixtures only. No company code, logs or real secrets in tests, examples or screenshots.

## Changes

- Conventional Commits (`feat(scope): …`, `fix: …`, `docs: …`), one logical change per commit.
- Policy/task schema changes: update `src/policy/schema.ts`, run `npm run build && npm run schemas`, commit the
  regenerated `schemas/*.json`.
- Changing the engine version or the policy shape changes approval fingerprints; note it in `CHANGELOG.md`.
- Decisions that deviate from the plan get an ADR in `docs/decisions/`.

## Layout

| Path | Contents |
|---|---|
| `src/core` | Orchestrator, verdict logic, task state, hashing |
| `src/policy` | Schema, strict YAML loading, approval |
| `src/git`, `src/runner` | Read-only Git access, scope evaluation, safe process execution, redaction |
| `src/checks` | One file per check type |
| `src/evidence`, `src/reports` | Store, retention, terminal/Markdown/HTML renderers |
| `src/integrations`, `src/feedback` | Provider hook adapters, installer, bounded feedback controller |
| `src/dashboard`, `src/mcp` | Local read-only UI and MCP server |
| `tests/unit`, `tests/contract`, `tests/integration` | Vitest suites |

By participating you agree to the [Code of Conduct](CODE_OF_CONDUCT.md). Security issues go through [SECURITY.md](SECURITY.md), not public issues.
