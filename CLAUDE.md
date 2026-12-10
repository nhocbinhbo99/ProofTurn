# AgentLens — agent instructions

- Product brief: `implement_plan.md` (long; read sections on demand, not every turn).
- Current status and evidence: `docs/implementation-status.md`. Update it when a phase changes.
- Decisions: `docs/decisions/` (ADRs). Write a new ADR when deviating from the plan.

## Commands
- `npm run typecheck` · `npm test` · `npm run build` · `npm run check` (all three)
- Run the CLI from the built output: `node dist/cli/main.js <command>` (never `npx agentlens`: that npm name belongs to another project).

## Rules
- Do not install AgentLens hooks into this repository's own `.claude/settings.json` (self-trigger risk). Use temp fixtures.
- Never weaken a test or a safety check to make it pass. Tests use real temp Git repos and real child processes.
- No network, no LLM calls, no telemetry in core. No push/publish without the owner's explicit approval.
- Mark anything not actually executed as `NOT TESTED` / `UNVERIFIED` in docs.
