# Agent integrations (Claude Code, Codex, Antigravity)

AgentLens works without any agent: `agentlens verify` is the whole product. Hooks only *trigger* the same verification at the end of an agent turn and, if you opt in, ask the agent for **one** bounded repair.

| Provider | Hook event | Response used | Status |
|---|---|---|---|
| Claude Code | `Stop` (`.claude/settings.json`, exec form) | `{"decision":"block","reason":…}` / `{"systemMessage":…}` | contract-tested, **live NOT TESTED** |
| Codex | `Stop`, `Interrupt` (`.codex/hooks.json`) | `{"decision":"block","reason":…}` / `{"systemMessage":…}` | contract-tested, **live NOT TESTED** |
| Antigravity | `Stop` (`.agents/hooks.json`) | `{"decision":"continue","reason":…}` | **experimental**: docs unreachable when built, schema assumed |

## Install (repo-scoped, previewed)

```powershell
agentlens integrate claude            # dry run: prints before/after JSON
agentlens integrate claude --apply    # writes .claude/settings.json (backup kept)
agentlens integrate claude --status
agentlens integrate claude --remove   # removes only AgentLens entries
```

The installer refuses to touch a config file it cannot parse, keeps every unrelated hook, and is idempotent. It never installs global hooks and never marks hooks as trusted: Codex requires you to trust new hooks in `/hooks`; Claude Code shows hooks in `/hooks`.

> Do not install the hook in the Claude Code session you use to develop AgentLens itself (self-trigger). Try it in a fixture repository.

## What happens at Stop

1. The adapter normalises the payload. Missing `session_id`/`stop_hook_active` (Claude), `turn_id` (Codex), or anything other than an explicit idle normal completion (Antigravity), running background tasks, or a payload `cwd` from another repository → **no verification, no continuation**.
2. No active task → nothing happens (questions, chit-chat).
3. Verification runs with `feedback.hookProfile` and the `feedback.maxHookCheckMs` budget.
4. The bounded controller decides:
   - `manual` (default): never continues; Claude/Codex get a `systemMessage` advisory.
   - `balanced`/`strict`: continues only when the verdict is `FAILED` and every non-trivial finding is `repairable` (failing tests, missing i18n keys, stale artifact…). Scope violations, policy edits, environment errors, timeouts, missing evidence → human review.
   - Budget: `maxRepairRounds` (default 1), `maxElapsedMs`, repeated finding set, no source change since the last attempt. The attempt counter is persisted **before** the response is written; duplicate delivery of the same event replays "allow stop".
5. The continuation text is a fixed template (finding codes, check ids, run id). Tool output is never pasted in as instructions, and the agent is told not to touch policy, tests or out-of-scope files.

Codex `Interrupt` disables automatic repair for the active task. `agentlens task cancel` does the same for every provider.

## Fail-open, stated plainly

A hook is not a security boundary. Providers may time out, ignore, disable or skip hooks. Every AgentLens failure path allows the stop and writes diagnostics to stderr. Use the CI gate (`docs/ci.md`) for enforcement.

## Live smoke checklist (owner)

Run in a throwaway fixture repository (e.g. the one created by `npm run demo -- --keep`):

1. `agentlens init --template node`, set `feedback.mode: balanced`, approve, `task start`.
2. `agentlens integrate claude --apply`; open Claude Code in that folder and confirm the hook in `/hooks`.
3. Ask the agent to make a change that breaks a test; let it stop.
4. Expected: one continuation with an AgentLens reason; the agent fixes; next Stop verifies; `agentlens task status` shows `Verified`, or `Review` if the budget ran out.
5. Record provider version, OS and the run ids in `docs/research/provider-compatibility.md`.
