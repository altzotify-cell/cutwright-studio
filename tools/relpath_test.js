'use strict';
// Regression: assets stored with a project-relative path (.assets/<id>/source.mp4, as drag-and-drop writes them)
// must pass the render check, and a missing managed copy must give an honest message.   node tools/relpath_test.js
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const { resolveAssetPath } = require('../render/paths');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-rel-'));
const dir = path.join(tmp, 'proj'); fs.mkdirSync(path.join(dir, '.assets', 'vid_1'), { recursive: true });
fs.writeFileSync(path.join(dir, 'project.json'), JSON.stringify({ name: 'T', width: 1920, height: 1080, fps: 30 }));
fs.writeFileSync(path.join(dir, '.assets', 'vid_1', 'source.mp4'), 'x');

// helper
assert.strictEqual(resolveAssetPath(dir, '.assets/vid_1/source.mp4'), path.join(dir, '.assets', 'vid_1', 'source.mp4'));
const abs = path.join(tmp, 'elsewhere.mp4');
assert.strictEqual(resolveAssetPath(dir, abs), abs);
assert.strictEqual(resolveAssetPath(dir, ''), null);

// plan
const mkdoc = (p) => ({ rev: 1, settings: {}, markers: [], comments: [], proposals: [], locks: {},
  tracks: [{ id: 'V1', kind: 'video', name: 'V1', muted: false }],
  clips: [{ id: 'c1', type: 'footage', trackId: 'V1', assetId: 'vid_1', start: 0, duration: 30, in: 0, speed: 1, volume: 1, props: {}, transition: null, name: 'clip', text: '' }],
  assets: { vid_1: { id: 'vid_1', kind: 'video', name: 'promo', durationFrames: 720, path: p, info: { hasAudio: true } } } });
let current = mkdoc('.assets/vid_1/source.mp4');
class HttpError extends Error {}
const ctx = { api: {}, sse() {}, HttpError, readJson: async () => ({}), log() {}, PROJECT: dir, RENDERS: path.join(tmp, 'renders'),
  doc: { store: { load: () => current, fpsOf: () => 30 }, variants: { resolve: (r) => r } } };
require('../render')(ctx);

let plan = ctx.timelineRender.makePlan(dir, false);
assert.deepStrictEqual(plan.errors, [], 'relative managed path must resolve: ' + plan.errors.join('; '));
assert.ok(path.isAbsolute(plan.layers[0].src), 'layer src must be absolute for ffmpeg');
plan = ctx.timelineRender.makePlan(dir, true);
assert.deepStrictEqual(plan.errors, []);

// missing managed copy -> honest message, not "relink in the Files tab"
fs.unlinkSync(path.join(dir, '.assets', 'vid_1', 'source.mp4'));
plan = ctx.timelineRender.makePlan(dir, false);
assert.strictEqual(plan.errors.length, 1);
assert.ok(/Import the file again/.test(plan.errors[0]) && !/Files tab/.test(plan.errors[0]), plan.errors[0]);

// linked absolute file that moved -> relink wording
current = mkdoc(abs);
plan = ctx.timelineRender.makePlan(dir, false);
assert.ok(/relink/.test(plan.errors[0]), plan.errors[0]);
fs.writeFileSync(abs, 'x');
assert.deepStrictEqual(ctx.timelineRender.makePlan(dir, false).errors, []);
console.log('relpath_test: OK');
