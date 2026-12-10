import { sha256 } from '../core/hash.js';
import type { AgentAdapter, HookDecision, NormalizedHookEvent, Provider, ProviderHookResponse } from './types.js';

type Obj = Record<string, unknown>;
const s = (o: Obj, k: string): string | null => (typeof o[k] === 'string' ? (o[k] as string) : null);
const b = (o: Obj, k: string): boolean | null => (typeof o[k] === 'boolean' ? (o[k] as boolean) : null);

function lastMsg(o: Obj): Pick<NormalizedHookEvent, 'lastMessage' | 'lastMessageText'> {
  const t = s(o, 'last_assistant_message') ?? s(o, 'lastAssistantMessage');
  return t === null ? { lastMessage: null, lastMessageText: null } : { lastMessage: { length: t.length, sha256: sha256(t) }, lastMessageText: t.slice(0, 64 * 1024) };
}

function base(provider: Provider, raw: unknown, eventArg: string): { o: Obj; ev: NormalizedHookEvent } {
  const o: Obj = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Obj) : {};
  const name = s(o, 'hook_event_name') ?? s(o, 'hookEventName') ?? s(o, 'event') ?? eventArg;
  const lower = name.toLowerCase();
  return {
    o,
    ev: {
      provider,
      event: lower === 'stop' ? 'stop' : lower === 'sessionstart' || lower === 'session-start' ? 'session-start' : lower === 'interrupt' || lower === 'userinterrupt' ? 'interrupt' : 'other',
      rawEventName: name.slice(0, 64),
      sessionId: (s(o, 'session_id') ?? s(o, 'sessionId') ?? s(o, 'conversationId'))?.slice(0, 200) ?? null,
      turnId: (s(o, 'turn_id') ?? s(o, 'turnId') ?? s(o, 'executionId'))?.slice(0, 200) ?? null,
      continuationActive: false,
      normalCompletion: null,
      ineligibleReason: null,
      cwd: s(o, 'cwd'),
      permissionMode: s(o, 'permission_mode') ?? s(o, 'permissionMode'),
      ...lastMsg(o),
    },
  };
}

/** Claude Code: Stop payload per code.claude.com/docs/en/hooks (accessed 2026-12-10). */
export const claudeAdapter: AgentAdapter = {
  provider: 'claude-code',
  configFile: '.claude/settings.json',
  normalizeEvent(raw, eventArg) {
    const { o, ev } = base('claude-code', raw, eventArg);
    if (ev.event !== 'stop') return ev;
    ev.continuationActive = b(o, 'stop_hook_active') ?? false;
    const bg = Array.isArray(o.background_tasks) ? (o.background_tasks as Obj[]) : [];
    const running = bg.filter((t) => t && typeof t === 'object' && t.status === 'running');
    if (!ev.sessionId) ev.ineligibleReason = 'missing session_id';
    else if (b(o, 'stop_hook_active') === null) ev.ineligibleReason = 'missing stop_hook_active';
    else if (running.length) ev.ineligibleReason = `${running.length} background task(s) still running`;
    ev.normalCompletion = ev.ineligibleReason === null;
    return ev;
  },
  formatResponse(d) {
    if (d.kind === 'REQUEST_CONTINUATION') return { stdout: JSON.stringify({ decision: 'block', reason: d.reason }), exitCode: 0 };
    if (d.kind === 'ADVISORY_ONLY') return { stdout: JSON.stringify({ systemMessage: d.message }), exitCode: 0 };
    return { stdout: '', exitCode: 0 };
  },
};

/** Codex: Stop payload per learn.chatgpt.com/docs/hooks (accessed 2026-12-10). */
export const codexAdapter: AgentAdapter = {
  provider: 'codex',
  configFile: '.codex/hooks.json',
  normalizeEvent(raw, eventArg) {
    const { o, ev } = base('codex', raw, eventArg);
    if (ev.event !== 'stop') return ev;
    ev.continuationActive = b(o, 'stop_hook_active') ?? false;
    if (!ev.sessionId) ev.ineligibleReason = 'missing session_id';
    else if (!ev.turnId) ev.ineligibleReason = 'missing turn_id';
    else if (b(o, 'stop_hook_active') === null) ev.ineligibleReason = 'missing stop_hook_active';
    ev.normalCompletion = ev.ineligibleReason === null;
    return ev;
  },
  formatResponse(d) {
    if (d.kind === 'REQUEST_CONTINUATION') return { stdout: JSON.stringify({ decision: 'block', reason: d.reason }), exitCode: 0 };
    if (d.kind === 'ADVISORY_ONLY') return { stdout: JSON.stringify({ systemMessage: d.message }), exitCode: 0 };
    return { stdout: '', exitCode: 0 };
  },
};

const ANTIGRAVITY_NORMAL = new Set(['completed', 'complete', 'normal', 'end_turn', 'finished', 'success']);

/**
 * Antigravity: EXPERIMENTAL. Official docs could not be fetched (see docs/research/provider-compatibility.md).
 * Continuation is requested only when the payload *explicitly* signals a normal, idle completion.
 */
export const antigravityAdapter: AgentAdapter = {
  provider: 'antigravity',
  configFile: '.agents/hooks.json',
  normalizeEvent(raw, eventArg) {
    const { o, ev } = base('antigravity', raw, eventArg);
    if (ev.event !== 'stop') return ev;
    ev.continuationActive = b(o, 'continuationActive') ?? b(o, 'continuation') ?? b(o, 'stop_hook_active') ?? false;
    const idle = b(o, 'fullyIdle');
    const reason = (s(o, 'terminationReason') ?? s(o, 'stopReason') ?? '').toLowerCase();
    if (idle !== true) ev.ineligibleReason = idle === false ? 'agent not fully idle' : 'missing fullyIdle';
    else if (!ANTIGRAVITY_NORMAL.has(reason)) ev.ineligibleReason = reason ? `termination reason '${reason.slice(0, 40)}'` : 'missing termination reason';
    ev.normalCompletion = ev.ineligibleReason === null;
    return ev;
  },
  formatResponse(d: HookDecision): ProviderHookResponse {
    if (d.kind === 'REQUEST_CONTINUATION') return { stdout: JSON.stringify({ decision: 'continue', reason: d.reason }), exitCode: 0 };
    return { stdout: '', exitCode: 0 };
  },
};

export function adapterFor(name: string | undefined): AgentAdapter | null {
  switch (name) {
    case 'claude':
    case 'claude-code':
      return claudeAdapter;
    case 'codex':
      return codexAdapter;
    case 'antigravity':
      return antigravityAdapter;
    default:
      return null;
  }
}
