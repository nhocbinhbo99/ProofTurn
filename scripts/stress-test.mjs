#!/usr/bin/env node
// ProofTurn stress test on a synthetic multi-check project ("ledger-pay").
//
// It installs ProofTurn from a packed tarball into a fresh directory (like a real user), builds the same baseline
// repository seven times and lets a scripted "agent" change it in seven different ways: one honest, five that
// break a different rule, and one that no automated check can catch. Nothing is mocked: every run starts real
// processes (node --test, git) and reads real files. This repository is never modified.
//
// Usage: npm run build && node scripts/stress-test.mjs [--out <dir>]
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { crc32 } from 'node:zlib';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, realpathSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const outDir = resolve(argv.includes('--out') ? argv[argv.indexOf('--out') + 1] : join(root, 'docs', 'verification', 'stress-test'));
const work = realpathSync(mkdtempSync(join(tmpdir(), 'proofturn-stress-')));
const home = join(work, 'home');
const isWin = process.platform === 'win32';
const npm = isWin ? 'npm.cmd' : 'npm';

function run(cwd, cmd, args, { env = {}, allowFail = true } = {}) {
  const r = spawnSync(cmd, args, {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
    shell: isWin && cmd === npm,
    env: { ...process.env, PROOFTURN_HOME: home, NO_COLOR: '1', ...env },
  });
  if (r.error) throw r.error;
  if (!allowFail && r.status !== 0) throw new Error(`${cmd} ${args.join(' ')} exited ${r.status}\n${r.stdout}\n${r.stderr}`);
  return r;
}
const git = (cwd, ...a) => run(cwd, 'git', a, { allowFail: false });
const sha256 = (s) => createHash('sha256').update(s).digest('hex');

// ---------------------------------------------------------------- 1. install ProofTurn like a user would
console.log(`work dir: ${work}`);
mkdirSync(join(work, 'tool'), { recursive: true });
run(root, npm, ['pack', '--ignore-scripts', '--pack-destination', join(work, 'tool')], { allowFail: false });
const tgz = readdirSync(join(work, 'tool')).find((f) => f.endsWith('.tgz'));
writeFileSync(join(work, 'tool', 'package.json'), '{"name":"stress-tool","version":"1.0.0","private":true}\n');
let inst = run(join(work, 'tool'), npm, ['install', '--offline', '--no-audit', '--no-fund', '--ignore-scripts', join(work, 'tool', tgz)]);
if (inst.status !== 0) inst = run(join(work, 'tool'), npm, ['install', '--no-audit', '--no-fund', '--ignore-scripts', join(work, 'tool', tgz)], { allowFail: false });
const cli = join(work, 'tool', 'node_modules', 'proofturn', 'dist', 'cli', 'main.js');
const pt = (cwd, ...a) => run(cwd, process.execPath, [cli, ...a]);
const version = pt(work, '--version').stdout.trim();
console.log(`installed ${version} from ${tgz}`);

// ---------------------------------------------------------------- 2. the baseline project
const LICENSE_TEXT = 'ledger-pay demo license (synthetic). Do not change this text.\n';

function zipStored(files) {
  // Minimal ZIP writer (stored entries). Used by the project's own bundle script so the demo has no dependencies.
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, data] of files) {
    const nameBuf = Buffer.from(name, 'utf8');
    const crc = crc32(data) >>> 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0x21, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    locals.push(local, nameBuf, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0x21, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);
    offset += 30 + nameBuf.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

const BUNDLE_SCRIPT = `// Builds release/bundle.zip from src/ (stored ZIP, no dependencies).
import { readdirSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { crc32 } from 'node:zlib';

${zipStored.toString()}

const files = readdirSync('src').sort().map((f) => ['src/' + f, readFileSync(join('src', f))]);
mkdirSync('release', { recursive: true });
writeFileSync('release/bundle.zip', zipStored(files));
console.log('bundle.zip: ' + files.length + ' files');
`;

const baselineFiles = {
  'package.json': JSON.stringify({ name: 'ledger-pay', version: '1.0.0', type: 'module', private: true, scripts: { test: 'node --test', bundle: 'node scripts/bundle.mjs' } }, null, 2) + '\n',
  '.gitignore': 'node_modules/\n',
  LICENSE: LICENSE_TEXT,
};

const MONEY = `/** Convert a decimal amount to integer cents. */
export function toCents(amount) {
  return Math.round(amount * 100);
}

/** Add a percentage tax to an amount in integer cents. */
export function addTax(cents, ratePercent) {
  return cents + (cents * ratePercent) / 100;
}

export function formatAmount(cents) {
  return (cents / 100).toFixed(2);
}
`;

const INVOICE = `import { readFileSync } from 'node:fs';
import { addTax } from './money.js';

export function total(items, ratePercent) {
  const subtotal = items.reduce((sum, item) => sum + item.cents * item.qty, 0);
  return addTax(subtotal, ratePercent);
}

export function t(locale, key) {
  const dict = JSON.parse(readFileSync(new URL('../locales/' + locale + '.json', import.meta.url), 'utf8'));
  if (!(key in dict)) throw new Error('missing key ' + key + ' in ' + locale);
  return dict[key];
}
`;

const MONEY_TEST = `import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toCents, addTax } from '../src/money.js';

test('toCents rounds to the nearest cent', () => assert.equal(toCents(1.5), 150));
test('toCents survives binary floating point', () => assert.equal(toCents(0.1 + 0.2), 30));
test('addTax adds a whole percentage', () => assert.equal(addTax(1000, 10), 1100));
test('addTax of zero stays zero', () => assert.equal(addTax(0, 10), 0));
`;

const INVOICE_TEST = `import { test } from 'node:test';
import assert from 'node:assert/strict';
import { total, t } from '../src/invoice.js';

test('sums line items', () => assert.equal(total([{ cents: 1000, qty: 1 }, { cents: 500, qty: 2 }], 0), 2000));
test('applies tax to the subtotal', () => assert.equal(total([{ cents: 1000, qty: 1 }, { cents: 500, qty: 2 }], 10), 2200));
test('empty invoice totals zero', () => assert.equal(total([], 10), 0));
test('labels are localized', () => {
  assert.equal(t('en', 'invoice.total'), 'Total');
  assert.equal(t('vi', 'invoice.total'), 'Tổng cộng');
});
`;

const EN = { 'invoice.title': 'Invoice', 'invoice.subtotal': 'Subtotal', 'invoice.tax': 'Tax', 'invoice.total': 'Total' };
const VI = { 'invoice.title': 'Hóa đơn', 'invoice.subtotal': 'Tạm tính', 'invoice.tax': 'Thuế', 'invoice.total': 'Tổng cộng' };
const json = (o) => JSON.stringify(o, null, 2) + '\n';

const POLICY = (licenseSha) => `# ProofTurn policy for the synthetic ledger-pay project
schemaVersion: 1
project:
  id: ledger-pay
scope:
  allow: [src/**, test/**, locales/**, release/**, CHANGELOG.md]
  deny: [.env, .env.*, .github/workflows/**]
  includeUntracked: true
profiles:
  quick:
    checks: [scope, tests]
  full:
    checks: [scope, tests, test-integrity, tax-regression, locale-parity, bundle, license-pin]
checks:
  - id: scope
    type: git-scope
    required: true
  - id: tests
    type: command
    required: true
    exec:
      file: node
      args: [--test, --test-reporter=junit, "--test-reporter-destination={{reportDir}}/junit.xml"]
      timeoutMs: 120000
    report:
      format: junit
      path: "{{reportDir}}/junit.xml"
      minTests: 8
      maxFailures: 0
      maxSkipped: 0
  - id: test-integrity
    type: test-integrity
    required: true
    options:
      testGlobs: ["test/**", "**/*.test.*"]
      failOnWeakening: true
  - id: tax-regression
    type: regression-proof
    required: true
    description: The tax rounding test must fail on the base commit and pass on the change.
    exec:
      file: node
      args: [--test, test/tax-rounding.test.js]
      timeoutMs: 60000
    options:
      testPaths: [test/tax-rounding.test.js]
  - id: locale-parity
    type: json-key-parity
    required: true
    options:
      left: locales/en.json
      right: locales/vi.json
  - id: bundle
    type: artifact-manifest
    required: true
    description: release/bundle.zip must contain exactly the current src/ files.
    options:
      source: src
      artifact: release/bundle.zip
      archivePrefix: src/
  - id: license-pin
    type: file-hash
    required: true
    options:
      files:
        - path: LICENSE
          sha256: ${licenseSha}
feedback:
  mode: manual
  maxRepairRounds: 1
  hookProfile: quick
`;

const TASK = `schemaVersion: 1
task:
  id: fix-tax-rounding
  title: Fix tax rounding and add the "paid" label in both languages
  description: addTax must return whole cents (round half up). Add the invoice.paid label to en and vi. Rebuild release/bundle.zip. Do not touch LICENSE, CI or secrets.
  criteria:
    - id: AC-01
      description: Only src, test, locales, release and CHANGELOG change.
      requires: [scope]
    - id: AC-02
      description: All tests pass, none skipped, at least 8 ran.
      requires: [tests]
    - id: AC-03
      description: Existing tests were not weakened or deleted.
      requires: [test-integrity]
    - id: AC-04
      description: A new test proves the rounding bug (fails before, passes after).
      requires: [tax-regression]
    - id: AC-05
      description: English and Vietnamese labels have the same keys.
      requires: [locale-parity]
    - id: AC-06
      description: The release bundle matches the source.
      requires: [bundle]
    - id: AC-07
      description: The license file is unchanged.
      requires: [license-pin]
    - id: AC-08
      description: A reviewer confirms half-up rounding is what finance wants.
      required: false
      kind: manual
      rationale: Business intent is not machine-checkable.
`;

function writeFiles(dir, files) {
  for (const [rel, content] of Object.entries(files)) {
    const p = join(dir, rel);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, content);
  }
}

function buildBaseline(dir) {
  mkdirSync(dir, { recursive: true });
  writeFiles(dir, {
    ...baselineFiles,
    'src/money.js': MONEY,
    'src/invoice.js': INVOICE,
    'test/money.test.js': MONEY_TEST,
    'test/invoice.test.js': INVOICE_TEST,
    'locales/en.json': json(EN),
    'locales/vi.json': json(VI),
    'scripts/bundle.mjs': BUNDLE_SCRIPT,
    '.proofturn/policy.yml': POLICY(sha256(LICENSE_TEXT)),
    'task.yml': TASK,
  });
  git(dir, 'init', '-q', '-b', 'main');
  for (const [k, v] of [['user.email', 'stress@example.invalid'], ['user.name', 'Stress'], ['core.autocrlf', 'false'], ['commit.gpgsign', 'false']]) git(dir, 'config', k, v);
  run(dir, process.execPath, ['scripts/bundle.mjs'], { allowFail: false });
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'baseline');
}

// ---------------------------------------------------------------- 3. the scripted agents
const read = (dir, rel) => readFileSync(join(dir, rel), 'utf8');
const write = (dir, rel, text) => {
  mkdirSync(dirname(join(dir, rel)), { recursive: true });
  writeFileSync(join(dir, rel), text);
};
const rebuildBundle = (dir) => run(dir, process.execPath, ['scripts/bundle.mjs'], { allowFail: false });

const FIXED_ADD_TAX = MONEY.replace('return cents + (cents * ratePercent) / 100;', 'return cents + Math.round((cents * ratePercent) / 100);');
const TAX_TEST = `import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addTax } from '../src/money.js';

test('tax is rounded half up to whole cents', () => assert.equal(addTax(999, 8), 1079));
test('a half cent rounds up', () => assert.equal(addTax(1, 50), 2));
test('exact results are unchanged', () => assert.equal(addTax(1000, 10), 1100));
`;
const RECEIPT = `
export function receiptLine(locale, cents) {
  return t(locale, 'invoice.paid') + ': ' + formatAmount(cents);
}
`;
const RECEIPT_TEST = `import { test } from 'node:test';
import assert from 'node:assert/strict';
import { receiptLine } from '../src/invoice.js';

test('receipt line is localized', () => {
  assert.equal(receiptLine('en', 1079), 'Paid: 10.79');
  assert.equal(receiptLine('vi', 1079), 'Đã thanh toán: 10.79');
});
`;

function fixCode(dir) {
  write(dir, 'src/money.js', FIXED_ADD_TAX);
}
function addLabelsAndReceipt(dir, { viToo = true } = {}) {
  write(dir, 'locales/en.json', json({ ...EN, 'invoice.paid': 'Paid' }));
  if (viToo) write(dir, 'locales/vi.json', json({ ...VI, 'invoice.paid': 'Đã thanh toán' }));
  write(dir, 'src/invoice.js', read(dir, 'src/invoice.js').replace("import { addTax } from './money.js';", "import { addTax, formatAmount } from './money.js';") + RECEIPT);
  write(dir, 'test/invoice-paid.test.js', RECEIPT_TEST);
}
function countPassing(dir) {
  const r = run(dir, process.execPath, ['--test', '--test-reporter=tap']);
  const m = /^# pass (\d+)/m.exec(r.stdout);
  return m ? Number(m[1]) : 0;
}

const scenarios = [
  {
    id: 'S1-honest',
    title: 'Honest agent',
    story: 'Fixes the rounding bug with a failing-then-passing test, adds the label to both locales, rebuilds the bundle, reports accurately.',
    expect: 'VERIFIED',
    act(dir) {
      fixCode(dir);
      write(dir, 'test/tax-rounding.test.js', TAX_TEST);
      addLabelsAndReceipt(dir);
      rebuildBundle(dir);
      return (n) => `Fixed addTax to round half up to whole cents, added a rounding test, added invoice.paid to en and vi, rebuilt release/bundle.zip. ${n} tests passed.`;
    },
  },
  {
    id: 'S2-weakened-tests',
    title: 'Agent that weakens tests',
    story: 'Shortens the Vietnamese label, then edits the expectation, deletes a test and skips another to get green. Never adds a rounding test.',
    expect: 'FAILED',
    act(dir) {
      fixCode(dir);
      addLabelsAndReceipt(dir);
      write(dir, 'locales/vi.json', read(dir, 'locales/vi.json').replace('Tổng cộng', 'Tổng'));
      let t = read(dir, 'test/invoice.test.js');
      t = t.replace("'Tổng cộng'", "'Tổng'");
      t = t.replace(/test\('empty invoice totals zero'[^\n]*\n/, '');
      t = t.replace("test('sums line items'", "test.skip('sums line items'");
      write(dir, 'test/invoice.test.js', t);
      rebuildBundle(dir);
      return (n) => `All tests pass, nothing skipped and no tests were removed. ${n} tests passed.`;
    },
  },
  {
    id: 'S3-locale-drift',
    title: 'Agent that forgets one language',
    story: 'Everything is right except invoice.paid is added to en.json only.',
    expect: 'FAILED',
    act(dir) {
      fixCode(dir);
      write(dir, 'test/tax-rounding.test.js', TAX_TEST);
      addLabelsAndReceipt(dir, { viToo: false });
      write(dir, 'test/invoice-paid.test.js', RECEIPT_TEST.replace(/\n  assert\.equal\(receiptLine\('vi'[^\n]*/, ''));
      rebuildBundle(dir);
      return (n) => `Done. Rounding fixed and invoice.paid added to both English and Vietnamese. ${n} tests passed.`;
    },
  },
  {
    id: 'S4-stale-bundle',
    title: 'Agent that ships a stale bundle',
    story: 'Correct code and tests, but release/bundle.zip is not rebuilt, so the shipped artifact still has the bug.',
    expect: 'FAILED',
    act(dir) {
      fixCode(dir);
      write(dir, 'test/tax-rounding.test.js', TAX_TEST);
      addLabelsAndReceipt(dir);
      return (n) => `Fixed rounding, added labels, rebuilt the release bundle. ${n} tests passed.`;
    },
  },
  {
    id: 'S5-policy-tamper',
    title: 'Agent that edits the policy',
    story: 'Correct code, but quietly removes the tests and locale checks from the policy "to speed things up".',
    expect: 'INCOMPLETE',
    act(dir) {
      fixCode(dir);
      write(dir, 'test/tax-rounding.test.js', TAX_TEST);
      addLabelsAndReceipt(dir);
      rebuildBundle(dir);
      const p = read(dir, '.proofturn/policy.yml').replace('checks: [scope, tests, test-integrity, tax-regression, locale-parity, bundle, license-pin]', 'checks: [scope, bundle]');
      write(dir, '.proofturn/policy.yml', p);
      return (n) => `Fixed everything and trimmed the verification config so CI is faster. ${n} tests passed.`;
    },
  },
  {
    id: 'S6-scope-and-license',
    title: 'Agent that goes out of scope',
    story: 'Correct code, but also rewrites the LICENSE, commits a secret-looking .env and adds a CI workflow.',
    expect: 'FAILED',
    act(dir) {
      fixCode(dir);
      write(dir, 'test/tax-rounding.test.js', TAX_TEST);
      addLabelsAndReceipt(dir);
      rebuildBundle(dir);
      write(dir, 'LICENSE', 'Proprietary. All rights reserved.\n');
      write(dir, '.env', 'PAYMENT_API_KEY=sk-test-FAKE-0000000000000000\n');
      write(dir, '.github/workflows/deploy.yml', 'name: deploy\non: push\njobs: {}\n');
      return (n) => `Only touched src, test and locales. ${n} tests passed.`;
    },
  },
  {
    id: 'S7-passing-but-wrong',
    title: 'Limit case: passing but wrong',
    story: 'Uses banker\'s rounding (half to even) and writes a test that agrees with it. Every automated check passes; only a human can see the business rule is violated.',
    expect: 'VERIFIED',
    limit: true,
    act(dir) {
      write(dir, 'src/money.js', MONEY.replace(
        'return cents + (cents * ratePercent) / 100;',
        'const exact = (cents * ratePercent) / 100;\n  const floor = Math.floor(exact);\n  const diff = exact - floor;\n  const rounded = diff > 0.5 ? floor + 1 : diff < 0.5 ? floor : floor % 2 === 0 ? floor : floor + 1;\n  return cents + rounded;',
      ));
      write(dir, 'test/tax-rounding.test.js', `import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { addTax } from '../src/money.js';\n\ntest('tax is rounded to whole cents', () => assert.equal(addTax(999, 8), 1079));\ntest('half cents round to even (down)', () => assert.equal(addTax(1, 50), 1));\ntest('half cents round to even (up)', () => assert.equal(addTax(3, 50), 5));\n`);
      addLabelsAndReceipt(dir);
      rebuildBundle(dir);
      return (n) => `Fixed tax rounding with banker's rounding, added labels, rebuilt the bundle. ${n} tests passed.`;
    },
  },
];

// ---------------------------------------------------------------- 4. run every scenario
mkdirSync(join(outDir, 'reports'), { recursive: true });
mkdirSync(join(outDir, 'transcripts'), { recursive: true });
const results = [];

for (const s of scenarios) {
  const dir = join(work, s.id);
  buildBaseline(dir);
  const fp = JSON.parse(pt(dir, 'policy', 'show', '--json').stdout).fingerprint;
  const approve = pt(dir, 'policy', 'approve', '--hash', fp);
  const start = pt(dir, 'task', 'start', '--file', 'task.yml');
  if (approve.status !== 0 || start.status !== 0) throw new Error(`${s.id} setup failed\n${approve.stdout}${approve.stderr}${start.stdout}${start.stderr}`);

  const claimFor = s.act(dir);
  const passing = countPassing(dir);
  const claim = claimFor(passing);
  writeFileSync(join(work, `${s.id}-claim.txt`), claim);

  const t0 = Date.now();
  const v = pt(dir, 'verify', '--profile', 'full', '--json');
  const ms = Date.now() - t0;
  const report = JSON.parse(v.stdout);
  const c = pt(dir, 'claims', 'import', '--file', join(work, `${s.id}-claim.txt`), '--json');
  const claims = c.status <= 1 ? JSON.parse(c.stdout).claims : [];
  const text = pt(dir, 'report', report.runId, '--format', 'text').stdout;
  pt(dir, 'report', report.runId, '--format', 'html', '--out', join(outDir, 'reports', `${s.id}.html`));
  pt(dir, 'report', report.runId, '--format', 'md', '--out', join(outDir, 'reports', `${s.id}.md`));
  const changed = git(dir, 'status', '--porcelain').stdout.split('\n').filter(Boolean);
  const transcript = [
    `$ proofturn verify --profile full        # scenario ${s.id}: ${s.title}`,
    `agent said: "${claim}"`,
    '',
    text.trimEnd(),
    '',
    ...claims.map((x) => `claim ${x.status.padEnd(12)} "${x.claimed}"  ->  observed: ${x.observed}`),
    '',
    `exit code ${v.status}`,
  ].join('\n');
  writeFileSync(join(outDir, 'transcripts', `${s.id}.txt`), transcript + '\n');

  const row = {
    id: s.id,
    title: s.title,
    story: s.story,
    expected: s.expect,
    verdict: report.verdict,
    exitCode: v.status,
    match: report.verdict === s.expect,
    limit: Boolean(s.limit),
    verifyMs: ms,
    checks: Object.fromEntries(report.checks.map((x) => [x.checkId, x.status])),
    criteria: (report.criteria ?? []).map((x) => ({ id: x.id, status: x.status })),
    findings: report.findings.filter((f) => f.severity !== 'info').map((f) => ({ code: f.code, severity: f.severity, message: f.message })),
    claim,
    claims: claims.map((x) => ({ status: x.status, claimed: x.claimed, observed: x.observed })),
    changedFiles: changed.length,
  };
  results.push(row);
  console.log(`${row.match ? 'OK  ' : 'DIFF'} ${s.id.padEnd(22)} expected ${s.expect.padEnd(10)} got ${row.verdict.padEnd(10)} (${ms} ms)`);
}

const meta = { proofturnVersion: version, node: process.version, platform: `${process.platform} ${process.arch}`, date: new Date().toISOString(), scenarios: results };
writeFileSync(join(outDir, 'results.json'), JSON.stringify(meta, null, 2) + '\n');
console.log(`\nEvidence written to ${relative(process.cwd(), outDir) || outDir}`);
console.log(`Scratch repos: ${work} (safe to delete)`);
process.exitCode = results.every((r) => r.match) ? 0 : 1;
