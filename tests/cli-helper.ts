import { main } from '../src/cli/main.js';
import type { TempRepo } from './helpers.js';
import { yaml, basePolicy, baseTask, FAKE_RUNNER } from './helpers.js';

export interface CliResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** Run the CLI in-process inside `repo.root`, capturing output. */
export async function cli(repo: TempRepo, ...args: string[]): Promise<CliResult> {
  const prev = process.cwd();
  const outW = process.stdout.write.bind(process.stdout);
  const errW = process.stderr.write.bind(process.stderr);
  let stdout = '';
  let stderr = '';
  process.stdout.write = ((c: string | Uint8Array) => {
    stdout += typeof c === 'string' ? c : Buffer.from(c).toString('utf8');
    return true;
  }) as typeof process.stdout.write;
  process.stderr.write = ((c: string | Uint8Array) => {
    stderr += typeof c === 'string' ? c : Buffer.from(c).toString('utf8');
    return true;
  }) as typeof process.stderr.write;
  process.chdir(repo.root);
  process.env.PROOFTURN_HOME = repo.home;
  try {
    const code = await main(args);
    return { code, stdout, stderr };
  } finally {
    process.chdir(prev);
    process.stdout.write = outW;
    process.stderr.write = errW;
  }
}

export async function approve(repo: TempRepo): Promise<string> {
  const show = await cli(repo, 'policy', 'show', '--json');
  const fp = JSON.parse(show.stdout).fingerprint as string;
  const r = await cli(repo, 'policy', 'approve', '--hash', fp);
  if (r.code !== 0) throw new Error(`approve failed: ${r.stderr}${r.stdout}`);
  return fp;
}

export interface RunnerSpec {
  cases: Array<{ name: string; status?: 'passed' | 'failed' | 'skipped' }>;
  exit?: number;
  writeReport?: boolean;
  sleepMs?: number;
  print?: string;
}

/** Standard fixture: policy + fake runner committed, policy approved, task started. */
export async function setupFixture(repo: TempRepo, opts: { policy?: Record<string, unknown>; task?: Record<string, unknown>; spec?: RunnerSpec; runner?: string } = {}): Promise<void> {
  repo.write('.proofturn/policy.yml', yaml(opts.policy ?? basePolicy()));
  repo.write('task.yml', yaml(opts.task ?? baseTask()));
  repo.write('runner.mjs', opts.runner ?? FAKE_RUNNER);
  repo.write('runner-spec.json', JSON.stringify(opts.spec ?? { cases: [{ name: 'a' }, { name: 'b' }] }));
  repo.write('src/app.js', 'export const x = 1;\n');
  repo.write('.gitignore', 'node_modules/\nrunner-spec.json\n');
  repo.commit('baseline');
  await approve(repo);
  const r = await cli(repo, 'task', 'start', '--file', 'task.yml');
  if (r.code !== 0) throw new Error(`task start failed: ${r.stderr}${r.stdout}`);
}

export function setSpec(repo: TempRepo, spec: RunnerSpec): void {
  repo.write('runner-spec.json', JSON.stringify(spec));
}

export async function verifyJson(repo: TempRepo, ...extra: string[]): Promise<{ code: number; report: any }> {
  const r = await cli(repo, 'verify', '--json', ...extra);
  let report: any;
  try {
    report = JSON.parse(r.stdout);
  } catch {
    throw new Error(`verify did not print JSON (code ${r.code}): ${r.stdout}\n${r.stderr}`);
  }
  return { code: r.code, report };
}
