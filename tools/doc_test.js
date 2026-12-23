'use strict';
// Unit tests for the timeline document (Phase 1): every command, bad input, undo/redo, locks, proposals, changes, migration.
// Runs on a throwaway folder. No server, no network.   node tools/doc_test.js
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const createStore = require('../doc/store');
const { importCompositions } = require('../doc');
const M = require('../doc/model');

let pass = 0, fail = 0;
const t = (name, fn) => { try { fn(); pass++; console.log('  ok  ' + name); } catch (e) { fail++; console.log('FAIL  ' + name + '\n      ' + (e && e.message)); } };
const code = (fn, c) => { try { fn(); } catch (e) { assert.strictEqual(e.code, c, `expected code ${c}, got ${e.code}: ${e.message}`); return e; } assert.fail(`expected error ${c}, got success`); };

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-doc-'));
let n = 0;
function project(extra = {}) {
  const dir = path.join(tmp, 'p' + (++n));
  fs.mkdirSync(path.join(dir, 'src', 'compositions'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'project.json'), JSON.stringify({ name: 'T', kind: 'blank', width: 1920, height: 1080, fps: 30, ...extra }));
  return dir;
}
const store = createStore({ migrate: importCompositions });
const U = (dir, command, args, o = {}) => store.execute(dir, { command, args, actor: 'user', ...o });
const A = (dir, command, args, o = {}) => store.execute(dir, { command, args, actor: 'agent', ...o });
const doc = (dir) => store.load(dir);
const clip = (dir, id) => doc(dir).clips.find((c) => c.id === id);

/** a project with a 300-frame video asset, one footage clip c4 at 0..300 on t1 (placed by the agent, so unlocked) */
function seeded() {
  const dir = project();
  A(dir, 'register_asset', { id: 'vid', kind: 'video', name: 'Interview', durationFrames: 600 });
  A(dir, 'register_asset', { id: 'wav', kind: 'audio', durationFrames: 900 });
  const r = A(dir, 'add_clip', { type: 'footage', trackId: 't1', assetId: 'vid', start: 0, duration: 300, name: 'Intro' });
  return { dir, c: r.result.clipId };
}

console.log('model / defaults');
t('a project with no timeline loads a default (3 tracks, rev 0, ripple off, snap on)', () => {
  const d = doc(project());
  assert.strictEqual(d.rev, 0); assert.strictEqual(d.tracks.length, 3);
  assert.strictEqual(d.settings.ripple, false); assert.strictEqual(d.settings.snap, true);
});
t('repair() survives garbage', () => {
  for (const g of [null, 5, 'x', [], { tracks: 'no', clips: 7 }, { tracks: [{ id: 'a', kind: 'zzz' }], clips: [{}, null] }]) { const d = M.repair(g); assert.ok(d.tracks.length >= 1); assert.deepStrictEqual(d.clips, []); }
});

console.log('commands: good paths');
t('register_asset + add_clip uses the asset length when duration is omitted', () => {
  const dir = project(); A(dir, 'register_asset', { id: 'v', kind: 'video', durationFrames: 450 });
  const r = A(dir, 'add_clip', { type: 'footage', trackId: 't1', assetId: 'v', start: 30 });
  assert.strictEqual(clip(dir, r.result.clipId).duration, 450);
});
t('add_clip: title / scene / caption / audio types', () => {
  const dir = project();
  A(dir, 'add_clip', { type: 'title', trackId: 't1', start: 0, duration: 60, text: 'Hello' });
  A(dir, 'add_clip', { type: 'scene', trackId: 't1', start: 60, duration: 60, scene: 'Hello' });
  A(dir, 'add_clip', { type: 'caption', trackId: 't3', start: 0, duration: 30, text: 'hi' });
  A(dir, 'register_asset', { id: 's', kind: 'audio', durationFrames: 100 });
  A(dir, 'add_clip', { type: 'sfx', trackId: 't2', assetId: 's', start: 5 });
  assert.strictEqual(doc(dir).clips.length, 4);
});
t('move changes start and track', () => {
  const { dir, c } = seeded(); const tid = A(dir, 'add_track', { kind: 'video' }).result.trackId;
  A(dir, 'move', { clipId: c, start: 500, trackId: tid });
  assert.deepStrictEqual([clip(dir, c).start, clip(dir, c).trackId], [500, tid]);
  code(() => A(dir, 'move', { clipId: c, trackId: 't2' }), 'bad_args'); // a footage clip cannot go on an audio track
});
t('trim end shortens; trim start moves the source in-point at speed 1', () => {
  const { dir, c } = seeded();
  A(dir, 'trim', { clipId: c, edge: 'end', by: -50 }); assert.strictEqual(clip(dir, c).duration, 250);
  A(dir, 'trim', { clipId: c, edge: 'start', by: 20 });
  const k = clip(dir, c); assert.deepStrictEqual([k.start, k.duration, k.in], [20, 230, 20]);
});
t('trim start scales the in-point by speed', () => {
  const { dir, c } = seeded(); A(dir, 'set_speed', { clipId: c, speed: 2 }); // 300 -> 150 frames
  assert.strictEqual(clip(dir, c).duration, 150);
  A(dir, 'trim', { clipId: c, edge: 'start', by: 10 }); assert.strictEqual(clip(dir, c).in, 20);
});
t('trim end can extend up to the source length and no further', () => {
  const { dir, c } = seeded();
  A(dir, 'trim', { clipId: c, edge: 'end', by: 300 }); assert.strictEqual(clip(dir, c).duration, 600);
  code(() => A(dir, 'trim', { clipId: c, edge: 'end', by: 1 }), 'bad_args');
});
t('split makes two clips that cover the same frames and source range', () => {
  const { dir, c } = seeded();
  const r = A(dir, 'split', { clipId: c, at: 100 });
  const l = clip(dir, c), rt = clip(dir, r.result.rightId);
  assert.deepStrictEqual([l.start, l.duration, rt.start, rt.duration, rt.in], [0, 100, 100, 200, 100]);
});
t('delete leaves the gap by default; ripple_delete closes it', () => {
  const { dir, c } = seeded();
  const b = A(dir, 'add_clip', { type: 'footage', trackId: 't1', assetId: 'vid', start: 300, duration: 100 }).result.clipId;
  A(dir, 'delete', { clipId: c }); assert.strictEqual(clip(dir, b).start, 300);
  const dir2 = seeded(); const b2 = A(dir2.dir, 'add_clip', { type: 'footage', trackId: 't1', assetId: 'vid', start: 300, duration: 100 }).result.clipId;
  A(dir2.dir, 'ripple_delete', { clipId: dir2.c }); assert.strictEqual(clip(dir2.dir, b2).start, 0);
});
t('delete follows the ripple setting, and an explicit ripple:false overrides it', () => {
  const s = seeded(); const b = A(s.dir, 'add_clip', { type: 'footage', trackId: 't1', assetId: 'vid', start: 300, duration: 100 }).result.clipId;
  A(s.dir, 'set_settings', { ripple: true });
  A(s.dir, 'delete', { clipId: s.c }); assert.strictEqual(clip(s.dir, b).start, 0);
  const s2 = seeded(); const b2 = A(s2.dir, 'add_clip', { type: 'footage', trackId: 't1', assetId: 'vid', start: 300, duration: 100 }).result.clipId;
  A(s2.dir, 'set_settings', { ripple: true }); A(s2.dir, 'delete', { clipId: s2.c, ripple: false }); assert.strictEqual(clip(s2.dir, b2).start, 300);
});
t('ripple trim moves later clips with the edge', () => {
  const s = seeded(); const b = A(s.dir, 'add_clip', { type: 'footage', trackId: 't1', assetId: 'vid', start: 300, duration: 100 }).result.clipId;
  A(s.dir, 'trim', { clipId: s.c, edge: 'end', by: -100, ripple: true });
  assert.strictEqual(clip(s.dir, b).start, 200);
  A(s.dir, 'trim', { clipId: s.c, edge: 'start', by: 50, ripple: true });
  assert.deepStrictEqual([clip(s.dir, s.c).start, clip(s.dir, s.c).duration, clip(s.dir, b).start], [0, 150, 150]);
});
t('set_clip, set_transition, set_speed', () => {
  const { dir, c } = seeded();
  A(dir, 'set_clip', { clipId: c, name: 'Opening', volume: 0.5, props: { scale: 1.2, x: 40 } });
  A(dir, 'set_transition', { clipId: c, type: 'fade', frames: 20 });
  const k = clip(dir, c); assert.deepStrictEqual([k.name, k.volume, k.props.scale, k.transition.type, k.transition.frames], ['Opening', 0.5, 1.2, 'fade', 20]);
  A(dir, 'set_transition', { clipId: c, type: 'none' }); assert.strictEqual(clip(dir, c).transition, null);
});
t('tracks: add, rename, mute, remove', () => {
  const dir = project(); const id = A(dir, 'add_track', { kind: 'audio', name: 'Music' }).result.trackId;
  A(dir, 'set_track', { trackId: id, name: 'Score', muted: true });
  const tr = doc(dir).tracks.find((x) => x.id === id); assert.deepStrictEqual([tr.name, tr.muted], ['Score', true]);
  A(dir, 'remove_track', { trackId: id }); assert.ok(!doc(dir).tracks.find((x) => x.id === id));
});
t('markers and comments', () => {
  const dir = project();
  const m = A(dir, 'add_marker', { frame: 90, label: 'beat 1' }).result.markerId;
  A(dir, 'move_marker', { markerId: m, frame: 120 }); assert.strictEqual(doc(dir).markers[0].frame, 120);
  const k = U(dir, 'add_comment', { frame: 10, text: 'too slow here' }).result.commentId;
  A(dir, 'resolve_comment', { commentId: k }); assert.strictEqual(doc(dir).comments[0].resolved, true);
  A(dir, 'remove_comment', { commentId: k }); A(dir, 'remove_marker', { markerId: m });
  assert.deepStrictEqual([doc(dir).markers.length, doc(dir).comments.length], [0, 0]);
});
t('batch is one revision and all-or-nothing', () => {
  const dir = project(); const r0 = doc(dir).rev;
  const r = A(dir, 'batch', { commands: [{ command: 'add_marker', args: { frame: 1 } }, { command: 'add_marker', args: { frame: 2 } }] });
  assert.strictEqual(r.rev, r0 + 1); assert.strictEqual(doc(dir).markers.length, 2);
  const e = code(() => A(dir, 'batch', { commands: [{ command: 'add_marker', args: { frame: 3 } }, { command: 'add_marker', args: { frame: -4 } }] }), 'bad_args');
  assert.ok(/Nothing was changed/.test(e.message)); assert.strictEqual(doc(dir).markers.length, 2);
});

console.log('commands: bad input (every command, nothing may be saved)');
t('unknown command, bad actor, missing command, bad args shape', () => {
  const dir = project(); const r0 = doc(dir).rev;
  code(() => A(dir, 'explode', {}), 'unknown_command');
  code(() => store.execute(dir, { command: 'add_marker', args: { frame: 1 }, actor: 'robot' }), 'bad_args');
  code(() => store.execute(dir, { actor: 'user' }), 'bad_args');
  code(() => store.execute(dir, { command: 'add_marker', args: [1], actor: 'user' }), 'bad_args');
  code(() => store.execute(dir, { command: 'add_marker', args: null, actor: 'user' }), 'bad_args');
  assert.strictEqual(doc(dir).rev, r0);
});
t('bad numbers: negative, fractional, NaN, string, huge, missing', () => {
  const { dir } = seeded(); const r0 = doc(dir).rev;
  for (const start of [-1, 1.5, NaN, 'abc', 1e12, null, undefined, Infinity]) code(() => A(dir, 'add_clip', { type: 'title', trackId: 't1', start, duration: 10 }), 'bad_args');
  for (const duration of [0, -5, 2.2, 'x', 1e12, undefined]) code(() => A(dir, 'add_clip', { type: 'title', trackId: 't1', start: 5000, duration }), 'bad_args');
  assert.strictEqual(doc(dir).rev, r0);
});
t('add_clip: wrong track kind, unknown track, unknown asset, missing asset, asset kind mismatch, past asset end, scene without id', () => {
  const { dir } = seeded();
  code(() => A(dir, 'add_clip', { type: 'title', trackId: 't2', start: 900, duration: 10 }), 'bad_args');
  code(() => A(dir, 'add_clip', { type: 'title', trackId: 'nope', start: 900, duration: 10 }), 'not_found');
  code(() => A(dir, 'add_clip', { type: 'footage', trackId: 't1', assetId: 'ghost', start: 900, duration: 10 }), 'not_found');
  code(() => A(dir, 'add_clip', { type: 'footage', trackId: 't1', start: 900, duration: 10 }), 'bad_args');
  code(() => A(dir, 'add_clip', { type: 'footage', trackId: 't1', assetId: 'wav', start: 900, duration: 10 }), 'bad_args');
  code(() => A(dir, 'add_clip', { type: 'footage', trackId: 't1', assetId: 'vid', start: 900, duration: 601 }), 'bad_args');
  code(() => A(dir, 'add_clip', { type: 'scene', trackId: 't1', start: 900, duration: 10 }), 'bad_args');
  code(() => A(dir, 'add_clip', { type: 'scene', trackId: 't1', start: 900, duration: 10, scene: '../evil' }), 'bad_args');
  code(() => A(dir, 'add_clip', { type: 'banana', trackId: 't1', start: 900, duration: 10 }), 'bad_args');
  code(() => A(dir, 'add_clip', { type: 'title', trackId: 't1', start: 900, duration: 10, props: { scale: 0 } }), 'bad_args');
  code(() => A(dir, 'add_clip', { type: 'title', trackId: 't1', start: 900, duration: 10, props: { hax: 1 } }), 'bad_args');
  code(() => A(dir, 'add_clip', { type: 'title', trackId: 't1', start: 900, duration: 10, speed: 99 }), 'bad_args');
});
t('overlap is refused on add, move, trim, split-free speed change', () => {
  const { dir, c } = seeded();
  const b = A(dir, 'add_clip', { type: 'title', trackId: 't1', start: 400, duration: 50 }).result.clipId;
  code(() => A(dir, 'add_clip', { type: 'title', trackId: 't1', start: 299, duration: 10 }), 'overlap');
  code(() => A(dir, 'move', { clipId: b, start: 100 }), 'overlap');
  code(() => A(dir, 'trim', { clipId: c, edge: 'end', by: 200 }), 'overlap');
  assert.strictEqual(clip(dir, b).start, 400); assert.strictEqual(clip(dir, c).duration, 300);
});
t('unknown ids give not_found for every clip/track/marker/comment command', () => {
  const dir = project();
  for (const [cmd, args] of [['move', { clipId: 'zz', start: 1 }], ['trim', { clipId: 'zz', edge: 'end', by: 1 }], ['split', { clipId: 'zz', at: 5 }], ['delete', { clipId: 'zz' }], ['ripple_delete', { clipId: 'zz' }], ['set_speed', { clipId: 'zz', speed: 2 }], ['set_clip', { clipId: 'zz', name: 'x' }], ['set_transition', { clipId: 'zz', type: 'fade' }], ['remove_track', { trackId: 'zz' }], ['set_track', { trackId: 'zz', name: 'x' }], ['move_marker', { markerId: 'zz', frame: 1 }], ['remove_marker', { markerId: 'zz' }], ['resolve_comment', { commentId: 'zz' }], ['remove_comment', { commentId: 'zz' }]]) {
    code(() => A(dir, cmd, args), 'not_found');
  }
});
t('trim / split / speed / transition limits', () => {
  const { dir, c } = seeded();
  code(() => A(dir, 'trim', { clipId: c, edge: 'sideways', by: 1 }), 'bad_args');
  code(() => A(dir, 'trim', { clipId: c, edge: 'end', by: 0 }), 'bad_args');
  code(() => A(dir, 'trim', { clipId: c, edge: 'end', by: -300 }), 'bad_args');
  code(() => A(dir, 'trim', { clipId: c, edge: 'start', by: -1 }), 'bad_args'); // already at source start
  code(() => A(dir, 'split', { clipId: c, at: 0 }), 'bad_args');
  code(() => A(dir, 'split', { clipId: c, at: 300 }), 'bad_args');
  code(() => A(dir, 'split', { clipId: c, at: 1.5 }), 'bad_args');
  code(() => A(dir, 'set_speed', { clipId: c, speed: 0 }), 'bad_args');
  code(() => A(dir, 'set_speed', { clipId: c, speed: 17 }), 'bad_args');
  code(() => A(dir, 'set_transition', { clipId: c, type: 'sparkle' }), 'bad_args');
  code(() => A(dir, 'set_transition', { clipId: c, type: 'fade', frames: 301 }), 'bad_args');
  code(() => A(dir, 'set_clip', { clipId: c }), 'bad_args');
  code(() => A(dir, 'set_clip', { clipId: c, volume: 9 }), 'bad_args');
  code(() => A(dir, 'set_clip', { clipId: c, scene: 'x' }), 'bad_args'); // not a scene clip
});
t('track / marker / comment / settings / asset bad input', () => {
  const dir = project(); A(dir, 'add_clip', { type: 'title', trackId: 't1', start: 0, duration: 10 });
  code(() => A(dir, 'add_track', { kind: 'hologram' }), 'bad_args');
  code(() => A(dir, 'remove_track', { trackId: 't1' }), 'not_empty');
  code(() => A(dir, 'remove_track', { trackId: 't2' }), 'bad_args'); // only audio track
  code(() => A(dir, 'set_track', { trackId: 't1' }), 'bad_args');
  code(() => A(dir, 'set_track', { trackId: 't1', name: '' }), 'bad_args');
  code(() => A(dir, 'add_marker', { frame: 'x' }), 'bad_args');
  code(() => A(dir, 'add_comment', { frame: 1 }), 'bad_args');
  code(() => A(dir, 'add_comment', { frame: 1, text: 42 }), 'bad_args');
  code(() => A(dir, 'set_settings', {}), 'bad_args');
  code(() => A(dir, 'set_settings', { ripple: 'yes' }), 'bad_args');
  code(() => A(dir, 'set_settings', { snapFrames: 500 }), 'bad_args');
  code(() => A(dir, 'register_asset', { kind: 'hologram' }), 'bad_args');
  code(() => A(dir, 'register_asset', { id: 'a b', kind: 'video' }), 'bad_args');
  A(dir, 'register_asset', { id: 'dup', kind: 'video' });
  code(() => A(dir, 'register_asset', { id: 'dup', kind: 'video' }), 'conflict');
  code(() => A(dir, 'register_asset', { id: 'neg', kind: 'video', durationFrames: -3 }), 'bad_args');
});
t('control characters in text are stripped, long text is cut', () => {
  const dir = project();
  const id = A(dir, 'add_clip', { type: 'title', trackId: 't1', start: 0, duration: 10, text: 'a\u0000b\u0007c' + 'x'.repeat(5000) }).result.clipId;
  assert.ok(!/[\u0000-\u0008]/.test(clip(dir, id).text)); assert.ok(clip(dir, id).text.length <= 2000);
});

console.log('snapping');
t('the user snaps to a neighbouring clip edge by default; the agent only when asked', () => {
  const { dir } = seeded(); // c ends at frame 300
  const u = U(dir, 'add_clip', { type: 'title', trackId: 't1', start: 303, duration: 20 }).result;
  assert.strictEqual(u.start, 300);
  const dir2 = seeded().dir;
  assert.strictEqual(A(dir2, 'add_clip', { type: 'title', trackId: 't1', start: 303, duration: 20 }).result.start, 303);
  const dir3 = seeded().dir;
  assert.strictEqual(A(dir3, 'add_clip', { type: 'title', trackId: 't1', start: 303, duration: 20, snap: true }).result.start, 300);
});
t('snap off setting, markers and the playhead are snap targets, range is respected', () => {
  const s = seeded(); U(s.dir, 'set_settings', { snap: false });
  assert.strictEqual(U(s.dir, 'add_clip', { type: 'title', trackId: 't1', start: 303, duration: 20 }).result.start, 303);
  const d = project(); U(d, 'add_marker', { frame: 100 });
  assert.strictEqual(U(d, 'add_clip', { type: 'title', trackId: 't1', start: 104, duration: 5 }).result.start, 100);
  const d2 = project();
  assert.strictEqual(U(d2, 'add_clip', { type: 'title', trackId: 't1', start: 203, duration: 5 }, { playhead: 200 }).result.start, 200);
  const d3 = project();
  assert.strictEqual(U(d3, 'add_clip', { type: 'title', trackId: 't1', start: 207, duration: 5 }, { playhead: 200 }).result.start, 207); // 7 > 6 frames
});
t('moving snaps the clip END to a neighbour too', () => {
  const s = seeded(); // c: 0..300
  const b = A(s.dir, 'add_clip', { type: 'title', trackId: 't1', start: 1000, duration: 50 }).result.clipId;
  A(s.dir, 'add_clip', { type: 'title', trackId: 't1', start: 600, duration: 10 });
  U(s.dir, 'move', { clipId: b, start: 547 }); // end 597, within 6 of 600
  assert.strictEqual(clip(s.dir, b).start, 550);
});

console.log('hand-edit locks');
t('a clip the user touched is locked against the agent', () => {
  const { dir, c } = seeded();
  U(dir, 'trim', { clipId: c, edge: 'end', by: -10 });
  const e = code(() => A(dir, 'move', { clipId: c, start: 50 }), 'locked'); assert.ok(/edited by hand/.test(e.message));
  for (const [cmd, args] of [['trim', { edge: 'end', by: -1 }], ['split', { at: 100 }], ['delete', {}], ['ripple_delete', {}], ['set_speed', { speed: 2 }], ['set_clip', { name: 'x' }], ['set_transition', { type: 'fade' }]]) {
    code(() => A(dir, cmd, { clipId: c, ...args }), 'locked');
  }
  assert.strictEqual(clip(dir, c).duration, 290);
});
t('the agent can still touch other clips, and the user can edit a locked clip', () => {
  const { dir, c } = seeded(); U(dir, 'set_clip', { clipId: c, name: 'mine' });
  const o = A(dir, 'add_clip', { type: 'title', trackId: 't1', start: 400, duration: 10 }).result.clipId;
  A(dir, 'move', { clipId: o, start: 450 }); U(dir, 'move', { clipId: c, start: 10 });
  assert.strictEqual(clip(dir, c).start, 10);
});
t('only the user can unlock; unlocking lets the agent in; user can lock on purpose', () => {
  const { dir, c } = seeded(); U(dir, 'lock', { clipId: c });
  code(() => A(dir, 'unlock', { clipId: c }), 'forbidden'); code(() => A(dir, 'lock', { clipId: c }), 'forbidden');
  code(() => A(dir, 'move', { clipId: c, start: 5 }), 'locked');
  U(dir, 'unlock', { clipId: c }); A(dir, 'move', { clipId: c, start: 5 });
  code(() => U(dir, 'unlock', { clipId: c }), 'bad_args');
});
t('autoLock off: user edits do not lock', () => {
  const { dir, c } = seeded(); U(dir, 'set_settings', { autoLock: false }); U(dir, 'set_clip', { clipId: c, name: 'z' }); A(dir, 'set_clip', { clipId: c, name: 'agent' });
  assert.strictEqual(clip(dir, c).name, 'agent');
});
t('agent ripple delete / ripple trim cannot shove a locked neighbour', () => {
  const { dir, c } = seeded();
  const b = U(dir, 'add_clip', { type: 'title', trackId: 't1', start: 300, duration: 20 }).result.clipId; // user-made = locked
  code(() => A(dir, 'ripple_delete', { clipId: c }), 'locked'); assert.strictEqual(clip(dir, b).start, 300);
  code(() => A(dir, 'trim', { clipId: c, edge: 'end', by: -10, ripple: true }), 'locked');
});
t('split of a locked clip by the user keeps both halves locked; deleting clears the lock', () => {
  const { dir, c } = seeded(); U(dir, 'lock', { clipId: c });
  const r = U(dir, 'split', { clipId: c, at: 100 });
  assert.ok(doc(dir).locks[r.result.rightId] !== undefined);
  U(dir, 'delete', { clipId: r.result.rightId }); assert.strictEqual(doc(dir).locks[r.result.rightId], undefined);
});

console.log('undo / redo');
t('undo and redo restore the document exactly', () => {
  const { dir, c } = seeded(); const before = JSON.stringify(clip(dir, c));
  A(dir, 'trim', { clipId: c, edge: 'end', by: -100 });
  A(dir, 'set_clip', { clipId: c, name: 'two' });
  A(dir, 'undo' === 'x' ? '' : 'set_clip', { clipId: c, name: 'three' });
  U(dir, 'undo'); assert.strictEqual(clip(dir, c).name, 'two');
  U(dir, 'undo'); U(dir, 'undo'); assert.strictEqual(JSON.stringify(clip(dir, c)), before);
  U(dir, 'redo'); assert.strictEqual(clip(dir, c).duration, 200);
  U(dir, 'redo'); U(dir, 'redo'); assert.strictEqual(clip(dir, c).name, 'three');
  code(() => U(dir, 'redo'), 'nothing_to_redo');
});
t('a new command clears redo; nothing_to_undo on a fresh project; undo makes a new revision', () => {
  const dir = project(); code(() => U(dir, 'undo'), 'nothing_to_undo');
  A(dir, 'add_marker', { frame: 1 }); const r = U(dir, 'undo'); assert.strictEqual(r.rev, 2);
  A(dir, 'add_marker', { frame: 2 }); code(() => U(dir, 'redo'), 'nothing_to_redo');
  assert.deepStrictEqual(store.status(dir), { canUndo: true, canRedo: false });
});
t('ids are never reused after undo', () => {
  const dir = project(); const a = A(dir, 'add_marker', { frame: 1 }).result.markerId; U(dir, 'undo');
  const b = A(dir, 'add_marker', { frame: 2 }).result.markerId; assert.notStrictEqual(a, b);
});
t('the agent cannot undo or redo a change the user made; it can undo its own', () => {
  const { dir, c } = seeded(); U(dir, 'set_clip', { clipId: c, name: 'hand' });
  code(() => A(dir, 'undo'), 'forbidden');
  U(dir, 'undo'); // user takes it back
  A(dir, 'set_clip', { clipId: c, name: 'bot' }); A(dir, 'undo'); assert.strictEqual(clip(dir, c).name, 'Intro');
});
t('undo restores locks too', () => {
  const { dir, c } = seeded(); U(dir, 'set_clip', { clipId: c, name: 'hand' }); assert.ok(doc(dir).locks[c] !== undefined);
  U(dir, 'undo'); assert.strictEqual(doc(dir).locks[c], undefined);
});
t('undoing a batch undoes all of it', () => {
  const dir = project(); A(dir, 'batch', { commands: [{ command: 'add_marker', args: { frame: 1 } }, { command: 'add_marker', args: { frame: 2 } }] });
  A(dir, 'undo'); assert.strictEqual(doc(dir).markers.length, 0);
});

console.log('proposals');
t('propose does not change clips; accept applies them without locking; reject discards', () => {
  const { dir, c } = seeded();
  const p = A(dir, 'propose', { note: 'tighten intro', commands: [{ command: 'trim', args: { clipId: c, edge: 'end', by: -50 } }] }).result.proposalId;
  assert.strictEqual(clip(dir, c).duration, 300);
  code(() => A(dir, 'accept_proposal', { proposalId: p }), 'forbidden');
  U(dir, 'accept_proposal', { proposalId: p });
  assert.strictEqual(clip(dir, c).duration, 250); assert.strictEqual(doc(dir).locks[c], undefined);
  assert.strictEqual(doc(dir).proposals[0].status, 'accepted');
  const q = A(dir, 'propose', { commands: [{ command: 'delete', args: { clipId: c } }] }).result.proposalId;
  U(dir, 'reject_proposal', { proposalId: q }); assert.ok(clip(dir, c)); assert.strictEqual(doc(dir).proposals[1].status, 'rejected');
  code(() => U(dir, 'accept_proposal', { proposalId: q }), 'bad_args');
});
t('a proposal may target a hand-locked clip (the user decides)', () => {
  const { dir, c } = seeded(); U(dir, 'lock', { clipId: c });
  const p = A(dir, 'propose', { commands: [{ command: 'set_clip', args: { clipId: c, name: 'new' } }] }).result.proposalId;
  U(dir, 'accept_proposal', { proposalId: p }); assert.strictEqual(clip(dir, c).name, 'new');
});
t('bad proposals are refused up front, with the failing command named', () => {
  const { dir } = seeded();
  const e = code(() => A(dir, 'propose', { commands: [{ command: 'delete', args: { clipId: 'zz' } }] }), 'not_found'); assert.ok(/commands\[0\]/.test(e.message));
  code(() => A(dir, 'propose', { commands: [{ command: 'lock', args: {} }] }), 'bad_args');
  code(() => A(dir, 'propose', { commands: [{ command: 'undo' }] }), 'bad_args');
  code(() => A(dir, 'propose', { commands: [] }), 'bad_args');
  code(() => A(dir, 'propose', {}), 'bad_args');
});
t('a proposal that no longer fits is marked stale and changes nothing else', () => {
  const { dir, c } = seeded();
  const p = A(dir, 'propose', { commands: [{ command: 'trim', args: { clipId: c, edge: 'end', by: -50 } }] }).result.proposalId;
  U(dir, 'delete', { clipId: c });
  code(() => U(dir, 'accept_proposal', { proposalId: p }), 'stale');
  assert.strictEqual(doc(dir).proposals[0].status, 'stale'); assert.ok(doc(dir).proposals[0].error);
});
t('undoing the accept brings the old state back', () => {
  const { dir, c } = seeded();
  const p = A(dir, 'propose', { commands: [{ command: 'trim', args: { clipId: c, edge: 'end', by: -50 } }] }).result.proposalId;
  U(dir, 'accept_proposal', { proposalId: p }); U(dir, 'undo');
  assert.strictEqual(clip(dir, c).duration, 300); assert.strictEqual(doc(dir).proposals[0].status, 'pending');
});

console.log('journal, revisions, changes since N');
t('revision counts up by one per change; failed commands do not count', () => {
  const dir = project(); A(dir, 'add_marker', { frame: 1 }); code(() => A(dir, 'add_marker', { frame: -1 }), 'bad_args'); A(dir, 'add_marker', { frame: 2 });
  assert.strictEqual(doc(dir).rev, 2); assert.strictEqual(store.journal(dir).length, 2);
});
t('expectedRev guards against stale writers', () => {
  const dir = project(); A(dir, 'add_marker', { frame: 1 });
  code(() => A(dir, 'add_marker', { frame: 2 }, { expectedRev: 0 }), 'conflict');
  A(dir, 'add_marker', { frame: 2 }, { expectedRev: 1 });
});
t('changesSince says who did what in plain words', () => {
  const { dir, c } = seeded(); const mark = doc(dir).rev;
  U(dir, 'trim', { clipId: c, edge: 'end', by: -12 }); U(dir, 'delete', { clipId: c });
  const r = store.changesSince(dir, mark);
  assert.strictEqual(r.changes.length, 2);
  assert.ok(/^user trimmed the end of clip c\d+ \("Intro"\) by 12 frames$/.test(r.changes[0].text), r.changes[0].text);
  assert.ok(/user deleted clip/.test(r.changes[1].text));
  assert.ok(/2 changes since revision/.test(r.text));
  assert.strictEqual(store.changesSince(dir, doc(dir).rev).changes.length, 0);
  code(() => store.changesSince(dir, 999), 'bad_args'); code(() => store.changesSince(dir, -1), 'bad_args'); code(() => store.changesSince(dir, 1.5), 'bad_args'); code(() => store.changesSince(dir, NaN), 'bad_args');
});
t('changesSince mentions waiting proposals and open comments', () => {
  const { dir, c } = seeded(); const mark = doc(dir).rev;
  A(dir, 'propose', { commands: [{ command: 'delete', args: { clipId: c } }] }); U(dir, 'add_comment', { frame: 5, text: 'hmm' });
  const t2 = store.changesSince(dir, mark).text; assert.ok(/1 proposal waiting/.test(t2) && /1 unresolved comment/.test(t2), t2);
});
t('times are written as m:ss in summaries', () => {
  const dir = project(); const r = A(dir, 'add_marker', { frame: 30 * 34, label: 'plate' });
  assert.ok(/at 0:34/.test(r.summary), r.summary);
});
t('undo shows up in the changes list', () => {
  const dir = project(); A(dir, 'add_marker', { frame: 1 }); U(dir, 'undo');
  assert.ok(/user undid: agent added marker/.test(store.changesSince(dir, 0).changes[1].text) || /undid/.test(store.changesSince(dir, 0).changes[1].text));
});

console.log('persistence, migration, project.json contract');
t('the timeline lives in project.json and survives a fresh store', () => {
  const { dir, c } = seeded(); const again = createStore();
  assert.strictEqual(again.load(dir).clips.find((k) => k.id === c).name, 'Intro');
  const raw = JSON.parse(fs.readFileSync(path.join(dir, 'project.json'), 'utf8'));
  assert.strictEqual(raw.name, 'T'); assert.strictEqual(raw.fps, 30); assert.ok(raw.timeline.rev > 0); // old fields untouched
});
t('migration: compositions become scene clips in order, only on first load', () => {
  const dir = project();
  fs.writeFileSync(path.join(dir, 'src', 'compositions', 'A.tsx'), "export const meta = {\n  id: 'Alpha',\n  durationInFrames: 120,\n};");
  fs.writeFileSync(path.join(dir, 'src', 'compositions', 'B.tsx'), "export const meta = { id: 'Beta', durationInFrames: 45 };");
  fs.writeFileSync(path.join(dir, 'src', 'compositions', 'C.tsx'), "// no meta here");
  const d = doc(dir);
  assert.deepStrictEqual(d.clips.map((c) => [c.scene, c.start, c.duration]), [['Alpha', 0, 120], ['Beta', 120, 45]]);
  A(dir, 'add_marker', { frame: 1 }); fs.writeFileSync(path.join(dir, 'src', 'compositions', 'D.tsx'), "export const meta = { id: 'Delta', durationInFrames: 9 };");
  assert.strictEqual(doc(dir).clips.length, 2); // not re-imported
  // and the imported clips are normal clips: undo goes back to the imported state
  U(dir, 'undo'); assert.strictEqual(doc(dir).clips.length, 2);
});
t('migration survives a broken composition folder / unreadable project', () => {
  const dir = project(); fs.rmSync(path.join(dir, 'src'), { recursive: true }); assert.strictEqual(doc(dir).clips.length, 0);
});
t('a missing project.json is a clean error, not a crash', () => {
  const dir = path.join(tmp, 'nothing'); fs.mkdirSync(dir);
  code(() => A(dir, 'add_marker', { frame: 1 }), 'no_project');
});
t('a corrupted timeline in project.json is repaired on load', () => {
  const dir = project({ timeline: { rev: 'x', tracks: 'bad', clips: [{ id: 'q' }] } });
  const d = doc(dir); assert.ok(d.tracks.length >= 1); assert.strictEqual(d.clips.length, 0); A(dir, 'add_marker', { frame: 1 });
});

console.log('projects.js keeps the timeline');
t('writeProject / duplicate / list never drop or leak the timeline; a caller cannot overwrite it', () => {
  const ROOT = path.join(tmp, 'root'); fs.cpSync(path.join(__dirname, '..', 'templates'), path.join(ROOT, 'templates'), { recursive: true });
  fs.mkdirSync(path.join(ROOT, 'engine'), { recursive: true });
  const pm = require('../projects')({ ROOT });
  const slug = pm.createProject({ name: 'Doc keeper' });
  const dir = pm.dirOf(slug);
  A(dir, 'add_marker', { frame: 7, label: 'keep me' });
  pm.writeProject(slug, { ...pm.readProject(slug), name: 'Renamed', fps: 24 });
  assert.strictEqual(doc(dir).markers.length, 1);
  pm.writeProject(slug, { name: 'Evil', timeline: { rev: 99, tracks: [], clips: [], markers: [] } });
  assert.strictEqual(doc(dir).markers.length, 1); assert.strictEqual(doc(dir).rev, 1);
  assert.strictEqual(pm.readProject(slug).timeline, undefined);
  assert.strictEqual(pm.listProjects().find((p) => p.slug === slug).timeline, undefined);
  const copy = pm.duplicateProject(slug, 'Copy');
  assert.strictEqual(doc(pm.dirOf(copy)).markers.length, 1);
  assert.ok(!fs.existsSync(path.join(pm.dirOf(copy), '.doc')), 'the copy starts its own history');
  A(pm.dirOf(copy), 'add_marker', { frame: 9 }); assert.strictEqual(doc(dir).markers.length, 1); // independent
  assert.strictEqual(store.fpsOf(dir), 24);
});

t('register_asset keeps clean info; update_asset and remove_asset work and refuse bad input', () => {
  const dir = project();
  U(dir, 'register_asset', { id: 'x', kind: 'video', name: 'X', durationFrames: 90, info: { fps: 25, width: 320, height: 240, hasAudio: true, bogus: 1 } });
  assert.deepStrictEqual(doc(dir).assets.x.info, { fps: 25, width: 320, height: 240, hasAudio: true });
  code(() => U(dir, 'register_asset', { id: 'y', kind: 'video', info: 'nope' }), 'bad_args');
  U(dir, 'update_asset', { id: 'x', name: 'Renamed', path: 'C:/v/x.mp4' });
  assert.strictEqual(doc(dir).assets.x.name, 'Renamed'); assert.strictEqual(doc(dir).assets.x.path, 'C:/v/x.mp4');
  code(() => U(dir, 'update_asset', { id: 'x' }), 'bad_args');
  code(() => U(dir, 'update_asset', { id: 'ghost', name: 'q' }), 'not_found');
  const c = A(dir, 'add_clip', { type: 'footage', trackId: 't1', assetId: 'x', start: 0 });
  code(() => U(dir, 'remove_asset', { id: 'x' }), 'in_use');
  A(dir, 'delete', { clipId: c.result.clipId });
  U(dir, 'remove_asset', { id: 'x' });
  assert.ok(!doc(dir).assets.x);
  code(() => U(dir, 'remove_asset', { id: 'x' }), 'not_found');
  U(dir, 'undo', {}); assert.ok(doc(dir).assets.x, 'undo brings the asset back'); assert.strictEqual(doc(dir).assets.x.info.fps, 25);
});

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
