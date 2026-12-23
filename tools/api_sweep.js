#!/usr/bin/env node
'use strict';
/*
 * API sweep: node tools/api_sweep.js
 * Boots the server on a THROWAWAY COPY of this folder (so nothing in your library or projects changes), calls every GET
 * route, then every POST route with an empty body and with junk. A route passes when it answers with JSON and never 500s
 * or kills the server. Skipped on purpose: routes that start installs, open OS windows or start long jobs.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn, spawnSync } = require('child_process');

const SRC = path.resolve(__dirname, '..');
const PORT = Number(process.env.SWEEP_PORT) || 3395;
const SKIP = new Set(['POST /api/timeline-render/start', 'POST /api/timeline-render/warm-plates', 'POST /api/export/timeline', 'POST /api/install', 'POST /api/studio', 'POST /api/open-folder', 'POST /api/export/open', 'POST /api/sfx/open-folder', 'POST /api/music/open-folder',
  'POST /api/voice/setup', 'POST /api/voice/generate', 'POST /api/voice/build-full', 'POST /api/voice/transcribe', 'POST /api/sfx/url-import', 'POST /api/sfx/url-import/install',
  'POST /api/phase-g/install-character-package', 'POST /api/render', 'POST /api/render-packs', 'POST /api/render-test-overlay', 'POST /api/check', 'POST /api/engine/test', 'POST /api/sfx/find-packs']);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-sweep-'));
const work = path.join(tmp, 'app');
spawnSync('cp', ['-a', SRC, work]);
// share the installed engine instead of copying it
if (fs.existsSync(path.join(SRC, 'engine', 'node_modules'))) {
  fs.rmSync(path.join(work, 'engine', 'node_modules'), { recursive: true, force: true });
  fs.symlinkSync(path.join(SRC, 'engine', 'node_modules'), path.join(work, 'engine', 'node_modules'));
}
fs.rmSync(path.join(work, 'legacy'), { recursive: true, force: true });

const routes = new Set();
for (const f of ['server.js', 'projects.js', 'voice.js', 'exports.js', 'music.js', 'sfx.js', 'sfx_url.js', 'doctor.js', 'doc/index.js', 'footage/index.js', 'render/index.js', 'render/export_doc.js', 'agent/index.js', 'templates/index.js']) {
  const t = fs.readFileSync(path.join(SRC, f), 'utf8');
  for (const m of t.matchAll(/api\['((?:GET|POST) [^']+)'\]/g)) routes.add(m[1]);
}

function call(method, url, body, headers = {}) {
  return new Promise((resolve) => {
    const data = body === undefined ? null : (typeof body === 'string' ? body : JSON.stringify(body));
    const r = http.request({ host: '127.0.0.1', port: PORT, path: url, method, timeout: 20000, headers: Object.assign({ host: `localhost:${PORT}` }, method === 'POST' ? { 'content-type': 'application/json', 'x-pastecut': '1' } : {}, headers) }, (res) => {
      let s = ''; res.on('data', (d) => { s += d; }); res.on('end', () => { let j = null; try { j = JSON.parse(s); } catch { /* not json */ } resolve({ status: res.statusCode, json: j, text: s }); });
    });
    r.on('error', (e) => resolve({ status: 0, error: e.message }));
    r.on('timeout', () => { r.destroy(); resolve({ status: 0, error: 'timeout' }); });
    if (data) r.write(data);
    r.end();
  });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const srv = spawn(process.execPath, ['server.js'], { cwd: work, env: Object.assign({}, process.env, { PORT: String(PORT), STUDIO_PORT: String(PORT + 100) }), stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  let log = ''; srv.stdout.on('data', (d) => { log += d; }); srv.stderr.on('data', (d) => { log += d; });
  let alive = true; srv.on('exit', () => { alive = false; });
  const stop = () => { try { process.kill(-srv.pid, 'SIGKILL'); } catch { /* gone */ } try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ } };
  process.on('exit', stop);
  let up = false;
  for (let i = 0; i < 40 && !up; i++) { up = (await call('GET', '/api/status')).status === 200; if (!up) await sleep(250); }
  if (!up) { console.log('FAIL  server did not start\n' + log.slice(-500)); process.exit(1); }

  const bad = []; let n = 0;
  const check = (label, r, allow5xx = false) => {
    n++;
    if (r.status === 0) bad.push(`${label}: no answer (${r.error})`);
    else if (!allow5xx && r.status >= 500) bad.push(`${label}: HTTP ${r.status} ${(r.json && r.json.error) || r.text.slice(0, 100)}`);
    else if (!r.json && r.status !== 204 && !/\/api\/file$|waveform|play/.test(label)) bad.push(`${label}: answer is not JSON (HTTP ${r.status})`);
  };

  const list = [...routes].sort();
  for (const rt of list.filter((x) => x.startsWith('GET '))) check(rt, await call('GET', rt.slice(4)));
  for (const rt of list.filter((x) => x.startsWith('POST '))) {
    if (SKIP.has(rt)) continue;
    const u = rt.slice(5);
    check(rt + ' {}', await call('POST', u, {}));
    check(rt + ' junk', await call('POST', u, { id: 7, name: ['x'], path: '../../etc/passwd', composition: '<script>', file: null, ids: 'no' }));
    check(rt + ' badjson', await call('POST', u, '{not json'));
    if (!alive) { bad.push(`${rt}: SERVER DIED`); break; }
  }
  // guards
  const noHdr = await call('POST', '/api/undo', {}, { 'x-pastecut': '' }); n++;
  if (noHdr.status !== 403) bad.push('POST without x-pastecut header was not refused: ' + noHdr.status);
  const badHost = await call('GET', '/api/status', undefined, { host: 'evil.example.com' }); n++;
  if (badHost.status !== 403) bad.push('request with a foreign Host header was not refused: ' + badHost.status);
  const trav = await call('GET', '/..%2f..%2fetc/passwd'); n++;
  if (trav.status === 200 && /root:/.test(trav.text)) bad.push('PATH TRAVERSAL: /etc/passwd served');
  n++; if (!(await call('GET', '/api/status')).status) bad.push('server not answering at the end');

  console.log(`${n} calls, ${list.filter((x) => x.startsWith('GET ')).length} GET + ${list.filter((x) => x.startsWith('POST ') && !SKIP.has(x)).length} POST routes (${[...SKIP].filter((x) => routes.has(x)).length} skipped on purpose)`);
  if (bad.length) { console.log('FAIL  ' + bad.length + ' problem(s):\n  ' + bad.join('\n  ')); process.exitCode = 1; } else console.log('PASS  every route answers cleanly; guards hold');
  stop();
})();
