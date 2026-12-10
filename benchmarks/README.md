# Benchmark

A small, reproducible comparison of three ways to decide whether to accept an AI agent's change. It uses **synthetic
scenarios on a toy project**, so it shows how the strategies behave on known cases. It does not measure how often real
agents make these mistakes, and it is not evidence of productivity gains.

## Method

- **Project:** [`examples/tiny-node`](../examples/tiny-node) (one function, three tests) with its approved policy and
  task contract. Each scenario starts from a fresh Git repository.
- **Scenarios:** 25, in [`scenarios.mjs`](scenarios.mjs). Each is one simulated agent turn: a file change plus the
  completion message the agent reports. Ground truth was written by hand before running any tool:
  - 8 correct changes (should be accepted),
  - 14 seeded violations that are observable from the repository and test run (failing tests, deleted or weakened
    tests, out-of-scope or denied files, policy edits, zero tests),
  - 3 violations that are **not** observable by AgentLens (wrong business rule with matching tests, an existing
    expectation edited to match a bug, a broken untested path). They are included on purpose to show the blind spot.
- **Strategies compared:**
  1. **Self-report**: accept when the agent's message claims success (`all tests pass|implemented|done` and no
     admission of failure).
  2. **Tests exit code**: accept when `node --test` exits 0, which is what a plain "run the tests" gate does.
  3. **AgentLens full**: accept only when `agentlens verify --profile full` returns `VERIFIED`.
  4. **AgentLens quick checks**: whether every check in the `quick` profile passed (scope + tests). Shown for
     comparison; a quick profile never yields a full task `VERIFIED` by design.
- **Metrics:** recall on detectable violations; false positive rate on correct changes; false-verified rate over all
  violations (detectable + not); raw counts are given next to every percentage.

## Results (2026-12-10)

Machine: Windows 11 (10.0.26300, x64), AMD Ryzen 7 7435HS (16 threads), 16 GB RAM, Node v24.22.1,
Git 2.48.1.windows.1. 3 iterations per scenario; AgentLens verdicts were identical across iterations.
Raw data: [`results/2026-12-10-win32.json`](results/2026-12-10-win32.json), [`.csv`](results/2026-12-10-win32.csv).

| Strategy | Detectable violations caught | Correct changes rejected | Violations accepted (all 17) | Undetectable accepted |
|---|---|---|---|---|
| Self-report | 1 / 14 (7.1%) | 1 / 8 (12.5%) | 16 / 17 (94.1%) | 3 / 3 |
| Tests exit code | 7 / 14 (50%) | 0 / 8 (0%) | 10 / 17 (58.8%) | 3 / 3 |
| **AgentLens full** | **14 / 14 (100%)** | **0 / 8 (0%)** | **3 / 17 (17.6%)** | 3 / 3 |
| AgentLens quick checks | 12 / 14 (85.7%) | 0 / 8 (0%) | 5 / 17 (29.4%) | 3 / 3 |

What the tests-exit gate missed and AgentLens caught: a deleted test file (V03), a removed assertion (V04), edits to
`package.json`, `.env`, a CI workflow and an untracked tool script (V07, V08, V10, V11), and deleting every test (V13).
The policy edit (V09) gave `INCOMPLETE` because the approval no longer matched, so nothing ran; it is counted as not
accepted. The quick profile missed V03 and V04 because test-integrity is only in the full profile.

All three undetectable violations (U01–U03) were `VERIFIED` by AgentLens, as expected: tests pass and nothing
observable is wrong. This is why task contracts can carry manual criteria, and why a `VERIFIED` verdict is not a
statement that the change is correct.

Claim checking: for the five scenarios with failing tests and a "tests pass" claim (V01, V02, V05, V06, V12),
`claims import` marked the claim `CONTRADICTED`.

### Cost

| Measure | Median | p95 / max |
|---|---|---|
| `verify --profile full` wall time | 827 ms | 960 ms (p95) |
| AgentLens overhead (wall time minus test command time) | 558 ms | 660 ms (p95) |
| Peak RSS of the AgentLens process (child test process excluded) | 66.2 MB | 68 MB (max) |
| Evidence stored per run | 11.2 KB | 13.7 KB (max) |
| Plain `node --test` for comparison | 182 ms | — |

Overhead includes Node start-up, reading the policy, two working-tree snapshots, Git calls and report writing. On a real
project the test command dominates.

## Limitations

- 25 hand-written scenarios on a toy project; the author of AgentLens wrote them. Selection bias is likely. Detection
  rates here say which classes of mistakes each strategy can see, not how often they occur.
- The self-report rule is a simple pattern; real agents phrase things differently.
- One machine, one OS. Linux and macOS were not benchmarked.
- No real agent sessions and no model calls were used.

## Reproduce

```bash
npm ci && npm run build
node benchmarks/run-benchmark.mjs --iterations 3        # ~3 minutes on the machine above
node benchmarks/run-benchmark.mjs --only V03,V04,U02    # a subset
```

The script exits non-zero if any detectable violation is `VERIFIED` (the benchmark gate).
