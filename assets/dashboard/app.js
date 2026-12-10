// AgentLens dashboard: read-only, vanilla JS. All data is inserted with textContent (never innerHTML).
const API = '/api/v1';
const main = document.getElementById('main');

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, String(v));
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

const SYMBOL = { VERIFIED: '✔', FAILED: '✖', UNVERIFIED: '?', NOT_RUN: '–', ERROR: '!', WAIVED: '~', INCOMPLETE: '◐', CANCELLED: '■' };
const badge = (s, big) => h('span', { class: `b ${String(s).toLowerCase()}${big ? ' big' : ''}` }, h('span', { 'aria-hidden': 'true' }, SYMBOL[s] ?? '•'), ' ', s);
const short = (s, n = 12) => (s ? String(s).slice(0, n) : '—');
const when = (iso) => (iso ? new Date(iso).toLocaleString() : '—');

async function get(path) {
  const r = await fetch(API + path, { credentials: 'same-origin', headers: { Accept: 'application/json' } });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(body?.error?.message || `HTTP ${r.status}`);
  return body;
}

function setPage(nodes, title) {
  main.replaceChildren(...[].concat(nodes));
  document.title = `${title} — AgentLens`;
  main.focus({ preventScroll: true });
}

function errorView(e) {
  return h('div', { class: 'empty', role: 'alert' }, h('p', {}, 'Could not load data: ', e.message), h('p', { class: 'muted' }, 'If the session expired, restart `agentlens dashboard` and open the new URL.'));
}

function quickstart() {
  return h('div', { class: 'empty' },
    h('p', {}, 'No verification runs yet. This dashboard only shows real, persisted evidence — there is no sample data.'),
    h('pre', {}, 'agentlens init --template node\nagentlens policy approve\nagentlens task start --file .agentlens/task.example.yml\nagentlens verify'));
}

function card(k, v, extra) {
  return h('div', { class: 'card' }, h('div', { class: 'k' }, k), h('div', { class: 'v' }, v), extra ? h('div', { class: 'muted' }, extra) : null);
}

async function overview() {
  const o = await get('/overview');
  const nodes = [h('h1', {}, o.repo.name), h('p', { class: 'muted' }, `Engine ${o.engineVersion} · repo id `, h('code', {}, o.repo.repoId))];
  const last = o.lastRun;
  nodes.push(h('div', { class: 'grid' },
    card('Policy approval', o.approval, o.policy ? `fingerprint ${short(o.policy.fingerprint, 16)}` : 'no valid policy'),
    card('Active task', o.activeTask ? o.activeTask.taskId : 'none', o.activeTask ? `${o.activeTask.title} · ${o.activeTask.state}` : 'Start one with `agentlens task start`'),
    card('Last verdict', last ? badge(last.verdict, true) : '—', last ? `${last.runId} · ${last.profile}` : ''),
    card('Repair loop', o.feedback ? `${o.feedback.attempts} attempt(s)` : '—', o.policy ? `mode ${o.policy.feedback.mode}, max ${o.policy.feedback.maxRepairRounds}${o.feedback?.disabled ? ' · disabled' : ''}` : ''),
    card('Local storage', `${o.storage.runs} run(s)`, `${Math.round(o.storage.bytes / 1024)} KiB of ${o.policy ? Math.round(o.policy.storage.maxBytes / 1048576) + ' MiB' : '?'} budget`),
  ));
  if (!last) {
    nodes.push(h('h2', {}, 'Get started'), quickstart());
    return setPage(nodes, 'Overview');
  }
  nodes.push(h('h2', {}, 'Latest run'));
  const c = last.counts;
  nodes.push(h('div', { class: 'card hero' }, badge(last.verdict, true), h('div', {}, last.verdictReason),
    h('div', { class: 'muted' }, `${c.VERIFIED} verified · ${c.FAILED} failed · ${c.UNVERIFIED} unverified · ${c.NOT_RUN} not run · ${c.ERROR} error · ${c.WAIVED} waived`),
    h('a', { href: `#/run/${last.runId}` }, 'Open evidence →')));
  if (o.lastRunCriteria.length) {
    nodes.push(h('h2', {}, 'Requirements'), criteriaTable(o.lastRunCriteria));
  }
  if (o.lastRunLimitations.length) nodes.push(h('h2', {}, 'Limitations'), h('ul', {}, o.lastRunLimitations.map((l) => h('li', { class: 'muted' }, l))));
  setPage(nodes, 'Overview');
}

function criteriaTable(criteria, filter = '') {
  const f = filter.toLowerCase();
  const rows = criteria.filter((c) => !f || `${c.id} ${c.description} ${c.status}`.toLowerCase().includes(f));
  return h('div', { class: 'table-wrap' }, h('table', {},
    h('thead', {}, h('tr', {}, h('th', {}, 'ID'), h('th', {}, 'Requirement'), h('th', {}, 'Required'), h('th', {}, 'Status'), h('th', {}, 'Why'))),
    h('tbody', {}, rows.map((c) => h('tr', {}, h('td', {}, h('code', {}, c.id)), h('td', {}, c.description), h('td', {}, c.required ? 'yes' : 'no'), h('td', {}, badge(c.status)), h('td', { class: 'muted' }, c.reason))))));
}

async function runs(params) {
  const q = new URLSearchParams();
  if (params.get('taskId')) q.set('taskId', params.get('taskId'));
  if (params.get('cursor')) q.set('cursor', params.get('cursor'));
  const data = await get(`/runs?${q}`);
  const verdict = params.get('verdict') || '';
  const list = data.runs.filter((r) => !verdict || r.verdict === verdict);
  const select = h('select', { 'aria-label': 'Filter by verdict', onchange: (e) => { params.set('verdict', e.target.value); location.hash = `#/runs?${params}`; } },
    ['', 'VERIFIED', 'FAILED', 'INCOMPLETE', 'ERROR', 'CANCELLED'].map((v) => { const o = h('option', { value: v }, v || 'All verdicts'); if (v === verdict) o.selected = true; return o; }));
  const nodes = [h('h1', {}, 'Verification runs'), h('div', { class: 'toolbar' }, select, params.get('taskId') ? h('span', { class: 'muted' }, 'task ', h('code', {}, params.get('taskId'))) : null)];
  if (!data.runs.length) return setPage([...nodes, quickstart()], 'Runs');
  nodes.push(h('div', { class: 'table-wrap' }, h('table', {},
    h('thead', {}, h('tr', {}, h('th', {}, 'Run'), h('th', {}, 'Verdict'), h('th', {}, 'Task'), h('th', {}, 'Profile'), h('th', {}, 'Head'), h('th', {}, 'Trigger'), h('th', {}, 'Started'))),
    h('tbody', {}, list.map((r) => h('tr', { class: 'link', tabindex: '0', onclick: () => (location.hash = `#/run/${r.runId}`), onkeydown: (e) => { if (e.key === 'Enter') location.hash = `#/run/${r.runId}`; } },
      h('td', {}, h('code', {}, r.runId)), h('td', {}, badge(r.verdict)), h('td', {}, r.taskId ?? '—'), h('td', {}, r.profile), h('td', {}, h('code', {}, short(r.headSha))),
      h('td', {}, r.trigger.kind + (r.trigger.provider ? `/${r.trigger.provider}` : '')), h('td', {}, when(r.startedAt))))))));
  if (data.nextCursor) {
    const p = new URLSearchParams(params); p.set('cursor', data.nextCursor);
    nodes.push(h('p', {}, h('a', { href: `#/runs?${p}` }, 'Older runs →')));
  }
  setPage(nodes, 'Runs');
}

async function run(id) {
  const { run: r } = await get(`/runs/${encodeURIComponent(id)}`);
  const nodes = [h('p', {}, h('a', { href: '#/runs' }, '← All runs')), h('h1', {}, r.runId),
    h('div', { class: 'card hero' }, badge(r.verdict, true), h('div', {}, r.verdictReason))];
  nodes.push(h('div', { class: 'grid' },
    card('Task', r.taskId ?? 'none', r.taskTitle ?? ''),
    card('Profile', r.profile, r.profileCoversAllRequired ? 'covers all required checks' : 'omits required checks — not a full verification'),
    card('Subject', short(r.subject.headSha), `base ${short(r.subject.baseSha)} · tree ${short(r.subject.workingTreeHash)}${r.subjectStable ? '' : ' · CHANGED DURING RUN'}`),
    card('Policy', r.policyApproval, short(r.policyHash, 16)),
    card('Human decision', r.humanAcceptance ? r.humanAcceptance.decision : 'pending', 'A verdict is not an acceptance'),
  ));
  if (r.criteria.length) {
    const box = h('div');
    const search = h('input', { type: 'search', placeholder: 'Filter requirements', 'aria-label': 'Filter requirements', oninput: (e) => box.replaceChildren(criteriaTable(r.criteria, e.target.value)) });
    box.append(criteriaTable(r.criteria));
    nodes.push(h('h2', {}, 'Requirement explorer'), h('div', { class: 'toolbar' }, search), box);
  }
  nodes.push(h('h2', {}, 'Checks'), h('div', { class: 'table-wrap' }, h('table', {},
    h('thead', {}, h('tr', {}, h('th', {}, 'Check'), h('th', {}, 'Status'), h('th', {}, 'Summary'), h('th', {}, 'Evidence'), h('th', {}, 'Time'))),
    h('tbody', {}, r.checks.map((c) => h('tr', {},
      h('td', {}, h('code', {}, c.checkId), h('div', { class: 'muted' }, c.type + (c.required ? '' : ' · optional'))),
      h('td', {}, badge(c.status)),
      h('td', {}, c.summary, h('details', {}, h('summary', { class: 'muted' }, 'What this proves / does not'), h('p', {}, c.assertion), h('ul', {}, c.limitations.map((l) => h('li', { class: 'muted' }, l))))),
      h('td', {}, c.evidenceIds.map((e) => h('div', {}, h('a', { href: `#/evidence/${r.runId}/${e}` }, e)))),
      h('td', {}, `${c.durationMs} ms`)))))));
  const notable = r.findings.filter((f) => f.severity !== 'info');
  if (notable.length) {
    nodes.push(h('h2', {}, `Findings (${notable.length})`), ...notable.map((f) => h('div', { class: `f ${f.severity}` },
      h('code', {}, f.code), ' ', h('span', { class: 'muted' }, `${f.severity} · ${f.category}${f.checkId ? ' · ' + f.checkId : ''}${f.blocking ? ' · blocking' : ''}`),
      h('div', {}, f.message), f.subjects?.length ? h('ul', { class: 'subj' }, f.subjects.slice(0, 30).map((s) => h('li', {}, h('code', {}, s)))) : null)));
  }
  const scopeEv = r.evidence.find((e) => e.source === 'observed_git' && e.data?.changes);
  if (scopeEv) {
    nodes.push(h('h2', {}, `Git scope (${scopeEv.data.counts.changed} changed)`), h('div', { class: 'table-wrap' }, h('table', {},
      h('thead', {}, h('tr', {}, h('th', {}, 'Path'), h('th', {}, 'Change'), h('th', {}, 'Verdict'), h('th', {}, 'Rule'))),
      h('tbody', {}, scopeEv.data.changes.slice(0, 500).map((c) => h('tr', {}, h('td', {}, h('code', {}, c.oldPath ? `${c.oldPath} → ${c.path}` : c.path)), h('td', {}, c.status + (c.untracked ? ' (untracked)' : '')), h('td', {}, c.verdict), h('td', { class: 'muted' }, c.rule ?? '')))))));
  }
  if (r.claims?.length) {
    nodes.push(h('h2', {}, 'Agent claims vs observed'), h('div', { class: 'table-wrap' }, h('table', {},
      h('thead', {}, h('tr', {}, h('th', {}, 'Claim'), h('th', {}, 'Claimed'), h('th', {}, 'Observed'), h('th', {}, 'Status'))),
      h('tbody', {}, r.claims.map((c) => h('tr', {}, h('td', {}, c.claim), h('td', {}, c.claimed), h('td', {}, c.observed), h('td', {}, h('span', { class: 'b' }, c.status))))))));
  }
  nodes.push(h('h2', {}, 'Limitations'), h('ul', {}, r.limitations.map((l) => h('li', { class: 'muted' }, l))));
  setPage(nodes, r.runId);
}

async function evidence(runId, evId) {
  const { evidence: e, text } = await get(`/runs/${encodeURIComponent(runId)}/evidence/${encodeURIComponent(evId)}`);
  setPage([
    h('p', {}, h('a', { href: `#/run/${runId}` }, `← ${runId}`)), h('h1', {}, e.id),
    h('div', { class: 'grid' }, card('Source', e.source, e.source.startsWith('observed') ? 'observed by AgentLens' : 'imported / claimed — not independently observed'),
      card('Producer', `${e.producer.name} ${e.producer.version}`, when(e.observedAt)),
      card('Subject', short(e.subjectFingerprint, 16), e.sha256 ? `sha256 ${short(e.sha256, 16)}…` : ''),
      card('Flags', [e.redacted ? 'redacted' : 'not redacted', e.truncated ? 'truncated' : 'complete'].join(' · '))),
    h('h2', {}, 'Summary'), h('p', {}, e.summary),
    e.data ? [h('h2', {}, 'Structured data'), h('pre', {}, JSON.stringify(e.data, null, 2))] : null,
    text !== null && text !== undefined ? [h('h2', {}, 'Captured output (sanitised)'), h('pre', {}, text)] : null,
  ].flat().filter(Boolean), e.id);
}

async function tasks() {
  const { tasks: list } = await get('/tasks');
  const nodes = [h('h1', {}, 'Tasks')];
  if (!list.length) return setPage([...nodes, quickstart()], 'Tasks');
  nodes.push(h('div', { class: 'table-wrap' }, h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Task'), h('th', {}, 'Title'), h('th', {}, 'State'), h('th', {}, 'Runs'), h('th', {}, 'Started'))),
    h('tbody', {}, list.map((t) => h('tr', { class: 'link', tabindex: '0', onclick: () => (location.hash = `#/task/${t.taskId}`), onkeydown: (e) => { if (e.key === 'Enter') location.hash = `#/task/${t.taskId}`; } },
      h('td', {}, h('code', {}, t.taskId)), h('td', {}, t.title), h('td', {}, t.state), h('td', {}, t.runs), h('td', {}, when(t.startedAt))))))));
  setPage(nodes, 'Tasks');
}

async function task(id) {
  const { task: t, feedback: fb } = await get(`/tasks/${encodeURIComponent(id)}`);
  const nodes = [h('p', {}, h('a', { href: '#/tasks' }, '← Tasks')), h('h1', {}, `${t.taskId} — ${t.title}`), h('p', { class: 'muted' }, t.description || ''),
    h('div', { class: 'grid' }, card('State', t.state), card('Base', short(t.baseSha), t.dirtyBaseline ? `dirty baseline: ${t.baseline.length} pre-existing change(s)` : 'clean baseline'), card('Runs', t.runs.length, h('a', { href: `#/runs?taskId=${encodeURIComponent(t.taskId)}` }, 'Show runs')),
      card('Human decision', t.humanDecision ? t.humanDecision.decision : 'pending', t.humanDecision ? t.humanDecision.rationale : ''))];
  nodes.push(h('h2', {}, 'Contract'), h('div', { class: 'table-wrap' }, h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'ID'), h('th', {}, 'Requirement'), h('th', {}, 'Kind'), h('th', {}, 'Requires'))),
    h('tbody', {}, t.criteria.map((c) => h('tr', {}, h('td', {}, h('code', {}, c.id)), h('td', {}, c.description), h('td', {}, c.kind + (c.required ? '' : ' · optional')), h('td', {}, (c.requires || []).join(', ') || 'human')))))));
  if (t.waivers.length) nodes.push(h('h2', {}, 'Waivers (never shown as verified)'), h('ul', {}, t.waivers.map((w) => h('li', {}, `${w.criterionId}: ${w.rationale} — ${w.by}, ${when(w.at)}${w.expiresAt ? `, expires ${when(w.expiresAt)}` : ''}`))));
  if (fb && fb.events) {
    nodes.push(h('h2', {}, `Feedback loop · ${fb.attempts} repair attempt(s)${fb.disabled ? ' · disabled' : ''}`));
    if (!fb.events.length) nodes.push(h('p', { class: 'muted' }, 'No hook events observed for this task.'));
    else nodes.push(h('ol', { class: 'timeline' }, fb.events.map((e) => h('li', {}, h('b', {}, e.decision.replace('_', ' ').toLowerCase()), ' ', h('span', { class: 'muted' }, `${when(e.at)} · ${e.provider}${e.eligible ? '' : ' · ineligible'}`),
      h('div', {}, e.reason), e.runId ? h('a', { href: `#/run/${e.runId}` }, `${e.runId} (${e.verdict})`) : null,
      e.decision === 'REQUEST_CONTINUATION' ? h('div', { class: 'muted' }, e.continuationObserved ? 'continuation observed (a later Stop arrived)' : 'continuation emitted — not yet observed') : null))));
  }
  nodes.push(h('h2', {}, 'History'), h('ol', { class: 'timeline' }, t.history.map((x) => h('li', {}, h('b', {}, x.event), ' ', h('span', { class: 'muted' }, when(x.at)), x.detail ? h('div', { class: 'muted' }, x.detail) : null))));
  setPage(nodes, t.taskId);
}

async function integrations() {
  const d = await get('/integrations');
  setPage([h('h1', {}, 'Integrations'), h('p', { class: 'muted' }, d.note),
    h('div', { class: 'table-wrap' }, h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Provider'), h('th', {}, 'Config'), h('th', {}, 'Hook entry'), h('th', {}, 'Support status'))),
      h('tbody', {}, d.integrations.map((i) => h('tr', {}, h('td', {}, i.provider), h('td', {}, h('code', {}, i.configFile)), h('td', {}, i.installed ? 'present' : 'not installed'), h('td', {}, i.support)))))),
    h('h2', {}, 'Manage from the CLI'), h('pre', {}, 'agentlens integrate claude        # preview\nagentlens integrate claude --apply\nagentlens integrate claude --remove')], 'Integrations');
}

async function route() {
  const [path, query] = (location.hash.slice(1) || '/').split('?');
  const params = new URLSearchParams(query || '');
  const seg = path.split('/').filter(Boolean);
  const nav = seg[0] === 'run' ? 'runs' : seg[0] === 'task' ? 'tasks' : seg[0] === 'evidence' ? 'runs' : seg[0] || 'overview';
  document.querySelectorAll('nav a').forEach((a) => (a.dataset.nav === nav ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current')));
  main.replaceChildren(h('p', { class: 'muted', role: 'status' }, 'Loading…'));
  try {
    if (!seg.length) await overview();
    else if (seg[0] === 'runs') await runs(params);
    else if (seg[0] === 'run' && seg[1]) await run(seg[1]);
    else if (seg[0] === 'evidence' && seg[1] && seg[2]) await evidence(seg[1], seg[2]);
    else if (seg[0] === 'tasks') await tasks();
    else if (seg[0] === 'task' && seg[1]) await task(seg[1]);
    else if (seg[0] === 'integrations') await integrations();
    else setPage([h('h1', {}, 'Not found')], 'Not found');
  } catch (e) {
    setPage([errorView(e)], 'Error');
  }
}

window.addEventListener('hashchange', route);
route();
