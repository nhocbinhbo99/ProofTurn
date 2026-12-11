# Known limitations

ProofTurn reports what it observed and says `UNVERIFIED` when it cannot observe something. These are the limits of what
it can observe today. They are stated here so that a `VERIFIED` verdict is not read as more than it is.

## Trust boundary

- **Not a sandbox.** Approved commands run project code (tests, build scripts) with your user privileges. Review the
  effective commands at approval time the way you would review a CI config.
- **Same-user tampering.** ProofTurn and the coding agent usually run as the same OS user. A malicious process can
  forge or edit evidence in the state directory. Content hashes detect corruption and inconsistency, not tampering.
  Run verification in CI (or as a different user) when the agent is adversarial.
- **The agent can read the policy.** Scope and checks are visible to the agent. ProofTurn relies on approval and
  protected paths, not on secrecy.
- **CI pinning** trusts the runner image's `PATH` and your dependency install step.

## What a verdict does and does not mean

- `VERIFIED` means every required check produced passing evidence for this exact working tree. It does not mean the
  change is correct, secure, well designed or what the user wanted. Manual criteria exist for that.
- Test results are only as good as the tests. ProofTurn checks that tests ran, how many, and that they were not
  obviously weakened; it cannot judge test quality.
- `test-integrity` is heuristic (pattern counts for assertions and skip markers in common JS/TS/PHP/Python styles).
  It flags signals for review; it can miss refactors that weaken tests and can flag legitimate cleanups.
- Claim extraction is deterministic pattern matching for three claim kinds: test counts ("6 tests passed", "170/170
  tests", a pasted "Tests: N passed" line) or "all tests pass", build success, and "only changed X". Free-form claims stay
  `UNVERIFIED`.
- Test reports are read from JUnit XML or Jest/Vitest JSON. Other runners (pytest, Go) need a JUnit reporter.
- `behavior-diff` compares only what its probe prints for the inputs it chooses. Behaviour outside the probe is
  unchecked. `allowChanged` lives in the approved policy, so a task that changes behaviour on purpose either needs
  those keys listed or `onChange: review` and a human look at the listed differences.

## Platform and provider coverage

- Developed and tested on Windows 11 with Node 24. Linux and macOS are in the CI matrix but **NOT TESTED** yet.
- Claude Code and Codex hooks are contract-tested against their documented JSON schemas, not against a live agent
  session. Live behaviour is **UNVERIFIED** until someone runs it.
- Antigravity support is **experimental**: its hook documentation could not be retrieved during research, so the
  adapter follows the shape seen in public examples and is opt-in with `--experimental`.
- `.cmd`/`.bat` executables on Windows run through `cmd.exe` only when every argument passes a strict character check;
  others are refused.

## Scale and resources

- Verification runs checks sequentially. Large test suites take as long as they take; timeouts are per check.
- Captured output is bounded (per stream) and evidence storage has a size budget with garbage collection; very large
  JUnit files are rejected rather than parsed.
- Git operations shell out to the `git` binary (tested with Git 2.48.1 for Windows); repositories with submodules report changed
  submodules as findings rather than descending into them.

## Product

- Pre-release, single maintainer. Not published to npm yet.
