'use strict';
/*
 * Phase 5: read tools and the look-and-fix loop for an agent. Everything here only READS the project (and writes files under
 * projects/<slug>/.agent/). Edits still go through the command API, so locks and journal rules apply.
 *   GET  /api/agent/summary?timeline=             the timeline as plain text
 *   GET  /api/agent/still?frame=N&tag=&timeline=  frame N of the finished picture (PNG, draft size, no audio)
 *   GET  /api/agent/sheet?from=&to=&count=&cols=  contact sheet of a range (frames evenly spaced)
 *   GET  /api/agent/diff?a=<tag>&b=<tag>          before/after difference of two tagged stills
 *   GET  /api/agent/qc?timeline=&draft=&file=     checks on the rendered mp4 for the current revision
 *   GET  /api/agent/rubric                        the look-and-fix rubric
 *   GET  /api/agent/looks?scene=                  look budget and history
 *   POST /api/agent/looks/start|record|extend     the loop (budget 6, cap 10; the rubric is yes/no with a reason per item)
 *   GET  /api/agent/cost                          log of looks, stills and checks (counts and milliseconds)
 * Files are served under /media/agent/.
 */
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { summarize } = require('./summary');
const RUBRIC = require('./rubric');
const { qc } = require('./qc');
const SS = require('./stopsheet');

module.exports = function initAgent(ctx) {
  const { api, HttpError, readJson } = ctx;
  const need = () => { if (!ctx.PROJECT) throw new HttpError(409, 'No active project'); return ctx.PROJECT; };
  const A = (dir) => path.join(dir, '.agent');
  const store = () => { if (!ctx.doc || !ctx.doc.store) throw new HttpError(503, 'The timeline document module is not loaded'); return ctx.doc.store; };
  const TR = () => { if (!ctx.timelineRender) throw new HttpError(503, 'The render module is not loaded'); return ctx.timelineRender; };
  const tdir = (root, url) => ctx.doc.variants.resolve(root, url.searchParams.get('timeline') || 'main', HttpError);
  const tid = (url) => url.searchParams.get('timeline') || 'main';
  const int = (v, name) => { if (v === null || v === undefined || v === '' || !/^-?\d+$/.test(String(v))) throw new HttpError(400, `${name} must be a whole number.`); return Number(v); };
  const safeTag = (t) => { if (!/^[A-Za-z0-9_-]{1,40}$/.test(t)) throw new HttpError(400, 'A tag is 1 to 40 letters, digits, - or _.'); return t; };
  ctx.mediaDirs['/media/agent/'] = () => A(need());
  const readJ = (f, fb) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return fb; } };
  const writeJ = (f, o) => { fs.mkdirSync(path.dirname(f), { recursive: true }); const t = `${f}.${process.pid}.tmp`; fs.writeFileSync(t, JSON.stringify(o, null, 1)); fs.renameSync(t, f); };
  const url_ = (dir, file) => `/media/agent/${path.relative(A(dir), file).replace(/\\/g, '/')}`;
  const bin = (n) => { const b = ctx.media.findBin(n); if (!b) throw new HttpError(500, `${n} was not found. Run the Doctor.`); return b; };
  const sh = (cmd, args) => new Promise((resolve, reject) => { const p = spawn(cmd, args, { windowsHide: true }); let err = ''; p.stderr.on('data', (b) => { err += b; }); p.on('error', reject); p.on('close', (c) => (c === 0 ? resolve(err) : reject(new Error(err.split('\n').slice(-4).join(' ').trim() || `exit ${c}`)))); });

  /* ---- cost log and the record of stills (a look must be backed by a fresh still) ---- */
  const cost = (dir, tool, ms, extra = {}) => { try { fs.mkdirSync(A(dir), { recursive: true }); fs.appendFileSync(path.join(A(dir), 'cost.jsonl'), JSON.stringify({ t: new Date().toISOString(), tool, ms, ...extra }) + '\n'); } catch { /* best effort */ } };
  const stillsLog = (dir) => path.join(A(dir), 'stills.json');
  const noteStill = (dir, e) => { const l = readJ(stillsLog(dir), []); l.push({ ...e, at: Date.now() }); writeJ(stillsLog(dir), l.slice(-300)); };

  async function oneStill(dir, url, frame, tag) {
    const t0 = Date.now(); const root = dir; const id = tid(url);
    const rev = store().load(tdir(root, url)).rev;
    const name = tag ? `${safeTag(tag)}.png` : `still_${id}_rev${rev}_f${frame}.png`;
    const out = path.join(A(dir), 'stills', name);
    const info = await TR().stillAt(root, id, frame, out);
    const ms = Date.now() - t0; cost(dir, 'still', ms, { frame });
    noteStill(dir, { frame, rev: info.rev, timeline: id, file: name });
    return { ...info, file: out, url: url_(dir, out), tag: tag || null, ms };
  }

  api['GET /api/agent/summary'] = (req, res, url) => {
    const dir = need(); const td = tdir(dir, url); const doc = store().load(td); const fps = store().fpsOf(td);
    const proj = readJ(path.join(td, 'project.json'), {});
    const others = ctx.doc.variants.list(dir).map((t) => t.id).filter((x) => x !== tid(url));
    let brief = '';
    try { const bf = path.join(dir, 'AGENT_BRIEF.md'); if (fs.existsSync(bf)) brief = fs.readFileSync(bf, 'utf8').trim(); } catch { /* ignore */ }
    return { ok: true, rev: doc.rev, fps, frames: doc.clips.reduce((m, c) => Math.max(m, c.start + c.duration), 0), text: summarize({ doc, fps, project: proj, timeline: tid(url), otherTimelines: others, brief }) };
  };

  api['GET /api/agent/still'] = async (req, res, url) => {
    const dir = need(); const r = await oneStill(dir, url, int(url.searchParams.get('frame'), 'frame'), url.searchParams.get('tag'));
    return { ok: true, ...r };
  };

  const tile = (work, cols, rows, out) => sh(bin('ffmpeg'), ['-hide_banner', '-nostdin', '-y', '-loglevel', 'error', '-framerate', '1', '-i', path.join(work, 'seq_%03d.png'), '-vf', `scale=320:-2,tile=${cols}x${rows}:padding=4:margin=4:color=0x202020`, '-frames:v', '1', '-q:v', '3', out]);

  /* ---- review-stop sheets and "what changed since I asked" ---- */
  api['GET /api/agent/stopsheet'] = async (req, res, url) => {
    const dir = need(); const id = tid(url); const td = tdir(dir, url); const doc = store().load(td); const fps = store().fpsOf(td);
    const stop = url.searchParams.get('stop');
    if (stop !== 'cutlist' && stop !== 'storyboard' && stop !== 'plates') throw new HttpError(400, 'stop must be cutlist, storyboard or plates');
    const all = SS[stop](doc, fps); if (!all.length) throw new HttpError(409, `Nothing to show for ${stop} yet.`);
    const PER = 24; const pages = Math.ceil(all.length / PER);
    const page = url.searchParams.get('page') ? int(url.searchParams.get('page'), 'page') : 1;
    if (page < 1 || page > pages) throw new HttpError(400, `page is 1 to ${pages}`);
    const rows = all.slice((page - 1) * PER, page * PER);
    const t0 = Date.now(); const frames = rows.filter((r) => r.frame !== null).map((r) => r.frame);
    if (frames.length) await TR().warmStills(dir, id, frames, { thumb: true });
    const work = path.join(A(dir), `sheetwork_${process.pid}_${Date.now().toString(36)}`); fs.mkdirSync(work, { recursive: true });
    try {
      let n = 0;
      for (const r of rows) {
        if (r.frame === null) continue;
        const out = path.join(A(dir), 'stills', `still_${id}_rev${doc.rev}_f${r.frame}.png`);
        await TR().stillAt(dir, id, r.frame, out, null, { thumb: true }); r.url = url_(dir, out); r.picture = ++n;
        fs.copyFileSync(out, path.join(work, `seq_${String(n).padStart(3, '0')}.png`));
      }
      let file = null;
      if (n) { file = path.join(A(dir), 'sheets', `${stop}_${id}_rev${doc.rev}_p${page}.jpg`); fs.mkdirSync(path.dirname(file), { recursive: true }); const cols = Math.min(4, n); await tile(work, cols, Math.ceil(n / cols), file); }
      cost(dir, 'stopsheet', Date.now() - t0, { stop, frames: n });
      const text = [`${stop} at revision ${doc.rev}, page ${page} of ${pages}. Pictures are numbered left to right, top to bottom.`, ...rows.map((r) => `${r.picture ? `picture ${r.picture}` : 'no picture'}: ${r.label}`)].join('\n');
      return { ok: true, stop, rev: doc.rev, page, pages, rows, text, file, url: file && url_(dir, file) };
    } finally { fs.rmSync(work, { recursive: true, force: true }); }
  };

  api['GET /api/agent/tweak'] = async (req, res, url) => {
    const dir = need(); const id = tid(url); const td = tdir(dir, url); const doc = store().load(td);
    const cid = url.searchParams.get('id');
    const t = ctx.doc.review.read(td).tweaks.find((x) => x.commentId === cid);
    if (!t) throw new HttpError(404, `There is no change request "${cid}".`);
    const c = doc.comments.find((x) => x.id === cid);
    const changes = store().changesSince(td, t.rev).changes.filter((x) => !/ (left|resolved|reopened) comment /.test(x.text)).map((x) => x.text);
    const out = { ok: true, commentId: cid, text: c ? c.text : t.text, resolved: c ? c.resolved : true, sinceRev: t.rev, rev: doc.rev, changes, pictures: [], notes: [] };
    if (url.searchParams.get('pictures') === '0' || !changes.length) return out;
    const snap = readJ(path.join(td, '.doc', 'snap', `${t.rev}.json`), null);
    if (!snap) { out.notes.push(`Revision ${t.rev} is no longer saved, so there are no before pictures.`); return out; }
    const old = path.join(A(dir), `before_${process.pid}_${Date.now().toString(36)}`); fs.mkdirSync(old, { recursive: true });
    try {
      writeJ(path.join(old, 'project.json'), { ...readJ(path.join(td, 'project.json'), {}), timeline: snap });
      const length = (d) => d.clips.reduce((m, x) => Math.max(m, x.start + x.duration), 0);
      const pic = async (side, d, frame, tl) => {
        if (frame >= length(d)) return null;
        const f = path.join(A(dir), 'diffs', `tweak_${id}_${cid}_${side}_r${d.rev}_f${frame}.png`);
        await TR().stillAt(dir, id, frame, f, tl); return url_(dir, f);
      };
      for (const frame of SS.changedFrames(snap, doc, t.frame)) out.pictures.push({ frame, before: await pic('before', snap, frame, old), after: await pic('after', doc, frame) });
      out.notes.push('Before pictures use the old timeline with the current scene code.');
    } finally { fs.rmSync(old, { recursive: true, force: true }); }
    return out;
  };

  api['GET /api/agent/sheet'] = async (req, res, url) => {
    const dir = need(); const t0 = Date.now(); const id = tid(url);
    const td = tdir(dir, url); const doc = store().load(td);
    const end = doc.clips.reduce((m, c) => Math.max(m, c.start + c.duration), 0);
    if (!end) throw new HttpError(409, 'The timeline is empty.');
    const from = url.searchParams.get('from') === null ? 0 : int(url.searchParams.get('from'), 'from');
    const to = url.searchParams.get('to') === null ? end - 1 : int(url.searchParams.get('to'), 'to');
    if (from < 0 || to >= end || to < from) throw new HttpError(400, `Use a range inside 0 to ${end - 1}.`);
    const count = Math.min(24, Math.max(1, url.searchParams.get('count') ? int(url.searchParams.get('count'), 'count') : 12));
    const frames = [...new Set(Array.from({ length: count }, (_, i) => (count === 1 ? from : Math.round(from + ((to - from) * i) / (count - 1)))))];
    const cols = Math.min(frames.length, Math.max(1, url.searchParams.get('cols') ? int(url.searchParams.get('cols'), 'cols') : 4)); const rows = Math.ceil(frames.length / cols);
    const work = path.join(A(dir), `sheetwork_${process.pid}_${Date.now().toString(36)}`); fs.mkdirSync(work, { recursive: true });
    try {
      await TR().warmStills(dir, id, frames, { thumb: true });
      const made = [];
      for (let i = 0; i < frames.length; i++) {
        const out = path.join(work, `seq_${String(i + 1).padStart(3, '0')}.png`);
        const info = await TR().stillAt(dir, id, frames[i], out, null, { thumb: true }); made.push(info);
        noteStill(dir, { frame: frames[i], rev: info.rev, timeline: id, file: 'sheet' });
      }
      const rev = made[0].rev; const out = path.join(A(dir), 'sheets', `sheet_${id}_rev${rev}_${from}-${to}_${frames.length}.jpg`); fs.mkdirSync(path.dirname(out), { recursive: true });
      await tile(work, cols, rows, out);
      const ms = Date.now() - t0; cost(dir, 'sheet', ms, { frames: frames.length });
      return { ok: true, file: out, url: url_(dir, out), cols, rows, order: 'left to right, top to bottom', frames: frames.map((f, i) => ({ n: i + 1, frame: f, seconds: Math.round((f / store().fpsOf(td)) * 100) / 100, layers: made[i].layers.map((l) => `${l.type} ${l.clip}`) })), rev, ms };
    } finally { fs.rmSync(work, { recursive: true, force: true }); }
  };

  api['GET /api/agent/diff'] = async (req, res, url) => {
    const dir = need(); const t0 = Date.now();
    const a = path.join(A(dir), 'stills', `${safeTag(url.searchParams.get('a') || '')}.png`), b = path.join(A(dir), 'stills', `${safeTag(url.searchParams.get('b') || '')}.png`);
    for (const f of [a, b]) if (!fs.existsSync(f)) throw new HttpError(404, `No still tagged "${path.basename(f, '.png')}". Make it first: still <frame> --tag <name>.`);
    const out = path.join(A(dir), 'diffs', `diff_${path.basename(a, '.png')}_${path.basename(b, '.png')}.png`); fs.mkdirSync(path.dirname(out), { recursive: true });
    const run = (args) => new Promise((resolve, reject) => { const p = spawn(bin('ffmpeg'), ['-hide_banner', '-nostdin', '-v', 'info', ...args], { windowsHide: true }); let e = ''; p.stderr.on('data', (x) => { e += x; }); p.on('error', reject); p.on('close', (c) => (c === 0 ? resolve(e) : reject(new Error(e.split('\n').slice(-3).join(' '))))); });
    const sizeOf = async (f) => { const e = await run(['-i', f, '-f', 'null', '-']).catch(() => ''); const m = /Stream #0:0.*?, (\d+)x(\d+)/.exec(e); return m ? `${m[1]}x${m[2]}` : ''; };
    if ((await sizeOf(a)) !== (await sizeOf(b))) throw new HttpError(409, 'The two stills have different sizes (different timelines?).');
    const ssimLog = await run(['-i', a, '-i', b, '-lavfi', 'ssim', '-f', 'null', '-']);
    const ssim = Number((/All:([\d.]+)/.exec(ssimLog) || [])[1]);
    // changed area: pixels whose difference is clearly visible (above 24 of 255), as a share and as a box
    const bw = 'blend=all_mode=difference,format=gray,lut=y=\'if(gt(val,24),255,0)\'';
    const statsLog = await run(['-i', a, '-i', b, '-lavfi', `[0][1]${bw},signalstats,metadata=print:key=lavfi.signalstats.YAVG,bbox=min_val=128`, '-f', 'null', '-']);
    const yavg = Number((/YAVG=([\d.]+)/.exec(statsLog) || [])[1]);
    const bb = /x1:(\d+)\s+x2:(\d+)\s+y1:(\d+)\s+y2:(\d+)/.exec(statsLog); // ffmpeg prints x1 x2 y1 y2
    await run(['-y', '-i', a, '-i', b, '-lavfi', '[0][1]blend=all_mode=difference,lut=y=\'clip(val*6,0,255)\':u=128:v=128', '-frames:v', '1', out]);
    const changed = Math.round((yavg / 255) * 10000) / 100;
    ctx.doc && cost(dir, 'diff', Date.now() - t0);
    return { ok: true, identical: changed === 0, ssim: Math.round(ssim * 10000) / 10000, changedPercent: changed, box: bb && changed > 0 ? { x1: +bb[1], x2: +bb[2], y1: +bb[3], y2: +bb[4] } : null, file: out, url: url_(dir, out), note: 'The diff picture shows differences brightened 6x on grey.' };
  };

  api['GET /api/agent/qc'] = async (req, res, url) => {
    const dir = need(); const t0 = Date.now(); const id = tid(url); const draft = url.searchParams.get('draft') !== '0';
    const td = tdir(dir, url);
    const plan = TR().makePlan(dir, draft, td, id);
    let file;
    const given = url.searchParams.get('file');
    if (given) file = path.join(TR().outDir(), path.basename(given));
    else file = path.join(TR().outDir(), TR().outName(plan));
    if (!fs.existsSync(file)) throw new HttpError(409, `There is no ${draft ? 'draft' : 'final'} render for revision ${plan.rev} (${path.basename(file)}). Render it first: cutwright render${draft ? ' --draft' : ''}.`);
    // what the timeline says should be in the file
    const fps = plan.fps; const sec = (c) => [c.start / fps, (c.start + c.duration) / fps];
    const picture = plan.layers.map((l) => sec(l.clip)); const still = [];
    const merged = (list) => { const s = [...list].sort((x, y) => x[0] - y[0]); const o = []; for (const x of s) { if (o.length && x[0] <= o[o.length - 1][1]) o[o.length - 1][1] = Math.max(o[o.length - 1][1], x[1]); else o.push([...x]); } return o; };
    const pic = merged(picture); const total = plan.frames / fps;
    let cur = 0; for (const x of pic) { if (x[0] > cur) still.push([cur, x[0]]); cur = Math.max(cur, x[1]); } if (cur < total) still.push([cur, total]);
    const movers = plan.layers.filter((l) => l.kind === 'footage' || l.kind === 'scene' || l.kind === 'overlay').map((l) => sec(l.clip));
    const onlyStatic = []; { const mv = merged(movers); let c2 = 0; for (const x of mv) { if (x[0] > c2) onlyStatic.push([c2, x[0]]); c2 = Math.max(c2, x[1]); } if (c2 < total) onlyStatic.push([c2, total]); }
    const audible = plan.audio.map((a) => sec(a.clip));
    const name = path.basename(file); const mrev = /_rev(\d+)\.mp4$/.exec(name);
    const r = await qc({ ffmpeg: bin('ffmpeg'), ffprobe: bin('ffprobe'), file, expect: { frames: plan.frames, fps, width: plan.width, height: plan.height, picture: pic, still: onlyStatic.length ? onlyStatic : still, audible: merged(audible) } });
    if (mrev && Number(mrev[1]) !== plan.rev) { r.checks.unshift({ name: 'revision', status: 'warn', detail: `This file is for revision ${mrev[1]} but the timeline is now at ${plan.rev}.` }); r.warned++; r.text = `WARN revision: file is for revision ${mrev[1]}, timeline is at ${plan.rev}.\n${r.text}`; }
    cost(dir, 'qc', Date.now() - t0);
    return { ok: true, ...r, file: name, rev: plan.rev };
  };

  /* ---- look-and-fix loop ---- */
  const looksFile = (dir) => path.join(A(dir), 'looks.json');
  const sceneKey = (v) => { const s = String(v || '').trim(); if (!/^[A-Za-z0-9_. -]{1,60}$/.test(s)) throw new HttpError(400, 'scene is a clip id or scene name (letters, digits, space, - _ .).'); return s; };
  const view = (e) => ({ scene: e.scene, budget: e.budget, cap: RUBRIC.CAP, used: e.looks.length, left: Math.max(0, e.budget - e.looks.length), state: e.state, extensions: e.extensions || 0, looks: e.looks.map((l) => ({ n: l.n, frame: l.frame, passed: l.passed, failing: l.failing, note: l.note || '' })) });
  api['GET /api/agent/rubric'] = () => ({ ok: true, budget: RUBRIC.BUDGET, cap: RUBRIC.CAP, items: RUBRIC.ITEMS, how: 'Each look rates ALL items yes/no with a reason. After every fix take a new still and rate everything again, not only what changed. Stop when all pass, or when the budget is spent and tell the user what still fails.' });
  api['GET /api/agent/looks'] = (req, res, url) => {
    const dir = need(); const all = readJ(looksFile(dir), {}); const s = url.searchParams.get('scene');
    if (s) { const e = all[sceneKey(s)]; return e ? { ok: true, ...view(e) } : { ok: true, scene: s, used: 0, budget: RUBRIC.BUDGET, left: RUBRIC.BUDGET, state: 'not started' }; }
    return { ok: true, scenes: Object.values(all).map(view) };
  };
  api['POST /api/agent/looks/start'] = async (req) => {
    const dir = need(); const b = await readJson(req); const k = sceneKey(b.scene); const all = readJ(looksFile(dir), {});
    all[k] = { scene: k, budget: RUBRIC.BUDGET, extensions: 0, state: 'open', looks: [] }; writeJ(looksFile(dir), all);
    return { ok: true, ...view(all[k]), next: `Take a still of the scene (still <frame>), then record the rubric: looks record ${k} ...` };
  };
  api['POST /api/agent/looks/extend'] = async (req) => {
    const dir = need(); const b = await readJson(req); const k = sceneKey(b.scene); const all = readJ(looksFile(dir), {}); const e = all[k];
    if (!e) throw new HttpError(404, 'No loop started for this scene.');
    if (typeof b.reason !== 'string' || b.reason.trim().length < 8) throw new HttpError(400, 'Give a reason (at least a short sentence) for more looks. Say what is still failing and what the next fix is.');
    if (e.budget >= RUBRIC.CAP) throw new HttpError(409, `The cap of ${RUBRIC.CAP} looks is reached. Stop and tell the user what still fails.`);
    e.budget = Math.min(RUBRIC.CAP, e.budget + 2); e.extensions = (e.extensions || 0) + 1; e.state = 'open'; (e.reasons ||= []).push(b.reason.trim().slice(0, 300)); writeJ(looksFile(dir), all);
    return { ok: true, ...view(e) };
  };
  api['POST /api/agent/looks/record'] = async (req) => {
    const dir = need(); const b = await readJson(req); const k = sceneKey(b.scene); const all = readJ(looksFile(dir), {});
    const e = all[k] || (all[k] = { scene: k, budget: RUBRIC.BUDGET, extensions: 0, state: 'open', looks: [] });
    if (e.state === 'passed') throw new HttpError(409, 'This scene already passed. Stop looking at it. (looks start <scene> begins a new loop.)');
    if (e.looks.length >= e.budget) { e.state = 'budget spent'; writeJ(looksFile(dir), all); throw new HttpError(409, `The look budget (${e.budget}) is spent. Stop, and tell the user which items still fail${e.budget < RUBRIC.CAP ? '; or ask for more with: looks extend (needs a reason)' : ` (the cap of ${RUBRIC.CAP} is reached)`}.`); }
    const frame = int(b.frame, 'frame'); const r = b.rubric;
    if (!r || typeof r !== 'object') throw new HttpError(400, 'rubric is required: { item: { pass: true|false, reason: "..." } } for every item. See: rubric.');
    const missing = RUBRIC.ITEMS.filter((i) => !(i.id in r)).map((i) => i.id); const unknown = Object.keys(r).filter((x) => !RUBRIC.ITEMS.some((i) => i.id === x));
    if (missing.length) throw new HttpError(400, `Rate every item, not only what you changed. Missing: ${missing.join(', ')}.`);
    if (unknown.length) throw new HttpError(400, `Unknown rubric item(s): ${unknown.join(', ')}.`);
    for (const i of RUBRIC.ITEMS) { const v = r[i.id]; if (!v || typeof v.pass !== 'boolean') throw new HttpError(400, `${i.id}: pass must be true or false.`); if (typeof v.reason !== 'string' || v.reason.trim().length < 3) throw new HttpError(400, `${i.id}: give a reason (what you saw).`); }
    // a look has to be of a fresh picture: a still of this frame, at the current revision, taken after the previous look
    const td = ctx.doc.variants.resolve(dir, b.timeline || 'main', HttpError); const rev = store().load(td).rev; const prev = e.looks.length ? e.looks[e.looks.length - 1].at : 0;
    const fresh = readJ(stillsLog(dir), []).some((s) => s.frame === frame && s.rev === rev && s.at > prev && (s.timeline || 'main') === (b.timeline || 'main'));
    if (!fresh) throw new HttpError(409, `No still of frame ${frame} at revision ${rev} since your last look. Take one first (still ${frame}); after a fix the old picture does not count.`);
    const failing = RUBRIC.ITEMS.filter((i) => !r[i.id].pass).map((i) => ({ item: i.id, reason: r[i.id].reason.trim().slice(0, 300) }));
    const look = { n: e.looks.length + 1, at: Date.now(), frame, rev, passed: failing.length === 0, failing, note: typeof b.note === 'string' ? b.note.slice(0, 300) : '', results: r };
    e.looks.push(look);
    let next;
    if (look.passed) { e.state = 'passed'; next = 'All items pass. Stop: this scene is done.'; }
    else if (e.looks.length >= e.budget) { e.state = 'budget spent'; next = `Budget spent (${e.budget}). Stop and tell the user what still fails: ${failing.map((f) => f.item).join(', ')}.${e.budget < RUBRIC.CAP ? ' You may ask for 2 more with looks extend and a reason.' : ''}`; }
    else next = `Fix the failing items (${failing.map((f) => f.item).join(', ')}), then take a NEW still and rate ALL items again. ${e.budget - e.looks.length} look(s) left.`;
    writeJ(looksFile(dir), all); cost(dir, 'look', 0, { scene: k, passed: look.passed });
    return { ok: true, ...view(e), passed: look.passed, failing, next };
  };

  api['GET /api/agent/cost'] = () => {
    const dir = need(); const f = path.join(A(dir), 'cost.jsonl'); let lines = []; try { lines = fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { /* none */ }
    const by = {}; for (const l of lines) { const x = (by[l.tool] ||= { calls: 0, seconds: 0 }); x.calls++; x.seconds += (l.ms || 0) / 1000; }
    for (const x of Object.values(by)) x.seconds = Math.round(x.seconds * 10) / 10;
    return { ok: true, tools: by, last: lines.slice(-10) };
  };
  return {};
};
