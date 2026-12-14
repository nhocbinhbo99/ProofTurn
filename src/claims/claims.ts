import type { ClaimComparison, RunReport } from '../core/types.js';

export interface ExtractedClaim {
  kind: ClaimComparison['kind'];
  text: string;
  value?: number;
}

const MAX_INPUT = 256 * 1024;

/**
 * Deterministic, pattern-based extraction of checkable claims from an agent's completion text.
 * No LLM. Anything not matched stays an unverified free-text claim; the text is data, never instructions.
 */
export function extractClaims(input: string): ExtractedClaim[] {
  const text = input.slice(0, MAX_INPUT).replace(/\r/g, '');
  const out: ExtractedClaim[] = [];
  const sentence = (idx: number): string => {
    const start = Math.max(text.lastIndexOf('\n', idx), text.lastIndexOf('. ', idx)) + 1;
    const endN = text.indexOf('\n', idx);
    const end = endN === -1 ? text.length : endN;
    return text.slice(start, Math.min(end, start + 200)).trim();
  };
  for (const m of text.matchAll(/(\d{1,7})\s+(?:tests?|test cases?|specs?)\s+(?:passed|passing|pass|green|succeeded)/gi)) {
    out.push({ kind: 'test-count', text: sentence(m.index ?? 0), value: Number(m[1]) });
  }
  for (const m of text.matchAll(/(?:passed|passing)[:\s]+(\d{1,7})\b/gi)) {
    out.push({ kind: 'test-count', text: sentence(m.index ?? 0), value: Number(m[1]) });
  }
  // "170/170 tests": the first number is the claimed pass count.
  for (const m of text.matchAll(/\b(\d{1,7})\s*\/\s*\d{1,7}\s+(?:tests?|test cases?|specs?)\b/gi)) {
    out.push({ kind: 'test-count', text: sentence(m.index ?? 0), value: Number(m[1]) });
  }
  // Jest / Vitest summary line pasted as a claim: "Tests: 2 skipped, 999 passed, 1001 total".
  for (const m of text.matchAll(/\btests?:\s*(?:\d{1,7}\s+[a-z]+,\s*){0,4}(\d{1,7})\s+pass(?:ed|ing)\b/gi)) {
    out.push({ kind: 'test-count', text: sentence(m.index ?? 0), value: Number(m[1]) });
  }
  if (!out.some((c) => c.kind === 'test-count')) {
    for (const m of text.matchAll(/\ball (?:the )?tests? (?:are )?(?:pass(?:ed|ing)?|green)\b/gi)) out.push({ kind: 'test-count', text: sentence(m.index ?? 0) });
  }
  for (const m of text.matchAll(/\bbuild (?:succeeded|successful|success|passed|completed|ok)\b/gi)) out.push({ kind: 'build', text: sentence(m.index ?? 0) });
  for (const m of text.matchAll(/\b(?:only|just) (?:changed|modified|touched)\b[^\n]{0,160}/gi)) out.push({ kind: 'files', text: sentence(m.index ?? 0) });
  const seen = new Set<string>();
  return out.filter((c) => {
    const k = `${c.kind}|${c.value ?? ''}|${c.text}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

function observedTests(r: RunReport): { tests: number; passed: number; failed: number } | null {
  let found = false;
  const t = { tests: 0, passed: 0, failed: 0 };
  for (const e of r.evidence) {
    const c = (e.data as { counts?: { tests: number; passed: number; failures: number; errors: number } } | undefined)?.counts;
    if (e.source === 'observed_execution' && c && typeof c.tests === 'number') {
      found = true;
      t.tests += c.tests;
      t.passed += c.passed;
      t.failed += c.failures + c.errors;
    }
  }
  return found ? t : null;
}

/** Compare claims with what a run actually observed. `currentTree` detects stale runs. */
export function compareClaims(claims: ExtractedClaim[], r: RunReport, currentTree: string | null): ClaimComparison[] {
  const stale = currentTree !== null && currentTree !== r.subject.workingTreeHash;
  const obs = observedTests(r);
  return claims.map((c): ClaimComparison => {
    const base = { claim: c.text, kind: c.kind };
    if (stale) return { ...base, claimed: c.value !== undefined ? String(c.value) : c.text, observed: `run ${r.runId} is for another subject`, status: 'STALE', note: 'The observed run does not describe the current working tree.' };
    if (c.kind === 'test-count') {
      if (!obs) return { ...base, claimed: c.value !== undefined ? `${c.value} passed` : 'all passed', observed: 'no test execution observed', status: 'UNVERIFIED', note: 'No parsed test report (JUnit XML or Jest/Vitest JSON) in this run.' };
      const observed = `${obs.passed} passed, ${obs.failed} failed of ${obs.tests}`;
      if (obs.failed > 0) return { ...base, claimed: c.value !== undefined ? `${c.value} passed` : 'all passed', observed, status: 'CONTRADICTED', note: 'Observed failures contradict the claim.' };
      if (c.value !== undefined && c.value !== obs.passed) return { ...base, claimed: `${c.value} passed`, observed, status: 'CONTRADICTED', note: 'Observed pass count differs from the claim.' };
      return { ...base, claimed: c.value !== undefined ? `${c.value} passed` : 'all passed', observed, status: 'CONSISTENT', note: 'Counts match; matching counts do not prove the tests cover the requirements.' };
    }
    if (c.kind === 'files') {
      const scope = r.checks.find((x) => x.type === 'git-scope');
      if (!scope) return { ...base, claimed: c.text, observed: 'no scope check in run', status: 'UNVERIFIED', note: '' };
      return { ...base, claimed: c.text, observed: `scope ${scope.status}: ${scope.summary}`, status: scope.status === 'FAILED' ? 'CONTRADICTED' : 'UNVERIFIED', note: 'File-list claims are compared with the scope check only.' };
    }
    return { ...base, claimed: c.text, observed: 'no matching approved check', status: 'UNVERIFIED', note: 'Claims without an approved check stay unverified.' };
  });
}
