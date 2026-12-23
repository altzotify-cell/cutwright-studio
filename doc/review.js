'use strict';
/* Review stops (gameplan Section 5). An approval stores a hash of what was approved; it holds only
 * while that hash and every earlier stop's still match. State: <timeline dir>/.agent/review.json */
const fs = require('fs'), path = require('path'), crypto = require('crypto');

const STOPS = ['cutlist', 'storyboard', 'plates', 'draft'];
const MODES = ['manual', 'review', 'autopilot'];
const MEDIA = ['footage', 'image', 'audio', 'voice'], GFX = ['scene', 'overlay', 'title'];

function hashes(tl, root) {
  const clips = [...tl.clips].sort((a, b) => String(a.id).localeCompare(String(b.id)));
  const pick = (list, keys) => list.map((c) => keys.map((k) => c[k]));
  const src = clips.filter((c) => c.scene).map((c) => {
    try { return fs.readFileSync(path.join(root, 'src', 'compositions', `${path.basename(String(c.scene))}.tsx`), 'utf8'); } catch { return ''; }
  });
  const h = (v) => crypto.createHash('sha1').update(JSON.stringify(v)).digest('hex').slice(0, 12);
  return {
    cutlist: h(pick(clips.filter((c) => MEDIA.includes(c.type)), ['id', 'assetId', 'trackId', 'start', 'duration', 'in', 'speed'])),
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

/** Why the agent may not run these commands now, or null. */
function blockCommands(st, list) {
  if (st.mode === 'autopilot') return null;
  if (st.mode === 'manual') return list.every((c) => ['propose', 'add_comment', 'add_marker'].includes(c.command)) ? null : 'Manual mode: you may only suggest changes. Use propose.';
  const graphics = list.some((c) => c.command === 'set_transition' || (c.command === 'add_clip' && GFX.includes(c.args && c.args.type)));
  return graphics && st.stops[0].state !== 'approved' ? 'The cut list is not approved yet, so no titles, scenes, overlays or transitions. Run: review submit cutlist' : null;
}

/** A draft needs the first three stops; a final render needs all four. */
function blockRender(st, draft) {
  if (st.mode === 'autopilot') return null;
  if (st.mode === 'manual') return 'Manual mode: the user starts renders.';
  const missing = st.stops.slice(0, draft ? 3 : 4).find((x) => x.state !== 'approved');
  return missing ? `The ${missing.name} stop is not approved (${missing.state}). Run: review submit ${missing.name}` : null;
}

module.exports = { STOPS, MODES, hashes, read, write, status, blockCommands, blockRender };
