#!/usr/bin/env node
'use strict';
/*
 * Fix-up pass verification (FIXUP_agent_gaps.md):
 * Covers A1-A6, B1-B3, and an end-to-end scripted run through CLI & MCP only:
 * import raw clip -> transcript -> cut -> review gates -> scene -> approvals -> draft -> QC.
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn, spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const RV = require('../doc/review');
const M = require('../doc/model');
const media = require('../media')(() => path.join(ROOT, 'engine'));

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); console.log('  ok ', name); passed++; }
  catch (e) { console.error('  FAIL', name, '\n   ', e.stack || e.message); failed++; }
}

function ffbin() {
  const b = media.findBin('ffmpeg');
  if (!b) throw new Error('ffmpeg not found on PATH');
  return b;
}

function makeTestMp4(out, seconds = 3) {
  const r = spawnSync(ffbin(), [
    '-hide_banner', '-y', '-loglevel', 'error',
    '-f', 'lavfi', '-i', `testsrc=duration=${seconds}:size=640x360:rate=30`,
    '-f', 'lavfi', '-i', `sine=frequency=440:duration=${seconds}:sample_rate=48000`,
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '128k', out,
  ], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error('ffmpeg mp4 failed: ' + r.stderr);
}

function req(port, method, urlPath, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const data = body !== undefined ? JSON.stringify(body) : null;
    const r = http.request({
      host: '127.0.0.1', port, path: urlPath, method, timeout: 60000,
      headers: {
        host: `localhost:${port}`,
        ...(data ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } : {}),
        ...(method === 'POST' ? { 'x-pastecut': '1' } : {}),
        ...headers,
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

function runCli(port, args) {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'cli', 'cutwright.js'), '--url', `http://localhost:${port}`, ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 60000,
  });
  return { code: r.status, out: (r.stdout || '').trim(), err: (r.stderr || '').trim() };
}

function runMcp(port, messages) {
  const input = messages.map((m) => JSON.stringify(m)).join('\n') + '\n';
  const r = spawnSync(process.execPath, [path.join(ROOT, 'cli', 'mcp.js')], {
    cwd: ROOT,
    env: { ...process.env, CUTWRIGHT_URL: `http://localhost:${port}` },
    input,
    encoding: 'utf8',
    timeout: 30000,
  });
  return (r.stdout || '').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
}

(async () => {
  console.log('Fix-up unit tests: review hashes & gates (A3, A4)');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-fixup-'));
  try {
    await test('A3: scene file resolved by composition id (even when filename differs) + local imports + missing sentinel', () => {
      fs.mkdirSync(path.join(tmp, 'src', 'compositions'), { recursive: true });
      fs.mkdirSync(path.join(tmp, 'src', 'components'), { recursive: true });
      const doc = M.newTimeline();
      doc.clips.push({ id: 'c1', type: 'scene', trackId: 't1', name: 'MyScene', start: 0, duration: 90, assetId: '', in: 0, speed: 1, volume: 1, text: '', scene: 'HeroCard', bindId: '', transition: null, props: {} });

      // Missing file must NOT hash the same as an empty file
      const hMissing = RV.hashes(doc, tmp).plates;
      fs.writeFileSync(path.join(tmp, 'src', 'compositions', 'WeirdFileName.tsx'), `import { val } from '../components/Helper';\nexport const meta = { id: 'HeroCard', durationInFrames: 90 };\nexport default () => val;\n`);
      fs.writeFileSync(path.join(tmp, 'src', 'components', 'Helper.ts'), `export const val = 1;\n`);
      const hReal = RV.hashes(doc, tmp).plates;
      assert.notStrictEqual(hMissing, hReal, 'missing scene vs real file must have different hashes');

      // Editing the imported local helper must change plates hash
      fs.writeFileSync(path.join(tmp, 'src', 'components', 'Helper.ts'), `export const val = 2;\n`);
      const hAfterImportEdit = RV.hashes(doc, tmp).plates;
      assert.notStrictEqual(hReal, hAfterImportEdit, 'editing a local imported file must invalidate plates hash');

      // Also verify missing file != empty file
      const docEmpty = M.newTimeline();
      docEmpty.clips.push({ id: 'c2', type: 'scene', trackId: 't1', name: 'E', start: 0, duration: 30, assetId: '', in: 0, speed: 1, volume: 1, text: '', scene: 'EmptyScene', bindId: '', transition: null, props: {} });
      const hMissEmpty = RV.hashes(docEmpty, tmp).plates;
      fs.writeFileSync(path.join(tmp, 'src', 'compositions', 'EmptyScene.tsx'), '');
      const hBlankFile = RV.hashes(docEmpty, tmp).plates;
      assert.notStrictEqual(hMissEmpty, hBlankFile, 'missing file must never hash the same as an empty file');
    });

    await test('A3: sfx, music, and volume changes invalidate cutlist approval', () => {
      const doc = M.newTimeline();
      doc.clips.push({ id: 'c1', type: 'sfx', trackId: 't2', name: 'whoosh', start: 0, duration: 15, assetId: 'sfx_1', in: 0, speed: 1, volume: 0.8, text: '', scene: '', bindId: '', transition: null, props: {} });
      const h1 = RV.hashes(doc, tmp).cutlist;
      doc.clips[0].volume = 0.4;
      const h2 = RV.hashes(doc, tmp).cutlist;
      assert.notStrictEqual(h1, h2, 'volume change on sfx must change cutlist hash');

      doc.clips.push({ id: 'c2', type: 'music', trackId: 't2', name: 'bgm', start: 20, duration: 90, assetId: 'm_1', in: 0, speed: 1, volume: 0.6, text: '', scene: '', bindId: '', transition: null, props: { duck: 1, duckTo: 0.25 } });
      const h3 = RV.hashes(doc, tmp).cutlist;
      assert.notStrictEqual(h2, h3, 'adding music clip must change cutlist hash');

      doc.clips[1].props.duckTo = 0.5;
      const h4 = RV.hashes(doc, tmp).cutlist;
      assert.notStrictEqual(h3, h4, 'changing music duckTo must change cutlist hash');
    });

    await test('A4: before cutlist is approved, agent cannot set_clip, move, trim, split, or delete existing graphics', () => {
      const doc = M.newTimeline();
      doc.clips.push(
        { id: 'c1', type: 'title', trackId: 't1', name: 'T', start: 0, duration: 60, assetId: '', in: 0, speed: 1, volume: 1, text: 'Hi', scene: '', bindId: '', transition: null, props: {} },
        { id: 'c2', type: 'footage', trackId: 't1', name: 'F', start: 60, duration: 60, assetId: 'vid_1', in: 0, speed: 1, volume: 1, text: '', scene: '', bindId: '', transition: null, props: {} }
      );
      const st = RV.status(tmp, doc, tmp);
      for (const cmd of [
        { command: 'set_clip', args: { clipId: 'c1', text: 'New' } },
        { command: 'move', args: { clipId: 'c1', start: 10 } },
        { command: 'trim', args: { clipId: 'c1', edge: 'end', by: -5 } },
        { command: 'split', args: { clipId: 'c1', at: 30 } },
        { command: 'delete', args: { clipId: 'c1' } },
      ]) {
        assert.ok(RV.blockCommands(st, [cmd], doc), `${cmd.command} on existing title should be blocked before cutlist approval`);
      }
      // Footage clip edits are still allowed before cutlist approval
      assert.strictEqual(RV.blockCommands(st, [{ command: 'move', args: { clipId: 'c2', start: 70 } }], doc), null);
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  console.log('\nFix-up end-to-end scripted CLI + MCP flow');
  const PORT = 3399;
  const srv = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let srvErr = '';
  srv.stderr.on('data', (d) => { srvErr += d.toString(); process.stderr.write('[srv] ' + d.toString()); });
  let ready = false;
  for (let i = 0; i < 40; i++) {
    try { const r = await req(PORT, 'GET', '/api/projects'); if (r.status === 200) { ready = true; break; } } catch { /* wait */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  if (!ready) { srv.kill(); throw new Error('Server failed to start: ' + srvErr); }

  const origProj = (await req(PORT, 'GET', '/api/projects')).body.active;
  const mediaTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-e2e-'));
  let testSlug = null;
  try {
    const cr = await req(PORT, 'POST', '/api/projects/create', { name: 'fixup_e2e_' + Date.now(), open: true });
    assert.strictEqual(cr.status, 200);
    testSlug = cr.body.active;

    // Remove the migrated Hello scene clip as user so our cutlist starts clean with real footage
    const doc0 = (await req(PORT, 'GET', '/api/doc')).body.timeline;
    for (const c of doc0.clips) await req(PORT, 'POST', '/api/doc/command', { command: 'delete', args: { clipId: c.id }, actor: 'user' });

    const mp4 = path.join(mediaTmp, 'clip.mp4');
    const srt = path.join(mediaTmp, 'clip.srt');
    makeTestMp4(mp4, 3);
    fs.writeFileSync(srt, '1\n00:00:00,100 --> 00:00:02,800\nThis is a real end-to-end CLI transcript test.\n');

    let assetId = '';
    await test('E2E step 1-2 (CLI B1): import raw clip, check asset status, transcribe with SRT, read transcript', () => {
      const imp = runCli(PORT, ['import', mp4, '--wait', '--json']);
      assert.strictEqual(imp.code, 0, imp.err);
      const j = JSON.parse(imp.out);
      assetId = j.asset.id;
      assert.ok(assetId && j.asset.status === 'ready', imp.out);

      const st = runCli(PORT, ['asset', assetId]);
      assert.strictEqual(st.code, 0, st.err);
      assert.ok(st.out.includes('status=ready'), st.out);

      const tr = runCli(PORT, ['transcribe', assetId, '--subtitles', srt, '--wait']);
      assert.strictEqual(tr.code, 0, tr.err);

      const rd = runCli(PORT, ['transcript', assetId]);
      assert.strictEqual(rd.code, 0, rd.err);
      assert.ok(rd.out.includes('TRUSTED') && rd.out.includes('end-to-end CLI transcript test'), rd.out);
    });

    await test('E2E step 3 (CLI A6): batch with --rev guards stale rev and adds footage cut', async () => {
      const curRev = (await req(PORT, 'GET', '/api/doc')).body.timeline.rev;
      const cmds = JSON.stringify([{ command: 'add_clip', args: { type: 'footage', trackId: 't1', assetId, start: 0, duration: 60 } }]);
      const stale = runCli(PORT, ['batch', cmds, '--rev', String(curRev + 99)]);
      assert.notStrictEqual(stale.code, 0, 'stale --rev must fail');
      assert.ok(stale.err.includes('conflict'), stale.err);

      const ok = runCli(PORT, ['batch', cmds, '--rev', String(curRev)]);
      assert.strictEqual(ok.code, 0, ok.err);
    });

    await test('E2E step 4 (CLI A1, A2, A4, B2): review gates block scene/warm-plates before cutlist; submit with flags first; approve cutlist', async () => {
      // apply-scene blocked before cutlist approval
      const sceneFile = path.join(mediaTmp, 'AgentCard.tsx');
      fs.writeFileSync(sceneFile, `import React from 'react';\nexport const meta = { id: 'AgentCard', durationInFrames: 30, fps: 30, width: 1920, height: 1080 };\nexport default () => null;\n`);
      const blockedScene = runCli(PORT, ['apply-scene', 'AgentCard', `@${sceneFile}`]);
      assert.notStrictEqual(blockedScene.code, 0, 'apply-scene must be blocked before cutlist approval');
      assert.ok(blockedScene.err.includes('cut list is not approved'), blockedScene.err);

      // warm-plates blocked before cutlist approval
      const blockedWarm = runCli(PORT, ['warm-plates']);
      assert.notStrictEqual(blockedWarm.code, 0, 'warm-plates must be blocked before cutlist approval');

      // A1: review submit with --timeline flag BEFORE positional args
      const sub = runCli(PORT, ['review', 'submit', '--timeline', 'main', 'cutlist', 'cutlist ready']);
      assert.strictEqual(sub.code, 0, sub.err);
      assert.ok(sub.out.includes('cutlist: waiting'), sub.out);

      // User approves cutlist
      const rev = (await req(PORT, 'GET', '/api/doc/review')).body;
      const app = await req(PORT, 'POST', '/api/doc/review/approve', { stop: 'cutlist', hash: rev.stops[0].hash });
      assert.strictEqual(app.status, 200);

      // Now warm-plates is allowed (breaks catch-22! 0 Lane B clips -> alreadyCached)
      const wp = runCli(PORT, ['warm-plates', '--json']);
      assert.strictEqual(wp.code, 0, wp.err);
      assert.strictEqual(JSON.parse(wp.out).alreadyCached, true);

      // Now add a title plate (allowed after cutlist) and check plates stopsheet
      const addT = runCli(PORT, ['do', 'add_clip', JSON.stringify({ type: 'title', trackId: 't1', text: 'Opening', start: 60, duration: 30 })]);
      assert.strictEqual(addT.code, 0, addT.err);
      const ps = runCli(PORT, ['review', 'sheet', 'plates']);
      assert.strictEqual(ps.code, 0, ps.err);
      assert.ok(ps.out.includes('Opening'), ps.out);
    });

    await test('E2E step 5 (CLI B3 + MCP): list/create/switch timelines and MCP batch --rev', () => {
      const crT = runCli(PORT, ['timeline', 'create', 'Vertical 9:16', '--width', '1080', '--height', '1920', '--reframe', '--json']);
      assert.strictEqual(crT.code, 0, crT.err);
      const tlId = JSON.parse(crT.out).id;
      assert.ok(tlId && tlId !== 'main');

      const ls = runCli(PORT, ['timelines']);
      assert.strictEqual(ls.code, 0, ls.err);
      assert.ok(ls.out.includes(tlId), ls.out);

      const replies = runMcp(PORT, [
        { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
        { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'stage', arguments: { stage: 'all' } } },
        { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'switch_timeline', arguments: { timeline: tlId } } },
        { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'timelines', arguments: {} } },
        { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'switch_timeline', arguments: { timeline: 'main' } } },
        { jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'batch', arguments: { expectedRev: 9999, commands: [{ command: 'add_marker', args: { frame: 0, label: 'x' } }] } } },
        { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'read_transcript', arguments: { id: assetId } } },
      ]);
      const byId = new Map(replies.filter((r) => r.id !== undefined).map((r) => [r.id, r]));
      assert.ok(byId.get(3).result.content[0].text.includes(tlId), 'MCP switch_timeline failed');
      assert.ok(byId.get(4).result.content[0].text.includes(`Active target: ${tlId}`), 'MCP timelines target failed');
      assert.strictEqual(byId.get(6).result.isError, true, 'MCP batch with stale expectedRev should fail');
      assert.ok(byId.get(7).result.content[0].text.includes('end-to-end CLI transcript test'), 'MCP read_transcript failed');
    });

    await test('E2E step 6 (CLI): approve storyboard + plates -> draft render -> QC', async () => {
      for (const stop of ['storyboard', 'plates']) {
        const sub = runCli(PORT, ['review', 'submit', stop, `${stop} ok`]);
        assert.strictEqual(sub.code, 0, sub.err);
        const rev = (await req(PORT, 'GET', '/api/doc/review')).body;
        const entry = rev.stops.find((s) => s.name === stop);
        const app = await req(PORT, 'POST', '/api/doc/review/approve', { stop, hash: entry.hash });
        assert.strictEqual(app.status, 200, JSON.stringify(app.body));
      }
      const rnd = runCli(PORT, ['render', '--wait']);
      assert.strictEqual(rnd.code, 0, rnd.err);
      assert.ok(rnd.out.includes('Done:'), rnd.out);

      const qc = runCli(PORT, ['qc']);
      assert.strictEqual(qc.code, 0, qc.err);
      assert.ok(qc.out.includes('0 failed'), qc.out);
    });
  } finally {
    if (origProj) await req(PORT, 'POST', '/api/projects/switch', { slug: origProj }).catch(() => {});
    if (testSlug) {
      await req(PORT, 'POST', '/api/projects/delete', { slug: testSlug }).catch(() => {});
      fs.rmSync(path.join(ROOT, 'projects', testSlug), { recursive: true, force: true });
    }
    fs.rmSync(mediaTmp, { recursive: true, force: true });
    srv.kill();
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
