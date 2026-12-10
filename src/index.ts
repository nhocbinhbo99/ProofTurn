/**
 * ProofTurn library entry point. The CLI (`proofturn`) is the primary interface; this module exposes the
 * same engine for tools that want to run verification or read reports programmatically.
 *
 * Stability: pre-1.0. Exported names follow semver from 1.0; report JSON follows `schemas/run-report.schema.json`.
 */
export { verify, openWorkspace, defaultProfile, type VerifyOptions, type Workspace } from './core/orchestrator.js';
export { computeVerdict, evaluateCriteria, exitCodeFor } from './core/verdict.js';
export {
  ENGINE_NAME,
  ENGINE_VERSION,
  REPORT_SCHEMA_VERSION,
  type RunReport,
  type CheckResult,
  type CriterionResult,
  type Evidence,
  type Finding,
  type Verdict,
  type CheckStatus,
  type Severity,
} from './core/types.js';
export { loadPolicy, validatePolicyObject, validateTaskObject, parseStrictYaml, POLICY_REL } from './policy/load.js';
export { policySchema, taskSchema, type Policy, type TaskFile, type CheckConfig } from './policy/schema.js';
export { approvalFingerprint, approvalState, portablePolicyHash } from './policy/approval.js';
export { extractClaims, compareClaims } from './claims/claims.js';
export { renderMarkdown } from './reports/markdown.js';
export { renderHtml } from './reports/html.js';
