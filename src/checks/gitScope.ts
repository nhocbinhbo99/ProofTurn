import type { CheckAdapter } from './context.js';
import type { CheckConfig } from '../policy/schema.js';
import { changesSince } from '../git/snapshot.js';
import { evaluateScope } from '../git/scope.js';

type GitScopeCheck = Extract<CheckConfig, { type: 'git-scope' }>;

export const gitScopeAdapter: CheckAdapter<GitScopeCheck> = {
  type: 'git-scope',
  assertion:
    'Every path changed since the task base commit (committed, staged, unstaged, untracked, both sides of renames, deletions) matches scope.allow and no scope.deny rule; verification files are untouched.',
  limitations: [
    'Ignored files (.gitignore) are not inspected unless they are tracked.',
    'Submodule contents are not inspected.',
    'Changes made by a human in the same worktree are indistinguishable from agent changes unless recorded in the dirty baseline.',
  ],
  async run(_check, ctx) {
    if (!ctx.baseSha) {
      return {
        status: 'UNVERIFIED',
        summary: 'No base commit recorded (start a task or pass --base); scope cannot be evaluated against the right baseline.',
        findings: [{ code: 'F-SCOPE-NO-BASE', severity: 'high', category: 'human-review', message: 'No trusted base commit; a diff against the wrong base is never VERIFIED.' }],
      };
    }
    const changes = changesSince(ctx.repoRoot, ctx.baseSha, ctx.policy.scope.includeUntracked);
    const ev = evaluateScope(ctx.repoRoot, changes, ctx.policy.scope, ctx.baseline);
    const evidenceId = ctx.evidence.add(_check.id, 'observed_git', `${ev.counts.changed} changed path(s) vs ${ctx.baseSha.slice(0, 12)}`, {
      data: {
        baseSha: ctx.baseSha,
        counts: ev.counts,
        changes: ev.changes.slice(0, 2000).map((c) => ({ status: c.status, path: c.path, oldPath: c.oldPath, kind: c.kind, untracked: c.untracked, verdict: c.verdict, rule: c.rule })),
        truncated: ev.changes.length > 2000,
      },
    });
    const c = ev.counts;
    const summary =
      ev.status === 'VERIFIED'
        ? `${c.allowed} changed path(s) inside scope${c.generated ? `, ${c.generated} generated` : ''}${c.preExisting ? `, ${c.preExisting} pre-existing` : ''}.`
        : ev.status === 'FAILED'
          ? `${c.denied} denied and ${c.outside} out-of-scope path(s) of ${c.changed} changed.`
          : 'Scope contains unsupported change kinds.';
    const out = { status: ev.status, summary, findings: ev.findings, evidenceIds: [evidenceId] };
    if (c.changed === 0) {
      return { ...out, summary: 'No changes since the base commit.', limitations: ['An empty change set satisfies scope but does not show that any work was done.'] };
    }
    return out;
  },
};
