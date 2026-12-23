'use strict';
/*
 * Shared audio/video helpers for the optional Voice and Export modules.
 * ffmpeg / ffprobe: the full system install is preferred (see findBin); Remotion's bundled binaries are the fallback.
 */
const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const IS_WIN = process.platform === 'win32';

module.exports = function createMedia(engineDir) {
  // engineDir: where node_modules (and Remotion's bundled ffmpeg) live. A string or a function returning one.
  const ENGINE = () => (typeof engineDir === 'function' ? engineDir() : engineDir);
  const cache = {};

  /*
   * Cutwright Studio prefers the FULL ffmpeg/ffprobe on the system (env override, then PATH): the editor needs afade,
   * alimiter, qtrle, alphaextract and loudnorm, which Remotion's bundled build lacks. The bundled binaries stay as a
   * fallback so the older Pastecut features keep working; the doctor reports when that fallback is in use.
   */
  const sources = {};
  function resolveBin(name) {
    const exe = name + (IS_WIN ? '.exe' : '');
    const up = name.toUpperCase();
    const envPath = process.env['CUTWRIGHT_' + up] || process.env['PASTECUT_' + up];
    if (envPath && fs.existsSync(envPath)) return { path: envPath, source: 'env' };
    try {
      const r = spawnSync(name, ['-version'], { windowsHide: true });
      if (r.status === 0) return { path: name, source: 'system' };
    } catch { /* not on PATH */ }
    try {
      const base = path.join(ENGINE(), 'node_modules', '@remotion');
      for (const d of fs.readdirSync(base)) {
        if (!d.startsWith('compositor-')) continue;
        const p = path.join(base, d, exe);
        if (fs.existsSync(p)) return { path: p, source: 'bundled' };
      }
    } catch { /* dependencies not installed yet */ }
    return null;
  }

  function findBin(name) {
    if (cache[name]) return cache[name];
    const r = resolveBin(name);
    if (!r) return null;
    cache[name] = r.path;
    sources[name] = r.source;
    return r.path;
  }

  /** Which binary is in use and where it came from: { path, source: 'env' | 'system' | 'bundled' } or null. */
  function binInfo(name) {
    const p = findBin(name);
    return p ? { path: p, source: sources[name] } : null;
  }

  /** Runs ffmpeg with an argument ARRAY (never a shell string). Resolves { code, stderr }. */
  function ff(args, opts = {}) {
    return new Promise((resolve, reject) => {
      const bin = findBin('ffmpeg');
      if (!bin) return reject(new Error('ffmpeg was not found. Click "Install dependencies" first (Remotion brings its own ffmpeg).'));
      const p = spawn(bin, ['-hide_banner', '-nostdin', '-y', '-loglevel', 'error', ...args], { windowsHide: true });
      let err = '';
      p.stderr.on('data', (d) => { err += d.toString(); });
      p.on('error', reject);
      p.on('close', (code) => {
        if (code === 0) resolve({ code, stderr: err });
        else reject(new Error('ffmpeg failed: ' + err.split('\n').filter(Boolean).slice(-3).join(' ')));
      });
      if (opts.signal) opts.signal.addEventListener('abort', () => { try { p.kill(); } catch { /* gone */ } });
    });
  }

  /** ffprobe -> { duration, fps, width, height, hasAudio, hasVideo, sampleRate, channels, frames } */
  function probe(file) {
    const bin = findBin('ffprobe');
    if (!bin) throw new Error('ffprobe was not found. Click "Install dependencies" first.');
    const r = spawnSync(bin, ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', file], { windowsHide: true, maxBuffer: 20 * 1024 * 1024 });
    if (r.status !== 0) throw new Error('Could not read ' + path.basename(file));
    const j = JSON.parse(r.stdout.toString());
    const v = (j.streams || []).find((s) => s.codec_type === 'video' && !(s.disposition && s.disposition.attached_pic));
    const a = (j.streams || []).find((s) => s.codec_type === 'audio');
    const rate = (s) => {
      if (!s) return 0;
      const [n, d] = String(s.avg_frame_rate && s.avg_frame_rate !== '0/0' ? s.avg_frame_rate : s.r_frame_rate || '0/1').split('/').map(Number);
      return d ? n / d : 0;
    };
    const duration = Number((j.format && j.format.duration) || (v && v.duration) || (a && a.duration) || 0);
    return {
      duration,
      fps: rate(v),
      width: v ? v.width : 0,
      height: v ? v.height : 0,
      hasVideo: !!v,
      hasAudio: !!a,
      sampleRate: a ? Number(a.sample_rate) : 0,
      channels: a ? a.channels : 0,
      frames: v && v.nb_frames && v.nb_frames !== 'N/A' ? Number(v.nb_frames) : Math.round(duration * (rate(v) || 30)),
    };
  }

  return { findBin, binInfo, ff, probe };
};
