'use strict';
/*
 * Timeline document module: HTTP routes over the command API (gameplan 2.2).
 *
 *   GET  /api/doc                      the document + undo/redo availability
 *   GET  /api/doc/changes?since=N      plain-language list of what changed after revision N
 *   GET  /api/doc/journal?limit=N      raw journal lines
 *   GET  /api/doc/commands             command names (for agents)
 *   POST /api/doc/command              { command, args, actor: "user"|"agent", expectedRev?, playhead? }
 *   POST /api/doc/batch                { commands: [{command, args}], actor, expectedRev? }   one revision, all or nothing
 *   POST /api/doc/undo | /redo         { actor }
 */
const fs = require('fs');
const path = require('path');
const createStore = require('./store');
const M = require('./model');
const { COMMANDS } = require('./commands');
const { SCHEMAS } = require('./schemas');
const variants = require('./variants');

/** One-time migration for a project that has no timeline yet: each composition becomes a scene clip on Video 1, in file order. */
function importCompositions(dir, doc, fps) {
  const cdir = path.join(dir, 'src', 'compositions');
  let files = [];
  try { files = fs.readdirSync(cdir).filter((f) => /\.tsx$/.test(f)).sort(); } catch { return; }
  const track = doc.tracks.find((t) => t.kind === 'video');
  let at = 0;
  for (const f of files.slice(0, 200)) {
    let text = '';
    try { text = fs.readFileSync(path.join(cdir, f), 'utf8'); } catch { continue; }
    const id = (/\bid:\s*['"]([A-Za-z0-9_-]{1,80})['"]/.exec(text) || [])[1];
    if (!id) continue;
    const dur = Number((/\bdurationInFrames:\s*(\d+)/.exec(text) || [])[1]);
    const duration = Number.isInteger(dur) && dur >= 1 && dur <= M.LIMITS.frame ? dur : fps * 3;
    doc.clips.push({
      id: M.nextId(doc, 'c'), type: 'scene', trackId: track.id, name: id, start: at, duration,
      assetId: '', in: 0, speed: 1, volume: 1, text: '', scene: id, transition: null, props: {},
    });
    at += duration;
  }
}

module.exports = function initDoc(ctx) {
  const { api, sse, HttpError, readJson } = ctx;
  const store = createStore({ migrate: importCompositions });
  const dir = () => {
    if (!ctx.PROJECT) throw new HttpError(409, 'No active project');
    return ctx.PROJECT;
  };
  // the timeline a request is about: the project's own, or a version (?timeline=<id>)
  const tdir = (url) => variants.resolve(dir(), url && url.searchParams ? url.searchParams.get('timeline') : null, HttpError);
  // DocError carries its own status and a machine-readable code; surface both.
  const wrap = (fn) => async (req, res, url) => {
    try { return await fn(req, res, url); } catch (e) {
      if (e instanceof M.DocError) { const he = new HttpError(e.status || 400, e.message); he.code = e.code; throw he; }
      throw e;
    }
  };
  // The CLI/MCP send header x-cutwright-actor: agent. That header wins over any "actor" in the body, so an agent
  // cannot pose as the user (and so slip past hand-edit locks) by writing actor:"user" in a command.
  const actorOf = (req, b) => ((req && req.headers && String(req.headers['x-cutwright-actor'] || '').toLowerCase() === 'agent') ? 'agent' : (b.actor === undefined ? 'user' : b.actor));
  const RV = require('./review');
  // status plus what a person needs to judge it: what changed since an outdated approval, and their change requests
  const reviewOf = (td) => {
    const doc = store.load(td); const st = RV.status(td, doc, dir());
    for (const x of st.stops) if (x.state === 'outdated' && x.approvedRev !== null && x.approvedRev <= doc.rev) x.since = store.changesSince(td, x.approvedRev).changes.map((c) => c.text).slice(-8);
    st.tweaks = RV.read(td).tweaks.map((t) => { const c = doc.comments.find((m) => m.id === t.commentId); return c ? { commentId: c.id, text: c.text, frame: t.frame, sinceRev: t.rev, resolved: c.resolved } : null; }).filter(Boolean);
    return st;
  };
  const gate = (req, b, td, list) => {
    if (actorOf(req, b) !== 'agent') return;
    const doc = store.load(td);
    const why = RV.blockCommands(reviewOf(td), list, doc);
    if (why) throw new M.DocError('forbidden', why, 403);
  };
  const userOnly = (req, b) => { if (actorOf(req, b) !== 'user') throw new M.DocError('forbidden', 'Only the user can do that', 403); };
  const announceReview = (td) => { try { sse('review', reviewOf(td)); } catch { /* ignore */ } };
  api['GET /api/doc/review'] = wrap((req, res, url) => reviewOf(tdir(url)));
  api['POST /api/doc/review/submit'] = wrap(async (req, res, url) => {
    const b = await readJson(req); const td = tdir(url); const now = reviewOf(td); const x = now.stops.find((s) => s.name === b.stop);
    if (!x) throw new M.DocError('bad_args', `stop must be one of ${RV.STOPS.join(', ')}`);
    const s = RV.read(td); s.stops[x.name] = { ...s.stops[x.name], submitted: x.hash, note: String(b.note || '').slice(0, 1000) }; RV.write(td, s);
    announce({ rev: store.load(td).rev, summary: `${x.name} is waiting for review` });
    announceReview(td);
    return reviewOf(td);
  });
  api['POST /api/doc/review/approve'] = wrap(async (req, res, url) => {
    const b = await readJson(req); userOnly(req, b); const td = tdir(url); const now = reviewOf(td); const i = now.stops.findIndex((s) => s.name === b.stop);
    if (i < 0) throw new M.DocError('bad_args', `stop must be one of ${RV.STOPS.join(', ')}`);
    if (now.stops.slice(0, i).some((s) => s.state !== 'approved')) throw new M.DocError('stale', 'Approve the earlier stops first', 409);
    if (b.hash !== now.stops[i].hash) throw new M.DocError('stale', 'It changed since you looked at it. Check it again, then approve.', 409);
    const s = RV.read(td); s.stops[b.stop] = { ...s.stops[b.stop], approved: b.hash, approvedRev: store.load(td).rev }; RV.write(td, s);
    announceReview(td);
    return reviewOf(td);
  });
  // a change asked for in plain words: kept as a timeline comment, plus the revision it was asked at
  api['POST /api/doc/review/tweak'] = wrap(async (req, res, url) => {
    const b = await readJson(req); userOnly(req, b); const td = tdir(url);
    const rev = store.load(td).rev; const frame = b.frame === undefined ? 0 : b.frame;
    const r = store.execute(td, { command: 'add_comment', args: { frame, text: b.text }, actor: 'user' });
    const s = RV.read(td); s.tweaks = [...s.tweaks, { commentId: r.result.commentId, rev, frame, text: String(b.text).slice(0, 500) }].slice(-50); RV.write(td, s);
    announce(r);
    announceReview(td);
    return reviewOf(td);
  });
  api['POST /api/doc/review/mode'] = wrap(async (req, res, url) => {
    const b = await readJson(req); userOnly(req, b); const td = tdir(url);
    if (!RV.MODES.includes(b.mode)) throw new M.DocError('bad_args', `mode must be one of ${RV.MODES.join(', ')}`);
    const s = RV.read(td); s.mode = b.mode; RV.write(td, s);
    announceReview(td);
    return reviewOf(td);
  });
  const announce = (r) => { try { sse('doc', { rev: r.rev, summary: r.summary }); } catch { /* ignore */ } };

  api['GET /api/doc'] = wrap((req, res, url) => { const d = tdir(url); variants.syncAssets(dir(), d, store); const timeline = store.load(d); return { timeline, fps: store.fpsOf(d), ...store.status(d) }; });
  api['GET /api/doc/commands'] = (req, res, url) => {
    const q = url && url.searchParams ? url.searchParams.get('command') : null;
    if (q) {
      if (!SCHEMAS[q]) throw new HttpError(404, `Unknown command "${q}"`);
      return { command: q, schema: SCHEMAS[q], commands: [...Object.keys(COMMANDS), ...store.META], actors: store.ACTORS, proposable: store.PROPOSABLE };
    }
    return {
      commands: [...Object.keys(COMMANDS), ...store.META],
      actors: store.ACTORS,
      proposable: store.PROPOSABLE,
      schemas: SCHEMAS,
      props: M.PROP_RANGES,
      trackAccepts: M.TRACK_ACCEPTS,
    };
  };
  api['GET /api/doc/changes'] = wrap((req, res, url) => {
    const raw = url.searchParams.get('since');
    return store.changesSince(tdir(url), raw === null || raw === '' ? NaN : Number(raw));
  });
  api['GET /api/doc/journal'] = wrap((req, res, url) => ({ entries: store.journal(tdir(url), url.searchParams.get('limit')) }));

  api['POST /api/doc/command'] = wrap(async (req, res, url) => {
    const b = await readJson(req); const td = tdir(url);
    gate(req, b, td, [{ command: b.command, args: b.args }]);
    const r = store.execute(td, { command: b.command, args: b.args, actor: actorOf(req, b), expectedRev: b.expectedRev, playhead: b.playhead });
    announce(r);
    return { ok: true, ...r, ...store.status(td) };
  });
  api['POST /api/doc/batch'] = wrap(async (req, res, url) => {
    const b = await readJson(req); const td = tdir(url);
    gate(req, b, td, Array.isArray(b.commands) ? b.commands.map((c) => c || {}) : []);
    const r = store.execute(td, { command: 'batch', args: { commands: b.commands }, actor: actorOf(req, b), expectedRev: b.expectedRev });
    announce(r);
    return { ok: true, ...r, ...store.status(td) };
  });
  const undoRedo = (which) => wrap(async (req, res, url) => {
    const b = await readJson(req); const td = tdir(url);
    gate(req, b, td, [{ command: which }]);
    const r = store.execute(td, { command: which, actor: actorOf(req, b) });
    announce(r);
    return { ok: true, ...r, ...store.status(td) };
  });

  /* ---- versions of the timeline (e.g. 9:16) ---- */
  api['GET /api/timelines'] = wrap(() => ({ timelines: variants.list(dir()) }));
  api['POST /api/timelines/create'] = wrap(async (req) => {
    const b = await readJson(req);
    if (actorOf(req, b) === 'agent' && RV.read(dir()).mode === 'manual') throw new M.DocError('forbidden', 'Manual mode: the user creates timelines.', 403);
    const r = variants.create(dir(), store, { name: b.name, width: b.width === undefined ? 1080 : b.width, height: b.height === undefined ? 1920 : b.height, reframe: b.reframe }, HttpError);
    try { sse('timelines', {}); } catch { /* ignore */ }
    return { ok: true, ...r, timelines: variants.list(dir()) };
  });
  api['POST /api/timelines/delete'] = wrap(async (req) => {
    const b = await readJson(req);
    if (actorOf(req, b) === 'agent' && RV.read(dir()).mode === 'manual') throw new M.DocError('forbidden', 'Manual mode: the user deletes timelines.', 403);
    variants.remove(dir(), b.id, HttpError);
    try { sse('timelines', {}); } catch { /* ignore */ }
    return { ok: true, timelines: variants.list(dir()) };
  });
  const checkAgentEdit = (req, b, td) => {
    const actor = actorOf(req, b || {});
    if (actor === 'agent' && RV.read(td).mode === 'manual') {
      const he = new HttpError(403, 'Manual mode: you may only suggest changes. Use propose.');
      he.code = 'forbidden';
      throw he;
    }
    return actor;
  };
  api['POST /api/doc/undo'] = undoRedo('undo');
  api['POST /api/doc/redo'] = undoRedo('redo');
  return { store, variants, review: RV, actorOf, checkAgentEdit };
};
module.exports.importCompositions = importCompositions;
