export const ENGINE_NAME = 'agentlens';
export const ENGINE_VERSION = '0.4.0-beta.0';
export const REPORT_SCHEMA_VERSION = 1 as const;

export type CheckStatus = 'VERIFIED' | 'FAILED' | 'UNVERIFIED' | 'NOT_RUN' | 'ERROR' | 'WAIVED';
export type Verdict = 'VERIFIED' | 'FAILED' | 'INCOMPLETE' | 'ERROR' | 'CANCELLED';
export type Severity = 'critical' | 'high' | 'medium' | 'low' | 'info';
export type FindingCategory = 'repairable' | 'human-review' | 'environment' | 'security-policy';

export type EvidenceSource =
  | 'observed_execution'
  | 'observed_git'
  | 'observed_artifact'
  | 'imported_ci'
  | 'imported_receipt'
  | 'agent_claim'
  | 'human_review';

export interface Evidence {
  schemaVersion: 1;
  id: string;
  runId: string;
  checkId: string;
  source: EvidenceSource;
  observedAt: string;
  subjectFingerprint: string;
  summary: string;
  sha256?: string;
  /** Relative to the run directory in the managed store. Never an arbitrary path. */
  relativePath?: string;
  producer: { name: string; version: string };
  redacted: boolean;
  truncated: boolean;
  data?: Record<string, unknown>;
}

export interface Finding {
  /** Stable code, e.g. F-SCOPE-DENIED */
  code: string;
  checkId?: string;
  severity: Severity;
  category: FindingCategory;
  message: string;
  /** Repo-relative paths or other safe identifiers. */
  subjects?: string[];
  /** Blocks verification regardless of the check's required flag. */
  blocking?: boolean;
}

export interface CheckResult {
  checkId: string;
  type: string;
  required: boolean;
  status: CheckStatus;
  summary: string;
  /** What a VERIFIED status of this check establishes, and what it does not. */
  assertion: string;
  limitations: string[];
  durationMs: number;
  evidenceIds: string[];
  findings: Finding[];
}

export interface CriterionResult {
  id: string;
  description: string;
  required: boolean;
  kind: 'automated' | 'manual';
  status: CheckStatus;
  requires: string[];
  reason: string;
}

export interface Subject {
  repoId: string;
  baseSha: string | null;
  headSha: string | null;
  branch: string | null;
  workingTreeHash: string;
  dirty: boolean;
}

export interface RunReport {
  schemaVersion: 1;
  runId: string;
  taskId: string | null;
  taskTitle: string | null;
  profile: string;
  /** True when the profile covers every required check of the policy (i.e. "full"). */
  profileCoversAllRequired: boolean;
  subject: Subject;
  subjectAfter: Subject | null;
  subjectStable: boolean;
  policyHash: string | null;
  taskHash: string | null;
  policyApproval: 'approved' | 'unapproved' | 'changed' | 'not-required';
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  verdict: Verdict;
  verdictReason: string;
  checks: CheckResult[];
  criteria: CriterionResult[];
  findings: Finding[];
  evidence: Evidence[];
  limitations: string[];
  trigger: { kind: 'cli' | 'hook' | 'mcp' | 'ci'; provider?: string; eventId?: string };
  engine: { name: string; version: string };
  humanAcceptance: null | { decision: string; by: string; at: string; rationale: string };
  claims?: ClaimComparison[];
}

export interface ClaimComparison {
  claim: string;
  kind: 'test-count' | 'command' | 'files' | 'build' | 'free-text';
  claimed: string;
  observed: string;
  status: 'CONSISTENT' | 'CONTRADICTED' | 'UNVERIFIED' | 'STALE';
  note: string;
}
