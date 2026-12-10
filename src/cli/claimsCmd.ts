import { readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { AgentLensError } from '../core/errors.js';
import { openWorkspace } from '../core/orchestrator.js';
import { extractClaims, compareClaims } from '../claims/claims.js';
import { workingTreeState } from '../git/snapshot.js';
import { loadRun, type Flags } from './commands.js';
import type { Out } from './io.js';

export function cmdClaimsImport(out: Out, flags: Flags): number {
  const file = typeof flags.file === 'string' ? flags.file : undefined;
  if (!file) throw new AgentLensError('E_USAGE', 'claims import requires --file <completion-report.txt|.md|.json>.');
  const abs = resolve(process.cwd(), file);
  if (statSync(abs).size > 256 * 1024) throw new AgentLensError('E_USAGE', 'Claim file larger than 256 KiB.');
  let text = readFileSync(abs, 'utf8');
  try {
    const j = JSON.parse(text) as { text?: string; message?: string };
    if (typeof j.text === 'string') text = j.text;
    else if (typeof j.message === 'string') text = j.message;
  } catch {
    /* plain text */
  }
  const ws = openWorkspace(process.cwd());
  const runId = typeof flags.run === 'string' ? flags.run : ws.store.listRuns()[0]?.runId;
  if (!runId) throw new AgentLensError('E_NOT_FOUND', 'No run to compare against. Run `agentlens verify` first.');
  const run = loadRun(ws.store, runId);
  const claims = extractClaims(text);
  const comparisons = compareClaims(claims, run, workingTreeState(ws.root).fingerprint);
  ws.store.write({ schemaVersion: 1, importedAt: new Date().toISOString(), source: 'agent_claim', claims: comparisons }, 'runs', runId, 'claims.json');
  if (out.json) out.data({ runId, claims: comparisons });
  else {
    out.info(`Compared ${comparisons.length} claim(s) with ${runId} (claims are untrusted input; only observed evidence counts):`);
    for (const c of comparisons) out.info(`  ${c.status.padEnd(12)} ${c.kind.padEnd(10)} claimed: ${c.claimed} | observed: ${c.observed}`);
    if (!comparisons.length) out.info('  No checkable claims found (free text stays UNVERIFIED).');
  }
  return comparisons.some((c) => c.status === 'CONTRADICTED') ? 1 : 0;
}
