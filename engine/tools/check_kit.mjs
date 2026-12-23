#!/usr/bin/env node
// Kit smoke test: (1) the kit and example scenes type-check, (2) the contract check ACCEPTS every example scene,
// (3) the contract check REJECTS a scene that breaks the rules. Exit code 1 on any failure.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const eng = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let failed = 0;
const ok = (m) => console.log('PASS  ' + m);
const bad = (m) => { failed++; console.log('FAIL  ' + m); };

// 1. type check
const tsc = spawnSync(process.execPath, [path.join(eng, 'node_modules', 'typescript', 'bin', 'tsc'), '-p', path.join(eng, 'tsconfig.kit.json')], {encoding: 'utf8'});
tsc.status === 0 ? ok('kit + examples type-check') : bad('type check:\n' + (tsc.stdout + tsc.stderr).split('\n').slice(0, 12).join('\n'));

// 2 + 3. contract check
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-kit-'));
const badFile = path.join(tmp, 'evil.tsx');
fs.writeFileSync(badFile, `import React from 'react';
import fs from 'fs';
import {Audio} from 'remotion';
export const cost = 'low';
const S = () => { fetch('https://example.com'); return <div>{Math.random()}</div>; };
export default S;
`);
const exDir = path.join(eng, 'kit', 'examples');
const examples = fs.readdirSync(exDir).filter((f) => f.endsWith('.tsx')).map((f) => ({id: f.replace('.tsx', ''), file: path.join(exDir, f)}));
const out = path.join(tmp, 'report.json');
const man = path.join(tmp, 'manifest.json');
fs.writeFileSync(man, JSON.stringify({out, scenes: [...examples, {id: 'evil', file: badFile}]}));
const chk = spawnSync(process.execPath, [path.join(eng, 'tools', 'check_scenes.mjs'), man], {encoding: 'utf8'});
let rep = null;
try { rep = JSON.parse(fs.readFileSync(out, 'utf8')).scenes; } catch { /* handled below */ }
if (!rep) bad('contract check produced no report:\n' + (chk.stdout + chk.stderr).slice(0, 400));
else {
  for (const e of examples) {
    const r = rep[e.id];
    r && !r.errors.length ? ok(`contract accepts example "${e.id}"`) : bad(`contract rejected example "${e.id}": ${JSON.stringify(r && r.errors).slice(0, 200)}`);
  }
  const ev = rep.evil;
  ev && ev.errors.length >= 3 ? ok(`contract rejects broken scene (${ev.errors.length} errors: ${ev.errors.map((x) => x.message.slice(0, 40)).join(' | ')})`) : bad('contract did NOT reject the broken scene: ' + JSON.stringify(ev));
}
fs.rmSync(tmp, {recursive: true, force: true});
console.log(failed ? `\n${failed} check(s) failed` : '\nKit smoke test: all passed');
process.exit(failed ? 1 : 0);
