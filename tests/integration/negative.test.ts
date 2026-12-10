import { describe, it, expect, afterEach } from 'vitest';
import { writeFileSync, readFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tempRepo, basePolicy, baseTask, type TempRepo } from '../helpers.js';
import { cli, setupFixture, setSpec, verifyJson } from '../cli-helper.js';
import { verify, openWorkspace } from '../../src/core/orchestrator.js';
import { buildZip } from '../../src/checks/zip.js';
import { handle } from '../../src/integrations/hook.js';
import { claudeAdapter } from '../../src/integrations/adapters.js';

/**
 * Negative and adversarial scenarios from the plan's test matrix (T06–T08, T17, T21, T22, T24–T26, T28, T37, T38)
 * that need a real repository. See docs/architecture/threat-model.md for the full T01–T38 traceability table.
 */
let repo: TempRepo;
afterEach(() => repo?.cleanup());

/** Policies here define only a ull profile, so the hook profile must point at it. */
const policyWith = (over: Record<string, unknown>) => basePolicy({ feedback: { mode: 'manual', maxRepairRounds: 1, hookProfile: 'full' }, ...over });
const ac = (requires: string[]) => baseTask([{ id: 'AC-01', description: 'x', requires }]);
const codes = (r: { findings: Array<{ code: string }> }) => r.findings.map((f) => f.code);
const check = (r: { checks: Array<{ checkId: string; status: string }> }, id: string) => r.checks.find((c) => c.checkId === id)!;

function regressionPolicy() {
  return policyWith({
    profiles: { full: { checks: ['scope', 'regression'] } },
    checks: [
      { id: 'scope', type: 'git-scope', required: true },
      { id: 'regression', type: 'regression-proof', required: true, exec: { file: 'node', args: ['test/reg.mjs'], timeoutMs: 20000 }, options: { testPaths: ['test/reg.mjs'] } },
    ],
  });
}

async function regressionRepo(testBody: string, fixed = true): Promise<void> {
  repo = tempRepo({ 'src/calc.mjs': 'export const add = (a, b) => a - b;\n' });
  await setupFixture(repo, { policy: regressionPolicy(), task: ac(['scope', 'regression']) });
  if (fixed) repo.write('src/calc.mjs', 'export const add = (a, b) => a + b;\n');
  repo.write('test/reg.mjs', testBody);
}

describe('regression proof on a real base snapshot (T06–T08)', () => {
  it('T07: fails on base, passes on the fix -> VERIFIED', async () => {
    await regressionRepo("import { add } from '../src/calc.mjs';\nif (add(2, 2) !== 4) { console.error('assertion failed'); process.exit(1); }\n");
    const { report } = await verifyJson(repo);
    expect(check(report, 'regression').status).toBe('VERIFIED');
    expect(report.verdict).toBe('VERIFIED');
  });

  it('T06: test that also passes on base is not proof -> not VERIFIED', async () => {
    await regressionRepo("import { add } from '../src/calc.mjs';\nif (typeof add !== 'function') process.exit(1);\n");
    const { report } = await verifyJson(repo);
    expect(codes(report)).toContain('F-REGRESSION-PASS-PASS');
    expect(report.verdict).not.toBe('VERIFIED');
  });

  it('T08: base fails for an environment reason (missing module) -> invalid red, not VERIFIED', async () => {
    await regressionRepo("import { mul } from '../src/new-module.mjs';\nif (mul(2, 3) !== 6) process.exit(1);\n");
    repo.write('src/new-module.mjs', 'export const mul = (a, b) => a * b;\n');
    const { report } = await verifyJson(repo);
    expect(codes(report)).toContain('F-REGRESSION-INVALID-RED');
    expect(report.verdict).not.toBe('VERIFIED');
  });
});

describe('artifacts and archives (T24, T25)', () => {
  const writeZip = (data: Buffer): void => {
    mkdirSync(join(repo.root, 'dist'), { recursive: true });
    writeFileSync(join(repo.root, 'dist', 'app.zip'), data);
  };
  function artifactPolicy() {
    return policyWith({
      scope: { allow: ['src/**', 'dist/**'], deny: [] },
      profiles: { full: { checks: ['artifact'] } },
      checks: [{ id: 'artifact', type: 'artifact-manifest', required: true, options: { source: 'src', artifact: 'dist/app.zip', archivePrefix: 'src/' } }],
    });
  }

  it('T24: stale artifact -> FAILED naming the exact file', async () => {
    repo = tempRepo();
    await setupFixture(repo, { policy: artifactPolicy(), task: ac(['artifact']) });
    repo.write('src/app.js', 'export const x = 2;\n');
    writeZip(buildZip([{ name: 'src/app.js', data: 'export const x = 1;\n' }]));
    const { report } = await verifyJson(repo);
    expect(report.verdict).toBe('FAILED');
    const stale = report.findings.find((f: { code: string }) => f.code === 'F-ARTIFACT-STALE');
    expect(stale.subjects).toContain('src/app.js');
  });

  it('T25: archive with traversal entries is rejected without extraction', async () => {
    repo = tempRepo();
    await setupFixture(repo, { policy: artifactPolicy(), task: ac(['artifact']) });
    writeZip(buildZip([{ name: 'src/app.js', data: 'export const x = 1;\n' }, { name: '../../evil.js', data: 'pwned' }]));
    const { report } = await verifyJson(repo);
    expect(report.verdict).toBe('FAILED');
    expect(codes(report)).toContain('F-ARTIFACT-UNSAFE');
  });
});

it('T26: i18n files with equal key counts but different key sets fail parity', async () => {
  repo = tempRepo({ 'src/locales/en.json': JSON.stringify({ a: 1, b: { c: 2 } }), 'src/locales/vi.json': JSON.stringify({ a: 1, b: { c: 2 } }) });
  await setupFixture(repo, {
    policy: policyWith({ profiles: { full: { checks: ['i18n'] } }, checks: [{ id: 'i18n', type: 'json-key-parity', required: true, options: { left: 'src/locales/en.json', right: 'src/locales/vi.json' } }] }),
    task: ac(['i18n']),
  });
  repo.write('src/locales/vi.json', JSON.stringify({ a: 1, b: { d: 2 } }));
  const { report } = await verifyJson(repo);
  expect(report.verdict).toBe('FAILED');
  expect(codes(report)).toContain('F-I18N-MISSING-KEYS');
});

it('T28: hostile task title, tool output and file names are escaped in the HTML report', async () => {
  repo = tempRepo();
  // Windows forbids < > in file names, so the file name uses & and the markup goes into title and output.
  const task = baseTask([{ id: 'AC-01', description: '<b>criterion</b>', requires: ['scope', 'tests'] }]);
  (task.task as Record<string, unknown>).title = '<script>alert(1)</script>';
  await setupFixture(repo, { task, spec: { cases: [{ name: 'a', status: 'failed' }], exit: 1, print: '<img src=x onerror=alert(2)>' } });
  repo.write('outside-a&b.txt', 'x');
  const { report } = await verifyJson(repo);
  expect(report.verdict).toBe('FAILED');
  const html = join(repo.home, 'r.html');
  expect((await cli(repo, 'report', report.runId, '--format', 'html', '--out', html)).code).toBe(0);
  const text = readFileSync(html, 'utf8');
  expect(text).not.toMatch(/<script\b/);
  expect(text).not.toContain('<b>criterion</b>');
  expect(text).not.toMatch(/<img src=x/);
  expect(text).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
  expect(text).toContain('outside-a&amp;b.txt');
  expect(text).toMatch(/Content-Security-Policy/);
});

it('T21: a concurrent verification of the same repository is refused by the lock', async () => {
  repo = tempRepo();
  await setupFixture(repo);
  setSpec(repo, { cases: [{ name: 'slow' }], sleepMs: 2500 });
  const prev = process.cwd();
  process.chdir(repo.root);
  try {
    const first = verify({ cwd: repo.root, trigger: { kind: 'cli' } });
    await new Promise((r) => setTimeout(r, 400));
    await expect(verify({ cwd: repo.root, trigger: { kind: 'cli' } })).rejects.toMatchObject({ code: 'E_LOCKED' });
    const done = await first;
    expect(done.report.verdict).toBe('VERIFIED');
    const runs = openWorkspace(repo.root).store.listRuns();
    expect(runs.length).toBe(1);
  } finally {
    process.chdir(prev);
  }
});

it('T17: a child that spawns a grandchild and hangs is killed on timeout -> ERROR, never VERIFIED', async () => {
  repo = tempRepo();
  const policy = basePolicy();
  (policy.checks as Array<Record<string, any>>)[1]!.exec = { file: 'node', args: ['tools/spawner.mjs'], timeoutMs: 1500 };
  delete (policy.checks as Array<Record<string, any>>)[1]!.report;
  repo.write('tools/spawner.mjs', "import { spawn } from 'node:child_process';\nspawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore' });\nsetInterval(() => {}, 1000);\n");
  await setupFixture(repo, { policy });
  const started = Date.now();
  const { report } = await verifyJson(repo);
  expect(Date.now() - started).toBeLessThan(15_000);
  expect(check(report, 'tests').status).toBe('ERROR');
  expect(codes(report)).toContain('F-CMD-TIMEOUT');
  expect(report.verdict).not.toBe('VERIFIED');
});

describe('corrupt state and fail-open (T22, T37)', () => {
  it('T22: corrupt approval record -> nothing runs, not VERIFIED, no crash', async () => {
    repo = tempRepo();
    await setupFixture(repo);
    writeFileSync(join(openWorkspace(repo.root).store.dir, 'approval.json'), '{not json');
    const r = await cli(repo, 'verify', '--json');
    expect(r.code).not.toBe(0);
    const out = JSON.parse(r.stdout);
    if (out.error) {
      // Refused cleanly with a structured error (exit 3), no stack trace.
      expect(r.code).toBe(3);
      expect(typeof out.error.code).toBe('string');
    } else {
      expect(out.verdict).not.toBe('VERIFIED');
      expect(out.checks.every((c: { status: string }) => c.status !== 'VERIFIED')).toBe(true);
    }
  });

  it('T37: corrupt feedback state -> hook never blocks, advisory only', async () => {
    repo = tempRepo();
    await setupFixture(repo, { policy: basePolicy({ feedback: { mode: 'strict', maxRepairRounds: 3, hookProfile: 'full' } }), spec: { cases: [{ name: 'a', status: 'failed' }], exit: 1 } });
    repo.write('src/app.js', 'export const x = 3;\n');
    const ws = openWorkspace(repo.root);
    writeFileSync(join(ws.store.dir, 'feedback', 'T-1.json'), '{broken');
    const prev = process.cwd();
    const w = process.stdout.write.bind(process.stdout);
    const e = process.stderr.write.bind(process.stderr);
    let stdout = '';
    process.stdout.write = ((c: string) => ((stdout += c), true)) as typeof process.stdout.write;
    process.stderr.write = (() => true) as typeof process.stderr.write;
    process.chdir(repo.root);
    try {
      const evt = claudeAdapter.normalizeEvent({ session_id: 's', hook_event_name: 'Stop', stop_hook_active: false, last_assistant_message: 'done', background_tasks: [] }, 'Stop');
      expect(await handle(claudeAdapter, evt)).toBe(0);
    } finally {
      process.chdir(prev);
      process.stdout.write = w;
      process.stderr.write = e;
    }
    expect(stdout).not.toContain('"decision":"block"');
  });
});

it('T38: imported AgentLens receipt for another subject is not proof; trustbut receipts stay UNVERIFIED', async () => {
  repo = tempRepo();
  const policy = policyWith({
    scope: { allow: ['src/**', 'receipts/**'], deny: [] },
    profiles: { full: { checks: ['al', 'tb'] } },
    checks: [
      { id: 'al', type: 'receipt', required: true, options: { path: 'receipts/agentlens.json', producer: 'agentlens' } },
      { id: 'tb', type: 'receipt', required: false, options: { path: 'receipts/trustbut.json', producer: 'trustbut' } },
    ],
  });
  await setupFixture(repo, { policy, task: ac(['al']) });
  repo.write('receipts/agentlens.json', JSON.stringify({ schemaVersion: 1, verdict: 'VERIFIED', engine: { version: '0.0.1' }, subject: { headSha: 'deadbeef'.repeat(5), workingTreeHash: 'x' } }));
  repo.write('receipts/trustbut.json', JSON.stringify({ version: '0.7.0', ok: true }));
  const { report } = await verifyJson(repo);
  expect(check(report, 'al').status).toBe('UNVERIFIED');
  expect(codes(report)).toEqual(expect.arrayContaining(['F-RECEIPT-STALE', 'F-RECEIPT-UNPINNED']));
  expect(report.verdict).not.toBe('VERIFIED');
});
