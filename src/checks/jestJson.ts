import type { JUnitCase, JUnitSummary } from './junit.js';

export class JestJsonError extends Error {}

const MAX_CASES = 200_000;
const MAX_FILES = 50_000;

const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : undefined);

/**
 * Parse the JSON written by `jest --json --outputFile=<path>` (Vitest's `--reporter=json` writes the same shape).
 * Totals are counted from `testResults[].assertionResults[]`, not taken from the top-level `num*` fields, which are
 * kept only as declared values to compare against. A test file that failed to run at all (syntax error, missing
 * module) has no assertion results; it is counted as one errored case so it can never disappear from the totals.
 */
export function parseJestJson(text: string): JUnitSummary {
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch (e) {
    throw new JestJsonError(`Malformed Jest JSON: ${(e as Error).message.split('\n')[0]}`);
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw new JestJsonError('Jest JSON root is not an object.');
  const root = doc as Record<string, unknown>;
  if (!Array.isArray(root.testResults)) throw new JestJsonError('Jest JSON has no testResults array (is this a Jest/Vitest --json report?).');
  if (root.testResults.length > MAX_FILES) throw new JestJsonError('Too many test files.');

  const cases: JUnitCase[] = [];
  const push = (c: JUnitCase): void => {
    if (cases.length >= MAX_CASES) throw new JestJsonError('Too many test cases.');
    cases.push(c);
  };
  for (const file of root.testResults as unknown[]) {
    if (!file || typeof file !== 'object') throw new JestJsonError('testResults entry is not an object.');
    const f = file as Record<string, unknown>;
    const fileName = typeof f.name === 'string' ? f.name : '';
    const assertions = Array.isArray(f.assertionResults) ? (f.assertionResults as unknown[]) : [];
    for (const a of assertions) {
      const t = (a && typeof a === 'object' ? a : {}) as Record<string, unknown>;
      const raw = typeof t.status === 'string' ? t.status : '';
      let status: JUnitCase['status'];
      if (raw === 'passed') status = 'passed';
      else if (raw === 'failed') status = 'failed';
      else if (raw === 'pending' || raw === 'skipped' || raw === 'todo' || raw === 'disabled') status = 'skipped';
      else status = 'error'; // unknown status is never counted as a pass
      const title = typeof t.title === 'string' ? t.title : '';
      const ancestors = Array.isArray(t.ancestorTitles) ? t.ancestorTitles.filter((x): x is string => typeof x === 'string') : [];
      const fullName = typeof t.fullName === 'string' && t.fullName ? t.fullName : [...ancestors, title].join(' ');
      const msgs = Array.isArray(t.failureMessages) ? t.failureMessages.filter((x): x is string => typeof x === 'string') : [];
      push({
        name: fullName,
        classname: fileName,
        status,
        ...(status !== 'passed' && msgs[0] ? { message: msgs[0].slice(0, 500) } : {}),
      });
    }
    // A suite that failed before running any test (compile error, import failure) has no assertion results.
    if (assertions.length === 0 && f.status === 'failed') {
      const message = typeof f.message === 'string' ? f.message : 'Test file failed to run.';
      push({ name: '(test file failed to run)', classname: fileName, status: 'error', message: message.slice(0, 500) });
    }
  }

  const count = (s: JUnitCase['status']): number => cases.filter((c) => c.status === s).length;
  const pending = num(root.numPendingTests);
  const todo = num(root.numTodoTests);
  return {
    tests: cases.length,
    passed: count('passed'),
    failures: count('failed'),
    errors: count('error'),
    skipped: count('skipped'),
    cases,
    declared: {
      tests: num(root.numTotalTests),
      failures: num(root.numFailedTests),
      skipped: pending !== undefined || todo !== undefined ? (pending ?? 0) + (todo ?? 0) : undefined,
    },
  };
}
