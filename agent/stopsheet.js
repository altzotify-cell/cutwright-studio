'use strict';
/* Rows for the cut list and storyboard review sheets, made from the timeline document. Pure. */
const MEDIA = ['footage', 'image', 'audio', 'voice', 'sfx', 'music'], VISUAL = ['footage', 'image', 'scene', 'overlay', 'title'], GFX = ['scene', 'overlay', 'title'];
const byStart = (a, b) => a.start - b.start || String(a.id).localeCompare(String(b.id), undefined, { numeric: true });
const mid = (from, to) => from + Math.floor((to - from) / 2);
const sec = (f, fps) => `${(f / fps).toFixed(2)} s`;
const nameOf = (doc, c) => (c.type === 'title' ? `title "${c.text}"` : c.type === 'scene' ? `scene ${c.scene}` : (doc.assets[c.assetId] && doc.assets[c.assetId].name) || c.name || c.assetId || c.type);

/** One row per media clip: which file, which source frames, where on the timeline. */
function cutlist(doc, fps) {
  return doc.clips.filter((c) => MEDIA.includes(c.type)).sort(byStart).map((c) => {
    const end = c.start + c.duration; const from = c.in || 0; const to = from + Math.round(c.duration * (c.speed || 1));
    const src = c.type === 'image' ? '' : `, source frames ${from}-${to}${c.speed && c.speed !== 1 ? ` at ${c.speed}x` : ''}`;
    return { clip: c.id, frame: ['audio', 'voice', 'sfx', 'music'].includes(c.type) ? null : mid(c.start, end), label: `${c.id} ${c.type} ${nameOf(doc, c)}${c.assetId ? ` (${c.assetId})` : ''}: timeline ${c.start}-${end} (${sec(c.start, fps)} to ${sec(end, fps)})${src}` };
  });
}

/** One row per beat: a stretch in which the same things are on screen. */
function storyboard(doc, fps) {
  const vis = doc.clips.filter((c) => VISUAL.includes(c.type)).sort(byStart);
  const edges = [...new Set(vis.flatMap((c) => [c.start, c.start + c.duration]))].sort((a, b) => a - b);
  const rows = [];
  for (let i = 0; i + 1 < edges.length; i++) {
    const [a, b] = [edges[i], edges[i + 1]];
    const on = vis.filter((c) => c.start < b && c.start + c.duration > a);
    const what = on.length ? on.map((c) => `${nameOf(doc, c)}${c.start === a && c.transition ? ` (${c.transition.type} in)` : ''}`).join(' + ') : 'black';
    rows.push({ clips: on.map((c) => c.id), frame: mid(a, b), label: `${sec(a, fps)} to ${sec(b, fps)} (frames ${a}-${b}): ${what}` });
  }
  return rows;
}

/** Up to three frames worth comparing: where the request was made, then the middle of clips that differ. */
function changedFrames(before, after, at) {
  const key = (c) => JSON.stringify([c.trackId, c.start, c.duration, c.in, c.speed, c.assetId, c.scene, c.text, c.transition, c.props]);
  const map = (d) => new Map(d.clips.filter((c) => VISUAL.includes(c.type)).map((c) => [c.id, c]));
  const a = map(before), b = map(after); const out = new Set([at]);
  for (const id of new Set([...a.keys(), ...b.keys()])) {
    const x = a.get(id), y = b.get(id);
    if (x && y && key(x) === key(y)) continue;
    const c = y || x; out.add(mid(c.start, c.start + c.duration));
    if (out.size >= 3) break;
  }
  return [...out];
}

/** One row per graphics plate (scene, overlay, title): mid-frame preview of each plate. */
function plates(doc, fps) {
  return doc.clips.filter((c) => GFX.includes(c.type)).sort(byStart).map((c) => {
    const end = c.start + c.duration;
    return { clip: c.id, frame: mid(c.start, end), label: `${c.id} ${c.type} ${nameOf(doc, c)}: timeline ${c.start}-${end} (${sec(c.start, fps)} to ${sec(end, fps)})` };
  });
}

module.exports = { cutlist, storyboard, plates, changedFrames };
