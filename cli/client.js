'use strict';
// Shared HTTP client for the CLI and the MCP server. Zero dependencies.
// Every request says it is the AGENT (x-cutwright-actor), so the server applies hand-edit locks no matter what the body says.
const http = require('http');
const { URL } = require('url');

class ApiError extends Error { constructor(status, message, code) { super(message); this.status = status; this.code = code; } }

function makeClient({ base = process.env.CUTWRIGHT_URL || 'http://localhost:3333', timeline = process.env.CUTWRIGHT_TIMELINE || '' } = {}) {
  const root = new URL(base);
  let curTimeline = timeline || '';
  function request(method, path, body) {
    return new Promise((resolve, reject) => {
      const u = new URL(path, root);
      if (curTimeline && !u.searchParams.has('timeline') && /^\/api\/(doc|agent|timeline-render|apply)/.test(u.pathname)) u.searchParams.set('timeline', curTimeline);
      const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
      const req = http.request({ method, hostname: u.hostname, port: u.port, path: u.pathname + u.search, headers: { 'x-pastecut': '1', 'x-cutwright-actor': 'agent', ...(data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {}) } }, (res) => {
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
    get: (p, q) => request('GET', p + (q ? qs(q) : '')),
    post: (p, b) => request('POST', p, b || {}),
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
module.exports = { makeClient, ApiError, normalizeRubric };
