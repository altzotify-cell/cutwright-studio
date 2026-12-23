'use strict';
// Phase 2 tests: import, ffprobe, proxy, thumbnails, waveform, scenes, frames, transcript trust gate, asset lifecycle.
// Needs ffmpeg + ffprobe on PATH. No server: the module is driven through its route handlers.   node tools/footage_test.js
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const { spawnSync } = require('child_process');
const { Readable } = require('stream');

const ff = spawnSync('ffmpeg', ['-version']);
if (ff.status !== 0) { console.log('SKIP footage tests: ffmpeg is not on PATH'); process.exit(0); }

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-foot-'));
const media = path.join(tmp, 'media'); fs.mkdirSync(media);
const lav = (args, out) => { const r = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args, out]); assert.strictEqual(r.status, 0, String(r.stderr)); return out; };

/* ---- test media ---- */
// 6 s, 320x240, 25 fps: red / blue / green (2 s each, hard cuts), audio silent for the first second then a 440 Hz tone
const clip = lav(['-f', 'lavfi', '-i', 'color=c=red:s=320x240:d=2:r=25', '-f', 'lavfi', '-i', 'color=c=blue:s=320x240:d=2:r=25', '-f', 'lavfi', '-i', 'color=c=green:s=320x240:d=2:r=25',
  '-f', 'lavfi', '-i', 'sine=f=440:d=5', '-filter_complex', '[0:v][1:v][2:v]concat=n=3:v=1:a=0[v];[3:a]adelay=1000|1000,apad=whole_dur=6[a]', '-map', '[v]', '-map', '[a]', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest'], path.join(media, 'Interview A.mp4'));
const wav = lav(['-f', 'lavfi', '-i', 'sine=f=300:d=3'], path.join(media, 'music.wav'));
const png = lav(['-f', 'lavfi', '-i', 'color=c=yellow:s=64x48:d=1', '-frames:v', '1'], path.join(media, 'pic.png'));
fs.writeFileSync(path.join(media, 'Interview A.srt'), '1\n00:00:01,000 --> 00:00:03,000\nHello there, this is the first line of the interview.\n\n2\n00:00:03,500 --> 00:00:05,500\nAnd this is the second line, spoken a little later on.\n');
const fake = path.join(media, 'fake.mp4'); fs.writeFileSync(fake, 'this is not a video');

/* ---- harness ---- */
const dir = path.join(tmp, 'proj'); fs.mkdirSync(path.join(dir, 'src', 'compositions'), { recursive: true });
fs.writeFileSync(path.join(dir, 'project.json'), JSON.stringify({ name: 'T', kind: 'blank', width: 1920, height: 1080, fps: 30 }));
class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }
const api = {}; const events = [];
const ctx = { api, sse: (n, d) => events.push([n, d]), HttpError, readJson: async (req) => req.body, log: () => {}, ROOT: tmp, mediaDirs: {}, PROJECT: dir };
ctx.media = require('../media')(path.join(tmp, 'engine'));
ctx.doc = require('../doc')(ctx);
const footage = require('../footage')(ctx);
const call = async (route, { body, query = '', req } = {}) => api[route](req || { body, headers: {} }, {}, new URL('http://x/?' + query));
const fail = async (p, status, re) => { try { await p; } catch (e) { assert.strictEqual(e.status, status, `expected ${status}, got ${e.status}: ${e.message}`); if (re) assert.ok(re.test(e.message), e.message); return e; } assert.fail('expected failure ' + status); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function ready(id, ms = 60000) {
  const t0 = Date.now();
  for (;;) {
    const { asset } = await call('GET /api/assets/get', { query: 'id=' + id });
    if (asset.status === 'ready' || asset.status === 'partial') return asset;
    if (Date.now() - t0 > ms) assert.fail(`${id} did not finish: ${JSON.stringify(asset.steps)}`);
    await sleep(100);
  }
}
const timeline = () => ctx.doc.store.load(dir);

let pass = 0, failed = 0;
const tests = [];
const t = (name, fn) => tests.push([name, fn]);

/* ---- subtitle gate (pure) ---- */
const subs = require('../footage/subs');
t('gate: a sane srt passes', () => {
  const cues = subs.parseSubtitleText(fs.readFileSync(path.join(media, 'Interview A.srt'), 'utf8'), '.srt');
  assert.strictEqual(cues.length, 2);
  const g = subs.gate(cues, 6, { expect: 'english' });
  assert.ok(g.trusted, JSON.stringify(g.fails));
});
t('gate: cues past the end of the video fail', () => {
  const g = subs.gate([{ start: 0, end: 2, text: 'hello there my friend' }, { start: 100, end: 102, text: 'this is far too late' }], 10);
  assert.ok(!g.trusted); assert.ok(g.fails.some((f) => f.name === 'in_range'));
});
t('gate: out-of-order and zero-length cues fail', () => {
  const g = subs.gate([{ start: 5, end: 6, text: 'later line here' }, { start: 1, end: 1, text: 'earlier line here' }], 20);
  assert.ok(g.fails.some((f) => f.name === 'monotonic')); assert.ok(g.fails.some((f) => f.name === 'cue_durations'));
});
t('gate: mojibake is rejected', () => {
  const cues = Array.from({ length: 6 }, (_, i) => ({ start: i * 3, end: i * 3 + 2, text: 'CafÃ© â€œquoteâ€ Ã¼ber' }));
  assert.ok(subs.gate(cues, 20).fails.some((f) => f.name === 'no_mojibake'));
});
t('gate: english expected but Spanish text fails the language check', () => {
  const es = 'que no es lo que los demás piensan pero con una cosa para todos los días por el que de la en el la es de los que'.split(' ');
  const cues = []; for (let i = 0; i < 8; i++) cues.push({ start: i * 4, end: i * 4 + 3, text: es.slice(0, 14).join(' ') + ' y por eso con los demás' });
  assert.ok(subs.gate(cues, 40, { expect: 'english' }).fails.some((f) => f.name === 'language' || f.name === 'script_latin'));
  assert.ok(subs.gate(cues, 40, { expect: 'any' }).trusted);
});
t('gate: whisper low confidence and loops are warnings, not failures', () => {
  const segs = Array.from({ length: 10 }, (_, i) => ({ start: i * 3, end: i * 3 + 2.5, text: 'some words spoken in the clip', avgLogprob: -1.4, noSpeechProb: 0.1, compressionRatio: i === 3 ? 3.1 : 1.5 }));
  const cues = segs.map(({ start, end, text }) => ({ start, end, text }));
  const g = subs.gate(cues, 30, { extraChecks: subs.whisperChecks(segs) });
  assert.ok(g.trusted); assert.ok(g.warns.some((w) => w.name === 'decoder_confidence')); assert.ok(g.warns.some((w) => w.name === 'repetition_risk'));
});
t('subs: vtt, ass and cp1252 bytes parse', () => {
  assert.strictEqual(subs.parseSubtitleText('WEBVTT\n\n00:01.000 --> 00:02.500\n<i>Hi</i> there\n', '.vtt')[0].text, 'Hi there');
  const ass = '[Script Info]\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\nDialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,{\\an8}Hello, world\nDialogue: 0,0:00:03.00,0:00:04.00,Sign,,0,0,0,,{\\p1}m 0 0 l 10 10\n';
  const c = subs.parseSubtitleText(ass, '.ass'); assert.strictEqual(c.length, 1); assert.strictEqual(c[0].text, 'Hello, world');
  assert.strictEqual(subs.decodeBytes(Buffer.from([0x63, 0x61, 0x66, 0xe9])), 'café');
});

/* ---- import + analysis ---- */
let vid, aud, img;
t('import video by path registers it in the timeline with a stable id', async () => {
  const r = await call('POST /api/assets/import', { body: { path: clip } });
  vid = r.asset.id;
  assert.strictEqual(vid, 'vid_1'); assert.strictEqual(r.asset.kind, 'video'); assert.strictEqual(r.duplicate, false);
  assert.strictEqual(r.asset.width, 320); assert.strictEqual(r.asset.height, 240); assert.strictEqual(r.asset.fps, 25);
  assert.ok(r.asset.hasAudio);
  const a = timeline().assets[vid];
  assert.ok(a, 'asset is in the document'); assert.strictEqual(a.durationFrames, 180); // 6 s at the 30 fps project rate
  assert.strictEqual(a.info.width, 320); assert.strictEqual(a.kind, 'video');
});
t('background analysis finishes: proxy, thumbnails, waveform, scenes', async () => {
  const a = await ready(vid);
  assert.strictEqual(a.status, 'ready', JSON.stringify(a.errors));
  assert.ok(fs.existsSync(path.join(dir, '.assets', vid, 'proxy.mp4')));
  assert.strictEqual(a.thumbnails.count, 6); // 1 per second
  assert.ok(fs.existsSync(path.join(dir, '.assets', vid, 'thumbs', '0001.jpg')));
  assert.ok(a.waveform);
  assert.strictEqual(a.sceneChanges, 2, 'two hard cuts');
  const p = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=width,r_frame_rate', '-of', 'csv=p=0', path.join(dir, '.assets', vid, 'proxy.mp4')]);
  assert.ok(/320,/.test(String(p.stdout)), 'proxy is not upscaled past the source width: ' + p.stdout);
});
t('scene changes are reported in seconds and timeline frames', async () => {
  const s = await call('GET /api/assets/scenes', { query: 'id=' + vid });
  assert.strictEqual(s.scenes.length, 2);
  assert.ok(Math.abs(s.scenes[0].seconds - 2) < 0.1 && Math.abs(s.scenes[1].seconds - 4) < 0.1);
  assert.ok(Math.abs(s.scenes[0].frame - 60) <= 3);
});
t('waveform: silent first second, tone afterwards', async () => {
  const w = await call('GET /api/assets/waveform', { query: `id=${vid}&from=0&to=6&points=6` });
  assert.strictEqual(w.points.length, 6);
  assert.ok(w.points[0] < 0.05, 'second 0 is silent: ' + w.points[0]);
  assert.ok(w.points[2] > 0.08, 'second 2 has tone: ' + w.points[2]);
});
t('the sidecar .srt becomes a trusted transcript', async () => {
  const a = (await call('GET /api/assets/get', { query: 'id=' + vid })).asset;
  assert.strictEqual(a.transcript.source, 'sidecar'); assert.ok(a.transcript.trusted); assert.strictEqual(a.transcript.cues, 2);
  const tr = await call('GET /api/assets/transcript', { query: `id=${vid}&from=3&to=6` });
  assert.ok(tr.trusted); assert.strictEqual(tr.cues.length, 1); // cue 1 ends exactly at 3.0, so only cue 2 overlaps 3..6
});
t('importing the same file again returns the same asset', async () => {
  const r = await call('POST /api/assets/import', { body: { path: clip } });
  assert.strictEqual(r.duplicate, true); assert.strictEqual(r.asset.id, vid);
  assert.strictEqual(Object.keys(timeline().assets).length, 1);
});
t('audio and image imports work', async () => {
  aud = (await call('POST /api/assets/import', { body: { path: wav } })).asset; img = (await call('POST /api/assets/import', { body: { path: png } })).asset;
  assert.strictEqual(aud.kind, 'audio'); assert.strictEqual(img.kind, 'image'); assert.ok(/^aud_\d+$/.test(aud.id) && /^img_\d+$/.test(img.id));
  const a = await ready(aud.id), i = await ready(img.id);
  assert.strictEqual(a.status, 'ready', JSON.stringify(a.errors)); assert.ok(a.waveform); assert.strictEqual(a.durationFrames, 90);
  assert.strictEqual(i.status, 'ready', JSON.stringify(i.errors)); assert.strictEqual(i.durationFrames, null); assert.ok(i.thumbnails);
});
t('a file that is not media is refused and leaves nothing behind', async () => {
  const before = JSON.stringify(Object.keys(timeline().assets));
  await fail(call('POST /api/assets/import', { body: { path: fake } }), 422, /could not be read/);
  assert.strictEqual(JSON.stringify(Object.keys(timeline().assets)), before);
  await fail(call('POST /api/assets/import', { body: { path: path.join(media, 'nope.mp4') } }), 404);
  await fail(call('POST /api/assets/import', { body: { path: 'relative/clip.mp4' } }), 400);
  await fail(call('POST /api/assets/import', { body: { path: path.join(media, 'Interview A.srt') } }), 400, /cannot be imported/);
  await fail(call('POST /api/assets/import', { body: { path: media } }), 400, /not a file/);
  const reg = JSON.parse(fs.readFileSync(path.join(dir, '.assets', 'index.json'), 'utf8'));
  assert.strictEqual(Object.keys(reg.assets).length, 3);
  assert.ok(!fs.readdirSync(path.join(dir, '.assets')).some((n) => n.startsWith('incoming_')), 'no stray incoming folders');
});
t('frame extraction: by timeline frame, cached, and range-checked', async () => {
  const f = await call('GET /api/assets/frame', { query: `id=${vid}&frame=75&width=160` }); // 2.5 s -> blue
  assert.ok(f.url.startsWith('/media/assets/vid_1/frames/')); assert.strictEqual(f.frame, 75);
  const file = path.join(dir, '.assets', vid, 'frames', path.basename(f.url));
  assert.ok(fs.statSync(file).size > 100);
  const px = spawnSync('ffmpeg', ['-v', 'error', '-i', file, '-vf', 'scale=1:1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { encoding: 'buffer' }).stdout;
  assert.ok(px[2] > 150 && px[0] < 80, 'blue frame, got rgb ' + [...px]);
  const g = await call('GET /api/assets/frame', { query: `id=${vid}&time=2.5&width=160` });
  assert.strictEqual(g.url, f.url, 'same moment, same cached file');
  await fail(call('GET /api/assets/frame', { query: `id=${vid}&frame=9999` }), 400, /past the end/);
  await fail(call('GET /api/assets/frame', { query: `id=${vid}` }), 400);
  await fail(call('GET /api/assets/frame', { query: `id=${aud.id}&frame=1` }), 400);
});
t('catalog is plain language and names every asset', async () => {
  const c = await call('GET /api/assets/catalog');
  assert.ok(c.text.includes('vid_1') && c.text.includes('"Interview A"') && c.text.includes('Transcript: sidecar, trusted'), c.text);
  assert.ok(c.text.includes('2 scene changes') && c.text.includes('180 frames at 30 fps'), c.text);
  assert.strictEqual(c.assets.length, 3);
});

/* ---- lifecycle ---- */
t('remove is refused while clips use the asset; undo-safe afterwards; files stay', async () => {
  const doc = timeline();
  const v = doc.tracks.find((x) => x.kind === 'video').id;
  const r = ctx.doc.store.execute(dir, { command: 'add_clip', args: { type: 'footage', trackId: v, assetId: vid, start: 0 }, actor: 'agent' });
  assert.strictEqual(timeline().clips.find((c) => c.id === r.result.clipId).duration, 180, 'duration defaults to the asset length');
  const e = await fail(call('POST /api/assets/remove', { body: { id: vid } }), 409); assert.strictEqual(e.code, 'in_use');
  ctx.doc.store.execute(dir, { command: 'delete', args: { clipId: r.result.clipId }, actor: 'agent' });
  await call('POST /api/assets/remove', { body: { id: aud.id, actor: 'agent' } });
  assert.ok(!timeline().assets[aud.id]);
  assert.ok(fs.existsSync(path.join(dir, '.assets', aud.id, 'wave.bin')), 'files stay');
  assert.strictEqual((await call('GET /api/assets')).assets.length, 2);
  assert.strictEqual((await call('GET /api/assets', { query: 'all=1' })).assets.length, 3);
  const last = ctx.doc.store.journal(dir, 1)[0]; assert.ok(/removed asset/.test(JSON.stringify(last)));
});
t('a removed asset can be registered again, then purged only when out of the timeline', async () => {
  await call('POST /api/assets/register', { body: { id: aud.id } });
  assert.ok(timeline().assets[aud.id]);
  await fail(call('POST /api/assets/register', { body: { id: aud.id } }), 409);
  await fail(call('POST /api/assets/purge', { body: { id: aud.id } }), 409, /still in the timeline/);
  await call('POST /api/assets/remove', { body: { id: aud.id } });
  const p = await call('POST /api/assets/purge', { body: { id: aud.id } });
  assert.ok(p.originalUntouched); assert.ok(fs.existsSync(wav), 'the original file is never deleted');
  assert.ok(!fs.existsSync(path.join(dir, '.assets', aud.id)));
  await fail(call('GET /api/assets/get', { query: 'id=' + aud.id }), 404);
});
t('ids are never reused after a purge', async () => {
  const again = lav(['-f', 'lavfi', '-i', 'sine=f=500:d=2'], path.join(media, 'second.wav'));
  const r = await call('POST /api/assets/import', { body: { path: again } });
  assert.ok(r.asset.id !== aud.id && /^aud_\d+$/.test(r.asset.id), r.asset.id);
  assert.ok(Number(r.asset.id.split('_')[1]) > Number(img.id.split('_')[1]));
});
t('a moved source is reported missing, relink checks it is the same media', async () => {
  const mv = lav(['-f', 'lavfi', '-i', 'sine=f=700:d=2'], path.join(media, 'movable.wav'));
  const id = (await call('POST /api/assets/import', { body: { path: mv } })).asset.id; await ready(id);
  const moved = path.join(media, 'moved.wav'); fs.renameSync(mv, moved);
  const g = (await call('GET /api/assets/get', { query: 'id=' + id })).asset; assert.ok(g.source.missing);
  assert.ok((await call('GET /api/assets/catalog')).text.includes('SOURCE FILE IS MISSING'));
  await fail(call('POST /api/assets/relink', { body: { id, path: wav } }), 422, /different file/);
  await call('POST /api/assets/relink', { body: { id, path: moved } });
  assert.ok(!(await call('GET /api/assets/get', { query: 'id=' + id })).asset.source.missing);
  assert.strictEqual(timeline().assets[id].path, moved);
});
t('upload copies the file into the project and de-duplicates by content', async () => {
  const up = lav(['-f', 'lavfi', '-i', 'color=c=white:s=160x120:d=1:r=25', '-pix_fmt', 'yuv420p'], path.join(media, 'drop.mp4'));
  const mk = () => Object.assign(fs.createReadStream(up), { headers: { 'content-length': String(fs.statSync(up).size) } });
  const r = await call('POST /api/assets/upload', { query: 'name=drop.mp4', req: mk() });
  assert.strictEqual(r.asset.source.mode, 'copy'); assert.ok(r.asset.source.path.startsWith(path.join(dir, '.assets', r.asset.id)));
  assert.ok(fs.existsSync(r.asset.source.path)); assert.ok(timeline().assets[r.asset.id].path.startsWith('.assets/'));
  const a = await ready(r.asset.id); assert.strictEqual(a.status, 'ready', JSON.stringify(a.errors));
  const again = await call('POST /api/assets/upload', { query: 'name=drop2.mp4', req: mk() });
  assert.strictEqual(again.duplicate, true); assert.strictEqual(again.asset.id, r.asset.id);
  assert.ok(!fs.readdirSync(path.join(dir, '.assets')).some((n) => n.startsWith('incoming_')));
  await fail(call('POST /api/assets/upload', { query: 'name=evil.exe', req: Readable.from(['x']) }), 400);
});
t('an unreadable upload is rejected and cleaned up', async () => {
  const req = Object.assign(Readable.from([Buffer.from('not media at all')]), { headers: { 'content-length': '16' } });
  await fail(call('POST /api/assets/upload', { query: 'name=broken.mp4', req }), 422);
  assert.ok(!fs.readdirSync(path.join(dir, '.assets')).some((n) => n.startsWith('incoming_')));
});

/* ---- whisper path with a stand-in worker (the real faster-whisper cannot run in CI) ---- */
const py = spawnSync('python3', ['--version']).status === 0 ? 'python3' : null;
const worker = (name, body) => { const f = path.join(tmp, name); fs.writeFileSync(f, body); return f; };
const GOOD = `import json,sys\nprint("PROGRESS 0.5",flush=True)\nsegs=[{"start":1.0,"end":3.0,"text":"Hello there my friend how are you","avgLogprob":-0.3,"noSpeechProb":0.02,"compressionRatio":1.4,"words":[{"w":"Hello","start":1.0,"end":1.4,"p":0.9},{"w":"there","start":1.4,"end":1.8,"p":0.9}]},{"start":3.5,"end":5.5,"text":"I am doing well thank you for asking","avgLogprob":-0.4,"noSpeechProb":0.02,"compressionRatio":1.4,"words":[]}]\njson.dump({"language":"en","languageProbability":0.99,"duration":6,"segments":segs},open(sys.argv[2],"w"))\n`;
const BAD = `import json,sys\nsegs=[{"start":0.0,"end":1.0,"text":"uh uh uh uh uh uh uh uh","avgLogprob":-1.8,"noSpeechProb":0.8,"compressionRatio":3.5,"words":[]},{"start":50,"end":60,"text":"way past the end of the clip","avgLogprob":-1.8,"noSpeechProb":0.8,"compressionRatio":3.5,"words":[]}]\njson.dump({"language":"en","segments":segs},open(sys.argv[2],"w"))\n`;
const MISSING = 'import sys\nprint("faster-whisper is not available", file=sys.stderr)\nsys.exit(2)\n';
async function transcribe(id, body) {
  await call('POST /api/assets/transcribe', { body: { id, ...body } });
  const t0 = Date.now();
  for (;;) { // wait for the queue to drain: the step state alone cannot tell a new run from an old result
    const l = await call('GET /api/assets');
    if (l.queue === 0) return (await call('GET /api/assets/get', { query: 'id=' + id })).asset;
    if (Date.now() - t0 > 30000) assert.fail('transcribe timeout'); await sleep(50);
  }
}
if (py) {
  const clip2 = lav(['-f', 'lavfi', '-i', 'color=c=gray:s=160x120:d=6:r=25', '-f', 'lavfi', '-i', 'sine=f=200:d=6', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest'], path.join(media, 'talk.mp4'));
  let talk;
  t('whisper results are gated and stored with word timings', async () => {
    process.env.CUTWRIGHT_WHISPER_PYTHON = py; process.env.CUTWRIGHT_WHISPER_WORKER = worker('good.py', GOOD);
    talk = (await call('POST /api/assets/import', { body: { path: clip2 } })).asset.id; await ready(talk);
    assert.strictEqual((await call('GET /api/assets/get', { query: 'id=' + talk })).asset.transcript.state, 'needs_whisper');
    const a = await transcribe(talk, { whisper: true, model: 'base' });
    assert.strictEqual(a.transcript.source, 'whisper'); assert.ok(a.transcript.trusted, JSON.stringify(a.transcript));
    const tr = await call('GET /api/assets/transcript', { query: 'id=' + talk });
    assert.strictEqual(tr.words.length, 2); assert.strictEqual(tr.cues.length, 2);
  });
  t('a bad whisper result is stored but flagged NOT TRUSTED', async () => {
    process.env.CUTWRIGHT_WHISPER_WORKER = worker('bad.py', BAD);
    const a = await transcribe(talk, { whisper: true });
    assert.strictEqual(a.transcript.trusted, false); assert.ok(a.transcript.failedChecks.includes('in_range'));
    const tr = await call('GET /api/assets/transcript', { query: 'id=' + talk });
    assert.ok(/NOT TRUSTED/.test(tr.warning)); assert.ok((await call('GET /api/assets/catalog')).text.includes('NOT TRUSTED'));
  });
  t('a missing whisper install gives a plain-language error and no transcript', async () => {
    process.env.CUTWRIGHT_WHISPER_WORKER = worker('missing.py', MISSING);
    const a = await transcribe(talk, { whisper: true });
    assert.strictEqual(a.steps.transcript, 'failed'); assert.ok(/not installed/.test(a.errors.transcript), a.errors.transcript);
    delete process.env.CUTWRIGHT_WHISPER_PYTHON;
    await fail(call('POST /api/assets/transcribe', { body: { id: talk, whisper: true } }), 400, /not installed/);
  });
  t('a subtitle file the user points at is gated too', async () => {
    const good = path.join(media, 'talk.srt'); fs.writeFileSync(good, '1\n00:00:01,000 --> 00:00:03,000\nHello again, this is a proper line of speech.\n\n2\n00:00:03,500 --> 00:00:05,500\nAnd here is another proper line of speech.\n');
    const a = await transcribe(talk, { subtitles: good });
    assert.strictEqual(a.transcript.source, 'user'); assert.ok(a.transcript.trusted);
    await fail(call('POST /api/assets/transcribe', { body: { id: talk, subtitles: path.join(media, 'none.srt') } }), 400);
    await fail(call('POST /api/assets/transcribe', { body: { id: talk, whisper: true, model: 'huge' } }), 400);
  });
}
t('transcribing silent-less assets is refused (no audio)', async () => {
  await fail(call('POST /api/assets/transcribe', { body: { id: img.id } }), 400, /no audio/);
});
t('SSE announces asset changes and the document journal records the registrations', () => {
  assert.ok(events.some(([n, d]) => n === 'assets' && d.id === 'vid_1'));
  const j = ctx.doc.store.journal(dir, 200).map((x) => JSON.stringify(x)).join('\n');
  assert.ok(/registered video asset vid_1/.test(j));
});
t('restart recovery: steps left running go back in the queue', async () => {
  const f = path.join(dir, '.assets', 'index.json');
  const reg = JSON.parse(fs.readFileSync(f, 'utf8'));
  reg.assets[vid].steps.waveform = 'running'; reg.assets[vid].status = 'processing';
  fs.writeFileSync(f, JSON.stringify(reg));
  fs.rmSync(path.join(dir, '.assets', vid, 'wave.bin'));
  // a fresh module instance has no memory of the project, like a restarted server
  const ctx2 = { ...ctx, api: {}, mediaDirs: {} }; ctx2.doc = ctx.doc;
  require('../footage')(ctx2);
  await ctx2.api['GET /api/assets'](null, {}, new URL('http://x/'));
  const t0 = Date.now(); let a;
  for (;;) { a = (await ctx2.api['GET /api/assets/get'](null, {}, new URL('http://x/?id=' + vid))).asset; if (a.steps.waveform === 'done') break; if (Date.now() - t0 > 20000) assert.fail('not resumed: ' + JSON.stringify(a.steps)); await sleep(100); }
  assert.ok(fs.existsSync(path.join(dir, '.assets', vid, 'wave.bin')));
});

t('auto-relink: a missing source is found again (managed copy / same name in media) without the user doing anything', async () => {
  const uniq = lav(['-f', 'lavfi', '-i', 'color=c=purple:s=80x60:d=1', '-frames:v', '1'], path.join(media, 'relink_me.png'));
  const imp = await call('POST /api/assets/import', { body: { path: uniq, copy: true, name: 'relink-me' } });
  const id = imp.asset.id;
  await ready(id);
  const regFile = path.join(dir, '.assets', 'index.json');
  const reg = JSON.parse(fs.readFileSync(regFile, 'utf8'));
  const real = reg.assets[id].source.path;
  assert.ok(fs.existsSync(real));
  // break the registry: point at a path that does not exist (what a stale/relative path looks like)
  reg.assets[id].source.path = path.join(tmp, 'gone', 'source.png');
  fs.writeFileSync(regFile, JSON.stringify(reg));
  const list = await call('GET /api/assets');
  const a = list.assets.find((x) => x.id === id);
  assert.strictEqual(a.source.missing, false, 'should have relinked to the copy in .assets/');
  assert.ok(fs.existsSync(a.source.path));
});

(async () => {
  for (const [name, fn] of tests) {
    try { await fn(); pass++; console.log('  ok  ' + name); } catch (e) { failed++; console.log('FAIL  ' + name + '\n      ' + (e && e.message)); }
  }
  console.log(`\n${pass} passed, ${failed} failed`);
  fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(failed ? 1 : 0);
})();
