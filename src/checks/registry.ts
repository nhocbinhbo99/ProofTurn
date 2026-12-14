import type { CheckAdapter } from './context.js';
import type { CheckConfig } from '../policy/schema.js';
import { gitScopeAdapter } from './gitScope.js';
import { commandAdapter } from './command.js';
import { jsonParityAdapter, fileExistsAdapter, fileHashAdapter, manualAdapter } from './files.js';
import { artifactAdapter } from './artifact.js';
import { testIntegrityAdapter } from './testIntegrity.js';
import { regressionAdapter } from './regression.js';
import { receiptAdapter } from './receipt.js';
import { behaviorAdapter } from './behavior.js';

/** Static registry: check types are dispatched by validated type only; nothing is loaded dynamically. */
const REGISTRY: Record<CheckConfig['type'], CheckAdapter<never>> = {
  'git-scope': gitScopeAdapter as CheckAdapter<never>,
  command: commandAdapter as CheckAdapter<never>,
  'json-key-parity': jsonParityAdapter as CheckAdapter<never>,
  'file-exists': fileExistsAdapter as CheckAdapter<never>,
  'file-hash': fileHashAdapter as CheckAdapter<never>,
  'artifact-manifest': artifactAdapter as CheckAdapter<never>,
  'test-integrity': testIntegrityAdapter as CheckAdapter<never>,
  'regression-proof': regressionAdapter as CheckAdapter<never>,
  receipt: receiptAdapter as CheckAdapter<never>,
  'behavior-diff': behaviorAdapter as CheckAdapter<never>,
  manual: manualAdapter as CheckAdapter<never>,
};

export function adapterFor(check: CheckConfig): CheckAdapter<CheckConfig> {
  const a = REGISTRY[check.type];
  if (!a) throw new Error(`No adapter for check type ${check.type}`);
  return a as unknown as CheckAdapter<CheckConfig>;
}

export function executesProjectCode(check: CheckConfig): boolean {
  return check.type === 'command' || check.type === 'regression-proof' || check.type === 'behavior-diff';
}
