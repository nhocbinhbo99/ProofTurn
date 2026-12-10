# Security policy

## Reporting a vulnerability

AgentLens is pre-release and not yet published. Until a public repository exists, report issues privately to the
maintainer rather than in a public issue. Once published, use GitHub's private vulnerability reporting for the
repository. Please include a minimal reproduction (a temp repo, policy and command sequence) and the AgentLens version.

## What AgentLens protects against

- An agent **editing the policy** to run other commands or widen scope: approval is a fingerprint of policy + engine
  version + resolved executables, stored outside the repository; any change makes checks `NOT_RUN` and the verdict
  `INCOMPLETE` until a human re-approves. Changes to `.agentlens/**` and `.git/**` are reported as critical findings.
- An agent **planting an executable** in the repo or on a relative PATH entry: repo-local executables are refused and
  relative PATH entries are ignored.
- **Shell injection** through policy arguments: commands are spawned with `shell: false`; Windows `.cmd`/`.bat` files
  go through `cmd.exe` only when every argument passes a strict allowlist.
- **Stale or forged-by-accident evidence**: JUnit reports are written to a fresh per-run directory in the store; the
  working tree fingerprint is taken before and after; a change during verification invalidates the run.
- **Path escapes**: symlinks and Windows junctions pointing outside the repository, `..` traversal in evidence and
  dashboard/MCP ids, ZIP entry traversal, ZIP bombs, XML DOCTYPE/ENTITY expansion.
- **Secrets in output**: captured output is bounded and common token shapes are redacted before storage.
- **Local web attacks on the dashboard**: loopback bind, Host check (DNS rebinding), Origin check, per-process token in
  an HttpOnly SameSite=Strict cookie, GET only, strict CSP, all untrusted text rendered with `textContent`.
- **Runaway feedback loops**: bounded repair rounds persisted before each block decision, deduplication, stop on
  repeated findings or no progress, and fail-open if AgentLens itself errors.
- **Prompt injection via reports**: report text sent back to agents or over MCP is labelled as data; MCP tools cannot
  approve policies, run arbitrary commands, or read arbitrary paths.

## Out of scope

- Sandboxing: approved commands run with your privileges.
- A malicious process running as the same OS user (it can modify the state directory).
- Compromised Node.js, Git, npm dependencies or CI runner images.
- Judging whether a change is semantically correct.

See [docs/known-limitations.md](docs/known-limitations.md) and the threat model in
[docs/architecture/threat-model.md](docs/architecture/threat-model.md).
