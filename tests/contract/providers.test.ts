import { describe, it, expect } from 'vitest';
import { claudeAdapter, codexAdapter, antigravityAdapter } from '../../src/integrations/adapters.js';
import { addOwn, stripOwn, MARKER } from '../../src/integrations/install.js';

// Payload shapes copied from the providers' documentation (accessed 2026-12-10); see docs/research/provider-compatibility.md.
const CLAUDE_STOP = {
  session_id: 'abc123',
  transcript_path: '~/.claude/projects/x/00893aaf.jsonl',
  cwd: '/Users/dev/project',
  permission_mode: 'default',
  hook_event_name: 'Stop',
  stop_hook_active: false,
  last_assistant_message: "I've completed the refactoring. 35 tests passed.",
  background_tasks: [],
  session_crons: [],
};
const CODEX_STOP = {
  session_id: 's-1',
  transcript_path: null,
  cwd: '/repo',
  hook_event_name: 'Stop',
  model: 'gpt-x',
  permission_mode: 'default',
  turn_id: 't-9',
  stop_hook_active: false,
  last_assistant_message: 'done',
};

describe('Claude Code adapter (contract, not live)', () => {
  it('normalises a documented Stop payload', () => {
    const e = claudeAdapter.normalizeEvent(CLAUDE_STOP, 'Stop');
    expect(e).toMatchObject({ event: 'stop', sessionId: 'abc123', continuationActive: false, normalCompletion: true, ineligibleReason: null });
    expect(e.lastMessage?.length).toBe(CLAUDE_STOP.last_assistant_message.length);
  });
  it('marks stop_hook_active and running background tasks', () => {
    expect(claudeAdapter.normalizeEvent({ ...CLAUDE_STOP, stop_hook_active: true }, 'Stop').continuationActive).toBe(true);
    const bg = claudeAdapter.normalizeEvent({ ...CLAUDE_STOP, background_tasks: [{ id: '1', type: 'shell', status: 'running' }] }, 'Stop');
    expect(bg.normalCompletion).toBe(false);
  });
  it('missing required metadata is never eligible (T19)', () => {
    expect(claudeAdapter.normalizeEvent({ hook_event_name: 'Stop' }, 'Stop').normalCompletion).toBe(false);
    expect(claudeAdapter.normalizeEvent('garbage', 'Stop').normalCompletion).toBe(false);
    expect(claudeAdapter.normalizeEvent({ hook_event_name: 'UnknownEvent' }, 'x').event).toBe('other');
  });
  it('emits documented responses and nothing else on stdout', () => {
    expect(JSON.parse(claudeAdapter.formatResponse({ kind: 'REQUEST_CONTINUATION', reason: 'r' }).stdout)).toEqual({ decision: 'block', reason: 'r' });
    expect(claudeAdapter.formatResponse({ kind: 'ALLOW_STOP' })).toEqual({ stdout: '', exitCode: 0 });
    expect(JSON.parse(claudeAdapter.formatResponse({ kind: 'ADVISORY_ONLY', message: 'm' }).stdout)).toEqual({ systemMessage: 'm' });
  });
});

describe('Codex adapter (contract, not live)', () => {
  it('requires turn_id and stop_hook_active', () => {
    expect(codexAdapter.normalizeEvent(CODEX_STOP, 'Stop').normalCompletion).toBe(true);
    const { turn_id: _t, ...noTurn } = CODEX_STOP;
    expect(codexAdapter.normalizeEvent(noTurn, 'Stop').ineligibleReason).toBe('missing turn_id');
  });
  it('recognises Interrupt', () => {
    expect(codexAdapter.normalizeEvent({ hook_event_name: 'Interrupt', session_id: 's' }, 'Interrupt').event).toBe('interrupt');
  });
  it('responds with decision block', () => {
    expect(JSON.parse(codexAdapter.formatResponse({ kind: 'REQUEST_CONTINUATION', reason: 'x' }).stdout)).toEqual({ decision: 'block', reason: 'x' });
  });
});

describe('Antigravity adapter (experimental, assumed schema)', () => {
  it('continues only on an explicit idle normal completion', () => {
    expect(antigravityAdapter.normalizeEvent({ hook_event_name: 'Stop', fullyIdle: true, terminationReason: 'completed' }, 'Stop').normalCompletion).toBe(true);
    for (const p of [{ fullyIdle: false, terminationReason: 'completed' }, { fullyIdle: true, terminationReason: 'cancelled' }, { fullyIdle: true, terminationReason: 'quota_exceeded' }, { fullyIdle: true }, {}]) {
      expect(antigravityAdapter.normalizeEvent({ hook_event_name: 'Stop', ...p }, 'Stop').normalCompletion, JSON.stringify(p)).toBe(false);
    }
  });
  it('emits decision continue only for continuation, nothing otherwise', () => {
    expect(JSON.parse(antigravityAdapter.formatResponse({ kind: 'REQUEST_CONTINUATION', reason: 'x' }).stdout)).toEqual({ decision: 'continue', reason: 'x' });
    expect(antigravityAdapter.formatResponse({ kind: 'ADVISORY_ONLY', message: 'm' }).stdout).toBe('');
  });
});

describe('config installer preserves unrelated hooks (T23)', () => {
  const cmd = { node: 'C:\\Program Files\\nodejs\\node.exe', main: "C:\\Users\\Ân O'Neil\\agentlens\\dist\\cli\\main.js" };
  const existing = {
    permissions: { allow: ['Bash(npm test)'] },
    hooks: {
      Stop: [{ hooks: [{ type: 'command', command: 'echo user-stop' }] }],
      PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'guard.sh' }] }],
    },
  };
  it('adds exactly one own handler, idempotently, and removes only its own', () => {
    const once = addOwn(existing, 'claude-code', cmd, 60);
    const twice = addOwn(once, 'claude-code', cmd, 60);
    expect(twice).toEqual(once);
    const stops = (once.hooks as any).Stop;
    expect(stops).toHaveLength(2);
    expect(JSON.stringify(stops[0])).toContain('user-stop');
    expect(stops[1].hooks[0]).toMatchObject({ type: 'command', command: cmd.node, args: [cmd.main, 'hook', 'claude', 'Stop'] });
    expect(stripOwn(once)).toEqual(existing);
    expect(JSON.stringify(stripOwn(once))).not.toContain(MARKER);
  });
  it('codex quoting survives spaces, quotes and Unicode', () => {
    const c = addOwn({}, 'codex', cmd, 60) as any;
    const h = c.hooks.Stop[0].hooks[0];
    expect(h.command).toBe(`'C:\\Program Files\\nodejs\\node.exe' 'C:\\Users\\Ân O'\\''Neil\\agentlens\\dist\\cli\\main.js' hook codex Stop`);
    expect(h.commandWindows).toBe(`"C:\\Program Files\\nodejs\\node.exe" "C:\\Users\\Ân O'Neil\\agentlens\\dist\\cli\\main.js" hook codex Stop`);
    expect(c.hooks.Interrupt[0].hooks[0].timeout).toBeLessThanOrEqual(3);
    expect(stripOwn(c)).toEqual({});
  });
});
