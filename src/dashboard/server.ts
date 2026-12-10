import { createServer, type IncomingMessage, type ServerResponse, type Server } from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { timingSafeEqual } from 'node:crypto';
import { randomHex } from '../core/hash.js';
import { openWorkspace, type Workspace } from '../core/orchestrator.js';
import { activeTask, listTasks } from '../core/task.js';
import { loadPolicy } from '../policy/load.js';
import { approvalFingerprint, approvalState } from '../policy/approval.js';
import { SAFE_ID } from '../evidence/store.js';
import { loadRun } from '../cli/commands.js';
import type { Out } from '../cli/io.js';
import type { Flags } from '../cli/commands.js';
import type { RunReport } from '../core/types.js';
import { ENGINE_VERSION } from '../core/types.js';
import { MARKER } from '../integrations/install.js';
import { loadState } from '../feedback/controller.js';
import { dashboardAssets } from './assets.js';

const API = '/api/v1';
const MAX_EVIDENCE_PREVIEW = 64 * 1024;

export interface DashboardHandle {
  server: Server;
  url: string;
  port: number;
  token: string;
  close(): Promise<void>;
}

function sameToken(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

function cookieToken(req: IncomingMessage): string | null {
  const c = req.headers.cookie ?? '';
  const m = /(?:^|;\s*)proofturn_session=([a-f0-9]{64})/.exec(c);
  return m ? m[1]! : null;
}

const SECURITY_HEADERS: Record<string, string> = {
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Cache-Control': 'no-store',
};

function send(res: ServerResponse, status: number, body: string | Buffer, type: string, extra: Record<string, string> = {}): void {
  res.writeHead(status, { ...SECURITY_HEADERS, 'Content-Type': type, ...extra });
  res.end(body);
}

function json(res: ServerResponse, status: number, value: unknown): void {
  const body = JSON.stringify(value);
  send(res, status, body.length > 4 * 1024 * 1024 ? JSON.stringify({ error: { code: 'E_TOO_LARGE', message: 'Response too large' } }) : body, 'application/json; charset=utf-8');
}

function apiError(res: ServerResponse, status: number, code: string, message: string): void {
  json(res, status, { schemaVersion: 1, error: { code, message } });
}

function runSummary(r: RunReport) {
  const count = (s: string): number => r.checks.filter((c) => c.status === s).length;
  return {
    runId: r.runId,
    taskId: r.taskId,
    profile: r.profile,
    verdict: r.verdict,
    verdictReason: r.verdictReason,
    startedAt: r.startedAt,
    durationMs: r.durationMs,
    trigger: r.trigger,
    headSha: r.subject.headSha,
    workingTreeHash: r.subject.workingTreeHash,
    subjectStable: r.subjectStable,
    counts: { VERIFIED: count('VERIFIED'), FAILED: count('FAILED'), UNVERIFIED: count('UNVERIFIED'), NOT_RUN: count('NOT_RUN'), ERROR: count('ERROR'), WAIVED: count('WAIVED') },
    findings: r.findings.filter((f) => f.severity !== 'info').length,
  };
}

export function createDashboard(ws: Workspace, opts: { port?: number; host?: string } = {}): Promise<DashboardHandle> {
  const token = randomHex(32);
  const host = opts.host ?? '127.0.0.1';
  let port = opts.port ?? 0;
  const allowedHosts = (): Set<string> => new Set([`127.0.0.1:${port}`, `localhost:${port}`]);

  const handler = (req: IncomingMessage, res: ServerResponse): void => {
    try {
      if (!allowedHosts().has(req.headers.host ?? '')) return apiError(res, 421, 'E_HOST', 'Unexpected Host header.');
      const origin = req.headers.origin;
      if (origin !== undefined && origin !== `http://127.0.0.1:${port}` && origin !== `http://localhost:${port}`) return apiError(res, 403, 'E_ORIGIN', 'Cross-origin request rejected.');
      if (req.method !== 'GET' && req.method !== 'HEAD') return apiError(res, 405, 'E_METHOD', 'Read-only API.');
      const url = new URL(req.url ?? '/', `http://${req.headers.host}`);
      // Bootstrap: one-time token in the URL -> HttpOnly cookie -> clean URL (token not kept in history/referrer).
      if (url.pathname === '/' && url.searchParams.has('token')) {
        if (!sameToken(url.searchParams.get('token') ?? '', token)) return apiError(res, 401, 'E_TOKEN', 'Invalid token.');
        res.writeHead(303, { ...SECURITY_HEADERS, Location: '/', 'Set-Cookie': `proofturn_session=${token}; HttpOnly; SameSite=Strict; Path=/` });
        return void res.end();
      }
      const ck = cookieToken(req);
      if (!ck || !sameToken(ck, token)) return apiError(res, 401, 'E_TOKEN', 'Missing or invalid session. Open the URL printed by `proofturn dashboard`.');
      if (url.pathname === '/') return send(res, 200, dashboardAssets().html, 'text/html; charset=utf-8');
      if (url.pathname === '/app.js') return send(res, 200, dashboardAssets().js, 'text/javascript; charset=utf-8');
      if (url.pathname === '/app.css') return send(res, 200, dashboardAssets().css, 'text/css; charset=utf-8');
      if (!url.pathname.startsWith(API + '/')) return apiError(res, 404, 'E_NOT_FOUND', 'Not found.');
      return api(url, res);
    } catch (e) {
      apiError(res, 500, 'E_INTERNAL', (e as Error).message.slice(0, 200));
    }
  };

  const api = (url: URL, res: ServerResponse): void => {
    const parts = url.pathname.slice(API.length + 1).split('/');
    const [a, b, c, d] = parts;
    for (const p of [b, d]) if (p !== undefined && !SAFE_ID.test(p)) return apiError(res, 400, 'E_ID', 'Invalid id.');
    if (a === 'health' && !b) return json(res, 200, { schemaVersion: 1, ok: true, engineVersion: ENGINE_VERSION });
    if (a === 'overview' && !b) return json(res, 200, overview(ws));
    if (a === 'tasks' && !b) return json(res, 200, { schemaVersion: 1, tasks: listTasks(ws.store).map((t) => ({ taskId: t.taskId, title: t.title, state: t.state, startedAt: t.startedAt, runs: t.runs.length, baseSha: t.baseSha })) });
    if (a === 'tasks' && b && !c) {
      const t = listTasks(ws.store).find((x) => x.taskId === b);
      if (!t) return apiError(res, 404, 'E_NOT_FOUND', 'Task not found.');
      const fb = loadState(ws.store, t.taskId);
      return json(res, 200, { schemaVersion: 1, task: t, feedback: fb === 'corrupt' ? { corrupt: true } : fb });
    }
    if (a === 'runs' && !b) {
      const taskId = url.searchParams.get('taskId');
      const limit = Math.min(100, Math.max(1, Number(url.searchParams.get('limit') ?? 25) || 25));
      const cursor = url.searchParams.get('cursor');
      if (cursor && !SAFE_ID.test(cursor)) return apiError(res, 400, 'E_ID', 'Invalid cursor.');
      if (taskId && !SAFE_ID.test(taskId)) return apiError(res, 400, 'E_ID', 'Invalid taskId.');
      const all = ws.store.listRuns();
      const start = cursor ? all.findIndex((r) => r.runId === cursor) + 1 : 0;
      const out = [];
      let next: string | null = null;
      for (let i = start; i < all.length; i++) {
        const r = ws.store.read<RunReport>('runs', all[i]!.runId, 'report.json');
        if (!r || (taskId && r.taskId !== taskId)) continue;
        if (out.length === limit) {
          next = out[out.length - 1]!.runId;
          break;
        }
        out.push(runSummary(r));
      }
      return json(res, 200, { schemaVersion: 1, runs: out, nextCursor: next });
    }
    if (a === 'runs' && b && !c) {
      try {
        return json(res, 200, { schemaVersion: 1, run: loadRun(ws.store, b) });
      } catch {
        return apiError(res, 404, 'E_NOT_FOUND', 'Run not found.');
      }
    }
    if (a === 'runs' && b && c === 'evidence' && d) {
      let r: RunReport;
      try {
        r = loadRun(ws.store, b);
      } catch {
        return apiError(res, 404, 'E_NOT_FOUND', 'Run not found.');
      }
      const e = r.evidence.find((x) => x.id === d);
      if (!e) return apiError(res, 404, 'E_NOT_FOUND', 'Evidence not found.');
      let text: string | null = null;
      if (e.relativePath) {
        try {
          const t = readFileSync(ws.store.runFile(r.runId, e.relativePath), 'utf8');
          text = t.length > MAX_EVIDENCE_PREVIEW ? t.slice(0, MAX_EVIDENCE_PREVIEW) + '\n… (preview truncated)' : t;
        } catch {
          text = null;
        }
      }
      return json(res, 200, { schemaVersion: 1, evidence: e, text });
    }
    if (a === 'integrations' && !b) return json(res, 200, integrations(ws));
    return apiError(res, 404, 'E_NOT_FOUND', 'Unknown endpoint.');
  };

  const server = createServer(handler);
  server.headersTimeout = 10_000;
  server.requestTimeout = 15_000;
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      const addr = server.address();
      port = typeof addr === 'object' && addr ? addr.port : port;
      resolve({
        server,
        port,
        token,
        url: `http://127.0.0.1:${port}/?token=${token}`,
        close: () => new Promise<void>((r) => server.close(() => r())),
      });
    });
  });
}

function overview(ws: Workspace) {
  let policy: unknown = null;
  let approval = 'no-policy';
  try {
    const lp = loadPolicy(ws.root);
    const { fingerprint, commands } = approvalFingerprint(lp.policy, ws.root);
    approval = approvalState(ws.store, fingerprint).state;
    policy = { fingerprint, profiles: Object.keys(lp.policy.profiles), scope: lp.policy.scope, feedback: lp.policy.feedback, storage: lp.policy.storage, commands: commands.map((c) => ({ checkId: c.checkId, argv: [c.file, ...c.args], resolved: c.resolvedPath, risk: c.risk })) };
  } catch (e) {
    approval = `invalid: ${(e as Error).message.split('\n')[0]}`;
  }
  const t = activeTask(ws.store);
  const runs = ws.store.listRuns();
  const last = runs[0] ? ws.store.read<RunReport>('runs', runs[0].runId, 'report.json') : null;
  const fb = t ? loadState(ws.store, t.taskId) : null;
  return {
    schemaVersion: 1,
    engineVersion: ENGINE_VERSION,
    repo: { name: ws.root.split(/[\\/]/).pop(), repoId: ws.repoId },
    approval,
    policy,
    activeTask: t ? { taskId: t.taskId, title: t.title, state: t.state, baseSha: t.baseSha, criteria: t.criteria.length, runs: t.runs.length } : null,
    lastRun: last ? runSummary(last) : null,
    lastRunCriteria: last?.criteria ?? [],
    lastRunLimitations: last?.limitations ?? [],
    storage: { runs: runs.length, bytes: runs.reduce((n, r) => n + r.bytes, 0) },
    feedback: fb && fb !== 'corrupt' ? { attempts: fb.attempts, disabled: fb.disabled, events: fb.events.length } : null,
  };
}

function integrations(ws: Workspace) {
  const rows = [
    ['claude-code', '.claude/settings.json', 'contract-tested; live not tested'],
    ['codex', '.codex/hooks.json', 'contract-tested; live not tested'],
    ['antigravity', '.agents/hooks.json', 'experimental; schema unverified'],
  ].map(([provider, file, support]) => {
    const p = join(ws.root, file!);
    const installed = existsSync(p) && readFileSync(p, 'utf8').includes(MARKER);
    return { provider, configFile: file, installed, support, observedConnected: false };
  });
  return { schemaVersion: 1, integrations: rows, note: 'Installed means a hook entry exists in the repo config. ProofTurn never shows a provider as connected unless a hook event was observed.' };
}

export async function cmdDashboard(out: Out, flags: Flags): Promise<number> {
  const ws = openWorkspace(process.cwd());
  const port = typeof flags.port === 'string' ? Number(flags.port) : 0;
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    out.warn('Invalid --port.');
    return 3;
  }
  let h: DashboardHandle;
  try {
    h = await createDashboard(ws, { port });
  } catch (e) {
    out.warn(`Cannot start dashboard: ${(e as Error).message}`);
    return 3;
  }
  out.info(`ProofTurn dashboard (read-only, loopback only) for ${ws.root}`);
  out.info(`Open: ${h.url}`);
  out.info('The token in this URL grants access for this process only. Press Ctrl+C to stop.');
  await new Promise<void>((resolve) => {
    const stop = (): void => {
      void h.close().then(resolve);
    };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  });
  out.info('Dashboard stopped.');
  return 0;
}
