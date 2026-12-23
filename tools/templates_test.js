#!/usr/bin/env node
'use strict';
/*
 * Phase 8 verification: four starter templates (movie-recap, comic-recap, stat-explainer, short-form),
 * valid timeline documents, agent briefs, non-blocking blank project creation, and live API checks.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const starters = require('../templates/starters');
const M = require('../doc/model');

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); console.log('  ok ', name); passed++; }
  catch (e) { console.error('  FAIL', name, '\n   ', e.stack || e.message); failed++; }
}

function req(port, method, urlPath, body) {
  return new Promise((resolve, reject) => {
    const data = body !== undefined ? JSON.stringify(body) : null;
    const r = http.request({
      host: '127.0.0.1', port, path: urlPath, method, timeout: 30000,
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
  console.log('Phase 8 unit tests: starter templates & documents');
  const expectedIds = ['movie-recap', 'comic-recap', 'stat-explainer', 'short-form'];

  await test('all four starter templates exist with valid metadata and agent briefs', () => {
    const list = starters.list();
    assert.strictEqual(list.length, 4);
    assert.deepStrictEqual(list.map((t) => t.id), expectedIds);
    for (const id of expectedIds) {
      const t = starters.find(id);
      assert.ok(t, `template ${id} exists`);
      assert.ok(t.brief && t.brief.length > 100, `${id} has non-empty agent brief`);
      const doc = t.buildTimeline(t.fps);
      const repaired = M.repair(doc);
      assert.strictEqual(repaired.tracks.length, doc.tracks.length, `${id} tracks survive repair`);
      assert.strictEqual(repaired.clips.length, doc.clips.length, `${id} clips survive repair`);
      assert.strictEqual(repaired.markers.length, doc.markers.length, `${id} markers survive repair`);
      assert.ok(repaired.tracks.some((tr) => tr.kind === 'video'), `${id} has video track`);
      assert.ok(repaired.tracks.some((tr) => tr.kind === 'audio'), `${id} has audio track`);
      assert.ok(repaired.tracks.some((tr) => tr.kind === 'caption'), `${id} has caption track`);
      assert.ok(repaired.markers.length >= 4, `${id} has beat markers`);
    }
    const sf = starters.find('short-form');
    assert.strictEqual(sf.width, 1080);
    assert.strictEqual(sf.height, 1920);
  });

  console.log('\nPhase 8 live-server HTTP tests');
  const PORT = 3398;
  const srv = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let srvErr = '';
  srv.stderr.on('data', (d) => { srvErr += d.toString(); });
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
  const createdSlugs = [];
  try {
    await test('GET /api/templates and GET /api/templates/get return starter shelf', async () => {
      const r = await req(PORT, 'GET', '/api/templates');
      assert.strictEqual(r.status, 200);
      assert.strictEqual(r.body.templates.length, 4);
      const g = await req(PORT, 'GET', '/api/templates/get?id=stat-explainer');
      assert.strictEqual(g.status, 200);
      assert.strictEqual(g.body.template.id, 'stat-explainer');
      assert.ok(g.body.template.previewTimeline.tracks.length >= 6);
      const bad = await req(PORT, 'GET', '/api/templates/get?id=nope');
      assert.strictEqual(bad.status, 404);
    });

    await test('POST /api/templates/create creates project with timeline + AGENT_BRIEF.md visible in agent summary', async () => {
      const r = await req(PORT, 'POST', '/api/templates/create', { templateId: 'short-form', name: 'p8_short_' + Date.now(), open: true });
      assert.strictEqual(r.status, 200, JSON.stringify(r.body));
      const slug = r.body.slug;
      createdSlugs.push(slug);
      const dir = path.join(ROOT, 'projects', slug);
      const pj = JSON.parse(fs.readFileSync(path.join(dir, 'project.json'), 'utf8'));
      assert.strictEqual(pj.width, 1080);
      assert.strictEqual(pj.height, 1920);
      assert.strictEqual(pj.templateId, 'short-form');
      assert.ok(fs.existsSync(path.join(dir, 'AGENT_BRIEF.md')), 'AGENT_BRIEF.md should exist');

      const doc = (await req(PORT, 'GET', '/api/doc')).body.timeline;
      assert.ok(doc.tracks.length >= 6);
      assert.ok(doc.markers.length >= 4);

      const sum = await req(PORT, 'GET', '/api/agent/summary');
      assert.strictEqual(sum.status, 200);
      assert.ok(sum.body.text.includes('Template: short-form'), 'summary should include template id');
      assert.ok(sum.body.text.includes('Agent brief (AGENT_BRIEF.md)'), 'summary should include agent brief');
    });

    await test('Blank project creation is never blocked, and POST /api/templates/apply works non-destructively', async () => {
      const blank = await req(PORT, 'POST', '/api/projects/create', { name: 'p8_blank_' + Date.now(), open: true });
      assert.strictEqual(blank.status, 200);
      const slug = blank.body.active;
      createdSlugs.push(slug);
      const docBefore = (await req(PORT, 'GET', '/api/doc')).body.timeline;
      assert.strictEqual(docBefore.tracks.length, 3, 'blank project starts with default 3 tracks');

      const app = await req(PORT, 'POST', '/api/templates/apply', { templateId: 'movie-recap' });
      assert.strictEqual(app.status, 200, JSON.stringify(app.body));
      assert.ok(app.body.appliedCommands > 0);
      const docAfter = (await req(PORT, 'GET', '/api/doc')).body.timeline;
      assert.ok(docAfter.markers.length >= 5, 'movie-recap markers should be applied');
      assert.ok(fs.existsSync(path.join(ROOT, 'projects', slug, 'AGENT_BRIEF.md')));
    });
  } finally {
    if (origProj) await req(PORT, 'POST', '/api/projects/switch', { slug: origProj }).catch(() => {});
    for (const s of createdSlugs) {
      await req(PORT, 'POST', '/api/projects/delete', { slug: s }).catch(() => {});
      fs.rmSync(path.join(ROOT, 'projects', s), { recursive: true, force: true });
    }
    srv.kill();
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
