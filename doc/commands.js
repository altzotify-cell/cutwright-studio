'use strict';
/*
 * The command set (gameplan 2.2). Each command mutates a CLONE of the document and returns
 * { summary, result }. Nothing here touches disk. Errors are DocError (bad_args, not_found, overlap, locked ...).
 */
const M = require('./model');
const { DocError, frame, num, bool, oneOf, str } = M;

const fmtT = (f, fps) => {
  const s = Math.floor(f / fps), r = f % fps;
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}${r ? `+${r}f` : ''}`;
};
const label = (c) => `clip ${c.id}${c.name ? ` ("${c.name}")` : ''}`;
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

function guard(doc, clip, ctx) {
  if (ctx.actor === 'agent' && !ctx.viaProposal && doc.locks[clip.id] !== undefined) {
    throw new DocError('locked', `${label(clip)} was edited by hand, so the agent may not change it. Submit a proposal instead, or ask the user to unlock it.`, 409);
  }
}
function editClip(doc, id, ctx) {
  const c = M.needClip(doc, id);
  guard(doc, c, ctx);
  ctx.touched.add(c.id);
  return c;
}
function needArgs(a) {
  if (!a || typeof a !== 'object' || Array.isArray(a)) throw new DocError('bad_args', 'args must be an object');
  return a;
}

/** Snap a frame to the nearest clip edge / marker / playhead within snapFrames. */
function snapFrame(doc, f, excludeId, playhead) {
  const range = doc.settings.snapFrames;
  const pts = [0];
  for (const c of doc.clips) if (c.id !== excludeId) { pts.push(c.start, M.clipEnd(c)); }
  for (const m of doc.markers) pts.push(m.frame);
  if (Number.isInteger(playhead) && playhead >= 0) pts.push(playhead);
  let best = f, bd = range + 1;
  for (const p of pts) { const d = Math.abs(p - f); if (d < bd) { bd = d; best = p; } }
  return bd <= range ? best : f;
}
const wantSnap = (doc, a, ctx) => (a.snap === undefined ? ctx.actor === 'user' && doc.settings.snap : a.snap === true);

/** Ripple helper: shift every clip on a track that starts at/after `from` by `delta` frames. */
function shiftAfter(doc, trackId, from, delta, skipId, ctx) {
  const moved = doc.clips.filter((c) => c.trackId === trackId && c.id !== skipId && c.start >= from);
  for (const c of moved) guard(doc, c, ctx);
  for (const c of moved) { c.start += delta; ctx.touched.add(c.id); }
  return moved.length;
}

const clipFromArgs = (doc, a) => {
  const type = oneOf(a.type, M.CLIP_TYPES, 'type');
  const track = M.needTrack(doc, a.trackId);
  if (!M.TRACK_ACCEPTS[track.kind].includes(type)) {
    throw new DocError('bad_args', `A ${type} clip cannot go on ${track.name} (a ${track.kind} track). ${track.kind} tracks hold: ${M.TRACK_ACCEPTS[track.kind].join(', ')}.`);
  }
  let asset = null;
  if (a.assetId !== undefined && a.assetId !== '') {
    asset = doc.assets[a.assetId];
    if (!asset) throw new DocError('not_found', `No asset "${a.assetId}". Register it first.`, 404);
  } else if (['footage', 'image', 'audio', 'voice', 'sfx', 'music'].includes(type)) {
    throw new DocError('bad_args', `A ${type} clip needs an assetId`);
  }
  if (asset) {
    const ok = { footage: ['video'], image: ['image'], audio: ['audio'], voice: ['audio'], sfx: ['audio'], music: ['audio'] }[type];
    if (ok && !ok.includes(asset.kind)) throw new DocError('bad_args', `A ${type} clip needs a ${ok.join('/')} asset, but ${asset.id} is ${asset.kind}`);
  }
  const speed = a.speed === undefined ? 1 : num(a.speed, 'speed', 0.1, 16);
  const inFrame = a.in === undefined ? 0 : frame(a.in, 'in');
  let duration;
  if (a.duration !== undefined) duration = frame(a.duration, 'duration', { min: 1 });
  else if (asset && asset.durationFrames && M.SOURCE_TYPES.includes(type)) duration = Math.max(1, Math.round((asset.durationFrames - inFrame) / speed));
  else throw new DocError('bad_args', 'duration is required (the asset length is not known)');
  if (asset && asset.durationFrames && M.SOURCE_TYPES.includes(type) && inFrame + duration * speed > asset.durationFrames + 0.5) {
    throw new DocError('bad_args', `That would run past the end of ${asset.id} (${asset.durationFrames} frames)`);
  }
  const scene = a.scene === undefined || a.scene === '' ? '' : String(a.scene);
  if (scene && !/^[A-Za-z0-9_-]{1,80}$/.test(scene)) throw new DocError('bad_args', 'scene must be a composition id (letters, digits, - and _)');
  if (type === 'scene' && !scene) throw new DocError('bad_args', 'A scene clip needs scene (the composition id)');
  let bindId = a.bindId === undefined || a.bindId === '' ? '' : String(a.bindId);
  if (bindId === '$prev') {
    const last = doc.clips[doc.clips.length - 1];
    bindId = last ? last.id : '';
  }
  if (bindId && !/^[A-Za-z0-9_-]{1,60}$/.test(bindId)) throw new DocError('bad_args', 'bindId must be a clip id');
  return {
    type, trackId: track.id, name: str(a.name, 'name', 80), duration, in: inFrame, speed,
    assetId: asset ? asset.id : '', volume: a.volume === undefined ? 1 : num(a.volume, 'volume', 0, 4),
    text: str(a.text, 'text', M.LIMITS.text), scene, bindId, transition: null, props: M.cleanProps(a.props),
  };
};

const COMMANDS = {
  /* ---------- settings ---------- */
  set_settings(doc, a, ctx) {
    needArgs(a);
    const s = doc.settings, ch = [];
    for (const k of ['ripple', 'snap', 'autoLock']) if (a[k] !== undefined) { s[k] = bool(a[k], k); ch.push(`${k} ${s[k] ? 'on' : 'off'}`); }
    if (a.snapFrames !== undefined) { s.snapFrames = frame(a.snapFrames, 'snapFrames', { max: 60 }); ch.push(`snap range ${s.snapFrames} frames`); }
    if (!ch.length) throw new DocError('bad_args', 'Nothing to change (use ripple, snap, snapFrames or autoLock)');
    return { summary: `changed editor settings: ${ch.join(', ')}`, result: { settings: { ...s } } };
  },

  /* ---------- tracks ---------- */
  add_track(doc, a) {
    needArgs(a);
    const kind = oneOf(a.kind, M.TRACK_KINDS, 'kind');
    if (doc.tracks.length >= M.LIMITS.tracks) throw new DocError('limit', `At most ${M.LIMITS.tracks} tracks`);
    const same = doc.tracks.filter((t) => t.kind === kind).length + 1;
    const t = { id: M.nextId(doc, 't'), kind, name: str(a.name, 'name', 40) || `${kind[0].toUpperCase()}${kind.slice(1)} ${same}`, muted: false };
    let idx = doc.tracks.length;
    if (a.index !== undefined) idx = frame(a.index, 'index', { max: doc.tracks.length });
    doc.tracks.splice(idx, 0, t);
    return { summary: `added ${kind} track ${t.id} ("${t.name}")`, result: { trackId: t.id } };
  },
  remove_track(doc, a, ctx) {
    needArgs(a);
    const t = M.needTrack(doc, a.trackId);
    const clips = doc.clips.filter((c) => c.trackId === t.id);
    if (clips.length && a.force !== true) throw new DocError('not_empty', `${t.name} still has ${plural(clips.length, 'clip')}. Delete them first, or pass force: true.`);
    for (const c of clips) guard(doc, c, ctx);
    if (doc.tracks.filter((x) => x.kind === t.kind).length === 1 && a.force !== true) throw new DocError('bad_args', `That is the only ${t.kind} track. Add another first, or pass force: true.`);
    doc.clips = doc.clips.filter((c) => c.trackId !== t.id);
    for (const c of clips) { delete doc.locks[c.id]; ctx.removed.add(c.id); }
    doc.tracks = doc.tracks.filter((x) => x.id !== t.id);
    return { summary: `removed track ${t.id} ("${t.name}")${clips.length ? ` and its ${plural(clips.length, 'clip')}` : ''}`, result: {} };
  },
  set_track(doc, a) {
    needArgs(a);
    const t = M.needTrack(doc, a.trackId);
    const ch = [];
    if (a.name !== undefined) { const n = str(a.name, 'name', 40, { required: true }); t.name = n; ch.push(`renamed to "${n}"`); }
    if (a.muted !== undefined) { t.muted = bool(a.muted, 'muted'); ch.push(t.muted ? 'muted' : 'unmuted'); }
    if (!ch.length) throw new DocError('bad_args', 'Nothing to change (use name or muted)');
    return { summary: `changed track ${t.id}: ${ch.join(', ')}`, result: {} };
  },

  /* ---------- assets (Phase 2 fills these in from real imports) ---------- */
  register_asset(doc, a) {
    needArgs(a);
    const kind = oneOf(a.kind, M.ASSET_KINDS, 'kind');
    const id = a.id === undefined ? M.nextId(doc, 'a') : String(a.id);
    if (!/^[A-Za-z0-9_-]{1,60}$/.test(id)) throw new DocError('bad_args', 'id may only use letters, digits, - and _');
    if (doc.assets[id]) throw new DocError('conflict', `Asset ${id} already exists`, 409);
    const d = a.durationFrames === undefined ? null : frame(a.durationFrames, 'durationFrames', { min: 1 });
    doc.assets[id] = { id, kind, name: str(a.name, 'name', 120) || id, durationFrames: d, path: str(a.path, 'path', 300) };
    if (a.info !== undefined) {
      const info = M.cleanInfo(a.info);
      if (!info) throw new DocError('bad_args', 'info must be an object with fps, width, height, seconds, hasAudio or hasVideo');
      doc.assets[id].info = info;
    }
    return { summary: `registered ${kind} asset ${id} (\"${doc.assets[id].name}\")`, result: { assetId: id } };
  },
  update_asset(doc, a) {
    needArgs(a);
    const as = typeof a.id === 'string' ? doc.assets[a.id] : null;
    if (!as) throw new DocError('not_found', `No asset \"${a.id}\"`, 404);
    const ch = [];
    if (a.name !== undefined) { as.name = str(a.name, 'name', 120, { required: true }); ch.push('renamed'); }
    if (a.path !== undefined) { as.path = str(a.path, 'path', 300); ch.push('relinked'); }
    if (!ch.length) throw new DocError('bad_args', 'Nothing to change (use name or path)');
    return { summary: `${ch.join(' and ')} asset ${as.id} (\"${as.name}\")`, result: {} };
  },
  remove_asset(doc, a) {
    needArgs(a);
    const as = typeof a.id === 'string' ? doc.assets[a.id] : null;
    if (!as) throw new DocError('not_found', `No asset \"${a.id}\"`, 404);
    const used = doc.clips.filter((c) => c.assetId === as.id);
    if (used.length) throw new DocError('in_use', `Asset ${as.id} is used by ${plural(used.length, 'clip')} (${used.slice(0, 5).map((c) => c.id).join(', ')}). Delete those clips first.`, 409);
    delete doc.assets[as.id];
    return { summary: `removed asset ${as.id} (\"${as.name}\") from the timeline`, result: {} };
  },

  /* ---------- clips ---------- */
  add_clip(doc, a, ctx) {
    needArgs(a);
    if (doc.clips.length >= M.LIMITS.clips) throw new DocError('limit', `At most ${M.LIMITS.clips} clips`);
    const base = clipFromArgs(doc, a);
    let start = frame(a.start, 'start');
    if (wantSnap(doc, a, ctx)) start = snapFrame(doc, start, null, ctx.playhead);
    const clip = { id: M.nextId(doc, 'c'), start, ...base };
    M.checkOverlap(doc, clip);
    doc.clips.push(clip);
    ctx.touched.add(clip.id);
    return { summary: `added ${clip.type} clip ${clip.id}${clip.name ? ` ("${clip.name}")` : ''} at ${fmtT(clip.start, ctx.fps)} for ${plural(clip.duration, 'frame')}`, result: { clipId: clip.id, start: clip.start } };
  },

  move(doc, a, ctx) {
    needArgs(a);
    const c = editClip(doc, a.clipId, ctx);
    if (a.start === undefined && a.trackId === undefined) throw new DocError('bad_args', 'Give start and/or trackId');
    const was = { start: c.start, trackId: c.trackId };
    if (a.trackId !== undefined) {
      const t = M.needTrack(doc, a.trackId);
      if (!M.TRACK_ACCEPTS[t.kind].includes(c.type)) throw new DocError('bad_args', `A ${c.type} clip cannot go on ${t.name} (a ${t.kind} track)`);
      c.trackId = t.id;
    }
    if (a.start !== undefined) {
      let s = frame(a.start, 'start');
      if (wantSnap(doc, a, ctx)) {
        const a1 = snapFrame(doc, s, c.id, ctx.playhead), a2 = snapFrame(doc, s + c.duration, c.id, ctx.playhead) - c.duration;
        // prefer whichever edge snapped (the closer one)
        s = a1 !== s ? a1 : a2 >= 0 ? a2 : s;
      }
      c.start = s;
    }
    try { M.checkOverlap(doc, c); } catch (e) { c.start = was.start; c.trackId = was.trackId; throw e; }
    // Keep bound caption clips aligned when a voice clip moves
    const delta = c.start - was.start;
    if (delta !== 0 && a.unbind !== true) {
      for (const b of doc.clips) {
        if (b.bindId !== c.id) continue;
        if (ctx.actor === 'agent' && !ctx.viaProposal && doc.locks[b.id] !== undefined) continue;
        const prevB = b.start;
        b.start = Math.max(0, b.start + delta);
        try { M.checkOverlap(doc, b); ctx.touched.add(b.id); } catch { b.start = prevB; }
      }
    }
    const bits = [];
    if (c.start !== was.start) bits.push(`from ${fmtT(was.start, ctx.fps)} to ${fmtT(c.start, ctx.fps)}`);
    if (c.trackId !== was.trackId) bits.push(`to track ${c.trackId}`);
    return { summary: `moved ${label(c)} ${bits.join(' ') || '(no change)'}`, result: { start: c.start, trackId: c.trackId } };
  },

  trim(doc, a, ctx) {
    needArgs(a);
    const c = editClip(doc, a.clipId, ctx);
    const edge = oneOf(a.edge, ['start', 'end'], 'edge');
    const by = frame(a.by, 'by', { min: -M.LIMITS.frame });
    if (by === 0) throw new DocError('bad_args', 'by must not be 0');
    const ripple = a.ripple === undefined ? false : bool(a.ripple, 'ripple');
    const asset = c.assetId ? doc.assets[c.assetId] : null;
    const limited = asset && asset.durationFrames && M.SOURCE_TYPES.includes(c.type);
    const old = { start: c.start, duration: c.duration, in: c.in };
    if (edge === 'start') {
      // positive = shorten from the left, negative = extend to the left
      if (c.duration - by < 1) throw new DocError('bad_args', `That would remove the whole clip (it is ${plural(c.duration, 'frame')} long). Use delete.`);
      const newIn = c.in + Math.round(by * c.speed);
      if (M.SOURCE_TYPES.includes(c.type) && newIn < 0) throw new DocError('bad_args', 'The clip already starts at the beginning of its source, so it cannot be extended to the left');
      if (c.start + by < 0) throw new DocError('bad_args', 'That would move the clip before frame 0');
      c.start += by; c.duration -= by; if (M.SOURCE_TYPES.includes(c.type)) c.in = newIn;
    } else {
      if (c.duration + by < 1) throw new DocError('bad_args', `That would remove the whole clip (it is ${plural(c.duration, 'frame')} long). Use delete.`);
      if (limited && c.in + (c.duration + by) * c.speed > asset.durationFrames + 0.5) throw new DocError('bad_args', `The source (${asset.id}) ends at frame ${asset.durationFrames}, so the clip cannot be extended that far`);
      c.duration += by;
    }
    if (c.transition) c.transition.frames = Math.min(c.transition.frames, c.duration);
    try {
      if (ripple) {
        // ripple: the clip keeps its left edge and every later clip on the track follows the change in length
        if (edge === 'start') c.start = old.start;
        shiftAfter(doc, c.trackId, old.start + old.duration, c.duration - old.duration, c.id, ctx);
      }
      M.checkOverlap(doc, c);
    } catch (e) { Object.assign(c, old); throw e; }
    // Keep bound caption clips aligned when a voice clip is trimmed
    if (a.unbind !== true) {
      for (const b of doc.clips) {
        if (b.bindId !== c.id) continue;
        if (ctx.actor === 'agent' && !ctx.viaProposal && doc.locks[b.id] !== undefined) continue;
        const prevB = { start: b.start, duration: b.duration };
        b.start = c.start; b.duration = c.duration;
        try { M.checkOverlap(doc, b); ctx.touched.add(b.id); } catch { Object.assign(b, prevB); }
      }
    }
    // `by` is how far the edge moves along the timeline (positive = to the right)
    const shorter = edge === 'start' ? by > 0 : by < 0;
    const verb = shorter ? 'trimmed' : 'extended';
    const how = `the ${edge} of ${label(c)} by ${plural(Math.abs(by), 'frame')}`;
    return { summary: `${verb} ${how}`, result: { start: c.start, duration: c.duration, in: c.in } };
  },

  split(doc, a, ctx) {
    needArgs(a);
    const c = editClip(doc, a.clipId, ctx);
    const at = frame(a.at, 'at');
    if (at <= c.start || at >= M.clipEnd(c)) throw new DocError('bad_args', `at must be inside the clip (after frame ${c.start}, before frame ${M.clipEnd(c)})`);
    if (doc.clips.length >= M.LIMITS.clips) throw new DocError('limit', `At most ${M.LIMITS.clips} clips`);
    const right = { ...c, id: M.nextId(doc, 'c'), props: { ...c.props }, transition: null, start: at, duration: M.clipEnd(c) - at };
    if (M.SOURCE_TYPES.includes(c.type)) right.in = c.in + Math.round((at - c.start) * c.speed);
    c.duration = at - c.start;
    if (c.transition) c.transition.frames = Math.min(c.transition.frames, c.duration);
    doc.clips.push(right);
    if (doc.locks[c.id] !== undefined) doc.locks[right.id] = doc.locks[c.id];
    ctx.touched.add(right.id);
    // Split any bound caption clip at the same frame, dividing text proportionally by word count
    for (const b of [...doc.clips]) {
      if (b.bindId !== c.id || at <= b.start || at >= M.clipEnd(b)) continue;
      if (ctx.actor === 'agent' && !ctx.viaProposal && doc.locks[b.id] !== undefined) continue;
      if (doc.clips.length >= M.LIMITS.clips) break;
      const frac = (at - b.start) / b.duration;
      const words = (b.text || '').trim().split(/\s+/).filter(Boolean);
      let leftText = b.text, rightText = b.text;
      if (words.length >= 2) {
        const cut = Math.max(1, Math.min(words.length - 1, Math.round(words.length * frac)));
        leftText = words.slice(0, cut).join(' ');
        rightText = words.slice(cut).join(' ');
      }
      const rb = { ...b, id: M.nextId(doc, 'c'), props: { ...b.props }, transition: null, start: at, duration: M.clipEnd(b) - at, text: rightText, bindId: right.id };
      b.duration = at - b.start; b.text = leftText;
      if (b.transition) b.transition.frames = Math.min(b.transition.frames, b.duration);
      doc.clips.push(rb);
      if (doc.locks[b.id] !== undefined) doc.locks[rb.id] = doc.locks[b.id];
      ctx.touched.add(b.id); ctx.touched.add(rb.id);
    }
    return { summary: `split ${label(c)} at ${fmtT(at, ctx.fps)} (new clip ${right.id})`, result: { leftId: c.id, rightId: right.id } };
  },

  delete(doc, a, ctx) {
    needArgs(a);
    const ripple = a.ripple === undefined ? doc.settings.ripple : bool(a.ripple, 'ripple');
    return removeClip(doc, a, ctx, ripple);
  },
  ripple_delete(doc, a, ctx) { needArgs(a); return removeClip(doc, a, ctx, true); },

  set_speed(doc, a, ctx) {
    needArgs(a);
    const c = editClip(doc, a.clipId, ctx);
    if (!['footage', 'audio', 'voice', 'sfx', 'music', 'scene', 'overlay', 'image'].includes(c.type)) throw new DocError('bad_args', `Speed does not apply to a ${c.type} clip`);
    const speed = num(a.speed, 'speed', 0.1, 16);
    const old = { speed: c.speed, duration: c.duration };
    c.duration = Math.max(1, Math.round((c.duration * c.speed) / speed));
    c.speed = speed;
    if (c.transition) c.transition.frames = Math.min(c.transition.frames, c.duration);
    try { M.checkOverlap(doc, c); } catch (e) { Object.assign(c, old); throw e; }
    return { summary: `set ${label(c)} to ${speed}x speed (now ${plural(c.duration, 'frame')} long)`, result: { speed, duration: c.duration } };
  },

  set_clip(doc, a, ctx) {
    needArgs(a);
    const c = editClip(doc, a.clipId, ctx);
    const ch = [];
    if (a.name !== undefined) { c.name = str(a.name, 'name', 80); ch.push('name'); }
    if (a.text !== undefined) { c.text = str(a.text, 'text', M.LIMITS.text); ch.push('text'); }
    if (a.volume !== undefined) { c.volume = num(a.volume, 'volume', 0, 4); ch.push(`volume ${c.volume}`); }
    if (a.scene !== undefined) {
      if (c.type !== 'scene') throw new DocError('bad_args', 'scene only applies to scene clips');
      if (!/^[A-Za-z0-9_-]{1,80}$/.test(String(a.scene))) throw new DocError('bad_args', 'scene must be a composition id');
      c.scene = String(a.scene); ch.push('scene');
    }
    if (a.bindId !== undefined) {
      const bid = a.bindId === null || a.bindId === '' ? '' : String(a.bindId);
      if (bid && !/^[A-Za-z0-9_-]{1,60}$/.test(bid)) throw new DocError('bad_args', 'bindId must be a clip id');
      c.bindId = bid; ch.push(bid ? `bound to ${bid}` : 'unbound');
    }
    if (a.props !== undefined) { Object.assign(c.props, M.cleanProps(a.props)); ch.push(Object.keys(a.props).join('/')); }
    if (!ch.length) throw new DocError('bad_args', 'Nothing to change (use name, text, volume, scene, bindId or props)');
    return { summary: `changed ${ch.join(', ')} on ${label(c)}`, result: {} };
  },

  set_transition(doc, a, ctx) {
    needArgs(a);
    const c = editClip(doc, a.clipId, ctx);
    const type = oneOf(a.type, M.TRANSITIONS, 'type');
    if (type === 'none') { c.transition = null; return { summary: `removed the transition on ${label(c)}`, result: {} }; }
    const frames = a.frames === undefined ? Math.min(15, c.duration) : frame(a.frames, 'frames', { min: 1, max: c.duration });
    c.transition = { type, frames };
    return { summary: `set a ${frames}-frame ${type} transition into ${label(c)}`, result: {} };
  },

  lock(doc, a, ctx) {
    needArgs(a);
    const c = M.needClip(doc, a.clipId);
    if (ctx.actor !== 'user') throw new DocError('forbidden', 'Only the user can lock or unlock clips', 403);
    doc.locks[c.id] = doc.rev + 1;
    return { summary: `locked ${label(c)} against agent edits`, result: {} };
  },
  unlock(doc, a, ctx) {
    needArgs(a);
    const c = M.needClip(doc, a.clipId);
    if (ctx.actor !== 'user') throw new DocError('forbidden', 'Only the user can lock or unlock clips', 403);
    if (doc.locks[c.id] === undefined) throw new DocError('bad_args', `${label(c)} is not locked`);
    delete doc.locks[c.id];
    return { summary: `released the lock on ${label(c)}`, result: {} };
  },

  /* ---------- markers and comments ---------- */
  add_marker(doc, a, ctx) {
    needArgs(a);
    if (doc.markers.length >= M.LIMITS.markers) throw new DocError('limit', 'Too many markers');
    const m = { id: M.nextId(doc, 'm'), frame: frame(a.frame, 'frame'), label: str(a.label, 'label', 80), color: str(a.color, 'color', 20) };
    doc.markers.push(m);
    return { summary: `added marker ${m.id}${m.label ? ` ("${m.label}")` : ''} at ${fmtT(m.frame, ctx.fps)}`, result: { markerId: m.id } };
  },
  move_marker(doc, a, ctx) {
    needArgs(a);
    const m = doc.markers.find((x) => x.id === a.markerId);
    if (!m) throw new DocError('not_found', `No marker "${a.markerId}"`, 404);
    const was = m.frame; m.frame = frame(a.frame, 'frame');
    return { summary: `moved marker ${m.id} from ${fmtT(was, ctx.fps)} to ${fmtT(m.frame, ctx.fps)}`, result: {} };
  },
  remove_marker(doc, a, ctx) {
    needArgs(a);
    const m = doc.markers.find((x) => x.id === a.markerId);
    if (!m) throw new DocError('not_found', `No marker "${a.markerId}"`, 404);
    doc.markers = doc.markers.filter((x) => x !== m);
    return { summary: `removed marker ${m.id}${m.label ? ` ("${m.label}")` : ''} at ${fmtT(m.frame, ctx.fps)}`, result: {} };
  },
  add_comment(doc, a, ctx) {
    needArgs(a);
    if (doc.comments.length >= M.LIMITS.comments) throw new DocError('limit', 'Too many comments');
    const text = str(a.text, 'text', M.LIMITS.text, { required: true });
    const m = { id: M.nextId(doc, 'k'), frame: frame(a.frame, 'frame'), text, author: ctx.actor, resolved: false };
    doc.comments.push(m);
    return { summary: `left comment ${m.id} at ${fmtT(m.frame, ctx.fps)}: "${text.slice(0, 60)}${text.length > 60 ? '...' : ''}"`, result: { commentId: m.id } };
  },
  resolve_comment(doc, a) {
    needArgs(a);
    const m = doc.comments.find((x) => x.id === a.commentId);
    if (!m) throw new DocError('not_found', `No comment "${a.commentId}"`, 404);
    m.resolved = a.resolved === undefined ? true : bool(a.resolved, 'resolved');
    return { summary: `${m.resolved ? 'resolved' : 'reopened'} comment ${m.id}`, result: {} };
  },
  remove_comment(doc, a) {
    needArgs(a);
    const m = doc.comments.find((x) => x.id === a.commentId);
    if (!m) throw new DocError('not_found', `No comment "${a.commentId}"`, 404);
    doc.comments = doc.comments.filter((x) => x !== m);
    return { summary: `removed comment ${m.id}`, result: {} };
  },
};

function removeClip(doc, a, ctx, ripple) {
  const c = editClip(doc, a.clipId, ctx);
  const track = c.trackId, end = M.clipEnd(c), dur = c.duration;
  let moved = 0;
  if (ripple) moved = shiftAfter(doc, track, end, -dur, c.id, ctx);
  const bound = a.keepBound === true ? [] : doc.clips.filter((b) => b.bindId === c.id && !(ctx.actor === 'agent' && !ctx.viaProposal && doc.locks[b.id] !== undefined));
  const dropIds = new Set([c.id, ...bound.map((b) => b.id)]);
  doc.clips = doc.clips.filter((x) => !dropIds.has(x.id));
  for (const id of dropIds) { delete doc.locks[id]; ctx.touched.delete(id); ctx.removed.add(id); }
  return { summary: `${ripple ? 'ripple-deleted' : 'deleted'} ${label(c)}${bound.length ? ` and ${plural(bound.length, 'bound caption')}` : ''}${ripple && moved ? ` (closed the gap, moved ${plural(moved, 'later clip')})` : ''}`, result: { removed: c.id, removedBound: bound.map((b) => b.id) } };
}

const NAMES = Object.keys(COMMANDS);
module.exports = { COMMANDS, NAMES, fmtT, label, plural, snapFrame };
