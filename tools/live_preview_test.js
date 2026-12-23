#!/usr/bin/env node
'use strict';
/*
 * Verification suite for Build 36 (realtime scene/overlay preview plates, live src watcher, instant review SSE):
 * - GET /api/preview/plates reports scene & overlay clips, cache status, and missing-composition errors
 * - /media/plates/<file> serves cached plates with HTTP Range (206) support and blocks traversal
 * - Preview plate priority: full scn_<key>.mp4 overrides prv_<key>.mp4
 * - Overlay alpha transcode: cached ovl_<key>.mov auto-transcodes to browser-playable VP9+alpha prv_<key>.webm via POST /api/preview/warm + SSE preview-plates
 * - Live fs.watch on projects/<slug>/src updates src/registry.generated.ts and emits SSE 'files' without manual restart
 * - Modifying a scene .tsx file on disk changes its plate cache key immediately
 * - Review mode changes emit SSE 'review' immediately
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const http = require('http');
const { spawn, spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); console.log('  ok ', name); passed++; }
  catch (e) { console.error('  FAIL', name, '\n   ', e.stack || e.message); failed++; }
}

function req(port, method, urlPath, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const data = body !== undefined ? JSON.stringify(body) : null;
    const r = http.request({
      host: '127.0.0.1', port, path: urlPath, method, timeout: 30000,
      headers: {
        host: `localhost:${port}`,
        ...(data ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } : {}),
        ...(method === 'POST' ? { 'x-pastecut': '1' } : {}),
        ...headers,
      },
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const raw = Buffer.concat(chunks);
        const text = raw.toString('utf8');
        let j = null;
        try { j = JSON.parse(text); } catch { j = text; }
        resolve({ status: res.statusCode, headers: res.headers, body: j, raw });
      });
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}

function connectSse(port) {
  const events = [];
  const waiters = [];
  const r = http.request({ host: '127.0.0.1', port, path: '/api/events', method: 'GET', headers: { host: `localhost:${port}` } });
  let buf = '';
  r.on('response', (res) => {
    res.setEncoding('utf8');
    res.on('data', (chunk) => {
      buf += chunk;
      let idx;
      while ((idx = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        let ev = 'message', dataStr = '';
        for (const line of block.split('\n')) {
          if (line.startsWith('event:')) ev = line.slice(6).trim();
          else if (line.startsWith('data:')) dataStr += line.slice(5).trim();
        }
        let data = dataStr;
        try { data = JSON.parse(dataStr); } catch { /* raw */ }
        const item = { event: ev, data };
        events.push(item);
        for (let i = waiters.length - 1; i >= 0; i--) {
          if (waiters[i].pred(item)) {
            const w = waiters.splice(i, 1)[0];
            clearTimeout(w.t);
            w.resolve(item);
          }
        }
      }
    });
  });
  r.on('error', () => {});
  r.end();
  return {
    events,
    waitFor(pred, timeoutMs = 8000) {
      const existing = events.find(pred);
      if (existing) return Promise.resolve(existing);
      return new Promise((resolve, reject) => {
        const w = { pred, resolve, t: setTimeout(() => { const k = waiters.indexOf(w); if (k >= 0) waiters.splice(k, 1); reject(new Error('SSE wait timed out')); }, timeoutMs) };
        waiters.push(w);
      });
    },
    close() { try { r.destroy(); } catch { /* ignore */ } },
  };
}

async function waitUp(port) {
  for (let i = 0; i < 60; i++) {
    try { const r = await req(port, 'GET', '/api/status'); if (r.status === 200) return; } catch { /* wait */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('Server did not start');
}

function makeTestRgbaMov(outFile) {
  // 6 frames of 64x64 RGBA PNG-in-MOV with transparent background and opaque center square
  const r = spawnSync('ffmpeg', [
    '-hide_banner', '-nostdin', '-y', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'color=c=red@0.5:s=64x64:r=30:d=0.2,format=rgba',
    '-c:v', 'png', '-pix_fmt', 'rgba', '-an', outFile,
  ], { encoding: 'utf8' });
  assert.strictEqual(r.status, 0, 'ffmpeg failed to create test RGBA mov: ' + (r.stderr || ''));
}

(async () => {
  console.log('Build 36 live preview & realtime sync tests');
  const PORT = 3470 + Math.floor(Math.random() * 200);
  const srv = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT), STUDIO_PORT: String(PORT + 400), NO_OPEN: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let prevActive = null;
  let testSlug = null;
  let sseClient = null;
  try {
    await waitUp(PORT);
    const pr = await req(PORT, 'GET', '/api/projects');
    prevActive = pr.body.active;

    const created = await req(PORT, 'POST', '/api/projects/create', { name: 'Live Preview Test ' + Date.now() });
    assert.strictEqual(created.status, 200, 'create test project');
    testSlug = created.body.active;
    const projDir = path.join(ROOT, 'projects', testSlug);
    const cacheDir = path.join(projDir, '.render-cache');
    fs.mkdirSync(cacheDir, { recursive: true });

    sseClient = connectSse(PORT);
    await sseClient.waitFor((e) => e.event === 'status', 5000);

    // Inspect initial doc (should have migrated Hello scene clip on t1)
    let docRes = await req(PORT, 'GET', '/api/doc');
    assert.strictEqual(docRes.status, 200);
    const videoTrack = docRes.body.timeline.tracks.find((t) => t.kind === 'video').id;
    const helloClip = docRes.body.timeline.clips.find((c) => c.type === 'scene');
    assert.ok(helloClip, 'default project has a scene clip');

    let initialKey = '';
    await test('GET /api/preview/plates reports uncached scene clip cleanly', async () => {
      const r = await req(PORT, 'GET', '/api/preview/plates');
      assert.strictEqual(r.status, 200);
      const info = r.body.clips[helloClip.id];
      assert.ok(info, 'clip present in preview snapshot');
      assert.strictEqual(info.status, 'missing');
      assert.strictEqual(info.url, null);
      assert.strictEqual(info.alpha, false);
      assert.ok(info.key && info.key.length === 16, '16-char cache key');
      initialKey = info.key;
    });

    await test('Serving prv_<key>.mp4 + HTTP Range (206) + upgrade to full scn_<key>.mp4 + traversal block', async () => {
      const prvPath = path.join(cacheDir, `prv_${initialKey}.mp4`);
      fs.writeFileSync(prvPath, Buffer.from('0123456789ABCDEF'));
      const r1 = await req(PORT, 'GET', '/api/preview/plates');
      assert.strictEqual(r1.body.clips[helloClip.id].status, 'ready');
      assert.strictEqual(r1.body.clips[helloClip.id].quality, 'preview');
      assert.strictEqual(r1.body.clips[helloClip.id].url, `/media/plates/prv_${initialKey}.mp4`);

      const rangeRes = await req(PORT, 'GET', `/media/plates/prv_${initialKey}.mp4`, undefined, { Range: 'bytes=0-3' });
      assert.strictEqual(rangeRes.status, 206);
      assert.strictEqual(rangeRes.headers['content-type'], 'video/mp4');
      assert.strictEqual(rangeRes.raw.toString('utf8'), '0123');

      const fullPath = path.join(cacheDir, `scn_${initialKey}.mp4`);
      fs.writeFileSync(fullPath, Buffer.from('FULLPLATE0123456'));
      const r2 = await req(PORT, 'GET', '/api/preview/plates');
      assert.strictEqual(r2.body.clips[helloClip.id].quality, 'full');
      assert.strictEqual(r2.body.clips[helloClip.id].url, `/media/plates/scn_${initialKey}.mp4`);

      const trav = await req(PORT, 'GET', '/media/plates/..%2Fproject.json');
      assert.ok(trav.status === 403 || trav.status === 404, 'path traversal blocked');
    });

    await test('Missing scene clip reports clear error in preview snapshot', async () => {
      const added = await req(PORT, 'POST', '/api/doc/command', {
        command: 'add_clip', actor: 'user',
        args: { type: 'scene', trackId: videoTrack, start: 200, duration: 30, scene: 'DoesNotExist' },
      });
      assert.strictEqual(added.status, 200);
      const badId = added.body.result.clipId;
      const r = await req(PORT, 'GET', '/api/preview/plates');
      assert.strictEqual(r.body.clips[badId].status, 'error');
      assert.ok(r.body.clips[badId].error.includes('DoesNotExist'));
      await req(PORT, 'POST', '/api/doc/command', { command: 'delete', actor: 'user', args: { clipId: badId } });
    });

    await test('Overlay clip with cached ovl_<key>.mov auto-transcodes to transparent prv_<key>.webm over SSE', async () => {
      const added = await req(PORT, 'POST', '/api/doc/command', {
        command: 'add_clip', actor: 'user',
        args: { type: 'overlay', trackId: videoTrack, start: 130, duration: 6, scene: helloClip.scene },
      });
      assert.strictEqual(added.status, 200);
      const ovlId = added.body.result.clipId;
      const r0 = await req(PORT, 'GET', '/api/preview/plates');
      const ovl = r0.body.clips[ovlId];
      assert.strictEqual(ovl.alpha, true);
      assert.strictEqual(ovl.status, 'missing');

      // Seed cached RGBA MOV plate and warm preview via API
      makeTestRgbaMov(path.join(cacheDir, `ovl_${ovl.key}.mov`));
      const readyPromise = sseClient.waitFor(
        (e) => e.event === 'preview-plates' && e.data && e.data.clips && e.data.clips[ovlId] && e.data.clips[ovlId].status === 'ready',
        15000
      );
      const w = await req(PORT, 'POST', '/api/preview/warm', { clipId: ovlId });
      assert.strictEqual(w.status, 200);
      const ev = await readyPromise;
      const url = ev.data.clips[ovlId].url;
      assert.strictEqual(url, `/media/plates/prv_${ovl.key}.webm`);

      const webmRes = await req(PORT, 'GET', url);
      assert.strictEqual(webmRes.status, 200);
      assert.strictEqual(webmRes.headers['content-type'], 'video/webm');
      assert.ok(webmRes.raw.length > 100, 'non-empty webm preview');
    });

    await test('Live fs.watch detects external .tsx edit, regenerates registry, emits files SSE, and invalidates plate key', async () => {
      const tsxPath = path.join(projDir, 'src', 'compositions', 'WatchLiveTest.tsx');
      const countBefore = sseClient.events.length;
      fs.writeFileSync(tsxPath, [
        "import React from 'react';",
        "export const meta = { id: 'WatchLiveTest', durationInFrames: 30, fps: 30, width: 1920, height: 1080 };",
        "export const WatchLiveTest: React.FC = () => <div style={{ color: '#fff' }}>v1</div>;",
        "export default WatchLiveTest;",
      ].join('\n'));

      const filesEv = await sseClient.waitFor((e) => e.event === 'files' && sseClient.events.indexOf(e) >= countBefore, 5000);
      assert.ok(filesEv, 'files SSE emitted on external disk write');

      const reg = fs.readFileSync(path.join(projDir, 'src', 'registry.generated.ts'), 'utf8');
      assert.ok(reg.includes('WatchLiveTest'), 'registry.generated.ts updated automatically without restart');

      // Add a clip pointing to WatchLiveTest and verify editing the file changes its plate key
      const add = await req(PORT, 'POST', '/api/doc/command', {
        command: 'add_clip', actor: 'user',
        args: { type: 'scene', trackId: videoTrack, start: 200, duration: 30, scene: 'WatchLiveTest' },
      });
      const cid = add.body.result.clipId;
      const k1 = (await req(PORT, 'GET', '/api/preview/plates')).body.clips[cid].key;
      fs.writeFileSync(tsxPath, fs.readFileSync(tsxPath, 'utf8').replace('>v1<', '>v2<'));
      const k2 = (await req(PORT, 'GET', '/api/preview/plates')).body.clips[cid].key;
      assert.notStrictEqual(k1, k2, 'plate cache key updates immediately on source edit');
    });

    await test('Review mode changes broadcast SSE review event immediately', async () => {
      const countBefore = sseClient.events.length;
      const waitEv = sseClient.waitFor((e) => e.event === 'review' && sseClient.events.indexOf(e) >= countBefore && e.data.mode === 'autopilot', 5000);
      const r = await req(PORT, 'POST', '/api/doc/review/mode', { mode: 'autopilot' });
      assert.strictEqual(r.status, 200);
      const ev = await waitEv;
      assert.strictEqual(ev.data.mode, 'autopilot');
    });
  } finally {
    if (sseClient) sseClient.close();
    try {
      if (prevActive) await req(PORT, 'POST', '/api/projects/switch', { slug: prevActive });
      if (testSlug) await req(PORT, 'POST', '/api/projects/trash', { slug: testSlug });
    } catch { /* ignore cleanup error */ }
    if (testSlug) {
      const trashDir = path.join(ROOT, 'trash');
      try {
        for (const f of fs.readdirSync(trashDir)) {
          if (f.includes(testSlug)) fs.rmSync(path.join(trashDir, f), { recursive: true, force: true });
        }
      } catch { /* ignore */ }
    }
    try { srv.kill(); } catch { /* ignore */ }
  }

  console.log(`\nLive preview tests: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
