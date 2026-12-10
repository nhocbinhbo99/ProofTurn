export type Provider = 'claude-code' | 'codex' | 'antigravity';

export interface NormalizedHookEvent {
  provider: Provider;
  event: 'stop' | 'session-start' | 'interrupt' | 'other';
  rawEventName: string;
  sessionId: string | null;
  turnId: string | null;
  /** Provider says this stop already follows a hook-requested continuation. */
  continuationActive: boolean;
  /** Normal end of an agent turn with nothing running; false/unknown means "do not continue". */
  normalCompletion: boolean | null;
  /** Why we consider it ineligible (cancel, error, background work, missing fields...). */
  ineligibleReason: string | null;
  cwd: string | null;
  permissionMode: string | null;
  /** Length/hash of the last assistant message; the text itself is never stored. */
  lastMessage: { length: number; sha256: string } | null;
  lastMessageText: string | null;
}

export type HookDecision =
  | { kind: 'ALLOW_STOP'; note?: string }
  | { kind: 'ADVISORY_ONLY'; message: string }
  | { kind: 'REQUEST_CONTINUATION'; reason: string };

export interface ProviderHookResponse {
  stdout: string;
  exitCode: number;
}

export interface AgentAdapter {
  readonly provider: Provider;
  /** Repo-relative config file the installer edits. */
  readonly configFile: string;
  normalizeEvent(raw: unknown, eventArg: string): NormalizedHookEvent;
  formatResponse(decision: HookDecision): ProviderHookResponse;
}
