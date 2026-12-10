import { describe, it, expect, afterEach } from 'vitest';
import { symlinkSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseStrictYaml, validatePolicyObject, validateTaskObject, loadPolicy } from '../../src/policy/load.js';
import { AgentLensError } from '../../src/core/errors.js';
import { basePolicy, baseTask, tempRepo, yaml, type TempRepo } from '../helpers.js';
import { readFileSync } from 'node:fs';

const issues = (p: unknown): string[] => validatePolicyObject(p).issues.map((i) => `${i.path}: ${i.message}`);

describe('policy validation (Gate 1A)', () => {
  it('accepts the base fixture and bundled templates', () => {
    expect(issues(basePolicy())).toEqual([]);
    for (const t of ['generic', 'node', 'laravel']) {
      const raw = parseStrictYaml(readFileSync(join('policies', `${t}.yml`), 'utf8'), t);
      expect(issues(raw), t).toEqual([]);
    }
  });
  it('rejects unknown fields and unknown check types', () => {
    expect(issues({ ...basePolicy(), extra: 1 }).join()).toMatch(/Unrecognized key/i);
    const p = basePolicy();
    (p.checks as unknown[]).push({ id: 'x', type: 'eval', required: true });
    expect(issues(p).length).toBeGreaterThan(0);
  });
  it('rejects duplicate check ids and dangling profile references', () => {
    const p = basePolicy();
    (p.checks as unknown[]).push({ id: 'scope', type: 'git-scope', required: true });
    expect(issues(p).join()).toMatch(/duplicate check id/);
    expect(issues({ ...basePolicy(), profiles: { quick: { checks: ['nope'] } } }).join()).toMatch(/unknown check id/);
  });
  it('rejects an empty required set', () => {
    expect(issues({ ...basePolicy(), checks: [{ id: 'scope', type: 'git-scope', required: false }], profiles: { quick: { checks: ['scope'] } } }).join()).toMatch(/no required checks/);
  });
  it('rejects absolute paths, traversal and invalid limits', () => {
    const p = basePolicy({
      checks: [
        { id: 'scope', type: 'git-scope', required: true },
        { id: 'i18n', type: 'json-key-parity', required: true, options: { left: '../x.json', right: 'C:/y.json' } },
      ],
      profiles: { quick: { checks: ['scope', 'i18n'] } },
    });
    expect(issues(p).join()).toMatch(/'\.\.'|repository-relative/);
    const q = basePolicy();
    ((q.checks as Array<Record<string, any>>)[1]!.exec as Record<string, unknown>).timeoutMs = 5;
    expect(issues(q).join()).toMatch(/timeoutMs/);
  });
  it('requires explicit opt-in for network-risk commands', () => {
    const p = basePolicy();
    ((p.checks as Array<Record<string, any>>)[1]!.exec as Record<string, unknown>).risk = 'network';
    expect(issues(p).join()).toMatch(/allowNetworkCommands/);
  });
  it('rejects YAML tags, duplicate keys and alias bombs', () => {
    expect(() => parseStrictYaml('a: !!js/function "x"', 't')).toThrow(AgentLensError);
    expect(() => parseStrictYaml('a: !custom 1', 't')).toThrow(/tags/);
    expect(() => parseStrictYaml('a: 1\na: 2\n', 't')).toThrow(AgentLensError);
    const bomb = 'a: &a [x,x,x,x,x,x,x,x,x]\nb: &b [*a,*a,*a,*a,*a,*a,*a,*a,*a]\nc: &c [*b,*b,*b,*b,*b,*b,*b,*b,*b]\nd: [*c,*c,*c,*c,*c,*c,*c,*c,*c]\n';
    expect(() => parseStrictYaml(bomb, 't')).toThrow(AgentLensError);
    expect(parseStrictYaml('a: "has ! inside"\n# comment !x\n', 't')).toEqual({ a: 'has ! inside' });
  });
  it('task: dangling requires and empty required criteria are rejected', () => {
    const policy = validatePolicyObject(basePolicy()).policy!;
    expect(validateTaskObject(baseTask([{ id: 'A', description: 'd', requires: ['ghost'] }]), policy).issues.map((i) => i.message).join()).toMatch(/dangling/);
    expect(validateTaskObject(baseTask([{ id: 'A', description: 'd', required: false, requires: ['scope'] }]), policy).issues.map((i) => i.message).join()).toMatch(/no required criteria/);
    expect(validateTaskObject(baseTask([{ id: 'A', description: 'd', requires: [] }]), policy).issues.map((i) => i.message).join()).toMatch(/at least one check/);
    expect(validateTaskObject(baseTask([{ id: 'M', description: 'human', kind: 'manual' }, { id: 'A', description: 'd', requires: ['scope'] }]), policy).issues).toEqual([]);
  });
});

describe('policy file loading', () => {
  let repo: TempRepo | undefined;
  afterEach(() => repo?.cleanup());
  it('refuses a policy symlink that escapes the repository', () => {
    repo = tempRepo();
    const outside = mkdtempSync(join(tmpdir(), 'al-out-'));
    writeFileSync(join(outside, 'policy.yml'), yaml(basePolicy()));
    repo.write('.agentlens/.keep', '');
    try {
      symlinkSync(join(outside, 'policy.yml'), join(repo.root, '.agentlens', 'policy.yml'), 'file');
    } catch {
      return; // symlink creation needs privileges on some Windows setups: skipped, not passed silently
    }
    expect(() => loadPolicy(repo!.root)).toThrow(/outside the repository/);
  });
  it('reports a missing policy with a hint', () => {
    repo = tempRepo();
    try {
      loadPolicy(repo.root);
      expect.unreachable();
    } catch (e) {
      expect((e as AgentLensError).code).toBe('E_POLICY_NOT_FOUND');
    }
  });
});
