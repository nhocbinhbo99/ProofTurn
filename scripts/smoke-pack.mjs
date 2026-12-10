#!/usr/bin/env node
// Packaging smoke test (plan T33): pack the built package, install the tarball into a fresh directory without
// network (npm --offline, from the local cache), and run a full verify on a copy of examples/tiny-node using only
// the installed package. Usage: npm run build && node scripts/smoke-pack.mjs
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readdirSync, realpathSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const work = realpathSync(mkdtempSync(join(tmpdir(), 'agentlens-pack-')));
const isWin = process.platform === 'win32';
const npm = isWin ? 'npm.cmd' : 'npm';

function run(cwd, cmd, args, env = {}) {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', windowsHide: true, shell: isWin && cmd === npm, env: { ...process.env, ...env } });
  if (r.error) throw r.error;
  return r;
}
function must(r, what) {
  if (r.status !== 0) {
    console.error(`${what} failed (exit ${r.status})\n${r.stdout}\n${r.stderr}`);
    process.exit(1);
  }
  return r;
}

const t0 = Date.now();
must(run(root, npm, ['pack', '--pack-destination', work, '--silent']), 'npm pack');
const tgz = readdirSync(work).find((f) => f.endsWith('.tgz'));
const tgzPath = join(work, tgz);
const sha = createHash('sha256').update(readFileSync(tgzPath)).digest('hex');
console.log(`packed ${tgz} sha256=${sha}`);

const consumer = join(work, 'consumer');
cpSync(join(root, 'examples', 'tiny-node'), consumer, { recursive: true });
must(run(consumer, npm, ['install', '--offline', '--no-audit', '--no-fund', '--ignore-scripts', '--save-dev', tgzPath]), 'offline install');
const cli = join(consumer, 'node_modules', '@agentlens-dev', 'cli', 'dist', 'cli', 'main.js');
const home = join(work, 'home');
const al = (...a) => run(consumer, process.execPath, [cli, ...a], { AGENTLENS_HOME: home, NO_COLOR: '1' });

const ver = must(al('--version'), 'version').stdout.trim();
must(run(consumer, 'git', ['init', '-q', '-b', 'main']), 'git init');
for (const [k, v] of [['user.email', 'smoke@example.invalid'], ['user.name', 'Smoke'], ['core.autocrlf', 'false'], ['commit.gpgsign', 'false']]) must(run(consumer, 'git', ['config', k, v]), 'git config');
writeFileSync(join(consumer, '.gitignore'), 'node_modules/\n');
must(run(consumer, 'git', ['add', '-A']), 'git add');
must(run(consumer, 'git', ['commit', '-q', '-m', 'baseline']), 'git commit');
const fp = JSON.parse(must(al('policy', 'show', '--json'), 'policy show').stdout).fingerprint;
must(al('policy', 'approve', '--hash', fp), 'approve');
must(al('task', 'start', '--file', 'task.yml'), 'task start');
writeFileSync(join(consumer, 'src', 'price.js'), readFileSync(join(consumer, 'src', 'price.js'), 'utf8') + '\nexport const VERSION = 1;\n');
const v = al('verify', '--json');
const report = JSON.parse(v.stdout);
const doctor = al('doctor', '--json');
const result = {
  package: tgz,
  sha256: sha,
  version: ver,
  installedOffline: true,
  verdict: report.verdict,
  exitCode: v.status,
  doctorExit: doctor.status,
  seconds: Math.round((Date.now() - t0) / 100) / 10,
  workDir: work,
};
console.log(JSON.stringify(result, null, 2));
process.exit(report.verdict === 'VERIFIED' && v.status === 0 ? 0 : 1);
