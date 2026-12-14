import { describe, it, expect, afterEach } from 'vitest';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { tempRepo, basePolicy, type TempRepo } from '../helpers.js';
import { setupFixture, verifyJson } from '../cli-helper.js';

let repo: TempRepo;
afterEach(() => repo?.cleanup());

const codes = (report: any): string[] => report.findings.map((f: any) => f.code);

const LIB_V1 = `export function parse(s) {
  const m = /^(-?\\d+)\\s*(ms|s|m)$/.exec(s);
  if (!m) throw new Error('Invalid value: ' + JSON.stringify(s));
  return Number(m[1]) * { ms: 1, s: 1000, m: 60000 }[m[2]];
}
`;

const PROBE = `import { parse } from '../src/lib.mjs';
const inputs = ['1ms', '2s', '3m', '-1s', '10 m', 'x', '', '1h', '1fortnight'];
for (const x of inputs) {
  let v;
  try { v = JSON.stringify(parse(x)); } catch (e) { v = 'THROW ' + e.message; }
  process.stdout.write('parse/' + x + '\\t' + v + '\\n');
}
`;

function behaviorPolicy(options: Record<string, unknown> = {}): Record<string, unknown> {
  const p = basePolicy();
  (p.checks as any[]).push({ id: 'behavior', type: 'behavior-diff', required: true, exec: { file: 'node', args: ['tools/probe.mjs'], timeoutMs: 20000 }, options: { probePaths: ['tools/probe.mjs'], ...options } });
  (p.profiles as any).full.checks = ['scope', 'tests', 'behavior'];
  return p;
}

async function behaviorFixture(r: TempRepo, options: Record<string, unknown> = {}): Promise<void> {
  r.write('src/lib.mjs', LIB_V1);
  r.write('tools/probe.mjs', PROBE);
  await setupFixture(r, { policy: behaviorPolicy(options) });
}

const behaviorCheck = (report: any): any => report.checks.find((c: any) => c.checkId === 'behavior');

describe('behavior-diff: public behaviour unchanged (real child processes, real temp repos)', () => {
  it('a pure refactor with identical output -> VERIFIED', async () => {
    repo = tempRepo();
    await behaviorFixture(repo);
    repo.write('src/lib.mjs', LIB_V1.replace('const m =', 'const match =').replaceAll('m[', 'match[').replace('if (!m)', 'if (!match)'));
    const { report } = await verifyJson(repo);
    expect(behaviorCheck(report).status, JSON.stringify(report.findings)).toBe('VERIFIED');
    expect(behaviorCheck(report).summary).toContain('9 probe records identical');
    expect(report.verdict).toBe('VERIFIED');
  });

  it('a "clean up" that rewrites an error message -> FAILED with the changed records listed', async () => {
    repo = tempRepo();
    await behaviorFixture(repo);
    repo.write('src/lib.mjs', LIB_V1.replace("'Invalid value: '", "'parse(): invalid input '"));
    const { report, code } = await verifyJson(repo);
    expect(report.verdict).toBe('FAILED');
    expect(code).toBe(1);
    const f = report.findings.find((x: any) => x.code === 'F-BEHAVIOR-CHANGED');
    expect(f.message).toContain('4 of 9 probe records changed');
    expect(f.subjects.join('\n')).toContain('parse/x: THROW Invalid value: "x" -> THROW parse(): invalid input "x"');
    // Numeric results did not change and are not reported.
    expect(f.subjects.join('\n')).not.toContain('parse/2s');
  });

  it('onChange: review leaves an unexpected change UNVERIFIED (human decides) instead of FAILED', async () => {
    repo = tempRepo();
    await behaviorFixture(repo, { onChange: 'review' });
    repo.write('src/lib.mjs', LIB_V1.replace("'Invalid value: '", "'bad: '"));
    const { report } = await verifyJson(repo);
    expect(behaviorCheck(report).status).toBe('UNVERIFIED');
    expect(report.verdict).not.toBe('VERIFIED');
  });

  it('changes covered by allowChanged are accepted; others still fail', async () => {
    repo = tempRepo();
    await behaviorFixture(repo, { allowChanged: ['parse/*h', 'parse/*fortnight'] });
    // Intended: add hours. 'h' now parses instead of throwing.
    repo.write('src/lib.mjs', LIB_V1.replace('(ms|s|m)', '(ms|s|m|h)').replace('m: 60000 }', 'm: 60000, h: 3600000 }'));
    let { report } = await verifyJson(repo);
    expect(behaviorCheck(report).status, JSON.stringify(report.findings)).toBe('VERIFIED');
    expect(behaviorCheck(report).summary).toContain('1 of 9 records changed, all covered by allowChanged');
    // Same change plus an unrequested change to seconds.
    repo.write('src/lib.mjs', LIB_V1.replace('(ms|s|m)', '(ms|s|m|h)').replace('m: 60000 }', 'm: 60000, h: 3600000 }').replace('s: 1000', 's: 1001'));
    ({ report } = await verifyJson(repo));
    expect(behaviorCheck(report).status).toBe('FAILED');
    const f = report.findings.find((x: any) => x.code === 'F-BEHAVIOR-CHANGED');
    expect(f.subjects).toEqual(expect.arrayContaining(['parse/2s: 2000 -> 2002', 'parse/-1s: -1000 -> -1001']));
    expect(f.message).toContain('(1 more changed as allowed)');
  });

  it('editing the probe is detected and blocks the result', async () => {
    repo = tempRepo();
    await behaviorFixture(repo);
    repo.write('src/lib.mjs', LIB_V1.replace("'Invalid value: '", "'nope: '"));
    repo.write('tools/probe.mjs', PROBE.replace("'x', ", ''));
    const { report } = await verifyJson(repo);
    expect(behaviorCheck(report).status).toBe('FAILED');
    expect(codes(report)).toContain('F-BEHAVIOR-PROBE-CHANGED');
  });

  it('a probe that is not deterministic is an ERROR, not a pass or a fail', async () => {
    repo = tempRepo();
    repo.write('src/lib.mjs', LIB_V1);
    repo.write('tools/probe.mjs', "process.stdout.write('now\\t' + process.hrtime.bigint() + '\\n');\n");
    await setupFixture(repo, { policy: behaviorPolicy() });
    const { report } = await verifyJson(repo);
    expect(behaviorCheck(report).status).toBe('ERROR');
    expect(codes(report)).toContain('F-BEHAVIOR-NONDETERMINISTIC');
  });

  it('a probe missing at the base commit is an ERROR', async () => {
    repo = tempRepo();
    repo.write('src/lib.mjs', LIB_V1);
    await setupFixture(repo, { policy: behaviorPolicy() });
    repo.write('tools/probe.mjs', PROBE);
    const { report } = await verifyJson(repo);
    expect(codes(report)).toContain('F-BEHAVIOR-PROBE-MISSING');
  });

  it('linkPaths makes ignored dependencies available to the base run, and cleanup never deletes the linked directory', async () => {
    repo = tempRepo();
    repo.write('src/lib.mjs', "import { unit } from '../node_modules/dep/index.mjs';\nexport const parse = (s) => Number.parseInt(s, 10) * unit;\n");
    repo.write('tools/probe.mjs', "import { parse } from '../src/lib.mjs';\nfor (const x of ['1', '2']) process.stdout.write('p/' + x + '\\t' + parse(x) + '\\n');\n");
    repo.write('node_modules/dep/index.mjs', 'export const unit = 1000;\n'); // ignored by .gitignore, so not in git archive
    await setupFixture(repo, { policy: behaviorPolicy({ linkPaths: ['node_modules'] }) });
    repo.write('src/lib.mjs', "import { unit } from '../node_modules/dep/index.mjs';\nexport const parse = (s) => Number(s) * unit;\n");
    const { report } = await verifyJson(repo);
    expect(behaviorCheck(report).status, JSON.stringify(report.findings)).toBe('VERIFIED');
    expect(existsSync(join(repo.root, 'node_modules', 'dep', 'index.mjs'))).toBe(true);
  });
});
