import type { CheckStatus, RunReport, Verdict } from '../core/types.js';

/** HTML-escape every untrusted string. Used for all report text (file names, logs, findings). */
export function esc(s: unknown): string {
  return String(s ?? '').replace(/[&<>"'`]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;' })[ch]!);
}

const SYMBOL: Record<CheckStatus | Verdict, string> = {
  VERIFIED: '✔',
  FAILED: '✖',
  UNVERIFIED: '?',
  NOT_RUN: '–',
  ERROR: '!',
  WAIVED: '~',
  INCOMPLETE: '◐',
  CANCELLED: '■',
};

function badge(s: CheckStatus | Verdict): string {
  return `<span class="b b-${esc(s.toLowerCase())}"><span aria-hidden="true">${SYMBOL[s]}</span> ${esc(s)}</span>`;
}

export const REPORT_CSS = `
:root{--bg:#fbfaf7;--fg:#1d1d1b;--muted:#6b6a64;--line:#e4e1d8;--card:#fff;--ok:#1f7a3a;--bad:#b42318;--warn:#a15c07;--na:#6b6a64;--accent:#28466b}
@media (prefers-color-scheme:dark){:root{--bg:#141412;--fg:#ecebe6;--muted:#a3a19a;--line:#2f2e2a;--card:#1c1c19;--ok:#5cc27a;--bad:#ff7a6b;--warn:#f0b44c;--na:#9a988f;--accent:#8fb3e0}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.55 ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
main{max-width:1080px;margin:0 auto;padding:32px 20px 64px}h1{font-size:22px;margin:0 0 4px}h2{font-size:16px;margin:32px 0 10px;letter-spacing:.02em;text-transform:uppercase;color:var(--muted)}
.meta{color:var(--muted);font-size:13px}.verdict{display:flex;gap:16px;align-items:center;padding:18px 20px;border:1px solid var(--line);border-radius:10px;background:var(--card);margin:20px 0}
.verdict .big{font-size:20px;font-weight:650}.b{display:inline-flex;gap:6px;align-items:center;font-weight:600;font-size:12.5px;padding:2px 8px;border-radius:999px;border:1px solid currentColor;white-space:nowrap}
.b-verified{color:var(--ok)}.b-failed,.b-error{color:var(--bad)}.b-unverified,.b-incomplete,.b-waived{color:var(--warn)}.b-not_run,.b-cancelled{color:var(--na)}
table{width:100%;border-collapse:collapse;background:var(--card);border:1px solid var(--line);border-radius:10px;overflow:hidden}th,td{text-align:left;padding:9px 12px;border-bottom:1px solid var(--line);vertical-align:top}
td>code{white-space:nowrap}th{font-size:12px;color:var(--muted);font-weight:600}tr:last-child td{border-bottom:0}code,pre{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:12.5px}
pre{white-space:pre-wrap;word-break:break-word;background:var(--card);border:1px solid var(--line);border-radius:8px;padding:12px;max-height:360px;overflow:auto}
.f{border-left:3px solid var(--warn);padding:8px 12px;margin:8px 0;background:var(--card);border-radius:0 8px 8px 0}.f.high,.f.critical{border-color:var(--bad)}.f.info,.f.low{border-color:var(--line)}
.muted{color:var(--muted)}ul.subj{margin:4px 0 0 16px;padding:0;font-size:13px}details{margin:6px 0}summary{cursor:pointer}a{color:var(--accent)}
@media print{body{background:#fff}.verdict,table,pre{break-inside:avoid}}
`;

export function renderHtml(r: RunReport, evidenceText: Record<string, string> = {}): string {
  const rows = (cells: string[]): string => `<tr>${cells.map((c) => `<td>${c}</td>`).join('')}</tr>`;
  const criteria = r.criteria.length
    ? `<h2>Acceptance criteria</h2><table><thead><tr><th>ID</th><th>Criterion</th><th>Required</th><th>Status</th><th>Evidence basis</th></tr></thead><tbody>${r.criteria
        .map((c) => rows([`<code>${esc(c.id)}</code>`, esc(c.description), c.required ? 'yes' : 'no', badge(c.status), `<span class="muted">${esc(c.reason)}</span>`]))
        .join('')}</tbody></table>`
    : `<h2>Acceptance criteria</h2><p class="muted">No task contract was active, so no requirement could be verified.</p>`;
  const checks = `<h2>Checks</h2><table><thead><tr><th>Check</th><th>Type</th><th>Required</th><th>Status</th><th>Summary</th><th>Time</th></tr></thead><tbody>${r.checks
    .map((c) =>
      rows([
        `<code>${esc(c.checkId)}</code>`,
        esc(c.type),
        c.required ? 'yes' : 'no',
        badge(c.status),
        `${esc(c.summary)}<details><summary class="muted">What this proves</summary><p>${esc(c.assertion)}</p><ul>${c.limitations.map((l) => `<li class="muted">${esc(l)}</li>`).join('')}</ul></details>`,
        `${c.durationMs} ms`,
      ]),
    )
    .join('')}</tbody></table>`;
  const findings = r.findings.length
    ? `<h2>Findings</h2>${r.findings
        .map(
          (f) =>
            `<div class="f ${esc(f.severity)}"><code>${esc(f.code)}</code> <span class="muted">${esc(f.severity)} · ${esc(f.category)}${f.checkId ? ` · ${esc(f.checkId)}` : ''}${f.blocking ? ' · blocking' : ''}</span><div>${esc(f.message)}</div>${
              f.subjects?.length ? `<ul class="subj">${f.subjects.slice(0, 20).map((s) => `<li><code>${esc(s)}</code></li>`).join('')}${f.subjects.length > 20 ? `<li class="muted">… ${f.subjects.length - 20} more</li>` : ''}</ul>` : ''
            }</div>`,
        )
        .join('')}`
    : '';
  const claims = r.claims?.length
    ? `<h2>Agent claims vs observed</h2><table><thead><tr><th>Claim</th><th>Claimed</th><th>Observed</th><th>Status</th><th>Note</th></tr></thead><tbody>${r.claims
        .map((c) => rows([esc(c.claim), esc(c.claimed), esc(c.observed), `<span class="b">${esc(c.status)}</span>`, `<span class="muted">${esc(c.note)}</span>`]))
        .join('')}</tbody></table>`
    : '';
  const evidence = `<h2>Evidence</h2>${r.evidence
    .map(
      (e) =>
        `<details id="${esc(e.id)}"><summary><code>${esc(e.id)}</code> <span class="muted">${esc(e.source)}</span> — ${esc(e.summary)}${e.redacted ? ' <span class="muted">(redacted)</span>' : ''}${e.truncated ? ' <span class="muted">(truncated)</span>' : ''}</summary>` +
        `<p class="muted">observed ${esc(e.observedAt)} · subject ${esc(e.subjectFingerprint.slice(0, 16))}${e.sha256 ? ` · sha256 ${esc(e.sha256.slice(0, 16))}…` : ''}</p>` +
        (evidenceText[e.id] !== undefined ? `<pre>${esc(evidenceText[e.id])}</pre>` : '') +
        (e.data ? `<pre>${esc(JSON.stringify(e.data, null, 2).slice(0, 20000))}</pre>` : '') +
        `</details>`,
    )
    .join('')}`;
  const limitations = `<h2>Limitations</h2><ul>${r.limitations.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">
<title>ProofTurn ${esc(r.runId)} — ${esc(r.verdict)}</title><style>${REPORT_CSS}</style></head><body><main>
<h1>ProofTurn verification report</h1>
<div class="meta"><code>${esc(r.runId)}</code> · ${esc(r.startedAt)} · ${r.durationMs} ms · engine ${esc(r.engine.version)} · trigger ${esc(r.trigger.kind)}${r.trigger.provider ? `/${esc(r.trigger.provider)}` : ''}</div>
<section class="verdict" aria-label="Verdict"><div class="big">${badge(r.verdict)}</div><div>${esc(r.verdictReason)}</div></section>
<table><tbody>
${rows(['<b>Task</b>', r.taskId ? `<code>${esc(r.taskId)}</code> — ${esc(r.taskTitle)}` : '<span class="muted">none</span>'])}
${rows(['<b>Profile</b>', `${esc(r.profile)}${r.profileCoversAllRequired ? '' : ' <span class="muted">(omits required checks — not a full verification)</span>'}`])}
${rows(['<b>Base</b>', `<code>${esc(r.subject.baseSha ?? 'none')}</code>`])}
${rows(['<b>Head</b>', `<code>${esc(r.subject.headSha ?? 'none')}</code> ${esc(r.subject.branch ?? '(detached)')}`])}
${rows(['<b>Working tree</b>', `<code>${esc(r.subject.workingTreeHash)}</code> ${r.subject.dirty ? 'dirty' : 'clean'}${r.subjectStable ? '' : ' — <b>changed during run (stale)</b>'}`])}
${rows(['<b>Policy</b>', `${esc(r.policyApproval)} <code>${esc((r.policyHash ?? '').slice(0, 16))}</code>`])}
${rows(['<b>Human decision</b>', r.humanAcceptance ? esc(`${r.humanAcceptance.decision} by ${r.humanAcceptance.by}: ${r.humanAcceptance.rationale}`) : '<span class="muted">pending (a verdict is not an acceptance)</span>'])}
</tbody></table>
${criteria}${checks}${findings}${claims}${evidence}${limitations}
<p class="muted">Generated offline by ProofTurn. No external resources are loaded by this file.</p>
</main></body></html>`;
}
