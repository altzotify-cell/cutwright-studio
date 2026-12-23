'use strict';
/*
 * Phase 4: turns the timeline document into a render plan. Pure: no file access, no processes.
 * Lane A (ffmpeg): footage and image clips become cached full-frame segments.
 * Lane B (Remotion): scene clips (opaque) and overlay clips (alpha) become cached files.
 * Titles and captions are burned in with one ASS file. Audio is mixed from the original (or proxy) files.
 * Position, scale, rotation, opacity and transitions are applied at composite time, so changing them never re-renders a clip.
 */
const crypto = require('crypto');

const sha = (o) => crypto.createHash('sha1').update(typeof o === 'string' ? o : JSON.stringify(o)).digest('hex').slice(0, 16);
const even = (n) => Math.max(2, Math.round(n / 2) * 2);
const SEG_VERSION = 2, SCENE_VERSION = 1;

function dims(projW, projH, draft) {
  if (!draft) return { width: even(projW), height: even(projH) };
  const h = Math.min(720, projH);
  return { width: even((projW * h) / projH), height: even(h) };
}

const identity = (p) => !p || ((p.x || 0) === 0 && (p.y || 0) === 0 && (p.scale === undefined || p.scale === 1) && (p.rotation || 0) === 0 && (p.opacity === undefined || p.opacity === 1));

/* ---------------- ASS (titles, captions, draft beat numbers) ---------------- */
const assTime = (frame, fps) => {
  const cs = Math.max(0, Math.round((frame / fps) * 100));
  const h = Math.floor(cs / 360000), m = Math.floor((cs % 360000) / 6000), s = Math.floor((cs % 6000) / 100), c = cs % 100;
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(c).padStart(2, '0')}`;
};
const assText = (t) => String(t).replace(/\\/g, '＼').replace(/[{}]/g, '').replace(/\r?\n/g, '\\N');
const alphaHex = (op) => Math.round((1 - Math.min(1, Math.max(0, op))) * 255).toString(16).toUpperCase().padStart(2, '0');

function buildAss({ texts, beats, width, height, fps, k }) {
  const fsT = Math.round(96 * k), fsC = Math.round(56 * k), fsB = Math.max(14, Math.round(26 * k));
  const mx = Math.round(width * 0.1);
  const head = `[Script Info]\nScriptType: v4.00+\nPlayResX: ${width}\nPlayResY: ${height}\nWrapStyle: 0\nScaledBorderAndShadow: yes\n\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\n`
    + `Style: Title,Arial,${fsT},&H00FFFFFF,&H00FFFFFF,&H64000000,&H80000000,-1,0,0,0,100,100,0,0,1,${Math.max(1, Math.round(3 * k))},${Math.max(1, Math.round(4 * k))},5,${mx},${mx},0,1\n`
    + `Style: Caption,Arial,${fsC},&H00FFFFFF,&H00FFFFFF,&H8C000000,&H8C000000,-1,0,0,0,100,100,0,0,3,${Math.max(2, Math.round(8 * k))},0,5,${mx},${mx},0,1\n`
    + `Style: Beat,Arial,${fsB},&H0000FFFF,&H0000FFFF,&HB4000000,&HB4000000,-1,0,0,0,100,100,0,0,3,${Math.max(2, Math.round(5 * k))},0,7,${Math.round(12 * k)},0,${Math.round(10 * k)},1\n\n`
    + `[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n`;
  const lines = [];
  for (const t of texts) {
    const p = t.props || {};
    const base = t.type === 'title' ? fsT : fsC;
    const x = Math.round(width / 2 + (p.x || 0) * k), y = Math.round(height / 2 + (p.y || 0) * k);
    let tags = `\\an5\\pos(${x},${y})\\fs${Math.max(4, Math.round(base * (p.scale === undefined ? 1 : p.scale)))}`;
    if (p.rotation) tags += `\\frz${-p.rotation}`;
    if (p.opacity !== undefined && p.opacity < 1) tags += `\\alpha&H${alphaHex(p.opacity)}&`;
    const tr = t.transition;
    if (tr && (tr.type === 'fade' || tr.type === 'dissolve')) tags += `\\fad(${Math.round((tr.frames / fps) * 1000)},0)`;
    lines.push(`Dialogue: 1,${assTime(t.start, fps)},${assTime(t.start + t.duration, fps)},${t.type === 'title' ? 'Title' : 'Caption'},,0,0,0,,{${tags}}${assText(t.text || (t.type === 'title' ? 'Title' : 'Caption'))}`);
  }
  for (const b of beats) lines.push(`Dialogue: 2,${assTime(b.start, fps)},${assTime(b.start + b.duration, fps)},Beat,,0,0,0,,${assText(`${b.n}  ${(b.name || '').slice(0, 28)}`)}`);
  return head + lines.join('\n') + '\n';
}

/* ---------------- audio ---------------- */
function tempoChain(speed) {
  const out = []; let s = speed;
  while (s < 0.5) { out.push(0.5); s /= 0.5; }
  while (s > 2) { out.push(2); s /= 2; }
  if (Math.abs(s - 1) > 1e-6) out.push(s);
  return out.map((v) => `atempo=${v.toFixed(6)}`).join(',');
}

/**
 * doc: the timeline. resolveAsset(id, draft) -> { path, exists, fp, isProxy, hasAudio } | null.
 * compInfo(sceneId) -> { id, durationInFrames, hash } | null.  sharedHash: hash of the project's shared source files.
 */
/** One clear message for a missing source. A copy inside .assets/ cannot be 'relinked': it has to be imported again. */
function missingMsg(label, a) {
  const nm = a.name ? `\"${a.name}\"` : 'this file';
  return a.managed
    ? `${label}: the project's stored copy of ${nm} is missing (${a.path}). Import the file again in the Media bin, then replace the clip.`
    : `${label}: the linked file ${nm} was moved or deleted (${a.path}). Put it back, or point the asset at its new location (relink).`;
}

function buildPlan({ doc, fps, projW, projH, draft, resolveAsset, compInfo, sharedHash }) {
  const { width, height } = dims(projW, projH, draft);
  const k = height / projH;
  const warnings = [], errors = [];
  const videoTracks = doc.tracks.filter((t) => t.kind === 'video');
  const trackIndex = new Map(doc.tracks.map((t, i) => [t.id, i]));
  const kindOf = new Map(doc.tracks.map((t) => [t.id, t.kind]));
  const mutedOf = new Map(doc.tracks.map((t) => [t.id, !!t.muted]));
  const frames = doc.clips.reduce((m, c) => Math.max(m, c.start + c.duration), 0);
  const layers = [], texts = [], audio = [];
  const used = new Set();

  const ordered = [...doc.clips].sort((a, b) => trackIndex.get(a.trackId) - trackIndex.get(b.trackId) || a.start - b.start);
  for (const c of ordered) {
    const tk = kindOf.get(c.trackId);
    const label = `${c.type} ${c.id}${c.name ? ` "${c.name}"` : ''}`;
    if (tk === 'caption' || c.type === 'title' || c.type === 'caption') {
      if (c.transition && (c.transition.type === 'wipe' || c.transition.type === 'zoom' || c.transition.type === 'slide')) warnings.push(`${label}: text is drawn with a fade for the "${c.transition.type}" transition.`);
      texts.push({ id: c.id, type: c.type === 'title' ? 'title' : 'caption', start: c.start, duration: c.duration, text: c.text, props: c.props, transition: c.transition });
      continue;
    }
    if (tk === 'video') {
      if (c.type === 'footage' || c.type === 'image') {
        const a = resolveAsset(c.assetId, draft);
        if (!a) { errors.push(`${label}: the file is not in the library.`); continue; }
        if (!a.exists) { errors.push(missingMsg(label, a)); continue; }
        const cover = !!(c.props && c.props.cover >= 0.5);
        const focusX = c.props && c.props.focusX !== undefined ? c.props.focusX : 0.5;
        const fit = cover ? { cover: 1, focusX } : {};
        const spec = c.type === 'image'
          ? { v: SEG_VERSION, kind: 'img', fp: a.fp, frames: c.duration, width, height, fps, draft, ...fit }
          : { v: SEG_VERSION, kind: 'seg', fp: a.fp, inFrame: c.in, frames: c.duration, speed: c.speed, width, height, fps, draft, ...fit };
        layers.push({ clip: c, lane: 'A', kind: c.type, key: sha(spec), src: a.path, inSec: c.in / fps, speed: c.speed, frames: c.duration, rendered: c.duration, prefix: 'seg', ext: 'mp4', alpha: false, cover, focusX, label });
        if (a.hasAudio && c.type === 'footage' && !mutedOf.get(c.trackId)) audio.push({ clip: c, src: a.audioPath || a.path, inSec: c.in / fps, speed: c.speed, volume: c.volume, label });
        used.add(c.assetId);
      } else if (c.type === 'scene' || c.type === 'overlay') {
        const info = c.scene ? compInfo(c.scene) : null;
        if (!info) { errors.push(`${label}: there is no scene "${c.scene || ''}" in this project.`); continue; }
        const from = c.in || 0;
        const avail = Math.max(0, info.durationInFrames - from);
        if (avail <= 0) { errors.push(`${label}: starts at frame ${from} but scene "${info.id}" is only ${info.durationInFrames} frames long.`); continue; }
        const rendered = Math.min(c.duration, avail);
        if (rendered < c.duration) warnings.push(`${label}: the scene is ${info.durationInFrames} frames but the clip is ${c.duration}. The last frame is held for ${c.duration - rendered} frames.`);
        const alpha = c.type === 'overlay';
        const spec = { v: SCENE_VERSION, kind: alpha ? 'ovl' : 'scn', comp: info.id, compHash: info.hash, shared: sharedHash, from, rendered, projW, projH, fps };
        layers.push({ clip: c, lane: 'B', kind: c.type, key: sha(spec), comp: info.id, frameFrom: from, frameTo: from + rendered - 1, frames: c.duration, rendered, prefix: alpha ? 'ovl' : 'scn', ext: alpha ? 'mov' : 'mp4', alpha, compW: info.width || 1920, compH: info.height || 1080, label });
      }
    } else if (tk === 'audio') {
      const a = resolveAsset(c.assetId, draft);
      if (!a) { errors.push(`${label}: the file is not in the library.`); continue; }
      if (!a.exists) { errors.push(missingMsg(label, a)); continue; }
      if (!a.hasAudio) { warnings.push(`${label}: this file has no audio. Skipped.`); continue; }
      if (!mutedOf.get(c.trackId)) audio.push({ clip: c, src: a.audioPath || a.path, inSec: c.in / fps, speed: c.speed, volume: c.volume, label });
    }
  }
  if (!frames) errors.push('The timeline is empty. Add a clip first.');

  // draft only: a number on every "beat" (each footage or scene clip, in time order)
  const beats = [];
  if (draft) {
    layers.filter((l) => l.kind === 'footage' || l.kind === 'scene').sort((a, b) => a.clip.start - b.clip.start).forEach((l, i) => beats.push({ n: i + 1, start: l.clip.start, duration: l.clip.duration, name: l.clip.name }));
  }
  const ass = texts.length || beats.length ? buildAss({ texts, beats, width, height, fps, k }) : '';
  const assHash = ass ? sha(ass) : '';
  return { width, height, fps, frames, draft, k, layers, texts, audio, beats, ass, assHash, warnings, errors, usedAssets: [...used] };
}

module.exports = { buildPlan, buildAss, tempoChain, dims, identity, sha, even };
