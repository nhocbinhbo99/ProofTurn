# ADR 0003 — JSON file store with atomic writes and bounded retention

Status: accepted (2026-12-10)

## Decision
- Store layout under `<state>/repos/<repoId>/`: `approval.json`, `tasks/<taskId>.json`, `active-task.json`, `runs/<runId>/report.json`, `runs/<runId>/evidence/*.txt`, `feedback/<taskId>.json`, `lock`.
- Writes go to a temp file in the same directory, then `rename` (atomic on NTFS and POSIX for same-volume renames). A run directory becomes visible only when `report.json` exists.
- Run IDs: `RUN-<UTC yyyymmddHHMMss>-<6 random hex>`; collision → regenerate.
- A lock file (`wx` create, contains pid + timestamp, expires after 10 min) serialises verification per repo.
- Retention defaults: 50 runs / 100 MiB. `gc --dry-run` lists, `gc --apply` deletes oldest runs that are not pinned and not referenced by an active task's latest run.
- SQLite was not needed: queries are by task and time over ≤ hundreds of runs.

## Consequences
Content hashes detect corruption, not tampering. Reports say so.
