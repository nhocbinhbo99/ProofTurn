import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { CheckAdapter } from './context.js';
import type { CheckConfig } from '../policy/schema.js';
import { sha256 } from '../core/hash.js';
import { safeRepoFile } from './files.js';
import { headSha } from '../git/git.js';
import { workingTreeState } from '../git/snapshot.js';

type ReceiptCheck = Extract<CheckConfig, { type: 'receipt' }>;

export interface ReceiptAssessment {
  status: 'VERIFIED' | 'FAILED' | 'UNVERIFIED';
  code: string;
  message: string;
  producer: string;
  version: string;
}

/** Validate an imported AgentLens report (e.g. from trusted CI) against the current subject. Pure. */
export function assessAgentLensReceipt(doc: unknown, current: { headSha: string | null; workingTreeHash: string }): ReceiptAssessment {
  const d = doc as Record<string, unknown> | null;
  const base = { producer: 'agentlens', version: String((d?.engine as Record<string, unknown> | undefined)?.version ?? 'unknown') };
  if (!d || d.schemaVersion !== 1 || typeof d.verdict !== 'string' || !d.subject) {
    return { ...base, status: 'UNVERIFIED', code: 'F-RECEIPT-SCHEMA', message: 'Not an AgentLens report with schemaVersion 1.' };
  }
  const subj = d.subject as Record<string, unknown>;
  if (subj.headSha !== current.headSha || subj.workingTreeHash !== current.workingTreeHash) {
    return { ...base, status: 'UNVERIFIED', code: 'F-RECEIPT-STALE', message: `Receipt subject (${String(subj.headSha).slice(0, 12)}) does not match the current subject; stale receipts are not proof.` };
  }
  if (d.verdict === 'VERIFIED') return { ...base, status: 'VERIFIED', code: 'OK', message: 'Imported report verified the same subject.' };
  if (d.verdict === 'FAILED') return { ...base, status: 'FAILED', code: 'F-RECEIPT-FAILED', message: 'Imported report failed on the same subject.' };
  return { ...base, status: 'UNVERIFIED', code: 'F-RECEIPT-INCOMPLETE', message: `Imported report verdict is ${d.verdict}.` };
}

export const receiptAdapter: CheckAdapter<ReceiptCheck> = {
  type: 'receipt',
  assertion:
    "An imported receipt from an approved producer refers to exactly the current subject (HEAD + working tree) and reports success. Source is labelled 'imported_receipt', never 'observed_execution'.",
  limitations: [
    'An imported receipt is only as trustworthy as the process that produced it; same-user processes can forge files.',
    'trustbut receipts are recorded but treated as UNVERIFIED until a pinned schema version is reviewed (see docs/research/landscape.md).',
  ],
  async run(check, ctx) {
    const p = check.options.path;
    const abs = p.startsWith('{{reportDir}}/') ? join(ctx.reportDir, p.slice(14)) : (() => {
      const f = safeRepoFile(ctx, p);
      return f && !('error' in f) ? f.abs : null;
    })();
    if (!abs) return { status: 'UNVERIFIED', summary: `Receipt ${p} not found or unsafe.`, findings: [{ code: 'F-RECEIPT-MISSING', severity: 'medium', category: 'human-review', message: `No receipt at ${p}.` }] };
    let raw: Buffer;
    try {
      if (statSync(abs).size > check.options.maxBytes) throw new Error('receipt too large');
      raw = readFileSync(abs);
    } catch (e) {
      return { status: 'UNVERIFIED', summary: `Receipt unreadable: ${(e as Error).message}`, findings: [{ code: 'F-RECEIPT-MISSING', severity: 'medium', category: 'human-review', message: (e as Error).message }] };
    }
    let doc: unknown;
    try {
      doc = JSON.parse(raw.toString('utf8'));
    } catch {
      return { status: 'UNVERIFIED', summary: 'Receipt is not valid JSON.', findings: [{ code: 'F-RECEIPT-SCHEMA', severity: 'medium', category: 'human-review', message: 'Malformed receipt.' }] };
    }
    let a: ReceiptAssessment;
    if (check.options.producer === 'agentlens') {
      const wt = workingTreeState(ctx.repoRoot);
      a = assessAgentLensReceipt(doc, { headSha: headSha(ctx.repoRoot), workingTreeHash: wt.fingerprint });
    } else {
      const d = (doc ?? {}) as Record<string, unknown>;
      a = {
        status: 'UNVERIFIED',
        code: 'F-RECEIPT-UNPINNED',
        message: 'trustbut receipt recorded for review; its schema is not pinned/reviewed in this AgentLens version, so it is not counted as proof.',
        producer: 'trustbut',
        version: String(d.version ?? d.schemaVersion ?? d.schema ?? 'unknown'),
      };
    }
    const id = ctx.evidence.add(check.id, 'imported_receipt', `${a.producer} receipt (${a.version}): ${a.message}`, { sha256: sha256(raw), data: { producer: a.producer, version: a.version, code: a.code } });
    return { status: a.status, summary: a.message, evidenceIds: [id], findings: a.code === 'OK' ? [] : [{ code: a.code, severity: a.status === 'FAILED' ? 'high' : 'medium', category: 'human-review', message: a.message }] };
  },
};
