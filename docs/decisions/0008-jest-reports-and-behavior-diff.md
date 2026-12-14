# ADR 0008: Jest JSON reports and the behavior-diff check

Date: 2026-12-11 · Status: accepted

## Context

A live run of a real agent (Antigravity) on `vercel/ms` showed two gaps
([live-antigravity/README.md](../verification/live-antigravity/README.md)):

1. ProofTurn read test counts only from JUnit XML. Jest writes no JUnit by default, so the agent's claim
   "170/170 tests" came back `UNVERIFIED`, and "Tests: 999 passed" was not recognised as a claim at all.
2. A vague "tidy up" task changed 43 of 6,536 observable outputs (all error messages) and every check passed. The
   policy had no way to say "public behaviour must not change".

## Decision

**Jest JSON.** `command.report.format` accepts `jest-json` next to `junit`. The file is what
`jest --json --outputFile=<path>` writes (Vitest `--reporter=json` writes the same shape). The same rules as JUnit
apply: the report must be fresh, counts come from the individual `assertionResults` (top-level `num*` totals are only
compared), skipped/pending/todo tests count as skipped, an unknown status counts as an error, and a test file that
failed before running any test counts as one errored case. Claim extraction also reads "N/M tests" and a pasted
"Tests: … N passed" summary line.

**behavior-diff.** A new check type runs an approved *probe* command twice: on a clean `git archive` snapshot of the
base commit and on the current subject. The probe prints one record per line, `key<TAB>result`. ProofTurn compares
records by key and reports every changed, removed or added record.

- The probe must be committed at the base commit and must be unchanged in the subject (CRLF-insensitive); otherwise the
  check is `ERROR` (missing) or `FAILED` (changed). An agent cannot make the check pass by editing the probe.
- The probe runs twice on the subject; different output is `ERROR` (`F-BEHAVIOR-NONDETERMINISTIC`), so a flaky probe
  can never produce a pass or a fail.
- Equality is decided on the SHA-256 of the full stdout; the per-record report uses the bounded, redacted capture
  (`maxOutputBytes`, default 8 MiB). Larger output is `ERROR`, never a partial comparison.
- `allowChanged` lists record keys (glob syntax) the task may change. `onChange: fail` (default) fails on any other
  difference; `onChange: review` leaves it `UNVERIFIED` for a human, for projects where tasks often change behaviour on
  purpose.
- `linkPaths` links ignored directories such as `node_modules` from the working tree into the snapshot (junction on
  Windows). The links are removed before the snapshot is deleted, and a test asserts the linked directory survives.
- The probe is project code: it is part of the approval fingerprint like `command` and `regression-proof`.

## Alternatives considered

- **Parse Jest's console output.** Rejected: the format is for humans, changes between versions and is easy to spoof
  by printing a fake summary line.
- **Public API surface diff (exported names/types).** Cheap, but the `ms` case changed no signature, only messages.
  It would have missed the finding that motivated this ADR.
- **Snapshot files committed in the repo.** The agent can regenerate them. Running the base commit directly needs no
  stored expectations that could drift.
- **Allowed changes in the task file.** Would let task authors scope changes per task, but task files are read by the
  agent and are not part of the policy approval. Left for later; today the policy (approved) holds `allowChanged`.

## Consequences

- Behaviour is checked only for the inputs the probe exercises; the probe is a human-written contract.
- `allowChanged` is per policy, not per task. Projects whose tasks change behaviour often use `onChange: review` or a
  separate policy/profile per kind of task.
- The base snapshot shares linked dependencies with the working tree; a probe that writes into them is not isolated.
