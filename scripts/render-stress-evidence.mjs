#!/usr/bin/env node
// Renders the stress-test evidence (results.json, transcripts, HTML reports) into PNG screenshots with headless Chrome.
// The transcripts are the real captured stdout of `proofturn report --format text`; this script only draws them.
// Usage: node scripts/render-stress-evidence.mjs [--dir docs/verification/stress-test] [--chrome <path>]
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, readdirSync, existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (name, dflt) => (args.includes(name) ? args[args.indexOf(name) + 1] : dflt);
const dir = resolve(opt('--dir', join(root, 'docs', 'verification', 'stress-test')));
const chrome = opt('--chrome', process.env.CHROME_PATH ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe');
if (!existsSync(chrome)) throw new Error(`Chrome not found at ${chrome}; pass --chrome <path>`);
const shots = join(dir, 'screenshots');
mkdirSync(shots, { recursive: true });
const tmp = mkdtempSync(join(tmpdir(), 'proofturn-render-'));
const data = JSON.parse(readFileSync(join(dir, 'results.json'), 'utf8'));

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const COLORS = { VERIFIED: '#4cd08a', FAILED: '#ff6b6b', INCOMPLETE: '#f0c14b', UNVERIFIED: '#f0c14b', NOT_RUN: '#9aa3b2', ERROR: '#ff6b6b', CONTRADICTED: '#ff6b6b', CONSISTENT: '#4cd08a', WAIVED: '#9aa3b2' };

function shot(htmlPath, pngPath, width, height) {
  const r = spawnSync(chrome, ['--headless=new', '--disable-gpu', '--no-first-run', '--hide-scrollbars', '--force-device-scale-factor=2', `--window-size=${width},${height}`, `--screenshot=${pngPath}`, pathToFileURL(htmlPath).href], { encoding: 'utf8', windowsHide: true });
  if (r.error) throw r.error;
}

// ---- 1. terminal transcripts
for (const f of readdirSync(join(dir, 'transcripts')).filter((x) => x.endsWith('.txt'))) {
  const id = f.replace('.txt', '');
  const text = readFileSync(join(dir, 'transcripts', f), 'utf8').trimEnd();
  const lines = text.split('\n');
  const body = esc(text).replace(/\b(VERIFIED|FAILED|INCOMPLETE|UNVERIFIED|NOT_RUN|ERROR|CONTRADICTED|CONSISTENT|WAIVED)\b/g, (m) => `<b style="color:${COLORS[m]}">${m}</b>`);
  const html = `<!doctype html><meta charset="utf-8"><style>
body{margin:0;background:#0f1115;font-family:Consolas,'Cascadia Mono',monospace;color:#d7dbe3}
.bar{background:#1b1f27;padding:10px 18px;color:#8a93a3;font:14px Segoe UI,Arial,sans-serif;border-bottom:1px solid #2a303b}
pre{margin:0;padding:18px 22px;font-size:15px;line-height:1.5;white-space:pre-wrap;word-break:break-word}
.cap{padding:10px 22px 16px;color:#7d8596;font:13px Segoe UI,Arial,sans-serif}
</style><div class="bar">ProofTurn ${esc(data.proofturnVersion)} · ${esc(id)} · captured output</div><pre>${body}</pre>
<div class="cap">Real stdout of the installed CLI (proofturn report --format text) plus claims import; rendered to an image. Node ${esc(data.node)}, ${esc(data.platform)}.</div>`;
  const hp = join(tmp, `${id}.html`);
  writeFileSync(hp, html);
  shot(hp, join(shots, `terminal-${id}.png`), 1100, 70 + lines.length * 23 + 70);
}

// ---- 2. summary matrix
const allChecks = [...new Set(data.scenarios.flatMap((s) => Object.keys(s.checks)))];
const head = ['Scenario', ...allChecks, 'Verdict', 'Expected'];
const rows = data.scenarios
  .map((s) => {
    const cells = allChecks.map((c) => {
      const v = s.checks[c];
      return v ? `<td style="color:${COLORS[v]}">${v === 'VERIFIED' ? '✓' : v === 'NOT_RUN' ? '–' : '✗'}</td>` : '<td style="color:#555">·</td>';
    });
    const ok = s.match ? '✓' : '✗';
    return `<tr><td class="name"><b>${esc(s.id)}</b><br><span>${esc(s.title)}</span></td>${cells.join('')}<td style="color:${COLORS[s.verdict]};font-weight:700">${s.verdict}</td><td>${s.expected} ${ok}</td></tr>`;
  })
  .join('');
const summary = `<!doctype html><meta charset="utf-8"><style>
body{margin:0;background:#0f1115;color:#e8eaee;font-family:Segoe UI,Arial,sans-serif;padding:34px 40px}
h1{font-size:30px;margin:0 0 6px}p{color:#9aa3b2;margin:0 0 22px;font-size:16px}
table{border-collapse:collapse;width:100%}th,td{padding:11px 10px;border-bottom:1px solid #262b35;text-align:center;font-size:17px}
th{color:#8a93a3;font-weight:600;font-size:13px;text-transform:uppercase;letter-spacing:.5px}td.name{text-align:left}td.name span{color:#9aa3b2;font-size:14px}
th:first-child{text-align:left}.note{margin-top:20px;color:#9aa3b2;font-size:14px;line-height:1.5}
</style><h1>ProofTurn stress test: ledger-pay</h1>
<p>Seven scripted agents change the same synthetic project. Installed from the packed tarball, ${esc(data.proofturnVersion)}, Node ${esc(data.node)}, ${esc(data.platform)}.</p>
<table><tr>${head.map((h) => `<th>${esc(h)}</th>`).join('')}</tr>${rows}</table>
<div class="note">✓ check passed · ✗ check failed · – not run (policy changed after approval) · S7 is a limit case: every automated check passes, a human must still review the business rule.</div>`;
const sp = join(tmp, 'summary.html');
writeFileSync(sp, summary);
shot(sp, join(shots, 'summary.png'), 1500, 140 + data.scenarios.length * 74 + 150);

// ---- 3. HTML reports
for (const id of ['S1-honest', 'S2-weakened-tests', 'S5-policy-tamper', 'S6-scope-and-license', 'S7-passing-but-wrong']) {
  const rp = join(dir, 'reports', `${id}.html`);
  if (existsSync(rp)) shot(rp, join(shots, `report-${id}.png`), 1100, 1700);
}
console.log(`Screenshots written to ${shots}`);
