'use strict';
/*
 * Footage analysis: every function takes absolute paths and returns plain data. No project or document knowledge here.
 * ffmpeg is only ever run with an argument ARRAY (never a shell string).
 */
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

module.exports = function createAnalyze(media) {
  const need = (name) => {
    const b = media.findBin(name);
    if (!b) throw new Error(`${name} was not found. Install ffmpeg (https://ffmpeg.org) or click "Install dependencies" first.`);
    return b;
  };

  /** Runs a binary, collecting stdout (as Buffer, capped) and stderr text. Resolves { code, stdout, stderr }. */
  function run(bin, args, { signal, onStderr, maxOut = 50 * 1024 * 1024, onStdout } = {}) {
    return new Promise((resolve, reject) => {
      const p = spawn(bin, args, { windowsHide: true });
      const out = []; let outLen = 0; let err = '';
      p.stdout.on('data', (d) => { if (onStdout) onStdout(d); else if (outLen < maxOut) { out.push(d); outLen += d.length; } });
      p.stderr.on('data', (d) => { const s = d.toString(); err = (err + s).slice(-200000); if (onStderr) onStderr(s); });
      p.on('error', reject);
      p.on('close', (code) => resolve({ code, stdout: Buffer.concat(out), stderr: err }));
      if (signal) signal.addEventListener('abort', () => { try { p.kill(); } catch { /* gone */ } });
    });
  }
  const ffArgs = (a) => ['-hide_banner', '-nostdin', '-y', '-loglevel', 'error', ...a];
  const lastLines = (s, n = 3) => s.split('\n').filter(Boolean).slice(-n).join(' ');

  /* ---------- probe ---------- */
  const rate = (s) => {
    if (!s) return 0;
    const pick = (v) => { const [n, d] = String(v || '0/1').split('/').map(Number); return d ? n / d : 0; };
    const avg = pick(s.avg_frame_rate), r = pick(s.r_frame_rate);
    return avg > 0 ? avg : r;
  };

  /**
   * ffprobe -> { kind, seconds, width, height, fps, vfr, rotation, hasVideo, hasAudio, sampleRate, channels,
   *              videoCodec, audioCodec, container, bitRate, hdr, subtitleStreams: [{index, codec, lang, text}] }
   * kind: 'video' | 'audio' | 'image'. Throws a plain-language Error if the file is not readable media.
   */
  async function probeFull(file) {
    const r = await run(need('ffprobe'), ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', file]);
    if (r.code !== 0) throw new Error(`${path.basename(file)} could not be read as media${r.stderr ? ` (${lastLines(r.stderr, 1)})` : ''}`);
    let j; try { j = JSON.parse(r.stdout.toString()); } catch { throw new Error(`${path.basename(file)}: ffprobe gave unreadable output`); }
    const streams = j.streams || [];
    const v = streams.find((s) => s.codec_type === 'video' && !(s.disposition && s.disposition.attached_pic));
    const a = streams.find((s) => s.codec_type === 'audio');
    if (!v && !a) throw new Error(`${path.basename(file)} has no video or audio stream`);
    const fmt = j.format || {};
    const fname = String(fmt.format_name || '');
    const isImage = !!v && !a && /(^|,)(image2|png_pipe|jpeg_pipe|webp_pipe|bmp_pipe|tiff_pipe|svg_pipe)(,|$)/.test(fname);
    let rotation = 0;
    for (const sd of (v && v.side_data_list) || []) if (typeof sd.rotation === 'number') rotation = ((Math.round(sd.rotation) % 360) + 360) % 360;
    if (v && v.tags && v.tags.rotate) rotation = ((Number(v.tags.rotate) % 360) + 360) % 360;
    let width = v ? Number(v.width) || 0 : 0, height = v ? Number(v.height) || 0 : 0;
    if (rotation === 90 || rotation === 270) [width, height] = [height, width];
    const seconds = Number(fmt.duration) || (v && Number(v.duration)) || (a && Number(a.duration)) || 0;
    const fps = rate(v);
    const rfr = v ? (() => { const [n, d] = String(v.r_frame_rate || '0/1').split('/').map(Number); return d ? n / d : 0; })() : 0;
    const vfr = !!v && fps > 0 && rfr > 0 && Math.abs(rfr - fps) / fps > 0.02;
    const kind = isImage ? 'image' : (v ? 'video' : 'audio');
    return {
      kind, seconds: kind === 'image' ? 0 : seconds, width, height, fps: kind === 'image' ? 0 : fps, vfr, rotation,
      hasVideo: !!v, hasAudio: !!a, sampleRate: a ? Number(a.sample_rate) || 0 : 0, channels: a ? a.channels || 0 : 0,
      videoCodec: v ? v.codec_name : '', audioCodec: a ? a.codec_name : '', container: fname.split(',')[0] || '',
      bitRate: Number(fmt.bit_rate) || 0,
      hdr: !!v && /smpte2084|arib-std-b67/.test(String(v.color_transfer || '')),
      subtitleStreams: streams.filter((s) => s.codec_type === 'subtitle').map((s) => ({
        index: s.index, codec: s.codec_name || '', lang: (s.tags && s.tags.language) || '',
        text: !/(hdmv_pgs|dvd_subtitle|dvb_subtitle|xsub|pgssub|vobsub)/.test(s.codec_name || ''),
      })),
    };
  }

  /* ---------- proxy + thumbnails (one decode pass) ---------- */
  /** Thumbnail spacing in seconds: about 60 across a short clip, at most 160 for a long one. */
  function thumbInterval(seconds) {
    return Math.max(1, Math.ceil(seconds / 160));
  }

  /**
   * Makes proxy.mp4 (constant frame rate, frequent keyframes so scrubbing is quick) and thumbs/NNNN.jpg.
   * onProgress(0..1) is reported from ffmpeg's out_time.
   */
  async function makeProxyAndThumbs(src, info, outDir, { proxyWidth = 640, signal, onProgress, withProxy = true, withThumbs = true } = {}) {
    if (!info.hasVideo) return { proxy: false, thumbs: 0 };
    const thumbsDir = path.join(outDir, 'thumbs');
    fs.mkdirSync(outDir, { recursive: true });
    const proxyTmp = path.join(outDir, 'proxy.partial.mp4');
    const interval = thumbInterval(info.seconds || 0);
    const w = Math.min(proxyWidth, info.width || proxyWidth);
    const evenW = w - (w % 2);
    const args = ['-i', src];
    if (withProxy) {
      args.push('-map', '0:v:0');
      if (info.hasAudio) args.push('-map', '0:a:0');
      args.push('-vf', `scale=${evenW}:-2`, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '28', '-g', '15', '-pix_fmt', 'yuv420p',
        '-fps_mode', 'cfr', '-r', String(Math.round((info.fps || 30) * 1000) / 1000));
      if (info.hasAudio) args.push('-c:a', 'aac', '-b:a', '96k', '-ac', '2');
      else args.push('-an');
      args.push('-sn', '-dn', '-movflags', '+faststart', proxyTmp);
    }
    if (withThumbs && info.seconds > 0) {
      fs.rmSync(thumbsDir, { recursive: true, force: true });
      fs.mkdirSync(thumbsDir, { recursive: true });
      args.push('-map', '0:v:0', '-vf', `fps=1/${interval},scale=160:-2`, '-q:v', '6', '-an', '-sn', '-dn', path.join(thumbsDir, '%04d.jpg'));
    }
    if (!withProxy && !(withThumbs && info.seconds > 0)) return { proxy: false, thumbs: 0 };
    args.push('-progress', 'pipe:1');
    let total = info.seconds || 0;
    let buf = '';
    const r = await run(need('ffmpeg'), ffArgs(args), {
      signal,
      onStdout: (d) => {
        buf += d.toString();
        const lines = buf.split('\n'); buf = lines.pop();
        for (const l of lines) {
          const m = /^out_time_us=(\d+)/.exec(l);
          if (m && total > 0 && onProgress) onProgress(Math.min(0.99, Number(m[1]) / 1e6 / total));
        }
      },
    });
    if (r.code !== 0) { fs.rmSync(proxyTmp, { force: true }); throw new Error('Proxy/thumbnail pass failed: ' + lastLines(r.stderr)); }
    if (withProxy) fs.renameSync(proxyTmp, path.join(outDir, 'proxy.mp4'));
    let thumbs = 0;
    try { thumbs = fs.readdirSync(thumbsDir).filter((f) => f.endsWith('.jpg')).length; } catch { /* none */ }
    if (onProgress) onProgress(1);
    return { proxy: withProxy, thumbs, thumbInterval: interval };
  }

  /* ---------- waveform ---------- */
  const WAVE_PPS = 25; // peaks per second
  const WAVE_RATE = 8000;

  /** Writes wave.bin: one byte (0..255, peak amplitude) per 1/25 s. Streams audio, so memory stays flat for long files. */
  async function makeWaveform(src, outFile, { signal } = {}) {
    const bucket = WAVE_RATE / WAVE_PPS; // 320 samples
    fs.mkdirSync(path.dirname(outFile), { recursive: true });
    const peaks = [];
    let cur = 0, inBucket = 0, carry = null;
    const r = await run(need('ffmpeg'), ffArgs(['-i', src, '-vn', '-map', '0:a:0', '-ac', '1', '-ar', String(WAVE_RATE), '-f', 's16le', '-']), {
      signal,
      onStdout: (d) => {
        let b = d;
        if (carry) { b = Buffer.concat([carry, d]); carry = null; }
        const usable = b.length - (b.length % 2);
        if (usable !== b.length) carry = b.subarray(usable);
        for (let i = 0; i < usable; i += 2) {
          const v = Math.abs(b.readInt16LE(i));
          if (v > cur) cur = v;
          if (++inBucket === bucket) { peaks.push(Math.min(255, Math.round(cur / 32768 * 255))); cur = 0; inBucket = 0; }
        }
      },
    });
    if (r.code !== 0) throw new Error('Waveform failed: ' + lastLines(r.stderr));
    if (inBucket > 0) peaks.push(Math.min(255, Math.round(cur / 32768 * 255)));
    fs.writeFileSync(outFile, Buffer.from(peaks));
    return { points: peaks.length, pps: WAVE_PPS };
  }

  /** Reads wave.bin and returns `points` values in 0..1 for the span [from,to] seconds (max-pooled). */
  function readWaveform(file, from, to, points) {
    const buf = fs.readFileSync(file);
    const total = buf.length / WAVE_PPS;
    const a = Math.max(0, Math.min(total, from)), b = Math.max(a, Math.min(total, to));
    const i0 = Math.floor(a * WAVE_PPS), i1 = Math.max(i0 + 1, Math.ceil(b * WAVE_PPS));
    const n = Math.max(1, Math.min(points, i1 - i0));
    const out = [];
    for (let k = 0; k < n; k++) {
      const s = i0 + Math.floor((k * (i1 - i0)) / n), e = Math.max(s + 1, i0 + Math.floor(((k + 1) * (i1 - i0)) / n));
      let m = 0; for (let i = s; i < e && i < buf.length; i++) if (buf[i] > m) m = buf[i];
      out.push(Math.round(m / 255 * 1000) / 1000);
    }
    return { from: a, to: b, points: out };
  }

  /* ---------- scene changes ---------- */
  /** Hard-cut / big-change timestamps in seconds, found on the (small) proxy. Capped at 2000. */
  async function detectScenes(file, { threshold = 0.35, signal } = {}) {
    const times = [];
    let buf = '';
    const parse = (chunk) => {
      buf += chunk;
      const lines = buf.split('\n'); buf = lines.pop();
      for (const l of lines) {
        const m = /pts_time:([0-9.]+)/.exec(l);
        if (m && times.length < 2000) times.push(Math.round(Number(m[1]) * 1000) / 1000);
      }
    };
    const r = await run(need('ffmpeg'), ['-hide_banner', '-nostdin', '-i', file, '-an', '-sn', '-vf', `scale=320:-2,select='gt(scene\\,${threshold})',showinfo`, '-f', 'null', '-'], { signal, onStderr: parse });
    if (r.code !== 0) throw new Error('Scene detection failed: ' + lastLines(r.stderr));
    return times;
  }

  /* ---------- single frame ---------- */
  /** Extracts one JPEG at `seconds`. Seeking before -i with re-encode is frame-accurate. */
  /** audio.m4a: a small AAC copy so the browser can play audio-only assets (the original may be a format browsers cannot play). */
  async function makeAudioProxy(src, outFile, { signal } = {}) {
    fs.mkdirSync(path.dirname(outFile), { recursive: true });
    const tmp = outFile + '.partial.m4a';
    const r = await run(need('ffmpeg'), ffArgs(['-i', src, '-vn', '-map', '0:a:0', '-c:a', 'aac', '-b:a', '96k', '-ac', '2', '-movflags', '+faststart', tmp]), { signal });
    if (r.code !== 0) { fs.rmSync(tmp, { force: true }); throw new Error('Audio preview failed: ' + lastLines(r.stderr)); }
    fs.renameSync(tmp, outFile);
  }

  async function extractFrame(src, seconds, outFile, { width = 640, signal } = {}) {
    fs.mkdirSync(path.dirname(outFile), { recursive: true });
    const w = Math.max(16, Math.min(3840, Math.round(width)));
    const r = await run(need('ffmpeg'), ffArgs(['-ss', String(Math.max(0, seconds)), '-i', src, '-frames:v', '1', '-vf', `scale='min(${w},iw)':-2`, '-q:v', '3', outFile]), { signal });
    if (r.code !== 0 || !fs.existsSync(outFile)) throw new Error('Frame extraction failed: ' + lastLines(r.stderr));
  }

  /** Cuts 16 kHz mono PCM for the speech model. */
  async function extractSpeechWav(src, outFile, { signal } = {}) {
    const r = await run(need('ffmpeg'), ffArgs(['-i', src, '-vn', '-map', '0:a:0', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', outFile]), { signal });
    if (r.code !== 0) throw new Error('Audio extraction failed: ' + lastLines(r.stderr));
  }

  /** Extracts one embedded text subtitle stream as SRT text. */
  async function extractSubtitleStream(src, streamIndex, outFile, { signal } = {}) {
    const r = await run(need('ffmpeg'), ffArgs(['-i', src, '-map', `0:${streamIndex}`, '-c:s', 'srt', outFile]), { signal });
    if (r.code !== 0) throw new Error('Subtitle extraction failed: ' + lastLines(r.stderr));
  }

  return { probeFull, makeAudioProxy, makeProxyAndThumbs, makeWaveform, readWaveform, detectScenes, extractFrame, extractSpeechWav, extractSubtitleStream, thumbInterval, WAVE_PPS };
};
