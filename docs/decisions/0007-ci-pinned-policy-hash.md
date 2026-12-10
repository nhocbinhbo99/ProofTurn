# ADR 0007: CI approval through a pinned, portable policy hash

- Status: accepted
- Date: 2026-12-10

## Context

Local approval (ADR 0002) binds a human decision to a fingerprint of the policy, the engine version and the
**resolved executable paths** on that machine. A CI runner resolves `node` to a different path, so a fingerprint
reviewed on a laptop can never match in CI. CI also has no interactive human and no persistent approval store.

Skipping approval in CI is not acceptable: a pull request could edit `.proofturn/policy.yml` to run any command
or to widen the scope, and the job would execute it with the workflow's permissions.

## Decision

- Add a **portable policy hash**: SHA-256 over the canonical policy and the engine version only (no machine paths).
  `proofturn policy show` prints it next to the local fingerprint.
- `proofturn policy approve --policy-hash <hash>` approves the local fingerprint only when the portable hash
  matches, and refuses when any executable cannot be resolved. The record stores method `pinned-policy-hash` and
  the resolved paths, so the evidence shows what actually ran.
- The GitHub Action requires a `policy-hash` input. The pin lives in the workflow file, which is reviewed like code.
  A pull request that changes the policy, or an engine upgrade, makes approval fail until a maintainer updates
  the pin in the same reviewed change.
- Inputs reach the action script through environment variables only; no expression interpolation in `run:`.

## Consequences

- Executable resolution in CI is trusted to the runner image's `PATH`. This is documented as a limitation:
  a compromised runner image is out of scope.
- A pull request that edits both the policy and the pin in the workflow is a visible, reviewable change.
  The scope check also reports both files (`.proofturn/**` is protected, `.github/workflows/**` is denied
  in the shipped templates).
- Workflows triggered by `pull_request_target` must not use this action on untrusted code; docs/ci.md says so.
