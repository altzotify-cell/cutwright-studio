'use strict';
// Shared HTTP client for the CLI and the MCP server. Zero dependencies.
// Every request says it is the AGENT (x-cutwright-actor), so the server applies hand-edit locks no matter what the body says.
// When a project slug is pinned (explicitly or via autoPin in MCP), x-cutwright-project guards against silent project switches in the UI.
const http = require('http');
const { URL } = require('url');

class ApiError extends Error { constructor(status, message, code) { super(message); this.status = status; this.code = code; } }

function makeClient({
  base = process.env.CUTWRIGHT_URL || 'http://localhost:3333',
  timeline = process.env.CUTWRIGHT_TIMELINE || '',
  project = process.env.CUTWRIGHT_PROJECT || '',
  autoPin = false,
} = {}) {
  const root = new URL(base);
  let curTimeline = timeline || '';
  let curProject = project || '';
  let lastActiveProject = '';
  const hardPinned = !!project;

  function request(method, path, body, opts = {}) {
    return new Promise((resolve, reject) => {
      const u = new URL(path, root);
      if (curTimeline && !u.searchParams.has('timeline') && /^\/api\/(doc|agent|timeline-render|apply)/.test(u.pathname)) u.searchParams.set('timeline', curTimeline);
      const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
      const headers = {
        'x-pastecut': '1',
        'x-cutwright-actor': 'agent',
        ...(data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {}),
      };
      if (curProject && !opts.skipProjectPin) headers['x-cutwright-project'] = curProject;
      const req = http.request({ method, hostname: u.hostname, port: u.port, path: u.pathname + u.search, headers }, (res) => {
        const activeHdr = res.headers['x-cutwright-active-project'];
        if (typeof activeHdr === 'string' && activeHdr) {
          lastActiveProject = activeHdr;
          if (autoPin && !curProject && !hardPinned) curProject = activeHdr;
        }
        let t = ''; res.on('data', (c) => { t += c; });
        res.on('end', () => {
          let j; try { j = t ? JSON.parse(t) : {}; } catch { j = { error: t.slice(0, 200) }; }
          if (res.statusCode >= 400) return reject(new ApiError(res.statusCode, j.error || `HTTP ${res.statusCode}`, j.code));
          resolve(j);
        });
      });
      req.on('error', (e) => reject(new ApiError(0, e.code === 'ECONNREFUSED' ? `Cutwright Studio is not running at ${base}. Start it (START.bat) and try again.` : e.message)));
      req.setTimeout(10 * 60 * 1000, () => req.destroy(new Error('The server took too long to answer.')));
      if (data) req.write(data);
      req.end();
    });
  }
  const qs = (o) => { const p = new URLSearchParams(); for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== null && v !== '') p.set(k, String(v)); const s = p.toString(); return s ? `?${s}` : ''; };
  return {
    base, request, qs,
    setTimeline: (id) => { curTimeline = id && id !== 'main' ? String(id) : ''; },
    getTimeline: () => curTimeline || 'main',
    setProject: (slug) => { curProject = slug ? String(slug) : ''; },
    getProject: () => curProject || lastActiveProject || '',
    lastProject: () => lastActiveProject,
    hardPinned,
    get: (p, q, opts) => request('GET', p + (q ? qs(q) : ''), undefined, opts),
    post: (p, b, opts) => request('POST', p, b || {}, opts),
  };
}

/** Accepts {item:{pass,reason}} or the short form {item:"yes: reason"} / {item:"no: reason"}. */
function normalizeRubric(r) {
  if (!r || typeof r !== 'object') return r;
  const out = {};
  for (const [k, v] of Object.entries(r)) {
    if (typeof v === 'string') { const m = /^\s*(yes|y|pass|no|n|fail)\s*[:\-]\s*(.*)$/is.exec(v); out[k] = m ? { pass: /^(yes|y|pass)$/i.test(m[1]), reason: m[2] } : v; } else out[k] = v;
  }
  return out;
}

/** Format command schema object(s) returned by GET /api/doc/commands into compact plain text. */
function formatCommandSchemas(resp, onlyName) {
  const fmtOne = (name, s) => {
    if (!s) return name;
    const lines = [`${name}${s.userOnly ? ' [USER ONLY]' : ''}: ${s.summary}`];
    const entries = Object.entries(s.args || {});
    if (entries.length) for (const [k, v] of entries) lines.push(`  ${k}: ${v}`);
    else lines.push('  (no arguments)');
    if (s.example) lines.push(`  example: ${JSON.stringify(s.example)}`);
    return lines.join('\n');
  };
  if (onlyName && resp.schema) return fmtOne(onlyName, resp.schema);
  if (resp.schemas) return Object.entries(resp.schemas).map(([k, v]) => fmtOne(k, v)).join('\n\n');
  return `Commands: ${(resp.commands || []).join(', ')}`;
}

module.exports = { makeClient, ApiError, normalizeRubric, formatCommandSchemas };
