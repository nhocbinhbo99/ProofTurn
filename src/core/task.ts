import { readdirSync } from 'node:fs';
import { AgentLensError } from './errors.js';
import type { RepoStore } from '../evidence/store.js';
import { assertSafeId } from '../evidence/store.js';
import type { Criterion } from '../policy/schema.js';
import type { BaselineEntry } from '../git/scope.js';
import type { Waiver } from './verdict.js';

export type TaskState = 'Active' | 'Verifying' | 'Verified' | 'Review' | 'RepairRequested' | 'Cancelled' | 'Closed';

export interface TaskRecord {
  schemaVersion: 1;
  taskId: string;
  title: string;
  description: string;
  criteria: Criterion[];
  taskHash: string;
  policyFingerprint: string;
  baseSha: string;
  baseBranch: string | null;
  startedAt: string;
  state: TaskState;
  baseline: BaselineEntry[];
  dirtyBaseline: boolean;
  runs: string[];
  waivers: Waiver[];
  humanDecision: null | { decision: 'accepted' | 'rejected'; by: string; at: string; rationale: string };
  history: Array<{ at: string; event: string; detail?: string }>;
}

export function activeTask(store: RepoStore): TaskRecord | null {
  const ptr = store.read<{ taskId: string }>('active-task.json');
  if (!ptr) return null;
  return store.read<TaskRecord>('tasks', `${assertSafeId(ptr.taskId, 'task id')}.json`);
}

export function getTask(store: RepoStore, taskId: string): TaskRecord {
  const t = store.read<TaskRecord>('tasks', `${assertSafeId(taskId, 'task id')}.json`);
  if (!t) throw new AgentLensError('E_TASK_NOT_FOUND', `Task ${taskId} not found.`);
  return t;
}

export function saveTask(store: RepoStore, t: TaskRecord): void {
  store.write(t, 'tasks', `${t.taskId}.json`);
}

export function transition(t: TaskRecord, to: TaskState, detail?: string): void {
  t.history.push({ at: new Date().toISOString(), event: `${t.state} -> ${to}`, ...(detail ? { detail } : {}) });
  t.state = to;
}

export function setActive(store: RepoStore, taskId: string | null): void {
  if (taskId === null) store.remove('active-task.json');
  else store.write({ taskId }, 'active-task.json');
}

export function listTasks(store: RepoStore): TaskRecord[] {
  const out: TaskRecord[] = [];
  for (const f of readdirSync(store.path('tasks'))) {
    if (!f.endsWith('.json')) continue;
    const t = store.read<TaskRecord>('tasks', f);
    if (t) out.push(t);
  }
  return out.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}
