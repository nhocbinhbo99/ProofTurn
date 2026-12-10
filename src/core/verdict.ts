import type { CheckResult, CheckStatus, CriterionResult, Finding, Verdict } from './types.js';
import type { Criterion } from '../policy/schema.js';

const SEVERITY: Record<CheckStatus, number> = { VERIFIED: 0, WAIVED: 1, NOT_RUN: 2, UNVERIFIED: 3, ERROR: 4, FAILED: 5 };

export function worst(statuses: CheckStatus[]): CheckStatus {
  return statuses.reduce<CheckStatus>((w, s) => (SEVERITY[s] > SEVERITY[w] ? s : w), 'VERIFIED');
}

export interface Waiver {
  criterionId: string;
  rationale: string;
  by: string;
  at: string;
  expiresAt?: string;
}

/** Derive each criterion's status strictly from its referenced check results. */
export function evaluateCriteria(criteria: Criterion[], checks: CheckResult[], waivers: Waiver[] = [], now = new Date()): CriterionResult[] {
  const byId = new Map(checks.map((c) => [c.checkId, c]));
  return criteria.map((c) => {
    const waiver = waivers.find((w) => w.criterionId === c.id && (!w.expiresAt || Date.parse(w.expiresAt) > now.getTime()));
    const base = { id: c.id, description: c.description, required: c.required, kind: c.kind, requires: c.requires };
    if (c.kind === 'manual' && c.requires.length === 0) {
      if (waiver) return { ...base, status: 'WAIVED' as const, reason: `Waived by ${waiver.by}: ${waiver.rationale}` };
      return { ...base, status: 'UNVERIFIED' as const, reason: 'Manual criterion: needs a human review; no automated evidence can verify it.' };
    }
    const statuses: CheckStatus[] = [];
    const reasons: string[] = [];
    for (const id of c.requires) {
      const r = byId.get(id);
      if (!r) {
        statuses.push('NOT_RUN');
        reasons.push(`${id}: not run in this profile`);
      } else {
        statuses.push(r.status);
        reasons.push(`${id}: ${r.status}`);
      }
    }
    let status = statuses.length ? worst(statuses) : 'UNVERIFIED';
    if (c.kind === 'manual' && status === 'VERIFIED') {
      status = 'UNVERIFIED';
      reasons.push('manual criterion still needs human review');
    }
    if (status !== 'VERIFIED' && status !== 'FAILED' && waiver) {
      return { ...base, status: 'WAIVED' as const, reason: `${reasons.join('; ')} — waived by ${waiver.by}: ${waiver.rationale}` };
    }
    return { ...base, status, reason: reasons.join('; ') };
  });
}

export interface VerdictInput {
  hasTask: boolean;
  approval: 'approved' | 'unapproved' | 'changed' | 'not-required';
  subjectStable: boolean;
  checks: CheckResult[];
  criteria: CriterionResult[];
  findings: Finding[];
  cancelled: boolean;
}

export function computeVerdict(i: VerdictInput): { verdict: Verdict; reason: string } {
  if (i.cancelled) return { verdict: 'CANCELLED', reason: 'Verification was cancelled.' };
  if (i.approval === 'unapproved') return { verdict: 'INCOMPLETE', reason: 'Policy is not approved; no policy command was executed.' };
  if (i.approval === 'changed') return { verdict: 'INCOMPLETE', reason: 'Policy changed since approval; re-approval required. No policy command was executed.' };
  const blocking = i.findings.filter((f) => f.blocking);
  const reqFailedChecks = i.checks.filter((c) => c.required && c.status === 'FAILED');
  const reqFailedCriteria = i.criteria.filter((c) => c.required && c.status === 'FAILED');
  if (blocking.length) return { verdict: 'FAILED', reason: `Blocking finding(s): ${[...new Set(blocking.map((f) => f.code))].join(', ')}.` };
  if (reqFailedChecks.length || reqFailedCriteria.length) {
    const ids = [...new Set([...reqFailedChecks.map((c) => c.checkId), ...reqFailedCriteria.map((c) => c.id)])];
    return { verdict: 'FAILED', reason: `Required check/criterion failed: ${ids.join(', ')}.` };
  }
  if (!i.subjectStable) return { verdict: 'INCOMPLETE', reason: 'The working tree changed while checks ran; results are stale.' };
  if (!i.hasTask) return { verdict: 'INCOMPLETE', reason: 'No approved task contract is active; checks ran but no requirement can be verified.' };
  const reqCriteria = i.criteria.filter((c) => c.required);
  if (reqCriteria.length === 0) return { verdict: 'INCOMPLETE', reason: 'Task has no required criteria; an empty set is never VERIFIED.' };
  const notVerified = reqCriteria.filter((c) => c.status !== 'VERIFIED');
  if (notVerified.length) {
    return { verdict: 'INCOMPLETE', reason: `Required criteria without verified evidence: ${notVerified.map((c) => `${c.id} (${c.status})`).join(', ')}.` };
  }
  const reqChecksNotVerified = i.checks.filter((c) => c.required && c.status !== 'VERIFIED');
  if (reqChecksNotVerified.length) {
    return { verdict: 'INCOMPLETE', reason: `Required checks not verified: ${reqChecksNotVerified.map((c) => `${c.checkId} (${c.status})`).join(', ')}.` };
  }
  return { verdict: 'VERIFIED', reason: 'All required criteria are backed by verified evidence for this subject.' };
}

export function exitCodeFor(verdict: Verdict): number {
  switch (verdict) {
    case 'VERIFIED':
      return 0;
    case 'FAILED':
      return 1;
    case 'INCOMPLETE':
      return 2;
    case 'CANCELLED':
      return 130;
    default:
      return 3;
  }
}
