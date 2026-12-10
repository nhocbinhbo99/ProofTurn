import { describe, it, expect, afterEach } from 'vitest';
import { tempRepo, basePolicy, type TempRepo } from '../helpers.js';
import { cli, setupFixture, setSpec } from '../cli-helper.js';
import { handle } from '../../src/integrations/hook.js';
import { claudeAdapter, codexAdapter } from '../../src/integrations/adapters.js';
import type { AgentAdapter } from '../../src/integrations/types.js';

let repo: TempRepo;
afterEach(() => repo?.cleanup());

async function fire(adapter: AgentAdapter, payload: Record<string, unknown>): Promise<{ code: number; stdout: string }> {
  const prev = process.cwd();
  const w = process.stdout.write.bind(process.stdout);
  const e = process.stderr.write.bind(process.stderr);
  let stdout = '';
  process.stdout.write = ((c: string) => ((stdout += c), true)) as typeof process.stdout.write;
  process.stderr.write = (() => true) as typeof process.stderr.write;
  process.chdir(repo.root);
  process.env.AGENTLENS_HOME = repo.home;
  try {
    const code = await handle(adapter, adapter.normalizeEvent(payload, 'Stop'));
    return { code, stdout };
  } finally {
    process.chdir(prev);
    process.stdout.write = w;
    process.stderr.write = e;
  }
}

const stop = (over: Record<string, unknown> = {}) => ({ session_id: 'sess-1', hook_event_name: 'Stop', stop_hook_active: false, last_assistant_message: 'All tests pass', background_tasks: [], ...over });

function balancedPolicy() {
  const p = basePolicy({ feedback: { mode: 'balanced', maxRepairRounds: 1, hookProfile: 'full' } });
  return p;
}

describe('Stop hook bounded loop on a real fixture (contract-level, provider simulated)', () => {
  it('no active task -> allows stop with empty stdout', async () => {
    repo = tempRepo();
    await setupFixture(repo);
    await cli(repo, 'task', 'cancel');
    expect(await fire(claudeAdapter, stop())).toEqual({ code: 0, stdout: '' });
  });

  it('failing test -> exactly one continuation, then advisory; duplicate delivery adds nothing (T20)', async () => {
    repo = tempRepo();
    await setupFixture(repo, { policy: balancedPolicy() });
    setSpec(repo, { cases: [{ name: 'adds', status: 'failed' }], exit: 1 });
    repo.write('src/app.js', 'export const x = "broken";\n');
    const first = await fire(claudeAdapter, stop());
    const out = JSON.parse(first.stdout);
    expect(out.decision).toBe('block');
    expect(out.reason).toContain('F-TEST-FAIL');
    // duplicate delivery of the same event
    const dup = await fire(claudeAdapter, stop());
    expect(dup.stdout).toBe('');
    // agent "fixes" something else but test still fails -> budget exhausted -> advisory, no block
    repo.write('src/app.js', 'export const x = "still broken";\n');
    const second = await fire(claudeAdapter, stop({ stop_hook_active: true, last_assistant_message: 'fixed' }));
    expect(second.stdout).not.toContain('"block"');
    const st = JSON.parse((await cli(repo, 'task', 'status', '--json')).stdout);
    expect(st.task.state).toBe('Review');
  });

  it('agent fixes the issue -> next Stop verifies and allows stop', async () => {
    repo = tempRepo();
    await setupFixture(repo, { policy: balancedPolicy() });
    setSpec(repo, { cases: [{ name: 'adds', status: 'failed' }], exit: 1 });
    repo.write('src/app.js', 'broken');
    expect(JSON.parse((await fire(claudeAdapter, stop())).stdout).decision).toBe('block');
    setSpec(repo, { cases: [{ name: 'adds' }] });
    repo.write('src/app.js', 'fixed');
    const after = await fire(claudeAdapter, stop({ stop_hook_active: true, last_assistant_message: 'fixed it' }));
    expect(after.stdout).toBe('');
    const st = JSON.parse((await cli(repo, 'task', 'status', '--json')).stdout);
    expect(st.task.state).toBe('Verified');
    expect(st.lastRun.verdict).toBe('VERIFIED');
  });

  it('out-of-scope change is never auto-repaired (human review)', async () => {
    repo = tempRepo();
    await setupFixture(repo, { policy: balancedPolicy() });
    repo.write('README.md', 'agent touched this');
    const r = await fire(claudeAdapter, stop());
    expect(r.stdout).not.toContain('"block"');
    expect(JSON.parse(r.stdout).systemMessage).toContain('FAILED');
  });

  it('ineligible events (background work, missing fields) run nothing and never continue (T19)', async () => {
    repo = tempRepo();
    await setupFixture(repo, { policy: balancedPolicy() });
    setSpec(repo, { cases: [{ name: 'a', status: 'failed' }], exit: 1 });
    const bg = await fire(claudeAdapter, stop({ background_tasks: [{ id: '1', type: 'shell', status: 'running' }] }));
    expect(bg.stdout).toBe('');
    const codexNoTurn = await fire(codexAdapter, { session_id: 's', hook_event_name: 'Stop', stop_hook_active: false });
    expect(codexNoTurn.stdout).toBe('');
    const hist = JSON.parse((await cli(repo, 'history', '--json')).stdout);
    expect(hist.runs).toHaveLength(0);
  });

  it('interrupt disables automatic repair for the task (T36)', async () => {
    repo = tempRepo();
    await setupFixture(repo, { policy: balancedPolicy() });
    setSpec(repo, { cases: [{ name: 'a', status: 'failed' }], exit: 1 });
    await fire(codexAdapter, { session_id: 's', hook_event_name: 'Interrupt' });
    const r = await fire(codexAdapter, { session_id: 's', turn_id: 't1', hook_event_name: 'Stop', stop_hook_active: false });
    expect(r.stdout).toBe('');
  });

  it('manual mode: advisory only, never blocks', async () => {
    repo = tempRepo();
    await setupFixture(repo);
    setSpec(repo, { cases: [{ name: 'a', status: 'failed' }], exit: 1 });
    const r = await fire(claudeAdapter, stop());
    expect(JSON.parse(r.stdout)).toHaveProperty('systemMessage');
  });
});
