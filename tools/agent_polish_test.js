#!/usr/bin/env node
'use strict';
/*
 * Verification suite for Build 35 (agent-friendliness & reliability polish):
 * - Windows-safe atomic writes (doc/atomic.js)
 * - Command parameter schemas via HTTP, CLI, and MCP
 * - MCP default stage = all (with opt-in narrow stages still working)
 * - Project pinning (409 project_changed on silent UI project switch + MCP auto-pin & resync)
 * - Full MCP & CLI coverage for projects, templates, SFX, music, voice/pronunciation
 * - Manual-mode & agent-actor guardrails on template/audio helper routes
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn, spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const { writeAtomic } = require('../doc/atomic');
const { COMMANDS } = require('../doc/commands');
const { SCHEMAS } = require('../doc/schemas');

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); console.log('  ok ', name); passed++; }
  catch (e) { console.error('  FAIL', name, '\n   ', e.stack || e.message); failed++; }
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
        resolve({ status: res.statusCode, headers: res.headers, body: j });
      });
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}

function runCli(port, args) {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'cli', 'cutwright.js'), '--url', `http://localhost:${port}`, ...args], {
    cwd: ROOT, encoding: 'utf8', timeout: 60000,
  });
  return { code: r.status, out: (r.stdout || '').trim(), err: (r.stderr || '').trim() };
}

function runMcp(port, messages, extraEnv = {}) {
  const input = messages.map((m) => JSON.stringify(m)).join('\n') + '\n';
  const r = spawnSync(process.execPath, [path.join(ROOT, 'cli', 'mcp.js')], {
    cwd: ROOT,
    env: { ...process.env, CUTWRIGHT_URL: `http://localhost:${port}`, ...extraEnv },
    input, encoding: 'utf8', timeout: 30000,
  });
  return (r.stdout || '').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
}

function startMcp(port, extraEnv = {}) {
  const child = spawn(process.execPath, [path.join(ROOT, 'cli', 'mcp.js')], {
    cwd: ROOT,
    env: { ...process.env, CUTWRIGHT_URL: `http://localhost:${port}`, ...extraEnv },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let buf = '';
  const pending = new Map();
  child.stdout.on('data', (d) => {
    buf += d.toString();
    let idx;
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      if (msg.id !== undefined && pending.has(msg.id)) {
        const res = pending.get(msg.id);
        pending.delete(msg.id);
        res(msg);
      }
    }
  });
  let seq = 1;
  const call = (method, params = {}) => new Promise((resolve) => {
    const id = seq++;
    pending.set(id, resolve);
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
  return { call, close: () => { try { child.stdin.end(); } catch { /* ignore */ } try { child.kill(); } catch { /* ignore */ } } };
}

(async () => {
  console.log('Agent polish unit checks');

  await test('writeAtomic writes safely with unique temp files and leaves no .tmp artifacts', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-atomic-'));
    try {
      const target = path.join(tmp, 'nested', 'state.json');
      for (let i = 0; i < 20; i++) writeAtomic(target, JSON.stringify({ n: i }));
      assert.strictEqual(JSON.parse(fs.readFileSync(target, 'utf8')).n, 19);
      const files = fs.readdirSync(path.dirname(target));
      assert.deepStrictEqual(files, ['state.json']);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  await test('every timeline command has a schema entry in doc/schemas.js', () => {
    for (const name of Object.keys(COMMANDS)) {
      assert.ok(SCHEMAS[name], `Missing schema for command "${name}"`);
      assert.ok(SCHEMAS[name].summary, `Missing summary for "${name}"`);
      assert.ok(SCHEMAS[name].args && typeof SCHEMAS[name].args === 'object', `Missing args for "${name}"`);
    }
  });

  console.log('\nAgent polish integration checks (live server + CLI + MCP)');
  const PORT = 3398;
  const srv = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT), NO_OPEN: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let srvErr = '';
  srv.stderr.on('data', (d) => { srvErr += d.toString(); });
  let ready = false;
  for (let i = 0; i < 40; i++) {
    try { const r = await req(PORT, 'GET', '/api/projects'); if (r.status === 200) { ready = true; break; } } catch { /* wait */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  if (!ready) { srv.kill(); throw new Error('Server failed to start: ' + srvErr); }

  const origProj = (await req(PORT, 'GET', '/api/projects')).body.active;
  const createdSlugs = [];
  try {
    await test('GET /api/doc/commands, CLI commands, and MCP commands return full parameter schemas', async () => {
      const r = await req(PORT, 'GET', '/api/doc/commands');
      assert.strictEqual(r.status, 200);
      assert.ok(r.body.schemas && r.body.schemas.add_clip && r.body.schemas.trim && r.body.props && r.body.trackAccepts);
      assert.ok(r.headers['x-cutwright-active-project'], 'X-Cutwright-Active-Project header should be set');

      const r1 = await req(PORT, 'GET', '/api/doc/commands?command=trim');
      assert.strictEqual(r1.status, 200);
      assert.ok(r1.body.schema.args.edge && r1.body.schema.args.by);

      const cli = runCli(PORT, ['commands', 'add_clip']);
      assert.strictEqual(cli.code, 0, cli.err);
      assert.ok(cli.out.includes('trackId') && cli.out.includes('assetId') && cli.out.includes('bindId'), cli.out);
    });

    await test('MCP defaults to stage=all (all tools visible) while CUTWRIGHT_STAGE=edit still narrows', () => {
      const def = runMcp(PORT, [
        { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
        { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
        { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'commands', arguments: { command: 'set_transition' } } },
      ]);
      const names = def.find((m) => m.id === 2).result.tools.map((t) => t.name);
      for (const expected of ['do', 'still', 'stop_sheet', 'render', 'qc', 'projects', 'templates', 'create_from_template', 'sfx_add_clip', 'music_add_clip', 'voice_sync_timeline', 'pronunciation_set']) {
        assert.ok(names.includes(expected), `Default MCP tools/list missing "${expected}"`);
      }
      const cmdTxt = def.find((m) => m.id === 3).result.content[0].text;
      assert.ok(cmdTxt.includes('clipId') && cmdTxt.includes('fade'), cmdTxt);

      const narrow = runMcp(PORT, [
        { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
        { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
      ], { CUTWRIGHT_STAGE: 'edit' });
      const narrowNames = narrow.find((m) => m.id === 2).result.tools.map((t) => t.name);
      assert.ok(narrowNames.includes('do') && !narrowNames.includes('still') && !narrowNames.includes('qc'));
    });

    let projA = '', projB = '';
    await test('MCP creates projects from template & blank, lists templates/projects, and switches cleanly', async () => {
      const mcp = startMcp(PORT);
      try {
        await mcp.call('initialize');
        const tList = await mcp.call('tools/call', { name: 'templates' });
        assert.ok(!tList.result.isError && tList.result.content[0].text.includes('movie-recap'));

        const c1 = await mcp.call('tools/call', { name: 'create_from_template', arguments: { templateId: 'movie-recap', name: 'polish_a_' + Date.now() } });
        assert.ok(!c1.result.isError, JSON.stringify(c1));
        projA = (await req(PORT, 'GET', '/api/projects')).body.active;
        createdSlugs.push(projA);

        const c2 = await mcp.call('tools/call', { name: 'create_project', arguments: { name: 'polish_b_' + Date.now() } });
        assert.ok(!c2.result.isError, JSON.stringify(c2));
        projB = (await req(PORT, 'GET', '/api/projects')).body.active;
        createdSlugs.push(projB);

        const sw = await mcp.call('tools/call', { name: 'switch_project', arguments: { slug: projA } });
        assert.ok(!sw.result.isError && sw.result.content[0].text.includes(projA));
      } finally {
        mcp.close();
      }
    });

    await test('Project pinning catches silent UI project switch (409 project_changed) and summary resyncs MCP', async () => {
      const mcp = startMcp(PORT);
      try {
        await mcp.call('initialize');
        const sumA = await mcp.call('tools/call', { name: 'summary' });
        assert.ok(!sumA.result.isError && sumA.result.content[0].text.includes('polish_a_'));

        // User switches project in the browser behind the agent's back
        const sw = await req(PORT, 'POST', '/api/projects/switch', { slug: projB });
        assert.strictEqual(sw.status, 200);

        // Next MCP edit MUST fail with project_changed instead of silently editing projB
        const staleEdit = await mcp.call('tools/call', { name: 'do', arguments: { command: 'add_marker', args: { frame: 10, label: 'oops' } } });
        assert.ok(staleEdit.result.isError && staleEdit.result.content[0].text.includes('project_changed'), JSON.stringify(staleEdit));

        // Calling summary resyncs the MCP pin to projB
        const sumB = await mcp.call('tools/call', { name: 'summary' });
        assert.ok(!sumB.result.isError && sumB.result.content[0].text.includes('polish_b_'));

        // Now edit succeeds on projB
        const okEdit = await mcp.call('tools/call', { name: 'do', arguments: { command: 'add_marker', args: { frame: 10, label: 'synced' } } });
        assert.ok(!okEdit.result.isError, JSON.stringify(okEdit));
      } finally {
        mcp.close();
      }

      // CLI --project flag also enforces pinning
      const badCli = runCli(PORT, ['--project', projA, 'summary']);
      assert.notStrictEqual(badCli.code, 0);
      assert.ok(badCli.err.includes('project_changed'), badCli.err);
    });

    await test('CLI & MCP SFX, pronunciation, and manual-mode guardrails work end-to-end', async () => {
      // Ensure starter SFX exist and place one as agent via CLI
      const st = runCli(PORT, ['sfx', 'starter']);
      assert.strictEqual(st.code, 0, st.err);
      const list = runCli(PORT, ['sfx', 'list', '--json']);
      assert.strictEqual(list.code, 0, list.err);
      const firstId = JSON.parse(list.out).sounds[0].id;

      const add = runCli(PORT, ['sfx', 'add', firstId, '--start', '30', '--volume', '0.7', '--json']);
      assert.strictEqual(add.code, 0, add.err);
      const placed = JSON.parse(add.out);
      assert.ok(placed.clipId, add.out);

      // Agent-placed SFX clip must NOT be auto-locked as user-edited
      const docAfter = (await req(PORT, 'GET', '/api/doc')).body.timeline;
      assert.strictEqual(docAfter.locks[placed.clipId], undefined, 'Agent-added SFX clip should not be user-locked');

      // Pronunciation round-trip via MCP
      const mcpRes = runMcp(PORT, [
        { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
        { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'pronunciation_set', arguments: { project: { Gojo: 'Go-joe' } } } },
        { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'pronunciation_get', arguments: {} } },
        { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'voice_status', arguments: {} } },
      ]);
      assert.ok(!mcpRes.find((m) => m.id === 2).result.isError);
      const pron = JSON.parse(mcpRes.find((m) => m.id === 3).result.content[0].text);
      assert.strictEqual(pron.project.Gojo, 'Go-joe');
      assert.ok(mcpRes.find((m) => m.id === 4).result.content[0].text.includes('Voice segments:'));

      // Manual mode must block agent helper mutations (sfx/add-clip & templates/apply)
      await req(PORT, 'POST', '/api/doc/review/mode', { mode: 'manual' });
      const blockedSfx = runCli(PORT, ['sfx', 'add', firstId, '--start', '90']);
      assert.notStrictEqual(blockedSfx.code, 0, 'sfx add must be blocked in manual mode');
      assert.ok(blockedSfx.err.includes('Manual mode'), blockedSfx.err);

      const blockedTpl = runCli(PORT, ['template', 'apply', 'stat-explainer']);
      assert.notStrictEqual(blockedTpl.code, 0, 'template apply must be blocked in manual mode');
      assert.ok(blockedTpl.err.includes('Manual mode'), blockedTpl.err);
    });
  } finally {
    try { await req(PORT, 'POST', '/api/projects/switch', { slug: origProj }); } catch { /* ignore */ }
    for (const s of createdSlugs) {
      try { fs.rmSync(path.join(ROOT, 'projects', s), { recursive: true, force: true }); } catch { /* ignore */ }
    }
    srv.kill();
  }

  console.log(`\nAgent polish tests: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
