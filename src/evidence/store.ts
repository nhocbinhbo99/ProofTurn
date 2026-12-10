import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, writeSync, lstatSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, relative, isAbsolute } from 'node:path';
import { ProofTurnError } from '../core/errors.js';
import { randomHex, utcStamp } from '../core/hash.js';

export const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;

export function assertSafeId(id: string, what = 'id'): string {
  if (!SAFE_ID.test(id) || id.includes('..')) throw new ProofTurnError('E_USAGE', `Invalid ${what}: ${JSON.stringify(id)}`);
  return id;
}

/** Per-user state root, outside any repository. */
export function stateHome(): string {
  if (process.env.PROOFTURN_HOME) return process.env.PROOFTURN_HOME;
  if (process.platform === 'win32') {
    return join(process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local'), 'proofturn');
  }
  if (process.platform === 'darwin') return join(homedir(), 'Library', 'Application Support', 'proofturn');
  return join(process.env.XDG_STATE_HOME ?? join(homedir(), '.local', 'state'), 'proofturn');
}

export function writeAtomic(path: string, data: string | Buffer): void {
  const tmp = `${path}.${process.pid}.${randomHex(4)}.tmp`;
  writeFileSync(tmp, data, { mode: 0o600 });
  renameSync(tmp, path);
}

export function readJson<T>(path: string): T | null {
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as T;
  } catch {
    throw new ProofTurnError('E_STORE', `Corrupt state file: ${path}`, 'Inspect or delete the file; ProofTurn will not guess its contents.');
  }
}

export class RepoStore {
  readonly dir: string;
  constructor(readonly repoId: string, home = stateHome()) {
    assertSafeId(repoId, 'repo id');
    this.dir = join(home, 'repos', repoId);
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    for (const sub of ['tasks', 'runs', 'feedback', 'events']) mkdirSync(join(this.dir, sub), { recursive: true, mode: 0o700 });
  }

  path(...parts: string[]): string {
    const p = join(this.dir, ...parts);
    const r = relative(this.dir, p);
    if (r.startsWith('..') || isAbsolute(r)) throw new ProofTurnError('E_STORE', 'Path escapes the managed store.');
    return p;
  }

  read<T>(...parts: string[]): T | null {
    return readJson<T>(this.path(...parts));
  }

  write(value: unknown, ...parts: string[]): void {
    writeAtomic(this.path(...parts), JSON.stringify(value, null, 2));
  }

  remove(...parts: string[]): void {
    rmSync(this.path(...parts), { force: true, recursive: true });
  }

  newRunId(): string {
    for (let i = 0; i < 5; i++) {
      const id = `RUN-${utcStamp()}-${randomHex(3)}`;
      if (!existsSync(this.path('runs', id))) return id;
    }
    throw new ProofTurnError('E_STORE', 'Could not allocate a unique run id.');
  }

  runDir(runId: string): string {
    return this.path('runs', assertSafeId(runId, 'run id'));
  }

  /** Completed runs only (report.json present), newest first. */
  listRuns(): Array<{ runId: string; mtimeMs: number; bytes: number }> {
    const dir = this.path('runs');
    const out: Array<{ runId: string; mtimeMs: number; bytes: number }> = [];
    for (const name of readdirSync(dir)) {
      if (!SAFE_ID.test(name)) continue;
      const rep = join(dir, name, 'report.json');
      if (!existsSync(rep)) continue;
      out.push({ runId: name, mtimeMs: statSync(rep).mtimeMs, bytes: dirSize(join(dir, name)) });
    }
    return out.sort((a, b) => b.runId.localeCompare(a.runId));
  }

  /** Resolve a file inside a run directory, refusing traversal and symlinks. */
  runFile(runId: string, rel: string): string {
    const base = this.runDir(runId);
    const p = join(base, rel);
    const r = relative(base, p);
    if (!rel || r.startsWith('..') || isAbsolute(r)) throw new ProofTurnError('E_USAGE', 'Evidence path escapes the run directory.');
    if (!existsSync(p)) throw new ProofTurnError('E_NOT_FOUND', 'Evidence file not found.');
    if (lstatSync(p).isSymbolicLink()) throw new ProofTurnError('E_USAGE', 'Evidence path is a symlink.');
    const real = realpathSync(p);
    const rr = relative(realpathSync(base), real);
    if (rr.startsWith('..') || isAbsolute(rr)) throw new ProofTurnError('E_USAGE', 'Evidence path escapes the run directory.');
    return real;
  }
}

export function dirSize(dir: string): number {
  let total = 0;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) total += dirSize(p);
    else if (e.isFile()) total += statSync(p).size;
  }
  return total;
}

export interface LockHandle {
  release(): void;
}

const LOCK_TTL_MS = 10 * 60 * 1000;

/** Exclusive per-repo lock using O_EXCL create. Stale locks (dead pid or > TTL) are recovered. */
export function acquireLock(store: RepoStore, owner: string): LockHandle {
  const p = store.path('lock');
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(p, 'wx', 0o600);
      writeSync(fd, JSON.stringify({ pid: process.pid, owner, at: new Date().toISOString() }));
      closeSync(fd);
      return {
        release: () => {
          try {
            const cur = JSON.parse(readFileSync(p, 'utf8')) as { pid: number };
            if (cur.pid === process.pid) rmSync(p, { force: true });
          } catch {
            /* already gone */
          }
        },
      };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      let stale = false;
      try {
        const cur = JSON.parse(readFileSync(p, 'utf8')) as { pid: number; at: string };
        const age = Date.now() - Date.parse(cur.at);
        stale = age > LOCK_TTL_MS || !pidAlive(cur.pid);
      } catch {
        stale = true; // unreadable lock: treat as crashed writer
      }
      if (stale && attempt === 0) {
        rmSync(p, { force: true });
        continue;
      }
      throw new ProofTurnError('E_LOCKED', 'Another ProofTurn verification is running for this repository.', 'Wait for it to finish; stale locks expire after 10 minutes.');
    }
  }
  throw new ProofTurnError('E_LOCKED', 'Could not acquire repository lock.');
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}
