'use strict';
/*
 * Extra timelines ("versions") of one project, e.g. a 9:16 vertical cut.
 * A version is a mini project folder:  projects/<slug>/variants/<id>/project.json  (own size, own timeline, own undo history in .doc/).
 * It shares the parent project's media library and scene source files; nothing is copied.
 * Every /api/doc route and the render routes accept ?timeline=<id>  ("main" or no value = the project's own timeline).
 */
const fs = require('fs');
const path = require('path');
const M = require('./model');

const SLUG = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const variantsDir = (project) => path.join(project, 'variants');
const readJson = (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } };

function resolve(project, id, HttpError) {
  if (id === undefined || id === null || id === '' || id === 'main') return project;
  if (typeof id !== 'string' || !SLUG.test(id)) throw new HttpError(400, 'That timeline name is not valid.');
  const d = path.join(variantsDir(project), id);
  if (!fs.existsSync(path.join(d, 'project.json'))) throw new HttpError(404, `There is no timeline "${id}" in this project.`);
  return d;
}

function list(project) {
  const main = readJson(path.join(project, 'project.json')) || {};
  const out = [{ id: 'main', name: 'Main', width: main.width || 1920, height: main.height || 1080, fps: main.fps || 30, main: true }];
  let names = []; try { names = fs.readdirSync(variantsDir(project)); } catch { /* none */ }
  for (const n of names.sort()) {
    const j = readJson(path.join(variantsDir(project), n, 'project.json')); if (!j || !SLUG.test(n)) continue;
    out.push({ id: n, name: j.name || n, width: j.width, height: j.height, fps: j.fps || main.fps || 30, main: false });
  }
  return out;
}

const slugify = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30);

/** Copies the main timeline into a new version. reframe: fill the new frame (crop) instead of letterboxing, centre every clip, and reset scale on footage and images (a scale chosen for the old frame does not fit the new one). */
function create(project, store, { name, width, height, reframe }, HttpError) {
  const w = Math.round(Number(width)), h = Math.round(Number(height));
  if (!(w >= 64 && w <= 7680 && h >= 64 && h <= 7680)) throw new HttpError(400, 'Width and height must be between 64 and 7680.');
  const nm = String(name || '').trim().slice(0, 60) || 'Vertical 9:16';
  let id = slugify(nm) || 'version'; let n = 2; const base = id;
  while (id === 'main' || fs.existsSync(path.join(variantsDir(project), id))) id = `${base}-${n++}`;
  const doc = JSON.parse(JSON.stringify(store.load(project)));
  if (reframe !== false) {
    for (const c of doc.clips) {
      c.props = c.props || {};
      if (c.type === 'footage' || c.type === 'image') { c.props.cover = 1; c.props.focusX = 0.5; c.props.scale = 1; }
      c.props.x = 0; c.props.y = 0;
    }
  }
  const main = readJson(path.join(project, 'project.json')) || {};
  const dir = path.join(variantsDir(project), id);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, 'project.json.tmp');
  fs.writeFileSync(tmp, JSON.stringify({ name: nm, width: w, height: h, fps: main.fps || 30, variantOf: 'main', timeline: M.repair(doc) }, null, 2));
  fs.renameSync(tmp, path.join(dir, 'project.json'));
  return { id, name: nm, width: w, height: h };
}

function remove(project, id, HttpError) {
  const d = resolve(project, id, HttpError);
  if (d === project) throw new HttpError(400, 'The main timeline cannot be deleted.');
  fs.rmSync(d, { recursive: true, force: true });
}

/** Library files added to the project after a version was made: register them in the version too (no journal noise for the user). */
function syncAssets(project, dir, store) {
  if (dir === project) return;
  const parent = store.load(project), mine = store.load(dir);
  const missing = Object.values(parent.assets).filter((a) => !mine.assets[a.id]);
  for (const a of missing) {
    try { store.execute(dir, { command: 'register_asset', args: { id: a.id, kind: a.kind, name: a.name, durationFrames: a.durationFrames || undefined, path: a.path, info: a.info }, actor: 'user' }); } catch { /* keep going */ }
  }
}

module.exports = { resolve, list, create, remove, syncAssets, SLUG };
