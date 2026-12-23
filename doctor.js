'use strict';
/*
 * Doctor: checks that this PC can run Cutwright Studio.
 *   - In the app:  GET /api/doctor   (and the Doctor card on the Setup tab)
 *   - From a shell: node doctor.js   (exit code 1 when a REQUIRED check fails)
 *
 * REQUIRED = the editor cannot do its job without it. OPTIONAL = a feature (voice, transcripts) needs it.
 * The full ffmpeg is required: Remotion's bundled ffmpeg lacks afade, alimiter, qtrle, alphaextract.
 */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const IS_WIN = process.platform === 'win32';

const NEED_FILTERS = [
  ['afade', 'audio fades'],
  ['alimiter', 'audio limiter'],
  ['loudnorm', 'loudness normalising'],
  ['amix', 'mixing audio tracks'],
  ['sidechaincompress', 'music ducking'],
  ['alphaextract', 'transparency from overlays'],
  ['alphamerge', 'transparency for overlays'],
  ['overlay', 'compositing overlays onto footage'],
  ['subtitles', 'burned-in captions (ASS)'],
];
const NEED_ENCODERS = [
  ['libx264', 'H.264 video'],
  ['aac', 'AAC audio'],
  ['qtrle', 'MOV with transparency'],
  ['prores_ks', 'ProRes video'],
];

function listOf(bin, flag) {
  const r = spawnSync(bin, ['-hide_banner', flag], { windowsHide: true, maxBuffer: 20 * 1024 * 1024 });
  if (r.status !== 0) return null;
  const names = new Set();
  for (const line of r.stdout.toString().split('\n')) {
    // " T.. afade  A->A  Fade in/out input audio"  /  " V....D libx264  H.264 ..."
    const m = /^\s[A-Z.|]{2,}\s+(\S+)/.exec(line);
    if (m) names.add(m[1]);
  }
  return names;
}

function versionLine(bin) {
  try {
    const r = spawnSync(bin, ['-version'], { windowsHide: true });
    return r.status === 0 ? r.stdout.toString().split('\n')[0].trim() : '';
  } catch { return ''; }
}

function findPython() {
  for (const c of IS_WIN ? ['py', 'python'] : ['python3', 'python']) {
    try {
      const r = spawnSync(c, ['--version'], { windowsHide: true });
      if (r.status === 0) return { cmd: c, version: (r.stdout.toString() || r.stderr.toString()).trim() };
    } catch { /* next */ }
  }
  return null;
}

/** Parses `py -0p` output (Windows launcher). Handles both " -V:3.12   C:\\...\\python.exe" and " -3.12-64   C:\\..." lines. */
function parsePyLauncher(text) {
  const out = new Set();
  for (const line of String(text).split(/\r?\n/)) {
    const m = /^\s*(?:-V:|-)(\d+\.\d+)/.exec(line);
    if (m) out.add(m[1]);
  }
  return [...out];
}

/** Every Python 3.x minor version we can find on this PC, e.g. ['3.14', '3.12']. */
function findPythonVersions() {
  const found = new Set();
  if (IS_WIN) {
    try {
      const r = spawnSync('py', ['-0p'], { windowsHide: true });
      if (r.status === 0) for (const v of parsePyLauncher(r.stdout.toString() + r.stderr.toString())) found.add(v);
    } catch { /* no launcher */ }
  }
  for (const v of ['3.10', '3.11', '3.12', '3.13', '3.14', '3.15']) {
    try { if (spawnSync(IS_WIN ? 'python' + v : 'python' + v, ['--version'], { windowsHide: true }).status === 0) found.add(v); } catch { /* absent */ }
  }
  const def = findPython();
  const m = def && /(\d+\.\d+)\.\d+/.exec(def.version);
  if (m) found.add(m[1]);
  return [...found].sort((a, b) => Number(b.split('.')[1]) - Number(a.split('.')[1]));
}

// The voice installer (voice/setup_voice.py) looks for these, in this order; Chatterbox needs 3.10 or 3.11.
const VOICE_PY = ['3.12', '3.11', '3.13', '3.10'];

function runDoctor({ media, engineDir }) {
  const checks = [];
  const add = (id, label, level, ok, detail, fix) => checks.push({ id, label, level, ok: !!ok, detail: detail || '', fix: ok ? '' : (fix || '') });

  // Node
  const major = Number(process.versions.node.split('.')[0]);
  add('node', 'Node.js 18 or newer', 'required', major >= 18, 'Node ' + process.version, 'Install the LTS version from https://nodejs.org, then start again.');

  // Engine (Remotion)
  let remotion = '';
  try { remotion = JSON.parse(fs.readFileSync(path.join(engineDir, 'node_modules', 'remotion', 'package.json'), 'utf8')).version; } catch { /* not installed */ }
  add('engine', 'Remotion engine installed', 'required', !!remotion, remotion ? 'Remotion ' + remotion : 'engine/node_modules is missing', 'Click "Install dependencies" at the top of the app.');

  // ffmpeg / ffprobe
  const ff = media.binInfo('ffmpeg');
  const fp = media.binInfo('ffprobe');
  add('ffprobe', 'ffprobe found', 'required', !!fp, fp ? `${fp.path} (${fp.source})` : 'not found', 'Install a full ffmpeg build (it includes ffprobe), or set CUTWRIGHT_FFPROBE to its path.');
  add('ffmpeg', 'ffmpeg found', 'required', !!ff, ff ? `${ff.path} (${ff.source}) ${versionLine(ff.path)}` : 'not found', 'Install a full ffmpeg build and put it on PATH (Windows: winget install Gyan.FFmpeg). Or set CUTWRIGHT_FFMPEG to its path.');
  let full = false;
  if (ff) {
    full = ff.source !== 'bundled';
    const filters = listOf(ff.path, '-filters');
    const encoders = listOf(ff.path, '-encoders');
    if (!filters || !encoders) {
      add('ffmpeg-full', 'ffmpeg is the FULL build', 'required', false, 'could not list its filters and encoders', 'Install a full ffmpeg build and put it on PATH.');
    } else {
      const missF = NEED_FILTERS.filter(([n]) => !filters.has(n));
      const missE = NEED_ENCODERS.filter(([n]) => !encoders.has(n));
      full = full && !missF.length && !missE.length;
      const miss = [...missF.map(([n, why]) => `filter ${n} (${why})`), ...missE.map(([n, why]) => `encoder ${n} (${why})`)];
      const detail = miss.length
        ? 'missing: ' + miss.join(', ')
        : `all ${NEED_FILTERS.length} filters and ${NEED_ENCODERS.length} encoders present` + (ff.source === 'bundled' ? '' : '');
      add('ffmpeg-full', 'ffmpeg is the FULL build', 'required', !miss.length && ff.source !== 'bundled',
        ff.source === 'bundled' ? `only Remotion's bundled ffmpeg was found. ${detail}` : detail,
        'Install a full ffmpeg build (Windows: winget install Gyan.FFmpeg, then restart), or set CUTWRIGHT_FFMPEG to its path.');
    }
  }

  // Browser for Remotion
  const envBrowser = process.env.PASTECUT_BROWSER;
  let browser = '';
  if (envBrowser && fs.existsSync(envBrowser)) browser = envBrowser + ' (PASTECUT_BROWSER)';
  else {
    try {
      const dir = path.join(engineDir, 'node_modules', '.remotion');
      const hit = fs.readdirSync(dir).find((d) => /chrome/i.test(d));
      if (hit) browser = path.join(dir, hit);
    } catch { /* not downloaded yet */ }
  }
  add('browser', 'Browser for Remotion renders', 'optional', !!browser,
    browser || 'not downloaded yet (Remotion fetches Chrome Headless Shell on the first render, needs internet once)',
    'Nothing to do: the first render downloads it. Offline PC: set PASTECUT_BROWSER to a Chrome path.');

  // Python (voice, Whisper)
  const py = findPython();
  add('python', 'Python 3.10+ (voice and transcripts)', 'optional', !!py, py ? py.version : 'not found', 'Install Python 3.10 or newer from python.org (tick "Add python.exe to PATH") if you want voice or Whisper.');

  const pys = findPythonVersions();
  const okPy = pys.filter((v) => VOICE_PY.includes(v));
  add('python-voice', 'A Python the voice engines support (3.10 to 3.13)', 'optional', okPy.length > 0,
    okPy.length ? `found ${okPy.join(', ')}` + (okPy.includes('3.10') || okPy.includes('3.11') ? '' : ' (Chatterbox needs 3.10 or 3.11)') : `found ${pys.join(', ') || 'none'}; the voice engines are set up for 3.10 to 3.13, so voice install may fail on a newer Python`,
    'Install Python 3.12 next to your current one (Windows: winget install Python.Python.3.12; Chatterbox: winget install Python.Python.3.11). Both can stay installed together.');

  const required = checks.filter((c) => c.level === 'required');
  return {
    ok: required.every((c) => c.ok),
    requiredFailed: required.filter((c) => !c.ok).map((c) => c.id),
    fullFfmpeg: full,
    ffmpeg: ff,
    remotion,
    platform: process.platform + ' ' + process.arch,
    checks,
  };
}

function register(ctx) {
  ctx.api['GET /api/doctor'] = () => runDoctor({ media: ctx.media, engineDir: ctx.ENGINE });
}
register.runDoctor = runDoctor;
register.parsePyLauncher = parsePyLauncher;
register.findPythonVersions = findPythonVersions;
module.exports = register;

if (require.main === module) {
  const createMedia = require('./media');
  const engineDir = path.join(__dirname, 'engine');
  const rep = runDoctor({ media: createMedia(engineDir), engineDir });
  for (const c of rep.checks) {
    console.log(`${c.ok ? 'OK  ' : c.level === 'required' ? 'FAIL' : 'warn'}  ${c.label}: ${c.detail}`);
    if (c.fix) console.log('      fix: ' + c.fix);
  }
  console.log(rep.ok ? '\nDoctor: ready.' : '\nDoctor: required checks failed: ' + rep.requiredFailed.join(', '));
  process.exit(rep.ok ? 0 : 1);
}
