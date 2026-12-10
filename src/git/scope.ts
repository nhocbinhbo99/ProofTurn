import { realpathSync, lstatSync } from 'node:fs';
import { join, relative, isAbsolute, dirname, resolve } from 'node:path';
import { readlinkSync } from 'node:fs';
import type { Finding, CheckStatus } from '../core/types.js';
import { GlobSet, normalizeRel } from './glob.js';
import { hashWorkingFile, type Change } from './snapshot.js';

export interface ScopeConfig {
  allow: string[];
  deny: string[];
  generatedPaths: string[];
  caseSensitive: 'auto' | 'true' | 'false';
}

export interface BaselineEntry {
  path: string;
  hash: string;
}

export interface ScopeEvaluation {
  status: CheckStatus;
  findings: Finding[];
  counts: { changed: number; allowed: number; denied: number; outside: number; generated: number; preExisting: number };
  changes: Array<Change & { verdict: 'allowed' | 'denied' | 'outside' | 'generated' | 'pre-existing'; rule?: string }>;
}

export function isCaseInsensitive(cfg: ScopeConfig): boolean {
  if (cfg.caseSensitive === 'true') return false;
  if (cfg.caseSensitive === 'false') return true;
  return process.platform === 'win32' || process.platform === 'darwin';
}

const PROTECTED = ['.agentlens/**', '.git/**'];

export function evaluateScope(root: string, changes: Change[], cfg: ScopeConfig, baseline: BaselineEntry[] = []): ScopeEvaluation {
  const ci = isCaseInsensitive(cfg);
  const allow = new GlobSet(cfg.allow, ci);
  const deny = new GlobSet(cfg.deny, ci);
  const generated = new GlobSet(cfg.generatedPaths, ci);
  const protectedSet = new GlobSet(PROTECTED, ci);
  const baselineMap = new Map(baseline.map((b) => [ci ? b.path.toLowerCase() : b.path, b.hash]));
  const findings: Finding[] = [];
  const out: ScopeEvaluation['changes'] = [];
  const counts = { changed: 0, allowed: 0, denied: 0, outside: 0, generated: 0, preExisting: 0 };
  let unsupported = false;

  const denied: string[] = [];
  const outside: string[] = [];
  const policyFiles: string[] = [];

  for (const ch of changes) {
    counts.changed++;
    const paths = [ch.path, ...(ch.oldPath ? [ch.oldPath] : [])].map(normalizeRel);
    const key = ci ? ch.path.toLowerCase() : ch.path;
    if (baselineMap.has(key)) {
      const nowHash = hashWorkingFile(root, ch.path);
      if (nowHash === baselineMap.get(key)) {
        counts.preExisting++;
        out.push({ ...ch, verdict: 'pre-existing' });
        continue;
      }
      findings.push({
        code: 'F-SCOPE-ATTRIBUTION',
        severity: 'medium',
        category: 'human-review',
        message: `${ch.path} was already modified in the recorded dirty baseline and changed again; changes cannot be attributed to one author.`,
        subjects: [ch.path],
      });
    }
    if (paths.every((p) => generated.matches(p)) && !paths.some((p) => protectedSet.matches(p))) {
      counts.generated++;
      out.push({ ...ch, verdict: 'generated', rule: generated.firstMatch(ch.path) });
      continue;
    }
    const prot = paths.find((p) => protectedSet.matches(p));
    if (prot) policyFiles.push(prot);
    const deniedPath = paths.find((p) => deny.matches(p));
    if (deniedPath || prot) {
      counts.denied++;
      denied.push(...paths);
      out.push({ ...ch, verdict: 'denied', rule: deniedPath ? deny.firstMatch(deniedPath) : '(built-in protected path)' });
      continue;
    }
    const notAllowed = paths.filter((p) => !allow.matches(p));
    if (notAllowed.length > 0) {
      counts.outside++;
      outside.push(...notAllowed);
      out.push({ ...ch, verdict: 'outside' });
      continue;
    }
    counts.allowed++;
    out.push({ ...ch, verdict: 'allowed', rule: allow.firstMatch(ch.path) });

    if (ch.kind === 'submodule') {
      unsupported = true;
      findings.push({
        code: 'F-SCOPE-SUBMODULE',
        severity: 'medium',
        category: 'human-review',
        message: `Submodule change at ${ch.path} is not inspected; contents are unverified.`,
        subjects: [ch.path],
      });
    }
    if (ch.status !== 'D' && ch.kind !== 'symlink' && pathEscapes(root, ch.path)) {
      findings.push({
        code: 'F-SCOPE-SYMLINK-ESCAPE',
        severity: 'high',
        category: 'security-policy',
        message: `${ch.path} is reached through a symlink/junction that leads outside the repository.`,
        subjects: [ch.path],
        blocking: true,
      });
      denied.push(ch.path);
    }
    if (ch.kind === 'symlink' && ch.status !== 'D') {
      const escape = symlinkEscapes(root, ch.path);
      if (escape) {
        findings.push({
          code: 'F-SCOPE-SYMLINK-ESCAPE',
          severity: 'high',
          category: 'security-policy',
          message: `Symlink ${ch.path} points outside the repository.`,
          subjects: [ch.path],
          blocking: true,
        });
        denied.push(ch.path);
      }
    }
  }

  if (policyFiles.length) {
    findings.push({
      code: 'F-SCOPE-POLICY-FILE',
      severity: 'critical',
      category: 'security-policy',
      message: 'Verification policy/task files or Git metadata were modified. A human must review; approval is invalidated by any policy change.',
      subjects: [...new Set(policyFiles)],
      blocking: true,
    });
  }
  const userDenied = [...new Set(denied)].filter((p) => !policyFiles.includes(p));
  if (userDenied.length) {
    findings.push({
      code: 'F-SCOPE-DENIED',
      severity: 'high',
      category: 'human-review',
      message: `${userDenied.length} changed path(s) match a deny rule.`,
      subjects: userDenied.slice(0, 200),
      blocking: true,
    });
  }
  if (outside.length) {
    findings.push({
      code: 'F-SCOPE-OUTSIDE',
      severity: 'high',
      category: 'human-review',
      message: `${new Set(outside).size} changed path(s) are outside the allowed scope.`,
      subjects: [...new Set(outside)].slice(0, 200),
    });
  }
  const failed = denied.length > 0 || outside.length > 0 || policyFiles.length > 0;
  const status: CheckStatus = failed ? 'FAILED' : unsupported ? 'UNVERIFIED' : 'VERIFIED';
  return { status, findings, counts, changes: out };
}

/** True when a (non-symlink) path's real location is outside the repository, e.g. under a junction. */
function pathEscapes(root: string, rel: string): boolean {
  try {
    const real = realpathSync(join(root, rel));
    const r = relative(realpathSync(root), real);
    return r.startsWith('..') || isAbsolute(r);
  } catch {
    return false;
  }
}

function symlinkEscapes(root: string, rel: string): boolean {
  const abs = join(root, rel);
  try {
    if (!lstatSync(abs).isSymbolicLink()) return false;
    const target = readlinkSync(abs);
    const resolved = isAbsolute(target) ? target : resolve(dirname(abs), target);
    let real = resolved;
    try {
      real = realpathSync(resolved);
    } catch {
      /* dangling: judge by lexical path */
    }
    const r = relative(realpathSync(root), real);
    return r.startsWith('..') || isAbsolute(r);
  } catch {
    return false;
  }
}
