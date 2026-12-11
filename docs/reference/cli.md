# CLI reference

Run the built CLI with `node dist/cli/main.js <command>`. All commands accept `--help`. Commands that print data accept
`--json` (stable machine output on stdout; human messages go to stderr).

## Exit codes

| Code | Meaning |
|---|---|
| 0 | `VERIFIED` (or command succeeded) |
| 1 | `FAILED`, or a command refused / found problems |
| 2 | `INCOMPLETE` (something could not be verified: unapproved policy, missing evidence, manual criteria, narrow profile) |
| 3 | `ERROR` (ProofTurn could not run: bad usage, not a Git repo, invalid policy, lock held) |
| 130 | Cancelled (Ctrl+C); the run is recorded as `CANCELLED` |

## Setup

| Command | Purpose |
|---|---|
| `init [--template generic\|node\|laravel] [--force] [--dry-run]` | Write `.proofturn/policy.yml` from a template. Never overwrites without `--force`. |
| `doctor [--json]` | Read-only diagnostics: Node, Git, repo, policy validity, approval, storage, installed hooks. |
| `policy validate [--file <path>] [--json]` | Strict schema validation (unknown keys, duplicate keys and YAML anchors are rejected). |
| `policy show [--json]` | Effective commands with resolved executables, scope, local fingerprint, portable policy hash. |
| `policy approve` | Interactive: prints everything that will run, asks for the first 8 fingerprint characters. |
| `policy approve --hash <fingerprint>` | Non-interactive approval of a fingerprint a human reviewed. |
| `policy approve --policy-hash <hash>` | CI: approve only if the policy matches a portable hash pinned in the workflow ([ADR 0007](../decisions/0007-ci-pinned-policy-hash.md)). |
| `policy revoke` | Remove the approval (history kept). |

Approval is stored outside the repository, in `PROOFTURN_HOME` or the per-user state directory
(`%LOCALAPPDATA%\proofturn` on Windows, `~/Library/Application Support/proofturn` on macOS,
`$XDG_STATE_HOME/proofturn` or `~/.local/state/proofturn` on Linux).

## Tasks

| Command | Purpose |
|---|---|
| `task start --file <task.yml> [--base <ref>] [--allow-dirty] [--replace]` | Start a task pinned to a base commit. A dirty tree is refused unless `--allow-dirty` (pre-existing changes are recorded as baseline). |
| `task status [--task <id>] [--json]` | Criteria, state, last verdict. |
| `task waive --criterion <id> --rationale <text> [--expires <date>]` | Human waiver for one criterion; shown as `WAIVED`, never as `VERIFIED`. |
| `task finish [--rationale <text>]` | Human acceptance. Refused unless the last run is `VERIFIED` with a profile covering all required checks. |
| `task reject [--rationale <text>]` / `task cancel [--reason <text>]` | Close the task. |

## Verification and evidence

| Command | Purpose |
|---|---|
| `verify [--profile <name>] [--task <id>] [--base <ref>] [--ci] [--json]` | Run the approved checks. Without a task, `--base` sets the scope base. |
| `report [<run-id>] [--format text\|json\|html\|md] [--out <file>]` | Render a stored run (latest by default). HTML is self-contained, no scripts. |
| `history [--task <id>] [--limit N] [--json]` | Recent runs. |
| `evidence show <run-id> <evidence-id> [--json]` | One evidence record and its stored artifact. |
| `claims import --file <path> [--run <run-id>] [--json]` | Compare an agent's completion text with a run. Exit 1 if any claim is contradicted. |
| `gc [--apply] [--json]` | Retention by count, age and size budget. Dry run unless `--apply`. |

## Integrations

| Command | Purpose |
|---|---|
| `integrate <claude\|codex\|antigravity> --dry-run\|--apply\|--remove\|--status` | Preview, add, remove or inspect the repo-local hook entry. Antigravity also needs `--experimental`. |
| `hook <provider> <event>` | Internal: called by the provider. Reads the event on stdin, writes the provider's response on stdout. |
| `dashboard [--port <n>]` | Read-only local web UI on `127.0.0.1`; prints a URL with a per-process token. |
| `mcp [--allow-run]` | MCP server on stdio. Read-only tools; `run_verification` only with `--allow-run`. |

## Check types (policy)

| Type | What it proves |
|---|---|
| `git-scope` | Changed paths vs. allow/deny globs, protected paths, symlink and junction escapes. |
| `command` | An approved command ran with the expected exit code; optional test report (`junit` XML or `jest-json` from `jest --json` / Vitest `--reporter=json`) with min tests, max failures/skips. |
| `test-integrity` | No deleted test files, removed assertions or added skip/only markers (heuristic, flagged for review). |
| `regression-proof` | A test fails on the base snapshot and passes on the change. |
| `behavior-diff` | An approved probe prints the same `key<TAB>result` records on the base snapshot and on the change, except keys listed in `allowChanged`. The probe must be unchanged since base and deterministic. |
| `json-key-parity` | Locale/config JSON files share the same key set. |
| `file-exists`, `file-hash` | Required files exist / match a pinned SHA-256. |
| `artifact-manifest` | A ZIP's entries match its sources (read without extraction, with bomb and traversal guards). |
| `receipt` | A JSON receipt from an external tool is present, fresh and pinned to the current subject. |
| `manual` | Always `UNVERIFIED` until a human acts. |

Full schemas: [schemas/policy.schema.json](../../schemas/policy.schema.json), [schemas/task.schema.json](../../schemas/task.schema.json).

## Environment

| Variable | Effect |
|---|---|
| `PROOFTURN_HOME` | Override the state directory (approvals, tasks, runs). |
| `NO_COLOR` | Disable colored terminal output. |
