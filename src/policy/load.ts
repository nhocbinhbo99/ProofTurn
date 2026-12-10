import { lstatSync, readFileSync, realpathSync, existsSync } from 'node:fs';
import { join, relative, isAbsolute, resolve } from 'node:path';
import { parseDocument } from 'yaml';
import type { ZodError } from 'zod';
import { ProofTurnError } from '../core/errors.js';
import { fingerprint } from '../core/hash.js';
import { policySchema, taskSchema, type Policy, type TaskFile } from './schema.js';

export const POLICY_REL = '.proofturn/policy.yml';
export const TASK_REL = '.proofturn/task.yml';
const MAX_YAML_BYTES = 1024 * 1024;

export interface Issue {
  path: string;
  message: string;
}

export function formatZodError(err: ZodError): Issue[] {
  return err.issues.map((i) => ({ path: i.path.map(String).join('.') || '(root)', message: i.message }));
}

/** Read a file that must resolve inside `root` (symlink escapes rejected). */
export function readInsideRoot(root: string, file: string, maxBytes: number): string {
  const abs = isAbsolute(file) ? file : resolve(root, file);
  if (!existsSync(abs)) throw new ProofTurnError('E_NOT_FOUND', `File not found: ${file}`);
  const realRoot = realpathSync(root);
  const real = realpathSync(abs);
  const rel = relative(realRoot, real);
  if (rel.startsWith('..') || isAbsolute(rel)) {
    throw new ProofTurnError('E_POLICY_INVALID', `Refusing to read ${file}: resolves outside the repository (symlink/junction escape).`);
  }
  const st = lstatSync(real);
  if (!st.isFile()) throw new ProofTurnError('E_POLICY_INVALID', `${file} is not a regular file.`);
  if (st.size > maxBytes) throw new ProofTurnError('E_POLICY_INVALID', `${file} is larger than ${maxBytes} bytes.`);
  return readFileSync(real, 'utf8');
}

/** Strict YAML: YAML 1.2 core schema, unique keys, no custom tags, bounded aliases, warnings are errors. */
export function parseStrictYaml(text: string, label: string): unknown {
  if (Buffer.byteLength(text, 'utf8') > MAX_YAML_BYTES) {
    throw new ProofTurnError('E_POLICY_INVALID', `${label}: YAML larger than ${MAX_YAML_BYTES} bytes.`);
  }
  if (/(^|[\s[{,])!(?!\s)/m.test(stripYamlStrings(text))) {
    throw new ProofTurnError('E_POLICY_INVALID', `${label}: YAML tags (!tag) are not allowed.`);
  }
  const doc = parseDocument(text, { schema: 'core', uniqueKeys: true, prettyErrors: false, strict: true });
  const problems = [...doc.errors, ...doc.warnings];
  if (problems.length > 0) {
    const first = problems[0]!;
    throw new ProofTurnError('E_POLICY_INVALID', `${label}: invalid YAML: ${first.message.split('\n')[0]}`);
  }
  try {
    return doc.toJS({ maxAliasCount: 50 });
  } catch (e) {
    throw new ProofTurnError('E_POLICY_INVALID', `${label}: ${(e as Error).message}`);
  }
}

/** Remove quoted scalars and comments so the tag scan doesn't trip on '!' inside strings. */
function stripYamlStrings(text: string): string {
  return text
    .replace(/"(?:[^"\\\n]|\\.)*"/g, '""')
    .replace(/'(?:[^'\n]|'')*'/g, "''")
    .replace(/(^|\s)#.*$/gm, '$1');
}

export interface LoadedPolicy {
  policy: Policy;
  /** Hash of the resolved policy object only (approval fingerprint adds executables). */
  contentHash: string;
  path: string;
}

export function validatePolicyObject(raw: unknown): { policy?: Policy; issues: Issue[] } {
  const parsed = policySchema.safeParse(raw);
  if (!parsed.success) return { issues: formatZodError(parsed.error) };
  const policy = parsed.data;
  const issues: Issue[] = [];
  const ids = new Set<string>();
  for (const [i, c] of policy.checks.entries()) {
    if (ids.has(c.id)) issues.push({ path: `checks.${i}.id`, message: `duplicate check id '${c.id}'` });
    ids.add(c.id);
    if (c.type === 'command' && c.report && c.report.path.startsWith('{{reportDir}}') === false) {
      // repo-relative report paths must be declared as generated so scope does not flag them
      const declared = policy.scope.generatedPaths.length > 0;
      if (!declared) {
        issues.push({
          path: `checks.${i}.report.path`,
          message: 'repo-relative report paths must be covered by scope.generatedPaths (prefer {{reportDir}}/...)',
        });
      }
    }
    if (c.type === 'command' && c.exec.risk === 'network' && !policy.trust.allowNetworkCommands) {
      issues.push({ path: `checks.${i}.exec.risk`, message: "risk 'network' requires trust.allowNetworkCommands: true" });
    }
  }
  for (const [name, prof] of Object.entries(policy.profiles)) {
    const seen = new Set<string>();
    for (const id of prof.checks) {
      if (!ids.has(id)) issues.push({ path: `profiles.${name}.checks`, message: `unknown check id '${id}'` });
      if (seen.has(id)) issues.push({ path: `profiles.${name}.checks`, message: `duplicate check id '${id}' in profile` });
      seen.add(id);
    }
    if (prof.checks.length === 0) issues.push({ path: `profiles.${name}.checks`, message: 'profile has no checks' });
  }
  if (!policy.profiles[policy.feedback.hookProfile]) {
    issues.push({ path: 'feedback.hookProfile', message: `unknown profile '${policy.feedback.hookProfile}'` });
  }
  if (!policy.checks.some((c) => c.required)) {
    issues.push({ path: 'checks', message: 'policy has no required checks (an empty required set cannot verify anything)' });
  }
  return issues.length ? { issues } : { policy, issues };
}

export function loadPolicy(root: string, file = POLICY_REL): LoadedPolicy {
  const abs = join(root, file);
  if (!existsSync(abs)) {
    throw new ProofTurnError('E_POLICY_NOT_FOUND', `No policy at ${file}.`, 'Run `proofturn init` to scaffold one.');
  }
  const raw = parseStrictYaml(readInsideRoot(root, file, MAX_YAML_BYTES), file);
  const { policy, issues } = validatePolicyObject(raw);
  if (!policy) {
    throw new ProofTurnError(
      'E_POLICY_INVALID',
      `${file} is invalid:\n` + issues.map((i) => `  - ${i.path}: ${i.message}`).join('\n'),
    );
  }
  return { policy, contentHash: fingerprint(policy), path: file };
}

export interface LoadedTask {
  task: TaskFile['task'];
  hash: string;
  source: string;
}

export function validateTaskObject(raw: unknown, policy: Policy): { task?: TaskFile['task']; issues: Issue[] } {
  const parsed = taskSchema.safeParse(raw);
  if (!parsed.success) return { issues: formatZodError(parsed.error) };
  const t = parsed.data.task;
  const issues: Issue[] = [];
  const checkIds = new Set(policy.checks.map((c) => c.id));
  const seen = new Set<string>();
  for (const [i, c] of t.criteria.entries()) {
    if (seen.has(c.id)) issues.push({ path: `task.criteria.${i}.id`, message: `duplicate criterion id '${c.id}'` });
    seen.add(c.id);
    if (c.kind === 'automated' && c.requires.length === 0) {
      issues.push({ path: `task.criteria.${i}.requires`, message: 'automated criteria must reference at least one check' });
    }
    for (const r of c.requires) {
      if (!checkIds.has(r)) issues.push({ path: `task.criteria.${i}.requires`, message: `unknown check id '${r}' (dangling reference)` });
    }
  }
  if (!t.criteria.some((c) => c.required)) {
    issues.push({ path: 'task.criteria', message: 'task has no required criteria (empty required set is never VERIFIED)' });
  }
  return issues.length ? { issues } : { task: t, issues };
}

export function loadTaskFile(root: string, file: string, policy: Policy): LoadedTask {
  const raw = parseStrictYaml(readInsideRoot(root, file, MAX_YAML_BYTES), file);
  const { task, issues } = validateTaskObject(raw, policy);
  if (!task) {
    throw new ProofTurnError('E_TASK_INVALID', `${file} is invalid:\n` + issues.map((i) => `  - ${i.path}: ${i.message}`).join('\n'));
  }
  return { task, hash: fingerprint(task), source: file };
}
