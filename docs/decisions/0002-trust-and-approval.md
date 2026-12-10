# ADR 0002 — Policy is untrusted until a human approves its fingerprint, stored outside the repo

Status: accepted (2026-12-10)

## Context
The coding agent can edit any file in the repository, including `.agentlens/policy.yml`. If approval lived in the repo, the agent could approve itself.

## Decision
- Approval records live in the per-user state directory (`%LOCALAPPDATA%\agentlens` on Windows, `~/Library/Application Support/agentlens` on macOS, `$XDG_STATE_HOME/agentlens` or `~/.local/state/agentlens` on Linux; override with `AGENTLENS_HOME`), keyed by repo identity = SHA-256 of the canonical Git top-level path.
- The approved fingerprint = SHA-256 over canonical JSON of: resolved policy, engine version, and for each command check the resolved executable path, argv, cwd and declared env keys/values.
- `policy approve` shows every effective command, then requires the human to type the first 8 hex chars of the fingerprint. Non-interactive approval requires `--hash <full fingerprint>` (CI with a reviewed hash). Hook and MCP entry points have no approval code path.
- `verify` with a missing or mismatched approval executes **no** policy command and returns `INCOMPLETE` (exit 2) with finding `F-POLICY-UNAPPROVED` / `F-POLICY-CHANGED`.

## Limits (documented, not hidden)
An agent running as the same OS user can write to the state directory. This is a workflow separation, not a sandbox. Stronger separation = run final verification in trusted CI with the policy from the base branch.
