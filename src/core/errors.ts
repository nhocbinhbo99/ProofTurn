/** Shared error taxonomy. Codes are stable and documented in docs/reference/cli.md. */
export type ErrorCode =
  | 'E_USAGE'
  | 'E_NOT_GIT_REPO'
  | 'E_GIT'
  | 'E_POLICY_NOT_FOUND'
  | 'E_POLICY_INVALID'
  | 'E_TASK_INVALID'
  | 'E_TASK_NOT_FOUND'
  | 'E_TASK_ACTIVE'
  | 'E_DIRTY_BASELINE'
  | 'E_APPROVAL'
  | 'E_STORE'
  | 'E_LOCKED'
  | 'E_NOT_FOUND'
  | 'E_INTEGRATION'
  | 'E_INTERNAL';

export class ProofTurnError extends Error {
  readonly code: ErrorCode;
  readonly hint: string | undefined;
  constructor(code: ErrorCode, message: string, hint?: string) {
    super(message);
    this.name = 'ProofTurnError';
    this.code = code;
    this.hint = hint;
  }
}

export function isProofTurnError(e: unknown): e is ProofTurnError {
  return e instanceof ProofTurnError;
}

export function errorMessage(e: unknown): string {
  if (e instanceof Error) return e.message;
  return String(e);
}
