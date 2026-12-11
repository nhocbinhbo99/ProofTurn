import { existsSync, readFileSync, rmSync, symlinkSync, mkdirSync, unlinkSync, rmdirSync, lstatSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { CheckAdapter, CheckContext } from './context.js';
import type { CheckConfig } from '../policy/schema.js';
import type { Finding } from '../core/types.js';
import type { RunOutcome } from '../runner/run.js';
import { showFileAt } from '../git/git.js';
import { globToRegExp } from '../git/glob.js';
import { execute, recordExecution, outcomeProblem } from './command.js';
import { extractBaseSnapshot } from './regression.js';
import { safeRepoFile } from './files.js';

type BehaviorCheck = Extract<CheckConfig, { type: 'behavior-diff' }>;

export interface RecordChange {
  key: string;
  kind: 'changed' | 'removed' | 'added';
  before?: string;
  after?: string;
}

export interface BehaviorDiff {
  records: number;
  changes: RecordChange[];
  allowed: RecordChange[];
  unexpected: RecordChange[];
}

/** Split probe output into keyed records. Key = text before the first TAB; a line without a TAB is keyed by its line number. */
export function parseRecords(text: string): Map<string, string> {
  const out = new Map<string, string>();
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  lines.forEach((line, i) => {
    const tab = line.indexOf('\t');
    let key = tab >= 0 ? line.slice(0, tab) : `#${i + 1}`;
    const value = tab >= 0 ? line.slice(tab + 1) : line;
    // Duplicate keys keep every occurrence distinguishable instead of silently overwriting.
    if (out.has(key)) {
      let n = 2;
      while (out.has(`${key}#${n}`)) n++;
      key = `${key}#${n}`;
    }
    out.set(key, value);
  });
  return out;
}

/** Pure comparison of base and head probe output (unit tested). */
export function diffBehavior(baseText: string, headText: string, allowChanged: string[]): BehaviorDiff {
  const base = parseRecords(baseText);
  const head = parseRecords(headText);
  const allow = allowChanged.map((p) => globToRegExp(p));
  const changes: RecordChange[] = [];
  for (const [key, before] of base) {
    if (!head.has(key)) changes.push({ key, kind: 'removed', before });
    else if (head.get(key) !== before) changes.push({ key, kind: 'changed', before, after: head.get(key)! });
  }
  for (const [key, after] of head) if (!base.has(key)) changes.push({ key, kind: 'added', after });
  const isAllowed = (c: RecordChange): boolean => allow.some((r) => r.test(c.key));
  return {
    records: base.size,
    changes,
    allowed: changes.filter(isAllowed),
    unexpected: changes.filter((c) => !isAllowed(c)),
  };
}

const short = (s: string | undefined): string => (s === undefined ? '(absent)' : s.length > 120 ? `${s.slice(0, 117)}...` : s);
const describe = (c: RecordChange): string => `${c.key}: ${short(c.before)} -> ${short(c.after)}`;

/** Evidence stores a short excerpt of the probe output, not the whole (possibly multi-megabyte) stream. */
function trimmed(o: RunOutcome): RunOutcome {
  const cut = (p: string): string => (p.length > 4096 ? `${p.slice(0, 4096)}\n[... ${p.length - 4096} more characters, compared in full ...]` : p);
  return { ...o, stdout: { ...o.stdout, preview: cut(o.stdout.preview) }, stderr: { ...o.stderr, preview: cut(o.stderr.preview) } };
}

function probeDrift(ctx: CheckContext, baseSha: string, paths: string[]): { changed: string[]; missingAtBase: string[]; error?: string } {
  const changed: string[] = [];
  const missingAtBase: string[] = [];
  const norm = (b: Buffer): string => b.toString('utf8').replace(/\r\n/g, '\n');
  for (const p of paths) {
    const before = showFileAt(ctx.repoRoot, baseSha, p);
    if (!before) {
      missingAtBase.push(p);
      continue;
    }
    const f = safeRepoFile(ctx, p);
    if (f && 'error' in f) return { changed, missingAtBase, error: f.error };
    if (!f || norm(readFileSync(f.abs)) !== norm(before)) changed.push(p);
  }
  return { changed, missingAtBase };
}

function unlinkLink(p: string): void {
  try {
    if (!lstatSync(p).isSymbolicLink()) return;
  } catch {
    return;
  }
  try {
    unlinkSync(p);
  } catch {
    rmdirSync(p); // Windows junctions
  }
}

export const behaviorAdapter: CheckAdapter<BehaviorCheck> = {
  type: 'behavior-diff',
  assertion:
    'The approved probe (unchanged since the base commit) prints the same records on a clean snapshot of the base commit and on the current subject, except for records whose keys the policy lists in allowChanged; the probe output is deterministic across two runs on the current subject.',
  limitations: [
    'Only the inputs the probe exercises are compared. Behaviour outside the probe is not checked.',
    'The base snapshot has no installed dependencies unless linkPaths links them from the working tree (shared, not isolated).',
    'Equality is decided on the full output hash; the per-record report is built from the captured (redacted) output.',
  ],
  async run(check, ctx) {
    const o = check.options;
    if (!ctx.baseSha) return { status: 'UNVERIFIED', summary: 'No base commit recorded.', findings: [{ code: 'F-SCOPE-NO-BASE', severity: 'high', category: 'human-review', message: 'No base commit.' }] };
    const drift = probeDrift(ctx, ctx.baseSha, o.probePaths);
    if (drift.error) return { status: 'ERROR', summary: drift.error, findings: [{ code: 'F-PATH-ESCAPE', severity: 'high', category: 'security-policy', message: drift.error, blocking: true }] };
    if (drift.missingAtBase.length) {
      return {
        status: 'ERROR',
        summary: `Probe file(s) not committed at the base commit: ${drift.missingAtBase.join(', ')}.`,
        findings: [{ code: 'F-BEHAVIOR-PROBE-MISSING', severity: 'medium', category: 'environment', message: 'Commit the probe before the task starts, so the same probe runs on base and head.', subjects: drift.missingAtBase }],
      };
    }
    if (drift.changed.length) {
      return {
        status: 'FAILED',
        summary: `Probe changed since the base commit: ${drift.changed.join(', ')}. A changed probe cannot show unchanged behaviour.`,
        findings: [{ code: 'F-BEHAVIOR-PROBE-CHANGED', severity: 'high', category: 'human-review', message: 'The behaviour probe was modified or deleted after the base commit.', subjects: drift.changed, blocking: true }],
      };
    }

    const captureCtx: CheckContext = { ...ctx, policy: { ...ctx.policy, storage: { ...ctx.policy.storage, maxLogBytesPerStream: o.maxOutputBytes } } };
    const tmp = join(ctx.runDir, 'tmp', check.id);
    const snap = join(tmp, 'base');
    const links: string[] = [];
    try {
      const snapErr = extractBaseSnapshot(ctx, ctx.baseSha, tmp, snap, o.maxSnapshotBytes);
      if (snapErr) return snapErr;
      for (const p of o.linkPaths) {
        const src = safeRepoFile(ctx, p);
        if (!src) return { status: 'ERROR', summary: `linkPaths entry ${p} does not exist in the working tree.`, findings: [{ code: 'F-BEHAVIOR-LINK', severity: 'medium', category: 'environment', message: `Missing ${p}.` }] };
        if ('error' in src) return { status: 'ERROR', summary: src.error, findings: [{ code: 'F-PATH-ESCAPE', severity: 'high', category: 'security-policy', message: src.error, blocking: true }] };
        const dest = join(snap, p);
        if (existsSync(dest)) continue; // committed content wins over a link
        mkdirSync(dirname(dest), { recursive: true });
        symlinkSync(src.abs, dest, process.platform === 'win32' ? 'junction' : 'dir');
        links.push(dest);
      }

      const baseOut = await execute(check.exec, { ...captureCtx, repoRoot: snap }, join(snap, check.exec.cwd));
      const evBase = recordExecution(ctx, check.id, trimmed(baseOut), 'probe on base');
      const bp = outcomeProblem(baseOut, check.id);
      if (bp) return { ...bp, evidenceIds: [evBase] };
      const headOut = await execute(check.exec, captureCtx);
      const evHead = recordExecution(ctx, check.id, trimmed(headOut), 'probe on head');
      const hp = outcomeProblem(headOut, check.id);
      if (hp) return { ...hp, evidenceIds: [evBase, evHead] };
      const headOut2 = await execute(check.exec, captureCtx);
      const evHead2 = recordExecution(ctx, check.id, trimmed(headOut2), 'probe on head (repeat)');
      const ids = [evBase, evHead, evHead2];
      const hp2 = outcomeProblem(headOut2, check.id);
      if (hp2) return { ...hp2, evidenceIds: ids };

      for (const [label, out] of [['base', baseOut], ['head', headOut]] as const) {
        if (out.exitCode !== check.exec.expectExitCode) {
          return {
            status: 'ERROR',
            summary: `Probe exited ${out.exitCode} on ${label} (expected ${check.exec.expectExitCode}); behaviour cannot be compared.`,
            evidenceIds: ids,
            findings: [{ code: 'F-BEHAVIOR-PROBE-EXIT', severity: 'medium', category: label === 'head' ? 'repairable' : 'environment', message: `Probe exited ${out.exitCode} on ${label}.` }],
          };
        }
        if (out.stdout.truncated) {
          return {
            status: 'ERROR',
            summary: `Probe output on ${label} is ${out.stdout.bytes} bytes (> maxOutputBytes ${o.maxOutputBytes}); not compared.`,
            evidenceIds: ids,
            findings: [{ code: 'F-BEHAVIOR-OUTPUT-OVERSIZED', severity: 'medium', category: 'environment', message: 'Raise maxOutputBytes or reduce the probe.' }],
          };
        }
      }
      if (headOut.stdout.sha256 !== headOut2.stdout.sha256) {
        return {
          status: 'ERROR',
          summary: 'Probe output differs between two runs on the same subject; it is not deterministic, so a difference from base would prove nothing.',
          evidenceIds: ids,
          findings: [{ code: 'F-BEHAVIOR-NONDETERMINISTIC', severity: 'medium', category: 'environment', message: 'Make the probe deterministic (fixed inputs, no time or randomness).' }],
        };
      }

      if (baseOut.stdout.sha256 === headOut.stdout.sha256) {
        const n = parseRecords(headOut.stdout.preview).size;
        ids.push(ctx.evidence.add(check.id, 'observed_execution', `Behaviour: ${n} records identical on base and head`, { data: { records: n, changed: 0, allowed: 0, unexpected: 0, baseSha256: baseOut.stdout.sha256, headSha256: headOut.stdout.sha256 } }));
        return { status: 'VERIFIED', summary: `${n} probe records identical on base and head.`, evidenceIds: ids };
      }

      const d = diffBehavior(baseOut.stdout.preview, headOut.stdout.preview, o.allowChanged);
      ids.push(
        ctx.evidence.add(check.id, 'observed_execution', `Behaviour: ${d.changes.length} of ${d.records} records differ (${d.allowed.length} allowed, ${d.unexpected.length} unexpected)`, {
          data: {
            records: d.records,
            changed: d.changes.length,
            allowed: d.allowed.length,
            unexpected: d.unexpected.length,
            baseSha256: baseOut.stdout.sha256,
            headSha256: headOut.stdout.sha256,
            unexpectedSample: d.unexpected.slice(0, 50),
            allowedSample: d.allowed.slice(0, 20),
          },
        }),
      );
      if (d.changes.length === 0) {
        return {
          status: 'UNVERIFIED',
          summary: 'Output hashes differ but no record differs in the captured text (difference hidden by redaction or control characters).',
          evidenceIds: ids,
          findings: [{ code: 'F-BEHAVIOR-UNEXPLAINED', severity: 'medium', category: 'human-review', message: 'Compare the probe output by hand.' }],
        };
      }
      if (d.unexpected.length === 0) {
        return { status: 'VERIFIED', summary: `${d.allowed.length} of ${d.records} records changed, all covered by allowChanged.`, evidenceIds: ids };
      }
      const finding: Finding = {
        code: 'F-BEHAVIOR-CHANGED',
        severity: 'high',
        category: 'human-review',
        message: `${d.unexpected.length} of ${d.records} probe records changed that the policy does not allow to change${d.allowed.length ? ` (${d.allowed.length} more changed as allowed)` : ''}. Confirm the change is intended, or list the keys in allowChanged.`,
        subjects: d.unexpected.slice(0, 20).map(describe),
      };
      return {
        status: o.onChange === 'fail' ? 'FAILED' : 'UNVERIFIED',
        summary: `${d.unexpected.length} unexpected behaviour change(s) in ${d.records} probe records.`,
        evidenceIds: ids,
        findings: [finding],
      };
    } finally {
      // Remove the links themselves first so a recursive delete can never reach the linked working-tree directories.
      for (const l of links) unlinkLink(l);
      rmSync(tmp, { recursive: true, force: true });
    }
  },
};
