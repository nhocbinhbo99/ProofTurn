import { describe, it, expect, afterEach } from 'vitest';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempRepo, basePolicy, type TempRepo } from '../helpers.js';
import { cli, setupFixture, setSpec, verifyJson } from '../cli-helper.js';

let repo: TempRepo;
afterEach(() => repo?.cleanup());

const codes = (report: any): string[] => report.findings.map((f: any) => f.code);

/** Writes the same JSON shape as `jest --json --outputFile=<path>`, driven by runner-spec.json. */
const FAKE_JEST = `
import { writeFileSync, readFileSync } from 'node:fs';
const out = process.argv[2];
const spec = JSON.parse(readFileSync('runner-spec.json', 'utf8'));
const st = (c) => c.status === 'skipped' ? 'pending' : (c.status ?? 'passed');
const assertionResults = spec.cases.map((c) => ({ fullName: 'suite ' + c.name, title: c.name, ancestorTitles: ['suite'], status: st(c), failureMessages: c.status === 'failed' ? ['boom'] : [] }));
const n = (s) => assertionResults.filter((a) => a.status === s).length;
if (spec.writeReport !== false) writeFileSync(out, JSON.stringify({ success: n('failed') === 0, numTotalTests: assertionResults.length, numPassedTests: n('passed'), numFailedTests: n('failed'), numPendingTests: n('pending'), numTodoTests: 0, testResults: [{ name: 'src/a.test.js', status: n('failed') ? 'failed' : 'passed', assertionResults }] }));
process.exit(spec.exit ?? 0);
`;

function jestPolicy(): Record<string, unknown> {
  const p = basePolicy();
  const tests = (p.checks as any[])[1];
  tests.exec.args = ['runner.mjs', '{{reportDir}}/jest.json'];
  tests.report = { format: 'jest-json', path: '{{reportDir}}/jest.json', minTests: 1 };
  return p;
}

async function jestFixture(r: TempRepo): Promise<void> {
  await setupFixture(r, { policy: jestPolicy(), runner: FAKE_JEST });
}

describe('Jest JSON reports (real child processes, real temp repos)', () => {
  it('passing Jest JSON -> VERIFIED with observed counts, and a "170/170 tests"-style claim is checked, not UNVERIFIED', async () => {
    repo = tempRepo();
    await jestFixture(repo);
    setSpec(repo, { cases: [{ name: 'a' }, { name: 'b' }, { name: 'c' }] });
    const { report } = await verifyJson(repo);
    expect(report.verdict, JSON.stringify(report.findings)).toBe('VERIFIED');
    const ev = report.evidence.find((e: any) => e.checkId === 'tests' && e.data?.counts);
    expect(ev.data.counts).toMatchObject({ tests: 3, passed: 3, failures: 0 });
    expect(ev.data.reportFormat).toBe('jest-json');

    const ok = join(repo.home, 'claim-ok.txt');
    writeFileSync(ok, 'pnpm test passed: 3/3 tests.');
    let c = await cli(repo, 'claims', 'import', '--file', ok, '--json');
    expect(JSON.parse(c.stdout).claims[0].status).toBe('CONSISTENT');

    const bad = join(repo.home, 'claim-bad.txt');
    writeFileSync(bad, 'Tests: 999 passed');
    c = await cli(repo, 'claims', 'import', '--file', bad, '--json');
    expect(JSON.parse(c.stdout).claims[0].status).toBe('CONTRADICTED');
    expect(c.code).toBe(1);
  });

  it('failing Jest JSON -> FAILED with the failing test named; missing report -> not VERIFIED', async () => {
    repo = tempRepo();
    await jestFixture(repo);
    setSpec(repo, { cases: [{ name: 'a' }, { name: 'b', status: 'failed' }], exit: 1 });
    let { report } = await verifyJson(repo);
    expect(report.verdict).toBe('FAILED');
    expect(report.findings.find((f: any) => f.code === 'F-TEST-FAIL').subjects.join()).toContain('suite b');
    setSpec(repo, { cases: [{ name: 'a' }], writeReport: false });
    ({ report } = await verifyJson(repo));
    expect(report.verdict).not.toBe('VERIFIED');
    expect(codes(report)).toContain('F-JUNIT-MISSING');
  });

  it('a skipped (pending) Jest test fails the check by default, as with JUnit', async () => {
    repo = tempRepo();
    await jestFixture(repo);
    setSpec(repo, { cases: [{ name: 'a' }, { name: 'b', status: 'skipped' }] });
    const { report } = await verifyJson(repo);
    expect(codes(report)).toContain('F-TEST-SKIPPED');
    expect(report.verdict).toBe('FAILED');
  });
});
