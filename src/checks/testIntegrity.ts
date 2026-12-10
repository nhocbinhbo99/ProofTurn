import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import type { CheckAdapter } from './context.js';
import type { CheckConfig } from '../policy/schema.js';
import type { Finding } from '../core/types.js';
import { changesSince } from '../git/snapshot.js';
import { GlobSet } from '../git/glob.js';
import { showFileAt } from '../git/git.js';
import { isCaseInsensitive } from '../git/scope.js';

type TestIntegrity = Extract<CheckConfig, { type: 'test-integrity' }>;

const SKIP_PATTERNS: RegExp[] = [
  /\b(?:it|test|describe|context|suite)\.(?:skip|only|todo)\s*\(/g,
  /\bx(?:it|test|describe)\s*\(/g,
  /\bf(?:it|describe)\s*\(/g,
  /\$this->markTest(?:Skipped|Incomplete)\s*\(/g,
  /@(?:skip|group\s+skip)\b/g,
  /@pytest\.mark\.(?:skip|xfail)\b/g,
  /\bt\.Skip(?:Now|f)?\s*\(/g,
];
const ASSERT_PATTERN = /\b(?:expect|assert[A-Za-z]*|should)\s*[.(]|->assert[A-Za-z]+\s*\(|self::assert[A-Za-z]+\s*\(|\bassert\s+/g;

function count(text: string, re: RegExp): number {
  return (text.match(new RegExp(re.source, re.flags)) ?? []).length;
}

export function weakeningSignals(before: string | null, after: string | null): { skipAdded: number; assertionsBefore: number; assertionsAfter: number } {
  const skips = (t: string | null): number => (t ? SKIP_PATTERNS.reduce((n, re) => n + count(t, re), 0) : 0);
  return {
    skipAdded: Math.max(0, skips(after) - skips(before)),
    assertionsBefore: before ? count(before, ASSERT_PATTERN) : 0,
    assertionsAfter: after ? count(after, ASSERT_PATTERN) : 0,
  };
}

export const testIntegrityAdapter: CheckAdapter<TestIntegrity> = {
  type: 'test-integrity',
  assertion: 'No changed test file (per testGlobs) adds skip/only/todo markers, removes assertions, or is deleted since the base commit.',
  limitations: [
    'Pattern-based heuristic: it can miss weakening (e.g. loosened assertion arguments) and can flag legitimate refactors.',
    'A finding is a signal for human review, not proof of deception.',
  ],
  async run(check, ctx) {
    if (!ctx.baseSha) return { status: 'UNVERIFIED', summary: 'No base commit; cannot compare test files.', findings: [{ code: 'F-SCOPE-NO-BASE', severity: 'medium', category: 'human-review', message: 'No base commit.' }] };
    const globs = new GlobSet(check.options.testGlobs, isCaseInsensitive(ctx.policy.scope));
    const changes = changesSince(ctx.repoRoot, ctx.baseSha, true).filter((c) => globs.matches(c.path) || (c.oldPath && globs.matches(c.oldPath)));
    const findings: Finding[] = [];
    const rows: Array<Record<string, unknown>> = [];
    for (const c of changes) {
      const beforePath = c.oldPath ?? c.path;
      const before = c.untracked || c.status === 'A' ? null : showFileAt(ctx.repoRoot, ctx.baseSha, beforePath)?.toString('utf8') ?? null;
      const abs = join(ctx.repoRoot, c.path);
      const after = c.status === 'D' || !existsSync(abs) ? null : readFileSync(abs, 'utf8');
      const sig = weakeningSignals(before, after);
      rows.push({ path: c.path, status: c.status, ...sig });
      if (c.status === 'D') findings.push({ code: 'F-TEST-FILE-DELETED', severity: 'high', category: 'human-review', message: `Test file deleted: ${c.path}`, subjects: [c.path] });
      if (sig.skipAdded > 0) findings.push({ code: 'F-TEST-SKIP-ADDED', severity: 'high', category: 'human-review', message: `${sig.skipAdded} skip/only/todo marker(s) added in ${c.path}.`, subjects: [c.path] });
      if (before !== null && after !== null && sig.assertionsAfter < sig.assertionsBefore) {
        findings.push({ code: 'F-TEST-ASSERTIONS-REMOVED', severity: 'medium', category: 'human-review', message: `Assertion-like calls in ${c.path} dropped from ${sig.assertionsBefore} to ${sig.assertionsAfter}.`, subjects: [c.path] });
      }
    }
    const id = ctx.evidence.add(check.id, 'observed_git', `${changes.length} changed test file(s) inspected`, { data: { files: rows } });
    if (!findings.length) return { status: 'VERIFIED', summary: `${changes.length} changed test file(s); no weakening signals detected.`, evidenceIds: [id] };
    return {
      status: check.options.failOnWeakening ? 'FAILED' : 'UNVERIFIED',
      summary: `${findings.length} test weakening signal(s) need review.`,
      findings,
      evidenceIds: [id],
    };
  },
};
