import { parseArgs } from 'node:util';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { AgentLensError, isAgentLensError } from '../core/errors.js';
import { ENGINE_VERSION } from '../core/types.js';
import { makeOut } from './io.js';
import * as C from './commands.js';

const HELP = `AgentLens ${ENGINE_VERSION} — verify AI-generated changes against an approved task contract.

Usage: agentlens <command> [options]

Setup
  init [--template generic|node|laravel] [--force] [--dry-run]
  doctor [--json]                         Read-only diagnostics
  policy validate [--file <path>] [--json]
  policy show [--json]                    Effective commands, scope, approval state
  policy approve [--hash <fingerprint>]   Human review; non-interactive needs the full reviewed hash
  policy approve --policy-hash <hash>     CI: approve only if the policy matches a hash pinned in the workflow
  policy revoke

Tasks
  task start --file <task.yml> [--base <ref>] [--allow-dirty] [--replace]
  task status [--task <id>] [--json]
  task waive --criterion <id> --rationale <text> [--expires <date>]
  task finish [--rationale <text>]        Human acceptance (never bypasses verification)
  task reject [--rationale <text>]
  task cancel [--reason <text>]

Verification
  verify [--profile quick|full|<name>] [--task <id>] [--base <ref>] [--ci] [--json]
  report [<run-id>] [--format text|json|html|md] [--out <file>]
  history [--task <id>] [--limit N] [--json]
  evidence show <run-id> <evidence-id> [--json]
  claims import --file <path> [--run <run-id>] [--json]
  gc [--apply] [--json]                   Retention (dry-run by default)

Integrations
  integrate <claude|codex|antigravity> [--dry-run|--apply|--remove|--status]
  hook <claude|codex|antigravity> <event>  Internal: provider hook protocol on stdin/stdout
  dashboard [--port <n>] [--no-open]      Local read-only evidence explorer (127.0.0.1)
  mcp [--allow-run]                       Stdio MCP server (read-only tools by default)

Exit codes (verify): 0 VERIFIED · 1 FAILED · 2 INCOMPLETE · 3 error · 130 cancelled
Docs: README.md · docs/reference/cli.md`;

const OPTIONS = {
  help: { type: 'boolean', short: 'h' },
  version: { type: 'boolean', short: 'v' },
  json: { type: 'boolean' },
  template: { type: 'string' },
  force: { type: 'boolean' },
  'dry-run': { type: 'boolean' },
  file: { type: 'string' },
  hash: { type: 'string' },
  'policy-hash': { type: 'string' },
  base: { type: 'string' },
  'allow-dirty': { type: 'boolean' },
  replace: { type: 'boolean' },
  task: { type: 'string' },
  profile: { type: 'string' },
  format: { type: 'string' },
  out: { type: 'string' },
  limit: { type: 'string' },
  apply: { type: 'boolean' },
  remove: { type: 'boolean' },
  status: { type: 'boolean' },
  criterion: { type: 'string' },
  rationale: { type: 'string' },
  reason: { type: 'string' },
  expires: { type: 'string' },
  port: { type: 'string' },
  'no-open': { type: 'boolean' },
  'allow-run': { type: 'boolean' },
  run: { type: 'string' },
  ci: { type: 'boolean' },
  experimental: { type: 'boolean' },
} as const;

export async function main(argv: string[]): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true, strict: true });
  } catch (e) {
    process.stderr.write(`agentlens: ${(e as Error).message}\nRun 'agentlens --help'.\n`);
    return 3;
  }
  const flags = parsed.values as C.Flags;
  const [cmd, sub, ...rest] = parsed.positionals;
  const out = makeOut(!!flags.json);
  if (flags.version) {
    process.stdout.write(`${ENGINE_VERSION}\n`);
    return 0;
  }
  if (flags.help || !cmd) {
    process.stdout.write(HELP + '\n');
    return cmd ? 0 : flags.help ? 0 : 3;
  }
  try {
    switch (cmd) {
      case 'init':
        return C.cmdInit(out, flags);
      case 'doctor':
        return C.cmdDoctor(out);
      case 'policy':
        if (sub === 'validate') return C.cmdPolicyValidate(out, flags);
        if (sub === 'show') return C.cmdPolicyShow(out);
        if (sub === 'approve') return await C.cmdPolicyApprove(out, flags);
        if (sub === 'revoke') return C.cmdPolicyRevoke(out);
        break;
      case 'task':
        if (sub === 'start') return C.cmdTaskStart(out, flags);
        if (sub === 'status') return C.cmdTaskStatus(out, flags);
        if (sub === 'finish' || sub === 'accept') return C.cmdTaskFinish(out, flags, 'accepted');
        if (sub === 'reject') return C.cmdTaskFinish(out, flags, 'rejected');
        if (sub === 'cancel') return C.cmdTaskFinish(out, flags, 'cancel');
        if (sub === 'waive') return C.cmdTaskWaive(out, flags);
        break;
      case 'verify':
        return await C.cmdVerify(out, flags);
      case 'report':
        return C.cmdReport(out, sub ? [sub, ...rest] : rest, flags);
      case 'history':
        return C.cmdHistory(out, flags);
      case 'evidence':
        if (sub === 'show') return C.cmdEvidenceShow(out, rest);
        break;
      case 'gc':
        return C.cmdGc(out, flags);
      case 'claims': {
        const m = await import('./claimsCmd.js');
        if (sub === 'import') return m.cmdClaimsImport(out, flags);
        break;
      }
      case 'integrate': {
        const m = await import('../integrations/install.js');
        return m.cmdIntegrate(out, sub, flags);
      }
      case 'hook': {
        const m = await import('../integrations/hook.js');
        return await m.runHook(sub, rest[0]);
      }
      case 'dashboard': {
        const m = await import('../dashboard/server.js');
        return await m.cmdDashboard(out, flags);
      }
      case 'mcp': {
        const m = await import('../mcp/server.js');
        return await m.cmdMcp(flags);
      }
      default:
        break;
    }
    process.stderr.write(`agentlens: unknown command '${[cmd, sub].filter(Boolean).join(' ')}'. Run 'agentlens --help'.\n`);
    return 3;
  } catch (e) {
    return reportError(e, out.json);
  }
}

function reportError(e: unknown, json: boolean): number {
  const err = isAgentLensError(e) ? e : new AgentLensError('E_INTERNAL', (e as Error)?.stack ?? String(e));
  if (json) process.stdout.write(JSON.stringify({ error: { code: err.code, message: err.message, hint: err.hint ?? null } }, null, 2) + '\n');
  else process.stderr.write(`agentlens: ${err.code}: ${err.message}${err.hint ? `\n  hint: ${err.hint}` : ''}\n`);
  return 3;
}

const isEntry = (() => {
  try {
    return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();
if (isEntry) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (e) => {
      process.stderr.write(`agentlens: fatal: ${(e as Error)?.stack ?? e}\n`);
      process.exitCode = 3;
    },
  );
}
