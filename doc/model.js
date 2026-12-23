'use strict';
/*
 * Timeline document model (Phase 1). Pure data helpers, no file access.
 * The document lives in project.json under the key "timeline".
 */

const SCHEMA = 1;
const CLIP_TYPES = ['footage', 'image', 'audio', 'voice', 'sfx', 'music', 'caption', 'scene', 'overlay', 'title'];
const TRACK_KINDS = ['video', 'audio', 'caption'];
// which clip types each kind of track can hold
const TRACK_ACCEPTS = {
  video: ['footage', 'image', 'scene', 'overlay', 'title'],
  audio: ['audio', 'voice', 'sfx', 'music'],
  caption: ['caption'],
};
const SOURCE_TYPES = ['footage', 'audio', 'voice', 'sfx', 'music']; // clips cut from a time-based source file
const TRANSITIONS = ['none', 'cut', 'fade', 'dissolve', 'wipe', 'slide', 'zoom'];
const ASSET_KINDS = ['video', 'audio', 'image'];

const LIMITS = { clips: 5000, tracks: 40, markers: 2000, comments: 2000, proposals: 50, frame: 10_000_000, text: 2000 };

class DocError extends Error {
  constructor(code, message, status = 400) { super(message); this.code = code; this.status = status; }
}

const clean = (s, n) => String(s ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').slice(0, n);

function defaultSettings() {
  return { ripple: false, snap: true, snapFrames: 6, autoLock: true };
}

function newTimeline() {
  return {
    schema: SCHEMA,
    rev: 0,
    seq: 3, // id counter; ids are t1, c7, m2 ...
    settings: defaultSettings(),
    assets: {},
    tracks: [
      { id: 't1', kind: 'video', name: 'Video 1', muted: false },
      { id: 't2', kind: 'audio', name: 'Audio 1', muted: false },
      { id: 't3', kind: 'caption', name: 'Captions', muted: false },
    ],
    clips: [],
    markers: [],
    comments: [],
    locks: {},
    proposals: [],
  };
}

function nextId(doc, prefix) {
  doc.seq += 1;
  return `${prefix}${doc.seq}`;
}

const isInt = (v) => typeof v === 'number' && Number.isInteger(v);
function frame(v, name, { min = 0, max = LIMITS.frame } = {}) {
  if (typeof v === 'string' && v.trim() !== '') v = Number(v);
  if (!isInt(v)) throw new DocError('bad_args', `${name} must be a whole number of frames`);
  if (v < min || v > max) throw new DocError('bad_args', `${name} must be between ${min} and ${max}`);
  return v;
}
function num(v, name, min, max) {
  if (typeof v === 'string' && v.trim() !== '') v = Number(v);
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new DocError('bad_args', `${name} must be a number`);
  if (v < min || v > max) throw new DocError('bad_args', `${name} must be between ${min} and ${max}`);
  return v;
}
function bool(v, name) {
  if (typeof v !== 'boolean') throw new DocError('bad_args', `${name} must be true or false`);
  return v;
}
function oneOf(v, list, name) {
  if (!list.includes(v)) throw new DocError('bad_args', `${name} must be one of: ${list.join(', ')}`);
  return v;
}
function str(v, name, max, { required = false } = {}) {
  if (v === undefined || v === null || v === '') {
    if (required) throw new DocError('bad_args', `${name} is required`);
    return '';
  }
  if (typeof v !== 'string') throw new DocError('bad_args', `${name} must be text`);
  return clean(v, max);
}

const PROP_RANGES = { x: [-100000, 100000], y: [-100000, 100000], scale: [0.01, 100], rotation: [-3600, 3600], opacity: [0, 1], cover: [0, 1], focusX: [0, 1], duck: [0, 1], duckTo: [0.05, 1], fadeIn: [0, 30], fadeOut: [0, 30] };
function cleanProps(p, name = 'props') {
  if (p === undefined || p === null) return {};
  if (typeof p !== 'object' || Array.isArray(p)) throw new DocError('bad_args', `${name} must be an object`);
  const out = {};
  for (const [k, v] of Object.entries(p)) {
    if (!PROP_RANGES[k]) throw new DocError('bad_args', `${name}.${k} is not a known property (use ${Object.keys(PROP_RANGES).join(', ')})`);
    out[k] = num(v, `${name}.${k}`, PROP_RANGES[k][0], PROP_RANGES[k][1]);
  }
  return out;
}

const trackOf = (doc, id) => doc.tracks.find((t) => t.id === id);
const clipOf = (doc, id) => doc.clips.find((c) => c.id === id);
const clipEnd = (c) => c.start + c.duration;

function needTrack(doc, id) {
  const t = typeof id === 'string' ? trackOf(doc, id) : null;
  if (!t) throw new DocError('not_found', `No track "${id}"`, 404);
  return t;
}
function needClip(doc, id) {
  const c = typeof id === 'string' ? clipOf(doc, id) : null;
  if (!c) throw new DocError('not_found', `No clip "${id}"`, 404);
  return c;
}

/** Throws if clip (with its current start/duration/trackId) overlaps another clip on its track. */
function checkOverlap(doc, clip) {
  for (const o of doc.clips) {
    if (o.id === clip.id || o.trackId !== clip.trackId) continue;
    if (clip.start < clipEnd(o) && o.start < clipEnd(clip)) {
      throw new DocError('overlap', `That would overlap clip ${o.id} on the same track (frames ${o.start} to ${clipEnd(o)}). Move it, or use another track.`);
    }
  }
}

/** Optional facts about an imported source (Phase 2). Unknown keys are dropped; returns null when nothing valid is left. */
function cleanInfo(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const out = {};
  const num = (x, lo, hi) => (typeof x === 'number' && Number.isFinite(x) && x >= lo && x <= hi ? x : undefined);
  const set = (k, x) => { if (x !== undefined) out[k] = x; };
  set('fps', num(v.fps, 0, 1000)); set('width', num(v.width, 0, 100000)); set('height', num(v.height, 0, 100000));
  set('seconds', num(v.seconds, 0, 1e7));
  if (typeof v.hasAudio === 'boolean') out.hasAudio = v.hasAudio;
  if (typeof v.hasVideo === 'boolean') out.hasVideo = v.hasVideo;
  return Object.keys(out).length ? out : null;
}

/** Sanity-check and repair a document read from disk. Never throws. */
function repair(raw) {
  const d = raw && typeof raw === 'object' ? raw : {};
  const base = newTimeline();
  const doc = {
    schema: SCHEMA,
    rev: isInt(d.rev) && d.rev >= 0 ? d.rev : 0,
    seq: isInt(d.seq) && d.seq >= 0 ? d.seq : 0,
    settings: { ...base.settings },
    assets: {},
    tracks: [], clips: [], markers: [], comments: [], locks: {}, proposals: [],
  };
  const s = d.settings || {};
  if (typeof s.ripple === 'boolean') doc.settings.ripple = s.ripple;
  if (typeof s.snap === 'boolean') doc.settings.snap = s.snap;
  if (typeof s.autoLock === 'boolean') doc.settings.autoLock = s.autoLock;
  if (isInt(s.snapFrames) && s.snapFrames >= 0 && s.snapFrames <= 60) doc.settings.snapFrames = s.snapFrames;
  let maxSeq = doc.seq;
  const track = (id) => { const n = Number(String(id).replace(/^\D+/, '')); if (Number.isFinite(n) && n > maxSeq) maxSeq = n; };
  for (const t of Array.isArray(d.tracks) ? d.tracks.slice(0, LIMITS.tracks) : []) {
    if (!t || typeof t.id !== 'string' || !TRACK_KINDS.includes(t.kind) || doc.tracks.some((x) => x.id === t.id)) continue;
    doc.tracks.push({ id: t.id, kind: t.kind, name: clean(t.name, 40) || t.id, muted: t.muted === true });
    track(t.id);
  }
  if (!doc.tracks.length) doc.tracks = base.tracks.map((t) => ({ ...t }));
  for (const [id, a] of Object.entries(d.assets && typeof d.assets === 'object' ? d.assets : {})) {
    if (!a || !ASSET_KINDS.includes(a.kind)) continue;
    doc.assets[id] = { id, kind: a.kind, name: clean(a.name, 120), durationFrames: isInt(a.durationFrames) && a.durationFrames > 0 ? a.durationFrames : null, path: clean(a.path, 300) };
    const info = cleanInfo(a.info);
    if (info) doc.assets[id].info = info;
  }
  for (const c of Array.isArray(d.clips) ? d.clips.slice(0, LIMITS.clips) : []) {
    const t = c && doc.tracks.find((x) => x.id === c.trackId);
    if (!t || typeof c.id !== 'string' || !CLIP_TYPES.includes(c.type) || !TRACK_ACCEPTS[t.kind].includes(c.type)) continue;
    if (doc.clips.some((x) => x.id === c.id)) continue;
    if (!isInt(c.start) || c.start < 0 || !isInt(c.duration) || c.duration < 1) continue;
    let props = {};
    try { props = cleanProps(c.props); } catch { props = {}; }
    const tr = c.transition && TRANSITIONS.includes(c.transition.type) && c.transition.type !== 'none' && isInt(c.transition.frames) && c.transition.frames >= 1
      ? { type: c.transition.type, frames: Math.min(c.transition.frames, c.duration) } : null;
    const clip = {
      id: c.id, type: c.type, trackId: c.trackId, name: clean(c.name, 80),
      start: c.start, duration: c.duration,
      assetId: typeof c.assetId === 'string' ? c.assetId : '',
      in: isInt(c.in) && c.in >= 0 ? c.in : 0,
      speed: typeof c.speed === 'number' && c.speed >= 0.1 && c.speed <= 16 ? c.speed : 1,
      volume: typeof c.volume === 'number' && c.volume >= 0 && c.volume <= 4 ? c.volume : 1,
      text: clean(c.text, LIMITS.text), scene: /^[A-Za-z0-9_-]{1,80}$/.test(c.scene || '') ? c.scene : '',
      bindId: /^[A-Za-z0-9_-]{1,60}$/.test(c.bindId || '') ? c.bindId : '',
      transition: tr, props,
    };
    doc.clips.push(clip);
    track(c.id);
  }
  for (const m of Array.isArray(d.markers) ? d.markers.slice(0, LIMITS.markers) : []) {
    if (m && typeof m.id === 'string' && isInt(m.frame) && m.frame >= 0) { doc.markers.push({ id: m.id, frame: m.frame, label: clean(m.label, 80), color: clean(m.color, 20) }); track(m.id); }
  }
  for (const m of Array.isArray(d.comments) ? d.comments.slice(0, LIMITS.comments) : []) {
    if (m && typeof m.id === 'string' && isInt(m.frame) && m.frame >= 0) { doc.comments.push({ id: m.id, frame: m.frame, text: clean(m.text, LIMITS.text), author: m.author === 'agent' ? 'agent' : 'user', resolved: m.resolved === true }); track(m.id); }
  }
  for (const [id, v] of Object.entries(d.locks && typeof d.locks === 'object' ? d.locks : {})) {
    if (doc.clips.some((c) => c.id === id) && isInt(v)) doc.locks[id] = v;
  }
  for (const p of Array.isArray(d.proposals) ? d.proposals.slice(0, 200) : []) {
    if (p && typeof p.id === 'string' && Array.isArray(p.commands) && ['pending', 'accepted', 'rejected', 'stale'].includes(p.status)) {
      doc.proposals.push({ id: p.id, by: p.by === 'user' ? 'user' : 'agent', note: clean(p.note, 300), commands: p.commands.slice(0, 100), status: p.status, createdRev: isInt(p.createdRev) ? p.createdRev : 0, error: clean(p.error, 300) });
      track(p.id);
    }
  }
  doc.seq = maxSeq;
  return doc;
}

module.exports = {
  cleanInfo,
  SCHEMA, CLIP_TYPES, TRACK_KINDS, TRACK_ACCEPTS, SOURCE_TYPES, TRANSITIONS, ASSET_KINDS, LIMITS, PROP_RANGES,
  DocError, clean, defaultSettings, newTimeline, nextId, frame, num, bool, oneOf, str, cleanProps,
  trackOf, clipOf, clipEnd, needTrack, needClip, checkOverlap, repair, isInt,
};
