import { useSyncExternalStore } from 'react';
import { get, post, setTimelineId } from './api.js';
import { clamp, clipEnd, TRACK_ACCEPTS, assetClipType, assetTrackKind } from './util.js';
import { snapMove, snapPoints, resolveDrop, insertGapCommands, overlaps } from './snap.js';

const listeners = new Set();
export const S = {
  ready: false, offline: false, error: '',
  doc: null, fps: 30, canUndo: false, canRedo: false,
  assets: [], unmanaged: [], queue: 0,
  proj: { name: '', width: 1920, height: 1080 },
  playhead: 0, playing: false,
  sel: null,             // selected clip id
  zoom: 3,               // pixels per frame
  toast: null,
  rightTab: 'inspector',
  rev: -1,
  scenes: [],            // compositions (scenes) in the project, kept fresh by the 'files' event
  plates: { running: false, activeClipId: null, activeComp: null, progress: 0, hasDeps: true, clips: {} },
  lastPlateUrls: {},     // clipId -> last ready plate url (prevents blank flash while updating)
  review: null,          // live review stops state, kept fresh by the 'review' SSE event
  clipboard: null,       // a copied clip
  menu: null,            // the open right-click menu {x, y, items}
  guide: false,          // the Guide drawer
  tl: 'main', timelines: [{ id: 'main', name: 'Main', width: 1920, height: 1080, main: true }],
};
let snap = { ...S };
function emit() { snap = { ...S }; listeners.forEach((f) => f()); }
export function set(patch) { Object.assign(S, patch); emit(); }
const sub = (f) => { listeners.add(f); return () => listeners.delete(f); };
export const useS = (sel) => useSyncExternalStore(sub, () => sel(snap));

let toastTimer = 0;
export function toast(text, kind = 'info') {
  set({ toast: { text, kind, id: Date.now() } });
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => set({ toast: null }), kind === 'error' ? 6000 : 2500);
}

/* ---------- loading ---------- */
export async function loadDoc() {
  const r = await get('/api/doc');
  S.fps = r.fps || 30;
  const tl = r.timeline;
  S.doc = tl; S.canUndo = !!r.canUndo; S.canRedo = !!r.canRedo; S.rev = tl.rev;
  if (S.sel && !tl.clips.find((c) => c.id === S.sel)) S.sel = null;
  // Prune remembered plate URLs for deleted clips
  const ids = new Set(tl.clips.map((c) => c.id));
  for (const k of Object.keys(S.lastPlateUrls)) if (!ids.has(k)) delete S.lastPlateUrls[k];
  S.ready = true; S.offline = false; S.error = '';
  emit();
}
function applyPlates(data) {
  if (!data || (data.timeline && data.timeline !== S.tl)) return;
  const nextUrls = { ...S.lastPlateUrls };
  for (const [id, info] of Object.entries(data.clips || {})) {
    if (info && info.url) nextUrls[id] = info.url;
  }
  set({ plates: data, lastPlateUrls: nextUrls });
}
let platesTimer = 0;
export function schedulePlates(auto = true, delay = 120) {
  clearTimeout(platesTimer);
  platesTimer = setTimeout(() => loadPlates(auto).catch(() => {}), delay);
}
export async function loadPlates(auto = true) {
  try {
    const r = await get(auto ? '/api/preview/plates?auto=1' : '/api/preview/plates');
    applyPlates(r);
  } catch { /* older server or empty */ }
}
export async function warmPreview(clipId) {
  try {
    const r = await post('/api/preview/warm', clipId ? { clipId } : {});
    applyPlates(r);
  } catch (e) { toast(e.message, 'error'); }
}
export async function loadReview() {
  try { const r = await get('/api/doc/review'); set({ review: r }); } catch { /* ignore */ }
}
export async function loadAssets() {
  const r = await get('/api/assets');
  set({ assets: r.assets || [], unmanaged: r.unmanaged || [], queue: r.queue || 0 });
}
export async function loadProject() {
  try { const r = await get('/api/project'); const p = r.project || {}; set({ proj: { name: p.name || r.slug, width: S.tl === 'main' ? p.width || 1920 : S.proj.width, height: S.tl === 'main' ? p.height || 1080 : S.proj.height } }); } catch { /* keep defaults */ }
}

export async function loadTimelines() {
  try {
    const r = await get('/api/timelines'); const cur = r.timelines.find((t) => t.id === S.tl) || r.timelines[0];
    set({ timelines: r.timelines, tl: cur.id, proj: { ...S.proj, width: cur.width, height: cur.height } }); setTimelineId(cur.id);
  } catch { /* older server */ }
}
export async function switchTimeline(id) {
  const t = S.timelines.find((x) => x.id === id); if (!t) return;
  pause(); setTimelineId(id);
  set({ tl: id, sel: null, playhead: 0, proj: { ...S.proj, width: t.width, height: t.height }, doc: null, lastPlateUrls: {}, plates: { running: false, activeClipId: null, activeComp: null, progress: 0, hasDeps: true, clips: {} } });
  await loadDoc().catch((e) => toast(e.message, 'error'));
  loadPlates(true); loadReview();
}
export async function createVertical() {
  try {
    const r = await post('/api/timelines/create', { name: 'Vertical 9:16', width: 1080, height: 1920, reframe: true });
    set({ timelines: r.timelines }); await switchTimeline(r.id);
    toast('Made a 9:16 copy. Footage now fills the tall frame; edit it separately from the main timeline.');
  } catch (e) { toast(e.message, 'error'); }
}
export async function deleteTimeline(id) {
  try { const r = await post('/api/timelines/delete', { id }); set({ timelines: r.timelines }); await switchTimeline('main'); toast('Version deleted.'); }
  catch (e) { toast(e.message, 'error'); }
}

export async function loadScenes() {
  try {
    const r = await get('/api/state');
    set({ scenes: (r.compositions || []).filter((c) => !c.disabled && c.id).map((c) => ({ id: c.id, width: c.width, height: c.height, durationInFrames: c.durationInFrames })) });
  } catch { /* the main app is older or busy */ }
}
/** The project changed under us (switched, renamed, resized): start over from the server's truth. */
export async function reloadEverything() {
  pause(); setTimelineId('main');
  set({ tl: 'main', sel: null, playhead: 0, clipboard: null, menu: null, lastPlateUrls: {}, plates: { running: false, activeClipId: null, activeComp: null, progress: 0, hasDeps: true, clips: {} }, timelines: [{ id: 'main', name: 'Main', width: 1920, height: 1080, main: true }] });
  await loadProject();
  await Promise.all([loadTimelines(), loadDoc().catch((e) => set({ error: e.message })), loadAssets().catch(() => {}), loadScenes(), loadReview()]);
  loadPlates(true);
}

let docTimer = 0, assetTimer = 0, projTimer = 0, filesTimer = 0;
export function connect() {
  loadProject().then(loadTimelines); loadScenes(); loadReview();
  loadDoc().then(() => loadPlates(true)).catch((e) => set({ error: e.message, offline: true }));
  loadAssets().catch(() => {});
  const es = new EventSource('/api/events');
  es.addEventListener('doc', () => { clearTimeout(docTimer); docTimer = setTimeout(() => { loadDoc().then(() => { schedulePlates(true, 80); loadReview(); }).catch(() => {}); }, 40); });
  es.addEventListener('timelines', () => loadTimelines());
  // changes made in the main Cutwright app (http://localhost:3333/) or externally on disk
  es.addEventListener('project', () => { clearTimeout(projTimer); projTimer = setTimeout(() => reloadEverything().catch(() => {}), 120); });
  es.addEventListener('files', () => { clearTimeout(filesTimer); filesTimer = setTimeout(() => { loadScenes(); loadAssets().catch(() => {}); schedulePlates(true, 100); }, 200); });
  es.addEventListener('assets', () => { clearTimeout(assetTimer); assetTimer = setTimeout(() => loadAssets().catch(() => {}), 150); });
  es.addEventListener('preview-plates', (e) => { try { applyPlates(JSON.parse(e.data)); } catch { /* ignore */ } });
  es.addEventListener('timeline-render', (e) => { try { const st = JSON.parse(e.data); if (st && st.state === 'done') loadPlates(false); } catch { /* ignore */ } });
  es.addEventListener('review', (e) => { try { set({ review: JSON.parse(e.data) }); } catch { loadReview(); } });
  es.addEventListener('status', () => { if (S.offline) { loadDoc().catch(() => {}); loadAssets().catch(() => {}); loadProject(); loadScenes(); loadReview(); schedulePlates(true, 100); } });
  es.onerror = () => set({ offline: true });
  es.onopen = () => { if (S.offline) { set({ offline: false }); loadProject().then(loadTimelines); loadDoc().then(() => loadPlates(true)).catch(() => {}); loadAssets().catch(() => {}); loadScenes(); loadReview(); } };
}

/* ---------- commands ---------- */
export async function run(command, args = {}) {
  try {
    const r = await post('/api/doc/command', { command, args, actor: 'user', playhead: S.playhead });
    await loadDoc();
    schedulePlates(true, 150);
    return r;
  } catch (e) {
    toast(e.message, 'error');
    loadDoc().catch(() => {});
    return null;
  }
}
export async function batch(commands) {
  try { const r = await post('/api/doc/batch', { commands, actor: 'user' }); await loadDoc(); schedulePlates(true, 150); return r; }
  catch (e) { toast(e.message, 'error'); loadDoc().catch(() => {}); return null; }
}
export async function undo() { try { await post('/api/doc/undo', { actor: 'user' }); await loadDoc(); schedulePlates(true, 150); } catch (e) { toast(e.message, 'error'); } }
export async function redo() { try { await post('/api/doc/redo', { actor: 'user' }); await loadDoc(); schedulePlates(true, 150); } catch (e) { toast(e.message, 'error'); } }

/* ---------- helpers on the document ---------- */
export const assetOf = (id) => S.assets.find((a) => a.id === id);
export const clipById = (id) => (S.doc ? S.doc.clips.find((c) => c.id === id) : null);
export const timelineEnd = () => (S.doc ? S.doc.clips.reduce((m, c) => Math.max(m, clipEnd(c)), 0) : 0);
export function seek(frame) { set({ playhead: clamp(Math.round(frame), 0, 10_000_000) }); }

/** Display order: video tracks (highest on top), caption tracks, then audio. */
export function orderedTracks(doc) {
  const v = doc.tracks.filter((t) => t.kind === 'video').reverse();
  const c = doc.tracks.filter((t) => t.kind === 'caption');
  const a = doc.tracks.filter((t) => t.kind === 'audio');
  return [...v, ...c, ...a];
}

function trackFree(doc, trackId, start, dur, ignore) {
  return !doc.clips.some((c) => c.trackId === trackId && c.id !== ignore && start < clipEnd(c) && c.start < start + dur);
}
/** Finds a track of the right kind with room, or says to make one. */
export function findTrack(kind, start, dur, preferred) {
  const doc = S.doc;
  const tracks = doc.tracks.filter((t) => t.kind === kind);
  if (preferred) { const p = tracks.find((t) => t.id === preferred); if (p && trackFree(doc, p.id, start, dur)) return p.id; }
  const t = tracks.find((x) => trackFree(doc, x.id, start, dur));
  return t ? t.id : null;
}

/** Add an asset to the timeline (drop or button). */
export async function addAsset(assetId, start, trackId) {
  const a = assetOf(assetId) || S.unmanaged.find((u) => u.id === assetId);
  if (!a) return toast('That file is not in the library.', 'error');
  if (S.tl !== 'main') await loadDoc().catch(() => {}); // a version picks up newly imported media when it is loaded
  const type = assetClipType(a), kind = assetTrackKind(a);
  const dur = a.durationFrames || S.fps * 5;
  if (snapEnabled()) start = snapMove(snapPoints(S.doc, null, S.playhead), start, dur, clamp(Math.round(10 / S.zoom), 2, 40)).start;
  let t = trackId && S.doc.tracks.find((x) => x.id === trackId && x.kind === kind) ? findTrack(kind, start, dur, trackId) : findTrack(kind, start, dur);
  const cmds = [];
  if (!t) {
    cmds.push({ command: 'add_track', args: { kind } });
    // new track id is unknown until it runs: do it as two calls
    const r = await run('add_track', { kind });
    if (!r) return;
    const tr = S.doc.tracks.filter((x) => x.kind === kind);
    t = tr[tr.length - 1].id;
  }
  const r = await run('add_clip', { type, trackId: t, assetId: a.id, start, duration: dur, name: a.name });
  if (r && r.result && r.result.clipId) set({ sel: r.result.clipId });
  else if (r && r.result && r.result.id) set({ sel: r.result.id });
}
export async function addTitle(start) {
  const dur = S.fps * 3;
  let t = findTrack('video', start, dur);
  if (!t) { const r = await run('add_track', { kind: 'video' }); if (!r) return; const tr = S.doc.tracks.filter((x) => x.kind === 'video'); t = tr[tr.length - 1].id; }
  const r = await run('add_clip', { type: 'title', trackId: t, start, duration: dur, text: 'New title', name: 'Title' });
  if (r && r.result) set({ sel: r.result.clipId || r.result.id || null });
}
export async function addCaption(start) {
  const dur = S.fps * 2;
  let t = findTrack('caption', start, dur);
  if (!t) { const r = await run('add_track', { kind: 'caption' }); if (!r) return; const tr = S.doc.tracks.filter((x) => x.kind === 'caption'); t = tr[tr.length - 1].id; }
  const r = await run('add_clip', { type: 'caption', trackId: t, start, duration: dur, text: 'Caption text', name: 'Caption' });
  if (r && r.result) set({ sel: r.result.clipId || r.result.id || null });
}

export function splitAtPlayhead() {
  const doc = S.doc; if (!doc) return;
  const f = S.playhead;
  let c = S.sel ? clipById(S.sel) : null;
  if (!(c && f > c.start && f < clipEnd(c))) {
    const order = orderedTracks(doc);
    c = null;
    for (const t of order) { c = doc.clips.find((x) => x.trackId === t.id && f > x.start && f < clipEnd(x)); if (c) break; }
  }
  if (!c) return toast('Nothing to split here. Put the playhead inside a clip.');
  run('split', { clipId: c.id, at: f });
}
export function deleteSelected(ripple) {
  if (!S.sel) return toast('Select a clip first.');
  run(ripple ? 'ripple_delete' : 'delete', { clipId: S.sel });
}

/* ---------- playback clock ---------- */
let raf = 0, t0 = 0, f0 = 0;
export function play() {
  if (S.playing || !S.doc) return;
  const end = timelineEnd();
  if (end <= 0) return toast('The timeline is empty. Add a clip first.');
  if (S.playhead >= end) S.playhead = 0;
  t0 = performance.now(); f0 = S.playhead;
  set({ playing: true });
  const tick = () => {
    if (!S.playing) return;
    const f = f0 + Math.floor(((performance.now() - t0) / 1000) * S.fps);
    const e = timelineEnd();
    if (f >= e) { set({ playhead: e, playing: false }); return; }
    if (f !== S.playhead) set({ playhead: f });
    raf = requestAnimationFrame(tick);
  };
  raf = requestAnimationFrame(tick);
}
export function pause() { cancelAnimationFrame(raf); if (S.playing) set({ playing: false }); }
export const togglePlay = () => (S.playing ? pause() : play());
export function scrub(frame) { if (S.playing) pause(); seek(frame); }


/* ---------- smart placement (snap, slide, other track, new track) ---------- */
const snapRange = () => (S.doc && S.doc.settings && S.doc.settings.snapFrames) || Math.max(3, Math.round(8 / S.zoom));
export const snapEnabled = () => !!(S.doc && S.doc.settings && S.doc.settings.snap);

/** Where a clip would land if dropped at `start` on `trackId`. Used live during a drag and again on drop. */
export function planDrop(clip, start, trackId, { snap = true } = {}) {
  const doc = S.doc; const track = doc.tracks.find((t) => t.id === trackId);
  let guide = null;
  if (snap && snapEnabled()) {
    // the zoom-aware range, so snapping feels the same at any zoom level
    const r = clamp(Math.round(10 / S.zoom), 2, 40);
    const m = snapMove(snapPoints(doc, clip.id, S.playhead), start, clip.duration, r);
    start = m.start; guide = m.guide;
  }
  const slideLimit = Math.max(S.fps, Math.round(60 / S.zoom));
  const r = resolveDrop(doc, { clip, start, trackId, kind: track.kind, slideLimit });
  return { ...r, want: start, guide: r.how === 'slid' ? r.start : guide };
}

/** Make the move (or the insert, when `insert` is set) described by a plan. */
export async function applyDrop(clip, plan, { insert = false } = {}) {
  let trackId = plan.trackId, start = plan.start;
  if (insert) {
    const doc = S.doc;
    // a drop inside a clip inserts at that clip's nearer edge
    const hit = doc.clips.find((c) => c.trackId === plan.trackId && c.id !== clip.id && start > c.start && start < clipEnd(c));
    if (hit) start = start - hit.start < clipEnd(hit) - start ? hit.start : clipEnd(hit);
    const cmds = insertGapCommands(doc, plan.trackId, start, clip.duration, clip.id);
    cmds.push({ command: 'move', args: { clipId: clip.id, start, trackId: plan.trackId, snap: false } });
    return batch(cmds);
  }
  if (trackId === null) {
    const kind = S.doc.tracks.find((t) => t.id === clip.trackId).kind;
    const r = await run('add_track', { kind }); if (!r) return;
    const same = S.doc.tracks.filter((t) => t.kind === kind); trackId = same[same.length - 1].id;
  }
  const args = { clipId: clip.id, start, snap: false };
  if (trackId !== clip.trackId) args.trackId = trackId;
  if (args.start === clip.start && !args.trackId) return;
  const r = await run('move', args);
  if (r && plan.how === 'slid') toast('Moved to the edge of the neighbouring clip. Hold Shift while dropping to insert instead.');
  return r;
}

/* ---------- clipboard ---------- */
const COPY_KEYS = ['type', 'name', 'duration', 'in', 'speed', 'assetId', 'volume', 'text', 'scene', 'props', 'transition'];
export function copyClip(id = S.sel) {
  const c = id && clipById(id); if (!c) return toast('Select a clip first.');
  const keep = {}; for (const k of COPY_KEYS) keep[k] = c[k] === undefined ? undefined : JSON.parse(JSON.stringify(c[k] ?? null));
  const tr = S.doc.tracks.find((t) => t.id === c.trackId);
  set({ clipboard: { clip: keep, trackId: c.trackId, kind: tr ? tr.kind : 'video' } });
  toast('Copied. Ctrl+V pastes at the playhead.');
}
async function placeCopy(cb, start, preferTrack) {
  const { clip, kind } = cb;
  const fake = { id: '__new', duration: clip.duration };
  let tid = preferTrack && S.doc.tracks.find((t) => t.id === preferTrack && t.kind === kind) ? preferTrack : cb.trackId;
  if (!S.doc.tracks.find((t) => t.id === tid)) tid = (S.doc.tracks.find((t) => t.kind === kind) || {}).id;
  if (!tid) { const r = await run('add_track', { kind }); if (!r) return; const same = S.doc.tracks.filter((t) => t.kind === kind); tid = same[same.length - 1].id; }
  let plan = resolveDrop(S.doc, { clip: fake, start, trackId: tid, kind, slideLimit: 0 }); // paste never slides: it goes to a free track
  if (plan.trackId === null) { const r = await run('add_track', { kind }); if (!r) return; const same = S.doc.tracks.filter((t) => t.kind === kind); plan = { ...plan, trackId: same[same.length - 1].id }; }
  const args = { trackId: plan.trackId, start: plan.start, snap: false };
  for (const k of ['type', 'name', 'duration', 'in', 'speed', 'assetId', 'volume', 'text', 'scene']) if (clip[k] !== undefined && clip[k] !== null && clip[k] !== '') args[k] = clip[k];
  if (clip.props && Object.keys(clip.props).length) args.props = clip.props;
  const r = await run('add_clip', args);
  const id = r && r.result && (r.result.clipId || r.result.id);
  if (id) {
    if (clip.transition && clip.transition.type && clip.transition.type !== 'none') await run('set_transition', { clipId: id, type: clip.transition.type, frames: clip.transition.frames });
    set({ sel: id });
  }
  return id;
}
export function pasteAt(frame = S.playhead, trackId) {
  if (!S.clipboard) return toast('Nothing copied yet. Select a clip and press Ctrl+C.');
  return placeCopy(S.clipboard, Math.max(0, Math.round(frame)), trackId);
}
export function duplicateClip(id = S.sel) {
  const c = id && clipById(id); if (!c) return toast('Select a clip first.');
  copyClip(id); // duplicate also refreshes the clipboard, which is what most editors do
  const tr = S.doc.tracks.find((t) => t.id === c.trackId);
  return placeCopy({ ...S.clipboard, kind: tr.kind }, clipEnd(c), c.trackId);
}
export async function cutClip(id = S.sel) {
  const c = id && clipById(id); if (!c) return toast('Select a clip first.');
  copyClip(id); await run(S.doc.settings.ripple ? 'ripple_delete' : 'delete', { clipId: id });
}

/* ---------- context menu ---------- */
export function openMenu(e, items) {
  e.preventDefault(); e.stopPropagation();
  set({ menu: { x: e.clientX, y: e.clientY, items } });
}
export const closeMenu = () => { if (S.menu) set({ menu: null }); };
export const setGuide = (on) => set({ guide: on === undefined ? !S.guide : !!on });
export { overlaps };
