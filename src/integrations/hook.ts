import { findRepoRoot } from '../git/git.js';
import { verify, openWorkspace } from '../core/orchestrator.js';
import { activeTask, saveTask, transition } from '../core/task.js';
import { loadPolicy } from '../policy/load.js';
import { acquireLock } from '../evidence/store.js';
import { readStdin } from '../cli/io.js';
import { errorMessage } from '../core/errors.js';
import { adapterFor } from './adapters.js';
import { decide, eventKey, loadState, saveState, newState } from '../feedback/controller.js';
import type { AgentAdapter, HookDecision, NormalizedHookEvent } from './types.js';

const MAX_PAYLOAD = 1024 * 1024;

function emit(adapter: AgentAdapter, d: HookDecision): number {
  const r = adapter.formatResponse(d);
  if (r.stdout) process.stdout.write(r.stdout);
  return r.exitCode;
}

function log(msg: string): void {
  process.stderr.write(`[agentlens] ${msg}\n`);
}

/**
 * Machine-only entry point invoked by a provider. Stdout carries exactly one provider response (or nothing);
 * diagnostics go to stderr. Every failure path allows the stop (fail-open is explicit and recorded).
 */
export async function runHook(provider: string | undefined, eventArg: string | undefined): Promise<number> {
  const adapter = adapterFor(provider);
  if (!adapter) {
    log(`unknown provider '${provider ?? ''}'`);
    return 0;
  }
  let raw: unknown;
  try {
    const text = await readStdin(MAX_PAYLOAD);
    raw = text.trim() ? JSON.parse(text) : {};
  } catch (e) {
    log(`invalid hook payload: ${errorMessage(e)}; allowing stop`);
    return 0;
  }
  try {
    return await handle(adapter, adapter.normalizeEvent(raw, eventArg ?? 'Stop'));
  } catch (e) {
    log(`hook error: ${errorMessage(e)}; allowing stop (not enforced)`);
    return 0;
  }
}

export async function handle(adapter: AgentAdapter, ev: NormalizedHookEvent): Promise<number> {
  if (process.env.AGENTLENS_CHILD === '1') return 0; // never recurse from inside a verification child
  if (ev.event === 'interrupt') return onInterrupt();
  if (ev.event !== 'stop') return 0; // SessionStart etc.: no task side effects
  const ws = openWorkspace(process.cwd());
  if (ev.cwd) {
    try {
      if (findRepoRoot(ev.cwd) !== ws.root) {
        log('payload cwd belongs to another repository; ignoring');
        return 0;
      }
    } catch {
      /* cwd not a repo: still verify the hook's own workspace */
    }
  }
  const task = activeTask(ws.store);
  if (!task || task.state === 'Cancelled' || task.state === 'Closed') return 0; // no approved task: Q&A turns etc.
  const policy = loadPolicy(ws.root).policy;
  const key = eventKey(ev);

  // Dedupe and eligibility under the repo lock so duplicate/parallel Stops cannot both continue.
  const st0 = loadState(ws.store, task.taskId);
  if (st0 === 'corrupt') {
    log('feedback state is corrupt; advisory only (never unlimited retries)');
    return emit(adapter, { kind: 'ADVISORY_ONLY', message: 'AgentLens feedback state is corrupt; automatic repair disabled. Run `agentlens task status`.' });
  }
  const dup = st0.events.find((e) => e.key === key);
  if (dup) {
    log(`duplicate event ${key}; replaying recorded decision without new work`);
    return emit(adapter, { kind: 'ALLOW_STOP' });
  }
  // A new Stop for the same session after a continuation means the provider did continue.
  const prev = [...st0.events].reverse().find((e) => e.decision === 'REQUEST_CONTINUATION' && e.sessionId === ev.sessionId && e.continuationObserved === undefined);
  if (prev) prev.continuationObserved = true;

  if (!ev.normalCompletion) {
    st0.events.push({ key, at: new Date().toISOString(), provider: ev.provider, sessionId: ev.sessionId, turnId: ev.turnId, eligible: false, reason: ev.ineligibleReason ?? 'ineligible', runId: null, verdict: null, decision: 'ALLOW_STOP' });
    saveState(ws.store, st0);
    return 0;
  }

  let report = null;
  try {
    report = (
      await verify({
        cwd: ws.root,
        profile: policy.feedback.hookProfile,
        trigger: { kind: 'hook', provider: ev.provider, eventId: key },
        budgetMs: policy.feedback.maxHookCheckMs,
      })
    ).report;
  } catch (e) {
    log(`verification error: ${errorMessage(e)}`);
  }

  const lock = acquireLock(ws.store, 'feedback');
  let decision: HookDecision;
  try {
    const st = loadState(ws.store, task.taskId);
    const current = st === 'corrupt' ? newState(task.taskId) : st;
    if (prev) {
      const p = current.events.find((e) => e.key === prev.key);
      if (p) p.continuationObserved = true;
    }
    if (current.events.some((e) => e.key === key)) {
      decision = { kind: 'ALLOW_STOP' };
    } else {
      const out = decide({ policy, event: ev, state: current, report });
      decision = out.decision;
      out.state.events.push({
        key,
        at: new Date().toISOString(),
        provider: ev.provider,
        sessionId: ev.sessionId,
        turnId: ev.turnId,
        eligible: out.eligible,
        reason: out.reason,
        runId: report?.runId ?? null,
        verdict: report?.verdict ?? null,
        decision: decision.kind,
      });
      saveState(ws.store, out.state); // persisted BEFORE the response is written
      const t = activeTask(ws.store);
      if (t && t.taskId === task.taskId) {
        if (decision.kind === 'REQUEST_CONTINUATION') transition(t, 'RepairRequested', `${report?.runId} ${out.reason}`);
        else if (report && report.verdict !== 'VERIFIED' && t.state !== 'Review') transition(t, 'Review', out.reason);
        saveTask(ws.store, t);
      }
    }
  } finally {
    lock.release();
  }
  return emit(adapter, decision);
}

/** User interrupted the agent: disable automatic repair for the active task (no automatic resumption). */
function onInterrupt(): number {
  const ws = openWorkspace(process.cwd());
  const task = activeTask(ws.store);
  if (!task) return 0;
  const st = loadState(ws.store, task.taskId);
  const s = st === 'corrupt' ? newState(task.taskId) : st;
  s.disabled = true;
  s.events.push({ key: `interrupt-${Date.now()}`, at: new Date().toISOString(), provider: 'user', sessionId: null, turnId: null, eligible: false, reason: 'user interrupt: automatic repair disabled', runId: null, verdict: null, decision: 'ALLOW_STOP' });
  saveState(ws.store, s);
  return 0;
}