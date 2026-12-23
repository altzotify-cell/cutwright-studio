/* Pure helpers for dragging clips: magnetic snapping and "where does it really land" when a drop overlaps something.
 * No React in here, so the rules are easy to read and to test. Frames everywhere. */
const end = (c) => c.start + c.duration;

/** Frames that clips like to stick to: 0, every clip edge, markers and the playhead. */
export function snapPoints(doc, excludeId, playhead) {
  const pts = new Set([0]);
  for (const c of doc.clips) if (c.id !== excludeId) { pts.add(c.start); pts.add(end(c)); }
  for (const m of doc.markers) pts.add(m.frame);
  if (Number.isInteger(playhead) && playhead >= 0) pts.add(playhead);
  return [...pts];
}

/** Snap a clip (start..start+dur) so that either edge lands on a point, if one is within `range` frames. */
export function snapMove(points, start, dur, range) {
  let best = null;
  for (const p of points) {
    const d1 = Math.abs(p - start), d2 = Math.abs(p - (start + dur));
    if (d1 <= range && (!best || d1 < best.d)) best = { d: d1, start: p, guide: p };
    if (d2 <= range && (!best || d2 < best.d)) best = { d: d2, start: p - dur, guide: p };
  }
  return best ? { start: Math.max(0, best.start), guide: best.guide } : { start, guide: null };
}
/** Snap a single edge (used while trimming). */
export function snapEdge(points, frame, range) {
  let best = null;
  for (const p of points) { const d = Math.abs(p - frame); if (d <= range && (!best || d < best.d)) best = { d, p }; }
  return best ? { frame: best.p, guide: best.p } : { frame, guide: null };
}

export const overlaps = (doc, trackId, start, dur, ignoreId) =>
  doc.clips.some((c) => c.trackId === trackId && c.id !== ignoreId && start < end(c) && c.start < start + dur);

/** Free gaps on a track as [from, to] (to = Infinity for the open end). */
function gaps(doc, trackId, ignoreId) {
  const list = doc.clips.filter((c) => c.trackId === trackId && c.id !== ignoreId).sort((a, b) => a.start - b.start);
  const out = []; let at = 0;
  for (const c of list) { if (c.start > at) out.push([at, c.start]); at = Math.max(at, end(c)); }
  out.push([at, Infinity]);
  return out;
}

/**
 * Decide where a dropped clip really goes. Order of preference, like most editors:
 *   1. exactly where it was dropped, if that spot is free
 *   2. pushed to the nearest free gap on the same track, if that is close (it "slides" to the edge of its neighbour)
 *   3. the same spot on another track of the same kind, if one is free there
 *   4. a brand new track (the caller makes it)
 * Returns { start, trackId, how: 'free'|'slid'|'track'|'newtrack' }.
 */
export function resolveDrop(doc, { clip, start, trackId, kind, slideLimit }) {
  const dur = clip.duration, id = clip.id;
  start = Math.max(0, Math.round(start));
  if (!overlaps(doc, trackId, start, dur, id)) return { start, trackId, how: 'free' };
  let best = null;
  for (const [a, b] of gaps(doc, trackId, id)) {
    if (b - a < dur) continue;
    const s = Math.min(Math.max(start, a), b - dur);
    const d = Math.abs(s - start);
    if (!best || d < best.d) best = { s, d };
  }
  if (best && best.d <= slideLimit) return { start: best.s, trackId, how: 'slid' };
  const same = doc.tracks.filter((t) => t.kind === kind);
  const i0 = same.findIndex((t) => t.id === trackId);
  const order = [...same.slice(i0 + 1), ...same.slice(0, i0).reverse()];
  for (const t of order) if (!overlaps(doc, t.id, start, dur, id)) return { start, trackId: t.id, how: 'track' };
  if (best) return { start: best.s, trackId, how: 'slid' };
  return { start, trackId: null, how: 'newtrack' };
}

/** Commands that open a gap of `dur` frames at `at` on a track by shifting later clips right (insert / ripple). Latest first so nothing collides. */
export function insertGapCommands(doc, trackId, at, dur, ignoreId) {
  return doc.clips
    .filter((c) => c.trackId === trackId && c.id !== ignoreId && c.start >= at)
    .sort((a, b) => b.start - a.start)
    .map((c) => ({ command: 'move', args: { clipId: c.id, start: c.start + dur, snap: false } }));
}
