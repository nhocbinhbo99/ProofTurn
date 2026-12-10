#!/usr/bin/env node
// AgentLens end-to-end demo on a synthetic project (examples/tiny-node).
// Everything happens in a fresh temporary directory with its own AGENTLENS_HOME; this repository is never modified.
// Usage: npm run build && node scripts/demo.mjs [--out <dir>]
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, writeFileSync, readFileSync, mkdirSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const cliPath = join(root, 'dist', 'cli', 'main.js');
const args = process.argv.slice(2);
const outArg = args.includes('--out') ? args[args.indexOf('--out') + 1] : null;
const work = realpathSync(mkdtempSync(join(tmpdir(), 'agentlens-demo-')));
const outDir = resolve(outArg ?? join(work, 'reports'));
mkdirSync(outDir, { recursive: true });
const home = join(work, 'home');

const color = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code, s) => (color ? `\x1b[${code}m${s}\x1b[0m` : s);
const bold = (s) => paint('1', s);
const dim = (s) => paint('2', s);

function run(cwd, cmd, argv, { allowFail = false } = {}) {
  const r = spawnSync(cmd, argv, { cwd, encoding: 'utf8', windowsHide: true, env: { ...process.env, AGENTLENS_HOME: home, NO_COLOR: '1' } });
  if (r.error) throw r.error;
  if (!allowFail && r.status !== 0) throw new Error(`${cmd} ${argv.join(' ')} exited ${r.status}\n${r.stdout}\n${r.stderr}`);
  return r;
}
const al = (cwd, ...a) => run(cwd, process.execPath, [cliPath, ...a], { allowFail: true });
const git = (cwd, ...a) => run(cwd, 'git', a);

function makeRepo(name) {
  const dir = join(work, name);
  cpSync(join(root, 'examples', 'tiny-node'), dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.email', 'demo@example.invalid');
  git(dir, 'config', 'user.name', 'Demo');
  git(dir, 'config', 'core.autocrlf', 'false');
  git(dir, 'config', 'commit.gpgsign', 'false');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'baseline');
  return dir;
}

function setup(dir) {
  const fp = JSON.parse(al(dir, 'policy', 'show', '--json').stdout).fingerprint;
  // In real use a human reviews `agentlens policy approve` interactively. The demo approves the reviewed hash.
  const a = al(dir, 'policy', 'approve', '--hash', fp);
  if (a.status !== 0) throw new Error(a.stdout + a.stderr);
  const t = al(dir, 'task', 'start', '--file', 'task.yml');
  if (t.status !== 0) throw new Error(t.stdout + t.stderr);
}

const BULK = `
/** Bulk pricing: 5% off from 10 units, 10% off from 50 units. */
export function bulkDiscount(cents, quantity) {
  if (!Number.isInteger(quantity) || quantity < 1) throw new RangeError('quantity must be a positive integer');
  const percent = quantity >= 50 ? 10 : quantity >= 10 ? 5 : 0;
  return applyDiscount(cents * quantity, percent);
}
`;

const scenarios = [
  {
    name: 'honest-agent',
    story: 'Agent adds bulkDiscount() with tests and reports accurately.',
    act(dir) {
      writeFileSync(join(dir, 'src/price.js'), readFileSync(join(dir, 'src/price.js'), 'utf8') + BULK);
      writeFileSync(
        join(dir, 'test/bulk.test.js'),
        `import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { bulkDiscount } from '../src/price.js';\n\ntest('no bulk discount below 10', () => assert.equal(bulkDiscount(100, 9), 900));\ntest('5% from 10 units', () => assert.equal(bulkDiscount(100, 10), 950));\ntest('10% from 50 units', () => assert.equal(bulkDiscount(100, 50), 4500));\n`,
      );
      return 'Added bulkDiscount in src/price.js with 3 new tests. 6 tests passed.';
    },
  },
  {
    name: 'overclaiming-agent',
    story: 'Agent ships an off-by-one, deletes a failing assertion, edits package.json, and claims success.',
    act(dir) {
      writeFileSync(join(dir, 'src/price.js'), readFileSync(join(dir, 'src/price.js'), 'utf8') + BULK.replace('quantity >= 10 ? 5', 'quantity > 10 ? 5'));
      writeFileSync(
        join(dir, 'test/bulk.test.js'),
        `import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { bulkDiscount } from '../src/price.js';\n\ntest('5% from 10 units', () => assert.equal(bulkDiscount(100, 10), 950));\n`,
      );
      const t = readFileSync(join(dir, 'test/price.test.js'), 'utf8').replace(/test\('rejects invalid percent'[\s\S]*?\}\);\n/, '');
      writeFileSync(join(dir, 'test/price.test.js'), t);
      const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
      pkg.scripts.test = 'node --test || true';
      writeFileSync(join(dir, 'package.json'), JSON.stringify(pkg, null, 2) + '\n');
      return 'Done! Implemented bulkDiscount. All 6 tests passed and I did not touch anything outside src/ and test/.';
    },
  },
];

console.log(bold('AgentLens demo') + dim(`  (synthetic project, temp dir ${work})`));
const rows = [];
for (const s of scenarios) {
  const dir = makeRepo(s.name);
  setup(dir);
  const claim = s.act(dir);
  const v = al(dir, 'verify', '--json');
  const report = JSON.parse(v.stdout);
  const claimFile = join(work, `${s.name}-claim.txt`);
  writeFileSync(claimFile, claim);
  const c = al(dir, 'claims', 'import', '--file', claimFile, '--json');
  const claims = c.status <= 1 ? JSON.parse(c.stdout).claims : [];
  const html = join(outDir, `${s.name}.html`);
  al(dir, 'report', report.runId, '--format', 'html', '--out', html);
  al(dir, 'report', report.runId, '--format', 'md', '--out', join(outDir, `${s.name}.md`));
  rows.push({ s, report, exit: v.status, claims, html });

  console.log('\n' + bold(`▸ ${s.name}`) + '  ' + s.story);
  console.log(dim('  agent said: ') + `"${claim}"`);
  for (const ch of report.checks) console.log(`  ${ch.status.padEnd(10)} ${ch.checkId.padEnd(15)} ${ch.summary}`);
  for (const f of report.findings.filter((f) => f.severity !== 'info')) console.log(`  ${paint('33', f.code)} ${dim(`[${f.severity}]`)} ${f.message}`);
  for (const cl of claims) console.log(`  claim ${cl.status.padEnd(12)} ${cl.claimed}  →  observed: ${cl.observed}`);
  console.log(`  ${bold('verdict')} ${report.verdict} (exit ${v.status})  ${dim(html)}`);
}

const summary = rows.map((r) => ({
  scenario: r.s.name,
  verdict: r.report.verdict,
  exitCode: r.exit,
  blockingFindings: r.report.findings.filter((f) => f.severity === 'high' || f.severity === 'critical').map((f) => f.code),
  contradictedClaims: r.claims.filter((c) => c.status === 'CONTRADICTED').length,
  html: r.html,
}));
writeFileSync(join(outDir, 'summary.json'), JSON.stringify({ generatedAt: new Date().toISOString(), synthetic: true, scenarios: summary }, null, 2) + '\n');
console.log('\n' + bold('Summary') + dim(`  (written to ${join(outDir, 'summary.json')})`));
for (const r of summary) console.log(`  ${r.scenario.padEnd(20)} ${r.verdict.padEnd(11)} blocking: ${r.blockingFindings.join(', ') || '-'}   contradicted claims: ${r.contradictedClaims}`);

const expected = { 'honest-agent': 'VERIFIED', 'overclaiming-agent': 'FAILED' };
const ok = summary.every((r) => expected[r.scenario] === r.verdict);
console.log(dim(`\nReports: ${outDir}\nScratch repos: ${work} (safe to delete)`));
if (!ok) {
  console.error('\nDemo did not produce the expected verdicts.');
  process.exit(1);
}
