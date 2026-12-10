import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { stringify } from 'yaml';

export function sh(cwd: string, cmd: string, args: string[]): string {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')} failed: ${r.stderr}`);
  return r.stdout.trim();
}

export interface TempRepo {
  root: string;
  home: string;
  write(rel: string, content: string): void;
  remove(rel: string): void;
  git(...args: string[]): string;
  commit(msg?: string): string;
  cleanup(): void;
}

/** A real temporary Git repository plus an isolated PROOFTURN_HOME. */
export function tempRepo(files: Record<string, string> = {}): TempRepo {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'al-repo-')));
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'al-home-')));
  process.env.PROOFTURN_HOME = home;
  sh(root, 'git', ['init', '-q', '-b', 'main']);
  sh(root, 'git', ['config', 'user.email', 'test@example.com']);
  sh(root, 'git', ['config', 'user.name', 'Test']);
  sh(root, 'git', ['config', 'core.autocrlf', 'false']);
  sh(root, 'git', ['config', 'commit.gpgsign', 'false']);
  const repo: TempRepo = {
    root,
    home,
    write(rel, content) {
      const p = join(root, rel);
      mkdirSync(dirname(p), { recursive: true });
      writeFileSync(p, content);
    },
    remove(rel) {
      rmSync(join(root, rel), { force: true, recursive: true });
    },
    git: (...args) => sh(root, 'git', args),
    commit(msg = 'commit') {
      sh(root, 'git', ['add', '-A']);
      sh(root, 'git', ['commit', '-q', '--allow-empty', '-m', msg]);
      return sh(root, 'git', ['rev-parse', 'HEAD']);
    },
    cleanup() {
      rmSync(root, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
    },
  };
  for (const [k, v] of Object.entries(files)) repo.write(k, v);
  return repo;
}

export function yaml(obj: unknown): string {
  return stringify(obj);
}

/** A node script used as a deterministic "test runner" that writes JUnit XML. */
export const FAKE_RUNNER = `
import { writeFileSync, readFileSync } from 'node:fs';
const out = process.argv[2];
const spec = JSON.parse(readFileSync('runner-spec.json', 'utf8'));
if (spec.sleepMs) { const end = Date.now() + spec.sleepMs; while (Date.now() < end) {} }
if (spec.print) process.stdout.write(spec.print);
if (spec.writeReport !== false) {
  const cases = spec.cases.map(c => '<testcase name="' + c.name + '" classname="suite">' + (c.status === 'failed' ? '<failure message="boom"/>' : c.status === 'skipped' ? '<skipped/>' : '') + '</testcase>').join('');
  writeFileSync(out, '<?xml version="1.0"?><testsuites><testsuite name="s" tests="' + spec.cases.length + '">' + cases + '</testsuite></testsuites>');
}
process.exit(spec.exit ?? 0);
`;

export function basePolicy(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schemaVersion: 1,
    project: { id: 'fixture' },
    scope: { allow: ['src/**', 'test/**', 'runner.mjs', 'tools/**'], deny: ['src/secret/**'] },
    profiles: { quick: { checks: ['scope'] }, full: { checks: ['scope', 'tests'] } },
    checks: [
      { id: 'scope', type: 'git-scope', required: true },
      {
        id: 'tests',
        type: 'command',
        required: true,
        exec: { file: 'node', args: ['runner.mjs', '{{reportDir}}/junit.xml'], timeoutMs: 20000 },
        report: { format: 'junit', path: '{{reportDir}}/junit.xml', minTests: 1 },
      },
    ],
    ...over,
  };
}

export function baseTask(criteria?: unknown[]): Record<string, unknown> {
  return {
    schemaVersion: 1,
    task: {
      id: 'T-1',
      title: 'Fixture task',
      criteria: criteria ?? [
        { id: 'AC-01', description: 'scope', requires: ['scope'] },
        { id: 'AC-02', description: 'tests pass', requires: ['tests'] },
      ],
    },
  };
}
