import { describe, it, expect } from 'vitest';
import { parseJestJson, JestJsonError } from '../../src/checks/jestJson.js';
import { extractClaims } from '../../src/claims/claims.js';

const jest = (files: unknown[], top: Record<string, unknown> = {}): string => JSON.stringify({ numTotalTests: 0, testResults: files, ...top });

describe('Jest JSON parser', () => {
  it('counts from assertionResults, not from the top-level totals', () => {
    const s = parseJestJson(
      jest(
        [
          {
            name: '/r/a.test.ts',
            status: 'failed',
            assertionResults: [
              { fullName: 'a works', title: 'works', status: 'passed' },
              { title: 'breaks', ancestorTitles: ['a'], status: 'failed', failureMessages: ['expected 1 got 2'] },
              { fullName: 'a later', status: 'pending' },
              { fullName: 'a someday', status: 'todo' },
            ],
          },
        ],
        { numTotalTests: 99, numFailedTests: 0, numPendingTests: 1, numTodoTests: 1 },
      ),
    );
    expect([s.tests, s.passed, s.failures, s.errors, s.skipped]).toEqual([4, 1, 1, 0, 2]);
    expect(s.declared).toEqual({ tests: 99, failures: 0, skipped: 2 });
    expect(s.cases[1]).toMatchObject({ name: 'a breaks', classname: '/r/a.test.ts', status: 'failed', message: 'expected 1 got 2' });
  });

  it('a test file that failed before running any test is counted as an error, never dropped', () => {
    const s = parseJestJson(jest([{ name: '/r/b.test.ts', status: 'failed', message: 'SyntaxError: Unexpected token', assertionResults: [] }]));
    expect([s.tests, s.errors, s.passed]).toEqual([1, 1, 0]);
    expect(s.cases[0]!.message).toContain('SyntaxError');
  });

  it('treats an unknown status as an error, not a pass', () => {
    const s = parseJestJson(jest([{ name: 'x', assertionResults: [{ fullName: 'odd', status: 'weird' }] }]));
    expect([s.passed, s.errors]).toEqual([0, 1]);
  });

  it('rejects malformed JSON and documents that are not Jest reports', () => {
    expect(() => parseJestJson('{"testResults": [')).toThrow(JestJsonError);
    expect(() => parseJestJson('[]')).toThrow(JestJsonError);
    expect(() => parseJestJson('{"numTotalTests": 5}')).toThrow(JestJsonError);
  });
});

describe('claim extraction for Jest-style phrasing', () => {
  it('reads "170/170 tests" as 170 passed', () => {
    const c = extractClaims('pnpm run test passed: 170/170 tests. Lint and typecheck are clean.');
    expect(c.filter((x) => x.kind === 'test-count').map((x) => x.value)).toEqual([170]);
  });
  it('reads a pasted Jest summary line', () => {
    expect(extractClaims('Tests: 999 passed').map((x) => x.value)).toEqual([999]);
    expect(extractClaims('Tests:       1 failed, 169 passed, 170 total').map((x) => x.value)).toEqual([169]);
  });
});
