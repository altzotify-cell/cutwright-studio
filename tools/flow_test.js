#!/usr/bin/env node
'use strict';
/*
 * Flow test: node tools/flow_test.js
 * Real end-to-end flows against the running server, on a THROWAWAY COPY of this folder:
 *   paste -> apply -> type check -> render -> undo, safe-apply rollback on bad code, transparent overlays (3 formats, alpha
 *   verified on the produced file), projects (create/duplicate/rename/switch/export/import/trash), SFX starter library,
 *   music import + waveform, Premiere/VideoPad export.
 * Needs the engine installed and a browser (PASTECUT_BROWSER, or Remotion's downloaded one). Exit code 1 on any FAIL.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn, spawnSync } = require('child_process');

const SRC = path.resolve(__dirname, '..');
const PORT = Number(process.env.FLOW_PORT) || 3394;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-flow-'));
const work = path.join(tmp, 'app');
spawnSync('cp', ['-a', SRC, work]);
if (fs.existsSync(path.join(SRC, 'engine', 'node_modules'))) {
  fs.rmSync(path.join(work, 'engine', 'node_modules'), { recursive: true, force: true });
  fs.symlinkSync(path.join(SRC, 'engine', 'node_modules'), path.join(work, 'engine', 'node_modules'));
}
fs.rmSync(path.join(work, 'legacy'), { recursive: true, force: true });

function call(method, url, body, raw) {
  return new Promise((resolve) => {
    const isBuf = Buffer.isBuffer(raw);
    const data = isBuf ? raw : body === undefined ? null : JSON.stringify(body);
    const r = http.request({ host: '127.0.0.1', port: PORT, path: url, method, headers: Object.assign({ host: `localhost:${PORT}` }, method === 'POST' ? { 'content-type': isBuf ? 'application/zip' : 'application/json', 'x-pastecut': '1' } : {}) }, (res) => {
      const ch = []; res.on('data', (d) => ch.push(d)); res.on('end', () => { const buf = Buffer.concat(ch); let json = null; try { json = JSON.parse(buf.toString()); } catch { /* binary */ } resolve({ status: res.statusCode, json, buf }); });
    });
    r.on('error', (e) => resolve({ status: 0, json: { error: e.message }, buf: Buffer.alloc(0) }));
    if (data) r.write(data);
    r.end();
  });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0, passed = 0, skipped = 0;
const pass = (m) => { passed++; console.log('PASS  ' + m); };
const fail = (m) => { failed++; console.log('FAIL  ' + m); };
const skip = (m) => { skipped++; console.log('SKIP  ' + m); };
const err = (r) => (r.json && r.json.error) || `HTTP ${r.status}`;

const media = require('../media')(path.join(SRC, 'engine'));
const ffprobe = () => media.findBin('ffprobe');
function probe(file, entries) {
  const p = spawnSync(ffprobe(), ['-v', 'error', '-count_frames', '-select_streams', 'v:0', '-show_entries', 'stream=' + entries, '-of', 'default=nw=1', file], { encoding: 'utf8' });
  const o = {}; for (const l of p.stdout.split('\n')) { const [k, v] = l.split('='); if (k) o[k] = v; }
  return o;
}
async function waitRender(since) {
  for (let i = 0; i < 180; i++) {
    await sleep(1000);
    const s = (await call('GET', '/api/status')).json;
    if (!s.jobs.render && !s.renderPostprocessing && s.lastRender && s.lastRender.at >= since) return s.lastRender;
  }
  return null;
}
async function waitJob(name) {
  for (let i = 0; i < 120; i++) { await sleep(1000); const s = (await call('GET', '/api/status')).json; if (!s.jobs[name]) return true; }
  return false;
}

const FLOW = `// src/compositions/Flow.tsx
import React from 'react';
import {AbsoluteFill, interpolate, useCurrentFrame} from 'remotion';

export const meta = {id: 'Flow', durationInFrames: 60, fps: 30, width: 1280, height: 720, defaultProps: {label: 'flow test'}};

const Flow: React.FC<{label: string}> = ({label}) => {
  const f = useCurrentFrame();
  return <AbsoluteFill style={{background: '#102030', color: '#fff', justifyContent: 'center', alignItems: 'center', fontSize: 80, opacity: interpolate(f, [0, 15], [0, 1], {extrapolateRight: 'clamp'})}}>{label}</AbsoluteFill>;
};
export default Flow;
`;
const BAD = `// src/compositions/Broken.tsx
import React from 'react';
export const meta = {id: 'Broken', durationInFrames: 30, fps: 30, width: 1280, height: 720, defaultProps: {}};
const Broken: React.FC = () => { const n: number = 'not a number'; return <div>{n}</div>; };
export default Broken;
`;

(async () => {
  const hasBrowser = (process.env.PASTECUT_BROWSER && fs.existsSync(process.env.PASTECUT_BROWSER)) || (() => { try { return fs.readdirSync(path.join(SRC, 'engine', 'node_modules', '.remotion')).some((x) => /chrome/i.test(x)); } catch { return false; } })();
  const srv = spawn(process.execPath, ['server.js'], { cwd: work, env: Object.assign({}, process.env, { PORT: String(PORT), STUDIO_PORT: String(PORT + 100) }), stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  let log = ''; srv.stdout.on('data', (d) => { log += d; }); srv.stderr.on('data', (d) => { log += d; });
  const stop = () => { try { process.kill(-srv.pid, 'SIGKILL'); } catch { /* gone */ } try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ } };
  process.on('exit', stop);
  let up = false;
  for (let i = 0; i < 40 && !up; i++) { up = (await call('GET', '/api/status')).status === 200; if (!up) await sleep(250); }
  if (!up) { fail('server did not start: ' + log.slice(-300)); return; }
  const st0 = (await call('GET', '/api/status')).json;
  if (!st0.hasDeps) { fail('engine is not installed (click Install dependencies first)'); return; }

  /* ---- 1. paste -> apply -> check -> render -> undo ---- */
  const parsed = await call('POST', '/api/parse', { text: 'Here you go:\n\n```tsx\n' + FLOW + '```\n' });
  parsed.json && parsed.json.files && parsed.json.files.length === 1 && /Flow\.tsx$/.test(parsed.json.files[0].path) ? pass('paste: reply parsed into 1 file (' + parsed.json.files[0].path + ')') : fail('paste parse: ' + JSON.stringify(parsed.json).slice(0, 200));
  const files = parsed.json && parsed.json.files ? parsed.json.files : [];
  const ap = await call('POST', '/api/apply', { files });
  ap.status === 200 ? pass('apply: Flow composition written') : fail('apply: ' + err(ap) + ' ' + JSON.stringify(ap.json).slice(0, 200));
  let state = (await call('GET', '/api/state')).json;
  state.compositions.some((c) => (c.id || c.name) === 'Flow') ? pass('Files tab data lists Flow (id from meta)') : fail('Flow missing from /api/state compositions');

  const chk = await call('POST', '/api/check', {});
  if (chk.status !== 200) fail('type check start: ' + err(chk));
  else {
    await waitJob('check');
    const e = (await call('GET', '/api/errors')).json;
    e && !/type check/.test(e.text || '') ? pass('type check (tsc) clean on the new composition') : fail('type check reported: ' + (e && e.text || '').slice(0, 300));
  }

  if (hasBrowser) {
    const t0 = Date.now();
    const rr = await call('POST', '/api/render', { composition: 'Flow', format: 'mp4', frames: '0-29' });
    if (rr.status !== 200) fail('render start: ' + err(rr));
    else {
      const last = await waitRender(t0);
      const dir = path.join(work, 'projects', st0.project.active, 'renders');
      const f = last && last.ok && fs.readdirSync(dir).find((x) => x.startsWith('Flow') && x.endsWith('.mp4'));
      if (!f) fail('render of pasted composition failed: ' + JSON.stringify(last) + ' ' + ((await call('GET', '/api/errors')).json || {}).text);
      else { const p = probe(path.join(dir, f), 'codec_name,width,height,nb_read_frames'); p.codec_name === 'h264' && p.width === '1280' && p.height === '720' && p.nb_read_frames === '30' ? pass('render: pasted composition -> h264 1280x720, 30 frames') : fail('render output: ' + JSON.stringify(p)); }
    }
  } else skip('render of pasted composition (no browser)');

  const un = await call('POST', '/api/undo', {});
  state = (await call('GET', '/api/state')).json;
  un.status === 200 && !state.compositions.some((c) => (c.id || c.name) === 'Flow') && !fs.existsSync(path.join(work, 'projects', st0.project.active, 'src', 'compositions', 'Flow.tsx')) ? pass('undo: Flow removed from disk and from the list') : fail('undo: ' + err(un));

  /* ---- 2. safe apply rolls back bad code ---- */
  const bad = (await call('POST', '/api/parse', { text: '```tsx\n' + BAD + '```' })).json;
  const apBad = await call('POST', '/api/apply', { files: bad.files });
  const badOnDisk = fs.existsSync(path.join(work, 'projects', st0.project.active, 'src', 'compositions', 'Broken.tsx'));
  !badOnDisk && !(apBad.json && apBad.json.ok === true && apBad.json.applied) ? pass('safe apply: type-error code rolled back, nothing left on disk') : fail('safe apply kept broken code: ' + JSON.stringify(apBad.json).slice(0, 300));

  /* ---- 3. transparent overlays: alpha checked on the produced file ---- */
  if (hasBrowser) {
    for (const [fmt, ext, alphaRe] of [['png_mov', '.mov', /^(rgba|argb|bgra|abgr)/], ['alpha_prores', '.mov', /^yuva/], ['alpha_vp9', '.webm', /^yuva|alpha/]]) {
      const t0 = Date.now();
      const r = await call('POST', '/api/render-test-overlay', { format: fmt });
      if (r.status !== 200) { fail(`overlay ${fmt}: start ${err(r)}`); continue; }
      const last = await waitRender(t0);
      const fp = last && last.ok && path.join(work, 'projects', st0.project.active, 'renders', last.file);
      if (!fp || !fs.existsSync(fp) || !fp.endsWith(ext)) { fail(`overlay ${fmt}: no output (${JSON.stringify(last)})`); continue; }
      const pr = spawnSync(ffprobe(), ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=pix_fmt,codec_name:stream_tags=alpha_mode', '-of', 'default=nw=1', fp], { encoding: 'utf8' }).stdout;
      const pix = (/pix_fmt=(\S+)/.exec(pr) || [])[1] || '';
      const alphaMode = /alpha_mode=1/i.test(pr);
      // decode one frame and count transparent pixels (proves alpha is real, not just declared)
      const raw = spawnSync(media.findBin('ffmpeg'), ['-v', 'error', ...(ext === '.webm' ? ['-c:v', 'libvpx-vp9'] : []), '-i', fp, '-frames:v', '1', '-vf', 'format=rgba', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-'], { maxBuffer: 80 * 1024 * 1024 });
      let transparent = 0, total = 0;
      if (raw.status === 0 && raw.stdout.length) for (let i = 3; i < raw.stdout.length; i += 4) { total++; if (raw.stdout[i] < 255) transparent++; }
      (alphaRe.test(pix) || alphaMode) && (transparent > 0 || (ext === '.webm' && !(spawnSync(media.findBin('ffmpeg'), ['-hide_banner', '-decoders'], { encoding: 'utf8' }).stdout || '').includes('libvpx-vp9'))) ? pass(`overlay ${fmt}: ${pix}${alphaMode ? ' (alpha_mode)' : ''}, ${(100 * transparent / total).toFixed(0)}% of pixels transparent`) : fail(`overlay ${fmt}: pix_fmt=${pix} alpha_mode=${alphaMode} transparent=${transparent}/${total}`);
    }
  } else skip('transparent overlay renders (no browser)');

  /* ---- 4. projects ---- */
  let ps = (await call('POST', '/api/projects/create', { name: 'Flow Test', kind: 'landscape' })).json;
  const created = ps && (ps.projects || []).find((p) => p.name === 'Flow Test');
  created ? pass('projects: create "Flow Test" (becomes active)') : fail('projects create: ' + JSON.stringify(ps).slice(0, 200));
  if (created) {
    const dup = (await call('POST', '/api/projects/duplicate', { slug: created.slug, name: 'Flow Copy' })).json;
    const copy = dup && (dup.projects || []).find((p) => p.name === 'Flow Copy');
    copy ? pass('projects: duplicate') : fail('projects duplicate: ' + JSON.stringify(dup).slice(0, 200));
    const rn = (await call('POST', '/api/projects/rename', { slug: created.slug, name: 'Flow Renamed' })).json;
    rn && (rn.projects || []).some((p) => p.name === 'Flow Renamed') ? pass('projects: rename') : fail('projects rename');
    const sw = (await call('POST', '/api/projects/switch', { slug: created.slug })).json;
    sw && ((sw.active || (sw.project && sw.project.slug)) === created.slug || (await call('GET', '/api/status')).json.project.active === created.slug) ? pass('projects: switch') : fail('projects switch');
    const ex = (await call('POST', '/api/projects/export', { slug: created.slug })).json;
    let zipBuf = null;
    if (ex && ex.url) { const z = await call('GET', ex.url); zipBuf = z.status === 200 && z.buf.length > 100 ? z.buf : null; }
    zipBuf ? pass(`projects: export zip downloads (${zipBuf.length} bytes)`) : fail('projects export: ' + JSON.stringify(ex).slice(0, 200));
    if (zipBuf) {
      const before = ((await call('GET', '/api/projects')).json.projects || []).length;
      const im = await call('POST', '/api/projects/import', undefined, zipBuf);
      const after = ((await call('GET', '/api/projects')).json.projects || []).length;
      im.status === 200 && after === before + 1 ? pass('projects: import the exported zip -> one more project') : fail('projects import: ' + err(im) + ` (${before} -> ${after})`);
    }
    const all = (await call('GET', '/api/projects')).json.projects;
    const victim = all.find((p) => p.name === 'Flow Copy');
    if (victim) { const tr = await call('POST', '/api/projects/trash', { slug: victim.slug }); tr.status === 200 ? pass('projects: trash (moves to trash/)') : fail('projects trash: ' + err(tr)); }
  }

  /* ---- 5. SFX ---- */
  const sfx = await call('POST', '/api/sfx/starter', {});
  if (sfx.status !== 200) fail('sfx starter: ' + err(sfx));
  else {
    await sleep(500);
    const s = (await call('GET', '/api/sfx/state')).json;
    const n = (s.sounds || s.items || []).length;
    n >= 12 ? pass(`sfx: starter library synthesized (${n} sounds with ids)`) : fail('sfx starter count: ' + n + ' ' + JSON.stringify(s).slice(0, 160));
    const first = (s.sounds || s.items || [])[0];
    if (first) {
      const w = await call('POST', '/api/sfx/waveform', { id: first.id });
      w.json && Array.isArray(w.json.peaks) && w.json.peaks.length > 50 ? pass(`sfx: waveform for ${first.id} (${w.json.peaks.length} points)`) : fail('sfx waveform: ' + err(w));
    }
    const lt = (await call('POST', '/api/sfx/llm-text', {})).json;
    lt && typeof lt.text === 'string' && lt.text.length > 50 ? pass('sfx: LLM sound list text') : fail('sfx llm-text');
  }

  /* ---- 6. music ---- */
  const wav = path.join(tmp, 'tone.wav');
  const mk = spawnSync(media.findBin('ffmpeg'), ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=330:duration=3', '-ar', '44100', wav]);
  if (mk.status !== 0) skip('music import (could not make a test tone)');
  else {
    const mi = await call('POST', '/api/music/import', { filename: 'tone.wav', data: fs.readFileSync(wav).toString('base64') });
    const ms = (await call('GET', '/api/music/state')).json;
    const tr = (ms.tracks || ms.items || [])[0];
    mi.status === 200 && tr ? pass(`music: imported tone.wav as ${tr.id}`) : fail('music import: ' + err(mi) + ' ' + JSON.stringify(ms).slice(0, 160));
    if (tr) {
      const w = await call('POST', '/api/music/waveform', { id: tr.id });
      w.json && w.json.peaks && w.json.peaks.length > 50 && Math.abs(w.json.duration - 3) < 0.3 ? pass(`music: waveform + duration ${w.json.duration}s`) : fail('music waveform: ' + err(w));
    }
  }

  /* ---- 7. export (Premiere XML + VideoPad) ---- */
  if (hasBrowser) {
    await call('POST', '/api/projects/switch', { slug: st0.project.active });
    const t0 = Date.now();
    await call('POST', '/api/render', { composition: 'Hello', format: 'mp4', frames: '0-29' });
    const last = await waitRender(t0);
    if (!last || !last.ok) fail('export prep render failed');
    else {
      const eb = await call('POST', '/api/export/build', { video: last.file, premiere: true, videopad: true });
      const exDir = path.join(work, 'projects', st0.project.active, 'exports');
      const made = fs.existsSync(exDir) ? fs.readdirSync(exDir, { recursive: true }).map(String) : [];
      const xml = made.find((x) => x.endsWith('.xml')), vpj = made.find((x) => x.endsWith('.vpj'));
      eb.status === 200 && xml && vpj ? pass(`export: Premiere XML + VideoPad project written (${xml}, ${vpj})`) : fail('export build: ' + err(eb) + ' files=' + made.join(','));
      if (xml) { const t = fs.readFileSync(path.join(exDir, xml), 'utf8'); /<xmeml/.test(t) && /<sequence/.test(t) ? pass('export: XML is a well-formed xmeml sequence (checked in text)') : fail('export: XML does not look like xmeml'); }
    }
  } else skip('export (no browser for the source render)');

  /* ---- 8. timeline document over HTTP (Phase 1) ---- */
  {
    const cmd = (command, args, actor, extra) => call('POST', '/api/doc/command', { command, args, actor, ...(extra || {}) });
    await call('POST', '/api/projects/switch', { slug: st0.project.active });
    const d0 = await call('GET', '/api/doc');
    d0.status === 200 && d0.json.timeline && d0.json.timeline.tracks.length >= 3 ? pass(`doc: GET /api/doc (rev ${d0.json.timeline.rev}, ${d0.json.timeline.tracks.length} tracks, ${d0.json.timeline.clips.length} clips migrated from compositions)`) : fail('doc: GET /api/doc: ' + err(d0));
    const rev0 = d0.json.timeline.rev;
    const add = await cmd('add_clip', { type: 'title', trackId: 't1', start: 5000, duration: 60, text: 'Hi', name: 'Card' }, 'user');
    add.status === 200 && add.json.rev === rev0 + 1 && add.json.result.clipId && /^user added title clip/.test(add.json.summary) ? pass('doc: user add_clip -> rev +1, plain summary') : fail('doc: add_clip: ' + err(add) + ' ' + JSON.stringify(add.json));
    const cid = add.json.result && add.json.result.clipId;
    const locked = await cmd('move', { clipId: cid, start: 5100 }, 'agent');
    locked.status === 409 && locked.json.code === 'locked' ? pass('doc: agent edit of a hand-made clip refused (409 locked)') : fail('doc: lock not enforced: ' + JSON.stringify(locked.json));
    const prop = await cmd('propose', { note: 'nudge', commands: [{ command: 'move', args: { clipId: cid, start: 5100 } }] }, 'agent');
    const acc = prop.json.result && await cmd('accept_proposal', { proposalId: prop.json.result.proposalId }, 'user');
    acc && acc.status === 200 ? pass('doc: proposal -> accept over HTTP') : fail('doc: proposal flow: ' + JSON.stringify(prop.json) + JSON.stringify(acc && acc.json));
    const ch = await call('GET', `/api/doc/changes?since=${rev0}`);
    ch.status === 200 && ch.json.changes.length === 3 && /user added title clip/.test(ch.json.text) ? pass('doc: changes since revision, plain language') : fail('doc: changes: ' + JSON.stringify(ch.json));
    const bat = await call('POST', '/api/doc/batch', { actor: 'agent', commands: [{ command: 'add_marker', args: { frame: 10 } }, { command: 'add_marker', args: { frame: -1 } }] });
    bat.status === 400 && bat.json.code === 'bad_args' ? pass('doc: failing batch changes nothing (400)') : fail('doc: batch: ' + JSON.stringify(bat.json));
    const before = (await call('GET', '/api/doc')).json.timeline.markers.length;
    const un = await call('POST', '/api/doc/undo', { actor: 'user' });
    un.status === 200 && un.json.canRedo ? pass('doc: undo over HTTP, canRedo true') : fail('doc: undo: ' + JSON.stringify(un.json));
    const rd = await call('POST', '/api/doc/redo', { actor: 'user' });
    rd.status === 200 ? pass('doc: redo over HTTP') : fail('doc: redo: ' + JSON.stringify(rd.json));
    void before;
    const bad1 = await call('POST', '/api/doc/command', { command: 'explode' }); const bad2 = await call('POST', '/api/doc/command', {}, Buffer.from('{nope'));
    bad1.status === 400 && bad1.json.code === 'unknown_command' && bad2.status === 400 ? pass('doc: unknown command and malformed JSON answer 400') : fail('doc: bad input: ' + bad1.status + ' ' + bad2.status);
    const stale = await cmd('add_marker', { frame: 1 }, 'agent', { expectedRev: 0 });
    stale.status === 409 && stale.json.code === 'conflict' ? pass('doc: expectedRev mismatch -> 409 conflict') : fail('doc: expectedRev: ' + JSON.stringify(stale.json));
    // a settings save must neither drop nor overwrite the timeline
    const proj = (await call('GET', '/api/project')).json.project;
    await call('POST', '/api/project', { project: { ...proj, notes: 'x', timeline: { rev: 999, tracks: [], clips: [] } } });
    const after = (await call('GET', '/api/doc')).json.timeline;
    after.rev !== 999 && after.clips.some((c) => c.id === cid) ? pass('doc: project settings save keeps the timeline and ignores a smuggled one') : fail('doc: settings save damaged the timeline');
    // separate projects have separate timelines
    const np = await call('POST', '/api/projects/create', { name: 'Doc two', kind: 'blank' }); // opens the new project
    if (np.status === 200) {
      const other = (await call('GET', '/api/doc')).json.timeline;
      other.clips.every((c) => c.id !== cid) && other.rev === 0 ? pass('doc: a second project has its own timeline') : fail('doc: timelines leaked between projects');
      await call('POST', '/api/projects/switch', { slug: st0.project.active });
    } else skip('doc: second project (create failed: ' + err(np) + ')');
  }

  console.log(`\n${passed} passed, ${failed} failed, ${skipped} skipped`);
  process.exitCode = failed ? 1 : 0;
  stop();
})();
