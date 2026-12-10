# Landscape and naming research

> Note (2026-12-10): this research was written under the working name AgentLens. The project was renamed to **ProofTurn**
> because the npm name `agentlens` belongs to an unrelated package; `proofturn` was unregistered on npm at that date.

Accessed: 2026-12-10. Method: npm registry queries (`npm view`), web search, official docs fetch. Nothing below was executed from third-party repositories; no third-party code was copied into AgentLens.

## Environment inventory (owner machine, 2026-12-10)

| Item | Value |
|---|---|
| OS | Windows 11 Home 10.0.26300 |
| Node / npm | v24.22.1 / 11.19.1 |
| Git | 2.56.0.windows.1 |
| Free disk | C: 17.3 GB, D: 48.7 GB |
| Provider CLIs | Claude Code (host of this session). Antigravity / Codex not probed (no install attempted). |

## Adjacent tools

| Project | What it does | Status in this research | License (as published) | Reuse decision |
|---|---|---|---|---|
| [trustbut](https://github.com/isAlmogK/trustbut) (npm `trustbut@0.7.0`) | "Verifiable receipts for code written by AI coding agents"; fail-before/pass-after, receipts | documented only (npm metadata read; not installed, not executed) | Apache-2.0 (npm metadata) | Optional external tool. AgentLens ships its own minimal `regression-proof` check for tiny trusted fixtures and an import adapter that treats unknown receipts as `UNVERIFIED`. No code copied. |
| [ProofLedger](https://github.com/hyzAI/proofledger) | Claim/evidence ledger, MCP | documented only | MIT (per plan; not re-verified) | Architecture reference only |
| [AgentProof](https://github.com/RengGyu/AgentProof) | Task/PR evidence UX | documented only | not verified | Reference only; no code use |
| CI required checks (GitHub) | Merge gate | documented | n/a | AgentLens CI mode is a *producer* of a required check, not a replacement |
| Mutation testing (Stryker etc.) | Test adequacy | documented | various | Out of scope; complementary |
| Agent stop hooks (Claude Code / Codex / Antigravity) | Lifecycle callback at end of turn | see provider-compatibility.md | n/a | Primary integration surface |

Gap AgentLens targets: requirement-to-evidence mapping with an explicit abstain state (`UNVERIFIED`/`INCOMPLETE`), approval-pinned policy stored outside the agent-editable repo, bounded repair loop with persistent budget, and one CLI that works the same with or without an AI agent.

## Naming collision check

| Name | npm registry (2026-12-10) | Notes |
|---|---|---|
| `agentlens` | **taken** (v1.0.0) | Also several GitHub projects (RobertTLange/agentlens, agentlens-hq/agentlens, agentkitai/agentlens). Never run `npx agentlens`. |
| `agent-lens` | free | Too close to the collisions above |
| `proofgate` | **taken** (v0.1.1) | |
| `agentverify` | **taken** (v2.2.0) | |
| `agent-proofgate` | free | |
| `evidencegate` | free | |
| `verigate` | free | |
| `agent-verdict` | free | |

### Proposed release names (owner decides; nothing registered)

1. **EvidenceGate** (`evidencegate`) — says exactly what the product does: gate on evidence, not on claims.
2. **Verdict for Agents** (`agent-verdict`) — maps directly to the core concept (verdict + abstain).
3. **VeriGate** (`verigate`) — short, CLI-friendly; check trademarks before use.

Until the owner chooses, the package is `@agentlens-dev/cli`, `private: true`, binary `agentlens`.

## Open questions

- trustbut receipt schema at a pinned version (needs owner OK to download/inspect the tarball).
- Antigravity hooks documentation could not be fetched from this network (ECONNREFUSED); see provider-compatibility.md.
