import { existsSync, readFileSync, statSync, realpathSync } from 'node:fs';
import { join, relative, isAbsolute } from 'node:path';
import type { CheckAdapter, CheckContext, CheckOutput } from './context.js';
import type { CommandCheck, ExecConfig } from '../policy/schema.js';
import type { Finding } from '../core/types.js';
import { runApproved, type RunOutcome } from '../runner/run.js';
import { sha256 } from '../core/hash.js';
import { parseJUnit, JUnitError, type JUnitSummary } from './junit.js';
import { parseJestJson, JestJsonError } from './jestJson.js';

export function substitute(value: string, ctx: { reportDir: string; repoRoot: string }): string {
  return value.replaceAll('{{reportDir}}', ctx.reportDir.replace(/\\/g, '/')).replaceAll('{{repoRoot}}', ctx.repoRoot.replace(/\\/g, '/'));
}

export async function execute(exec: ExecConfig, ctx: CheckContext, cwdOverride?: string): Promise<RunOutcome> {
  const remaining = Math.max(1000, ctx.deadline - Date.now());
  return runApproved({
    file: exec.file,
    args: exec.args.map((a) => substitute(a, ctx)),
    cwd: cwdOverride ?? join(ctx.repoRoot, exec.cwd),
    repoRoot: ctx.repoRoot,
    env: Object.fromEntries(Object.entries(exec.env).map(([k, v]) => [k, substitute(v, ctx)])),
    timeoutMs: Math.min(exec.timeoutMs, remaining),
    allowRepoLocal: exec.allowRepoLocal,
    maxCaptureBytes: ctx.policy.storage.maxLogBytesPerStream,
    signal: ctx.signal,
  });
}

/** Record execution evidence (sanitised argv, exit, digests, bounded redacted output). */
export function recordExecution(ctx: CheckContext, checkId: string, o: RunOutcome, label = 'execution'): string {
  const text =
    `$ ${o.argv.map((a) => (/\s/.test(a) ? JSON.stringify(a) : a)).join(' ')}\n` +
    `# resolved: ${o.resolved?.path ?? '(not resolved)'} (${o.resolved?.launch ?? '-'})\n` +
    `# outcome: ${o.kind} exit=${o.exitCode ?? '-'} signal=${o.signal ?? '-'} duration=${o.durationMs}ms\n` +
    `# stdout: ${o.stdout.bytes} bytes sha256=${o.stdout.sha256}${o.stdout.truncated ? ' (truncated preview)' : ''}\n` +
    `${o.stdout.preview}\n` +
    `# stderr: ${o.stderr.bytes} bytes sha256=${o.stderr.sha256}${o.stderr.truncated ? ' (truncated preview)' : ''}\n` +
    `${o.stderr.preview}\n`;
  return ctx.evidence.add(checkId, 'observed_execution', `${label}: ${o.kind}, exit ${o.exitCode ?? '-'} in ${o.durationMs} ms`, {
    text,
    redacted: o.stdout.redacted || o.stderr.redacted,
    truncated: o.stdout.truncated || o.stderr.truncated,
    data: {
      argv: o.argv,
      resolvedExecutable: o.resolved?.path ?? null,
      launch: o.resolved?.launch ?? null,
      outcome: o.kind,
      exitCode: o.exitCode,
      signal: o.signal,
      durationMs: o.durationMs,
      stdout: { bytes: o.stdout.bytes, sha256: o.stdout.sha256, truncated: o.stdout.truncated },
      stderr: { bytes: o.stderr.bytes, sha256: o.stderr.sha256, truncated: o.stderr.truncated },
    },
  });
}

export function outcomeProblem(o: RunOutcome, checkId: string): CheckOutput | null {
  if (o.kind === 'refused') {
    const security = o.errorCode === 'F-RUNNER-REPO-LOCAL' || o.errorCode === 'F-RUNNER-UNSAFE-ARG';
    return {
      status: 'ERROR',
      summary: o.error ?? 'Command refused.',
      findings: [{ code: o.errorCode ?? 'F-RUNNER-REFUSED', severity: security ? 'high' : 'medium', category: security ? 'security-policy' : 'environment', message: o.error ?? 'refused', checkId }],
    };
  }
  if (o.kind === 'spawn-error') {
    return { status: 'ERROR', summary: `Could not start command: ${o.error}`, findings: [{ code: 'F-RUNNER-SPAWN', severity: 'medium', category: 'environment', message: o.error ?? '', checkId }] };
  }
  if (o.kind === 'timeout') {
    return { status: 'ERROR', summary: `Command timed out after ${o.durationMs} ms; process tree terminated.`, findings: [{ code: 'F-CMD-TIMEOUT', severity: 'medium', category: 'environment', message: 'Timed out; no result can be assessed.', checkId }] };
  }
  if (o.kind === 'cancelled') {
    return { status: 'ERROR', summary: 'Command cancelled.', findings: [{ code: 'F-CMD-CANCELLED', severity: 'low', category: 'environment', message: 'Cancelled by user.', checkId }] };
  }
  return null;
}

interface ReportPrestate {
  abs: string;
  existed: boolean;
  hash?: string;
}

function reportPrestate(path: string, ctx: CheckContext): ReportPrestate {
  const abs = path.startsWith('{{reportDir}}/') ? join(ctx.reportDir, path.slice('{{reportDir}}/'.length)) : join(ctx.repoRoot, path);
  if (!existsSync(abs)) return { abs, existed: false };
  return { abs, existed: true, hash: sha256(readFileSync(abs)) };
}

function within(base: string, p: string): boolean {
  const r = relative(realpathSync(base), realpathSync(p));
  return !r.startsWith('..') && !isAbsolute(r);
}

export const commandAdapter: CheckAdapter<CommandCheck> = {
  type: 'command',
  assertion:
    'The approved executable ran with the approved argv/cwd/env on the current subject and exited with the expected code; when a test report (JUnit XML or Jest/Vitest JSON) is configured, a fresh report shows at least minTests tests, no more than maxFailures failures/errors and maxSkipped skips, and every expectedTests entry passed.',
  limitations: [
    'A passing test suite does not prove that every business requirement is implemented or that the tests are adequate.',
    'Project code runs with the user’s privileges; this is not a sandbox.',
  ],
  async run(check, ctx) {
    const pre = check.report ? reportPrestate(check.report.path, ctx) : null;
    const o = await execute(check.exec, ctx);
    const evId = recordExecution(ctx, check.id, o);
    const problem = outcomeProblem(o, check.id);
    if (problem) return { ...problem, evidenceIds: [evId] };
    const exitOk = o.exitCode === check.exec.expectExitCode;
    if (!check.report) {
      return exitOk
        ? { status: 'VERIFIED', summary: `Exited ${o.exitCode} as expected.`, evidenceIds: [evId] }
        : {
            status: 'FAILED',
            summary: `Exited ${o.exitCode}, expected ${check.exec.expectExitCode}.`,
            evidenceIds: [evId],
            findings: [{ code: 'F-CMD-EXIT', severity: 'high', category: 'repairable', message: `Approved command '${check.id}' exited ${o.exitCode} (expected ${check.exec.expectExitCode}).` }],
          };
    }
    return assessJUnit(check, ctx, pre!, o, exitOk, evId);
  },
};

function assessJUnit(check: CommandCheck, ctx: CheckContext, pre: ReportPrestate, o: RunOutcome, exitOk: boolean, evId: string): CheckOutput {
  const rep = check.report!;
  const findings: Finding[] = [];
  const ids = [evId];
  if (!existsSync(pre.abs)) {
    if (!exitOk) {
      return {
        status: 'FAILED',
        summary: `Exited ${o.exitCode} and produced no test report.`,
        evidenceIds: ids,
        findings: [{ code: 'F-CMD-EXIT', severity: 'high', category: 'repairable', message: `'${check.id}' exited ${o.exitCode} without writing ${rep.path}.` }],
      };
    }
    return {
      status: 'ERROR',
      summary: 'Command exited successfully but the expected test report is missing; exit code alone is not accepted as proof.',
      evidenceIds: ids,
      findings: [{ code: 'F-JUNIT-MISSING', severity: 'high', category: 'human-review', message: `Expected report ${rep.path} was not written.` }],
    };
  }
  const isManaged = rep.path.startsWith('{{reportDir}}/');
  if (!within(isManaged ? ctx.reportDir : ctx.repoRoot, pre.abs)) {
    return { status: 'ERROR', summary: 'Report path resolves outside its allowed directory.', evidenceIds: ids, findings: [{ code: 'F-JUNIT-PATH-ESCAPE', severity: 'high', category: 'security-policy', message: 'Report symlink/junction escape.', blocking: true }] };
  }
  const st = statSync(pre.abs);
  if (st.size > rep.maxBytes) {
    return { status: 'ERROR', summary: `Report is ${st.size} bytes (> ${rep.maxBytes}).`, evidenceIds: ids, findings: [{ code: 'F-JUNIT-OVERSIZED', severity: 'medium', category: 'environment', message: 'Report exceeds size cap; not parsed.' }] };
  }
  const buf = readFileSync(pre.abs);
  const digest = sha256(buf);
  if (pre.existed && pre.hash === digest) {
    return {
      status: 'ERROR',
      summary: 'Report file is identical to the one present before this run (stale evidence).',
      evidenceIds: ids,
      findings: [{ code: 'F-JUNIT-STALE', severity: 'high', category: 'human-review', message: `${rep.path} was not rewritten by this run; stale reports are never accepted.` }],
    };
  }
  let s: JUnitSummary;
  const label = rep.format === 'jest-json' ? 'Jest JSON' : 'JUnit';
  try {
    s = rep.format === 'jest-json' ? parseJestJson(buf.toString('utf8')) : parseJUnit(buf.toString('utf8'));
  } catch (e) {
    const msg = e instanceof JUnitError || e instanceof JestJsonError ? e.message : `Unexpected parser error: ${(e as Error).message}`;
    return { status: 'ERROR', summary: msg, evidenceIds: ids, findings: [{ code: 'F-JUNIT-MALFORMED', severity: 'medium', category: 'environment', message: msg }] };
  }
  const failing = s.cases.filter((c) => c.status === 'failed' || c.status === 'error');
  const skippedCases = s.cases.filter((c) => c.status === 'skipped');
  ids.push(
    ctx.evidence.add(check.id, 'observed_execution', `${label}: ${s.tests} tests, ${s.passed} passed, ${s.failures} failed, ${s.errors} errors, ${s.skipped} skipped`, {
      sha256: digest,
      data: {
        reportFormat: rep.format,
        reportSha256: digest,
        counts: { tests: s.tests, passed: s.passed, failures: s.failures, errors: s.errors, skipped: s.skipped },
        declared: s.declared,
        failing: failing.slice(0, 50).map((c) => ({ name: c.name, classname: c.classname, status: c.status, message: c.message })),
        skipped: skippedCases.slice(0, 50).map((c) => ({ name: c.name, classname: c.classname })),
      },
    }),
  );
  let status: CheckOutput['status'] = 'VERIFIED';
  const worsen = (to: CheckOutput['status']): void => {
    const rank = { VERIFIED: 0, UNVERIFIED: 1, ERROR: 2, FAILED: 3, NOT_RUN: 1, WAIVED: 1 } as const;
    if (rank[to] > rank[status]) status = to;
  };
  if (s.declared.tests !== undefined && s.declared.tests !== s.tests) {
    findings.push({ code: 'F-JUNIT-DECLARED-MISMATCH', severity: 'medium', category: 'human-review', message: `Report declares ${s.declared.tests} tests but contains ${s.tests} <testcase> elements.` });
    worsen('UNVERIFIED');
  }
  if (failing.length > rep.maxFailures) {
    findings.push({
      code: 'F-TEST-FAIL',
      severity: 'high',
      category: 'repairable',
      message: `${failing.length} test(s) failed or errored (max ${rep.maxFailures}).`,
      subjects: failing.slice(0, 20).map((c) => `${c.classname ? c.classname + '::' : ''}${c.name}`),
    });
    worsen('FAILED');
  }
  if (s.skipped > rep.maxSkipped) {
    findings.push({
      code: 'F-TEST-SKIPPED',
      severity: 'medium',
      category: 'human-review',
      message: `${s.skipped} test(s) skipped (max ${rep.maxSkipped}). Skipped tests are not evidence.`,
      subjects: skippedCases.slice(0, 20).map((c) => c.name),
    });
    worsen('FAILED');
  }
  if (s.tests < rep.minTests) {
    findings.push({ code: 'F-JUNIT-TOO-FEW', severity: 'high', category: 'human-review', message: `Only ${s.tests} test(s) ran (min ${rep.minTests}). Zero tests is not proof.` });
    worsen('UNVERIFIED');
  }
  const passedNames = new Set(s.cases.filter((c) => c.status === 'passed').flatMap((c) => [c.name, `${c.classname}::${c.name}`, `${c.classname}.${c.name}`]));
  const missing = rep.expectedTests.filter((t) => !passedNames.has(t));
  if (missing.length) {
    findings.push({ code: 'F-TEST-EXPECTED-MISSING', severity: 'high', category: 'repairable', message: `${missing.length} expected test(s) did not pass or were not selected.`, subjects: missing.slice(0, 20) });
    worsen(missing.some((m) => failing.some((f) => f.name === m)) ? 'FAILED' : 'UNVERIFIED');
  }
  if (exitOk && failing.length > 0) {
    findings.push({ code: 'F-JUNIT-EXIT-MISMATCH', severity: 'medium', category: 'human-review', message: 'Process exited successfully but the report contains failures.' });
    worsen('FAILED');
  }
  if (!exitOk && failing.length === 0) {
    findings.push({ code: 'F-JUNIT-EXIT-MISMATCH', severity: 'medium', category: 'environment', message: `Process exited ${o.exitCode} but the report shows no failures; result cannot be assessed.` });
    worsen('ERROR');
  }
  const summary = `${s.tests} tests: ${s.passed} passed, ${s.failures + s.errors} failed/errored, ${s.skipped} skipped (exit ${o.exitCode}).`;
  return { status, summary, findings, evidenceIds: ids };
}
