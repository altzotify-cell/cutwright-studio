#!/usr/bin/env node
'use strict';
/*
 * Cross-platform test runner (`npm run test:all`).
 * Runs all core Node suites unconditionally, and runs Remotion / Playwright suites when those dependencies are present.
 */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const hasEngine = fs.existsSync(path.join(ROOT, 'engine', 'node_modules', 'remotion'));

function findPython() {
  for (const cmd of ['python3', 'python']) {
    const r = spawnSync(cmd, ['--version'], { encoding: 'utf8' });
    if (r.status === 0) return cmd;
  }
  return null;
}

const py = findPython();
let hasPlaywright = false;
if (py) {
  const r = spawnSync(py, ['-c', 'import playwright'], { stdio: 'ignore' });
  hasPlaywright = r.status === 0;
}

const suites = [
  { name: 'test:doc', cmd: process.execPath, args: ['tools/doc_test.js'], req: null },
  { name: 'test:review', cmd: process.execPath, args: ['tools/review_test.js'], req: null },
  { name: 'test:relpath', cmd: process.execPath, args: ['tools/relpath_test.js'], req: null },
  { name: 'test:footage', cmd: process.execPath, args: ['tools/footage_test.js'], req: null },
  { name: 'test:audio', cmd: process.execPath, args: ['tools/audio_tracks_test.js'], req: null },
  { name: 'test:templates', cmd: process.execPath, args: ['tools/templates_test.js'], req: null },
  { name: 'test:fixup', cmd: process.execPath, args: ['tools/fixup_agent_gaps_test.js'], req: null },
  { name: 'test:polish', cmd: process.execPath, args: ['tools/agent_polish_test.js'], req: null },
  { name: 'test:preview', cmd: process.execPath, args: ['tools/live_preview_test.js'], req: null },
  { name: 'test:api', cmd: process.execPath, args: ['tools/api_sweep.js'], req: null },
  { name: 'smoke', cmd: process.execPath, args: ['tools/smoke.js'], req: hasEngine ? null : 'requires engine/node_modules (Remotion)' },
  { name: 'test:flow', cmd: process.execPath, args: ['tools/flow_test.js'], req: hasEngine ? null : 'requires engine/node_modules (Remotion)' },
  { name: 'test:kit-render', cmd: process.execPath, args: ['tools/kit_render_test.js'], req: hasEngine ? null : 'requires engine/node_modules (Remotion)' },
  { name: 'test:ui', cmd: py, args: ['tools/ui_clickthrough.py'], req: hasPlaywright ? null : 'requires Python + Playwright' },
  { name: 'test:editor', cmd: py, args: ['tools/editor_test.py'], req: hasPlaywright ? null : 'requires Python + Playwright' },
  { name: 'test:studio', cmd: py, args: ['tools/studio_features_test.py'], req: hasPlaywright ? null : 'requires Python + Playwright' },
  { name: 'test:render', cmd: py, args: ['tools/render_test.py'], req: (py && hasEngine) ? null : 'requires Python + Remotion engine' },
  { name: 'test:agent', cmd: py, args: ['tools/agent_test.py'], req: (py && hasEngine) ? null : 'requires Python + Remotion engine' },
];

const results = [];
let failed = 0;

for (const s of suites) {
  if (s.req) {
    console.log(`\n=== ${s.name}: SKIPPED (${s.req}) ===`);
    results.push({ name: s.name, status: 'SKIP', reason: s.req });
    continue;
  }
  console.log(`\n=== Running ${s.name} ===`);
  const t0 = Date.now();
  const r = spawnSync(s.cmd, s.args, { cwd: ROOT, stdio: 'inherit', env: { ...process.env, NO_OPEN: '1' } });
  const sec = ((Date.now() - t0) / 1000).toFixed(1);
  if (r.status === 0) {
    results.push({ name: s.name, status: 'PASS', sec });
  } else {
    failed++;
    results.push({ name: s.name, status: 'FAIL', sec, code: r.status });
  }
}

console.log('\n================ SUMMARY ================');
for (const r of results) {
  if (r.status === 'SKIP') console.log(`  SKIP  ${r.name.padEnd(16)} (${r.reason})`);
  else console.log(`  ${r.status.padEnd(4)}  ${r.name.padEnd(16)} ${r.sec}s`);
}
const passed = results.filter((r) => r.status === 'PASS').length;
const skipped = results.filter((r) => r.status === 'SKIP').length;
console.log(`\nPassed: ${passed}, Failed: ${failed}, Skipped: ${skipped}`);
process.exit(failed ? 1 : 0);
