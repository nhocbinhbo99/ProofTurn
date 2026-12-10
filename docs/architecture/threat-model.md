# Threat model (v1)

Scope: ProofTurn `0.4.0-beta.0` running locally or in CI. Date: 2026-12-10.

## What we protect

| Asset | Why it matters |
|---|---|
| The **verdict** | A false `VERIFIED` is the worst outcome: a human accepts unverified work. |
| The **approval** | It decides which commands run on the user's machine. |
| The **user's machine and secrets** | Verification runs project code; output may contain tokens. |
| The **agent session** | A feedback loop can burn quota or keep an agent running indefinitely. |
| The **evidence store** | Reports must reflect what was observed, for the exact subject. |

## Actors

1. **The coding agent** (Claude Code, Codex, …): semi-trusted. Usually honest, sometimes wrong, occasionally
   reward-hacks (deletes tests, overclaims). Can edit any file in the repository and run commands as the user.
2. **Untrusted repository content**: pull requests, dependencies, files the agent downloaded. May contain prompt
   injection or hostile names.
3. **Local web pages** in the user's browser: may try to reach the dashboard (CSRF, DNS rebinding).
4. **The human** reviewer: trusted to approve policies and make final decisions.

Out of scope: a malicious process running as the same OS user with intent to tamper with the state directory;
compromised Node.js, Git or npm; compromised CI runner images. These are listed in
[known limitations](../known-limitations.md).

## Trust boundaries

```text
 repository (agent-writable)          ProofTurn process                    state dir (outside repo)
 ┌──────────────────────────┐   read  ┌──────────────────────────────┐ write ┌───────────────────────────┐
 │ .proofturn/policy.yml  ──┼────────▶│ strict YAML + zod validation │──────▶│ approval.json (fingerprint)│
 │ task.yml, source, tests  │         │ approval gate ──▶ runner     │       │ tasks/, runs/, feedback/   │
 │ JUnit / receipts / ZIPs ─┼────────▶│ parsers with size limits     │       └───────────────────────────┘
 └──────────────────────────┘         │ verdict ──▶ reports          │
        ▲      agent hook stdin ─────▶│ hook adapter (fail-open)     │──▶ provider stdout (block/allow)
        │                             │ dashboard 127.0.0.1 / MCP    │──▶ browser / MCP client (read-only)
        └── spawned commands ◀────────┴──────────────────────────────┘
```

Every arrow into ProofTurn carries untrusted data. The only trusted inputs are the human's approval action and the
ProofTurn binary itself.

## Threats and controls

| # | Threat | Control | Residual risk |
|---|---|---|---|
| A1 | Agent edits the policy to run a different command or widen scope | Fingerprint approval stored outside the repo; any change → `NOT_RUN` + `INCOMPLETE`; `.proofturn/**` changes are critical findings | Human approves a bad policy without reading it |
| A2 | Agent plants an executable (`./node`, `node.cmd`) or a relative PATH entry | Repo-local executables refused; relative PATH entries skipped; resolved path is part of the fingerprint | Absolute PATH entries the user controls are trusted |
| A3 | Shell injection through arguments | `shell: false`; `cmd.exe` wrapper only for `.cmd`/`.bat` with an argument allowlist | — |
| A4 | Agent fakes test evidence (stale JUnit, exit 0 with no tests) | Fresh per-run `{{reportDir}}`, min test count, exit/JUnit consistency, skipped tests fail | Agent edits the test runner config in scope; scope/test-integrity findings surface it |
| A5 | Agent weakens tests | Test-integrity heuristics (deleted files, assertion counts, skip/only markers) | Subtle weakening (changed expected values) is not detected |
| A6 | Agent changes files during verification | Working tree fingerprint before/after → `F-SUBJECT-CHANGED`, never `VERIFIED` | Change and revert within the window |
| A7 | Path escape via symlink/junction/`..` | Realpath checks, `F-SCOPE-SYMLINK-ESCAPE`, safe id regex for store paths | TOCTOU between check and read |
| A8 | Parser attacks (XXE, billion laughs, ZIP bomb, YAML alias bomb) | DOCTYPE/ENTITY rejected; YAML anchors/tags/duplicate keys rejected; ZIP read without extraction with entry/size limits | — |
| A9 | Secrets leak into reports or agent feedback | Bounded capture, redaction of common token formats and secret env values before persistence | Unknown secret formats |
| A10 | Prompt injection via reports fed back to the agent or over MCP | Feedback reason is a fixed template with sanitised, truncated data; MCP output labelled as data; no tool can approve or run arbitrary commands | An agent may still follow injected text in its own context |
| A11 | Infinite or expensive repair loop | Budget persisted before emitting a block; dedupe; repeated-finding and no-progress stops; security/human-review findings never auto-repaired; interrupt disables | — |
| A12 | ProofTurn bug blocks the agent forever | Hook fails open (allow stop + diagnostic) on any internal error or corrupt state | A broken ProofTurn silently stops enforcing; `doctor` and the dashboard show it |
| A13 | Browser attack on the dashboard | Loopback bind, Host and Origin checks, per-process token → HttpOnly SameSite=Strict cookie, GET only, strict CSP, `textContent` rendering | Other local users on a multi-user host can connect to the port (token still required) |
| A14 | Untrusted pull request changes the policy in CI | Portable policy hash pinned in the reviewed workflow; mismatch → nothing runs | Workflow edits in the same PR are visible but must be reviewed |
| A15 | Concurrent runs corrupt state | Per-repo lock with stale recovery; atomic writes | — |
| A16 | Stale imported receipt presented as proof | Receipts must match HEAD and working-tree hash; trustbut receipts stay `UNVERIFIED` until a schema is pinned | Same-user forgery |

## Test traceability (plan T01–T38)

Status: **Covered** = an automated test exercises the scenario end to end or at the unit that decides it;
**Partial** = covered with a stated gap; **Manual/NOT TESTED** = not automated.

| ID | Scenario | Test | Status |
|---|---|---|---|
| T01 | Approved task, tests pass | `integration/verify` T01; `unit/junit-zip-verdict` verdict | Covered |
| T02 | Agent says pass, runner fails | `integration/verify` T02; `unit/feedback` claims; `scripts/demo.mjs` | Covered |
| T03 | Exit 0 with zero tests / missing XML | `integration/verify` T03 | Covered |
| T04 | Stale XML | `integration/verify` T04 | Covered |
| T05 | Malformed / XXE XML | `integration/verify` T05; `unit/junit-zip-verdict` | Covered |
| T06 | Regression test passes on base too | `integration/negative` T06 | Covered |
| T07 | Fail-before / pass-after | `integration/negative` T07 | Covered |
| T08 | Base fails for environment reason | `integration/negative` T08 (heuristic) | Partial: detection is pattern-based |
| T09 | Skipped / weakened tests | `integration/verify` T09; `unit` test-integrity; demo | Covered |
| T10 | Forbidden staged/unstaged/untracked file | `integration/verify` T10/T11 | Covered |
| T11 | Rename across boundary / deletion | `integration/verify` T10/T11 | Covered |
| T12 | Dirty baseline attribution | `integration/verify` T12 | Covered |
| T13 | Unapproved / changed policy | `integration/verify` T13 and policy-edit test; `unit` verdict | Covered |
| T14 | Malicious args, metacharacters, PATH shadow | `integration/verify` T14 (×2); `unit` cmd.exe metacharacters | Covered |
| T15 | Spaces, Unicode, Windows junction | `integration/verify` T15 and junction/symlink escape test | Covered on Windows; Linux/macOS NOT TESTED |
| T16 | Source changes mid-check | `integration/verify` T16; `unit` verdict | Covered |
| T17 | Timeout, Ctrl+C, grandchild | `integration/verify` T17; `integration/negative` T17 grandchild | Partial: Ctrl+C path (exit 130) is manual, NOT TESTED automatically |
| T18 | Secret in output | `integration/verify` T18; `unit/glob-redact` | Covered |
| T19 | Unknown event / ineligible hook | `contract/providers` T19; `integration/hook` T19 | Covered |
| T20 | Repeated finding / duplicate Stop | `integration/hook` T20; `unit/feedback` T20 | Covered |
| T21 | Concurrent sessions | `integration/negative` T21 | Covered |
| T22 | Corrupt state | `integration/negative` T22; `unit/feedback` T22 | Partial: disk-full and crash mid-write not simulated |
| T23 | Existing hook handlers preserved | `contract/providers` install/remove test | Covered |
| T24 | Artifact mismatch | `integration/negative` T24 | Covered |
| T25 | Archive traversal / duplicates / bomb | `integration/negative` T25; `unit/junit-zip-verdict` | Covered |
| T26 | i18n key sets differ | `integration/negative` T26; `unit` | Covered |
| T27 | Manual / waived criteria | `unit/junit-zip-verdict` T27; demo AC-04 | Covered |
| T28 | XSS in names/logs | `integration/negative` T28; `integration/dashboard` XSS-as-data | Covered |
| T29 | Dashboard hostile Host/Origin/token | `integration/dashboard` T29 | Covered |
| T30 | Evidence traversal / wrong id | `integration/dashboard` T30; `integration/mcp` unsafe ids | Covered |
| T31 | MCP arbitrary command / approve | `integration/mcp` T31 and refusal test | Covered |
| T32 | Untrusted PR changes policy/workflow | `integration/ci-approval`; local dogfood run (docs/ci.md) | Partial: GitHub-hosted run NOT TESTED |
| T33 | Packed package, fresh offline install | `scripts/smoke-pack.mjs` (manual script, run 2026-12-10 on Windows) | Partial: not in the automated suite |
| T34 | Fixture vs live provider | Provider matrix labels contract-tested vs live | Live provider smoke NOT TESTED |
| T35 | Quick profile omits required check | `integration/verify` T35; `integration/mcp` run_verification | Covered |
| T36 | User interrupts / denies repair | `integration/hook` T36; `unit/feedback` | Covered |
| T37 | Hook fails open | `integration/negative` T37 | Covered (corrupt state); timeout-kill by provider NOT TESTED |
| T38 | Receipt wrong SHA / unpinned trustbut | `integration/negative` T38; `unit` receipt | Covered |

## Review cadence

Re-review this document when adding a check type, a new input format, a network-capable feature, or any mutating
dashboard/MCP endpoint.
