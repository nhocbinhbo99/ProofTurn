import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { request } from 'node:http';
import { tempRepo, baseTask, type TempRepo } from '../helpers.js';
import { setupFixture, verifyJson } from '../cli-helper.js';
import { createDashboard, type DashboardHandle } from '../../src/dashboard/server.js';
import { openWorkspace } from '../../src/core/orchestrator.js';

let repo: TempRepo;
let dash: DashboardHandle | undefined;
afterEach(async () => {
  await dash?.close();
  dash = undefined;
  repo?.cleanup();
});

interface Res {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

function get(port: number, path: string, headers: Record<string, string> = {}, method = 'GET'): Promise<Res> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, method, headers: { Host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c: string) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

async function start(): Promise<{ port: number; cookie: string }> {
  process.chdir(repo.root);
  dash = await createDashboard(openWorkspace(repo.root), { port: 0 });
  const boot = await get(dash.port, `/?token=${dash.token}`);
  expect(boot.status).toBe(303);
  const set = String(boot.headers['set-cookie']);
  expect(set).toContain('HttpOnly');
  expect(set).toContain('SameSite=Strict');
  return { port: dash.port, cookie: set.split(';')[0]! };
}

describe('dashboard (read-only, loopback)', () => {
  const cwd = process.cwd();
  beforeEach(() => process.chdir(cwd));
  afterEach(() => process.chdir(cwd));

  it('binds to 127.0.0.1 only and rejects bad Host (DNS rebinding), foreign Origin, missing token (T29)', async () => {
    repo = tempRepo();
    await setupFixture(repo);
    const { port, cookie } = await start();
    const addr = dash!.server.address();
    expect(typeof addr === 'object' && addr?.address).toBe('127.0.0.1');

    expect((await get(port, '/api/v1/health', { Cookie: cookie, Host: `evil.example:${port}` })).status).toBe(421);
    expect((await get(port, '/api/v1/health', { Cookie: cookie, Origin: 'http://evil.example' })).status).toBe(403);
    expect((await get(port, '/api/v1/health')).status).toBe(401);
    expect((await get(port, '/api/v1/health', { Cookie: 'agentlens_session=' + 'a'.repeat(64) })).status).toBe(401);
    expect((await get(port, `/?token=${'0'.repeat(64)}`)).status).toBe(401);
    expect((await get(port, '/api/v1/health', { Cookie: cookie }, 'POST')).status).toBe(405);
    expect((await get(port, '/api/v1/health', { Cookie: cookie, Origin: `http://127.0.0.1:${port}` })).status).toBe(200);
  });

  it('serves the SPA with a strict CSP and no inline script', async () => {
    repo = tempRepo();
    await setupFixture(repo);
    const { port, cookie } = await start();
    const page = await get(port, '/', { Cookie: cookie });
    expect(page.status).toBe(200);
    const csp = String(page.headers['content-security-policy']);
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("script-src 'self'");
    expect(csp).not.toContain('unsafe-inline');
    expect(page.headers['x-frame-options']).toBe('DENY');
    expect(page.body).not.toMatch(/<script>(?!<\/script>)/);
    const js = await get(port, '/app.js', { Cookie: cookie });
    expect(js.status).toBe(200);
    expect(js.body).not.toMatch(/\binnerHTML\s*=/);
  });

  it('exposes overview, runs, run detail and evidence from the managed store', async () => {
    repo = tempRepo();
    await setupFixture(repo);
    repo.write('src/app.js', 'export const x = 2;\n');
    const v = await verifyJson(repo);
    expect(v.report.verdict).toBe('VERIFIED');
    const { port, cookie } = await start();

    const ov = JSON.parse((await get(port, '/api/v1/overview', { Cookie: cookie })).body);
    expect(ov.approval).toBe('approved');
    expect(ov.activeTask.taskId).toBeTruthy();
    expect(ov.lastRun.verdict).toBe('VERIFIED');

    const runs = JSON.parse((await get(port, '/api/v1/runs', { Cookie: cookie })).body);
    expect(runs.runs[0].runId).toBe(v.report.runId);

    const run = JSON.parse((await get(port, `/api/v1/runs/${v.report.runId}`, { Cookie: cookie })).body);
    expect(run.run.verdict).toBe('VERIFIED');
    const ev = run.run.evidence.find((e: { relativePath?: string }) => e.relativePath);
    expect(ev).toBeTruthy();
    const evRes = JSON.parse((await get(port, `/api/v1/runs/${v.report.runId}/evidence/${ev.id}`, { Cookie: cookie })).body);
    expect(evRes.evidence.id).toBe(ev.id);

    const tasks = JSON.parse((await get(port, '/api/v1/tasks', { Cookie: cookie })).body);
    expect(tasks.tasks.length).toBe(1);
    const integ = JSON.parse((await get(port, '/api/v1/integrations', { Cookie: cookie })).body);
    expect(integ.integrations.every((i: { observedConnected: boolean }) => i.observedConnected === false)).toBe(true);
  });

  it('rejects traversal and malformed ids; never serves files outside the store (T30)', async () => {
    repo = tempRepo();
    await setupFixture(repo);
    const { port, cookie } = await start();
    for (const p of ['/api/v1/runs/..%2F..%2Fpolicy', '/api/v1/runs/..', '/api/v1/runs/x/evidence/..%5C..%5Cetc', '/api/v1/tasks/%2e%2e', '/api/v1/runs?cursor=../x']) {
      const r = await get(port, p, { Cookie: cookie });
      expect([400, 404]).toContain(r.status);
      expect(r.body).not.toContain('policy:');
    }
    expect((await get(port, '/api/v1/runs/doesnotexist', { Cookie: cookie })).status).toBe(404);
    expect((await get(port, '/../../package.json', { Cookie: cookie })).status).toBe(404);
  });

  it('returns hostile task titles as JSON data (rendered with textContent by the SPA)', async () => {
    repo = tempRepo();
    await setupFixture(repo, {
      task: { ...baseTask(), task: { ...(baseTask().task as object), title: '<img src=x onerror=alert(1)>' } },
    });
    const { port, cookie } = await start();
    const res = await get(port, '/api/v1/tasks', { Cookie: cookie });
    expect(res.headers['content-type']).toContain('application/json');
    expect(JSON.parse(res.body).tasks[0].title).toBe('<img src=x onerror=alert(1)>');
  });
});
