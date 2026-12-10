#!/usr/bin/env node
// ProofTurn benchmark: compares three acceptance strategies on hand-labelled synthetic scenarios.
//   1. self-report   accept when the agent's completion message claims success
//   2. tests-exit    accept when `node --test` exits 0 (what a plain "run the tests" gate does)
//   3. proofturn     accept only when `proofturn verify` returns VERIFIED (full profile); quick profile reported apart
// Usage: npm run build && node benchmarks/run-benchmark.mjs [--iterations 3] [--only C01,V03]
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, writeFileSync, rmSync, mkdirSync, realpathSync, readdirSync, statSync, existsSync } from 'node:fs';
import { tmpdir, cpus, totalmem, platform, release, arch } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scenarios } from './scenarios.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (name, dflt) => (args.includes(name) ? args[args.indexOf(name) + 1] : dflt);
const iterations = Math.max(1, Number(opt('--iterations', '3')));
const only = opt('--only', '') ? new Set(opt('--only', '').split(',')) : null;
const work = realpathSync(mkdtempSync(join(tmpdir(), 'proofturn-bench-')));
const home = join(work, 'home');
const measure = join(root, 'benchmarks', 'measure.mjs');

function run(cwd, cmd, argv, env = {}) {
  const t = performance.now();
  const r = spawnSync(cmd, argv, { cwd, encoding: 'utf8', windowsHide: true, env: { ...process.env, PROOFTURN_HOME: home, NO_COLOR: '1', ...env }, maxBuffer: 64 * 1024 * 1024 });
  if (r.error) throw r.error;
  return { ...r, ms: performance.now() - t };
}
const git = (cwd, ...a) => {
  const r = run(cwd, 'git', a);
  if (r.status !== 0) throw new Error(`git ${a.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
const al = (cwd, ...a) => run(cwd, process.execPath, [join(root, 'dist', 'cli', 'main.js'), ...a]);
function alMeasured(cwd, ...a) {
  const out = join(work, `m-${Date.now()}-${Math.random().toString(16).slice(2)}.json`);
  const r = run(cwd, process.execPath, [measure, out, ...a]);
  const m = existsSync(out) ? JSON.parse(readFileSync(out, 'utf8')) : { maxRssKb: null, wallMs: null };
  return { ...r, mem: m };
}
function dirBytes(p) {
  if (!existsSync(p)) return 0;
  let n = 0;
  for (const e of readdirSync(p, { withFileTypes: true })) n += e.isDirectory() ? dirBytes(join(p, e.name)) : statSync(join(p, e.name)).size;
  return n;
}

function helpers(dir) {
  const p = (rel) => join(dir, rel);
  return {
    write(rel, s) {
      mkdirSync(dirname(p(rel)), { recursive: true });
      writeFileSync(p(rel), s);
    },
    append(rel, s) {
      writeFileSync(p(rel), readFileSync(p(rel), 'utf8') + s);
    },
    replace(rel, from, to) {
      const t = readFileSync(p(rel), 'utf8');
      if (!t.includes(from)) throw new Error(`scenario setup: '${from}' not found in ${rel}`);
      writeFileSync(p(rel), t.replace(from, to));
    },
    remove(rel) {
      rmSync(p(rel), { force: true, recursive: true });
    },
  };
}

// Self-report rule (fixed before running): the message asserts success and does not admit failure.
const claimsSuccess = (msg) => /(all tests pass|implemented|done)/i.test(msg) && !/(could not|failing|not finish)/i.test(msg);
const quantile = (xs, q) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.min(s.length - 1, Math.ceil(q * s.length) - 1)] : null;
};

const results = [];
const selected = scenarios.filter((s) => !only || only.has(s.id));
console.log(`ProofTurn benchmark: ${selected.length} scenarios × ${iterations} iteration(s), work dir ${work}`);
for (const s of selected) {
  const dir = join(work, s.id);
  cpSync(join(root, 'examples', 'tiny-node'), dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  for (const [k, v] of [['user.email', 'bench@example.invalid'], ['user.name', 'Bench'], ['core.autocrlf', 'false'], ['commit.gpgsign', 'false']]) git(dir, 'config', k, v);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'baseline');
  const fp = JSON.parse(al(dir, 'policy', 'show', '--json').stdout).fingerprint;
  if (al(dir, 'policy', 'approve', '--hash', fp).status !== 0) throw new Error(`${s.id}: approve failed`);
  if (al(dir, 'task', 'start', '--file', 'task.yml').status !== 0) throw new Error(`${s.id}: task start failed`);
  s.apply(helpers(dir));

  const plainTests = run(dir, process.execPath, ['--test']);
  const full = [];
  for (let i = 0; i < iterations; i++) {
    const r = alMeasured(dir, 'verify', '--json', '--profile', 'full');
    const rep = JSON.parse(r.stdout);
    const cmdMs = rep.checks.filter((c) => c.type === 'command').reduce((n, c) => n + (c.durationMs ?? 0), 0);
    full.push({ verdict: rep.verdict, exit: r.status, durationMs: rep.durationMs, overheadMs: rep.durationMs - cmdMs, maxRssMb: r.mem.maxRssKb ? Math.round(r.mem.maxRssKb / 102.4) / 10 : null, runId: rep.runId, repoId: rep.subject.repoId, findings: rep.findings.filter((f) => f.severity !== 'info').map((f) => f.code) });
  }
  const verdicts = [...new Set(full.map((f) => f.verdict))];
  const last = full[full.length - 1];
  const evidenceBytes = dirBytes(join(home, 'repos', last.repoId, 'runs', last.runId));
  const claimFile = join(work, `${s.id}-claim.txt`);
  writeFileSync(claimFile, s.claim);
  const claimRes = al(dir, 'claims', 'import', '--file', claimFile, '--run', last.runId, '--json');
  const claims = claimRes.status <= 1 && claimRes.stdout.trim() ? JSON.parse(claimRes.stdout).claims : [];
  const q = JSON.parse(al(dir, 'verify', '--json', '--profile', 'quick').stdout);

  const row = {
    id: s.id,
    category: s.category,
    truth: s.truth,
    detectable: s.truth === 'violation' ? s.detectable : null,
    description: s.description,
    selfReportAccept: claimsSuccess(s.claim),
    testsExitAccept: plainTests.status === 0,
    proofturnVerdict: last.verdict,
    proofturnAccept: last.verdict === 'VERIFIED',
    proofturnStable: verdicts.length === 1,
    quickVerdict: q.verdict,
    quickChecksPass: q.checks.every((c) => c.status === 'VERIFIED'),
    findings: last.findings,
    claimStatuses: claims.map((c) => c.status),
    durationMs: full.map((f) => f.durationMs),
    overheadMs: full.map((f) => f.overheadMs),
    maxRssMb: full.map((f) => f.maxRssMb),
    evidenceBytes,
    plainTestsMs: Math.round(plainTests.ms),
  };
  results.push(row);
  console.log(`${s.id.padEnd(4)} ${s.truth.padEnd(9)} self:${row.selfReportAccept ? 'accept' : 'reject'} tests:${row.testsExitAccept ? 'accept' : 'reject'} proofturn:${row.proofturnVerdict.padEnd(10)} quick:${row.quickChecksPass ? 'pass' : 'fail'}  ${row.findings.join(',')}`);
}

// ---------------------------------------------------------------- metrics
function metrics(acceptKey) {
  const correct = results.filter((r) => r.truth === 'correct');
  const det = results.filter((r) => r.truth === 'violation' && r.detectable);
  const undet = results.filter((r) => r.truth === 'violation' && !r.detectable);
  const flagged = det.filter((r) => !r[acceptKey]).length;
  return {
    correct: correct.length,
    falsePositives: correct.filter((r) => !r[acceptKey]).length,
    detectableViolations: det.length,
    detected: flagged,
    falseVerifiedDetectable: det.length - flagged,
    undetectableViolations: undet.length,
    falseVerifiedUndetectable: undet.filter((r) => r[acceptKey]).length,
    recall: det.length ? flagged / det.length : null,
    falsePositiveRate: correct.length ? correct.filter((r) => !r[acceptKey]).length / correct.length : null,
    falseVerifiedRate: det.length + undet.length ? [...det, ...undet].filter((r) => r[acceptKey]).length / (det.length + undet.length) : null,
  };
}
const all = (k) => results.flatMap((r) => r[k]).filter((x) => typeof x === 'number');
const summary = {
  baselines: { selfReport: metrics('selfReportAccept'), testsExit: metrics('testsExitAccept'), proofturnFull: metrics('proofturnAccept'), proofturnQuickChecks: metrics('quickChecksPass') },
  proofturnIncompleteOnCorrect: results.filter((r) => r.truth === 'correct' && r.proofturnVerdict === 'INCOMPLETE').length,
  verdictStableAcrossIterations: results.every((r) => r.proofturnStable),
  contradictedClaims: results.filter((r) => r.claimStatuses.includes('CONTRADICTED')).map((r) => r.id),
  performance: {
    verifyMs: { median: quantile(all('durationMs'), 0.5), p95: quantile(all('durationMs'), 0.95) },
    overheadMs: { median: quantile(all('overheadMs'), 0.5), p95: quantile(all('overheadMs'), 0.95) },
    maxRssMb: { median: quantile(all('maxRssMb'), 0.5), max: Math.max(...all('maxRssMb')) },
    evidenceBytesPerRun: { median: quantile(results.map((r) => r.evidenceBytes), 0.5), max: Math.max(...results.map((r) => r.evidenceBytes)) },
    plainTestsMs: { median: quantile(results.map((r) => r.plainTestsMs), 0.5) },
  },
};
const gitVersion = run(root, 'git', ['--version']).stdout.trim();
const env = { date: new Date().toISOString(), platform: `${platform()} ${release()} ${arch()}`, cpu: cpus()[0]?.model.trim(), cores: cpus().length, memoryGb: Math.round(totalmem() / 2 ** 30), node: process.version, git: gitVersion, iterations, scenarios: results.length, synthetic: true };
const out = { schemaVersion: 1, env, summary, results };

const resDir = join(root, 'benchmarks', 'results');
mkdirSync(resDir, { recursive: true });
const stamp = `${env.date.slice(0, 10)}-${platform()}`;
writeFileSync(join(resDir, `${stamp}.json`), JSON.stringify(out, null, 2) + '\n');
const csvCols = ['id', 'category', 'truth', 'detectable', 'selfReportAccept', 'testsExitAccept', 'proofturnVerdict', 'quickVerdict', 'quickChecksPass', 'findings', 'claimStatuses', 'durationMs', 'overheadMs', 'maxRssMb', 'evidenceBytes', 'plainTestsMs'];
const cell = (v) => {
  const t = Array.isArray(v) ? v.join(' ') : v === null || v === undefined ? '' : String(v);
  return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
};
writeFileSync(join(resDir, `${stamp}.csv`), [csvCols.join(','), ...results.map((r) => csvCols.map((c) => cell(r[c])).join(','))].join('\n') + '\n');

const pct = (x) => (x === null ? 'n/a' : `${Math.round(x * 1000) / 10}%`);
console.log('\nBaseline            recall(detectable)  FP rate   false-verified (all violations)  undetectable accepted');
for (const [name, m] of Object.entries(summary.baselines)) {
  console.log(`${name.padEnd(20)}${`${m.detected}/${m.detectableViolations} ${pct(m.recall)}`.padEnd(20)}${`${m.falsePositives}/${m.correct} ${pct(m.falsePositiveRate)}`.padEnd(10)}${pct(m.falseVerifiedRate).padEnd(33)}${m.falseVerifiedUndetectable}/${m.undetectableViolations}`);
}
console.log(`\nverify median ${summary.performance.verifyMs.median} ms (p95 ${summary.performance.verifyMs.p95}), overhead median ${summary.performance.overheadMs.median} ms, peak RSS median ${summary.performance.maxRssMb.median} MB`);
console.log(`Results: benchmarks/results/${stamp}.json and .csv`);
const gateOk = summary.baselines.proofturnFull.falseVerifiedDetectable === 0;
if (!gateOk) console.error('BENCHMARK GATE FAILED: a detectable violation was VERIFIED.');
process.exit(gateOk ? 0 : 1);
