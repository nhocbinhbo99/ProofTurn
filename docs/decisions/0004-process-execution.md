# ADR 0004 — Approved command execution without a shell

Status: accepted (2026-12-10)

## Decision
- Commands are `exec.file` + `exec.args[]`, spawned with `shell: false`, minimal inherited environment (allowlist: PATH, SystemRoot, TEMP/TMP, HOME/USERPROFILE, APPDATA/LOCALAPPDATA, ComSpec, PATHEXT, LANG, plus declared `env`).
- Executable resolution searches `PATH` (with `PATHEXT` on Windows), skips empty/relative PATH entries and refuses any result inside the repository unless `exec.allowRepoLocal: true` (prevents shadowing such as a planted `git.cmd`).
- Windows `.cmd`/`.bat` cannot be spawned without a shell since Node's CVE-2024-27980 fix. ProofTurn runs them via `cmd.exe /d /s /c` **only if every argument matches a conservative safe character set** (no `& | < > ^ % ! " ( ) ` newline). Otherwise the check is `ERROR` with `F-RUNNER-UNSAFE-ARG`. No string concatenation of untrusted text.
- Placeholders: `{{reportDir}}` (fresh per-run directory in the state store) and `{{repoRoot}}` are the only substitutions.
- Timeouts kill the process tree (`taskkill /T /F` on Windows, process group `SIGKILL` on POSIX). stdout/stderr are hashed in full (streaming SHA-256) and captured up to `maxLogBytesPerStream`, redacted before persistence.

## Not a sandbox
`shell: false` prevents shell injection through arguments. It does not stop project code (tests, build scripts) from reading files or using the network. Docs and reports state this.
