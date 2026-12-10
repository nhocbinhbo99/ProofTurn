import { rmSync } from 'node:fs';
import type { RepoStore } from './store.js';
import type { TaskRecord } from '../core/task.js';

export interface RetentionPlan {
  keep: string[];
  remove: Array<{ runId: string; bytes: number; reason: string }>;
  totalBytes: number;
}

/**
 * Oldest runs beyond maxRuns or maxBytes are removed, except protected runs:
 * the newest run of every non-closed task, and pinned runs (pins.json).
 */
export function planRetention(store: RepoStore, limits: { maxRuns: number; maxBytes: number }, tasks: TaskRecord[]): RetentionPlan {
  const runs = store.listRuns(); // newest first
  const pins = new Set(store.read<string[]>('pins.json') ?? []);
  const protectedRuns = new Set<string>(pins);
  for (const t of tasks) {
    if (t.state !== 'Closed' && t.state !== 'Cancelled' && t.runs.length) protectedRuns.add(t.runs[t.runs.length - 1]!);
  }
  const keep: string[] = [];
  const remove: RetentionPlan['remove'] = [];
  let bytes = 0;
  let count = 0;
  for (const r of runs) {
    const overCount = count >= limits.maxRuns;
    const overBytes = bytes + r.bytes > limits.maxBytes;
    if ((overCount || overBytes) && !protectedRuns.has(r.runId)) {
      remove.push({ runId: r.runId, bytes: r.bytes, reason: overCount ? `beyond ${limits.maxRuns} runs` : `beyond ${limits.maxBytes} bytes` });
      continue;
    }
    keep.push(r.runId);
    bytes += r.bytes;
    count++;
  }
  return { keep, remove, totalBytes: bytes };
}

export function applyRetention(store: RepoStore, limits: { maxRuns: number; maxBytes: number }, tasks: TaskRecord[]): RetentionPlan {
  const plan = planRetention(store, limits, tasks);
  for (const r of plan.remove) rmSync(store.runDir(r.runId), { recursive: true, force: true });
  return plan;
}
