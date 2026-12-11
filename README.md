# ProofTurn

[![CI](https://github.com/nhocbinhbo99/ProofTurn/actions/workflows/ci.yml/badge.svg)](https://github.com/nhocbinhbo99/ProofTurn/actions/workflows/ci.yml) [![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE) [![Release](https://img.shields.io/github/v/release/nhocbinhbo99/ProofTurn?include_prereleases)](https://github.com/nhocbinhbo99/ProofTurn/releases) ![Node](https://img.shields.io/badge/node-%E2%89%A520.19-339933)

**Evidence, not vibes: verify what an AI coding agent actually changed before you accept it.**

ProofTurn is a local CLI that checks an AI agent's work against a task contract you approved: which files changed,
whether the tests really ran and passed, whether tests were weakened, and whether the agent's own summary matches
what happened. It produces a verdict (`VERIFIED`, `FAILED`, `INCOMPLETE`) backed by stored evidence, and it can
feed concrete findings back to Claude Code or Codex through their hook systems.

It runs entirely on your machine. **No API key, no LLM calls, no telemetry, no extra subscription.** It works with
the agent you already pay for, through that agent's documented hook interface.

> Status: `0.4.0-beta.0`, pre-release. Licensed under [Apache-2.0](LICENSE). Not published to npm yet.
> See [implementation status](docs/implementation-status.md) for what is tested and what is not.

![ProofTurn report for an agent that overclaimed](docs/assets/report-overclaiming-agent.png)

## Why

Coding agents finish with confident summaries: "All tests passed, I only touched `src/`." Sometimes that is true.
Sometimes a test was deleted, a script was edited to always exit 0, or a file outside the task changed. Reading every
diff by hand does not scale, and asking another model to review is still not evidence.

ProofTurn answers narrower, checkable questions, and says `UNVERIFIED` when it cannot answer one.

| Question | How ProofTurn checks it |
|---|---|
| Did only allowed files change? | Git snapshot vs. task base, allow/deny globs, protected paths, symlink/junction escape detection |
| Did the tests run and pass? | Runs the **approved** command, parses JUnit XML or Jest/Vitest JSON, requires a minimum test count, rejects skipped/zero tests |
| Were tests weakened? | Detects deleted test files, removed assertions, added `.skip`/`.only` |
| Does the agent's claim match? | Extracts claims like "6 tests passed" and compares them with observed evidence |
| Was the subject stable? | Working tree fingerprint before and after; a change during verification invalidates the run |
| Did a bug get fixed? | Optional regression proof: the test fails on the base commit and passes on the change |
| Did public behaviour change? | Optional behaviour diff: an approved probe runs on the base commit and on the change; every changed output is listed |

## 30-second demo

Requires Node.js ≥ 20.19 and Git.

```bash
git clone https://github.com/nhocbinhbo99/ProofTurn.git && cd ProofTurn
npm ci
npm run build
npm run demo
```

The demo copies the synthetic project in [`examples/tiny-node`](examples/tiny-node) into throwaway Git repos and runs two
scenarios (real output, abbreviated):

```text
▸ honest-agent  Agent adds bulkDiscount() with tests and reports accurately.
  VERIFIED   scope           2 changed path(s) inside scope.
  VERIFIED   tests           6 tests: 6 passed, 0 failed/errored, 0 skipped (exit 0).
  VERIFIED   test-integrity  1 changed test file(s); no weakening signals detected.
  claim CONSISTENT   6 passed  →  observed: 6 passed, 0 failed of 6
  verdict VERIFIED (exit 0)

▸ overclaiming-agent  Agent ships an off-by-one, deletes a failing assertion, edits package.json, and claims success.
  FAILED     scope           0 denied and 1 out-of-scope path(s) of 4 changed.
  FAILED     tests           3 tests: 2 passed, 1 failed/errored, 0 skipped (exit 1).
  FAILED     test-integrity  1 test weakening signal(s) need review.
  F-SCOPE-OUTSIDE [high] 1 changed path(s) are outside the allowed scope.
  F-TEST-FAIL [high] 1 test(s) failed or errored (max 0).
  F-TEST-ASSERTIONS-REMOVED [medium] Assertion-like calls in test/price.test.js dropped from 4 to 3.
  claim CONTRADICTED 6 passed  →  observed: 2 passed, 1 failed of 3
  verdict FAILED (exit 1)
```

Your repository is never modified by the demo.

## Use it on your project

Use the built CLI directly (`node dist/cli/main.js`). The package is not on npm yet, so `npx proofturn` will not work.

```bash
alias proofturn="node /path/to/proofturn/dist/cli/main.js"   # PowerShell: function proofturn { node C:\path\to\proofturn\dist\cli\main.js @args }

cd your-repo
proofturn init --template node        # writes .proofturn/policy.yml (generic | node | laravel)
proofturn policy approve              # shows the exact commands that will run; you type the fingerprint prefix
proofturn task start --file task.yml  # acceptance criteria, pinned to the current commit
# ... let your agent work ...
proofturn verify                      # exit 0 VERIFIED · 1 FAILED · 2 INCOMPLETE · 3 error
proofturn report --format html --out report.html
proofturn dashboard                   # local read-only evidence explorer on 127.0.0.1
```

A task contract is small YAML ([example](policies/task.example.yml), [schema](schemas/task.schema.json)):

```yaml
schemaVersion: 1
task:
  id: add-bulk-discount
  title: Add a bulk discount helper
  criteria:
    - { id: AC-01, description: Only src/** and test/** change., requires: [scope] }
    - { id: AC-02, description: All tests pass, none skipped., requires: [tests] }
    - { id: AC-03, description: Reviewer confirms the business rule., required: false, kind: manual }
```

Manual criteria stay `UNVERIFIED` until a person decides. `proofturn task finish` records a human decision and never
turns a failed run into a pass.

## Agent integrations

| Provider | How | Support level |
|---|---|---|
| Claude Code | `Stop` hook in `.claude/settings.json` | Contract-tested against documented schema; live session **not tested** |
| Codex CLI | `Stop` hook in `.codex/hooks.json` | Contract-tested against documented schema; live session **not tested** |
| Antigravity | `.agents/hooks.json` | Experimental, behind `--experimental`; schema unverified |
| Any agent / CI | `proofturn verify`, GitHub Action, MCP server | Works without hooks |

```bash
proofturn integrate claude --dry-run   # preview the exact JSON change
proofturn integrate claude --apply     # backs up the file, adds one marked hook entry
proofturn integrate claude --remove
```

The feedback loop is bounded: `manual` (report only), `balanced` or `strict`, a hard cap on automatic repair rounds,
deduplication, and stops on repeated findings or no progress. It never loops forever and fails open if ProofTurn itself
breaks. Details: [docs/integrations.md](docs/integrations.md).

**MCP:** `proofturn mcp` exposes read-only tools (task status, runs, reports, findings, evidence) over stdio. A
`run_verification` tool exists only with `--allow-run` and can only run the already-approved policy.

**CI:** a composite GitHub Action runs verification only if the policy matches a hash pinned in your workflow, so a
pull request cannot silently change what runs. See [docs/ci.md](docs/ci.md).

![Local dashboard](docs/assets/dashboard-overview.png)

## Benchmark

25 hand-labelled synthetic scenarios on the demo project (8 correct changes, 14 detectable violations, 3 violations
no tool here can observe). Windows 11, Node 24, 3 iterations each. Full method, raw data and caveats in
[benchmarks/](benchmarks/README.md).

| Accept the change when… | Detectable violations caught | Correct changes rejected | Undetectable violations accepted |
|---|---|---|---|
| the agent says it worked | 1 / 14 | 1 / 8 | 3 / 3 |
| `node --test` exits 0 | 7 / 14 | 0 / 8 | 3 / 3 |
| **ProofTurn returns VERIFIED** | **14 / 14** | **0 / 8** | 3 / 3 |

Median `verify` time 827 ms, of which 558 ms is ProofTurn overhead; peak memory 66 MB; about 11 KB of evidence per run.
These are synthetic cases written by the author: they show which mistakes each gate can see, not how often agents
make them.

## Security model in one paragraph

The policy file lives in the repository, so the agent can edit it. ProofTurn therefore treats it as untrusted until a
human approves a fingerprint of the policy, engine version and resolved executables; the approval is stored outside
the repository. Commands run with `shell: false`, a minimal environment, PATH entries that are absolute only, and refuse
executables inside the repository. Output is size-limited and secrets are redacted. The dashboard binds to
`127.0.0.1`, checks Host and Origin, needs a per-process token, and only serves GET. **ProofTurn is not a sandbox**:
approved commands run your project code with your privileges, and a same-user process can tamper with local evidence.
Use trusted CI for adversarial settings. See [SECURITY.md](SECURITY.md) and [known limitations](docs/known-limitations.md).

## Platform support

| OS | Status |
|---|---|
| Windows 11 (Node 24) | Developed and fully tested locally |
| Linux, macOS | In the CI matrix; **not yet run** (nothing has been pushed) |

## Documentation

- [CLI reference](docs/reference/cli.md)
- [Integrations](docs/integrations.md) · [CI](docs/ci.md)
- [Known limitations](docs/known-limitations.md) · [Security](SECURITY.md)
- [Architecture decisions](docs/decisions/) · [Research and competitive landscape](docs/research/landscape.md)
- [Implementation status](docs/implementation-status.md)

## Development

```bash
npm ci
npm run check      # typecheck, build, schema freshness, all tests (real temp Git repos, real child processes)
npm run demo
```

See [CONTRIBUTING.md](CONTRIBUTING.md).

---

## Bắt đầu nhanh (tiếng Việt)

ProofTurn kiểm tra công việc của AI coding agent (Claude Code, Codex…) bằng bằng chứng thật: file nào đã đổi, test có
thực sự chạy và pass không, test có bị làm yếu đi không, và lời agent tự báo cáo có khớp với kết quả không. Chạy hoàn
toàn trên máy bạn, không cần API key, không gọi LLM, không gửi dữ liệu ra ngoài.

```bash
npm ci && npm run build
npm run demo                                   # xem 2 kịch bản: agent trung thực và agent "nói quá"
node dist/cli/main.js init --template node     # trong repo của bạn
node dist/cli/main.js policy approve           # duyệt chính xác các lệnh sẽ chạy
node dist/cli/main.js task start --file task.yml
node dist/cli/main.js verify                   # 0 = VERIFIED, 1 = FAILED, 2 = INCOMPLETE
```

Lưu ý: ProofTurn chưa được publish lên npm, nên hãy chạy từ bản build (`node dist/cli/main.js`).

## License

[Apache-2.0](LICENSE). See [NOTICE](NOTICE) and [third-party notices](THIRD_PARTY_NOTICES.md).
