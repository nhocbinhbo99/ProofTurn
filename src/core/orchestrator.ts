import { mkdirSync, statfsSync } from 'node:fs';
import { join } from 'node:path';
import { ProofTurnError, errorMessage } from './errors.js';
import { ENGINE_NAME, ENGINE_VERSION, type CheckResult, type Finding, type RunReport, type Subject } from './types.js';
import { computeVerdict, evaluateCriteria } from './verdict.js';
import { activeTask, getTask, listTasks, saveTask, transition, type TaskRecord } from './task.js';
import { findRepoRoot, repoIdentity } from '../git/git.js';
import { workingTreeState } from '../git/snapshot.js';
import { GlobSet } from '../git/glob.js';
import { isCaseInsensitive } from '../git/scope.js';
import { loadPolicy, type LoadedPolicy } from '../policy/load.js';
import { approvalFingerprint, approvalState } from '../policy/approval.js';
import { RepoStore, acquireLock } from '../evidence/store.js';
import { EvidenceWriter, toResult, type CheckContext } from '../checks/context.js';
import { adapterFor } from '../checks/registry.js';
import { applyRetention } from '../evidence/gc.js';
import type { CheckConfig } from '../policy/schema.js';

export interface VerifyOptions {
  cwd: string;
  profile?: string;
  taskId?: string;
  /** Explicit base for ad-hoc verification without a task (resolved SHA). */
  baseSha?: string;
  trigger?: RunReport['trigger'];
  signal?: AbortSignal;
  /** Overall time budget (ms) for all checks, e.g. the hook budget. */
  budgetMs?: number;
  /** Minimum free bytes required in the state directory before running checks. */
  minFreeBytes?: number;
}

export interface Workspace {
  root: string;
  repoId: string;
  store: RepoStore;
}

export function openWorkspace(cwd: string): Workspace {
  const root = findRepoRoot(cwd);
  const repoId = repoIdentity(root);
  return { root, repoId, store: new RepoStore(repoId) };
}

export function profileChecks(lp: LoadedPolicy, profile: string): CheckConfig[] {
  const prof = lp.policy.profiles[profile];
  if (!prof) throw new ProofTurnError('E_USAGE', `Unknown profile '${profile}'. Available: ${Object.keys(lp.policy.profiles).join(', ')}`);
  return prof.checks.map((id) => lp.policy.checks.find((c) => c.id === id)!);
}

export function defaultProfile(lp: LoadedPolicy): string {
  if (lp.policy.profiles.full) return 'full';
  return Object.keys(lp.policy.profiles)[0]!;
}

function freeBytes(dir: string): number | null {
  try {
    const s = statfsSync(dir);
    return Number(s.bavail) * Number(s.bsize);
  } catch {
    return null;
  }
}

export async function verify(opts: VerifyOptions): Promise<{ report: RunReport; ws: Workspace; task: TaskRecord | null }> {
  const ws = openWorkspace(opts.cwd);
  const { root, repoId, store } = ws;
  const lp = loadPolicy(root);
  const policy = lp.policy;
  const { fingerprint: fp } = approvalFingerprint(policy, root);
  const appr = approvalState(store, fp);
  const task = opts.taskId ? getTask(store, opts.taskId) : activeTask(store);
  if (task && (task.state === 'Cancelled' || task.state === 'Closed')) {
    throw new ProofTurnError('E_TASK_NOT_FOUND', `Task ${task.taskId} is ${task.state}; start a new task.`);
  }
  const profile = opts.profile ?? defaultProfile(lp);
  const checks = profileChecks(lp, profile);
  const requiredAll = policy.checks.filter((c) => c.required).map((c) => c.id);
  const profileCoversAllRequired = requiredAll.every((id) => checks.some((c) => c.id === id));

  const free = freeBytes(store.dir);
  const minFree = opts.minFreeBytes ?? 50 * 1024 * 1024;
  if (free !== null && free < minFree) {
    throw new ProofTurnError('E_STORE', `Only ${Math.round(free / 1048576)} MiB free in ${store.dir}; refusing to run checks that could not persist evidence.`, 'Free disk space or run `proofturn gc --apply`.');
  }

  const lock = acquireLock(store, `verify:${profile}`);
  try {
    const runId = store.newRunId();
    const runDir = store.runDir(runId);
    const reportDir = join(runDir, 'reports');
    mkdirSync(join(runDir, 'evidence'), { recursive: true, mode: 0o700 });
    mkdirSync(reportDir, { recursive: true, mode: 0o700 });

    const startedAt = new Date();
    const t0 = performance.now();
    const generated = new GlobSet(policy.scope.generatedPaths, isCaseInsensitive(policy.scope));
    const isGenerated = (p: string): boolean => generated.matches(p);
    const before = workingTreeState(root, isGenerated);
    const baseSha = task?.baseSha ?? opts.baseSha ?? null;
    const subject: Subject = { repoId, baseSha, headSha: before.headSha, branch: before.branch, workingTreeHash: before.fingerprint, dirty: before.dirty };
    const evidence = new EvidenceWriter(runId, runDir, () => before.fingerprint);
    const findings: Finding[] = [];
    const results: CheckResult[] = [];
    const ctrl = new AbortController();
    const onAbort = (): void => ctrl.abort();
    opts.signal?.addEventListener('abort', onAbort, { once: true });
    const deadline = Date.now() + (opts.budgetMs ?? 24 * 3600 * 1000);

    const approval: RunReport['policyApproval'] = appr.state;
    if (appr.state !== 'approved') {
      findings.push({
        code: appr.state === 'changed' ? 'F-POLICY-CHANGED' : 'F-POLICY-UNAPPROVED',
        severity: 'high',
        category: 'security-policy',
        message:
          appr.state === 'changed'
            ? 'Policy (or a resolved executable) changed since it was approved. Run `proofturn policy approve` after reviewing the diff.'
            : 'Policy has not been approved by a human. Run `proofturn policy approve`.',
      });
    }
    if (task && task.policyFingerprint !== fp && appr.state === 'approved') {
      findings.push({ code: 'F-TASK-POLICY-DRIFT', severity: 'medium', category: 'human-review', message: 'The approved policy differs from the one pinned when the task started (re-approved mid-task).' });
    }
    if (task?.dirtyBaseline) {
      findings.push({ code: 'F-BASELINE-DIRTY', severity: 'low', category: 'human-review', message: `Task started on a dirty tree with ${task.baseline.length} recorded pre-existing change(s).` });
    }

    const ctx: CheckContext = {
      repoRoot: root,
      policy,
      runId,
      runDir,
      reportDir,
      baseSha,
      baseline: task?.baseline ?? [],
      subjectFingerprint: before.fingerprint,
      signal: ctrl.signal,
      deadline,
      evidence,
    };

    for (const check of checks) {
      const adapter = adapterFor(check);
      if (appr.state !== 'approved') {
        results.push(toResult(check, adapter, { status: 'NOT_RUN', summary: 'Not run: policy is not approved.' }, 0));
        continue;
      }
      if (ctrl.signal.aborted) {
        results.push(toResult(check, adapter, { status: 'NOT_RUN', summary: 'Not run: verification cancelled.' }, 0));
        continue;
      }
      if (Date.now() >= deadline) {
        results.push(
          toResult(check, adapter, { status: 'NOT_RUN', summary: 'Not run: time budget exhausted.', findings: [{ code: 'F-BUDGET-EXHAUSTED', severity: 'medium', category: 'environment', message: 'Time budget exhausted before this check.' }] }, 0),
        );
        continue;
      }
      const c0 = performance.now();
      try {
        const out = await adapter.run(check, ctx);
        results.push(toResult(check, adapter, out, Math.round(performance.now() - c0)));
      } catch (e) {
        results.push(
          toResult(
            check,
            adapter,
            { status: 'ERROR', summary: `Check crashed: ${errorMessage(e)}`, findings: [{ code: 'F-CHECK-CRASH', severity: 'medium', category: 'environment', message: errorMessage(e).slice(0, 500) }] },
            Math.round(performance.now() - c0),
          ),
        );
      }
    }
    opts.signal?.removeEventListener('abort', onAbort);

    const after = workingTreeState(root, isGenerated);
    const subjectStable = after.fingerprint === before.fingerprint;
    if (!subjectStable) {
      const changed = diffEntries(before.entries, after.entries);
      findings.push({
        code: 'F-SUBJECT-CHANGED',
        severity: 'high',
        category: 'human-review',
        message: 'The working tree changed while checks were running; results describe neither state reliably.',
        subjects: changed.slice(0, 50),
      });
    }
    for (const r of results) findings.push(...r.findings);
    const criteria = task ? evaluateCriteria(task.criteria, results, task.waivers) : [];
    const { verdict, reason } = computeVerdict({ hasTask: !!task, approval, subjectStable, checks: results, criteria, findings, cancelled: ctrl.signal.aborted });

    const limitations = [
      'ProofTurn and the coding agent usually run as the same OS user: evidence files can be forged by a same-user process. Use trusted CI for adversarial settings.',
      'Approved commands execute project code with your privileges; this is not a sandbox.',
      'Content hashes detect corruption/inconsistency, not tampering.',
      ...(profileCoversAllRequired ? [] : [`Profile '${profile}' does not include every required check; it cannot establish full task verification.`]),
    ];
    const report: RunReport = {
      schemaVersion: 1,
      runId,
      taskId: task?.taskId ?? null,
      taskTitle: task?.title ?? null,
      profile,
      profileCoversAllRequired,
      subject,
      subjectAfter: subjectStable ? null : { ...subject, headSha: after.headSha, branch: after.branch, workingTreeHash: after.fingerprint, dirty: after.dirty },
      subjectStable,
      policyHash: fp,
      taskHash: task?.taskHash ?? null,
      policyApproval: approval,
      startedAt: startedAt.toISOString(),
      finishedAt: new Date().toISOString(),
      durationMs: Math.round(performance.now() - t0),
      verdict,
      verdictReason: reason,
      checks: results,
      criteria,
      findings: dedupeFindings(findings),
      evidence: evidence.items,
      limitations,
      trigger: opts.trigger ?? { kind: 'cli' },
      engine: { name: ENGINE_NAME, version: ENGINE_VERSION },
      humanAcceptance: null,
    };
    store.write(report, 'runs', runId, 'report.json');

    if (task) {
      task.runs.push(runId);
      if (verdict === 'VERIFIED') transition(task, 'Verified', runId);
      else if (verdict === 'CANCELLED') transition(task, 'Active', `${runId} cancelled`);
      else if (task.state !== 'Active') transition(task, 'Active', runId);
      else task.history.push({ at: new Date().toISOString(), event: `verify ${verdict}`, detail: runId });
      saveTask(store, task);
    }
    applyRetention(store, policy.storage, listTasks(store));
    return { report, ws, task };
  } finally {
    lock.release();
  }
}

function diffEntries(a: Array<{ path: string; hash: string }>, b: Array<{ path: string; hash: string }>): string[] {
  const ma = new Map(a.map((e) => [e.path, e.hash]));
  const mb = new Map(b.map((e) => [e.path, e.hash]));
  const out = new Set<string>();
  for (const [p, h] of ma) if (mb.get(p) !== h) out.add(p);
  for (const [p, h] of mb) if (ma.get(p) !== h) out.add(p);
  return [...out].sort();
}

function dedupeFindings(fs: Finding[]): Finding[] {
  const seen = new Set<string>();
  return fs.filter((f) => {
    const k = `${f.code}|${f.checkId ?? ''}|${f.message}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}
