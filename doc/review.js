'use strict';
/* Review stops (gameplan Section 5). An approval stores a hash of what was approved; it holds only
 * while that hash and every earlier stop's still match. State: <timeline dir>/.agent/review.json */
const fs = require('fs'), path = require('path'), crypto = require('crypto');

const STOPS = ['cutlist', 'storyboard', 'plates', 'draft'];
const MODES = ['manual', 'review', 'autopilot'];
const MEDIA = ['footage', 'image', 'audio', 'voice', 'sfx', 'music'];
const GFX = ['scene', 'overlay', 'title'];
const GFX_MUTATING = new Set(['set_clip', 'move', 'trim', 'split', 'delete', 'ripple_delete', 'set_speed']);

const sanitizeId = (s) => String(s).replace(/[^A-Za-z0-9-]/g, '-');

/** Find the actual .tsx file in src/compositions/ for a composition id (even when filename differs from id). */
function resolveSceneFile(root, sceneId) {
  const cdir = path.join(root, 'src', 'compositions');
  const wanted = String(sceneId || '');
  if (!wanted) return null;
  const wantSan = sanitizeId(wanted);
  let files = [];
  try { files = fs.readdirSync(cdir).filter((f) => /\.tsx$/.test(f)).sort(); } catch { return null; }
  for (const f of files) {
    const full = path.join(cdir, f);
    try {
      const text = fs.readFileSync(full, 'utf8');
      const id = (/\bid:\s*['"]([A-Za-z0-9_-]{1,80})['"]/.exec(text) || [])[1];
      if (id && (id === wanted || sanitizeId(id) === wantSan)) return full;
    } catch { /* skip unreadable */ }
  }
  const byName = path.join(cdir, `${path.basename(wanted)}.tsx`);
  return fs.existsSync(byName) ? byName : null;
}

/** Resolve a relative import inside the project's src/ tree, or null. */
function resolveLocalImport(fromFile, spec, srcRoot) {
  if (!spec || (!spec.startsWith('./') && !spec.startsWith('../'))) return null;
  const base = path.resolve(path.dirname(fromFile), spec);
  const candidates = [base, `${base}.ts`, `${base}.tsx`, `${base}.js`, `${base}.jsx`, path.join(base, 'index.ts'), path.join(base, 'index.tsx')];
  for (const c of candidates) {
    const rel = path.relative(srcRoot, c);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) continue;
    try { if (fs.statSync(c).isFile()) return c; } catch { /* next */ }
  }
  return null;
}

/** Collect [relPath, content] for a scene file and its local project imports. Never hashes a missing file as empty. */
function collectSceneSources(root, sceneId) {
  const entry = resolveSceneFile(root, sceneId);
  if (!entry) return [[`MISSING:${sceneId}`, null]];
  const srcRoot = path.resolve(root, 'src');
  const seen = new Set();
  const out = [];
  const walk = (file, depth) => {
    const norm = path.resolve(file);
    if (seen.has(norm) || depth > 4) return;
    seen.add(norm);
    let text;
    try { text = fs.readFileSync(norm, 'utf8'); } catch { out.push([`UNREADABLE:${path.relative(root, norm)}`, null]); return; }
    out.push([path.relative(root, norm).replace(/\\/g, '/'), text]);
    const re = /(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]|require\(\s*['"]([^'"]+)['"]\s*\)/g;
    let m;
    while ((m = re.exec(text))) {
      const target = resolveLocalImport(norm, m[1] || m[2], srcRoot);
      if (target) walk(target, depth + 1);
    }
  };
  walk(entry, 0);
  out.sort((a, b) => a[0].localeCompare(b[0]));
  return out;
}

function audioProps(p) {
  if (!p) return null;
  const out = {};
  for (const k of ['duck', 'duckTo', 'fadeIn', 'fadeOut']) if (p[k] !== undefined) out[k] = p[k];
  return Object.keys(out).length ? out : null;
}

function hashes(tl, root) {
  const clips = [...tl.clips].sort((a, b) => String(a.id).localeCompare(String(b.id)));
  const pick = (list, keys) => list.map((c) => keys.map((k) => c[k]));
  const src = clips.filter((c) => c.scene).map((c) => [c.scene, collectSceneSources(root, c.scene)]);
  const h = (v) => crypto.createHash('sha1').update(JSON.stringify(v)).digest('hex').slice(0, 12);
  const mediaClips = clips.filter((c) => MEDIA.includes(c.type));
  return {
    cutlist: h(mediaClips.map((c) => [c.id, c.type, c.assetId, c.trackId, c.start, c.duration, c.in, c.speed, c.volume, audioProps(c.props)])),
    storyboard: h(pick(clips, ['id', 'type', 'trackId', 'start', 'duration', 'scene', 'text', 'transition'])),
    plates: h([pick(clips.filter((c) => GFX.includes(c.type)), ['id', 'scene', 'assetId', 'text', 'props']), src]),
    draft: h([clips, tl.tracks, src]),
  };
}

const file = (td) => path.join(td, '.agent', 'review.json');
function read(td) {
  try { const s = JSON.parse(fs.readFileSync(file(td), 'utf8')); return { mode: MODES.includes(s.mode) ? s.mode : 'review', stops: s.stops || {}, tweaks: Array.isArray(s.tweaks) ? s.tweaks : [] }; } catch { return { mode: 'review', stops: {}, tweaks: [] }; }
}
function write(td, s) { fs.mkdirSync(path.dirname(file(td)), { recursive: true }); fs.writeFileSync(file(td), JSON.stringify(s, null, 1)); }

function status(td, tl, root) {
  const s = read(td), now = hashes(tl, root);
  let chain = true;
  const stops = STOPS.map((name) => {
    const e = s.stops[name] || {};
    const ok = chain && e.approved === now[name];
    const state = ok ? 'approved' : e.approved ? 'outdated' : e.submitted === now[name] ? 'waiting' : 'open';
    chain = ok;
    return { name, state, hash: now[name], note: e.note || '', approvedRev: Number.isInteger(e.approvedRev) ? e.approvedRev : null };
  });
  return { mode: s.mode, stops };
}

/** Why the agent may not run these commands now, or null. `doc` is the current timeline (for checking existing clips). */
function blockCommands(st, list, doc = null) {
  if (st.mode === 'autopilot') return null;
  if (st.mode === 'manual') return list.every((c) => ['propose', 'add_comment', 'add_marker'].includes(c.command)) ? null : 'Manual mode: you may only suggest changes. Use propose.';
  const clipType = (id) => {
    if (!doc || !Array.isArray(doc.clips) || !id) return null;
    const found = doc.clips.find((x) => x.id === id);
    return found ? found.type : null;
  };
  const touchesGfx = list.some((c) => {
    const a = c.args || {};
    if (c.command === 'set_transition') return true;
    if (c.command === 'add_clip' && GFX.includes(a.type)) return true;
    if (GFX_MUTATING.has(c.command) && GFX.includes(clipType(a.clipId))) return true;
    if (c.command === 'remove_track' && doc && Array.isArray(doc.clips) && doc.clips.some((x) => x.trackId === a.trackId && GFX.includes(x.type))) return true;
    return false;
  });
  return touchesGfx && st.stops[0].state !== 'approved' ? 'The cut list is not approved yet, so no titles, scenes, overlays or transitions. Run: review submit cutlist' : null;
}

/** A draft needs the first three stops; a final render needs all four. */
function blockRender(st, draft) {
  if (st.mode === 'autopilot') return null;
  if (st.mode === 'manual') return 'Manual mode: the user starts renders.';
  const missing = st.stops.slice(0, draft ? 3 : 4).find((x) => x.state !== 'approved');
  return missing ? `The ${missing.name} stop is not approved (${missing.state}). Run: review submit ${missing.name}` : null;
}

/** Pre-rendering scene/overlay plates into the cache is allowed once the cutlist is approved (breaks the plate-review catch-22). */
function blockWarmPlates(st) {
  if (st.mode === 'autopilot') return null;
  if (st.mode === 'manual') return 'Manual mode: the user starts renders.';
  if (st.stops[0].state !== 'approved') return `The cutlist stop is not approved (${st.stops[0].state}). Run: review submit cutlist`;
  return null;
}

module.exports = { STOPS, MODES, MEDIA, GFX, resolveSceneFile, collectSceneSources, hashes, read, write, status, blockCommands, blockRender, blockWarmPlates };
