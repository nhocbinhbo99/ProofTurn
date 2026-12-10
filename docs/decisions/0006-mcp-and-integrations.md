# ADR 0006 — Hand-rolled minimal MCP stdio server; hook adapters without provider SDKs

Status: accepted (2026-12-10)

## Context
The official MCP TypeScript SDK brings an HTTP server stack and many transitive dependencies. AgentLens only needs stdio + `initialize`, `tools/list`, `tools/call`, `ping`.

## Decision
- Implement newline-delimited JSON-RPC 2.0 over stdio per the MCP stdio transport. Supported protocol versions: `2025-11-25`, `2025-06-18`, `2025-03-26`, `2024-11-05` (echo the client's if supported, else the latest).
- Tools are read-only. `run_verification` exists only when the server is started with `--allow-run`, and runs the already-approved policy with no caller-supplied command/args/env.
- No tool can approve policy, waive, edit, push or publish.
- Hook adapters are pure functions (`normalizeEvent`, `formatResponse`) plus an installer that edits only AgentLens-owned entries in repo-scoped config files after a preview.

## Consequences
If a future MCP client needs features beyond this subset (resources, streaming), switch to the official SDK behind the same tool registry.
