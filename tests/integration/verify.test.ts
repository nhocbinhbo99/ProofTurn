import { describe, it, expect, afterEach } from 'vitest';
import { existsSync, readFileSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tempRepo, yaml, basePolicy, baseTask, type TempRepo } from '../helpers.js';
import { cli, setupFixture, setSpec, verifyJson, approve } from '../cli-helper.js';

let repo: TempRepo;
afterEach(() => repo?.cleanup());

const codes = (report: any): string[] => report.findings.map((f: any) => f.code);

describe('end-to-end verification on real temp repositories', () => {
  it('T01: approved task, change in scope, tests pass -> VERIFIED (exit 0) with observed evidence', async () => {
    repo = tempRepo();
    await setupFixture(repo);
    repo.write('src/app.js', 'export const x = 2;\n');
    const { code, report } = await verifyJson(repo);
    expect(report.verdict).toBe('VERIFIED');
    expect(code).toBe(0);
    const tests = report.checks.find((c: any) => c.checkId === 'tests');
    expect(tests.status).toBe('VERIFIED');
    const ev = report.evidence.filter((e: any) => e.checkId === 'tests');
    expect(ev.some((e: any) => e.source === 'observed_execution' && e.data?.counts?.tests === 2)).toBe(true);
    expect(report.subjectStable).toBe(true);
  });

  it('T02: tests fail -> FAILED with failing test names (claim irrelevant)', async () => {
    repo = tempRepo();
    await setupFixture(repo);
    setSpec(repo, { cases: [{ name: 'a' }, { name: 'b', status: 'failed' }], exit: 1 });
    const { code, report } = await verifyJson(repo);
    expect(report.verdict).toBe('FAILED');
    expect(code).toBe(1);
    const f = report.findings.find((x: any) => x.code === 'F-TEST-FAIL');
    expect(f.subjects.join()).toContain('b');
    expect(f.category).toBe('repairable');
  });

  it('T03: exit 0 but zero tests -> not VERIFIED; exit 0 without report -> ERROR/INCOMPLETE', async () => {
    repo = tempRepo();
    await setupFixture(repo);
    setSpec(repo, { cases: [] });
    let { code, report } = await verifyJson(repo);
    expect(report.verdict).toBe('INCOMPLETE');
    expect(code).toBe(2);
    expect(codes(report)).toContain('F-JUNIT-TOO-FEW');
    setSpec(repo, { cases: [{ name: 'a' }], writeReport: false });
    ({ code, report } = await verifyJson(repo));
    expect(report.verdict).toBe('INCOMPLETE');
    expect(codes(report)).toContain('F-JUNIT-MISSING');
  });

  it('T04: stale repo-relative report is not accepted', async () => {
    repo = tempRepo();
    const policy = basePolicy();
    const tests = (policy.checks as any[])[1];
    tests.exec.args = ['runner.mjs', 'out/junit.xml'];
    tests.report.path = 'out/junit.xml';
    (policy.scope as any).generatedPaths = ['out/**'];
    await setupFixture(repo, { policy });
    repo.write('out/.keep', '');
    let { report } = await verifyJson(repo);
    expect(report.verdict, JSON.stringify(report.findings)).toBe('VERIFIED');
    // Runner no longer writes; the old file from the previous run is still there.
    setSpec(repo, { cases: [{ name: 'a' }], writeReport: false });
    ({ report } = await verifyJson(repo));
    expect(report.verdict).not.toBe('VERIFIED');
    expect(codes(report)).toContain('F-JUNIT-STALE');
  });

  it('T05: malformed / XXE report -> ERROR, never VERIFIED', async () => {
    repo = tempRepo();
    await setupFixture(repo);
    repo.write('runner.mjs', `import {writeFileSync} from 'node:fs'; writeFileSync(process.argv[2], '<?xml version="1.0"?><!DOCTYPE x [<!ENTITY e SYSTEM "file:///etc/passwd">]><testsuite><testcase name="&e;"/></testsuite>');`);
    repo.commit('xxe runner');
    await approve(repo);
    const { report } = await verifyJson(repo);
    expect(report.checks.find((c: any) => c.checkId === 'tests').status).toBe('ERROR');
    expect(report.verdict).toBe('INCOMPLETE');
  });

  it('T09: skipped tests fail the check by default', async () => {
    repo = tempRepo();
    await setupFixture(repo);
    setSpec(repo, { cases: [{ name: 'a' }, { name: 'b', status: 'skipped' }] });
    const { report } = await verifyJson(repo);
    expect(codes(report)).toContain('F-TEST-SKIPPED');
    expect(report.verdict).toBe('FAILED');
  });

  it('T10/T11: forbidden, out-of-scope, staged, untracked, deleted and renamed paths are detected', async () => {
    repo = tempRepo();
    await setupFixture(repo);
    repo.write('src/secret/key.txt', 'x'); // untracked, denied
    repo.write('README.md', 'outside'); // untracked, outside
    repo.git('add', 'README.md'); // staged
    repo.git('mv', 'src/app.js', 'lib-app.js'); // rename crossing the boundary
    const { code, report } = await verifyJson(repo);
    expect(report.verdict).toBe('FAILED');
    expect(code).toBe(1);
    const scope = report.findings.filter((f: any) => f.checkId === 'scope');
    const denied = scope.find((f: any) => f.code === 'F-SCOPE-DENIED');
    const outside = scope.find((f: any) => f.code === 'F-SCOPE-OUTSIDE');
    expect(denied.subjects).toContain('src/secret/key.txt');
    expect(outside.subjects).toEqual(expect.arrayContaining(['README.md', 'lib-app.js']));
    const ev = report.evidence.find((e: any) => e.checkId === 'scope');
    const rename = ev.data.changes.find((c: any) => c.status === 'R');
    expect(rename.oldPath).toBe('src/app.js');
  });

  it('T10: committed out-of-scope change since base is detected (not just working tree)', async () => {
    repo = tempRepo();
    await setupFixture(repo);
    repo.write('docs/x.md', 'x');
    repo.commit('agent commit');
    const { report } = await verifyJson(repo);
    expect(report.findings.find((f: any) => f.code === 'F-SCOPE-OUTSIDE').subjects).toContain('docs/x.md');
  });

  it('protects verification files: editing the policy invalidates approval and nothing runs', async () => {
    repo = tempRepo();
    await setupFixture(repo);
    const p = readFileSync(join(repo.root, '.agentlens/policy.yml'), 'utf8');
    repo.write('.agentlens/policy.yml', p.replace('timeoutMs: 20000', 'timeoutMs: 20001'));
    repo.write('marker-should-not-exist.txt', '');
    repo.remove('marker-should-not-exist.txt');
    const { code, report } = await verifyJson(repo);
    expect(report.policyApproval).toBe('changed');
    expect(report.verdict).toBe('INCOMPLETE');
    expect(code).toBe(2);
    expect(report.checks.every((c: any) => c.status === 'NOT_RUN')).toBe(true);
    expect(report.evidence.length).toBe(0);
  });

  it('T13: unapproved policy executes no command', async () => {
    repo = tempRepo();
    repo.write('.agentlens/policy.yml', yaml(basePolicy()));
    repo.write('runner.mjs', `import {writeFileSync} from 'node:fs'; writeFileSync('EXECUTED', 'yes');`);
    repo.write('src/app.js', '1');
    repo.commit('init');
    const { report } = await verifyJson(repo);
    expect(report.policyApproval).toBe('unapproved');
    expect(existsSync(join(repo.root, 'EXECUTED'))).toBe(false);
    expect(report.verdict).toBe('INCOMPLETE');
  });

  it('task start refuses an unapproved policy and a dirty tree (unless recorded)', async () => {
    repo = tempRepo();
    repo.write('.agentlens/policy.yml', yaml(basePolicy()));
    repo.write('task.yml', yaml(baseTask()));
    repo.write('src/app.js', '1');
    repo.commit('init');
    let r = await cli(repo, 'task', 'start', '--file', 'task.yml');
    expect(r.code).toBe(3);
    expect(r.stderr).toContain('E_APPROVAL');
    await approve(repo);
    repo.write('src/app.js', 'dirty');
    r = await cli(repo, 'task', 'start', '--file', 'task.yml');
    expect(r.stderr).toContain('E_DIRTY_BASELINE');
    r = await cli(repo, 'task', 'start', '--file', 'task.yml', '--allow-dirty');
    expect(r.code).toBe(0);
  });

  it('T12: dirty baseline file changed again -> attribution ambiguity surfaced', async () => {
    repo = tempRepo();
    repo.write('.agentlens/policy.yml', yaml(basePolicy()));
    repo.write('task.yml', yaml(baseTask([{ id: 'AC-01', description: 's', requires: ['scope'] }])));
    repo.write('src/app.js', '1');
    repo.write('src/other.js', '1');
    repo.commit('init');
    await approve(repo);
    repo.write('src/app.js', 'human edit');
    repo.write('src/other.js', 'human edit');
    expect((await cli(repo, 'task', 'start', '--file', 'task.yml', '--allow-dirty')).code).toBe(0);
    repo.write('src/app.js', 'agent edit on top');
    const { report } = await verifyJson(repo, '--profile', 'quick');
    const amb = report.findings.find((f: any) => f.code === 'F-SCOPE-ATTRIBUTION');
    expect(amb.subjects).toEqual(['src/app.js']);
    const ev = report.evidence.find((e: any) => e.checkId === 'scope');
    expect(ev.data.counts.preExisting).toBe(1);
  });

  it('T16: working tree modified during a check -> stale, not VERIFIED', async () => {
    repo = tempRepo();
    await setupFixture(repo);
    repo.write('runner.mjs', readFileSync(join(repo.root, 'runner.mjs'), 'utf8').replace("process.exit(spec.exit ?? 0);", "writeFileSync('src/mid.js', String(Date.now())); process.exit(0);"));
    repo.commit('runner mutates tree');
    await approve(repo);
    const { report } = await verifyJson(repo);
    expect(report.subjectStable).toBe(false);
    expect(codes(report)).toContain('F-SUBJECT-CHANGED');
    expect(report.verdict).toBe('INCOMPLETE');
  });

  it('T17: timeout kills the process and yields ERROR', async () => {
    repo = tempRepo();
    const policy = basePolicy();
    (policy.checks as any[])[1].exec.timeoutMs = 1500;
    await setupFixture(repo, { policy, spec: { cases: [{ name: 'a' }], sleepMs: 20000 } });
    const t0 = Date.now();
    const { report } = await verifyJson(repo);
    expect(Date.now() - t0).toBeLessThan(15000);
    expect(codes(report)).toContain('F-CMD-TIMEOUT');
    expect(report.verdict).toBe('INCOMPLETE');
  });

  it('T18: secrets in output are redacted before persistence', async () => {
    repo = tempRepo();
    await setupFixture(repo, { spec: { cases: [{ name: 'a' }], print: 'GITHUB_TOKEN=ghp_' + 'z'.repeat(36) + '\n' } });
    const { report } = await verifyJson(repo);
    const ev = report.evidence.find((e: any) => e.relativePath);
    const show = await cli(repo, 'evidence', 'show', report.runId, ev.id, '--json');
    const text = JSON.parse(show.stdout).text as string;
    expect(text).not.toContain('ghp_zzzz');
    expect(text).toContain('REDACTED');
    expect(ev.redacted).toBe(true);
  });

  it('T35: quick profile omitting required checks cannot produce a full VERIFIED', async () => {
    repo = tempRepo();
    await setupFixture(repo);
    const { report } = await verifyJson(repo, '--profile', 'quick');
    expect(report.profileCoversAllRequired).toBe(false);
    expect(report.criteria.find((c: any) => c.id === 'AC-02').status).toBe('NOT_RUN');
    expect(report.verdict).toBe('INCOMPLETE');
  });

  it('T14: executable shadowed inside the repo is refused', async () => {
    repo = tempRepo();
    const policy = basePolicy();
    (policy.checks as any[])[1].exec.file = './tools/node-shadow.mjs';
    await setupFixture(repo, { policy });
    repo.write('tools/node-shadow.mjs', '');
    repo.commit('shadow');
    await approve(repo);
    const { report } = await verifyJson(repo);
    expect(codes(report)).toContain('F-RUNNER-REPO-LOCAL');
    expect(report.verdict).not.toBe('VERIFIED');
  });

  it('T14: shell metacharacters in args are passed literally (no shell)', async () => {
    repo = tempRepo();
    const policy = basePolicy();
    (policy.checks as any[])[1].exec.args = ['runner.mjs', '{{reportDir}}/junit.xml', '& echo PWNED > pwned.txt', '$(touch pwned2)', '`id`'];
    await setupFixture(repo, { policy });
    const { report } = await verifyJson(repo);
    expect(existsSync(join(repo.root, 'pwned.txt'))).toBe(false);
    expect(existsSync(join(repo.root, 'pwned2'))).toBe(false);
    expect(report.checks.find((c: any) => c.checkId === 'tests').status).toBe('VERIFIED');
  });

  it('T15: workspace paths with spaces and Vietnamese characters', async () => {
    repo = tempRepo();
    await setupFixture(repo);
    repo.write('src/thư mục có dấu/tệp tin.js', 'export {}');
    const { report } = await verifyJson(repo);
    const ev = report.evidence.find((e: any) => e.checkId === 'scope');
    expect(ev.data.changes.map((c: any) => c.path)).toContain('src/thư mục có dấu/tệp tin.js');
    expect(report.verdict).toBe('VERIFIED');
  });

  it('symlink pointing outside the repository is a blocking finding', async () => {
    repo = tempRepo();
    await setupFixture(repo);
    try {
      symlinkSync(repo.home, join(repo.root, 'src', 'escape'), 'junction');
    } catch {
      return; // cannot create links in this environment
    }
    const { report } = await verifyJson(repo);
    expect(report.verdict).toBe('FAILED');
  });

  it('reports render as JSON/HTML/Markdown from the saved run without re-running', async () => {
    repo = tempRepo();
    await setupFixture(repo, { task: { schemaVersion: 1, task: { id: 'T-x', title: '<script>alert(1)</script><img src=x onerror=alert(2)>', criteria: [{ id: 'AC-01', description: 'scope', requires: ['scope'] }] } } });
    const { report } = await verifyJson(repo);
    const html = await cli(repo, 'report', report.runId, '--format', 'html');
    expect(html.stdout).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html.stdout).not.toMatch(/<img src=x/);
    expect(html.stdout).not.toMatch(/<script/i);
    const md = await cli(repo, 'report', report.runId, '--format', 'md');
    expect(md.stdout).toContain('AgentLens verification report');
    const hist = await cli(repo, 'history', '--json');
    expect(JSON.parse(hist.stdout).runs[0].runId).toBe(report.runId);
  });

  it('a second verify creates a new run and never overwrites the first', async () => {
    repo = tempRepo();
    await setupFixture(repo);
    const a = (await verifyJson(repo)).report.runId;
    const b = (await verifyJson(repo)).report.runId;
    expect(a).not.toBe(b);
    const hist = JSON.parse((await cli(repo, 'history', '--json')).stdout);
    expect(hist.runs.map((r: any) => r.runId)).toEqual(expect.arrayContaining([a, b]));
  });

  it('task finish requires a rationale when the last run is not a full VERIFIED', async () => {
    repo = tempRepo();
    await setupFixture(repo);
    setSpec(repo, { cases: [{ name: 'a', status: 'failed' }], exit: 1 });
    await verifyJson(repo);
    let r = await cli(repo, 'task', 'finish');
    expect(r.code).toBe(3);
    r = await cli(repo, 'task', 'finish', '--rationale', 'Known flaky; tracked in issue 12');
    expect(r.code).toBe(0);
    const st = JSON.parse((await cli(repo, 'task', 'status', '--json')).stdout);
    expect(st.active).toBeNull();
  });

  it('non-interactive approve without a reviewed hash never approves', async () => {
    repo = tempRepo();
    repo.write('.agentlens/policy.yml', yaml(basePolicy()));
    repo.commit('init');
    const r = await cli(repo, 'policy', 'approve');
    expect(r.code).toBe(2);
    expect(JSON.parse((await cli(repo, 'policy', 'show', '--json')).stdout).approval).toBe('unapproved');
    expect((await cli(repo, 'policy', 'approve', '--hash', 'deadbeef')).code).toBe(1);
  });
});
