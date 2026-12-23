'use strict';
/*
 * Export the timeline document (the real clips, not a rendered video) to Premiere Pro (xmeml .xml) and VideoPad (.vpj).
 *   POST /api/export/timeline { timeline?, premiere?: true, videopad?: true }
 * Footage and audio are referenced in place (absolute paths), cut with their in/out points.
 * Scene and overlay clips are rendered first (cached, same files as the video render) and copied to <export>/media.
 * Titles and captions: sequence markers plus captions.srt. VideoPad also gets baked files for speed-changed clips and images.
 * Written to the project's exports folder, next to the existing exports.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { resolveAssetPath } = require('./paths');

module.exports = function initExportDoc(ctx) {
  const { api, sse, HttpError, readJson, log } = ctx;
  const lib = require('../exports.js').lib;
  const { X, toPathUrl, assembleVpj, checkVpj, vpjMs, SAMPLE_RATE } = lib;
  const TR = () => ctx.timelineRender;
  const safe = (s) => String(s || 'timeline').replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'timeline';
  const srtTime = (frame, fps) => { const ms = Math.round((frame / fps) * 1000); const h = Math.floor(ms / 3600000), m = Math.floor((ms % 3600000) / 60000), s = Math.floor((ms % 60000) / 1000); return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(ms % 1000).padStart(3, '0')}`; };

  /** Everything both writers need, resolved once: sources, layer files, track numbering. */
  function gather(plan, doc, exportMedia, root) {
    const items = []; const warnings = [];
    const vTracks = doc.tracks.filter((t) => t.kind === 'video'), aTracks = doc.tracks.filter((t) => t.kind === 'audio');
    const vNo = new Map(vTracks.map((t, i) => [t.id, i + 1])), aNo = new Map(aTracks.map((t, i) => [t.id, i + 1]));
    const layerOf = new Map(plan.layers.map((l) => [l.clip.id, l]));
    const muted = new Map(doc.tracks.map((t) => [t.id, !!t.muted]));
    for (const c of [...doc.clips].sort((x, y) => x.start - y.start)) {
      const t = doc.tracks.find((x) => x.id === c.trackId);
      const asset = c.assetId ? doc.assets[c.assetId] : null;
      const it = { clip: c, track: t, name: c.name || c.type, muted: muted.get(c.trackId) };
      if (t.kind === 'video') {
        it.v = vNo.get(t.id);
        if (c.type === 'footage' || c.type === 'image') {
          it.src = asset && resolveAssetPath(root, asset.path); it.srcFrames = (asset && asset.durationFrames) || c.duration; it.hasAudio = c.type === 'footage' && !!(asset && asset.info && asset.info.hasAudio) && !t.muted;
          it.layer = layerOf.get(c.id);
        } else if (c.type === 'scene' || c.type === 'overlay') {
          const l = layerOf.get(c.id); it.layer = l; it.alpha = c.type === 'overlay'; it.generated = true;
          it.src = l && exportMedia(l); it.srcFrames = l ? l.rendered : c.duration; it.frames = l ? Math.min(c.duration, l.rendered) : c.duration;
        } else if (c.type === 'title') { it.text = c.text; it.titleLike = true; }
      } else if (t.kind === 'audio') {
        it.a = aNo.get(t.id); it.src = asset && resolveAssetPath(root, asset.path); it.srcFrames = (asset && asset.durationFrames) || c.duration; it.hasAudio = true;
      } else if (t.kind === 'caption') { it.text = c.text; it.titleLike = true; }
      if (it.src === undefined && !it.titleLike) warnings.push(`${c.type} ${c.id}: no source file. Left out.`);
      items.push(it);
    }
    return { items, nV: vTracks.length, nA: aTracks.length, vTracks, aTracks, warnings };
  }

  /* ---------------- Premiere (xmeml) ---------------- */
  function buildXml({ name, plan, doc, g }) {
    const fps = plan.fps, W = plan.width, H = plan.height, total = plan.frames;
    const rate = (p) => { const r = p.add('rate'); r.add('timebase', fps); r.add('ntsc', 'FALSE'); };
    const tcode = (p) => { const t = p.add('timecode'); rate(t); t.add('string', '00:00:00:00'); t.add('frame', 0); t.add('displayformat', 'NDF'); };
    const vchars = (p) => { const sc = p.add('samplecharacteristics'); rate(sc); sc.add('width', W); sc.add('height', H); sc.add('anamorphic', 'FALSE'); sc.add('pixelaspectratio', 'square'); sc.add('fielddominance', 'none'); };
    const param = (parent, id, nm, value, extra = {}) => { const p = parent.add('parameter'); p.add('parameterid', id); p.add('name', nm); if (extra.min !== undefined) { p.add('valuemin', extra.min); p.add('valuemax', extra.max); } if (typeof value === 'object') { const v = p.add('value'); for (const [k, x] of Object.entries(value)) v.add(k, x); } else p.add('value', value); return p; };
    const effect = (clipEl, nm, id, cat, media) => { const e = clipEl.add('filter').add('effect'); e.add('name', nm); e.add('effectid', id); e.add('effectcategory', cat); e.add('effecttype', cat); e.add('mediatype', media); return e; };

    const root = new X('xmeml', { version: '4' });
    const seq = root.add('project'); seq.add('name', name);
    const s = seq.add('children').add('sequence', null, { id: 'sequence-1' });
    s.add('uuid', crypto.randomUUID()); s.add('duration', total); rate(s); s.add('name', name);
    const media = s.add('media');
    const vEl = media.add('video'); vchars(vEl.add('format'));
    const vtr = g.vTracks.map(() => vEl.add('track'));
    const aEl = media.add('audio'); aEl.add('numOutputChannels', 2);
    const asc = aEl.add('format').add('samplecharacteristics'); asc.add('depth', 16); asc.add('samplerate', SAMPLE_RATE);
    const atrack = () => aEl.add('track', null, { currentExplodedTrackIndex: '0', totalExplodedTrackCount: '1', premiereTrackType: 'Stereo' });
    const atr = g.aTracks.map(() => atrack());
    const footLane = new Map(); // video track id -> audio track holding that track's footage sound
    const laneFor = (tid) => { if (!footLane.has(tid)) footLane.set(tid, atrack()); return footLane.get(tid); };

    const fileEl = (parent, id, src, frames, isAudio) => {
      const f = parent.add('file', null, { id }); f.add('name', path.basename(src)); f.add('pathurl', toPathUrl(src)); rate(f); f.add('duration', frames); tcode(f);
      const m = f.add('media');
      if (isAudio) { const am = m.add('audio'); const sc = am.add('samplecharacteristics'); sc.add('depth', 16); sc.add('samplerate', SAMPLE_RATE); am.add('channelcount', 2); }
      else vchars(m.add('video'));
    };
    const speedFx = (el, speed, media) => {
      if (Math.abs(speed - 1) < 1e-6) return;
      const e = effect(el, 'Time Remap', 'timeremap', 'motion', media);
      param(e, 'variablespeed', 'variablespeed', 0, { min: 0, max: 1 }); param(e, 'speed', 'speed', Math.round(speed * 10000) / 100, { min: -100000, max: 100000 }); param(e, 'reverse', 'reverse', 'FALSE'); param(e, 'frameblending', 'frameblending', 'FALSE');
    };
    let uid = 0;
    for (const it of g.items) {
      const c = it.clip;
      if (it.titleLike || !it.src) continue;
      const id = `clipitem-${++uid}`;
      if (it.v) {
        const dur = it.generated ? it.frames : c.duration;
        const srcIn = it.generated ? 0 : c.in, srcOut = it.generated ? dur : c.in + Math.round(c.duration * c.speed);
        const vc = vtr[it.v - 1].add('clipitem', null, { id });
        vc.add('masterclipid', 'master-' + id); vc.add('name', it.name); vc.add('enabled', 'TRUE'); vc.add('duration', it.srcFrames); rate(vc);
        vc.add('start', c.start); vc.add('end', c.start + dur); vc.add('in', srcIn); vc.add('out', srcOut);
        vc.add('alphatype', it.alpha ? 'straight' : 'none'); vc.add('pixelaspectratio', 'square'); vc.add('anamorphic', 'FALSE');
        fileEl(vc, 'file-' + id, it.src, it.srcFrames, false);
        const p = c.props || {};
        if (!it.generated) speedFx(vc, c.speed, 'video');
        if ((p.scale !== undefined && p.scale !== 1) || p.rotation || p.x || p.y) {
          const e = effect(vc, 'Basic Motion', 'basic', 'motion', 'video');
          param(e, 'scale', 'Scale', Math.round((p.scale === undefined ? 1 : p.scale) * 10000) / 100, { min: 0, max: 1000 });
          param(e, 'rotation', 'Rotation', p.rotation || 0, { min: -8640, max: 8640 });
          param(e, 'center', 'Center', { horiz: (p.x || 0) / W, vert: (p.y || 0) / H });
        }
        if (p.opacity !== undefined && p.opacity < 1) { const e = effect(vc, 'Opacity', 'opacity', 'motion', 'video'); param(e, 'opacity', 'opacity', Math.round(p.opacity * 100), { min: 0, max: 100 }); }
        if (it.hasAudio && !it.muted) {
          const aid = `clipitem-${++uid}`; const ac = laneFor(it.track.id).add('clipitem', null, { id: aid, premiereChannelType: 'stereo' });
          ac.add('masterclipid', 'master-' + id); ac.add('name', it.name + ' (audio)'); ac.add('enabled', 'TRUE'); ac.add('duration', it.srcFrames); rate(ac);
          ac.add('start', c.start); ac.add('end', c.start + c.duration); ac.add('in', srcIn); ac.add('out', srcOut);
          fileEl(ac, 'file-' + id, it.src, it.srcFrames, true);
          if (c.volume !== 1) { const e = effect(ac, 'Audio Levels', 'audiolevels', 'audiolevels', 'audio'); param(e, 'level', 'Level', c.volume, { min: 0, max: 100 }); }
          speedFx(ac, c.speed, 'audio');
          const st = ac.add('sourcetrack'); st.add('mediatype', 'audio'); st.add('trackindex', 1);
        }
      } else if (it.a) {
        const ac = atr[it.a - 1].add('clipitem', null, { id, premiereChannelType: 'stereo' });
        const srcIn = c.in, srcOut = c.in + Math.round(c.duration * c.speed);
        ac.add('masterclipid', 'master-' + id); ac.add('name', it.name); ac.add('enabled', it.muted ? 'FALSE' : 'TRUE'); ac.add('duration', it.srcFrames); rate(ac);
        ac.add('start', c.start); ac.add('end', c.start + c.duration); ac.add('in', srcIn); ac.add('out', srcOut);
        fileEl(ac, 'file-' + id, it.src, it.srcFrames, true);
        if (c.volume !== 1) { const e = effect(ac, 'Audio Levels', 'audiolevels', 'audiolevels', 'audio'); param(e, 'level', 'Level', c.volume, { min: 0, max: 100 }); }
        speedFx(ac, c.speed, 'audio');
        const st = ac.add('sourcetrack'); st.add('mediatype', 'audio'); st.add('trackindex', 1);
      }
    }
    for (const tr of [...vtr, ...atr, ...footLane.values()]) { tr.add('enabled', 'TRUE'); tr.add('locked', 'FALSE'); }
    tcode(s);
    for (const it of g.items.filter((x) => x.titleLike)) { const mk = s.add('marker'); mk.add('comment', String(it.text || '').slice(0, 240)); mk.add('name', `${it.clip.type} ${it.clip.id}`); mk.add('in', it.clip.start); mk.add('out', it.clip.start + it.clip.duration); }
    for (const m of doc.markers) { const mk = s.add('marker'); mk.add('comment', m.label || ''); mk.add('name', m.label || 'Marker'); mk.add('in', m.frame); mk.add('out', -1); }
    return '<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE xmeml>\n' + root.toString() + '\n';
  }

  /* ---------------- VideoPad ---------------- */
  function buildVpj({ name, plan, g, bakedOf, exportPath }) {
    const fps = plan.fps; const mediaList = []; const keyOf = new Map(); const clips = []; const warnings = [];
    const addMedia = (file, durFrames, kind, nm) => { if (!keyOf.has(file)) { keyOf.set(file, 'm' + keyOf.size); mediaList.push({ key: keyOf.get(file), path: file, dur: vpjMs(durFrames, fps), kind, name: nm || path.basename(file) }); } return keyOf.get(file); };
    // audio lanes: document audio tracks first, then one lane per video track that carries footage sound
    let nA = g.nA; const lane = new Map();
    for (const it of g.items) if (it.v && it.hasAudio && !it.muted && !bakedOf(it) && !lane.has(it.track.id)) lane.set(it.track.id, ++nA);
    for (const it of g.items) {
      const c = it.clip; if (it.titleLike || !it.src) continue;
      if (it.v) {
        const baked = bakedOf(it);
        if (baked) { const k = addMedia(baked.file, baked.frames, 'video', it.name); clips.push({ media: k, v: it.v, a: 0, offset: vpjMs(c.start, fps), in: 0, out: vpjMs(baked.frames, fps), name: it.name }); continue; }
        const withA = it.hasAudio && !it.muted;
        const k = addMedia(it.src, it.srcFrames, withA ? 'pair' : 'video', path.basename(it.src));
        const dur = it.generated ? it.frames : c.duration; const i0 = it.generated ? 0 : c.in;
        clips.push({ media: k, v: it.v, a: withA ? lane.get(it.track.id) : 0, offset: vpjMs(c.start, fps), in: vpjMs(i0, fps), out: vpjMs(i0 + dur, fps), name: it.name });
      } else if (it.a) {
        const k = addMedia(it.src, it.srcFrames, 'audio', path.basename(it.src));
        const len = c.duration; clips.push({ media: k, v: 0, a: it.a, offset: vpjMs(c.start, fps), in: vpjMs(c.in, fps), out: vpjMs(c.in + Math.round(len * c.speed), fps), name: it.name });
        if (c.speed !== 1) warnings.push(`${c.type} ${c.id}: VideoPad project plays this audio at normal speed (speed ${c.speed} is not written).`);
      }
    }
    const nV = Math.max(1, g.nV);
    const text = assembleVpj(name, vpjMs(plan.frames, fps), nV, Math.max(1, nA), mediaList, clips, exportPath);
    return { text, warnings, counts: { media: mediaList.length, clips: clips.length } };
  }

  api['POST /api/export/timeline'] = async (req) => {
    const b = await readJson(req);
    if (!ctx.PROJECT) throw new HttpError(409, 'No active project');
    const wantXml = b.premiere !== false, wantVpj = b.videopad !== false;
    if (!wantXml && !wantVpj) throw new HttpError(400, 'Tick Premiere, VideoPad, or both.');
    const root = ctx.PROJECT; const tid = b.timeline || 'main'; const tl = TR().tlDir(root, tid);
    const plan = TR().makePlan(root, false, tl, tid);
    if (plan.errors.length) throw new HttpError(422, plan.errors.slice(0, 3).join(' '));
    const store = ctx.doc.store; const doc = store.load(tl);
    const expDir = ctx.mediaDirs['/media/exports/']();
    let projName = path.basename(root); try { projName = JSON.parse(fs.readFileSync(path.join(tl, 'project.json'), 'utf8')).name || projName; } catch { /* default */ }
    const folder = `${safe(projName)}_${safe(tid)}_rev${plan.rev}`;
    const out = path.join(expDir, folder), mediaDir = path.join(out, 'media');
    return TR().runExclusive('Exporting', root, async (run) => {
      fs.rmSync(out, { recursive: true, force: true }); fs.mkdirSync(mediaDir, { recursive: true });
      // what must exist as a file: scenes and overlays always; for VideoPad also images and speed-changed footage (it cannot read our speed)
      const needBaked = (l) => wantVpj && (l.kind === 'image' || (l.kind === 'footage' && l.speed !== 1));
      const todo = plan.layers.filter((l) => l.lane === 'B' || needBaked(l));
      run.plan = plan;
      await TR().renderLayers(run, plan, todo.filter((l) => !l.cached), 0);
      run.phase = 'Writing the project files'; run.progress = 0;
      const copied = new Map();
      const exportMedia = (l) => { if (!copied.has(l.file)) { const dest = path.join(mediaDir, `${l.clip.id}_${path.basename(l.file)}`); fs.copyFileSync(l.file, dest); copied.set(l.file, dest); } return copied.get(l.file); };
      const g = gather(plan, doc, exportMedia, root);
      const warnings = [...g.warnings, ...plan.warnings];
      const files = []; const problems = [];
      for (const it of g.items) {
        const t = it.clip.transition; if (t && t.type !== 'none' && t.type !== 'cut') { warnings.push(`${it.clip.type} ${it.clip.id}: the "${t.type}" transition is not written to the project files (they have the cut only).`); }
        if (it.v && it.clip.props && it.clip.props.cover) warnings.push(`${it.clip.type} ${it.clip.id}: "fill the frame" is not written; set Scale in your editor to fill the frame.`);
      }
      if (wantXml) { fs.writeFileSync(path.join(out, 'timeline.xml'), buildXml({ name: projName, plan, doc, g })); files.push('timeline.xml'); }
      let vcounts = null;
      if (wantVpj) {
        const bakedOf = (it) => { const l = it.layer; if (!l || !(l.kind === 'image' || (l.kind === 'footage' && l.speed !== 1))) return null; return { file: exportMedia(l), frames: l.frames }; };
        const r = buildVpj({ name: projName, plan, g, bakedOf });
        fs.writeFileSync(path.join(out, 'timeline.vpj'), r.text); files.push('timeline.vpj'); warnings.push(...r.warnings); vcounts = r.counts;
        problems.push(...checkVpj(r.text));
        if (g.items.some((i) => i.clip.props && ((i.clip.props.scale !== undefined && i.clip.props.scale !== 1) || i.clip.props.rotation || i.clip.props.x || i.clip.props.y || (i.clip.props.opacity !== undefined && i.clip.props.opacity < 1)))) warnings.push('VideoPad: position, scale, rotation and opacity are not written to the .vpj (Premiere gets them).');
      }
      const caps = g.items.filter((i) => i.titleLike && i.text);
      if (caps.length) { fs.writeFileSync(path.join(out, 'captions.srt'), caps.map((c, i) => `${i + 1}\n${srtTime(c.clip.start, plan.fps)} --> ${srtTime(c.clip.start + c.clip.duration, plan.fps)}\n${String(c.text).replace(/\r?\n/g, '\n')}\n`).join('\n')); files.push('captions.srt'); }
      fs.writeFileSync(path.join(out, 'README.txt'), [
        `Cutwright Studio export of the "${tid}" timeline, revision ${plan.rev} (${plan.width}x${plan.height}, ${plan.fps} fps).`, '',
        'PREMIERE PRO:  File > Import... and pick timeline.xml. It makes one sequence with your tracks and cuts.',
        'VIDEOPAD:      File > Open Project... and pick timeline.vpj. VideoPad may say the file is "damaged": click "Try Load".', '',
        'Footage and audio are NOT copied: the projects point at the original files where they are now. Scene/overlay clips (and, for VideoPad, images and speed-changed clips) are rendered files in the media/ folder.',
        'Titles and captions are sequence markers and captions.srt (import it as a caption track).', '',
        ...(warnings.length ? ['Notes:', ...warnings.map((w) => '- ' + w), ''] : []),
      ].join('\n'));
      files.push('README.txt');
      log('export', `timeline export ${folder}: ${files.join(', ')}`, 'ok'); try { sse('exports', {}); } catch { /* ignore */ }
      return { ok: true, dir: folder, files, warnings, problems, counts: { clips: g.items.length, vpj: vcounts, sceneFiles: copied.size }, seconds: Math.round((plan.frames / plan.fps) * 10) / 10 };
    });
  };
};
