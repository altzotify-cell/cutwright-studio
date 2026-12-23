#!/usr/bin/env node
'use strict';
/*
 * Phase 7 verification: voice-caption binding, SFX starter + cues as clips,
 * music track with ducking, loudnorm in final mix, pronunciation API.
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn, spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const store = require('../doc/store')();
const P = require('../render/plan');
const media = require('../media')(() => path.join(ROOT, 'engine'));

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); console.log('  ok ', name); passed++; }
  catch (e) { console.error('  FAIL', name, '\n   ', e.stack || e.message); failed++; }
}

function makeTempProject() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-p7-'));
  fs.writeFileSync(path.join(dir, 'project.json'), JSON.stringify({ name: 'P7 Test', width: 1280, height: 720, fps: 30 }, null, 2));
  return dir;
}

function ffbin() {
  const b = media.findBin('ffmpeg');
  if (!b) throw new Error('ffmpeg not found on PATH');
  return b;
}

function makeToneWav(out, seconds, freq = 440, amp = 0.5) {
  const r = spawnSync(ffbin(), [
    '-hide_banner', '-y', '-loglevel', 'error',
    '-f', 'lavfi', '-i', `sine=frequency=${freq}:duration=${seconds}:sample_rate=48000`,
    '-af', `volume=${amp}`, '-ac', '2', '-c:a', 'pcm_s16le', out,
  ], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error('ffmpeg tone failed: ' + r.stderr);
}

function measureMeanDb(file, startSec, durSec) {
  const r = spawnSync(ffbin(), [
    '-hide_banner', '-loglevel', 'info',
    '-ss', String(startSec), '-t', String(durSec), '-i', file,
    '-vn', '-af', 'volumedetect', '-f', 'null', '-',
  ], { encoding: 'utf8' });
  const m = (r.stderr || '').match(/mean_volume:\s*([-\d.]+)\s*dB/);
  if (!m) throw new Error(`Could not measure mean_volume for ${file}: ${r.stderr.slice(-300)}`);
  return parseFloat(m[1]);
}

function measureLufs(file) {
  const r = spawnSync(ffbin(), [
    '-hide_banner', '-loglevel', 'info',
    '-i', file, '-vn', '-af', 'loudnorm=I=-24:TP=-2:LRA=11:print_format=json', '-f', 'null', '-',
  ], { encoding: 'utf8' });
  const m = (r.stderr || '').match(/\{[^{}]*"input_i"[^{}]*\}/);
  if (!m) throw new Error(`Could not measure LUFS for ${file}: ${r.stderr.slice(-300)}`);
  return JSON.parse(m[0]);
}

function req(port, method, urlPath, body) {
  return new Promise((resolve, reject) => {
    const data = body !== undefined ? JSON.stringify(body) : null;
    const r = http.request({
      host: '127.0.0.1', port, path: urlPath, method, timeout: 60000,
      headers: {
        host: `localhost:${port}`,
        ...(data ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } : {}),
        ...(method === 'POST' ? { 'x-pastecut': '1' } : {}),
      },
    }, (res) => {
      let buf = '';
      res.on('data', (c) => { buf += c; });
      res.on('end', () => {
        let j = null;
        try { j = JSON.parse(buf); } catch { j = buf; }
        resolve({ status: res.statusCode, body: j });
      });
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}

(async () => {
  console.log('Phase 7 unit tests: voice-caption binding & audio props');
  const tmp1 = makeTempProject();
  try {
    await test('voice clip + bound caption ($prev) move, trim, split, delete, undo together', () => {
      const r = store.execute(tmp1, {
        command: 'batch',
        args: {
          commands: [
            { command: 'register_asset', args: { id: 'v1', kind: 'audio', name: 'seg1', durationFrames: 120, path: 'public/audio/seg1.wav', info: { seconds: 4, hasAudio: true } } },
            { command: 'add_clip', args: { type: 'voice', trackId: 't2', assetId: 'v1', name: 'seg1', start: 0, duration: 120, snap: false } },
            { command: 'add_clip', args: { type: 'caption', trackId: 't3', name: 'seg1', text: 'Hello world from Cutwright Studio', start: 0, duration: 120, bindId: '$prev', snap: false } },
          ],
        },
        actor: 'user',
      });
      const vId = r.result[1].clipId;
      const cId = r.result[2].clipId;
      let doc = store.load(tmp1);
      const cap = doc.clips.find((c) => c.id === cId);
      assert.strictEqual(cap.bindId, vId, 'caption should bind to voice clip');

      // Move voice clip -> bound caption moves by same delta
      store.execute(tmp1, { command: 'move', args: { clipId: vId, start: 30, snap: false }, actor: 'user' });
      doc = store.load(tmp1);
      assert.strictEqual(doc.clips.find((c) => c.id === cId).start, 30, 'bound caption should follow move');

      // Trim voice clip -> bound caption trims to match
      store.execute(tmp1, { command: 'trim', args: { clipId: vId, edge: 'end', by: -20 }, actor: 'user' });
      doc = store.load(tmp1);
      assert.strictEqual(doc.clips.find((c) => c.id === cId).duration, 100, 'bound caption should follow trim');

      // Split voice clip -> bound caption splits & splits words proportionally
      const sp = store.execute(tmp1, { command: 'split', args: { clipId: vId, at: 80 }, actor: 'user' });
      const rightVId = sp.result.rightId;
      doc = store.load(tmp1);
      const leftCap = doc.clips.find((c) => c.id === cId);
      const rightCap = doc.clips.find((c) => c.bindId === rightVId);
      assert.ok(rightCap, 'right half of bound caption should exist and bind to right voice clip');
      assert.strictEqual(leftCap.duration, 50);
      assert.strictEqual(rightCap.start, 80);
      assert.strictEqual(rightCap.duration, 50);
      assert.strictEqual(`${leftCap.text} ${rightCap.text}`, 'Hello world from Cutwright Studio');

      // Delete voice clip -> bound caption deleted too; undo restores both
      store.execute(tmp1, { command: 'delete', args: { clipId: rightVId }, actor: 'user' });
      doc = store.load(tmp1);
      assert.strictEqual(doc.clips.find((c) => c.id === rightCap.id), undefined, 'bound caption should delete with voice clip');
      store.execute(tmp1, { command: 'undo', actor: 'user' });
      doc = store.load(tmp1);
      assert.ok(doc.clips.find((c) => c.id === rightCap.id), 'undo should restore bound caption');
    });

    await test('audio props (duck, duckTo, fadeIn, fadeOut) validate and persist', () => {
      store.execute(tmp1, {
        command: 'batch',
        args: {
          commands: [
            { command: 'register_asset', args: { id: 'm1', kind: 'audio', name: 'bgm', durationFrames: 300, path: 'bgm.wav', info: { seconds: 10, hasAudio: true } } },
            { command: 'add_track', args: { kind: 'audio', name: 'Music' } },
          ],
        },
        actor: 'user',
      });
      const doc0 = store.load(tmp1);
      const mTrack = doc0.tracks.find((t) => t.name === 'Music');
      const r = store.execute(tmp1, {
        command: 'add_clip',
        args: {
          type: 'music', trackId: mTrack.id, assetId: 'm1', start: 0, duration: 180,
          props: { duck: 1, duckTo: 0.25, fadeIn: 0.5, fadeOut: 1.5 }, snap: false,
        },
        actor: 'user',
      });
      const clip = store.load(tmp1).clips.find((c) => c.id === r.result.clipId);
      assert.strictEqual(clip.props.duck, 1);
      assert.strictEqual(clip.props.duckTo, 0.25);
      assert.strictEqual(clip.props.fadeIn, 0.5);
      assert.strictEqual(clip.props.fadeOut, 1.5);
      assert.throws(() => store.execute(tmp1, { command: 'set_clip', args: { clipId: clip.id, props: { duckTo: 5 } }, actor: 'user' }));
    });

    await test('render/plan mergeIntervals, duckExpr, and loudnorm draft vs final', () => {
      const merged = P.mergeIntervals([[2, 3], [3.2, 4.5], [7, 8]], 0.4);
      assert.deepStrictEqual(merged, [[2, 4.5], [7, 8]]);
      const expr = P.duckExpr(merged, 0.25);
      assert.ok(expr.includes('0.75') && expr.includes('clip('), 'duckExpr should contain smooth clip ramp');
      const doc = store.load(tmp1);
      const resAsset = (id) => ({ path: `/fake/${id}.wav`, exists: true, fp: '1:1', hasAudio: true, audioPath: `/fake/${id}.wav`, kind: 'audio', managed: false, name: id });
      const pDraft = P.buildPlan({ doc, fps: 30, projW: 1280, projH: 720, draft: true, resolveAsset: resAsset, compInfo: () => null, sharedHash: 'x' });
      const pFinal = P.buildPlan({ doc, fps: 30, projW: 1280, projH: 720, draft: false, resolveAsset: resAsset, compInfo: () => null, sharedHash: 'x' });
      assert.strictEqual(pDraft.loudnorm, null, 'draft should skip loudnorm for speed');
      assert.deepStrictEqual(pFinal.loudnorm, { I: -16, TP: -1.5, LRA: 11 }, 'final should enable -16 LUFS loudnorm');
      assert.ok(pFinal.voiceIntervals.length >= 1, 'plan should detect voice intervals');
    });
  } finally {
    fs.rmSync(tmp1, { recursive: true, force: true });
  }

  console.log('\nPhase 7 live-server + real ffmpeg integration tests');
  const PORT = 3397;
  const srv = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let srvErr = '';
  srv.stderr.on('data', (d) => { srvErr += d.toString(); });
  // Wait for server ready
  let ready = false;
  for (let i = 0; i < 40; i++) {
    try {
      const r = await req(PORT, 'GET', '/api/projects');
      if (r.status === 200) { ready = true; break; }
    } catch { /* wait */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  if (!ready) { srv.kill(); throw new Error('Server failed to start: ' + srvErr); }

  const origProj = (await req(PORT, 'GET', '/api/projects')).body.active;
  let testSlug = null;
  let origGlobalPron = null;
  try {
    // Create a scratch project so we never touch the user's real project
    const cr = await req(PORT, 'POST', '/api/projects/create', { name: 'p7_audio_test_' + Date.now() });
    assert.strictEqual(cr.status, 200, 'create scratch project: ' + JSON.stringify(cr.body));
    testSlug = cr.body.active || cr.body.slug || (cr.body.project && cr.body.project.slug);
    assert.ok(testSlug, 'expected slug from /api/projects/create: ' + JSON.stringify(cr.body));
    const projDir = path.join(ROOT, 'projects', testSlug);

    await test('POST /api/sfx/starter populates starter SFX library and adds clip to timeline', async () => {
      const st = await req(PORT, 'POST', '/api/sfx/starter', {});
      assert.strictEqual(st.status, 200);
      // wait for starter job to finish
      let sounds = [];
      for (let i = 0; i < 30; i++) {
        const g = await req(PORT, 'GET', '/api/sfx/state');
        sounds = (g.body && g.body.sounds) || [];
        if (sounds.length >= 12) break;
        await new Promise((r) => setTimeout(r, 200));
      }
      assert.ok(sounds.length >= 12, `expected >= 12 starter SFX sounds, got ${sounds.length}`);
      const pick = sounds.find((s) => /whoosh/i.test(s.id)) || sounds[0];
      const add = await req(PORT, 'POST', '/api/sfx/add-clip', { id: pick.id, start: 15, volume: 0.9 });
      assert.strictEqual(add.status, 200, JSON.stringify(add.body));
      assert.ok(add.body.clipId);
      const assets = await req(PORT, 'GET', '/api/assets');
      const u = assets.body.unmanaged.find((a) => a.id === add.body.assetId);
      assert.ok(u && u.audio && u.audio.startsWith('/media/sfx/'), 'SFX asset should expose playable /media/sfx/ URL');
    });

    await test('POST /api/voice/pronunciation round-trips project + global dictionaries', async () => {
      const before = await req(PORT, 'GET', '/api/voice/state');
      origGlobalPron = before.body.pronunciation.global || {};
      const save = await req(PORT, 'POST', '/api/voice/pronunciation', {
        global: origGlobalPron,
        project: { Remotion: 'ree-motion', Cutwright: 'cut-right' },
      });
      assert.strictEqual(save.status, 200);
      const after = await req(PORT, 'GET', '/api/voice/state');
      assert.strictEqual(after.body.pronunciation.project.Remotion, 'ree-motion');
      assert.strictEqual(after.body.pronunciation.project.Cutwright, 'cut-right');
    });

    await test('POST /api/voice/sync-timeline creates voice clips bound to captions', async () => {
      const audioDir = path.join(projDir, 'public', 'audio');
      fs.mkdirSync(audioDir, { recursive: true });
      // Two 2s voice wavs: quiet tone so we can also test ducking cleanly
      makeToneWav(path.join(audioDir, 's1.wav'), 2.0, 900, 0.002);
      makeToneWav(path.join(audioDir, 's2.wav'), 1.5, 900, 0.002);
      fs.writeFileSync(path.join(projDir, 'voice.json'), JSON.stringify({
        gap: 0.5,
        segments: [
          { id: 's1', text: 'First line of narration', pause_before: 2.0 },
          { id: 's2', text: 'Second line of narration' },
        ],
      }, null, 2));
      fs.writeFileSync(path.join(audioDir, '_manifest.json'), JSON.stringify({
        s1: { file: 's1.wav', seconds: 2.0, words: [], method: 'test', external: true },
        s2: { file: 's2.wav', seconds: 1.5, words: [], method: 'test', external: true },
      }, null, 2));
      const sync = await req(PORT, 'POST', '/api/voice/sync-timeline', { replace: true, captions: true });
      assert.strictEqual(sync.status, 200, JSON.stringify(sync.body));
      assert.strictEqual(sync.body.count, 2);
      const doc = (await req(PORT, 'GET', '/api/doc')).body.timeline;
      const vClips = doc.clips.filter((c) => c.type === 'voice');
      const cClips = doc.clips.filter((c) => c.type === 'caption');
      assert.strictEqual(vClips.length, 2, 'should have 2 voice clips');
      assert.strictEqual(cClips.length, 2, 'should have 2 bound caption clips');
      assert.strictEqual(cClips[0].bindId, vClips[0].id);
      assert.strictEqual(cClips[1].bindId, vClips[1].id);
      const assets = await req(PORT, 'GET', '/api/assets');
      const va = assets.body.unmanaged.find((a) => a.id === vClips[0].assetId);
      assert.ok(va && va.audio && va.audio.startsWith('/media/audio/'), 'voice asset should expose /media/audio/ URL');
    });

    await test('Real ffmpeg render verifies music ducking under voice AND loudnorm in final mix', async () => {
      // Clear timeline to a clean 6s ducking test: 6s music (0..180f) + 2s very quiet voice (60..120f)
      const doc0 = (await req(PORT, 'GET', '/api/doc')).body.timeline;
      const delCmds = doc0.clips.map((c) => ({ command: 'delete', args: { clipId: c.id, keepBound: true } }));
      if (delCmds.length) await req(PORT, 'POST', '/api/doc/batch', { commands: delCmds, actor: 'user' });

      const bgmPath = path.join(projDir, 'public', 'audio', 'bgm_test.wav');
      const quietVoicePath = path.join(projDir, 'public', 'audio', 'voice_quiet.wav');
      makeToneWav(bgmPath, 6.0, 440, 0.35);
      makeToneWav(quietVoicePath, 2.0, 880, 0.001); // -60 dB so ducked music dominates window

      const doc1 = (await req(PORT, 'GET', '/api/doc')).body.timeline;
      const vTrack = doc1.tracks.find((t) => t.kind === 'audio' && /^voice/i.test(t.name)) || doc1.tracks.find((t) => t.kind === 'audio');
      const mtRes = await req(PORT, 'POST', '/api/doc/command', { command: 'add_track', args: { kind: 'audio', name: 'Music' }, actor: 'user' });
      const mTrackId = mtRes.body.result.trackId;
      await req(PORT, 'POST', '/api/doc/batch', {
        actor: 'user',
        commands: [
          { command: 'register_asset', args: { id: 'duck_bgm', kind: 'audio', name: 'BGM', durationFrames: 180, path: 'public/audio/bgm_test.wav', info: { seconds: 6, hasAudio: true } } },
          { command: 'register_asset', args: { id: 'duck_v', kind: 'audio', name: 'Voice', durationFrames: 60, path: 'public/audio/voice_quiet.wav', info: { seconds: 2, hasAudio: true } } },
          { command: 'add_clip', args: { type: 'music', trackId: mTrackId, assetId: 'duck_bgm', start: 0, duration: 180, volume: 0.8, props: { duck: 1, duckTo: 0.2 }, snap: false } },
          { command: 'add_clip', args: { type: 'voice', trackId: vTrack.id, assetId: 'duck_v', start: 60, duration: 60, volume: 1, snap: false } },
        ],
      });

      // Set autopilot so review gate doesn't block test render
      await req(PORT, 'POST', '/api/doc/review/mode', { mode: 'autopilot' });

      // 1) Draft render (no loudnorm) -> verify exact ducking attenuation during voice window [2s..4s]
      const rDraft = await req(PORT, 'POST', '/api/timeline-render/start', { draft: true });
      assert.strictEqual(rDraft.status, 200, JSON.stringify(rDraft.body));
      let st = null;
      for (let i = 0; i < 60; i++) {
        st = (await req(PORT, 'GET', '/api/timeline-render/status')).body;
        if (st.state === 'done' || st.state === 'failed') break;
        await new Promise((r) => setTimeout(r, 250));
      }
      assert.strictEqual(st.state, 'done', 'draft render failed: ' + (st && st.error));
      const draftFile = path.join(projDir, 'renders', 'timeline', st.file);
      const dbBefore = measureMeanDb(draftFile, 0.4, 1.0);
      const dbDuring = measureMeanDb(draftFile, 2.5, 1.0);
      const dbAfter = measureMeanDb(draftFile, 4.6, 1.0);
      console.log(`     ducking levels: before=${dbBefore.toFixed(1)} dB, during=${dbDuring.toFixed(1)} dB, after=${dbAfter.toFixed(1)} dB`);
      assert.ok(dbDuring < dbBefore - 9, `expected ducking >= 9 dB during voice (got ${dbBefore} -> ${dbDuring})`);
      assert.ok(dbAfter > dbDuring + 9, `expected recovery >= 9 dB after voice (got ${dbDuring} -> ${dbAfter})`);

      // 2) Final render (with loudnorm=-16 LUFS) on a quiet audio clip -> verify loudnorm raises it to ~-16 LUFS
      const doc2 = (await req(PORT, 'GET', '/api/doc')).body.timeline;
      await req(PORT, 'POST', '/api/doc/batch', {
        actor: 'user',
        commands: [
          ...doc2.clips.map((c) => ({ command: 'delete', args: { clipId: c.id } })),
          { command: 'register_asset', args: { id: 'quiet_clip', kind: 'audio', name: 'Quiet', durationFrames: 120, path: 'public/audio/bgm_test.wav', info: { seconds: 6, hasAudio: true } } },
          { command: 'add_clip', args: { type: 'audio', trackId: vTrack.id, assetId: 'quiet_clip', start: 0, duration: 120, volume: 0.15, snap: false } },
        ],
      });
      const rFinal = await req(PORT, 'POST', '/api/timeline-render/start', { draft: false });
      assert.strictEqual(rFinal.status, 200, JSON.stringify(rFinal.body));
      st = null;
      for (let i = 0; i < 60; i++) {
        st = (await req(PORT, 'GET', '/api/timeline-render/status')).body;
        if (st.state === 'done' || st.state === 'failed') break;
        await new Promise((r) => setTimeout(r, 250));
      }
      assert.strictEqual(st.state, 'done', 'final render failed: ' + (st && st.error));
      const finalFile = path.join(projDir, 'renders', 'timeline', st.file);
      const lufs = parseFloat(measureLufs(finalFile).input_i);
      console.log(`     final loudnorm integrated loudness: ${lufs.toFixed(1)} LUFS (target -16.0)`);
      assert.ok(lufs > -19 && lufs < -13, `expected final mix near -16 LUFS, got ${lufs}`);
    });
  } finally {
    if (origProj) await req(PORT, 'POST', '/api/projects/switch', { slug: origProj }).catch(() => {});
    if (testSlug) {
      await req(PORT, 'POST', '/api/projects/delete', { slug: testSlug }).catch(() => {});
      fs.rmSync(path.join(ROOT, 'projects', testSlug), { recursive: true, force: true });
    }
    srv.kill();
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
