#!/usr/bin/env node
'use strict';
/*
 * Smoke test: node tools/smoke.js   (npm test)
 * Doctor -> kit check -> boot the server -> endpoints -> one real 30-frame Remotion render (skipped, and said so,
 * when no browser is available) -> frame count check with ffprobe. Exit code 1 on any FAIL.
 */
const fs = require('fs');
const path = require('path');
const http = require('http');
const { spawn, spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const PORT = Number(process.env.SMOKE_PORT) || 3398;
let failed = 0;
const pass = (m) => console.log('PASS  ' + m);
const fail = (m) => { failed++; console.log('FAIL  ' + m); };
const skip = (m) => console.log('SKIP  ' + m);

function req(method, url, body) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const r = http.request({ host: '127.0.0.1', port: PORT, path: url, method, headers: Object.assign({ host: `localhost:${PORT}` }, data ? { 'content-type': 'application/json', 'x-pastecut': '1' } : {}) }, (res) => {
      let s = ''; res.on('data', (d) => { s += d; }); res.on('end', () => { try { resolve({ status: res.statusCode, json: JSON.parse(s), text: s }); } catch { resolve({ status: res.statusCode, text: s }); } });
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  // 1. doctor
  const createMedia = require('../media');
  const engineDir = path.join(ROOT, 'engine');
  const rep = require('../doctor').runDoctor({ media: createMedia(engineDir), engineDir });
  rep.ok ? pass('doctor: required checks ok') : fail('doctor: required failed: ' + rep.requiredFailed.join(', '));

  // 1b. Windows `py -0p` parsing (both launcher output formats), used for the voice-Python check
  const dr = require('../doctor');
  const a = dr.parsePyLauncher(' -V:3.14 *        C:\\Py314\\python.exe\n -V:3.12          C:\\Py312\\python.exe');
  const b = dr.parsePyLauncher(' -3.12-64        C:\\Py312\\python.exe\n -3.14-64 *      C:\\Py314\\python.exe');
  JSON.stringify(a) === '["3.14","3.12"]' && JSON.stringify(b) === '["3.12","3.14"]' && !dr.parsePyLauncher('No installed Pythons found!').length ? pass('doctor: Windows py launcher output parsed (both formats)') : fail('doctor: py launcher parsing');

  // 2. kit
  const kit = spawnSync(process.execPath, [path.join(engineDir, 'tools', 'check_kit.mjs')], { encoding: 'utf8' });
  kit.status === 0 ? pass('kit smoke test') : fail('kit smoke test:\n' + (kit.stdout + kit.stderr).slice(-600));

  // 3. server
  const srv = spawn(process.execPath, ['server.js'], { cwd: ROOT, env: Object.assign({}, process.env, { PORT: String(PORT), STUDIO_PORT: String(PORT + 100) }), stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  let log = ''; srv.stdout.on('data', (d) => { log += d; }); srv.stderr.on('data', (d) => { log += d; });
  const stop = () => { try { process.kill(-srv.pid, 'SIGKILL'); } catch { /* gone */ } };
  process.on('exit', stop);
  try {
    let up = false;
    for (let i = 0; i < 40 && !up; i++) { try { up = (await req('GET', '/api/status')).status === 200; } catch { await sleep(250); } }
    if (!up) { fail('server did not start:\n' + log.slice(-400)); return; }
    pass('server boots');
    const st = await req('GET', '/api/status');
    st.json && st.json.hasDeps ? pass('status: engine installed, Remotion ' + st.json.remotion) : fail('status: engine not installed');
    const d = await req('GET', '/api/doctor');
    d.json && Array.isArray(d.json.checks) ? pass('GET /api/doctor') : fail('GET /api/doctor: ' + d.text.slice(0, 120));
    const s = await req('GET', '/api/state');
    s.json && s.json.compositions && s.json.compositions.length ? pass('GET /api/state: ' + s.json.compositions.length + ' composition(s)') : fail('GET /api/state');
    const idx = await req('GET', '/');
    /Cutwright Studio/.test(idx.text) && /Pastecut/.test(idx.text) ? pass('home page: new name, Pastecut credit kept') : fail('home page branding');
    const noHdr = await req('POST', '/api/cancel', undefined);
    noHdr.status === 403 ? pass('POST without x-pastecut header is refused') : fail('POST without header returned ' + noHdr.status);

    // 4. real render
    const browser = process.env.PASTECUT_BROWSER && fs.existsSync(process.env.PASTECUT_BROWSER);
    const downloaded = (() => { try { return fs.readdirSync(path.join(engineDir, 'node_modules', '.remotion')).some((x) => /chrome/i.test(x)); } catch { return false; } })();
    if (!browser && !downloaded) { skip('real render: no browser (set PASTECUT_BROWSER or render once with internet)'); return; }
    const comp = s.json.compositions[0].id || s.json.compositions[0].name;
    const rdir = path.join(ROOT, 'projects', s.json.status.project.active, 'renders');
    const before = new Set(fs.existsSync(rdir) ? fs.readdirSync(rdir) : []);
    const r = await req('POST', '/api/render', { composition: comp, format: 'mp4', frames: '0-29' });
    if (!r.json || !r.json.ok) { fail('render start: ' + r.text.slice(0, 160)); return; }
    let last = null;
    for (let i = 0; i < 120; i++) { await sleep(1000); const x = (await req('GET', '/api/status')).json; if (!x.jobs.render && !x.renderPostprocessing && x.lastRender) { last = x.lastRender; break; } }
    const made = fs.existsSync(rdir) ? fs.readdirSync(rdir).filter((f) => !before.has(f) && f.endsWith('.mp4')) : [];
    if (!last || !last.ok || !made.length) { fail('render: ' + JSON.stringify(last) + '\n' + ((await req('GET', '/api/errors')).json || {}).text); return; }
    const file = path.join(rdir, made[0]);
    const ffprobe = createMedia(engineDir).findBin('ffprobe');
    const p = spawnSync(ffprobe, ['-v', 'error', '-count_frames', '-select_streams', 'v:0', '-show_entries', 'stream=codec_name,nb_read_frames', '-of', 'csv=p=0', file], { encoding: 'utf8' });
    const [codec, frames] = p.stdout.trim().split(',');
    codec === 'h264' && Number(frames) === 30 ? pass(`real render: ${codec}, ${frames} frames`) : fail(`render output wrong: ${p.stdout.trim()}`);
    for (const f of made) fs.rmSync(path.join(rdir, f), { force: true });
  } finally { stop(); console.log(failed ? `\n${failed} check(s) FAILED` : '\nSmoke test: all passed'); process.exitCode = failed ? 1 : 0; }
})();
