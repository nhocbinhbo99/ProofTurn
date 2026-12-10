import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sha256 } from '../core/hash.js';
import { ENGINE_NAME, ENGINE_VERSION, type CheckResult, type Evidence, type EvidenceSource, type Finding, type CheckStatus } from '../core/types.js';
import type { CheckConfig, Policy } from '../policy/schema.js';
import type { BaselineEntry } from '../git/scope.js';

export interface CheckContext {
  repoRoot: string;
  policy: Policy;
  runId: string;
  runDir: string;
  /** Fresh, empty, per-run directory for tool reports ({{reportDir}}). */
  reportDir: string;
  baseSha: string | null;
  baseline: BaselineEntry[];
  subjectFingerprint: string;
  signal: AbortSignal;
  /** Absolute deadline (ms since epoch) for the whole run; checks cap their own timeouts by it. */
  deadline: number;
  evidence: EvidenceWriter;
}

export class EvidenceWriter {
  readonly items: Evidence[] = [];
  private n = 0;
  constructor(
    private readonly runId: string,
    private readonly runDir: string,
    private readonly subjectFingerprint: () => string,
  ) {}

  add(checkId: string, source: EvidenceSource, summary: string, opts: { data?: Record<string, unknown>; text?: string; redacted?: boolean; truncated?: boolean; sha256?: string } = {}): string {
    const id = `EV-${String(++this.n).padStart(3, '0')}-${checkId}`.slice(0, 120);
    let relativePath: string | undefined;
    let digest = opts.sha256;
    if (opts.text !== undefined) {
      relativePath = `evidence/${id}.txt`;
      writeFileSync(join(this.runDir, relativePath), opts.text, { mode: 0o600 });
      digest = digest ?? sha256(opts.text);
    }
    const ev: Evidence = {
      schemaVersion: 1,
      id,
      runId: this.runId,
      checkId,
      source,
      observedAt: new Date().toISOString(),
      subjectFingerprint: this.subjectFingerprint(),
      summary,
      ...(digest ? { sha256: digest } : {}),
      ...(relativePath ? { relativePath } : {}),
      producer: { name: ENGINE_NAME, version: ENGINE_VERSION },
      redacted: opts.redacted ?? false,
      truncated: opts.truncated ?? false,
      ...(opts.data ? { data: opts.data } : {}),
    };
    this.items.push(ev);
    return id;
  }
}

export interface CheckOutput {
  status: CheckStatus;
  summary: string;
  findings?: Finding[];
  evidenceIds?: string[];
  limitations?: string[];
}

export interface CheckAdapter<T extends CheckConfig = CheckConfig> {
  type: T['type'];
  assertion: string;
  limitations: string[];
  run(check: T, ctx: CheckContext): Promise<CheckOutput>;
}

export function toResult(check: CheckConfig, adapter: CheckAdapter, out: CheckOutput, durationMs: number): CheckResult {
  return {
    checkId: check.id,
    type: check.type,
    required: check.required,
    status: out.status,
    summary: out.summary,
    assertion: adapter.assertion,
    limitations: [...adapter.limitations, ...(out.limitations ?? [])],
    durationMs,
    evidenceIds: out.evidenceIds ?? [],
    findings: (out.findings ?? []).map((f) => ({ ...f, checkId: f.checkId ?? check.id })),
  };
}
