import { describe, it, expect } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseJUnit, JUnitError } from '../../src/checks/junit.js';
import { buildZip, hashZipEntries, ZipError } from '../../src/checks/zip.js';
import { computeVerdict, evaluateCriteria, exitCodeFor } from '../../src/core/verdict.js';
import { classifyRegression } from '../../src/checks/regression.js';
import { weakeningSignals } from '../../src/checks/testIntegrity.js';
import { flattenKeys } from '../../src/checks/files.js';
import { assessAgentLensReceipt } from '../../src/checks/receipt.js';
import type { CheckResult } from '../../src/core/types.js';

describe('JUnit parser', () => {
  it('counts from testcase elements', () => {
    const s = parseJUnit('<testsuites tests="3"><testsuite><testcase name="a"/><testcase name="b"><failure message="x"/></testcase><testcase name="c"><skipped/></testcase></testsuite></testsuites>');
    expect([s.tests, s.passed, s.failures, s.skipped]).toEqual([3, 1, 1, 1]);
    expect(s.declared.tests).toBe(3);
  });
  it('handles nested suites and errors', () => {
    const s = parseJUnit('<testsuite><testsuite><testcase name="a"><error/></testcase></testsuite><testcase name="b"/></testsuite>');
    expect([s.tests, s.errors, s.passed]).toEqual([2, 1, 1]);
  });
  it('rejects DOCTYPE / external entities (T05)', () => {
    expect(() => parseJUnit('<?xml version="1.0"?><!DOCTYPE x [<!ENTITY e SYSTEM "file:///etc/passwd">]><testsuite><testcase name="&e;"/></testsuite>')).toThrow(JUnitError);
  });
  it('rejects malformed XML and non-JUnit documents', () => {
    expect(() => parseJUnit('<testsuite><testcase name="a"></testsuite')).toThrow(JUnitError);
    expect(() => parseJUnit('<html><body/></html>')).toThrow(JUnitError);
  });
  it('does not expand entities into names', () => {
    const s = parseJUnit('<testsuite><testcase name="a&amp;b"/></testsuite>');
    expect(s.cases[0]!.name).toBe('a&amp;b');
  });
});

describe('ZIP reader', () => {
  const dir = mkdtempSync(join(tmpdir(), 'al-zip-'));
  const write = (name: string, buf: Buffer): string => {
    const p = join(dir, name);
    writeFileSync(p, buf);
    return p;
  };
  const limits = { maxEntries: 100, maxTotalBytes: 1024 * 1024 };
  it('hashes entries without extracting', () => {
    const p = write('ok.zip', buildZip([{ name: 'a/b.txt', data: 'hello' }, { name: 'c.txt', data: 'x' }]));
    const e = hashZipEntries(p, limits);
    expect(e.map((x) => x.name)).toEqual(['a/b.txt', 'c.txt']);
    expect(e[0]!.sha256).toBe('2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824');
  });
  it.each([
    ['../evil.txt', 'path traversal'],
    ['/abs.txt', 'absolute path'],
    ['C:/x.txt', 'drive letter'],
    ['a\\b.txt', 'backslash'],
  ])('rejects unsafe name %s (T25)', (name, why) => {
    const p = write(`bad-${why.replace(/\s/g, '')}.zip`, buildZip([{ name, data: 'x' }]));
    expect(() => hashZipEntries(p, limits)).toThrow(ZipError);
  });
  it('rejects duplicate entries (case-insensitive)', () => {
    const p = write('dup.zip', buildZip([{ name: 'A.txt', data: '1' }, { name: 'a.txt', data: '2' }]));
    expect(() => hashZipEntries(p, limits)).toThrow(/Duplicate/);
  });
  it('enforces size and entry limits (archive bomb guard)', () => {
    const p = write('big.zip', buildZip([{ name: 'a', data: Buffer.alloc(2048) }]));
    expect(() => hashZipEntries(p, { maxEntries: 100, maxTotalBytes: 1024 })).toThrow(/exceeds/);
    const q = write('many.zip', buildZip([{ name: 'a', data: '' }, { name: 'b', data: '' }]));
    expect(() => hashZipEntries(q, { maxEntries: 1, maxTotalBytes: 1024 })).toThrow(/entries/);
  });
  it('rejects non-zip input', () => {
    expect(() => hashZipEntries(write('not.zip', Buffer.from('PK nope this is text'.repeat(3))), limits)).toThrow(ZipError);
  });
});

const chk = (checkId: string, status: CheckResult['status'], required = true): CheckResult => ({
  checkId,
  type: 'x',
  required,
  status,
  summary: '',
  assertion: '',
  limitations: [],
  durationMs: 0,
  evidenceIds: [],
  findings: [],
});

describe('verdict', () => {
  const crit = [
    { id: 'AC-1', description: 'd', required: true, kind: 'automated' as const, requires: ['a'] },
    { id: 'AC-2', description: 'd', required: true, kind: 'automated' as const, requires: ['b'] },
  ];
  const base = { hasTask: true, approval: 'approved' as const, subjectStable: true, findings: [], cancelled: false };
  it('VERIFIED only when every required criterion has verified evidence (T01)', () => {
    const checks = [chk('a', 'VERIFIED'), chk('b', 'VERIFIED')];
    expect(computeVerdict({ ...base, checks, criteria: evaluateCriteria(crit, checks) }).verdict).toBe('VERIFIED');
  });
  it('required failure -> FAILED', () => {
    const checks = [chk('a', 'VERIFIED'), chk('b', 'FAILED')];
    expect(computeVerdict({ ...base, checks, criteria: evaluateCriteria(crit, checks) }).verdict).toBe('FAILED');
  });
  it('missing check (profile) -> NOT_RUN -> INCOMPLETE (T35)', () => {
    const checks = [chk('a', 'VERIFIED')];
    const criteria = evaluateCriteria(crit, checks);
    expect(criteria[1]!.status).toBe('NOT_RUN');
    expect(computeVerdict({ ...base, checks, criteria }).verdict).toBe('INCOMPLETE');
  });
  it('empty required set is never VERIFIED', () => {
    expect(computeVerdict({ ...base, checks: [], criteria: [] }).verdict).toBe('INCOMPLETE');
    expect(computeVerdict({ ...base, hasTask: false, checks: [chk('a', 'VERIFIED')], criteria: [] }).verdict).toBe('INCOMPLETE');
  });
  it('unapproved / changed policy -> INCOMPLETE regardless of checks (T13)', () => {
    const checks = [chk('a', 'VERIFIED'), chk('b', 'VERIFIED')];
    const criteria = evaluateCriteria(crit, checks);
    expect(computeVerdict({ ...base, approval: 'unapproved', checks, criteria }).verdict).toBe('INCOMPLETE');
    expect(computeVerdict({ ...base, approval: 'changed', checks, criteria }).verdict).toBe('INCOMPLETE');
  });
  it('stale subject -> INCOMPLETE (T16), blocking finding -> FAILED', () => {
    const checks = [chk('a', 'VERIFIED'), chk('b', 'VERIFIED')];
    const criteria = evaluateCriteria(crit, checks);
    expect(computeVerdict({ ...base, subjectStable: false, checks, criteria }).verdict).toBe('INCOMPLETE');
    expect(computeVerdict({ ...base, checks, criteria, findings: [{ code: 'X', severity: 'high', category: 'security-policy', message: '', blocking: true }] }).verdict).toBe('FAILED');
  });
  it('manual criteria stay UNVERIFIED; waivers show WAIVED but never satisfy required (T27)', () => {
    const c = [{ id: 'M', description: 'd', required: true, kind: 'manual' as const, requires: [] }];
    expect(evaluateCriteria(c, [])[0]!.status).toBe('UNVERIFIED');
    const w = evaluateCriteria(c, [], [{ criterionId: 'M', rationale: 'r', by: 'me', at: '' }]);
    expect(w[0]!.status).toBe('WAIVED');
    expect(computeVerdict({ ...base, checks: [], criteria: w }).verdict).toBe('INCOMPLETE');
  });
  it('expired waiver is ignored', () => {
    const c = [{ id: 'M', description: 'd', required: true, kind: 'manual' as const, requires: [] }];
    expect(evaluateCriteria(c, [], [{ criterionId: 'M', rationale: 'r', by: 'me', at: '', expiresAt: '2000-01-01T00:00:00Z' }])[0]!.status).toBe('UNVERIFIED');
  });
  it('exit codes', () => {
    expect([exitCodeFor('VERIFIED'), exitCodeFor('FAILED'), exitCodeFor('INCOMPLETE'), exitCodeFor('ERROR'), exitCodeFor('CANCELLED')]).toEqual([0, 1, 2, 3, 130]);
  });
});

describe('regression classification (T06-T08)', () => {
  it('fail-before/pass-after verifies', () => expect(classifyRegression({ exitCode: 1, envFailure: false }, { exitCode: 0 }).status).toBe('VERIFIED'));
  it('pass/pass is not proof', () => expect(classifyRegression({ exitCode: 0, envFailure: false }, { exitCode: 0 }).code).toBe('F-REGRESSION-PASS-PASS'));
  it('environment red is invalid', () => expect(classifyRegression({ exitCode: 1, envFailure: true }, { exitCode: 0 }).status).toBe('UNVERIFIED'));
  it('fail/fail fails', () => expect(classifyRegression({ exitCode: 1, envFailure: false }, { exitCode: 1 }).status).toBe('FAILED'));
  it('pass/fail is a regression', () => expect(classifyRegression({ exitCode: 0, envFailure: false }, { exitCode: 1 }).code).toBe('F-REGRESSION-INTRODUCED'));
});

describe('misc pure helpers', () => {
  it('detects added skips and removed assertions (T09)', () => {
    const s = weakeningSignals("test('a', () => { expect(x).toBe(1); expect(y).toBe(2); })", "test.skip('a', () => { expect(x).toBe(1); })");
    expect(s.skipAdded).toBe(1);
    expect(s.assertionsAfter).toBeLessThan(s.assertionsBefore);
  });
  it('flattens JSON keys; equal counts with different sets differ (T26)', () => {
    const a = flattenKeys({ a: 1, b: { c: 1 } });
    const b = flattenKeys({ a: 1, b: { d: 1 } });
    expect(a.size).toBe(b.size);
    expect([...a]).not.toEqual([...b]);
  });
  it('agentlens receipt must match subject (T38)', () => {
    const doc = { schemaVersion: 1, verdict: 'VERIFIED', subject: { headSha: 'abc', workingTreeHash: 'w' }, engine: { version: '1' } };
    expect(assessAgentLensReceipt(doc, { headSha: 'abc', workingTreeHash: 'w' }).status).toBe('VERIFIED');
    expect(assessAgentLensReceipt(doc, { headSha: 'def', workingTreeHash: 'w' }).code).toBe('F-RECEIPT-STALE');
    expect(assessAgentLensReceipt({ foo: 1 }, { headSha: 'abc', workingTreeHash: 'w' }).status).toBe('UNVERIFIED');
  });
});
