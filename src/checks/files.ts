import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { join, relative, isAbsolute } from 'node:path';
import type { CheckAdapter, CheckContext } from './context.js';
import type { CheckConfig } from '../policy/schema.js';
import type { Finding } from '../core/types.js';
import { sha256 } from '../core/hash.js';

type JsonParity = Extract<CheckConfig, { type: 'json-key-parity' }>;
type FileExists = Extract<CheckConfig, { type: 'file-exists' }>;
type FileHash = Extract<CheckConfig, { type: 'file-hash' }>;
type Manual = Extract<CheckConfig, { type: 'manual' }>;

/** Resolve a repo-relative path and refuse symlink/junction escapes. Returns null if missing. */
export function safeRepoFile(ctx: CheckContext, rel: string): { abs: string } | { error: string } | null {
  const abs = join(ctx.repoRoot, rel);
  if (!existsSync(abs)) return null;
  const real = realpathSync(abs);
  const r = relative(realpathSync(ctx.repoRoot), real);
  if (r.startsWith('..') || isAbsolute(r)) return { error: `${rel} resolves outside the repository` };
  return { abs: real };
}

/** Flatten nested JSON object keys into dotted paths (arrays are leaves). */
export function flattenKeys(value: unknown, prefix = '', out = new Set<string>(), depth = 0): Set<string> {
  if (depth > 64) throw new Error('JSON nesting too deep');
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const key = prefix ? `${prefix}.${k}` : k;
      if (v && typeof v === 'object' && !Array.isArray(v)) flattenKeys(v, key, out, depth + 1);
      else out.add(key);
    }
  }
  return out;
}

export const jsonParityAdapter: CheckAdapter<JsonParity> = {
  type: 'json-key-parity',
  assertion: 'Both JSON files parse, and their flattened key sets are identical except for keys listed in allowedMissing (set comparison, not counts).',
  limitations: ['Does not check translation quality, placeholders, or keys built dynamically at runtime.'],
  async run(check, ctx) {
    const o = check.options;
    const findings: Finding[] = [];
    const sets: Set<string>[] = [];
    for (const side of [o.left, o.right]) {
      const f = safeRepoFile(ctx, side);
      if (!f) return { status: 'FAILED', summary: `${side} does not exist.`, findings: [{ code: 'F-JSON-MISSING-FILE', severity: 'high', category: 'repairable', message: `${side} not found.`, subjects: [side] }] };
      if ('error' in f) return { status: 'ERROR', summary: f.error, findings: [{ code: 'F-PATH-ESCAPE', severity: 'high', category: 'security-policy', message: f.error, blocking: true }] };
      if (lstatSync(f.abs).size > o.maxBytes) return { status: 'ERROR', summary: `${side} exceeds ${o.maxBytes} bytes.`, findings: [{ code: 'F-JSON-OVERSIZED', severity: 'medium', category: 'environment', message: 'File too large.' }] };
      try {
        sets.push(flattenKeys(JSON.parse(readFileSync(f.abs, 'utf8').replace(/^﻿/, ''))));
      } catch (e) {
        return { status: 'FAILED', summary: `${side} is not valid JSON.`, findings: [{ code: 'F-JSON-INVALID', severity: 'high', category: 'repairable', message: `${side}: ${(e as Error).message}`, subjects: [side] }] };
      }
    }
    const [l, r] = sets as [Set<string>, Set<string>];
    const allowed = new Set(o.allowedMissing);
    const missingRight = [...l].filter((k) => !r.has(k) && !allowed.has(k)).sort();
    const missingLeft = [...r].filter((k) => !l.has(k) && !allowed.has(k)).sort();
    const evidenceId = ctx.evidence.add(check.id, 'observed_artifact', `${o.left}: ${l.size} keys, ${o.right}: ${r.size} keys`, {
      data: { left: o.left, right: o.right, leftKeys: l.size, rightKeys: r.size, missingInRight: missingRight.slice(0, 500), missingInLeft: missingLeft.slice(0, 500) },
    });
    if (missingRight.length) findings.push({ code: 'F-I18N-MISSING-KEYS', severity: 'medium', category: 'repairable', message: `${missingRight.length} key(s) in ${o.left} missing from ${o.right}.`, subjects: missingRight.slice(0, 30) });
    if (missingLeft.length) findings.push({ code: 'F-I18N-MISSING-KEYS', severity: 'medium', category: 'repairable', message: `${missingLeft.length} key(s) in ${o.right} missing from ${o.left}.`, subjects: missingLeft.slice(0, 30) });
    const ok = findings.length === 0;
    return {
      status: ok ? 'VERIFIED' : 'FAILED',
      summary: ok ? `Key sets match (${l.size} keys).` : `Key sets differ (${missingRight.length} missing right, ${missingLeft.length} missing left; counts ${l.size}/${r.size}).`,
      findings,
      evidenceIds: [evidenceId],
    };
  },
};

export const fileExistsAdapter: CheckAdapter<FileExists> = {
  type: 'file-exists',
  assertion: 'Each listed path exists inside the repository as a regular file or directory.',
  limitations: ['Existence of a file does not mean the feature it represents is implemented.'],
  async run(check, ctx) {
    const missing: string[] = [];
    for (const p of check.options.paths) {
      const f = safeRepoFile(ctx, p);
      if (!f) missing.push(p);
      else if ('error' in f) return { status: 'ERROR', summary: f.error, findings: [{ code: 'F-PATH-ESCAPE', severity: 'high', category: 'security-policy', message: f.error, blocking: true }] };
    }
    const id = ctx.evidence.add(check.id, 'observed_artifact', `${check.options.paths.length - missing.length}/${check.options.paths.length} paths present`, { data: { missing } });
    return missing.length
      ? { status: 'FAILED', summary: `${missing.length} path(s) missing.`, evidenceIds: [id], findings: [{ code: 'F-FILE-MISSING', severity: 'medium', category: 'repairable', message: 'Required paths are missing.', subjects: missing }] }
      : { status: 'VERIFIED', summary: `All ${check.options.paths.length} path(s) present.`, evidenceIds: [id] };
  },
};

export const fileHashAdapter: CheckAdapter<FileHash> = {
  type: 'file-hash',
  assertion: 'Each listed file exists and its SHA-256 equals the approved digest.',
  limitations: ['A digest match shows content identity, not authenticity or provenance.'],
  async run(check, ctx) {
    const mismatched: string[] = [];
    const rows: Array<{ path: string; expected: string; actual: string | null }> = [];
    for (const { path, sha256: expected } of check.options.files) {
      const f = safeRepoFile(ctx, path);
      if (f && 'error' in f) return { status: 'ERROR', summary: f.error, findings: [{ code: 'F-PATH-ESCAPE', severity: 'high', category: 'security-policy', message: f.error, blocking: true }] };
      const actual = f ? sha256(readFileSync(f.abs)) : null;
      rows.push({ path, expected, actual });
      if (actual !== expected) mismatched.push(path);
    }
    const id = ctx.evidence.add(check.id, 'observed_artifact', `${rows.length - mismatched.length}/${rows.length} digests match`, { data: { files: rows } });
    return mismatched.length
      ? { status: 'FAILED', summary: `${mismatched.length} file(s) differ from the approved digest.`, evidenceIds: [id], findings: [{ code: 'F-FILE-HASH-MISMATCH', severity: 'high', category: 'human-review', message: 'File content differs from approved digest.', subjects: mismatched }] }
      : { status: 'VERIFIED', summary: `All ${rows.length} digest(s) match.`, evidenceIds: [id] };
  },
};

export const manualAdapter: CheckAdapter<Manual> = {
  type: 'manual',
  assertion: 'Requires a human reviewer; AgentLens never marks this VERIFIED automatically.',
  limitations: ['Manual checks remain UNVERIFIED until a human records a decision (waiver/acceptance is not evidence).'],
  async run(check) {
    return { status: 'UNVERIFIED', summary: check.options.instructions || 'Manual review required.', findings: [{ code: 'F-MANUAL-REVIEW', severity: 'info', category: 'human-review', message: `Manual check '${check.id}' needs a human decision.` }] };
  },
};
