import { join } from 'node:path';
import { fingerprint } from '../core/hash.js';
import { ENGINE_VERSION } from '../core/types.js';
import { resolveExecutable } from '../runner/resolve.js';
import type { RepoStore } from '../evidence/store.js';
import type { Policy } from './schema.js';

export interface EffectiveCommand {
  checkId: string;
  type: string;
  file: string;
  resolvedPath: string | null;
  launch: string | null;
  insideRepo: boolean;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  timeoutMs: number;
  risk: string;
}

export interface ApprovalRecord {
  schemaVersion: 1;
  fingerprint: string;
  approvedAt: string;
  approvedBy: string;
  method: 'interactive' | 'reviewed-hash' | 'pinned-policy-hash';
  engineVersion: string;
  commands: EffectiveCommand[];
}

export function effectiveCommands(policy: Policy, repoRoot: string): EffectiveCommand[] {
  const out: EffectiveCommand[] = [];
  for (const c of policy.checks) {
    if (c.type !== 'command' && c.type !== 'regression-proof' && c.type !== 'behavior-diff') continue;
    const cwd = join(repoRoot, c.exec.cwd);
    const r = resolveExecutable(c.exec.file, cwd, repoRoot);
    out.push({
      checkId: c.id,
      type: c.type,
      file: c.exec.file,
      resolvedPath: r?.path ?? null,
      launch: r?.launch ?? null,
      insideRepo: r?.insideRepo ?? false,
      args: c.exec.args,
      cwd: c.exec.cwd,
      env: c.exec.env,
      timeoutMs: c.exec.timeoutMs,
      risk: c.exec.risk,
    });
  }
  return out;
}

/** Fingerprint that a human approves: policy + engine version + resolved executables. */
export function approvalFingerprint(policy: Policy, repoRoot: string): { fingerprint: string; commands: EffectiveCommand[] } {
  const commands = effectiveCommands(policy, repoRoot);
  const fp = fingerprint({
    kind: 'proofturn-policy-approval',
    engineVersion: ENGINE_VERSION,
    policy,
    executables: commands.map((c) => ({ id: c.checkId, path: c.resolvedPath, launch: c.launch })),
  });
  return { fingerprint: fp, commands };
}

/**
 * Machine-independent hash of the policy and engine version (no resolved paths). Used to pin a reviewed
 * policy in a CI workflow file, where executables resolve differently than on the developer machine.
 */
export function portablePolicyHash(policy: Policy): string {
  return fingerprint({ kind: 'proofturn-policy-pin', engineVersion: ENGINE_VERSION, policy });
}

export type ApprovalState = { state: 'approved'; record: ApprovalRecord } | { state: 'unapproved' } | { state: 'changed'; record: ApprovalRecord };

export function approvalState(store: RepoStore, currentFingerprint: string): ApprovalState {
  const rec = store.read<ApprovalRecord>('approval.json');
  if (!rec) return { state: 'unapproved' };
  if (rec.fingerprint !== currentFingerprint) return { state: 'changed', record: rec };
  return { state: 'approved', record: rec };
}

export function saveApproval(store: RepoStore, rec: ApprovalRecord): void {
  store.write(rec, 'approval.json');
  const histName = `approval-${rec.approvedAt.replace(/[:.]/g, '-')}.json`;
  store.write({ ...rec, event: 'approved' }, 'events', histName);
}

export function revokeApproval(store: RepoStore): boolean {
  const rec = store.read<ApprovalRecord>('approval.json');
  if (!rec) return false;
  store.remove('approval.json');
  store.write({ ...rec, event: 'revoked', revokedAt: new Date().toISOString() }, 'events', `revoke-${Date.now()}.json`);
  return true;
}
