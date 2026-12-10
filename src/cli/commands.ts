import { existsSync, mkdirSync, readFileSync, writeFileSync, statfsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { stringify as yamlStringify } from 'yaml';
import { ProofTurnError } from '../core/errors.js';
import { ENGINE_VERSION, type RunReport } from '../core/types.js';
import { exitCodeFor, type Waiver } from '../core/verdict.js';
import { verify, openWorkspace, profileChecks, defaultProfile } from '../core/orchestrator.js';
import { activeTask, getTask, saveTask, setActive, transition, listTasks, type TaskRecord } from '../core/task.js';
import { loadPolicy, loadTaskFile, parseStrictYaml, validatePolicyObject, POLICY_REL, readInsideRoot } from '../policy/load.js';
import { approvalFingerprint, approvalState, saveApproval, revokeApproval, portablePolicyHash, type ApprovalRecord } from '../policy/approval.js';
import { resolveCommit, headSha, currentBranch } from '../git/git.js';
import { workingTreeState } from '../git/snapshot.js';
import { stateHome, assertSafeId, type RepoStore } from '../evidence/store.js';
import { planRetention, applyRetention } from '../evidence/gc.js';
import { renderTerminal } from '../reports/terminal.js';
import { renderMarkdown } from '../reports/markdown.js';
import { renderHtml } from '../reports/html.js';
import { packageRoot, prompt, type Out } from './io.js';
import { userInfo } from 'node:os';

export type Flags = Record<string, string | boolean | undefined>;

function str(f: Flags, k: string): string | undefined {
  const v = f[k];
  return typeof v === 'string' ? v : undefined;
}

// ---------------------------------------------------------------- init
export function cmdInit(out: Out, flags: Flags): number {
  const ws = openWorkspace(process.cwd());
  const template = str(flags, 'template') ?? 'generic';
  if (!['generic', 'node', 'laravel'].includes(template)) throw new ProofTurnError('E_USAGE', `Unknown template '${template}' (generic|node|laravel).`);
  const dir = join(ws.root, '.proofturn');
  const target = join(dir, 'policy.yml');
  if (existsSync(target) && !flags.force) {
    throw new ProofTurnError('E_USAGE', `${POLICY_REL} already exists.`, 'Edit it directly, or pass --force to overwrite (the old approval becomes invalid).');
  }
  const text = readFileSync(join(packageRoot(), 'policies', `${template}.yml`), 'utf8');
  const projectId = (ws.root.split(/[\\/]/).pop() ?? 'project').replace(/[^A-Za-z0-9_.-]/g, '-').replace(/^[^A-Za-z0-9]+/, '') || 'project';
  const policyText = text.replace(/^(\s*id: )my-[a-z-]+$/m, `$1${projectId.slice(0, 60)}`);
  const raw = parseStrictYaml(policyText, 'template');
  const { policy } = validatePolicyObject(raw);
  if (!policy) throw new ProofTurnError('E_INTERNAL', 'Bundled template failed validation.');
  const taskTemplate = {
    schemaVersion: 1,
    task: {
      id: 'task-001',
      title: 'Describe the change in one line',
      description: 'What the agent must do, and what it must not touch.',
      criteria: [
        { id: 'AC-01', description: 'Only files inside the approved scope are changed.', required: true, requires: ['scope'] },
        ...policy.checks
          .filter((c) => c.required && c.type === 'command')
          .slice(0, 1)
          .map((c) => ({ id: 'AC-02', description: `Approved check '${c.id}' passes on the final code.`, required: true, requires: [c.id] })),
        { id: 'AC-90', description: 'A human confirms the change matches the intent of the task.', required: false, kind: 'manual' },
      ],
    },
  };
  if (flags['dry-run']) {
    out.info(`Would write ${POLICY_REL} (template: ${template}) and .proofturn/task.example.yml.`);
    out.info(policyText);
    return 0;
  }
  mkdirSync(dir, { recursive: true });
  writeFileSync(target, policyText);
  const taskPath = join(dir, 'task.example.yml');
  if (!existsSync(taskPath)) writeFileSync(taskPath, '# Copy to a task file, edit, then: proofturn task start --file <file>\n' + yamlStringify(taskTemplate));
  out.info(`Created ${POLICY_REL} (template: ${template}) and .proofturn/task.example.yml.`);
  out.info('Nothing was executed and nothing is trusted yet. Next:');
  out.info('  1. Review and edit .proofturn/policy.yml (scope, commands).');
  out.info('  2. proofturn policy approve   — shows every effective command before you approve.');
  out.info('  3. proofturn task start --file .proofturn/task.example.yml');
  return 0;
}

// ---------------------------------------------------------------- doctor
export function cmdDoctor(out: Out): number {
  const checks: Array<{ name: string; ok: boolean | null; detail: string }> = [];
  const nodeMajor = Number(process.versions.node.split('.')[0]);
  checks.push({ name: 'node', ok: nodeMajor >= 20, detail: process.version });
  const g = spawnSync('git', ['--version'], { encoding: 'utf8', windowsHide: true });
  checks.push({ name: 'git', ok: g.status === 0, detail: (g.stdout ?? '').trim() || 'not found' });
  const home = stateHome();
  let free: number | null = null;
  try {
    mkdirSync(home, { recursive: true });
    const s = statfsSync(home);
    free = Number(s.bavail) * Number(s.bsize);
  } catch {
    /* ignore */
  }
  checks.push({ name: 'state-dir', ok: free === null ? null : free > 200 * 1024 * 1024, detail: `${home} (${free === null ? 'free space unknown' : `${Math.round(free / 1048576)} MiB free`})` });
  let repo: { root: string; repoId: string } | null = null;
  try {
    const ws = openWorkspace(process.cwd());
    repo = { root: ws.root, repoId: ws.repoId };
    checks.push({ name: 'repository', ok: true, detail: ws.root });
    try {
      const lp = loadPolicy(ws.root);
      const { fingerprint, commands } = approvalFingerprint(lp.policy, ws.root);
      const st = approvalState(ws.store, fingerprint);
      checks.push({ name: 'policy', ok: true, detail: `valid, ${lp.policy.checks.length} checks, profiles: ${Object.keys(lp.policy.profiles).join(', ')}` });
      checks.push({ name: 'approval', ok: st.state === 'approved', detail: st.state });
      for (const c of commands) {
        checks.push({ name: `exec:${c.checkId}`, ok: c.resolvedPath !== null && !c.insideRepo, detail: c.resolvedPath ? `${c.resolvedPath}${c.insideRepo ? ' (inside repo!)' : ''}` : `'${c.file}' not found on PATH` });
      }
      const t = activeTask(ws.store);
      checks.push({ name: 'active-task', ok: t ? true : null, detail: t ? `${t.taskId} (${t.state})` : 'none' });
    } catch (e) {
      checks.push({ name: 'policy', ok: false, detail: (e as Error).message.split('\n')[0] ?? '' });
    }
    for (const [p, file] of [
      ['claude-code', '.claude/settings.json'],
      ['codex', '.codex/hooks.json'],
      ['antigravity', '.agents/hooks.json'],
    ] as const) {
      const abs = join(ws.root, file);
      const has = existsSync(abs) && readFileSync(abs, 'utf8').includes('proofturn');
      checks.push({ name: `integration:${p}`, ok: has ? true : null, detail: has ? `${file} contains an ProofTurn hook (live behaviour not verified by doctor)` : 'not installed' });
    }
  } catch (e) {
    checks.push({ name: 'repository', ok: false, detail: (e as Error).message });
  }
  if (out.json) {
    out.data({ engineVersion: ENGINE_VERSION, platform: `${process.platform}-${process.arch}`, stateHome: home, repo, checks });
  } else {
    out.info(`ProofTurn ${ENGINE_VERSION} on ${process.platform}-${process.arch}`);
    for (const c of checks) out.info(`  ${c.ok === true ? '[ok]  ' : c.ok === false ? '[FAIL]' : '[--]  '} ${c.name.padEnd(24)} ${c.detail}`);
  }
  return checks.some((c) => c.ok === false) ? 1 : 0;
}

// ---------------------------------------------------------------- policy
export function cmdPolicyValidate(out: Out, flags: Flags): number {
  const ws = openWorkspace(process.cwd());
  const file = str(flags, 'file') ?? POLICY_REL;
  try {
    const raw = parseStrictYaml(readInsideRoot(ws.root, file, 1024 * 1024), file);
    const { policy, issues } = validatePolicyObject(raw);
    if (out.json) out.data({ valid: !!policy, issues });
    else if (policy) out.info(`${file}: valid (${policy.checks.length} checks, profiles: ${Object.keys(policy.profiles).join(', ')}).`);
    else {
      out.info(`${file}: invalid`);
      for (const i of issues) out.info(`  - ${i.path}: ${i.message}`);
    }
    return policy ? 0 : 1;
  } catch (e) {
    if (out.json) out.data({ valid: false, issues: [{ path: '(file)', message: (e as Error).message }] });
    else out.info((e as Error).message);
    return 1;
  }
}

function describeCommands(out: Out, commands: ReturnType<typeof approvalFingerprint>['commands']): void {
  if (!commands.length) {
    out.info('  (no commands: this policy only runs built-in read-only checks)');
    return;
  }
  for (const c of commands) {
    out.info(`  • ${c.checkId} [${c.type}] risk=${c.risk} timeout=${c.timeoutMs}ms`);
    out.info(`      executable: ${c.resolvedPath ?? `NOT FOUND ('${c.file}')`}${c.launch === 'cmd-wrapper' ? '  (via cmd.exe /d /s /c with strict argument check)' : ''}${c.insideRepo ? '  ⚠ INSIDE REPOSITORY' : ''}`);
    out.info(`      argv:       ${JSON.stringify([c.file, ...c.args])}`);
    out.info(`      cwd:        ${c.cwd}`);
    if (Object.keys(c.env).length) out.info(`      env:        ${JSON.stringify(c.env)}`);
  }
  out.info('  These commands execute project code with your user privileges (not a sandbox).');
}

export function cmdPolicyShow(out: Out): number {
  const ws = openWorkspace(process.cwd());
  const lp = loadPolicy(ws.root);
  const { fingerprint, commands } = approvalFingerprint(lp.policy, ws.root);
  const st = approvalState(ws.store, fingerprint);
  if (out.json) {
    out.data({ fingerprint, policyHash: portablePolicyHash(lp.policy), approval: st.state, commands, scope: lp.policy.scope, profiles: lp.policy.profiles, feedback: lp.policy.feedback });
    return 0;
  }
  out.info(`Policy ${POLICY_REL}  fingerprint ${fingerprint}`);
  out.info(`Portable policy hash (pin this in CI): ${portablePolicyHash(lp.policy)}`);
  out.info(`Approval: ${st.state}${st.state !== 'unapproved' ? ` (approved ${st.record.approvedAt} by ${st.record.approvedBy})` : ''}`);
  out.info(`Scope allow: ${lp.policy.scope.allow.join(', ')}`);
  out.info(`Scope deny:  ${lp.policy.scope.deny.join(', ') || '(none)'}`);
  out.info('Effective commands:');
  describeCommands(out, commands);
  return 0;
}

export async function cmdPolicyApprove(out: Out, flags: Flags): Promise<number> {
  const ws = openWorkspace(process.cwd());
  const lp = loadPolicy(ws.root);
  const { fingerprint, commands } = approvalFingerprint(lp.policy, ws.root);
  const missing = commands.filter((c) => !c.resolvedPath);
  const st = approvalState(ws.store, fingerprint);
  if (st.state === 'approved') {
    out.info(`Already approved (fingerprint ${fingerprint.slice(0, 16)}).`);
    return 0;
  }
  out.info(`Reviewing ${POLICY_REL} for ${ws.root}`);
  out.info(`Scope allow: ${lp.policy.scope.allow.join(', ')}`);
  out.info(`Scope deny:  ${lp.policy.scope.deny.join(', ') || '(none)'}`);
  out.info(`Feedback mode: ${lp.policy.feedback.mode} (max ${lp.policy.feedback.maxRepairRounds} automatic repair round(s))`);
  out.info('Effective commands that verification will run:');
  describeCommands(out, commands);
  if (missing.length) out.warn(`Warning: ${missing.length} executable(s) not found; those checks will report ERROR.`);
  out.info(`Fingerprint: ${fingerprint}`);
  const hash = str(flags, 'hash');
  const pinned = str(flags, 'policy-hash');
  let method: ApprovalRecord['method'];
  if (pinned !== undefined) {
    if (pinned !== portablePolicyHash(lp.policy)) {
      out.warn('The policy does not match the pinned --policy-hash (policy or engine version changed). Nothing approved.');
      return 1;
    }
    if (missing.length) {
      out.warn('Pinned approval refused: some executables were not found on this machine.');
      return 1;
    }
    method = 'pinned-policy-hash';
  } else if (hash !== undefined) {
    if (hash !== fingerprint) {
      out.warn('The --hash value does not match the current fingerprint. Nothing approved.');
      return 1;
    }
    method = 'reviewed-hash';
  } else {
    if (!process.stdin.isTTY) {
      out.warn('Non-interactive session: approval requires --hash <full fingerprint> after review. Nothing approved.');
      return 2;
    }
    const answer = await prompt(`Type the first 8 characters of the fingerprint to approve (${fingerprint.slice(0, 8)}…), or anything else to cancel: `);
    if (answer.toLowerCase() !== fingerprint.slice(0, 8)) {
      out.info('Not approved.');
      return 1;
    }
    method = 'interactive';
  }
  saveApproval(ws.store, {
    schemaVersion: 1,
    fingerprint,
    approvedAt: new Date().toISOString(),
    approvedBy: safeUser(),
    method,
    engineVersion: ENGINE_VERSION,
    commands,
  });
  out.info(`Approved. Stored outside the repository in ${ws.store.dir}.`);
  return 0;
}

export function cmdPolicyRevoke(out: Out): number {
  const ws = openWorkspace(process.cwd());
  out.info(revokeApproval(ws.store) ? 'Approval revoked.' : 'No approval to revoke.');
  return 0;
}

function safeUser(): string {
  try {
    return userInfo().username;
  } catch {
    return 'unknown';
  }
}

// ---------------------------------------------------------------- task
export function cmdTaskStart(out: Out, flags: Flags): number {
  const ws = openWorkspace(process.cwd());
  const file = str(flags, 'file');
  if (!file) throw new ProofTurnError('E_USAGE', 'task start requires --file <task.yml>.');
  const lp = loadPolicy(ws.root);
  const { fingerprint } = approvalFingerprint(lp.policy, ws.root);
  const st = approvalState(ws.store, fingerprint);
  if (st.state !== 'approved') {
    throw new ProofTurnError('E_APPROVAL', `Policy is ${st.state === 'changed' ? 'changed since approval' : 'not approved'}; a task cannot start on an unapproved policy.`, 'Run `proofturn policy approve`.');
  }
  const loaded = loadTaskFile(ws.root, file, lp.policy);
  const existing = activeTask(ws.store);
  if (existing && !flags.replace) {
    throw new ProofTurnError('E_TASK_ACTIVE', `Task ${existing.taskId} is still active (${existing.state}).`, 'Finish or cancel it first, or pass --replace.');
  }
  if (existsSync(ws.store.path('tasks', `${assertSafeId(loaded.task.id)}.json`)) && !flags.replace) {
    throw new ProofTurnError('E_TASK_ACTIVE', `A task with id ${loaded.task.id} already exists in history.`, 'Use a new task id.');
  }
  const head = headSha(ws.root);
  if (!head) throw new ProofTurnError('E_GIT', 'Repository has no commits; commit a baseline first.');
  const base = str(flags, 'base') ? resolveCommit(ws.root, str(flags, 'base')!) : head;
  const wt = workingTreeState(ws.root);
  if (wt.dirty && !flags['allow-dirty']) {
    throw new ProofTurnError(
      'E_DIRTY_BASELINE',
      `Working tree has ${wt.entries.length} uncommitted change(s); a task must start from a known baseline.`,
      'Commit or review them first, or pass --allow-dirty to record them as a pre-existing manifest (attribution becomes ambiguous for those files).',
    );
  }
  if (existing) {
    transition(existing, 'Cancelled', 'replaced by new task');
    saveTask(ws.store, existing);
  }
  const rec: TaskRecord = {
    schemaVersion: 1,
    taskId: loaded.task.id,
    title: loaded.task.title,
    description: loaded.task.description,
    criteria: loaded.task.criteria,
    taskHash: loaded.hash,
    policyFingerprint: fingerprint,
    baseSha: base,
    baseBranch: currentBranch(ws.root),
    startedAt: new Date().toISOString(),
    state: 'Active',
    baseline: wt.dirty ? wt.entries.map((e) => ({ path: e.path, hash: e.hash })) : [],
    dirtyBaseline: wt.dirty,
    runs: [],
    waivers: [],
    humanDecision: null,
    history: [{ at: new Date().toISOString(), event: 'started', detail: `base ${base}` }],
  };
  saveTask(ws.store, rec);
  setActive(ws.store, rec.taskId);
  if (out.json) {
    out.data({ taskId: rec.taskId, baseSha: base, policyFingerprint: fingerprint, dirtyBaseline: rec.dirtyBaseline });
    return 0;
  }
  out.info(`Task ${rec.taskId} started: ${rec.title}`);
  out.info(`Base ${base}${rec.dirtyBaseline ? ` (dirty baseline: ${rec.baseline.length} pre-existing change(s) recorded)` : ''}`);
  out.info('Criteria:');
  for (const c of rec.criteria) out.info(`  ${c.id} ${c.required ? '(required)' : '(optional)'} ${c.kind === 'manual' ? '[manual review] ' : ''}${c.description}  ← ${c.requires.join(', ') || 'human'}`);
  out.info('Verify with: proofturn verify  (profiles: ' + Object.keys(lp.policy.profiles).join(', ') + ')');
  return 0;
}

export function cmdTaskStatus(out: Out, flags: Flags): number {
  const ws = openWorkspace(process.cwd());
  const t = str(flags, 'task') ? getTask(ws.store, str(flags, 'task')!) : activeTask(ws.store);
  if (!t) {
    if (out.json) out.data({ active: null });
    else out.info('No active task. Start one with: proofturn task start --file <task.yml>');
    return 0;
  }
  const last = t.runs.length ? ws.store.read<RunReport>('runs', t.runs[t.runs.length - 1]!, 'report.json') : null;
  if (out.json) {
    out.data({ task: t, lastRun: last ? { runId: last.runId, verdict: last.verdict, profile: last.profile } : null });
    return 0;
  }
  out.info(`${t.taskId} — ${t.title}`);
  out.info(`State: ${t.state}   base ${t.baseSha.slice(0, 12)}   started ${t.startedAt}   runs ${t.runs.length}`);
  if (last) out.info(`Last run: ${last.runId} ${last.verdict} (profile ${last.profile})`);
  for (const c of last?.criteria ?? []) out.info(`  ${c.status.padEnd(10)} ${c.id} ${c.description}`);
  return 0;
}

export function cmdTaskFinish(out: Out, flags: Flags, decision: 'accepted' | 'rejected' | 'cancel'): number {
  const ws = openWorkspace(process.cwd());
  const t = activeTask(ws.store);
  if (!t) throw new ProofTurnError('E_TASK_NOT_FOUND', 'No active task.');
  if (decision === 'cancel') {
    transition(t, 'Cancelled', str(flags, 'reason'));
    saveTask(ws.store, t);
    setActive(ws.store, null);
    out.info(`Task ${t.taskId} cancelled. Automatic feedback for it is disabled.`);
    return 0;
  }
  const last = t.runs.length ? ws.store.read<RunReport>('runs', t.runs[t.runs.length - 1]!, 'report.json') : null;
  const rationale = str(flags, 'rationale') ?? '';
  if (decision === 'accepted' && (!last || last.verdict !== 'VERIFIED' || !last.profileCoversAllRequired)) {
    if (!rationale) {
      throw new ProofTurnError('E_USAGE', `Latest run is ${last ? `${last.verdict} (profile ${last.profile})` : 'missing'}; accepting requires --rationale explaining the residual risk.`, 'Finish never bypasses verification: the verdict stays as recorded.');
    }
  }
  t.humanDecision = { decision, by: safeUser(), at: new Date().toISOString(), rationale };
  transition(t, 'Closed', `${decision}${last ? ` after ${last.runId} (${last.verdict})` : ''}`);
  saveTask(ws.store, t);
  setActive(ws.store, null);
  out.info(`Task ${t.taskId} closed as ${decision}. Recorded verdict: ${last?.verdict ?? 'none'} — a human decision is not evidence.`);
  return 0;
}

export function cmdTaskWaive(out: Out, flags: Flags): number {
  const ws = openWorkspace(process.cwd());
  const t = activeTask(ws.store);
  if (!t) throw new ProofTurnError('E_TASK_NOT_FOUND', 'No active task.');
  const id = str(flags, 'criterion');
  const rationale = str(flags, 'rationale');
  if (!id || !rationale) throw new ProofTurnError('E_USAGE', 'task waive requires --criterion <id> and --rationale <text>.');
  if (!t.criteria.some((c) => c.id === id)) throw new ProofTurnError('E_USAGE', `Unknown criterion ${id}.`);
  const w: Waiver = { criterionId: id, rationale, by: safeUser(), at: new Date().toISOString(), ...(str(flags, 'expires') ? { expiresAt: new Date(str(flags, 'expires')!).toISOString() } : {}) };
  t.waivers.push(w);
  t.history.push({ at: w.at, event: 'waiver', detail: `${id}: ${rationale}` });
  saveTask(ws.store, t);
  out.info(`Criterion ${id} waived (shown as WAIVED, never as VERIFIED). Waivers do not satisfy required criteria for a VERIFIED verdict.`);
  return 0;
}

// ---------------------------------------------------------------- verify / report / history
export async function cmdVerify(out: Out, flags: Flags): Promise<number> {
  const ctrl = new AbortController();
  const onSig = (): void => ctrl.abort();
  process.once('SIGINT', onSig);
  try {
    const ws = openWorkspace(process.cwd());
    const base = str(flags, 'base') ? resolveCommit(ws.root, str(flags, 'base')!) : undefined;
    const { report } = await verify({ cwd: process.cwd(), profile: str(flags, 'profile'), taskId: str(flags, 'task'), baseSha: base, signal: ctrl.signal, trigger: { kind: flags.ci ? 'ci' : 'cli' } });
    const reportPath = ws.store.path('runs', report.runId, 'report.json');
    if (out.json) out.data(report);
    else out.info(renderTerminal(report, { reportPath }));
    return exitCodeFor(report.verdict);
  } finally {
    process.removeListener('SIGINT', onSig);
  }
}

export function loadRun(store: RepoStore, runId: string): RunReport {
  assertSafeId(runId, 'run id');
  const r = store.read<RunReport>('runs', runId, 'report.json');
  if (!r) throw new ProofTurnError('E_NOT_FOUND', `Run ${runId} not found.`);
  const claims = store.read<{ claims: RunReport['claims'] }>('runs', runId, 'claims.json');
  if (claims?.claims) r.claims = claims.claims;
  return r;
}

export function evidenceTexts(store: RepoStore, r: RunReport, maxEach = 64 * 1024): Record<string, string> {
  const out: Record<string, string> = {};
  for (const e of r.evidence) {
    if (!e.relativePath) continue;
    try {
      const t = readFileSync(store.runFile(r.runId, e.relativePath), 'utf8');
      out[e.id] = t.length > maxEach ? t.slice(0, maxEach) + '\n… (truncated for display)' : t;
    } catch {
      out[e.id] = '(evidence file missing — report may be damaged)';
    }
  }
  return out;
}

export function cmdReport(out: Out, positional: string[], flags: Flags): number {
  const ws = openWorkspace(process.cwd());
  const runId = positional[0] ?? (ws.store.listRuns()[0]?.runId as string | undefined);
  if (!runId) throw new ProofTurnError('E_NOT_FOUND', 'No runs yet. Run `proofturn verify` first.');
  const r = loadRun(ws.store, runId);
  const format = str(flags, 'format') ?? 'text';
  let body: string;
  if (format === 'json') body = JSON.stringify(r, null, 2);
  else if (format === 'md' || format === 'markdown') body = renderMarkdown(r);
  else if (format === 'html') body = renderHtml(r, evidenceTexts(ws.store, r));
  else if (format === 'text') body = renderTerminal(r);
  else throw new ProofTurnError('E_USAGE', `Unknown format '${format}' (json|html|md|text).`);
  const dest = str(flags, 'out');
  if (dest) {
    const abs = resolve(process.cwd(), dest);
    writeFileSync(abs, body);
    process.stderr.write(`Wrote ${abs}\n`);
  } else process.stdout.write(body + '\n');
  return 0;
}

export function cmdHistory(out: Out, flags: Flags): number {
  const ws = openWorkspace(process.cwd());
  const limit = Number(str(flags, 'limit') ?? 20);
  const taskFilter = str(flags, 'task');
  const rows: Array<Pick<RunReport, 'runId' | 'taskId' | 'profile' | 'verdict' | 'startedAt' | 'durationMs'> & { head: string | null }> = [];
  for (const { runId } of ws.store.listRuns()) {
    const r = ws.store.read<RunReport>('runs', runId, 'report.json');
    if (!r || (taskFilter && r.taskId !== taskFilter)) continue;
    rows.push({ runId, taskId: r.taskId, profile: r.profile, verdict: r.verdict, startedAt: r.startedAt, durationMs: r.durationMs, head: r.subject.headSha });
    if (rows.length >= limit) break;
  }
  if (out.json) out.data({ runs: rows, tasks: listTasks(ws.store).map((t) => ({ taskId: t.taskId, title: t.title, state: t.state, runs: t.runs.length })) });
  else if (!rows.length) out.info('No runs yet.');
  else for (const r of rows) out.info(`${r.runId}  ${r.verdict.padEnd(10)} ${r.profile.padEnd(6)} ${(r.taskId ?? '-').padEnd(20)} ${r.startedAt}  ${r.durationMs} ms`);
  return 0;
}

export function cmdEvidenceShow(out: Out, positional: string[]): number {
  const ws = openWorkspace(process.cwd());
  const [runId, evId] = positional;
  if (!runId || !evId) throw new ProofTurnError('E_USAGE', 'evidence show <run-id> <evidence-id>');
  const r = loadRun(ws.store, runId);
  const e = r.evidence.find((x) => x.id === evId);
  if (!e) throw new ProofTurnError('E_NOT_FOUND', `Evidence ${evId} not found in ${runId}.`);
  const text = e.relativePath ? readFileSync(ws.store.runFile(runId, e.relativePath), 'utf8') : null;
  if (out.json) out.data({ evidence: e, text });
  else {
    out.info(`${e.id} [${e.source}] ${e.summary}`);
    out.info(`observed ${e.observedAt}  subject ${e.subjectFingerprint}${e.sha256 ? `  sha256 ${e.sha256}` : ''}${e.redacted ? '  (redacted)' : ''}${e.truncated ? '  (truncated)' : ''}`);
    if (e.data) out.info(JSON.stringify(e.data, null, 2));
    if (text) out.info(text);
  }
  return 0;
}

export function cmdGc(out: Out, flags: Flags): number {
  const ws = openWorkspace(process.cwd());
  let limits = { maxRuns: 50, maxBytes: 104_857_600 };
  try {
    limits = loadPolicy(ws.root).policy.storage;
  } catch {
    /* defaults */
  }
  const tasks = listTasks(ws.store);
  const plan = flags.apply ? applyRetention(ws.store, limits, tasks) : planRetention(ws.store, limits, tasks);
  if (out.json) out.data({ applied: !!flags.apply, ...plan });
  else {
    out.info(`${flags.apply ? 'Removed' : 'Would remove'} ${plan.remove.length} run(s); keeping ${plan.keep.length} (${Math.round(plan.totalBytes / 1024)} KiB).`);
    for (const r of plan.remove) out.info(`  ${r.runId}  ${Math.round(r.bytes / 1024)} KiB  (${r.reason})`);
  }
  return 0;
}

export { profileChecks, defaultProfile };
