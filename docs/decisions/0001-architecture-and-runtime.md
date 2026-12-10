# ADR 0001 — Single TypeScript package on Node LTS, minimal dependencies

Status: accepted (2026-12-10)

## Context
The product is a local CLI that runs on a 16 GB Windows laptop with a nearly full disk, must work offline after install, and must be auditable by reviewers.

## Decision
- One npm package, TypeScript strict, ESM (`"type": "module"`), compiled with `tsc` to `dist/`. No bundler.
- Node `>=20.19` (ESM + `node:util.parseArgs` + `fs.cpSync`). Developed on Node 24 LTS.
- Runtime dependencies (all pinned exactly):
  - `yaml` 2.9.1 (ISC) — YAML 1.2 parser with no code-executing tags; we additionally reject custom tags, cap aliases and size.
  - `zod` 4.6.7 (MIT) — strict schema validation with `.strict()` objects (unknown keys rejected).
  - `fast-xml-parser` 5.12.1 (MIT) — JUnit parsing; does not resolve external entities; we disable entity processing and reject `<!DOCTYPE`.
- Dev: `typescript` 7.0.2, `vitest` 5.1.2, `@types/node`.
- No React/Vite for the dashboard (ADR 0005), no MCP SDK (ADR 0006), no SQLite (JSON file store, ADR 0003).

## Consequences
- `npm ls --omit=dev` stays small; nothing runs install scripts at runtime.
- Some helpers are hand-written (glob matching, ZIP central-directory reader, MCP JSON-RPC). They are unit-tested with negative cases.
