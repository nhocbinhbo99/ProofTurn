import { spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { ProofTurnError } from '../core/errors.js';
import { sha256 } from '../core/hash.js';

/** Read-only Git access: argv only, no shell, no fetch, no mutation. */
export interface GitResult {
  status: number;
  stdout: Buffer;
  stderr: string;
}

const SAFE_ENV_KEYS = ['PATH', 'Path', 'SystemRoot', 'HOME', 'USERPROFILE', 'TEMP', 'TMP', 'LANG', 'ComSpec', 'PATHEXT'];

function gitEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const k of SAFE_ENV_KEYS) if (process.env[k] !== undefined) env[k] = process.env[k];
  env.GIT_TERMINAL_PROMPT = '0';
  env.GIT_OPTIONAL_LOCKS = '0'; // do not take index.lock for status refresh
  env.LC_ALL = 'C';
  return env;
}

export function git(cwd: string, args: string[], opts: { allowFail?: boolean; maxBuffer?: number } = {}): GitResult {
  const r = spawnSync('git', ['-c', 'core.quotepath=off', '-c', 'core.fsmonitor=false', ...args], {
    cwd,
    env: gitEnv(),
    shell: false,
    windowsHide: true,
    maxBuffer: opts.maxBuffer ?? 64 * 1024 * 1024,
  });
  if (r.error) throw new ProofTurnError('E_GIT', `git could not be started: ${r.error.message}`, 'Install Git and make sure it is on PATH.');
  const res: GitResult = { status: r.status ?? -1, stdout: r.stdout ?? Buffer.alloc(0), stderr: (r.stderr ?? Buffer.alloc(0)).toString('utf8') };
  if (res.status !== 0 && !opts.allowFail) {
    throw new ProofTurnError('E_GIT', `git ${args[0]} failed: ${res.stderr.trim().split('\n')[0] ?? ''}`);
  }
  return res;
}

export function gitText(cwd: string, args: string[]): string {
  return git(cwd, args).stdout.toString('utf8').trim();
}

export function findRepoRoot(cwd: string): string {
  const r = git(cwd, ['rev-parse', '--show-toplevel'], { allowFail: true });
  if (r.status !== 0) throw new ProofTurnError('E_NOT_GIT_REPO', `Not inside a Git repository: ${cwd}`, 'Run `git init` first.');
  const top = r.stdout.toString('utf8').trim();
  return realpathSync(top);
}

/** Stable identity of a repository/worktree: hash of canonical top-level path. */
export function repoIdentity(root: string): string {
  let p = realpathSync(root).replace(/\\/g, '/');
  if (process.platform === 'win32') p = p.toLowerCase();
  return sha256(p).slice(0, 24);
}

export function headSha(root: string): string | null {
  const r = git(root, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'], { allowFail: true });
  return r.status === 0 ? r.stdout.toString('utf8').trim() : null;
}

export function currentBranch(root: string): string | null {
  const r = git(root, ['symbolic-ref', '--quiet', '--short', 'HEAD'], { allowFail: true });
  return r.status === 0 ? r.stdout.toString('utf8').trim() : null;
}

const REF_RE = /^(?!-)(?!.*\.\.)[A-Za-z0-9._\/@{}^~-]{1,200}$/;

export function resolveCommit(root: string, ref: string): string {
  if (!REF_RE.test(ref)) throw new ProofTurnError('E_USAGE', `Invalid ref: ${JSON.stringify(ref)}`);
  const r = git(root, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`], { allowFail: true });
  if (r.status !== 0) throw new ProofTurnError('E_GIT', `Cannot resolve ref '${ref}' to a commit.`);
  return r.stdout.toString('utf8').trim();
}

export function splitZ(buf: Buffer): string[] {
  const s = buf.toString('utf8');
  const parts = s.split('\0');
  if (parts.length && parts[parts.length - 1] === '') parts.pop();
  return parts;
}

export function showFileAt(root: string, sha: string, path: string): Buffer | null {
  const r = git(root, ['show', `${sha}:${path}`], { allowFail: true });
  return r.status === 0 ? r.stdout : null;
}
