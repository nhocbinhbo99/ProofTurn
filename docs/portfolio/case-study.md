# Case study: AgentLens

*One page. Every number below comes from a run in this repository; see the linked evidence.*

## Problem

AI coding agents end their turn with a confident summary. A developer then has to decide whether to accept the change.
The usual gates are weak: the agent's own report (it can be wrong), or "the test suite exits 0" (tests can be deleted,
skipped or weakened, and the agent can change files it should not touch). Asking a second model to review costs money
and is still not evidence.

## Constraints

- No extra AI API or subscription: it must work with the agent the developer already uses.
- Local first, offline, no telemetry; must run on a Windows laptop.
- The agent can edit any file in the repository, including the verification config.
- Never claim more than was observed: "unknown" must be a first-class answer.

## Design

```text
task contract ──▶ approved policy ──▶ checks (scope, tests, test-integrity, regression, artifacts…) ──▶ evidence store
     │                  ▲                                                                                  │
     │          human approval (fingerprint                                                           verdict + report
     │          outside the repo)                                                                         │
     └── agent works ── Stop hook ─▶ AgentLens ─▶ one bounded repair request, or advisory ◀───────────────┘
```

- **Task contract**: acceptance criteria mapped to checks. Manual criteria stay `UNVERIFIED` until a human decides.
- **Approval**: the policy is untrusted until a human approves a fingerprint of the policy, engine version and resolved
  executables. Any edit by the agent turns checks into `NOT_RUN`.
- **Evidence**: each run records the working-tree fingerprint before and after, the exact command, exit code, bounded and
  redacted output, and parsed JUnit from a fresh per-run directory. Reports render in terminal, JSON, Markdown, HTML and a
  local dashboard.
- **Feedback**: through Claude Code / Codex Stop hooks, AgentLens can ask the agent to fix a concrete, repairable finding,
  at most a fixed number of times, never for security or scope findings, and fails open if it breaks.
- **Surfaces**: CLI, local read-only dashboard, MCP server, GitHub Action with a pinned policy hash.

## Trade-offs

- **No LLM in the core.** Deterministic checks are reproducible and free, but cannot judge whether the business rule is
  right. The benchmark shows exactly that blind spot.
- **Not a sandbox.** Approved commands run with the user's privileges, the same as running the tests by hand. Strong
  isolation is left to CI.
- **Hand-rolled MCP server and vanilla dashboard** keep the dependency tree to three runtime packages, at the cost of
  tracking the protocol manually.
- **Windows first.** `.cmd` files, junctions and PATH quirks drove several design decisions (argument allowlist for
  `cmd.exe`, junction escape detection found by a failing test).

## Results

- 127 automated tests (real temporary Git repos and real child processes), passing on a fresh clone with an offline
  install. Threat model maps 38 adversarial scenarios to tests and marks the gaps.
- Benchmark on 25 hand-labelled synthetic scenarios ([method and raw data](../../benchmarks/README.md)):

  | Gate | Detectable violations caught | Correct changes rejected |
  |---|---|---|
  | Agent self-report | 1 / 14 | 1 / 8 |
  | Tests exit code | 7 / 14 | 0 / 8 |
  | AgentLens | 14 / 14 | 0 / 8 |

  All three gates accepted the 3 violations that are not observable from the repository.
- Median `verify` 827 ms on the demo project (558 ms AgentLens overhead), 66 MB peak memory, ~11 KB evidence per run.
- Packaged tarball (101 KB) installs offline and verifies a fresh project end to end.

## Limitations

Synthetic scenarios written by the author; Windows only so far; live provider sessions, Linux/macOS and a hosted CI run
are not tested yet. See [implementation status](../implementation-status.md).

## Next steps

Live smoke with Claude Code and Codex; run the CI matrix on GitHub; pytest/Go report adapters; choose the public name and
license; collect feedback from a few developers on the quickstart.
