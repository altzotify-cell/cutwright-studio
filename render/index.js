'use strict';
/*
 * Phase 4: two-lane render from the timeline document. See render/plan.js for how a plan is made.
 *   GET  /api/timeline-render/plan?draft=1     what would be rendered, what is cached, time estimate, warnings
 *   POST /api/timeline-render/start {draft}    start (one at a time)
 *   GET  /api/timeline-render/status           progress of the current or last render
 *   POST /api/timeline-render/cancel
 *   POST /api/timeline-render/clear-cache
 * Output: renders/timeline/timeline_<draft|final>_rev<N>.mp4 (served under /renders/timeline/...).
 * Cache: projects/<slug>/.render-cache/<prefix>_<hash>.<ext>, keyed by what a clip's pixels depend on.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const P = require('./plan');
const { resolveAssetPath } = require('./paths');

const IS_WIN = process.platform === 'win32';
const RATES = { seg: 150, segDraft: 400, comp: 60, compDraft: 160, scene: 18, overlay: 12, sceneStartup: 7 }; // frames per second / seconds; replaced by measured values

module.exports = function initRender(ctx) {
  const { api, sse, HttpError, readJson, log } = ctx;
  const store = () => { if (!ctx.doc || !ctx.doc.store) throw new HttpError(503, 'The timeline document module is not loaded'); return ctx.doc.store; };
  const need = () => { if (!ctx.PROJECT) throw new HttpError(409, 'No active project'); return ctx.PROJECT; };
  const cacheDir = (dir) => path.join(dir, '.render-cache');
  const outDir = () => path.join(ctx.RENDERS, 'timeline');
  const statsFile = () => path.join(need(), '.render-cache', 'stats.json');
  const tlDir = (root, id) => ctx.doc.variants.resolve(root, id, HttpError);
  const clean = (s, n = 300) => String(s ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').slice(0, n);

  /* ---------- measured speeds, for the estimate ---------- */
  function readStats() { try { return JSON.parse(fs.readFileSync(statsFile(), 'utf8')); } catch { return {}; } }
  function noteRate(name, frames, seconds) {
    if (!(frames >= 10 && seconds > 0.2)) return;
    try {
      const s = readStats(); const r = frames / seconds;
      s[name] = s[name] ? Math.round((s[name] * 0.5 + r * 0.5) * 10) / 10 : Math.round(r * 10) / 10;
      fs.mkdirSync(cacheDir(need()), { recursive: true }); fs.writeFileSync(statsFile(), JSON.stringify(s));
    } catch { /* estimate only */ }
  }

  /* ---------- project facts: assets, compositions ---------- */
  const fp = (f) => { try { const st = fs.statSync(f); return `${st.size}:${Math.floor(st.mtimeMs)}`; } catch { return 'missing'; } };
  function resolveAssetFor(dir, doc) {
    return (id, draft) => {
      const a = doc.assets[id]; if (!a) return null;
      const adir = path.join(dir, '.assets', id);
      const proxy = path.join(adir, 'proxy.mp4'), aud = path.join(adir, 'audio.m4a');
      let use = resolveAssetPath(dir, a.path), audioPath = null;
      if (draft && a.kind === 'video' && fs.existsSync(proxy)) { use = proxy; audioPath = proxy; }
      if (a.kind === 'audio' && draft && fs.existsSync(aud)) { use = aud; audioPath = aud; }
      const exists = !!use && fs.existsSync(use);
      const hasAudio = a.kind === 'audio' ? !(a.info && a.info.hasAudio === false) : !!(a.info && a.info.hasAudio);
      // managed = a copy that Cutwright made inside the project (.assets/...). If that is missing the user cannot "relink" it, they must re-import.
      const managed = !!use && path.relative(adir, use).split(path.sep)[0] !== '..' && !path.isAbsolute(path.relative(adir, use));
      return { path: use, exists, fp: exists ? fp(use) : 'missing', hasAudio, audioPath, kind: a.kind, managed, name: a.name };
    };
  }
  const sanitizeId = (s) => String(s).replace(/[^A-Za-z0-9-]/g, '-');
  function scanCompositions(dir) {
    const cdir = path.join(dir, 'src', 'compositions'); const out = {};
    let files = []; try { files = fs.readdirSync(cdir).filter((f) => /\.tsx$/.test(f)); } catch { return out; }
    for (const f of files) {
      let text = ''; try { text = fs.readFileSync(path.join(cdir, f), 'utf8'); } catch { continue; }
      const raw = (/\bid:\s*['"]([A-Za-z0-9_-]{1,80})['"]/.exec(text) || [])[1] || f.replace(/\.tsx$/, '');
      const dur = Number((/\bdurationInFrames:\s*(\d+)/.exec(text) || [])[1]);
      const cw = Number((/\bwidth:\s*(\d+)/.exec(text) || [])[1]), ch = Number((/\bheight:\s*(\d+)/.exec(text) || [])[1]);
      const meta = { id: sanitizeId(raw), width: cw > 0 ? cw : 1920, height: ch > 0 ? ch : 1080, durationInFrames: Number.isInteger(dur) && dur > 0 ? dur : 90, hash: crypto.createHash('sha1').update(text).digest('hex').slice(0, 16) };
      out[sanitizeId(raw)] = meta; out[raw] = meta;
    }
    return out;
  }
  function sharedHash(dir) {
    const h = crypto.createHash('sha1');
    const walk = (d) => {
      let list = []; try { list = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
      list.sort((a, b) => a.name.localeCompare(b.name));
      for (const e of list) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) { if (e.name !== 'compositions') walk(p); }
        else if (/\.(tsx?|css|json)$/.test(e.name) && !/registry\.generated\.ts$/.test(e.name)) { h.update(path.relative(dir, p)); try { h.update(fs.readFileSync(p)); } catch { /* skip */ } }
      }
    };
    walk(path.join(dir, 'src'));
    return h.digest('hex').slice(0, 16);
  }

  /** root = the project folder (media, scenes, cache); tl = the folder of the timeline to render (the same, or a version). */
  function makePlan(root, draft, tl = root, tlId = 'main') {
    const dir = root;
    const doc = store().load(tl); const fps = store().fpsOf(tl);
    let proj = {}; try { proj = JSON.parse(fs.readFileSync(path.join(tl, 'project.json'), 'utf8')); } catch { /* defaults */ }
    const comps = scanCompositions(dir);
    const plan = P.buildPlan({ doc, fps, projW: proj.width || 1920, projH: proj.height || 1080, draft, resolveAsset: resolveAssetFor(dir, doc), compInfo: (id) => comps[id] || comps[sanitizeId(id)] || null, sharedHash: sharedHash(dir) });
    plan.rev = doc.rev; plan.projectName = proj.name || ''; plan.timeline = tlId;
    const cd = cacheDir(dir);
    for (const l of plan.layers) { l.file = path.join(cd, `${l.prefix}_${l.key}.${l.ext}`); l.cached = fs.existsSync(l.file); }
    return plan;
  }

  function estimate(plan) {
    const st = readStats(); const draft = plan.draft;
    const rate = (n, d) => st[n] || d;
    let sec = 0, todo = 0, hit = 0, laneB = 0;
    for (const l of plan.layers) {
      if (l.cached) { hit++; continue; }
      todo++;
      if (l.lane === 'A') sec += l.frames / rate(draft ? 'segDraft' : 'seg', draft ? RATES.segDraft : RATES.seg);
      else { laneB++; sec += RATES.sceneStartup + l.rendered / rate(l.alpha ? 'overlay' : 'scene', l.alpha ? RATES.overlay : RATES.scene); }
    }
    sec += plan.frames / rate(draft ? 'compDraft' : 'comp', draft ? RATES.compDraft : RATES.comp) + 1;
    return { seconds: Math.round(sec), toRender: todo, cached: hit, laneB, basis: Object.keys(st).length ? 'measured on this PC' : 'default guess (improves after the first render)' };
  }

  const outName = (plan) => `timeline_${plan.timeline && plan.timeline !== 'main' ? plan.timeline + '_' : ''}${plan.draft ? 'draft' : 'final'}_rev${plan.rev}.mp4`;
  const summary = (plan) => ({ timeline: plan.timeline,
    draft: plan.draft, width: plan.width, height: plan.height, fps: plan.fps, frames: plan.frames, seconds: Math.round((plan.frames / plan.fps) * 10) / 10, rev: plan.rev,
    laneA: plan.layers.filter((l) => l.lane === 'A').length, laneB: plan.layers.filter((l) => l.lane === 'B').length, texts: plan.texts.length, audio: plan.audio.length, beats: plan.beats.length,
    estimate: estimate(plan), warnings: plan.warnings, errors: plan.errors, output: outName(plan),
    clips: plan.layers.map((l) => ({ clipId: l.clip.id, lane: l.lane, kind: l.kind, cached: l.cached, frames: l.frames })),
  });

  /* ---------- running processes ---------- */
  let current = null; let last = null;
  const publish = () => { try { sse('timeline-render', status()); } catch { /* ignore */ } };
  function status() {
    const c = current || last; if (!c) return { state: 'idle' };
    return { state: current ? 'running' : c.state, draft: c.draft, rev: c.rev, phase: c.phase, step: c.step, steps: c.steps, progress: c.progress, startedAt: c.startedAt, finishedAt: c.finishedAt, file: c.file, url: c.file ? `/renders/timeline/${c.file}` : null, error: c.error || '', summary: c.summary, timings: c.timings, checks: c.checks };
  }
  // the most informative lines of a failed process: error lines first (never stack frames), else the last three
  const why = (tail) => { const e = tail.filter((l) => /error|ENOTFOUND|cannot|could not|not found|unable|denied/i.test(l) && !/^\s*at /.test(l)); return (e.length ? e.slice(-2) : tail.slice(-3)).join(' ').slice(0, 400); };
  function proc(cmd, args, o = {}) {
    return new Promise((resolve, reject) => {
      const tracker = o.track === undefined ? current : o.track;
      const p = o.shell ? spawn(cmd, { shell: true, cwd: o.cwd, windowsHide: true, detached: !IS_WIN, env: { ...process.env, FORCE_COLOR: '0', NO_COLOR: '1', BROWSER: 'none' } }) : spawn(cmd, args, { cwd: o.cwd, windowsHide: true });
      if (tracker && tracker.procs) tracker.procs.add(p);
      let tail = [];
      const feed = (b) => { for (const raw of b.toString().split(/\r\n|\n|\r/)) { const line = raw.trimEnd(); if (!line) continue; tail.push(line); if (tail.length > 40) tail.shift(); if (o.onLine) o.onLine(line); } };
      p.stdout && p.stdout.on('data', feed); p.stderr && p.stderr.on('data', feed);
      p.on('error', reject);
      p.on('close', (code) => { if (tracker && tracker.procs) tracker.procs.delete(p); if (tracker && tracker.cancelled) return reject(new Error('Cancelled.')); code === 0 ? resolve(tail) : reject(new Error(`${o.label || 'A step'} failed: ${why(tail)}`)); });
    });
  }
  const ffbin = () => { const b = ctx.media.findBin('ffmpeg'); if (!b) throw new Error('ffmpeg was not found. Run the Doctor.'); return b; };
  const ffmpeg = (args, o = {}) => proc(ffbin(), ['-hide_banner', '-nostdin', '-y', '-loglevel', 'error', ...args], { label: 'ffmpeg', ...o });
  const ffprobeBin = () => ctx.media.findBin('ffprobe');
  const num = (v) => String(Math.round(v * 1e6) / 1e6);

  /* ---------- Lane A: one cached segment per footage/image clip ---------- */
  async function makeSegment(l, plan) {
    const tmp = l.file.replace(/\.mp4$/, '.partial.mp4');
    const fitF = l.cover
      ? `scale=${plan.width}:${plan.height}:force_original_aspect_ratio=increase:flags=bicubic,crop=${plan.width}:${plan.height}:(iw-${plan.width})*${num(l.focusX)}:(ih-${plan.height})*0.5`
      : `scale=${plan.width}:${plan.height}:force_original_aspect_ratio=decrease:flags=bicubic,pad=${plan.width}:${plan.height}:(ow-iw)/2:(oh-ih)/2:color=black`;
    const vf = `${l.kind === 'image' ? '' : `setpts=(PTS-STARTPTS)/${num(l.speed)},`}fps=${plan.fps},${fitF},setsar=1,tpad=stop_mode=clone:stop_duration=2,format=yuv420p`;
    const enc = plan.draft ? ['-preset', 'veryfast', '-crf', '27'] : ['-preset', 'medium', '-crf', '16'];
    const input = l.kind === 'image' ? ['-loop', '1', '-framerate', String(plan.fps), '-i', l.src] : ['-ss', num(l.inSec), '-i', l.src];
    await ffmpeg([...input, '-vf', vf, '-frames:v', String(l.frames), '-an', '-c:v', 'libx264', ...enc, '-r', String(plan.fps), '-movflags', '+faststart', tmp]);
    fs.renameSync(tmp, l.file);
  }

  /* ---------- Lane B: Remotion scene (opaque) and overlay (alpha) ---------- */
  const FRAME_RE = /^element-(\d+)\.png$/;
  const thumbFileOf = (dir, l) => path.join(cacheDir(dir), `thumb_${l.key}.${l.ext}`);
  const previewFileOf = (dir, l) => path.join(cacheDir(dir), `prv_${l.key}.${l.alpha ? 'webm' : 'mp4'}`);

  /** Lightweight browser-playable VP9+alpha WebM preview for transparent overlays. */
  async function encodeOverlayWebm(inputArgs, outWebm, track) {
    const uniq = Math.random().toString(36).slice(2, 8);
    const tmp = outWebm.replace(/\.webm$/, `.${uniq}.partial.webm`);
    try {
      await ffmpeg([
        ...inputArgs,
        '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2',
        '-c:v', 'libvpx-vp9', '-pix_fmt', 'yuva420p', '-auto-alt-ref', '0',
        '-crf', '36', '-b:v', '0', '-deadline', 'realtime', '-cpu-used', '6',
        '-an', tmp,
      ], { label: 'Overlay preview webm', track });
      if (fs.existsSync(tmp)) fs.renameSync(tmp, outWebm);
    } finally {
      try { if (fs.existsSync(tmp)) fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
    }
  }

  async function makeRemotion(l, plan, dir, onFrame, opts = {}) {
    if (!ctx.hasDeps()) throw new Error('Scene and overlay clips need the Remotion engine. Click "Install dependencies" in the main app first.');
    ctx.genRegistry();
    const browser = process.env.PASTECUT_BROWSER && !/["\r\n]/.test(process.env.PASTECUT_BROWSER) ? ` --browser-executable=${ctx.q(process.env.PASTECUT_BROWSER)}` : '';
    const gl = ctx.glFlag && ctx.glFlag(); const glArg = gl ? ` --gl=${gl}` : '';
    const scaleArg = opts.thumb ? ' --scale=0.35' : '';
    const range = `--frames=${l.frameFrom}-${l.frameTo}`;
    const onLine = (line) => { const m = /(\d+)\/(\d+)/.exec(line); if (m && /render|frame/i.test(line)) onFrame(Number(m[1]), Number(m[2])); };
    const uniq = Math.random().toString(36).slice(2, 8); // a sheet and a render may make the same file at once
    const targetFile = opts.thumb ? thumbFileOf(dir, l) : l.file;
    const tmp = targetFile.replace(/\.(mp4|mov)$/, `.${uniq}.partial.$1`);
    if (!l.alpha) {
      const enc = opts.thumb ? '--crf=28 --x264-preset=ultrafast' : '--crf=16 --x264-preset=veryfast';
      const cmd = ctx.remotionCmd(`render src/index.ts ${l.comp} ${ctx.q(path.relative(dir, tmp).replace(/\\/g, '/'))} --codec=h264 ${enc} --muted ${range}${scaleArg}${glArg}${browser} ${ctx.publicDirArg()}`);
      await proc(cmd, null, { shell: true, cwd: dir, onLine, label: `Scene ${l.comp}` });
      if (!fs.existsSync(tmp)) throw new Error(`Remotion finished but made no file for scene ${l.comp}.`);
      fs.renameSync(tmp, targetFile); return;
    }
    const seq = path.join(cacheDir(dir), `tmp_${l.key}_${uniq}`);
    fs.rmSync(seq, { recursive: true, force: true });
    try {
      const cmd = ctx.remotionCmd(`render src/index.ts ${l.comp} ${ctx.q(path.relative(dir, seq).replace(/\\/g, '/'))} --sequence --image-format=png --muted ${range}${scaleArg}${glArg}${browser} ${ctx.publicDirArg()}`);
      await proc(cmd, null, { shell: true, cwd: dir, onLine, label: `Overlay ${l.comp}` });
      const names = fs.readdirSync(seq).filter((n) => FRAME_RE.test(n));
      if (!names.length) throw new Error(`Remotion made no frames for overlay ${l.comp}.`);
      const nums = names.map((n) => Number(n.match(FRAME_RE)[1])); const lens = new Set(names.map((n) => n.match(FRAME_RE)[1].length));
      const pattern = lens.size === 1 ? `element-%0${[...lens][0]}d.png` : 'element-%d.png';
      await ffmpeg(['-framerate', String(plan.fps), '-start_number', String(Math.min(...nums)), '-i', path.join(seq, pattern), '-c:v', 'png', '-pix_fmt', 'rgba', '-an', tmp], {});
      fs.renameSync(tmp, targetFile);
      if (!opts.thumb) {
        try { await encodeOverlayWebm(['-framerate', String(plan.fps), '-start_number', String(Math.min(...nums)), '-i', path.join(seq, pattern)], previewFileOf(dir, l), current); } catch { /* preview webm is best-effort */ }
      }
    } finally { fs.rmSync(seq, { recursive: true, force: true }); }
  }

  /** Looks at the produced overlay file: it must be RGBA and (if the scene has any empty area) contain transparent pixels. */
  async function verifyAlpha(file) {
    const probe = ffprobeBin(); let pix = '';
    try { const t = await proc(probe, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=pix_fmt', '-of', 'csv=p=0', file], { label: 'ffprobe' }); pix = t[t.length - 1] || ''; } catch { return { ok: false, pix: '', transparent: false, note: 'could not read the file' }; }
    const hasA = /a/.test(pix.replace(/p\d+/, '')) && /(rgba|yuva|argb|bgra|gbra|ya)/.test(pix);
    let min = 255;
    try {
      const out = await proc(ffbin(), ['-hide_banner', '-nostdin', '-v', 'info', '-i', file, '-vf', 'alphaextract,signalstats,metadata=print:key=lavfi.signalstats.YMIN', '-frames:v', '3', '-f', 'null', '-'], { label: 'alpha check' });
      for (const l of out) { const m = /YMIN=(\d+)/.exec(l); if (m) min = Math.min(min, Number(m[1])); }
    } catch { /* leave 255 */ }
    return { ok: hasA, pix, transparent: min < 255, note: hasA ? (min < 255 ? 'transparent areas present' : 'alpha channel present, but every sampled pixel is opaque') : `no alpha channel (${pix})` };
  }

  /* ---------- composite + audio mix (one ffmpeg run) ---------- */
  function buildComposite(plan, outFile, workDir, opts = {}) {
    const { width: W, height: H, fps, k } = plan;
    const total = plan.frames / fps;
    const inputs = ['-f', 'lavfi', '-i', `color=c=black:s=${W}x${H}:r=${fps}:d=${num(total)}`];
    const fc = []; let base = '0:v'; let n = 0;
    plan.layers.forEach((l, i) => {
      inputs.push('-i', l.file);
      const idx = i + 1; const p = l.clip.props || {}; const tr = l.clip.transition;
      const start = l.clip.start / fps, end = (l.clip.start + l.clip.duration) / fps;
      const D = tr && tr.frames ? Math.min(tr.frames, l.clip.duration) / fps : 0;
      const kindT = tr ? tr.type : 'none';
      const chain = ['setpts=PTS-STARTPTS'];
      if (l.lane === 'B') {
        const same = Math.abs(l.compW / l.compH - W / H) < 0.01;
        if (same) chain.push(`scale=${W}:${H}:flags=bicubic`);
        else chain.push(...(l.alpha ? ['format=rgba'] : []), `scale=${W}:${H}:force_original_aspect_ratio=decrease:flags=bicubic`, `pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:color=${l.alpha ? 'black@0' : 'black'}`);
      }
      if (l.rendered < l.frames) chain.push(`tpad=stop_mode=clone:stop_duration=${num((l.frames - l.rendered) / fps + 0.5)}`);
      const fadeIn = D > 0 && (kindT === 'fade' || kindT === 'dissolve' || kindT === 'zoom') ? D : 0;
      const slide = D > 0 && kindT === 'slide' ? D : 0;
      const wipe = D > 0 && kindT === 'wipe' ? D : 0;
      const zoom = D > 0 && kindT === 'zoom' ? D : 0;
      const needsRgba = l.alpha || !P.identity(p) || fadeIn > 0;
      if (needsRgba) chain.push('format=rgba');
      if (p.scale !== undefined && p.scale !== 1) chain.push(`scale=iw*${num(p.scale)}:ih*${num(p.scale)}:eval=init:flags=bicubic`);
      if (zoom > 0) chain.push(`scale=w='iw*(0.4+0.6*min(1,t/${num(zoom)}))':h='ih*(0.4+0.6*min(1,t/${num(zoom)}))':eval=frame:flags=bicubic`);
      if (p.rotation) chain.push(`rotate=a=${num((p.rotation * Math.PI) / 180)}:c=none:ow='hypot(iw,ih)':oh='hypot(iw,ih)'`);
      if (p.opacity !== undefined && p.opacity < 1) chain.push(`colorchannelmixer=aa=${num(p.opacity)}`);
      if (fadeIn > 0) chain.push(`fade=t=in:st=0:d=${num(fadeIn)}:alpha=1`);
      chain.push(`setpts=PTS+${num(start)}/TB`);
      fc.push(`[${idx}:v]${chain.join(',')}[L${i}]`);
      const dx = (p.x || 0) * k, dy = (p.y || 0) * k;
      const xs = slide > 0 ? `(main_w-overlay_w)/2+${num(dx)}+main_w*max(0,1-(t-${num(start)})/${num(slide)})` : `(main_w-overlay_w)/2+${num(dx)}`;
      const ys = `(main_h-overlay_h)/2+${num(dy)}`;
      const nb = `B${++n}`;
      const ovl = (inLabel, outLabel) => `[${inLabel}][L${i}]overlay=x='${xs}':y='${ys}':eof_action=pass:repeatlast=0:format=auto:enable='between(t,${num(start)},${num(end)})'[${outLabel}]`;
      if (wipe > 0) {
        // left to right reveal: while the wipe runs, pixels left of the moving edge show the new clip, the rest the old picture
        fc.push(`[${base}]split[W${n}a][W${n}b]`);
        fc.push(ovl(`W${n}a`, `W${n}o`));
        fc.push(`[W${n}o][W${n}b]blend=all_expr='if(lt(X,W*clip((T-${num(start)})/${num(wipe)},0,1)),A,B)':enable='between(t,${num(start)},${num(start + wipe)})'[${nb}]`);
      } else fc.push(ovl(base, nb));
      base = nb;
    });
    let vlabel = base;
    if (plan.ass) { fc.push(`[${vlabel}]ass=captions.ass[VA]`); vlabel = 'VA'; }
    if (opts.stillFrame !== undefined) {
      // one frame as a picture (agent "still at frame N"): no audio, no video encode
      fc.push(`[${vlabel}]select='eq(n,${opts.stillFrame})',setpts=N/TB,format=rgb24[VOUT]`);
      return [...inputs, '-filter_complex', fc.join(';'), '-map', '[VOUT]', '-frames:v', '1', outFile];
    }
    fc.push(`[${vlabel}]format=yuv420p[VOUT]`);
    // audio
    const aStart = plan.layers.length + 1;
    inputs.push('-f', 'lavfi', '-i', `anullsrc=r=48000:cl=stereo`);
    const alabels = [`${aStart}:a`];
    const vInts = plan.voiceIntervals || [];
    plan.audio.forEach((a, j) => {
      const ai = aStart + 1 + j; inputs.push('-i', a.src);
      const clipDurSec = a.clip.duration / fps;
      const srcLen = clipDurSec * a.speed; const ms = Math.round((a.clip.start / fps) * 1000);
      const tempo = P.tempoChain(a.speed);
      const ap = a.props || {};
      const chain = [
        `atrim=start=${num(a.inSec)}:end=${num(a.inSec + srcLen)}`,
        'asetpts=PTS-STARTPTS',
      ];
      if (tempo) chain.push(tempo);
      chain.push('aresample=48000', 'aformat=channel_layouts=stereo');
      if (ap.fadeIn > 0) chain.push(`afade=t=in:st=0:d=${num(Math.min(ap.fadeIn, clipDurSec))}`);
      if (ap.fadeOut > 0) {
        const fd = Math.min(ap.fadeOut, clipDurSec);
        chain.push(`afade=t=out:st=${num(Math.max(0, clipDurSec - fd))}:d=${num(fd)}`);
      }
      chain.push(`volume=${num(a.volume)}`);
      chain.push(`adelay=${ms}|${ms}`);
      if (a.type === 'music' && (ap.duck === undefined || ap.duck >= 0.5) && vInts.length > 0) {
        const duckTo = ap.duckTo !== undefined ? ap.duckTo : 0.25;
        chain.push(`volume='${P.duckExpr(vInts, duckTo)}':eval=frame`);
      }
      fc.push(`[${ai}:a]${chain.join(',')}[A${j}]`);
      alabels.push(`A${j}`);
    });
    const norm = plan.loudnorm ? `,loudnorm=I=${plan.loudnorm.I}:TP=${plan.loudnorm.TP}:LRA=${plan.loudnorm.LRA},aresample=48000` : '';
    fc.push(`${alabels.map((x) => `[${x}]`).join('')}amix=inputs=${alabels.length}:normalize=0:duration=longest,atrim=0:${num(total)}${norm},alimiter=limit=0.97[AOUT]`);
    const enc = plan.draft ? ['-preset', 'veryfast', '-crf', '26'] : ['-preset', 'medium', '-crf', '18'];
    const args = [...inputs, '-filter_complex', fc.join(';'), '-map', '[VOUT]', '-map', '[AOUT]', '-c:v', 'libx264', ...enc, '-r', String(fps), '-frames:v', String(plan.frames), '-c:a', 'aac', '-b:a', plan.draft ? '128k' : '192k', '-movflags', '+faststart', '-progress', 'pipe:1', outFile];
    return args;
  }


  /* ---------- agent: one frame of the finished picture (still), without rendering the timeline ---------- */
  /** Frame `frame` of the timeline as a PNG. Each layer is reduced to the one frame it shows there (cached file if
   *  there is one, else straight from the source, or a Remotion still for a scene), then the normal composite is run
   *  over a window of at most one transition length, so position, scale, rotation, opacity and transitions look the
   *  same as in the real render. Draft size (720p). No audio. */
  async function stillAt(root, tlId, frame, outFile, tlFrom, opts = {}) {
    const tl = tlFrom || tlDir(root, tlId); // tlFrom: a folder holding an older revision (before/after pictures)
    const plan = makePlan(root, true, tl, tlId);
    if (plan.errors.length) throw new HttpError(422, plan.errors.slice(0, 3).join(' '));
    if (!Number.isInteger(frame) || frame < 0 || frame >= plan.frames) throw new HttpError(400, `Frame ${frame} is outside the timeline (0 to ${plan.frames - 1}).`);
    const { fps, width: W, height: H } = plan;
    const work = path.join(cacheDir(root), 'work_still_' + process.pid + '_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)); fs.rmSync(work, { recursive: true, force: true }); fs.mkdirSync(work, { recursive: true });
    const effOf = (clip) => { const tr = clip.transition; const D = tr && tr.frames ? Math.min(tr.frames, clip.duration) : 0; return Math.min(frame - clip.start, D); };
    const active = plan.layers.filter((l) => l.clip.start <= frame && frame < l.clip.start + l.clip.duration);
    const activeTexts = plan.texts.filter((t) => t.start <= frame && frame < t.start + t.duration);
    const starts = [...active.map((l) => frame - effOf(l.clip)), ...activeTexts.map((t) => frame - effOf(t)), frame];
    const base = Math.min(...starts); const total = frame - base + 1;
    const layers = []; const used = [];
    let i = 0;
    for (const l of active) {
      const f = frame - l.clip.start; const png = path.join(work, `L${i++}.png`);
      if (l.lane === 'A') {
        const fitF = l.cover
          ? `scale=${W}:${H}:force_original_aspect_ratio=increase:flags=bicubic,crop=${W}:${H}:(iw-${W})*${num(l.focusX)}:(ih-${H})*0.5`
          : `scale=${W}:${H}:force_original_aspect_ratio=decrease:flags=bicubic,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:color=black`;
        let input;
        if (l.cached) input = ['-ss', num(f / fps), '-i', l.file];
        else if (l.kind === 'image') input = ['-i', l.src];
        else input = ['-ss', num(l.inSec + (f * l.speed) / fps), '-i', l.src];
        await ffmpeg([...input, '-vf', `${fitF},setsar=1`, '-frames:v', '1', png]);
      } else {
        const g = Math.min(f, l.rendered - 1);
        const tf = opts.thumb ? thumbFileOf(root, l) : null;
        if (l.cached) await ffmpeg(['-ss', num(g / fps), '-i', l.file, '-frames:v', '1', ...(l.alpha ? ['-pix_fmt', 'rgba'] : []), png]);
        else if (tf && fs.existsSync(tf)) await ffmpeg(['-ss', num(g / fps), '-i', tf, '-frames:v', '1', ...(l.alpha ? ['-pix_fmt', 'rgba'] : []), png]);
        else {
          if (!ctx.hasDeps()) throw new HttpError(400, 'Scene and overlay stills need the Remotion engine. Click "Install dependencies" in the main app first.');
          ctx.genRegistry();
          const browser = process.env.PASTECUT_BROWSER && !/["\r\n]/.test(process.env.PASTECUT_BROWSER) ? ` --browser-executable=${ctx.q(process.env.PASTECUT_BROWSER)}` : '';
          const gl = ctx.glFlag && ctx.glFlag(); const glArg = gl ? ` --gl=${gl}` : '';
          const scaleArg = opts.thumb ? ' --scale=0.35' : '';
          const cmd = ctx.remotionCmd(`still src/index.ts ${l.comp} ${ctx.q(path.relative(root, png).replace(/\\/g, '/'))} --frame=${l.frameFrom + g} --image-format=png${scaleArg}${glArg}${browser} ${ctx.publicDirArg()}`);
          try { await proc(cmd, null, { shell: true, cwd: root, label: `Scene still ${l.comp}` }); }
          catch (e) { throw new HttpError(422, `Could not make a picture of scene "${l.comp}" at frame ${frame}: ${String(e.message).replace(/^Scene still [^:]*failed: /, '')}${/ENOTFOUND|browser|chrom/i.test(e.message) ? ' (Remotion could not get or start its browser. Run the Doctor, or render a draft once so scene frames are cached.)' : ''}`); }
          if (!fs.existsSync(png)) throw new HttpError(500, `Remotion made no still for scene ${l.comp}.`);
        }
      }
      const eff = effOf(l.clip); const ns = frame - eff - base;
      layers.push({ ...l, file: png, clip: { ...l.clip, start: ns }, rendered: 1, frames: total - ns });
      used.push({ clip: l.clip.id, type: l.clip.type, name: l.clip.name || '', lane: l.lane, from: l.cached ? 'cache' : (l.lane === 'B' ? 'remotion still' : 'source') });
    }
    const texts = activeTexts.map((t) => ({ ...t, start: frame - effOf(t) - base }));
    const ass = texts.length ? P.buildAss({ texts, beats: [], width: W, height: H, fps, k: plan.k }) : '';
    if (ass) fs.writeFileSync(path.join(work, 'captions.ass'), ass);
    const stub = { ...plan, layers, texts, audio: [], ass, frames: total };
    fs.mkdirSync(path.dirname(outFile), { recursive: true });
    const tmp = outFile.replace(/\.png$/, '.partial.png');
    await proc(ffbin(), ['-hide_banner', '-nostdin', '-y', '-loglevel', 'error', ...buildComposite(stub, tmp, work, { stillFrame: total - 1 })], { cwd: work, label: 'Still composite' });
    fs.renameSync(tmp, outFile);
    fs.rmSync(work, { recursive: true, force: true });
    return { frame, seconds: Math.round((frame / fps) * 1000) / 1000, width: W, height: H, rev: plan.rev, layers: used, texts: activeTexts.map((t) => ({ id: t.id, type: t.type, text: t.text })), warnings: plan.warnings };
  }

  /** Before several stills: if enough of them fall in one uncached scene/overlay, render that clip once into the cache,
   *  which is quicker than one browser start per frame (a still costs about as much as 30 rendered frames). */
  async function warmStills(root, tlId, frames, opts = {}) {
    if (status().state === 'running') return 0;
    const plan = makePlan(root, true, tlDir(root, tlId), tlId);
    if (plan.errors.length || !ctx.hasDeps()) return 0;
    let n = 0;
    for (const l of plan.layers) {
      const target = opts.thumb ? thumbFileOf(root, l) : l.file;
      if (l.lane !== 'B' || l.cached || fs.existsSync(l.file) || fs.existsSync(target)) continue;
      const need = frames.filter((f) => f >= l.clip.start && f < l.clip.start + l.clip.duration).length;
      if (need < 2 || l.rendered > need * 30) continue;
      fs.mkdirSync(cacheDir(root), { recursive: true });
      try {
        await makeRemotion(l, plan, root, () => {}, opts);
        // a cached file is trusted by later renders, so an overlay without alpha must not stay there
        if (l.alpha && !(await verifyAlpha(target)).ok) fs.rmSync(target, { force: true }); else n++;
      } catch { /* the stills report the real error */ }
    }
    return n;
  }

  /* ---------- the whole render ---------- */
  /** Renders the given layers (skipping cached ones) into the cache. extraSteps: steps still to come after this (for the progress bar). */
  async function renderLayers(run, plan, lanes, extraSteps = 0) {
    const dir = run.dir;
    run.steps = lanes.length + extraSteps; run.step = 0; run.timings = run.timings || {};
    for (const l of lanes) {
      if (l.cached) continue;
      if (run.cancelled) throw new Error('Cancelled.');
      run.step++; run.phase = `${l.lane === 'A' ? 'Cutting' : 'Rendering scene'} ${l.label}`; run.progress = 0; publish();
      const t0 = Date.now();
      if (l.lane === 'A') await makeSegment(l, plan);
      else {
        await makeRemotion(l, plan, dir, (d, t) => { run.progress = t ? d / t : 0; publish(); });
        if (l.alpha) { const v = await verifyAlpha(l.file); (run.checks ||= []).push({ clip: l.clip.id, comp: l.comp, ...v }); if (!v.ok) { fs.rmSync(l.file, { force: true }); throw new Error(`Overlay "${l.comp}" came out without an alpha channel (${v.note}). Make the scene's background transparent.`); } }
      }
      const secs = (Date.now() - t0) / 1000; run.timings[l.clip.id] = Math.round(secs * 10) / 10;
      if (l.lane === 'A') noteRate(plan.draft ? 'segDraft' : 'seg', l.frames, secs); else noteRate(l.alpha ? 'overlay' : 'scene', l.rendered, Math.max(0.5, secs - RATES.sceneStartup));
      l.cached = true;
    }
  }

  /* ---------- realtime timeline preview plates (background worker) ---------- */
  if (ctx.mediaDirs) ctx.mediaDirs['/media/plates/'] = () => cacheDir(need());

  let previewJob = null; // { root, tlId, key, clipId, comp, progress, procs: Set, cancelled: false }
  const previewErrors = new Map(); // key -> { message, at }

  function plateSourceFor(dir, l) {
    if (!l.alpha) {
      if (fs.existsSync(l.file)) return { url: `/media/plates/${encodeURIComponent(path.basename(l.file))}`, quality: 'full', file: l.file };
      const prv = previewFileOf(dir, l);
      if (fs.existsSync(prv)) return { url: `/media/plates/${encodeURIComponent(path.basename(prv))}`, quality: 'preview', file: prv };
      return null;
    }
    const prv = previewFileOf(dir, l);
    if (fs.existsSync(prv)) return { url: `/media/plates/${encodeURIComponent(path.basename(prv))}`, quality: fs.existsSync(l.file) ? 'full' : 'preview', file: prv };
    return null;
  }

  function previewSnapshot(root, tlId = 'main') {
    const tl = tlDir(root, tlId);
    const plan = makePlan(root, true, tl, tlId);
    const doc = store().load(tl);
    const clips = {};
    const laneB = plan.layers.filter((l) => l.lane === 'B');
    const seen = new Set();
    for (const l of laneB) {
      seen.add(l.clip.id);
      const src = plateSourceFor(root, l);
      const isActive = !!(previewJob && !previewJob.cancelled && previewJob.root === root && previewJob.tlId === tlId && previewJob.key === l.key);
      const err = previewErrors.get(l.key);
      let st = 'missing';
      if (src) st = 'ready';
      else if (isActive) st = 'rendering';
      else if (err) st = 'error';
      else if (previewJob && !previewJob.cancelled && previewJob.root === root && previewJob.tlId === tlId) st = 'queued';
      clips[l.clip.id] = {
        clipId: l.clip.id,
        comp: l.comp,
        alpha: l.alpha,
        key: l.key,
        status: st,
        url: src ? src.url : null,
        quality: src ? src.quality : null,
        frameFrom: l.frameFrom,
        rendered: l.rendered,
        duration: l.frames,
        progress: isActive ? previewJob.progress : (src ? 1 : 0),
        error: err ? err.message : '',
      };
    }
    for (const c of doc.clips) {
      if ((c.type !== 'scene' && c.type !== 'overlay') || seen.has(c.id)) continue;
      const msg = plan.errors.find((e) => e.includes(c.id)) || `Scene "${c.scene || ''}" is not in this project.`;
      clips[c.id] = {
        clipId: c.id, comp: c.scene || '', alpha: c.type === 'overlay', key: '',
        status: 'error', url: null, quality: null, frameFrom: c.in || 0, rendered: 0, duration: c.duration, progress: 0, error: msg,
      };
    }
    const running = !!(previewJob && !previewJob.cancelled && previewJob.root === root && previewJob.tlId === tlId);
    return {
      rev: plan.rev,
      timeline: tlId,
      hasDeps: ctx.hasDeps(),
      running,
      activeClipId: running ? previewJob.clipId : null,
      activeComp: running ? previewJob.comp : null,
      progress: running ? previewJob.progress : 0,
      clips,
    };
  }

  function publishPreview(root, tlId = 'main') {
    try {
      if (!ctx.PROJECT || path.resolve(root) !== path.resolve(ctx.PROJECT)) return;
      sse('preview-plates', previewSnapshot(root, tlId));
    } catch { /* ignore */ }
  }

  function cancelPreview() {
    if (!previewJob) return;
    const job = previewJob;
    job.cancelled = true;
    previewJob = null;
    for (const p of job.procs) ctx.killTree(p);
    publishPreview(job.root, job.tlId);
  }

  async function makePreviewPlate(l, plan, dir, job, onFrame) {
    fs.mkdirSync(cacheDir(dir), { recursive: true });
    const out = previewFileOf(dir, l);
    if (l.alpha && fs.existsSync(l.file)) {
      await encodeOverlayWebm(['-i', l.file], out, job);
      return;
    }
    if (!ctx.hasDeps()) throw new Error('Install dependencies in the main app first to preview scenes.');
    ctx.genRegistry();
    const browser = process.env.PASTECUT_BROWSER && !/["\r\n]/.test(process.env.PASTECUT_BROWSER) ? ` --browser-executable=${ctx.q(process.env.PASTECUT_BROWSER)}` : '';
    const gl = ctx.glFlag && ctx.glFlag(); const glArg = gl ? ` --gl=${gl}` : '';
    const scale = Math.min(1, Math.max(0.5, Math.round((960 / Math.max(l.compW || 1920, 1)) * 100) / 100));
    const scaleArg = scale < 0.99 ? ` --scale=${scale}` : '';
    const range = `--frames=${l.frameFrom}-${l.frameTo}`;
    const onLine = (line) => { const m = /(\d+)\/(\d+)/.exec(line); if (m && /render|frame/i.test(line)) onFrame(Number(m[1]), Number(m[2])); };
    const uniq = Math.random().toString(36).slice(2, 8);
    if (!l.alpha) {
      const tmp = out.replace(/\.mp4$/, `.${uniq}.partial.mp4`);
      try {
        const cmd = ctx.remotionCmd(`render src/index.ts ${l.comp} ${ctx.q(path.relative(dir, tmp).replace(/\\/g, '/'))} --codec=h264 --crf=26 --x264-preset=ultrafast --muted ${range}${scaleArg}${glArg}${browser} ${ctx.publicDirArg()}`);
        await proc(cmd, null, { shell: true, cwd: dir, onLine, label: `Preview ${l.comp}`, track: job });
        if (!fs.existsSync(tmp)) throw new Error(`Remotion finished but made no preview for scene ${l.comp}.`);
        fs.renameSync(tmp, out);
      } finally {
        try { if (fs.existsSync(tmp)) fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
      }
      return;
    }
    const seq = path.join(cacheDir(dir), `tmp_prv_${l.key}_${uniq}`);
    fs.rmSync(seq, { recursive: true, force: true });
    try {
      const cmd = ctx.remotionCmd(`render src/index.ts ${l.comp} ${ctx.q(path.relative(dir, seq).replace(/\\/g, '/'))} --sequence --image-format=png --muted ${range}${scaleArg}${glArg}${browser} ${ctx.publicDirArg()}`);
      await proc(cmd, null, { shell: true, cwd: dir, onLine, label: `Preview overlay ${l.comp}`, track: job });
      const names = fs.readdirSync(seq).filter((n) => FRAME_RE.test(n));
      if (!names.length) throw new Error(`Remotion made no frames for overlay ${l.comp}.`);
      const nums = names.map((n) => Number(n.match(FRAME_RE)[1])); const lens = new Set(names.map((n) => n.match(FRAME_RE)[1].length));
      const pattern = lens.size === 1 ? `element-%0${[...lens][0]}d.png` : 'element-%d.png';
      await encodeOverlayWebm(['-framerate', String(plan.fps), '-start_number', String(Math.min(...nums)), '-i', path.join(seq, pattern)], out, job);
    } finally { fs.rmSync(seq, { recursive: true, force: true }); }
  }

  function kickPreviewWorker(root, tlId = 'main', preferClipId = null) {
    if (current || ctx.jobs.render || (ctx.busyRender && ctx.busyRender())) return;
    let plan;
    try { plan = makePlan(root, true, tlDir(root, tlId), tlId); } catch { return; }
    const laneB = plan.layers.filter((l) => l.lane === 'B');
    const deps = ctx.hasDeps();
    const todo = [];
    const seenKeys = new Set();
    for (const l of laneB) {
      if (seenKeys.has(l.key)) continue;
      seenKeys.add(l.key);
      if (plateSourceFor(root, l)) continue;
      if (!deps && !(l.alpha && fs.existsSync(l.file))) continue;
      if (preferClipId && l.clip.id === preferClipId) previewErrors.delete(l.key);
      if (previewErrors.has(l.key)) continue;
      todo.push(l);
    }
    if (preferClipId) todo.sort((a, b) => (a.clip.id === preferClipId ? -1 : b.clip.id === preferClipId ? 1 : 0));

    if (previewJob && !previewJob.cancelled) {
      const stillValid = previewJob.root === root && previewJob.tlId === tlId && todo.some((l) => l.key === previewJob.key);
      if (stillValid && (!preferClipId || previewJob.clipId === preferClipId)) return;
      cancelPreview();
    }
    if (!todo.length) { publishPreview(root, tlId); return; }

    const next = todo[0];
    const job = { root, tlId, key: next.key, clipId: next.clip.id, comp: next.comp, progress: 0, procs: new Set(), cancelled: false };
    previewJob = job;
    publishPreview(root, tlId);

    let lastEmit = 0;
    const onFrame = (d, t) => {
      if (job.cancelled || previewJob !== job) return;
      job.progress = t ? Math.min(0.99, d / t) : 0;
      const now = Date.now();
      if (now - lastEmit >= 250) { lastEmit = now; publishPreview(root, tlId); }
    };

    makePreviewPlate(next, plan, root, job, onFrame)
      .then(() => {
        if (previewJob === job) previewJob = null;
        if (job.cancelled) return;
        previewErrors.delete(next.key);
        publishPreview(root, tlId);
        if (ctx.PROJECT && path.resolve(root) === path.resolve(ctx.PROJECT)) kickPreviewWorker(root, tlId);
      })
      .catch((e) => {
        if (previewJob === job) previewJob = null;
        if (job.cancelled) return;
        previewErrors.set(next.key, { message: clean(e.message), at: Date.now() });
        log('preview', `preview plate failed for ${next.comp}: ${clean(e.message)}`, 'err');
        publishPreview(root, tlId);
        if (ctx.PROJECT && path.resolve(root) === path.resolve(ctx.PROJECT)) kickPreviewWorker(root, tlId);
      });
  }

  if (Array.isArray(ctx.projectHooks)) ctx.projectHooks.push(() => { previewErrors.clear(); cancelPreview(); });
  if (Array.isArray(ctx.onShutdown)) ctx.onShutdown.push(() => cancelPreview());

  /** Runs fn(run) as "the" running job (one at a time) so progress, cancel and the dialog work for any long task. */
  async function runExclusive(label, dir, fn) {
    if (current) throw new HttpError(409, 'A timeline render or export is already running.');
    if (ctx.jobs.render || (ctx.busyRender && ctx.busyRender())) throw new HttpError(409, 'A render from the Render tab is running. Wait for it to finish.');
    cancelPreview();
    const run = { dir, procs: new Set(), cancelled: false, state: 'running', phase: label, step: 0, steps: 1, progress: 0, startedAt: Date.now(), draft: false, rev: 0, summary: null, timings: {} };
    current = run; publish();
    try { const r = await fn(run); run.state = 'done'; return r; }
    catch (e) { run.state = run.cancelled ? 'cancelled' : 'failed'; run.error = clean(e.message); throw e; }
    finally { run.finishedAt = Date.now(); last = run; current = null; for (const p of run.procs) ctx.killTree(p); publish(); }
  }

  async function execute(run) {
    const { plan, dir } = run;
    const cd = cacheDir(dir); fs.mkdirSync(cd, { recursive: true }); fs.mkdirSync(outDir(), { recursive: true });
    await renderLayers(run, plan, plan.layers.filter((l) => !l.cached), 1);
    run.step = run.steps;
    for (const l of plan.layers) { try { const now = new Date(); fs.utimesSync(l.file, now, now); } catch { /* ignore */ } }
    run.step++; run.phase = 'Putting it together'; run.progress = 0; publish();
    const name = outName(plan);
    const out = path.join(outDir(), name); const tmp = path.join(outDir(), `.partial_${name}`);
    const work = path.join(cd, 'work'); fs.mkdirSync(work, { recursive: true });
    if (plan.ass) fs.writeFileSync(path.join(work, 'captions.ass'), plan.ass);
    const args = buildComposite(plan, tmp, work);
    const t0 = Date.now();
    await proc(ffbin(), ['-hide_banner', '-nostdin', '-y', '-loglevel', 'error', ...args], { cwd: work, label: 'Final composite', onLine: (line) => { const m = /^out_time_us=(\d+)/.exec(line); if (m) { run.progress = Math.min(0.99, Number(m[1]) / 1e6 / (plan.frames / plan.fps)); publish(); } } });
    fs.renameSync(tmp, out);
    noteRate(plan.draft ? 'compDraft' : 'comp', plan.frames, (Date.now() - t0) / 1000);
    run.file = name; run.timings.composite = Math.round(((Date.now() - t0) / 1000) * 10) / 10;
  }

  function prune(dir) {
    // cache clean-up: anything not used for 14 days goes
    try { const cd = cacheDir(dir); const cutoff = Date.now() - 14 * 86400000; for (const f of fs.readdirSync(cd)) { if (!/^(seg|img|scn|ovl|prv)_/.test(f)) continue; const p = path.join(cd, f); if (fs.statSync(p).mtimeMs < cutoff) fs.rmSync(p, { force: true }); } } catch { /* nothing */ }
  }

  api['GET /api/preview/plates'] = (req, res, url) => {
    const dir = need();
    const tid = url.searchParams.get('timeline') || 'main';
    if (url.searchParams.get('auto') === '1') kickPreviewWorker(dir, tid);
    return previewSnapshot(dir, tid);
  };
  api['POST /api/preview/warm'] = async (req, res, url) => {
    const dir = need(); const b = await readJson(req);
    const tid = (b && b.timeline) || (url && url.searchParams.get('timeline')) || 'main';
    const clipId = b && b.clipId ? String(b.clipId) : null;
    if (!clipId) previewErrors.clear();
    kickPreviewWorker(dir, tid, clipId);
    return previewSnapshot(dir, tid);
  };

  api['GET /api/timeline-render/plan'] = (req, res, url) => { const dir = need(); const tid = url.searchParams.get('timeline') || 'main'; const plan = makePlan(dir, url.searchParams.get('draft') === '1', tlDir(dir, tid), tid); return { ok: plan.errors.length === 0, ...summary(plan) }; };
  api['GET /api/timeline-render/status'] = () => status();
  api['POST /api/timeline-render/start'] = async (req, res, url) => {
    const dir = need(); const b = await readJson(req);
    if (current) throw new HttpError(409, 'A timeline render is already running.');
    if (ctx.jobs.render || ctx.busyRender && ctx.busyRender()) throw new HttpError(409, 'A render from the Render tab is running. Wait for it to finish.');
    const tid = b.timeline || (url && url.searchParams.get('timeline')) || 'main';
    if (String(req.headers['x-cutwright-actor'] || '').toLowerCase() === 'agent') {
      const RV = require('../doc/review'), td = tlDir(dir, tid);
      const why = RV.blockRender(RV.status(td, store().load(td), dir), b.draft === true);
      if (why) throw new HttpError(403, why);
    }
    const plan = makePlan(dir, b.draft === true, tlDir(dir, tid), tid);
    if (plan.errors.length) throw new HttpError(422, plan.errors.slice(0, 3).join(' '));
    cancelPreview();
    prune(dir);
    const run = { plan, dir, draft: plan.draft, rev: plan.rev, procs: new Set(), cancelled: false, state: 'running', phase: 'Starting', step: 0, steps: 0, progress: 0, startedAt: Date.now(), summary: summary(plan) };
    current = run; publish();
    execute(run).then(() => { run.state = 'done'; }).catch((e) => { run.state = run.cancelled ? 'cancelled' : 'failed'; run.error = clean(e.message); log('render', `timeline render ${run.state}: ${run.error}`, run.cancelled ? 'info' : 'err'); })
      .finally(() => { run.finishedAt = Date.now(); run.phase = run.state === 'done' ? 'Done' : run.phase; last = run; current = null; delete run.plan; for (const p of run.procs) ctx.killTree(p); publish(); publishPreview(dir, tid); try { sse('renders', {}); } catch { /* ignore */ } });
    return { ok: true, started: true, ...summary(plan) };
  };
  api['POST /api/timeline-render/warm-plates'] = async (req, res, url) => {
    const dir = need(); const b = await readJson(req);
    const tid = (b && b.timeline) || (url && url.searchParams.get('timeline')) || 'main';
    if (String(req.headers['x-cutwright-actor'] || '').toLowerCase() === 'agent') {
      const RV = require('../doc/review'), td = tlDir(dir, tid);
      const why = RV.blockWarmPlates(RV.status(td, store().load(td), dir));
      if (why) throw new HttpError(403, why);
    }
    const plan = makePlan(dir, false, tlDir(dir, tid), tid);
    if (plan.errors.length) throw new HttpError(422, plan.errors.slice(0, 3).join(' '));
    const laneB = plan.layers.filter((l) => l.lane === 'B');
    const todo = laneB.filter((l) => !l.cached);
    if (!todo.length) { publishPreview(dir, tid); return { ok: true, started: false, alreadyCached: true, cached: laneB.length, toRender: 0, rev: plan.rev }; }
    if (current) throw new HttpError(409, 'A timeline render is already running.');
    if (ctx.jobs.render || (ctx.busyRender && ctx.busyRender())) throw new HttpError(409, 'A render from the Render tab is running. Wait for it to finish.');
    if (!ctx.hasDeps()) throw new HttpError(400, 'Scene and overlay clips need the Remotion engine. Click "Install dependencies" in the main app first.');
    cancelPreview();
    fs.mkdirSync(cacheDir(dir), { recursive: true });
    const run = { dir, draft: false, rev: plan.rev, procs: new Set(), cancelled: false, state: 'running', phase: 'Pre-rendering plates', step: 0, steps: todo.length, progress: 0, startedAt: Date.now(), summary: summary(plan), timings: {} };
    current = run; publish();
    renderLayers(run, plan, todo, 0)
      .then(() => { run.state = 'done'; run.phase = 'Plates cached'; })
      .catch((e) => { run.state = run.cancelled ? 'cancelled' : 'failed'; run.error = clean(e.message); log('render', `warm-plates ${run.state}: ${run.error}`, run.cancelled ? 'info' : 'err'); })
      .finally(() => { run.finishedAt = Date.now(); last = run; current = null; for (const p of run.procs) ctx.killTree(p); publish(); publishPreview(dir, tid); });
    return { ok: true, started: true, alreadyCached: false, cached: laneB.length - todo.length, toRender: todo.length, rev: plan.rev, clips: todo.map((l) => ({ clipId: l.clip.id, comp: l.comp, alpha: l.alpha })) };
  };
  api['POST /api/timeline-render/cancel'] = () => { if (!current) throw new HttpError(409, 'No timeline render is running.'); current.cancelled = true; for (const p of current.procs) ctx.killTree(p); return { ok: true }; };
  api['POST /api/timeline-render/clear-cache'] = () => {
    const dir = need(); if (current) throw new HttpError(409, 'A timeline render is running.');
    cancelPreview(); previewErrors.clear();
    let n = 0, bytes = 0; const cd = cacheDir(dir);
    try { for (const f of fs.readdirSync(cd)) { if (!/^(seg|img|scn|ovl|prv|thumb|tmp)_/.test(f)) continue; const p = path.join(cd, f); try { bytes += fs.statSync(p).size; } catch { /* dir */ } fs.rmSync(p, { recursive: true, force: true }); n++; } } catch { /* none */ }
    publishPreview(dir, 'main');
    return { ok: true, removed: n, bytes };
  };
  ctx.timelineRender = { makePlan, summary, renderLayers, runExclusive, cacheDir, tlDir, stillAt, warmStills, outDir, outName, status, previewSnapshot, kickPreviewWorker, cancelPreview };
  return { makePlan, status };
};
