import { describe, it, expect, afterEach } from 'vitest';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { tempRepo, type TempRepo } from '../helpers.js';
import { setupFixture, verifyJson } from '../cli-helper.js';
import { buildTools, handleMessage } from '../../src/mcp/server.js';
import { openWorkspace } from '../../src/core/orchestrator.js';

let repo: TempRepo;
afterEach(() => repo?.cleanup());

const call = async (tools: ReturnType<typeof buildTools>, root: string, name: string, args: Record<string, unknown> = {}) => {
  const res = (await handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, tools, openWorkspace(root))) as any;
  return res.result as { isError: boolean; content: Array<{ text: string }> };
};

describe('MCP server', () => {
  it('negotiates protocol and lists only read-only tools by default (T31)', async () => {
    repo = tempRepo();
    await setupFixture(repo);
    const ws = openWorkspace(repo.root);
    const tools = buildTools(false);
    const init = (await handleMessage({ jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } }, tools, ws)) as any;
    expect(init.result.protocolVersion).toBe('2025-06-18');
    const list = (await handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, tools, ws)) as any;
    const names = list.result.tools.map((t: { name: string }) => t.name);
    expect(names).not.toContain('run_verification');
    expect(names.some((n: string) => /approve|exec|shell|write|install/.test(n))).toBe(false);
    for (const t of list.result.tools) expect(t.annotations.readOnlyHint).toBe(true);
    expect(buildTools(true).map((t) => t.name)).toContain('run_verification');
  });

  it('refuses unknown tools, unknown arguments, unsafe ids and unknown methods', async () => {
    repo = tempRepo();
    await setupFixture(repo);
    const ws = openWorkspace(repo.root);
    const tools = buildTools(true);
    const unknown = (await handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'approve_policy', arguments: {} } }, tools, ws)) as any;
    expect(unknown.error.code).toBe(-32602);
    const extra = await call(tools, repo.root, 'run_verification', { command: 'rm -rf /' });
    expect(extra.isError).toBe(true);
    expect(extra.content[0]!.text).toContain('Unknown argument');
    const trav = await call(tools, repo.root, 'get_verification_report', { runId: '../../etc/passwd' });
    expect(trav.isError).toBe(true);
    const m = (await handleMessage({ jsonrpc: '2.0', id: 2, method: 'resources/write' }, tools, ws)) as any;
    expect(m.error.code).toBe(-32601);
    expect(await handleMessage({ jsonrpc: '2.0', method: 'notifications/initialized' }, tools, ws)).toBeNull();
  });

  it('returns task status, runs, report, findings and evidence for a real run', async () => {
    repo = tempRepo();
    await setupFixture(repo);
    repo.write('README.md', 'out of scope\n');
    const v = await verifyJson(repo);
    expect(v.report.verdict).toBe('FAILED');
    const tools = buildTools(false);
    const status = JSON.parse((await call(tools, repo.root, 'get_task_status')).content[0]!.text);
    expect(status.lastRun.runId).toBe(v.report.runId);
    const runs = JSON.parse((await call(tools, repo.root, 'list_verification_runs', { limit: 5 })).content[0]!.text);
    expect(runs.runs[0].verdict).toBe('FAILED');
    const rep = JSON.parse((await call(tools, repo.root, 'get_verification_report', { runId: v.report.runId })).content[0]!.text);
    const code = rep.findings[0].code as string;
    expect(code).toMatch(/^F-/);
    const fd = JSON.parse((await call(tools, repo.root, 'get_finding_details', { runId: v.report.runId, code })).content[0]!.text);
    expect(fd.findings.length).toBeGreaterThan(0);
    const ev = v.report.evidence.find((e: { relativePath?: string }) => e.relativePath);
    const evr = JSON.parse((await call(tools, repo.root, 'get_evidence', { runId: v.report.runId, evidenceId: ev.id, previewChars: 100 })).content[0]!.text);
    expect(evr.evidence.id).toBe(ev.id);
    const req = JSON.parse((await call(tools, repo.root, 'get_required_checks')).content[0]!.text);
    expect(req.approval).toBe('approved');
    expect(req.checks.map((c: { id: string }) => c.id)).toEqual(['scope', 'tests']);
  });

  it('run_verification uses only the approved policy and refuses when unapproved', async () => {
    repo = tempRepo();
    await setupFixture(repo);
    const tools = buildTools(true);
    const prev = process.cwd();
    try {
      process.chdir(repo.root);
      const ok = JSON.parse((await call(tools, repo.root, 'run_verification', { profile: 'full' })).content[0]!.text);
      expect(ok.verdict).toBe('VERIFIED');
      // A narrower profile cannot verify every criterion: honest INCOMPLETE, not VERIFIED.
      const quick = JSON.parse((await call(tools, repo.root, 'run_verification', { profile: 'quick' })).content[0]!.text);
      expect(quick.verdict).toBe('INCOMPLETE');
      // Edit the policy: approval no longer matches, so nothing must run.
      repo.write('.proofturn/policy.yml', repo.git('show', 'HEAD:.proofturn/policy.yml').replace('20000', '20001'));
      const blocked = JSON.parse((await call(tools, repo.root, 'run_verification', { profile: 'full' })).content[0]!.text);
      expect(blocked.verdict).not.toBe('VERIFIED');
      expect(blocked.checks.every((c: { status: string }) => c.status === 'NOT_RUN')).toBe(true);
    } finally {
      process.chdir(prev);
    }
  });

  const built = join(process.cwd(), 'dist', 'cli', 'main.js');
  it.skipIf(!existsSync(built))('stdio transport writes only JSON-RPC to stdout (built CLI)', async () => {
    repo = tempRepo();
    await setupFixture(repo);
    const child = spawn(process.execPath, [built, 'mcp'], { cwd: repo.root, env: { ...process.env, PROOFTURN_HOME: repo.home }, windowsHide: true });
    let out = '';
    child.stdout.setEncoding('utf8').on('data', (c: string) => (out += c));
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 't', version: '1' } } }) + '\n');
    child.stdin.write('not json\n');
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }) + '\n');
    child.stdin.end();
    const code = await new Promise<number | null>((r) => child.on('close', r));
    expect(code).toBe(0);
    const lines = out.trim().split('\n');
    expect(lines.length).toBe(3);
    const msgs = lines.map((l) => JSON.parse(l));
    expect(msgs.every((m) => m.jsonrpc === '2.0')).toBe(true);
    expect(msgs[1].error.code).toBe(-32700);
    expect(msgs[2].result.tools.length).toBe(6);
  });
});
