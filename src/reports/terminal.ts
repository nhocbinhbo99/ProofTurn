import type { CheckStatus, RunReport, Verdict } from '../core/types.js';

const useColor = (): boolean => !process.env.NO_COLOR && process.stdout.isTTY === true && process.env.TERM !== 'dumb';

const COLORS: Record<string, string> = { green: '32', red: '31', yellow: '33', gray: '90', bold: '1', cyan: '36' };
function c(color: keyof typeof COLORS, s: string): string {
  return useColor() ? `\x1b[${COLORS[color]}m${s}\x1b[0m` : s;
}

const ICON: Record<CheckStatus | Verdict, string> = {
  VERIFIED: '[OK]  ',
  FAILED: '[FAIL]',
  UNVERIFIED: '[??]  ',
  NOT_RUN: '[--]  ',
  ERROR: '[ERR] ',
  WAIVED: '[WAIV]',
  INCOMPLETE: '[INC] ',
  CANCELLED: '[CANC]',
};

function tone(s: CheckStatus | Verdict): keyof typeof COLORS {
  if (s === 'VERIFIED') return 'green';
  if (s === 'FAILED' || s === 'ERROR') return 'red';
  if (s === 'NOT_RUN' || s === 'CANCELLED') return 'gray';
  return 'yellow';
}

export function label(s: CheckStatus | Verdict): string {
  return c(tone(s), `${ICON[s]} ${s}`);
}

export function renderTerminal(r: RunReport, opts: { reportPath?: string } = {}): string {
  const L: string[] = [];
  L.push(c('bold', `ProofTurn ${r.runId}`) + `  profile=${r.profile}  ${r.durationMs} ms`);
  L.push(`Task:    ${r.taskId ? `${r.taskId} — ${r.taskTitle}` : c('yellow', '(no active task)')}`);
  L.push(`Subject: base ${short(r.subject.baseSha)}  head ${short(r.subject.headSha)}${r.subject.branch ? ` (${r.subject.branch})` : ' (detached)'}  tree ${r.subject.workingTreeHash.slice(0, 12)}${r.subject.dirty ? ' dirty' : ''}`);
  L.push(`Policy:  ${r.policyApproval}  ${r.policyHash ? r.policyHash.slice(0, 16) : ''}`);
  L.push('');
  L.push(c('bold', 'Checks'));
  for (const ch of r.checks) {
    L.push(`  ${label(ch.status)}  ${ch.checkId}${ch.required ? '' : c('gray', ' (optional)')}  ${c('gray', ch.summary)}`);
  }
  if (r.criteria.length) {
    L.push('');
    L.push(c('bold', 'Acceptance criteria'));
    for (const cr of r.criteria) {
      L.push(`  ${label(cr.status)}  ${cr.id}${cr.required ? '' : c('gray', ' (optional)')}  ${cr.description}`);
      L.push(`           ${c('gray', cr.reason)}`);
    }
  }
  const notable = r.findings.filter((f) => f.severity !== 'info');
  if (notable.length) {
    L.push('');
    L.push(c('bold', 'Findings'));
    for (const f of notable.slice(0, 30)) {
      L.push(`  ${c(f.severity === 'critical' || f.severity === 'high' ? 'red' : 'yellow', f.code)} [${f.severity}/${f.category}]${f.checkId ? ` ${f.checkId}:` : ''} ${f.message}`);
      for (const s of (f.subjects ?? []).slice(0, 5)) L.push(`      - ${s}`);
      if ((f.subjects?.length ?? 0) > 5) L.push(`      … ${f.subjects!.length - 5} more`);
    }
    if (notable.length > 30) L.push(`  … ${notable.length - 30} more findings in the report`);
  }
  L.push('');
  L.push(`Verdict: ${label(r.verdict)}  ${r.verdictReason}`);
  if (!r.profileCoversAllRequired) L.push(c('yellow', `Note: profile '${r.profile}' omits required checks; this is not a full task verification.`));
  if (opts.reportPath) L.push(c('gray', `Report:  ${opts.reportPath}`));
  L.push(c('gray', `Next:    proofturn report ${r.runId} --format html`));
  return L.join('\n');
}

function short(s: string | null): string {
  return s ? s.slice(0, 12) : '(none)';
}
