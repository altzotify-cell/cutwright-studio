'use strict';
// Post-render checks on a produced mp4: frame count, A/V sync, black, frozen picture, silence, loudness.
// These REPORT what is in the file. They are guidance for the agent and the user, not gates, and none of the numbers is tuned to pass.
const { spawn } = require('child_process');

function run(bin, args) {
  return new Promise((resolve, reject) => {
    const p = spawn(bin, args, { windowsHide: true }); let out = '', err = '';
    p.stdout.on('data', (b) => { out += b; }); p.stderr.on('data', (b) => { err += b; });
    p.on('error', reject); p.on('close', (code) => resolve({ code, out, err }));
  });
}
const r1 = (n) => Math.round(n * 10) / 10;
const overlap = (a, b) => Math.max(0, Math.min(a[1], b[1]) - Math.max(a[0], b[0]));
const covered = (span, list) => list.reduce((s, x) => s + overlap(span, x), 0) / Math.max(1e-9, span[1] - span[0]);

async function qc({ ffmpeg, ffprobe, file, expect }) {
  const checks = []; const add = (name, status, detail, data) => checks.push({ name, status, detail, ...(data ? { data } : {}) });
  const pr = await run(ffprobe, ['-v', 'error', '-show_entries', 'stream=codec_type,nb_frames,duration,width,height,r_frame_rate,start_time', '-show_entries', 'format=duration', '-of', 'json', file]);
  let info; try { info = JSON.parse(pr.out); } catch { info = null; }
  if (!info || !info.streams) { add('readable', 'fail', 'The file could not be read by ffprobe.'); return finish(file, checks); }
  const v = info.streams.find((s) => s.codec_type === 'video'); const a = info.streams.find((s) => s.codec_type === 'audio');
  if (!v) { add('readable', 'fail', 'No video stream in the file.'); return finish(file, checks); }
  const fps = expect.fps; const vdur = Number(v.duration) || Number(info.format && info.format.duration) || 0;
  const nb = Number(v.nb_frames) || Math.round(vdur * fps);
  add('frame count', nb === expect.frames ? 'pass' : 'fail', `${nb} frames in the file, ${expect.frames} on the timeline${nb === expect.frames ? '' : ` (${nb - expect.frames > 0 ? '+' : ''}${nb - expect.frames})`}.`, { file: nb, timeline: expect.frames });
  if (expect.width && (Number(v.width) !== expect.width || Number(v.height) !== expect.height)) add('size', 'fail', `File is ${v.width}x${v.height}, expected ${expect.width}x${expect.height}.`);
  else add('size', 'pass', `${v.width}x${v.height}.`);
  if (!a) add('A/V sync', 'warn', 'The file has no audio stream.');
  else {
    const adur = Number(a.duration) || 0; const d = Math.abs(adur - vdur); const off = Math.abs((Number(a.start_time) || 0) - (Number(v.start_time) || 0));
    add('A/V sync', d <= 0.06 && off <= 0.06 ? 'pass' : 'fail', `video ${r1(vdur * 100) / 100}s, audio ${r1(adur * 100) / 100}s, start offset ${r1(off * 1000)} ms.`, { videoSeconds: vdur, audioSeconds: adur });
  }
  // one pass for black, frozen picture, silence and loudness
  const af = [`silencedetect=n=-50dB:d=1`, `ebur128=peak=true:framelog=verbose`].join(',');
  const args = ['-hide_banner', '-nostdin', '-nostats', '-v', 'info', '-i', file, '-vf', 'blackdetect=d=0.5:pix_th=0.10,freezedetect=n=0.003:d=2'];
  if (a) args.push('-af', af);
  args.push('-f', 'null', '-');
  const r = await run(ffmpeg, args);
  const log = r.err;
  if (r.code !== 0) { add('analysis', 'fail', `ffmpeg could not analyse the file: ${log.split('\n').slice(-3).join(' ').trim()}`); return finish(file, checks); }
  const total = vdur || expect.frames / fps;
  // black
  const black = [...log.matchAll(/black_start:([\d.]+)\s+black_end:([\d.]+)/g)].map((m) => [Number(m[1]), Number(m[2])]);
  const unexpectedBlack = black.filter((s) => covered(s, expect.picture) > 0.1);
  if (!black.length) add('black frames', 'pass', 'No black stretch of 0.5 s or more.');
  else if (!unexpectedBlack.length) add('black frames', 'pass', `${black.length} black stretch(es), all where no clip covers the picture: ${black.map((s) => `${r1(s[0])}-${r1(s[1])}s`).join(', ')}.`);
  else add('black frames', 'warn', `Black at ${unexpectedBlack.map((s) => `${r1(s[0])}-${r1(s[1])}s`).join(', ')} where a clip should show a picture. A very dark source is possible; look at a still there.`, { spans: unexpectedBlack });
  // frozen
  const fs0 = [...log.matchAll(/freeze_start:\s*([\d.]+)/g)].map((m) => Number(m[1])); const fe = [...log.matchAll(/freeze_end:\s*([\d.]+)/g)].map((m) => Number(m[1]));
  const frozen = fs0.map((s, i) => [s, fe[i] !== undefined ? fe[i] : total]);
  const unexpectedFrozen = frozen.filter((s) => covered(s, expect.still) < 0.9);
  if (!frozen.length) add('frozen picture', 'pass', 'No picture frozen for 2 s or more.');
  else if (!unexpectedFrozen.length) add('frozen picture', 'pass', `${frozen.length} still stretch(es), all on stills or gaps: ${frozen.map((s) => `${r1(s[0])}-${r1(s[1])}s`).join(', ')}.`);
  else add('frozen picture', 'warn', `Picture does not move at ${unexpectedFrozen.map((s) => `${r1(s[0])}-${r1(s[1])}s`).join(', ')} although moving footage or a scene is there. A static scene is possible; otherwise a clip may have run out of source.`, { spans: unexpectedFrozen });
  if (a) {
    const ss = [...log.matchAll(/silence_start:\s*(-?[\d.]+)/g)].map((m) => Math.max(0, Number(m[1]))); const se = [...log.matchAll(/silence_end:\s*([\d.]+)/g)].map((m) => Number(m[1]));
    const sil = ss.map((s, i) => [s, se[i] !== undefined ? se[i] : total]);
    const odd = sil.filter((s) => covered(s, expect.audible) > 0.8);
    if (!sil.length) add('silence', 'pass', 'No silence of 1 s or more.');
    else if (!odd.length) add('silence', 'pass', `${sil.length} silent stretch(es) of 1 s or more, none under a clip that has sound: ${sil.map((s) => `${r1(s[0])}-${r1(s[1])}s`).join(', ')}.`);
    else add('silence', 'warn', `Silent at ${odd.map((s) => `${r1(s[0])}-${r1(s[1])}s`).join(', ')} where a clip with sound plays (muted track, volume 0, or a quiet source).`, { spans: odd });
    // loudness: the last "Summary" block
    const sum = log.slice(log.lastIndexOf('Summary:'));
    const I = /I:\s+(-?[\d.]+|-inf)\s+LUFS/.exec(sum), LRA = /LRA:\s+([\d.]+)\s+LU/.exec(sum), TP = /Peak:\s+(-?[\d.]+|-inf)\s+dBFS/.exec(sum);
    if (!I) add('loudness', 'warn', 'Could not read the loudness summary.');
    else {
      const li = Number(I[1]), tp = TP ? Number(TP[1]) : null;
      const bad = !Number.isFinite(li) ? 'The mix is silent.' : tp !== null && tp > 0 ? 'True peak is above 0 dBFS (clipping).' : li < -26 ? 'Very quiet for online video (typical target about -14 LUFS).' : li > -8 ? 'Very loud (typical target about -14 LUFS).' : '';
      add('loudness', bad ? 'warn' : 'pass', `${I[1]} LUFS integrated${LRA ? `, range ${LRA[1]} LU` : ''}${TP ? `, true peak ${TP[1]} dBFS` : ''}. ${bad || 'Report only: loudness is not normalised in this build, only limited.'}`, { lufs: Number(I[1]), lra: LRA ? Number(LRA[1]) : null, truePeak: tp });
    }
  }
  return finish(file, checks);
}
function finish(file, checks) {
  const failed = checks.filter((c) => c.status === 'fail').length, warned = checks.filter((c) => c.status === 'warn').length;
  const text = checks.map((c) => `${c.status.toUpperCase().padEnd(4)} ${c.name}: ${c.detail}`).join('\n');
  return { file, ok: failed === 0, failed, warned, checks, text };
}
module.exports = { qc };
