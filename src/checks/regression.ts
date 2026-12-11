import { copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { CheckAdapter, CheckContext, CheckOutput } from './context.js';
import type { CheckConfig } from '../policy/schema.js';
import { git } from '../git/git.js';
import { hashZipEntries, unsafeEntryReason } from './zip.js';
import { execute, recordExecution, outcomeProblem } from './command.js';
import { safeRepoFile } from './files.js';

type RegressionCheck = Extract<CheckConfig, { type: 'regression-proof' }>;

const ENV_FAILURE = /(cannot find module|module_not_found|command not found|is not recognized as an internal|no such file or directory|enoent|could not open input file|connection refused|econnrefused|sqlstate|database .* does not exist)/i;

/** Classify a fail-before/pass-after pair (pure; unit tested). */
export function classifyRegression(base: { exitCode: number | null; envFailure: boolean }, head: { exitCode: number | null }): {
  status: 'VERIFIED' | 'FAILED' | 'UNVERIFIED';
  code: string;
  message: string;
} {
  const baseFail = base.exitCode !== 0;
  const headPass = head.exitCode === 0;
  if (baseFail && base.envFailure) return { status: 'UNVERIFIED', code: 'F-REGRESSION-INVALID-RED', message: 'Base run failed for an environment reason (missing module/command/DB), not an assertion; fail-before is not proven.' };
  if (baseFail && headPass) return { status: 'VERIFIED', code: 'OK', message: 'Regression test fails on the base commit and passes on the current subject.' };
  if (!baseFail && headPass) return { status: 'UNVERIFIED', code: 'F-REGRESSION-PASS-PASS', message: 'Regression test passes on the base commit too: it does not demonstrate the fix.' };
  if (baseFail && !headPass) return { status: 'FAILED', code: 'F-REGRESSION-FAIL-FAIL', message: 'Regression test fails on both base and current subject: the fix is not demonstrated.' };
  return { status: 'FAILED', code: 'F-REGRESSION-INTRODUCED', message: 'Test passes on base but fails now: a regression was introduced.' };
}

/** Extract a clean copy of the base commit (git archive) into `snap`. Returns an error output on failure. */
export function extractBaseSnapshot(ctx: CheckContext, baseSha: string, tmp: string, snap: string, maxBytes: number): CheckOutput | null {
  mkdirSync(snap, { recursive: true });
  const zipPath = join(tmp, 'base.zip');
  const r = git(ctx.repoRoot, ['archive', '--format=zip', `--output=${zipPath}`, baseSha], { allowFail: true });
  if (r.status !== 0 || !existsSync(zipPath)) {
    return { status: 'ERROR', summary: 'Could not create base snapshot with git archive.', findings: [{ code: 'F-REGRESSION-SNAPSHOT', severity: 'medium', category: 'environment', message: r.stderr.slice(0, 300) }] };
  }
  try {
    hashZipEntries(zipPath, { maxEntries: 200_000, maxTotalBytes: maxBytes }, (name, data) => {
      if (unsafeEntryReason(name)) throw new Error(`unsafe entry ${name}`);
      const dest = join(snap, name);
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, data);
    });
  } catch (e) {
    return { status: 'ERROR', summary: `Base snapshot extraction failed: ${(e as Error).message}`, findings: [{ code: 'F-REGRESSION-SNAPSHOT', severity: 'medium', category: 'environment', message: (e as Error).message }] };
  }
  return null;
}

export const regressionAdapter: CheckAdapter<RegressionCheck> = {
  type: 'regression-proof',
  assertion:
    'The approved test command, with the listed test files taken from the current subject, exits non-zero on a clean snapshot of the base commit for a non-environmental reason and exits zero on the current subject.',
  limitations: [
    'Works for projects that need no dependency install in the snapshot (the snapshot has no node_modules/vendor). Heavier projects should run this in CI.',
    'Exit codes cannot prove the failure was caused by the expected assertion; environment failures are detected heuristically.',
  ],
  async run(check, ctx) {
    if (!ctx.baseSha) return { status: 'UNVERIFIED', summary: 'No base commit recorded.', findings: [{ code: 'F-SCOPE-NO-BASE', severity: 'high', category: 'human-review', message: 'No base commit.' }] };
    for (const p of check.options.testPaths) {
      const f = safeRepoFile(ctx, p);
      if (!f) return { status: 'FAILED', summary: `Regression test ${p} does not exist.`, findings: [{ code: 'F-REGRESSION-TEST-MISSING', severity: 'high', category: 'repairable', message: `Missing ${p}.`, subjects: [p] }] };
      if ('error' in f) return { status: 'ERROR', summary: f.error, findings: [{ code: 'F-PATH-ESCAPE', severity: 'high', category: 'security-policy', message: f.error, blocking: true }] };
    }
    const tmp = join(ctx.runDir, 'tmp', check.id);
    const snap = join(tmp, 'base');
    try {
      const snapErr = extractBaseSnapshot(ctx, ctx.baseSha, tmp, snap, check.options.maxSnapshotBytes);
      if (snapErr) return snapErr;
      for (const p of check.options.testPaths) {
        const dest = join(snap, p);
        mkdirSync(dirname(dest), { recursive: true });
        copyFileSync(join(ctx.repoRoot, p), dest);
      }
      const baseCtx = { ...ctx, repoRoot: snap };
      const baseOut = await execute(check.exec, baseCtx, join(snap, check.exec.cwd));
      const baseEv = recordExecution(ctx, check.id, baseOut, 'base (with new test)');
      const bp = outcomeProblem(baseOut, check.id);
      if (bp) return { ...bp, evidenceIds: [baseEv] };
      const headOut = await execute(check.exec, ctx);
      const headEv = recordExecution(ctx, check.id, headOut, 'head');
      const hp = outcomeProblem(headOut, check.id);
      if (hp) return { ...hp, evidenceIds: [baseEv, headEv] };
      const envFailure = ENV_FAILURE.test(baseOut.stdout.preview + '\n' + baseOut.stderr.preview);
      const c = classifyRegression({ exitCode: baseOut.exitCode, envFailure }, { exitCode: headOut.exitCode });
      const summary = `base exit ${baseOut.exitCode}, head exit ${headOut.exitCode}: ${c.message}`;
      return {
        status: c.status,
        summary,
        evidenceIds: [baseEv, headEv],
        findings: c.code === 'OK' ? [] : [{ code: c.code, severity: c.status === 'FAILED' ? 'high' : 'medium', category: c.code === 'F-REGRESSION-FAIL-FAIL' ? 'repairable' : 'human-review', message: c.message }],
      };
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  },
};
