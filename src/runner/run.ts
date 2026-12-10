import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { resolveExecutable, cmdSafeArg, cmdQuote, type ResolvedExecutable } from './resolve.js';
import { redact, secretEnvValues, stripControl } from './redact.js';

export interface RunSpec {
  file: string;
  args: string[];
  cwd: string;
  repoRoot: string;
  env: Record<string, string>;
  timeoutMs: number;
  allowRepoLocal: boolean;
  maxCaptureBytes: number;
  signal?: AbortSignal;
}

export interface StreamCapture {
  bytes: number;
  sha256: string;
  /** Redacted, control-stripped preview (≤ maxCaptureBytes). */
  preview: string;
  truncated: boolean;
  redacted: boolean;
}

export interface RunOutcome {
  kind: 'exited' | 'timeout' | 'cancelled' | 'spawn-error' | 'refused';
  exitCode: number | null;
  signal: string | null;
  durationMs: number;
  stdout: StreamCapture;
  stderr: StreamCapture;
  resolved: ResolvedExecutable | null;
  /** Sanitised argv actually used (after placeholder substitution, before cmd wrapping). */
  argv: string[];
  error?: string;
  errorCode?: 'F-RUNNER-NOT-FOUND' | 'F-RUNNER-REPO-LOCAL' | 'F-RUNNER-UNSAFE-ARG' | 'F-RUNNER-SPAWN';
}

/** Environment passed to children: a small allowlist plus the policy-declared env. */
const INHERIT = ['PATH', 'Path', 'PATHEXT', 'SystemRoot', 'SYSTEMROOT', 'windir', 'ComSpec', 'TEMP', 'TMP', 'TMPDIR', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'ProgramData', 'ProgramFiles', 'ProgramFiles(x86)', 'LANG', 'LC_ALL', 'TZ', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'OS'];

export function childEnv(declared: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const k of INHERIT) {
    const v = process.env[k];
    if (v !== undefined) env[k] = v;
  }
  env.CI = env.CI ?? 'true';
  env.NO_COLOR = '1';
  env.FORCE_COLOR = '0';
  env.AGENTLENS_CHILD = '1';
  return { ...env, ...declared };
}

class Capture {
  private readonly hash = createHash('sha256');
  private bytes = 0;
  private readonly chunks: Buffer[] = [];
  private kept = 0;
  constructor(private readonly max: number) {}
  push(b: Buffer): void {
    this.hash.update(b);
    this.bytes += b.length;
    if (this.kept < this.max) {
      const slice = b.subarray(0, this.max - this.kept);
      this.chunks.push(slice);
      this.kept += slice.length;
    }
  }
  finish(secrets: string[]): StreamCapture {
    const raw = stripControl(Buffer.concat(this.chunks).toString('utf8'));
    const r = redact(raw, secrets);
    return { bytes: this.bytes, sha256: this.hash.digest('hex'), preview: r.text, truncated: this.bytes > this.kept, redacted: r.redacted };
  }
}

function emptyCapture(): StreamCapture {
  return { bytes: 0, sha256: createHash('sha256').digest('hex'), preview: '', truncated: false, redacted: false };
}

export function killTree(pid: number): void {
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
  } else {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        /* already gone */
      }
    }
  }
}

export async function runApproved(spec: RunSpec): Promise<RunOutcome> {
  const started = performance.now();
  const env = childEnv(spec.env);
  const secrets = secretEnvValues(env);
  const base = { argv: [spec.file, ...spec.args], stdout: emptyCapture(), stderr: emptyCapture(), exitCode: null, signal: null };
  const resolved = resolveExecutable(spec.file, spec.cwd, spec.repoRoot, env.PATH ?? env.Path);
  if (!resolved) {
    return { ...base, kind: 'refused', durationMs: 0, resolved: null, error: `Executable '${spec.file}' not found on PATH.`, errorCode: 'F-RUNNER-NOT-FOUND' };
  }
  if (resolved.insideRepo && !spec.allowRepoLocal) {
    return {
      ...base,
      kind: 'refused',
      durationMs: 0,
      resolved,
      error: `Executable resolves inside the repository (${spec.file}); set exec.allowRepoLocal: true and re-approve if intended.`,
      errorCode: 'F-RUNNER-REPO-LOCAL',
    };
  }
  let cmd = resolved.path;
  let args = spec.args;
  let verbatim = false;
  if (resolved.launch === 'cmd-wrapper') {
    const bad = spec.args.find((a) => !cmdSafeArg(a));
    if (bad !== undefined || !cmdSafeArg(resolved.path)) {
      return {
        ...base,
        kind: 'refused',
        durationMs: 0,
        resolved,
        error: `Argument contains characters that are unsafe for cmd.exe: ${JSON.stringify(bad ?? resolved.path)}`,
        errorCode: 'F-RUNNER-UNSAFE-ARG',
      };
    }
    cmd = process.env.ComSpec ?? 'cmd.exe';
    args = ['/d', '/s', '/c', `"${[cmdQuote(resolved.path), ...spec.args.map(cmdQuote)].join(' ')}"`];
    verbatim = true;
  }

  return new Promise<RunOutcome>((resolveP) => {
    const out = new Capture(spec.maxCaptureBytes);
    const err = new Capture(spec.maxCaptureBytes);
    let settled = false;
    let kind: RunOutcome['kind'] = 'exited';
    const child = spawn(cmd, args, {
      cwd: spec.cwd,
      env,
      shell: false,
      windowsHide: true,
      windowsVerbatimArguments: verbatim,
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const finish = (o: Partial<RunOutcome>): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      spec.signal?.removeEventListener('abort', onAbort);
      resolveP({
        kind,
        exitCode: null,
        signal: null,
        argv: base.argv,
        resolved,
        durationMs: Math.round(performance.now() - started),
        stdout: out.finish(secrets),
        stderr: err.finish(secrets),
        ...o,
      });
    };
    const timer = setTimeout(() => {
      kind = 'timeout';
      if (child.pid) killTree(child.pid);
    }, spec.timeoutMs);
    const onAbort = (): void => {
      kind = 'cancelled';
      if (child.pid) killTree(child.pid);
    };
    if (spec.signal) {
      if (spec.signal.aborted) onAbort();
      else spec.signal.addEventListener('abort', onAbort, { once: true });
    }
    child.stdout?.on('data', (b: Buffer) => out.push(b));
    child.stderr?.on('data', (b: Buffer) => err.push(b));
    child.on('error', (e) => {
      kind = 'spawn-error';
      finish({ error: e.message, errorCode: 'F-RUNNER-SPAWN' });
    });
    child.on('close', (code, signal) => finish({ exitCode: code, signal: signal ?? null }));
  });
}
