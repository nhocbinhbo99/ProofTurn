# ADR 0009: Relicense from Apache-2.0 to MIT

Date: 2026-12-14 · Status: accepted

## Context

ProofTurn was licensed under Apache-2.0 on 2026-12-10. The owner wants a shorter, simpler license for a small personal
project.

## Decision

Relicense to MIT. The repository has a single copyright holder; the only other commit authors are the Dependabot bot
(workflow version bumps) and a second identity of the same owner, so no third-party contributor consent is needed.
`NOTICE` is removed (it is an Apache convention that MIT does not use). All runtime dependencies are MIT or ISC and
remain compatible.

## Consequences

- Anyone who received an earlier commit or the Apache-2.0 text keeps the rights that license gave them for those
  versions. The change applies from this commit onward.
- MIT has no explicit patent grant and no contributor patent terms; Apache-2.0 had both. Accepted for a small project.
- Future outside contributors would agree to MIT terms via the pull request; CONTRIBUTING.md does not mention a
  license today.
