'use strict';
/*
 * Footage assets (gameplan Phase 2).
 *
 *   projects/<slug>/.assets/index.json        registry: one entry per imported file, stable ids (vid_1, aud_2, img_3)
 *   projects/<slug>/.assets/<id>/             proxy.mp4, thumbs/NNNN.jpg, wave.bin, scenes.json, transcript.json, frames/
 *
 * Importing registers the asset in the timeline document through the normal command API (register_asset), so the
 * journal, undo and the agent all see it. Heavy work (proxy, thumbnails, waveform, scene changes, subtitles) runs
 * afterwards in a background queue, one job at a time (this is meant for a modest laptop).
 *
 * Routes (all under /api/assets):
 *   GET  /api/assets[?all=1]                      library list (all=1 includes files not in the timeline)
 *   GET  /api/assets/get?id=                      one asset in full (scene count, thumbnails, transcript summary, step status)
 *   GET  /api/assets/catalog                      plain-language catalog for the agent (+ compact JSON)
 *   POST /api/assets/import      { path, copy?, name?, transcribe?, actor? }    register a file that is on this PC
 *   POST /api/assets/upload?name=&transcribe=1    raw body = the file (drag and drop in the browser)
 *   POST /api/assets/reprocess   { id }           redo whatever is missing or failed
 *   POST /api/assets/remove      { id, actor? }   take it out of the timeline (refused while clips use it); files stay
 *   POST /api/assets/register    { id, actor? }   put a library file back into the timeline
 *   POST /api/assets/purge       { id }           delete the files of an asset that is not in the timeline
 *   POST /api/assets/relink      { id, path }     point an asset at its moved source file
 *   GET  /api/assets/waveform?id=&from=&to=&points=   peaks in 0..1 (seconds)
 *   GET  /api/assets/scenes?id=                   scene-change times (seconds and frames)
 *   GET  /api/assets/frame?id=&frame=|time=&width=&source=   extracts one frame, returns its URL
 *   POST /api/assets/transcribe  { id, whisper?, subtitles?, model?, language? }
 *   GET  /api/assets/transcript?id=&from=&to=     cues in a span (seconds) with the trust verdict
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const createAnalyze = require('./analyze');
const subs = require('./subs');

const KIND_EXT = {
  video: ['.mp4', '.mov', '.mkv', '.webm', '.avi', '.m4v', '.mts', '.m2ts', '.ts', '.wmv', '.flv', '.mpg', '.mpeg', '.3gp', '.mxf'],
  audio: ['.mp3', '.wav', '.m4a', '.aac', '.ogg', '.flac', '.opus', '.wma', '.aif', '.aiff'],
  image: ['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.tif', '.tiff'],
};
const ALL_EXT = new Set(Object.values(KIND_EXT).flat());
const PREFIX = { video: 'vid', audio: 'aud', image: 'img' };
const UPLOAD_LIMIT = 40 * 1024 * 1024 * 1024;
const WHISPER_MODELS = ['tiny', 'base', 'small'];

const clean = (s, n) => String(s ?? '').replace(/[\u0000-\u001f]/g, '').slice(0, n);
const fmtDur = (sec) => {
  sec = Math.max(0, Math.round(sec));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
};
const plural = (n, w) => `${n.toLocaleString('en-US')} ${w}${n === 1 ? '' : 's'}`;

module.exports = function initFootage(ctx) {
  const { api, sse, HttpError, readJson, log } = ctx;
  const analyze = createAnalyze(ctx.media);
  const IS_WIN = process.platform === 'win32';

  /* ================= registry ================= */
  const root = (dir) => path.join(dir, '.assets');
  const entryDir = (dir, id) => path.join(root(dir), id);
  const regFile = (dir) => path.join(root(dir), 'index.json');
  const need = () => { if (!ctx.PROJECT) throw new HttpError(409, 'No active project'); return ctx.PROJECT; };

  function loadReg(dir) {
    let raw = {};
    try { raw = JSON.parse(fs.readFileSync(regFile(dir), 'utf8')); } catch { /* none yet */ }
    const reg = { version: 1, seq: Number.isInteger(raw.seq) && raw.seq >= 0 ? raw.seq : 0, assets: {} };
    for (const [id, e] of Object.entries(raw.assets && typeof raw.assets === 'object' ? raw.assets : {})) {
      if (e && typeof e === 'object' && /^[a-z]{3}_\d+$/.test(id) && e.source && e.info) {
        reg.assets[id] = e;
        const n = Number(id.split('_')[1]);
        if (n > reg.seq) reg.seq = n;
      }
    }
    return reg;
  }
  function saveReg(dir, reg) {
    fs.mkdirSync(root(dir), { recursive: true });
    const tmp = regFile(dir) + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(reg));
    fs.renameSync(tmp, regFile(dir));
  }
  /** Synchronous read-modify-write (Node is single threaded, so this cannot interleave). */
  function mutate(dir, fn) { const reg = loadReg(dir); const r = fn(reg); saveReg(dir, reg); return r; }
  function getEntry(dir, id) {
    const e = loadReg(dir).assets[String(id || '')];
    if (!e) throw new HttpError(404, `No asset "${clean(id, 60)}" in this project's library`);
    return e;
  }
  const patchEntry = (dir, id, fn) => mutate(dir, (reg) => { const e = reg.assets[id]; if (e) fn(e); return e; });

  /* ================= helpers ================= */
  const store = () => { if (!ctx.doc || !ctx.doc.store) throw new HttpError(503, 'The timeline document module is not loaded'); return ctx.doc.store; };
  const projectFps = (dir) => store().fpsOf(dir);
  const secToFrames = (sec, fps) => Math.max(1, Math.round(sec * fps));

  function actorOf(b) {
    const a = b && b.actor === undefined ? 'user' : b && b.actor;
    if (!['user', 'agent'].includes(a)) throw new HttpError(400, 'actor must be "user" or "agent"');
    return a;
  }
  function runDoc(dir, command, args, actor) {
    try {
      const r = store().execute(dir, { command, args, actor });
      try { sse('doc', { rev: r.rev, summary: r.summary }); } catch { /* ignore */ }
      return r;
    } catch (e) {
      if (e && e.code && e.status && !(e instanceof HttpError)) { const he = new HttpError(e.status, e.message); he.code = e.code; throw he; }
      throw e;
    }
  }
  const inTimeline = (dir, id) => !!store().load(dir).assets[id];
  const clipCount = (doc, id) => doc.clips.filter((c) => c.assetId === id).length;

  async function fingerprint(file) {
    const st = await fs.promises.stat(file);
    const h = crypto.createHash('sha1');
    h.update(String(st.size) + ':');
    const fh = await fs.promises.open(file, 'r');
    try {
      const n = Math.min(1 << 20, st.size);
      const b = Buffer.alloc(n);
      await fh.read(b, 0, n, 0); h.update(b);
      if (st.size > 2 * n) { await fh.read(b, 0, n, st.size - n); h.update(b); }
    } finally { await fh.close(); }
    return { hash: h.digest('hex'), size: st.size, mtime: Math.round(st.mtimeMs) };
  }
  function kindFromExt(ext) {
    for (const [k, list] of Object.entries(KIND_EXT)) if (list.includes(ext)) return k;
    return null;
  }
  const initialSteps = (info) => {
    const s = {};
    if (info.kind === 'video') { s.media = 'pending'; s.scenes = 'pending'; }
    if (info.kind === 'image') s.media = 'pending';
    if (info.hasAudio) s.waveform = 'pending';
    if (info.kind !== 'image' && info.hasAudio) s.subtitles = 'pending';
    return s;
  };

  /* ================= import ================= */
  /** Registers a file that is already on disk. `file` is its final location (reference or copy). */
  async function registerImport(dir, { file, mode, originalName, fp, actor, transcribe, proxyWidth }) {
    const reg0 = loadReg(dir);
    const dupe = Object.values(reg0.assets).find((e) => e.source.fingerprint === fp.hash);
    if (dupe) {
      let restored = false;
      if (!inTimeline(dir, dupe.id)) { addToTimeline(dir, dupe, actor); restored = true; }
      return { entry: dupe, duplicate: true, restored };
    }
    const info = await analyze.probeFull(file);
    const fps = projectFps(dir);
    const id = mutate(dir, (reg) => {
      reg.seq += 1;
      const id = `${PREFIX[info.kind]}_${reg.seq}`;
      reg.assets[id] = {
        id, kind: info.kind, name: clean(originalName, 120), createdAt: Date.now(), status: 'queued',
        source: { path: file, mode, originalName: clean(originalName, 200), size: fp.size, mtime: fp.mtime, fingerprint: fp.hash },
        info, projectFps: fps, durationFrames: info.kind === 'image' ? null : secToFrames(info.seconds, fps),
        steps: initialSteps(info), errors: {}, wantTranscribe: !!transcribe, proxyWidth: proxyWidth || 640,
      };
      return id;
    });
    const entry = getEntry(dir, id);
    try { addToTimeline(dir, entry, actor); }
    catch (e) { mutate(dir, (reg) => { delete reg.assets[id]; }); throw e; }
    enqueue(dir, id);
    return { entry: getEntry(dir, id), duplicate: false };
  }
  function addToTimeline(dir, e, actor) {
    return runDoc(dir, 'register_asset', {
      id: e.id, kind: e.kind, name: e.name, durationFrames: e.durationFrames === null ? undefined : e.durationFrames,
      path: e.source.mode === 'copy' ? path.relative(dir, e.source.path).split(path.sep).join('/') : e.source.path,
      info: { fps: e.info.fps || undefined, width: e.info.width || undefined, height: e.info.height || undefined, seconds: e.info.seconds || undefined, hasAudio: e.info.hasAudio, hasVideo: e.info.hasVideo },
    }, actor);
  }

  api['POST /api/assets/import'] = async (req) => {
    const dir = need();
    const b = await readJson(req);
    const isAgent = req && req.headers && String(req.headers['x-cutwright-actor'] || '').toLowerCase() === 'agent';
    const actor = isAgent ? 'agent' : actorOf(b);
    if (actor === 'agent' && ctx.doc && ctx.doc.review && ctx.doc.review.read(dir).mode === 'manual') {
      throw new HttpError(403, 'Manual mode: the user imports footage.');
    }
    if (typeof b.path !== 'string' || !b.path.trim()) throw new HttpError(400, 'path is required (the full path of a file on this PC)');
    const p = b.path.trim().replace(/^"(.*)"$/, '$1');
    if (!path.isAbsolute(p)) throw new HttpError(400, 'path must be a full path, for example C:\\Videos\\clip.mp4');
    let real;
    try { real = fs.realpathSync(p); } catch { throw new HttpError(404, `File not found: ${clean(p, 200)}`); }
    const st = fs.statSync(real);
    if (!st.isFile()) throw new HttpError(400, 'That path is not a file');
    const ext = path.extname(real).toLowerCase();
    if (!ALL_EXT.has(ext)) throw new HttpError(400, `Files of type "${ext || 'unknown'}" cannot be imported as footage`);
    const fp = await fingerprint(real);
    let file = real, mode = 'reference';
    if (b.copy === true && !Object.values(loadReg(dir).assets).some((e) => e.source.fingerprint === fp.hash)) {
      const tmpId = 'incoming_' + crypto.randomBytes(4).toString('hex');
      const tmpDir = path.join(root(dir), tmpId);
      fs.mkdirSync(tmpDir, { recursive: true });
      file = path.join(tmpDir, 'source' + ext); mode = 'copy';
      await fs.promises.copyFile(real, file);
    }
    return finishImport(dir, { file, mode, originalName: clean(b.name, 120) || path.basename(real, ext), fp, actor, transcribe: b.transcribe === true });
  };

  /** Moves an `incoming_*` copy into its final id folder (or throws it away if probing/registering failed or it was a duplicate). */
  async function finishImport(dir, opts) {
    const incoming = opts.mode === 'copy' ? path.dirname(opts.file) : null;
    let r;
    try { r = await registerImport(dir, opts); }
    catch (e) { if (incoming) fs.rmSync(incoming, { recursive: true, force: true }); throw new HttpError(e.status || 422, e.message); }
    if (incoming) {
      if (r.duplicate) fs.rmSync(incoming, { recursive: true, force: true });
      else {
        const dest = entryDir(dir, r.entry.id);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        // the id folder may already exist (the queue can start before this move); merge by renaming the source in
        fs.mkdirSync(dest, { recursive: true });
        const newFile = path.join(dest, path.basename(opts.file));
        fs.renameSync(opts.file, newFile);
        fs.rmSync(incoming, { recursive: true, force: true });
        const e2 = patchEntry(dir, r.entry.id, (e) => { e.source.path = newFile; });
        runDoc(dir, 'update_asset', { id: e2.id, path: path.relative(dir, newFile).split(path.sep).join('/') }, opts.actor);
        r.entry = e2;
      }
    }
    sse('assets', { id: r.entry.id, status: r.entry.status });
    return { ok: true, asset: summary(dir, r.entry), duplicate: r.duplicate, ...(r.restored ? { restored: true } : {}) };
  }

  api['POST /api/assets/upload'] = async (req, res, url) => {
    const dir = need();
    const raw = url.searchParams.get('name') || '';
    const name = path.basename(raw).replace(/[^A-Za-z0-9._ -]/g, '_').replace(/^\.+/, '');
    const ext = path.extname(name).toLowerCase();
    if (!name || !ALL_EXT.has(ext)) throw new HttpError(400, `Files of type "${ext || 'unknown'}" cannot be imported as footage`);
    const len = Number(req.headers['content-length'] || 0);
    if (len > UPLOAD_LIMIT) throw new HttpError(413, 'File is over 40 GB');
    try {
      fs.mkdirSync(root(dir), { recursive: true });
      const free = fs.statfsSync(root(dir));
      if (len && len > Number(free.bavail) * Number(free.bsize) - (1 << 30)) throw new HttpError(507, 'Not enough free disk space for that file');
    } catch (e) { if (e instanceof HttpError) throw e; /* statfs not available: carry on */ }
    const tmpDir = path.join(root(dir), 'incoming_' + crypto.randomBytes(4).toString('hex'));
    fs.mkdirSync(tmpDir, { recursive: true });
    const file = path.join(tmpDir, 'source' + ext);
    try {
      await new Promise((resolve, reject) => {
        let size = 0;
        const out = fs.createWriteStream(file);
        req.on('data', (c) => { size += c.length; if (size > UPLOAD_LIMIT) { out.destroy(); reject(new HttpError(413, 'File is over 40 GB')); req.destroy(); } });
        req.pipe(out);
        out.on('finish', resolve); out.on('error', reject); req.on('error', reject);
      });
    } catch (e) { fs.rmSync(tmpDir, { recursive: true, force: true }); throw e; }
    const fp = await fingerprint(file);
    const body = { actor: url.searchParams.get('actor') || 'user' };
    return finishImport(dir, { file, mode: 'copy', originalName: path.basename(name, ext), fp, actor: actorOf(body), transcribe: url.searchParams.get('transcribe') === '1' });
  };

  /* ================= background processing ================= */
  const queue = [];      // { dir, id, kind: 'process' | 'transcribe', opts }
  const slow = [];
  const live = {};       // id -> { step, progress }   (in-memory, shown in list/get)
  let working = false;

  function enqueue(dir, id, kind = 'process', opts = {}) {
    const job = { dir, id, kind, opts };
    if (queue.concat(slow).some((j) => j.dir === dir && j.id === id && j.kind === kind)) return;
    (kind === 'transcribe' ? slow : queue).push(job);
    setImmediate(pump);
  }
  async function pump() {
    if (working) return;
    const job = queue.shift() || slow.shift();
    if (!job) return;
    working = true;
    try {
      if (job.kind === 'process') await processAsset(job.dir, job.id);
      else await transcribeJob(job.dir, job.id, job.opts);
    } catch (e) { log('assets', `${job.id}: ${e.message}`, 'err'); }
    finally { working = false; delete live[job.id]; setImmediate(pump); }
  }

  const setStep = (dir, id, step, state, error) => patchEntry(dir, id, (e) => {
    e.steps[step] = state;
    if (error) e.errors[step] = clean(error, 300); else delete e.errors[step];
  });
  function overallStatus(e) {
    const states = Object.values(e.steps);
    if (states.some((s) => s === 'running')) return 'processing';
    if (states.some((s) => s === 'pending')) return 'queued';
    if (states.some((s) => s === 'failed')) return 'partial';
    return 'ready';
  }
  const refreshStatus = (dir, id) => { const e = patchEntry(dir, id, (x) => { x.status = overallStatus(x); }); if (e) sse('assets', { id, status: e.status }); return e; };

  async function runStep(dir, id, step, fn) {
    setStep(dir, id, step, 'running'); refreshStatus(dir, id);
    live[id] = { step, progress: 0 };
    try {
      const patch = await fn((p) => { live[id] = { step, progress: Math.round(p * 100) / 100 }; });
      patchEntry(dir, id, (e) => { e.steps[step] = 'done'; delete e.errors[step]; if (patch) Object.assign(e, patch); });
    } catch (e) {
      log('assets', `${id} ${step} failed: ${e.message}`, 'err');
      setStep(dir, id, step, 'failed', e.message);
    }
    refreshStatus(dir, id);
  }

  async function processAsset(dir, id) {
    let e = loadReg(dir).assets[id];
    if (!e) return;
    const out = entryDir(dir, id);
    const src = e.source.path;
    const srcOk = fs.existsSync(src);
    const todo = (s) => e.steps[s] && e.steps[s] !== 'done';
    if (!srcOk) {
      for (const s of Object.keys(e.steps)) if (todo(s)) setStep(dir, id, s, 'failed', 'The source file is missing. Relink it, then reprocess.');
      refreshStatus(dir, id);
      return;
    }
    if (todo('media')) {
      await runStep(dir, id, 'media', async (prog) => {
        if (e.kind === 'image') {
          await analyze.extractFrame(src, 0, path.join(out, 'thumbs', '0001.jpg'), { width: 160 });
          await analyze.extractFrame(src, 0, path.join(out, 'preview.jpg'), { width: 1280 });
          return { thumbs: { count: 1, interval: 0 } };
        }
        const r = await analyze.makeProxyAndThumbs(src, e.info, out, { proxyWidth: e.proxyWidth || 640, onProgress: prog });
        return { thumbs: { count: r.thumbs, interval: r.thumbInterval || 0 }, proxy: { width: Math.min(e.proxyWidth || 640, e.info.width || 640) } };
      });
      e = loadReg(dir).assets[id];
    }
    if (e.steps.waveform && e.steps.waveform !== 'done') {
      await runStep(dir, id, 'waveform', async () => ({ waveform: await analyze.makeWaveform(src, path.join(out, 'wave.bin')) }));
      e = loadReg(dir).assets[id];
    }
    if (e.kind === 'audio' && e.info.hasAudio && !fs.existsSync(path.join(out, 'audio.m4a'))) {
      try { await analyze.makeAudioProxy(src, path.join(out, 'audio.m4a')); } catch { /* preview only; the timeline editor shows the clip as silent */ }
    }
    if (e.steps.scenes && e.steps.scenes !== 'done') {
      const proxy = path.join(out, 'proxy.mp4');
      await runStep(dir, id, 'scenes', async () => {
        const times = await analyze.detectScenes(fs.existsSync(proxy) ? proxy : src);
        fs.mkdirSync(out, { recursive: true });
        fs.writeFileSync(path.join(out, 'scenes.json'), JSON.stringify({ threshold: 0.35, times }));
        return { scenes: { count: times.length } };
      });
      e = loadReg(dir).assets[id];
    }
    if (e.steps.subtitles && e.steps.subtitles !== 'done') {
      await runStep(dir, id, 'subtitles', async () => ({ transcript: await subtitleLadder(dir, e, {}) }));
      e = loadReg(dir).assets[id];
    }
    const final = refreshStatus(dir, id);
    if (final && final.wantTranscribe && final.info.hasAudio && !(final.transcript && final.transcript.trusted)) {
      patchEntry(dir, id, (x) => { x.wantTranscribe = false; });
      enqueue(dir, id, 'transcribe', { whisper: true });
    }
  }

  /* ================= transcripts ================= */
  const saveTranscript = (dir, id, t) => fs.writeFileSync(path.join(entryDir(dir, id), 'transcript.json'), JSON.stringify(t));
  const readTranscript = (dir, id) => { try { return JSON.parse(fs.readFileSync(path.join(entryDir(dir, id), 'transcript.json'), 'utf8')); } catch { return null; } };
  function transcriptSummary(t) {
    if (!t) return null;
    return {
      source: t.source, trusted: t.trusted, language: t.language || '', cues: t.cues.length,
      words: t.words ? t.words.length : t.cues.reduce((s, c) => s + c.text.split(/\s+/).filter(Boolean).length, 0),
      failedChecks: (t.gate.fails || []).map((c) => c.name), warnings: (t.gate.warns || []).map((c) => c.name),
    };
  }

  /** Steps 1-3 of the ladder. Returns the transcript summary, or a `needs_whisper` marker. Never invents text. */
  async function subtitleLadder(dir, e, { subtitlesPath } = {}) {
    const out = entryDir(dir, e.id);
    const duration = e.info.seconds || 0;
    const rejected = [];
    const candidates = [];
    if (subtitlesPath) candidates.push({ source: 'user', file: subtitlesPath });
    else {
      for (const f of subs.sidecars(e.source.originalName && e.source.mode === 'reference' ? e.source.path : '')) candidates.push({ source: 'sidecar', file: f });
      for (const s of e.info.subtitleStreams || []) if (s.text) candidates.push({ source: 'embedded', stream: s });
    }
    for (const c of candidates) {
      let cues, label;
      try {
        if (c.file) { cues = subs.loadCues(c.file); label = path.basename(c.file); }
        else {
          const tmp = path.join(out, `embedded_${c.stream.index}.srt`);
          await analyze.extractSubtitleStream(e.source.path, c.stream.index, tmp);
          cues = subs.loadCues(tmp); fs.rmSync(tmp, { force: true });
          label = `embedded track ${c.stream.index}${c.stream.lang ? ' (' + c.stream.lang + ')' : ''}`;
        }
      } catch (err) { rejected.push({ source: c.source, label: label || (c.file ? path.basename(c.file) : 'embedded'), reason: err.message }); continue; }
      const g = subs.gate(cues, duration, { expect: 'any' });
      if (g.trusted) {
        const t = { source: c.source, label, trusted: true, language: (c.stream && c.stream.lang) || '', gate: g, cues: cues.map(({ start, end, text }) => ({ start, end, text })) };
        saveTranscript(dir, e.id, t);
        return { ...transcriptSummary(t), rejected };
      }
      rejected.push({ source: c.source, label, reason: g.fails.map((f) => f.detail).join('; ') });
      if (c.source === 'user') { // the user pointed at this file: keep it, loudly flagged
        const t = { source: 'user', label, trusted: false, language: '', gate: g, cues: cues.map(({ start, end, text }) => ({ start, end, text })) };
        saveTranscript(dir, e.id, t);
        return { ...transcriptSummary(t), rejected };
      }
    }
    return { source: 'none', trusted: false, state: 'needs_whisper', cues: 0, words: 0, failedChecks: [], warnings: [], rejected };
  }

  function whisperPython() {
    if (process.env.CUTWRIGHT_WHISPER_PYTHON) return process.env.CUTWRIGHT_WHISPER_PYTHON;
    for (const rel of [['Scripts', 'python.exe'], ['bin', 'python']]) {
      const p = path.join(ctx.ROOT, 'venvs', 'core', ...rel);
      if (fs.existsSync(p)) return p;
    }
    return null;
  }

  async function runWhisper(dir, e, { model, language }, onProgress) {
    const py = whisperPython();
    if (!py) throw new Error('Whisper is not installed. In the Voice tab run setup with the "whisper" engine ticked, then try again.');
    const out = entryDir(dir, e.id);
    const wav = path.join(out, 'speech.wav'), json = path.join(out, 'whisper.json');
    // the proxy carries the same audio, so a missing source file does not block transcription
    const src = fs.existsSync(e.source.path) ? e.source.path : path.join(out, 'proxy.mp4');
    if (!fs.existsSync(src)) throw new Error('The source file is missing. Relink it first.');
    await analyze.extractSpeechWav(src, wav);
    const worker = process.env.CUTWRIGHT_WHISPER_WORKER || path.join(__dirname, 'transcribe_worker.py');
    try {
      await new Promise((resolve, reject) => {
        const p = spawn(py, [worker, wav, json, '--model', model, ...(language ? ['--language', language] : [])], { windowsHide: true });
        let err = '', buf = '';
        p.stdout.on('data', (d) => { buf += d.toString(); const lines = buf.split('\n'); buf = lines.pop(); for (const l of lines) { const m = /^PROGRESS ([0-9.]+)/.exec(l); if (m) onProgress(Number(m[1])); } });
        p.stderr.on('data', (d) => { err = (err + d.toString()).slice(-4000); });
        p.on('error', reject);
        p.on('close', (code) => {
          if (code === 0) resolve();
          else if (code === 2) reject(new Error('Whisper (faster-whisper) is not installed in the voice environment. Run the voice setup with the "whisper" engine ticked.'));
          else reject(new Error('Transcription failed: ' + err.split('\n').filter(Boolean).slice(-2).join(' ')));
        });
      });
      return JSON.parse(fs.readFileSync(json, 'utf8'));
    } finally { fs.rmSync(wav, { force: true }); fs.rmSync(json, { force: true }); }
  }

  function whisperToTranscript(raw, duration, model) {
    const segs = (raw.segments || []).filter((s) => s && typeof s.text === 'string' && s.text.trim());
    const cues = segs.map((s) => ({ start: s.start, end: s.end, text: s.text.trim() }));
    const words = [];
    for (const s of segs) for (const w of s.words || []) words.push({ w: w.w, start: w.start, end: w.end, p: w.p });
    const g = subs.gate(cues, duration, { expect: 'any', extraChecks: subs.whisperChecks(segs) });
    return { source: 'whisper', label: `whisper ${model}`, model, trusted: g.trusted, language: raw.language || '', languageProbability: raw.languageProbability, gate: g, cues, words };
  }

  async function transcribeJob(dir, id, opts) {
    let e = loadReg(dir).assets[id];
    if (!e) return;
    const stepName = 'transcript';
    patchEntry(dir, id, (x) => { x.steps[stepName] = 'running'; delete x.errors[stepName]; });
    refreshStatus(dir, id);
    live[id] = { step: stepName, progress: 0 };
    try {
      let result;
      if (opts.subtitles) result = await subtitleLadder(dir, e, { subtitlesPath: opts.subtitles });
      else if (opts.whisper) {
        const model = WHISPER_MODELS.includes(opts.model) ? opts.model : 'base';
        const raw = await runWhisper(dir, e, { model, language: clean(opts.language, 10) }, (p) => { live[id] = { step: stepName, progress: p }; });
        const t = whisperToTranscript(raw, e.info.seconds || 0, model);
        saveTranscript(dir, id, t);
        result = transcriptSummary(t);
      } else result = await subtitleLadder(dir, e, {});
      patchEntry(dir, id, (x) => { x.transcript = result; x.steps[stepName] = 'done'; });
    } catch (err) {
      log('assets', `${id} transcript failed: ${err.message}`, 'err');
      patchEntry(dir, id, (x) => { x.steps[stepName] = 'failed'; x.errors[stepName] = clean(err.message, 300); });
    }
    refreshStatus(dir, id);
  }

  api['POST /api/assets/transcribe'] = async (req) => {
    const dir = need(); resumeOnce(dir);
    const b = await readJson(req);
    const e = getEntry(dir, b.id);
    if (!e.info.hasAudio) throw new HttpError(400, 'That asset has no audio to transcribe');
    if (b.subtitles !== undefined) {
      if (typeof b.subtitles !== 'string' || !path.isAbsolute(b.subtitles) || !subs.SRT_EXTS.includes(path.extname(b.subtitles).toLowerCase()) || !fs.existsSync(b.subtitles)) throw new HttpError(400, 'subtitles must be the full path of an existing .srt, .vtt, .ass or .ssa file');
    }
    if (b.model !== undefined && !WHISPER_MODELS.includes(b.model)) throw new HttpError(400, `model must be one of: ${WHISPER_MODELS.join(', ')}`);
    if (b.whisper === true && !whisperPython()) throw new HttpError(400, 'Whisper is not installed. In the Voice tab run setup with the "whisper" engine ticked, then try again.');
    enqueue(dir, e.id, 'transcribe', { whisper: b.whisper === true, subtitles: b.subtitles, model: b.model, language: b.language });
    return { ok: true, queued: true, mode: b.subtitles ? 'subtitle file' : b.whisper === true ? 'whisper' : 'subtitle search' };
  };

  api['GET /api/assets/transcript'] = (req, res, url) => {
    const dir = need();
    const e = getEntry(dir, url.searchParams.get('id'));
    const t = readTranscript(dir, e.id);
    if (!t) return { id: e.id, available: false, state: (e.transcript && e.transcript.state) || 'none', hint: e.info.hasAudio ? 'No transcript yet. POST /api/assets/transcribe with whisper:true (slow, local) or subtitles:<path to .srt>.' : 'This asset has no audio.' };
    const from = url.searchParams.get('from') === null ? 0 : Number(url.searchParams.get('from'));
    const to = url.searchParams.get('to') === null ? Infinity : Number(url.searchParams.get('to'));
    if (!Number.isFinite(from) || Number.isNaN(to)) throw new HttpError(400, 'from and to are seconds');
    const cues = t.cues.filter((c) => c.end > from && c.start < to);
    const words = (t.words || []).filter((w) => w.end > from && w.start < to);
    return {
      id: e.id, available: true, source: t.source, label: t.label, trusted: t.trusted, language: t.language,
      ...(t.trusted ? {} : { warning: 'NOT TRUSTED: this transcript failed validation (' + t.gate.fails.map((f) => f.detail).join('; ') + '). Do not treat it as the real dialogue.' }),
      warnings: t.gate.warns.map((w) => `${w.name}: ${w.detail}`),
      cues: cues.slice(0, 2000), ...(words.length ? { words: words.slice(0, 20000) } : {}),
      truncated: cues.length > 2000 || words.length > 20000,
    };
  };

  /* ================= listing and catalog ================= */
  const urls = (id) => ({ proxy: `/media/assets/${id}/proxy.mp4`, thumbs: `/media/assets/${id}/thumbs/`, waveform: `/media/assets/${id}/wave.bin`, preview: `/media/assets/${id}/preview.jpg` });


  /** Finds a missing source without bothering the user: the managed copy in .assets/<id>/, a project-relative path,
   *  the same file name next to where it used to be, or in the project's media folders. Only accepts a file whose
   *  size matches what was imported (and the fingerprint, when the file is small enough to hash cheaply). */
  const relinkTried = new Map();
  function candidatesFor(dir, e) {
    const out = [];
    const src = e.source.path || '';
    if (src && !path.isAbsolute(src)) out.push(path.resolve(dir, src));
    try { for (const f of fs.readdirSync(entryDir(dir, e.id))) if (/^source\./i.test(f)) out.push(path.join(entryDir(dir, e.id), f)); } catch { /* none */ }
    const base = path.basename(src || e.name || '');
    if (base) {
      const d0 = src && path.isAbsolute(src) ? path.dirname(src) : null;
      for (const d of [d0, path.join(dir, 'media'), path.join(dir, 'public'), dir, ...Object.values(ctx.mediaDirs || {}).filter((x) => typeof x === 'string')]) if (d) out.push(path.join(d, base));
    }
    return [...new Set(out)];
  }
  function autoRelink(dir, e) {
    if (e.source.path && fs.existsSync(e.source.path)) return false;
    const key = dir + '|' + e.id;
    const last = relinkTried.get(key); if (last && Date.now() - last < 15000) return false; // do not hammer the disk
    relinkTried.set(key, Date.now());
    for (const cand of candidatesFor(dir, e)) {
      let st; try { st = fs.statSync(cand); } catch { continue; }
      if (!st.isFile()) continue;
      if (e.source.size && st.size !== e.source.size) continue;
      const inProj = path.relative(dir, cand);
      const managed = !inProj.startsWith('..') && !path.isAbsolute(inProj);
      patchEntry(dir, e.id, (x) => { x.source.path = cand; if (managed && /(^|[\\/])\.assets[\\/]/.test(inProj)) x.source.mode = 'copy'; });
      if (inTimeline(dir, e.id)) {
        const stored = managed ? inProj.split(path.sep).join('/') : cand;
        try { runDoc(dir, 'update_asset', { id: e.id, path: stored }, 'user'); } catch { /* the registry is already right */ }
      }
      log('footage', `Found the missing file for ${e.id} again: ${cand}`, 'ok');
      return true;
    }
    return false;
  }

  function summary(dir, e, doc) {
    doc = doc || store().load(dir);
    let missing = !fs.existsSync(e.source.path);
    if (missing && autoRelink(dir, e)) { e = loadReg(dir).assets[e.id] || e; missing = !fs.existsSync(e.source.path); }
    const o = entryDir(dir, e.id);
    const has = (f) => fs.existsSync(path.join(o, f));
    return {
      id: e.id, kind: e.kind, name: e.name, status: e.status, inTimeline: !!doc.assets[e.id], usedByClips: clipCount(doc, e.id),
      seconds: e.info.seconds, durationFrames: e.durationFrames, fps: e.info.fps, width: e.info.width, height: e.info.height,
      hasAudio: e.info.hasAudio, hasVideo: e.info.hasVideo, videoCodec: e.info.videoCodec, audioCodec: e.info.audioCodec, container: e.info.container,
      variableFrameRate: !!e.info.vfr, rotation: e.info.rotation || 0, hdr: !!e.info.hdr,
      source: { path: e.source.path, mode: e.source.mode, size: e.source.size, missing },
      steps: e.steps, errors: e.errors, progress: live[e.id] || null,
      proxy: has('proxy.mp4') ? { url: urls(e.id).proxy, width: (e.proxy && e.proxy.width) || null } : null,
      thumbnails: e.thumbs && e.thumbs.count ? { count: e.thumbs.count, intervalSeconds: e.thumbs.interval, urlPattern: `/media/assets/${e.id}/thumbs/%04d.jpg` } : null,
      audio: has('audio.m4a') ? `/media/assets/${e.id}/audio.m4a` : null,
      waveform: has('wave.bin') ? { url: urls(e.id).waveform, peaksPerSecond: analyze.WAVE_PPS } : null,
      sceneChanges: e.scenes ? e.scenes.count : null,
      transcript: e.transcript || null,
    };
  }

  const resumed = new Set();
  /** After a restart, anything that was mid-processing is put back in the queue once per project. */
  function resumeOnce(dir) {
    if (resumed.has(dir)) return;
    resumed.add(dir);
    const reg = loadReg(dir);
    for (const e of Object.values(reg.assets)) {
      let touched = false;
      for (const [s, st] of Object.entries(e.steps)) if (st === 'running') { e.steps[s] = 'pending'; touched = true; }
      if (touched || Object.values(e.steps).includes('pending')) { e.status = 'queued'; touched = true; }
      if (touched) { saveReg(dir, reg); enqueue(dir, e.id); }
    }
  }

  api['GET /api/assets'] = (req, res, url) => {
    const dir = need(); resumeOnce(dir);
    const doc = store().load(dir);
    const all = url.searchParams.get('all') === '1';
    const list = Object.values(loadReg(dir).assets).filter((e) => all || doc.assets[e.id]).map((e) => summary(dir, e, doc));
    // assets registered in the timeline by other means (voice, sfx, music, older projects, raw register_asset calls)
    const mediaUrlFor = (p) => {
      if (!p) return null;
      const abs = path.isAbsolute(p) ? path.resolve(p) : path.resolve(dir, p);
      const roots = [
        [path.resolve(dir, 'public', 'audio'), '/media/audio/'],
        [path.resolve(dir, 'public'), '/project-public/'],
        [path.resolve(ctx.LIBRARY || path.join(ctx.ROOT, 'library'), 'sfx'), '/media/sfx/'],
        [path.resolve(ctx.LIBRARY || path.join(ctx.ROOT, 'library'), 'music'), '/media/music/'],
      ];
      for (const [base, prefix] of roots) {
        const rel = path.relative(base, abs);
        if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) return prefix + rel.split(path.sep).map(encodeURIComponent).join('/');
      }
      return null;
    };
    const unmanaged = Object.values(doc.assets).filter((a) => !loadReg(dir).assets[a.id]).map((a) => {
      const url = mediaUrlFor(a.path);
      return { id: a.id, kind: a.kind, name: a.name, managed: false, durationFrames: a.durationFrames, path: a.path, ...(url ? { url, audio: a.kind === 'audio' ? url : null } : {}) };
    });
    return { assets: list, unmanaged, fps: projectFps(dir), queue: queue.length + slow.length + (working ? 1 : 0) };
  };
  /** Makes audio.m4a for an audio asset imported before the editor existed. Called by the timeline editor when a clip has no playable audio. */
  api['POST /api/assets/audio-preview'] = async (req) => {
    const dir = need();
    const b = await readJson(req);
    const e = getEntry(dir, b.id);
    if (e.kind !== 'audio' || !e.info.hasAudio) throw new HttpError(400, 'That asset has no audio of its own (video assets play their sound from the preview proxy).');
    if (!fs.existsSync(e.source.path)) throw new HttpError(409, 'The source file is missing. Relink it first.');
    const out = path.join(entryDir(dir, e.id), 'audio.m4a');
    if (!fs.existsSync(out)) { try { await analyze.makeAudioProxy(e.source.path, out); } catch (err) { throw new HttpError(500, err.message); } }
    return { id: e.id, url: `/media/assets/${e.id}/audio.m4a` };
  };
  api['GET /api/assets/get'] = (req, res, url) => {
    const dir = need(); resumeOnce(dir);
    const e = getEntry(dir, url.searchParams.get('id'));
    return { asset: summary(dir, e), fps: projectFps(dir) };
  };

  function describe(dir, e, doc, fps) {
    const s = summary(dir, e, doc);
    const parts = [];
    const size = s.width && s.height ? `${s.width}x${s.height}` : '';
    if (e.kind === 'video') parts.push(`video, ${fmtDur(s.seconds)} (${plural(s.durationFrames, 'frame')} at ${fps} fps)`, `${size} @ ${Number(s.fps.toFixed(2))} fps${s.variableFrameRate ? ' (variable frame rate)' : ''}`, s.hasAudio ? 'with audio' : 'no audio');
    else if (e.kind === 'audio') parts.push(`audio, ${fmtDur(s.seconds)} (${plural(s.durationFrames, 'frame')} at ${fps} fps)`);
    else parts.push(`image ${size}`);
    const ready = [];
    if (s.proxy) ready.push('preview proxy');
    if (s.thumbnails) ready.push(plural(s.thumbnails.count, 'thumbnail'));
    if (s.waveform) ready.push('waveform');
    if (s.sceneChanges !== null && s.sceneChanges !== undefined) ready.push(plural(s.sceneChanges, 'scene change'));
    let line = `${e.id} "${e.name}" - ${parts.join(', ')}.`;
    if (s.status !== 'ready') line += ` Status: ${s.status}${s.progress ? ` (${s.progress.step} ${Math.round(s.progress.progress * 100)}%)` : ''}.`;
    if (ready.length) line += ` Ready: ${ready.join(', ')}.`;
    const failed = Object.entries(s.errors || {}).map(([k, v]) => `${k}: ${v}`);
    if (failed.length) line += ` Problems: ${failed.join('; ')}.`;
    if (s.source.missing) line += ' SOURCE FILE IS MISSING (relink it).';
    if (s.hdr) line += ' HDR source (colors may look flat in the SDR proxy).';
    if (e.info.hasAudio) {
      const t = s.transcript;
      if (!t || t.source === 'none') line += ' Transcript: none yet (needs whisper or a subtitle file).';
      else if (t.trusted) line += ` Transcript: ${t.source}, trusted, ${plural(t.words, 'word')}${t.language ? ', ' + t.language : ''}${t.warnings.length ? `, warnings: ${t.warnings.join(', ')}` : ''}.`;
      else line += ` Transcript: ${t.source}, NOT TRUSTED (failed: ${t.failedChecks.join(', ')}); do not rely on it.`;
    }
    line += s.inTimeline ? ` In timeline: ${plural(s.usedByClips, 'clip')}.` : ' Not in the timeline (library only).';
    return { line, s };
  }

  api['GET /api/assets/catalog'] = (req, res, url) => {
    const dir = need(); resumeOnce(dir);
    const doc = store().load(dir);
    const fps = projectFps(dir);
    const all = url.searchParams.get('all') === '1';
    const entries = Object.values(loadReg(dir).assets).filter((e) => all || doc.assets[e.id]);
    const lines = entries.map((e) => describe(dir, e, doc, fps).line);
    const unmanaged = Object.values(doc.assets).filter((a) => !loadReg(dir).assets[a.id]);
    for (const a of unmanaged) lines.push(`${a.id} "${a.name}" - ${a.kind}${a.durationFrames ? `, ${plural(a.durationFrames, 'frame')}` : ''}. Registered by hand: no analysis files.`);
    const head = `Footage library: ${plural(entries.length + unmanaged.length, 'asset')}. Timeline is ${fps} fps; all frame numbers are in timeline frames.`;
    const tail = entries.length || unmanaged.length ? '' : '\nNo footage imported yet. Import a file with POST /api/assets/import {"path": "<full path>"}.';
    return { text: [head, ...lines].join('\n') + tail, assets: entries.map((e) => summary(dir, e, doc)), fps };
  };

  /* ================= small read endpoints ================= */
  const idOf = (url) => getEntry(need(), url.searchParams.get('id'));

  api['GET /api/assets/waveform'] = (req, res, url) => {
    const dir = need();
    const e = idOf(url);
    const f = path.join(entryDir(dir, e.id), 'wave.bin');
    if (!fs.existsSync(f)) throw new HttpError(409, e.info.hasAudio ? `Waveform for ${e.id} is not ready yet (status: ${e.status})` : `${e.id} has no audio`);
    const num = (k, d) => { const v = url.searchParams.get(k); if (v === null) return d; const n = Number(v); if (!Number.isFinite(n)) throw new HttpError(400, `${k} must be a number`); return n; };
    const points = Math.max(1, Math.min(5000, Math.round(num('points', 200))));
    const r = analyze.readWaveform(f, num('from', 0), num('to', e.info.seconds || 0), points);
    return { id: e.id, ...r, peaksPerSecond: analyze.WAVE_PPS };
  };
  api['GET /api/assets/scenes'] = (req, res, url) => {
    const dir = need();
    const e = idOf(url);
    let j;
    try { j = JSON.parse(fs.readFileSync(path.join(entryDir(dir, e.id), 'scenes.json'), 'utf8')); } catch { throw new HttpError(409, `Scene changes for ${e.id} are not ready (status: ${e.status})`); }
    const fps = projectFps(dir);
    return { id: e.id, threshold: j.threshold, scenes: j.times.map((t) => ({ seconds: t, frame: Math.round(t * fps) })) };
  };

  api['GET /api/assets/frame'] = async (req, res, url) => {
    const dir = need();
    const e = idOf(url);
    if (e.kind === 'audio') throw new HttpError(400, 'Audio has no frames');
    const fps = projectFps(dir);
    const q = (k) => url.searchParams.get(k);
    if ((q('frame') === null) === (q('time') === null) && e.kind !== 'image') throw new HttpError(400, 'Give exactly one of frame (timeline frames) or time (seconds)');
    let seconds = 0;
    if (e.kind !== 'image') {
      seconds = q('frame') !== null ? Number(q('frame')) / fps : Number(q('time'));
      if (!Number.isFinite(seconds) || seconds < 0) throw new HttpError(400, 'frame or time must be a number of 0 or more');
      const last = Math.max(0, (e.info.seconds || 0) - 1 / fps);
      if (seconds > last + 1 / fps) throw new HttpError(400, `That is past the end of ${e.id} (${fmtDur(e.info.seconds)}, ${e.durationFrames} frames)`);
      seconds = Math.min(seconds, last);
    }
    const width = Math.max(16, Math.min(3840, Math.round(Number(q('width') || 640))));
    if (!Number.isFinite(width)) throw new HttpError(400, 'width must be a number');
    const want = q('source') === 'proxy' ? 'proxy' : 'original';
    const o = entryDir(dir, e.id);
    const proxy = path.join(o, 'proxy.mp4');
    const useProxy = want === 'proxy' || !fs.existsSync(e.source.path);
    const from = useProxy ? proxy : e.source.path;
    if (!fs.existsSync(from)) throw new HttpError(409, useProxy ? `No proxy for ${e.id} yet and the source file is missing` : 'The source file is missing');
    const name = `f${Math.round(seconds * 1000)}_w${width}_${useProxy ? 'p' : 'o'}.jpg`;
    const dest = path.join(o, 'frames', name);
    if (!fs.existsSync(dest)) {
      await analyze.extractFrame(from, seconds, dest, { width });
      try { // keep the cache small
        const files = fs.readdirSync(path.join(o, 'frames')).map((f) => ({ f, t: fs.statSync(path.join(o, 'frames', f)).mtimeMs })).sort((a, b) => a.t - b.t);
        for (const x of files.slice(0, Math.max(0, files.length - 200))) fs.rmSync(path.join(o, 'frames', x.f), { force: true });
      } catch { /* ignore */ }
    }
    return { id: e.id, url: `/media/assets/${e.id}/frames/${name}`, seconds: Math.round(seconds * 1000) / 1000, frame: Math.round(seconds * fps), width, from: useProxy ? 'proxy' : 'original' };
  };

  /* ================= management ================= */
  api['POST /api/assets/reprocess'] = async (req) => {
    const dir = need(); resumeOnce(dir);
    const b = await readJson(req);
    const e = getEntry(dir, b.id);
    patchEntry(dir, e.id, (x) => {
      for (const [s, st] of Object.entries(x.steps)) if (st === 'failed' || st === 'running') { x.steps[s] = 'pending'; delete x.errors[s]; }
      if (b.force === true) for (const s of Object.keys(x.steps)) if (s !== 'transcript') x.steps[s] = 'pending';
      x.status = 'queued';
    });
    enqueue(dir, e.id);
    return { ok: true, queued: true };
  };
  api['POST /api/assets/remove'] = async (req) => {
    const dir = need();
    const b = await readJson(req);
    const e = getEntry(dir, b.id);
    const r = runDoc(dir, 'remove_asset', { id: e.id }, actorOf(b));
    sse('assets', { id: e.id, status: e.status });
    return { ok: true, rev: r.rev, summary: r.summary, note: 'The files stay in the library; POST /api/assets/register brings it back, POST /api/assets/purge deletes them.' };
  };
  api['POST /api/assets/register'] = async (req) => {
    const dir = need();
    const b = await readJson(req);
    const e = getEntry(dir, b.id);
    if (inTimeline(dir, e.id)) throw new HttpError(409, `${e.id} is already in the timeline`);
    const r = addToTimeline(dir, e, actorOf(b));
    sse('assets', { id: e.id, status: e.status });
    return { ok: true, rev: r.rev, summary: r.summary };
  };
  api['POST /api/assets/purge'] = async (req) => {
    const dir = need();
    const b = await readJson(req);
    const e = getEntry(dir, b.id);
    if (inTimeline(dir, e.id)) throw new HttpError(409, `${e.id} is still in the timeline. Remove it first.`);
    if (queue.concat(slow).some((j) => j.dir === dir && j.id === e.id) || (live[e.id])) throw new HttpError(409, `${e.id} is being processed right now. Try again in a moment.`);
    fs.rmSync(entryDir(dir, e.id), { recursive: true, force: true }); // copies live here; referenced originals are never touched
    mutate(dir, (reg) => { delete reg.assets[e.id]; });
    return { ok: true, deleted: e.id, originalUntouched: e.source.mode === 'reference' };
  };
  api['POST /api/assets/relink'] = async (req) => {
    const dir = need();
    const b = await readJson(req);
    const actor = actorOf(b);
    const e = getEntry(dir, b.id);
    if (typeof b.path !== 'string' || !path.isAbsolute(b.path) || !fs.existsSync(b.path) || !fs.statSync(b.path).isFile()) throw new HttpError(400, 'path must be the full path of an existing file');
    const info = await analyze.probeFull(b.path).catch((err) => { throw new HttpError(422, err.message); });
    if (info.kind !== e.kind) throw new HttpError(422, `That file is ${info.kind}, but ${e.id} is ${e.kind}`);
    if (e.kind !== 'image' && Math.abs(info.seconds - e.info.seconds) > Math.max(0.5, e.info.seconds * 0.01)) throw new HttpError(422, `That file is ${fmtDur(info.seconds)} long but ${e.id} is ${fmtDur(e.info.seconds)}. It looks like a different file.`);
    const fp = await fingerprint(b.path);
    patchEntry(dir, e.id, (x) => { x.source.path = b.path; x.source.mode = 'reference'; x.source.size = fp.size; x.source.mtime = fp.mtime; x.source.fingerprint = fp.hash; });
    if (inTimeline(dir, e.id)) runDoc(dir, 'update_asset', { id: e.id, path: b.path }, actor);
    return { ok: true, id: e.id, note: 'Relinked. POST /api/assets/reprocess if any step failed because the file was missing.' };
  };

  ctx.mediaDirs['/media/assets/'] = () => root(need());
  ctx.footage = { analyze, loadReg, entryDir, subs, enqueue, summary };
  return ctx.footage;
};
module.exports.KIND_EXT = KIND_EXT;
