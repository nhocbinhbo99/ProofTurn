# Provider capability matrix

Accessed 2026-12-10. "Documented" means read in official docs; "contract-tested" means ProofTurn has fixture tests for the documented payload/response; "live" means an actual provider session triggered the hook. **No provider is live-verified yet.**

| Capability | Claude Code | Codex | Antigravity |
|---|---|---|---|
| Source | [code.claude.com/docs/en/hooks](https://code.claude.com/docs/en/hooks) (read) | [learn.chatgpt.com/docs/hooks](https://learn.chatgpt.com/docs/hooks) (redirect target of developers.openai.com/codex/hooks, read) | [antigravity.google/docs/hooks](https://antigravity.google/docs/hooks) — **fetch failed (ECONNREFUSED)**; only search snippets + a forum report |
| Repo-scoped config | `.claude/settings.json` (also `.claude/settings.local.json`) | `.codex/hooks.json` (trusted project layers only) or `[hooks]` in `config.toml` | `.agents/hooks.json` (global `~/.gemini/config/hooks.json`) |
| Structure | `hooks.<Event>[] -> {matcher?, hooks[]: {type:"command", command, args?, timeout?, shell?}}` | `hooks.<Event>[] -> {matcher?, hooks[]: {type:"command", command, timeout?, commandWindows?}}` | Not confirmed. Plan text says named hook groups. Installer writes only after showing preview. |
| Stop stdin | `session_id`, `transcript_path`, `cwd`, `hook_event_name`, `permission_mode`, `stop_hook_active`, `last_assistant_message`, `background_tasks[]` | `session_id`, `transcript_path`, `cwd`, `hook_event_name`, `model`, `permission_mode`, `turn_id`, `stop_hook_active`, `last_assistant_message` | Not confirmed (plan mentions `fullyIdle`, termination reason, continuation flag) |
| Continue response | stdout `{"decision":"block","reason":"..."}` exit 0 | stdout `{"decision":"block","reason":"..."}` exit 0; reason becomes a new user-like prompt | `{"decision":"continue","reason":"..."}` (per plan and forum report; unverified) |
| Allow stop | exit 0, empty stdout | exit 0, empty stdout (plain text on stdout is invalid for Stop) | unverified; ProofTurn emits empty stdout and exit 0 |
| Loop guard | `stop_hook_active` | `stop_hook_active` | continuation flag (unverified) |
| Default timeout | 600 s (command) | 600 s | unknown |
| Trust | settings files; hooks reviewed by user | non-managed hooks must be trusted via `/hooks`; hash-pinned | unknown |
| Windows | exec form (`command` + `args`) needs a real `.exe`; shell form uses Git Bash or PowerShell | `commandWindows` override | Forum report: Stop/PostToolUse hooks never fired on IDE 1.107.0 Windows |
| Hook is a security boundary? | No | No | No (may fail open) |

## ProofTurn adapter decisions

- Claude Code: installer writes **exec form** (`command` = absolute `node.exe`, `args` = [absolute `dist/cli/main.js`, `hook`, `claude`, `stop`]). This avoids shell quoting on Windows entirely.
- Codex: `command` uses POSIX quoting; `commandWindows` uses a quoted Windows command line. Codex requires the user to trust the hook in `/hooks`; ProofTurn never bypasses trust.
- Antigravity: adapter is **experimental / documented-only**. Response uses `decision: "continue"` only when the payload explicitly indicates a normal completion; unknown payload shapes produce no continuation (fail-safe = allow stop + advisory record).
- All adapters: never continue when `stop_hook_active`/continuation flag is true and the persisted budget is exhausted; never continue on cancel/error/unknown termination; default budget = 1 continuation per task.

## Live smoke status

| Provider | Version | OS | Contract tests | Live smoke |
|---|---|---|---|---|
| Claude Code | not recorded | Windows 11 | yes (`tests/contract/providers.test.ts`, `tests/integration/hook.test.ts`) | NOT TESTED — must not be installed into the session building this repo (self-trigger risk); owner can run `docs/verification/live-smoke.md` |
| Codex | not installed/probed | — | yes | NOT TESTED |
| Antigravity | not installed/probed | — | yes (assumed schema) | NOT TESTED; docs unreachable |
