'use strict';
/*
 * Transcript sources and the trust gate (gameplan Phase 2, ported from legacy cutwright/subs.py).
 *
 * Ladder, highest trust first:
 *   1. a subtitle file the user points at
 *   2. a sidecar next to the video (film.mp4 -> film.srt / .vtt / .ass)
 *   3. a TEXT subtitle track embedded in the container
 *   4. nothing usable -> "needs_whisper". We never invent a transcript.
 *
 * A transcript is not trusted because we produced it; it is trusted because it survives the same structural
 * checks a downloaded .srt has to survive. Whisper output goes through the same gate, plus three warnings
 * derived from the model's own confidence (see whisperChecks).
 *
 * Cue shape: { start, end, text } in seconds.
 */
const fs = require('fs');
const path = require('path');

const SRT_EXTS = ['.srt', '.vtt', '.ass', '.ssa'];

/* ---------- decoding ---------- */
const MOJIBAKE = /(Ã[\x80-\xbf]|â€|Ð[\x80-\xbf]|Ñ[\x80-\xbf]|Â[\x80-\xbf])/g;

function decodeBytes(buf) {
  if (buf[0] === 0xff && buf[1] === 0xfe) return new TextDecoder('utf-16le').decode(buf.subarray(2));
  if (buf[0] === 0xfe && buf[1] === 0xff) return new TextDecoder('utf-16be').decode(buf.subarray(2));
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf).replace(/^\uFEFF/, ''); } catch { /* not utf-8 */ }
  // pick the legacy codepage that yields the fewest oddities
  const tries = ['windows-1252', 'windows-1251'].map((enc) => {
    const t = new TextDecoder(enc).decode(buf);
    const odd = (t.match(MOJIBAKE) || []).length + (t.match(/[\u0080-\u009f]/g) || []).length * 3;
    return { t, odd };
  });
  tries.sort((a, b) => a.odd - b.odd);
  return tries[0].t;
}

/* ---------- parsing ---------- */
function parseTs(v) {
  const m = /^(?:(\d+):)?(\d{1,2}):(\d{1,2})[.,](\d{1,3})$/.exec(String(v).trim());
  if (!m) return NaN;
  return (Number(m[1] || 0) * 3600) + Number(m[2]) * 60 + Number(m[3]) + Number(m[4].padEnd(3, '0')) / 1000;
}
function cleanText(raw) {
  return String(raw)
    .replace(/\{[^}]*\}/g, '')           // ASS override blocks
    .replace(/<\/?[a-zA-Z][^>]*>/g, '')  // <i>, <font ...>
    .replace(/\\[Nn]/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ').trim();
}
function cuesFromBlocks(text) {
  const out = [];
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  for (let i = 0; i < lines.length; i++) {
    const m = /^\s*((?:\d+:)?\d{1,2}:\d{1,2}[.,]\d{1,3})\s*-->\s*((?:\d+:)?\d{1,2}:\d{1,2}[.,]\d{1,3})/.exec(lines[i]);
    if (!m) continue;
    const body = [];
    for (i += 1; i < lines.length && lines[i].trim() !== ''; i++) body.push(lines[i]);
    const t = cleanText(body.join(' '));
    if (t) out.push({ start: parseTs(m[1]), end: parseTs(m[2]), text: t });
  }
  return out;
}
function cuesFromAss(text) {
  const out = [];
  let fmt = null;
  for (const line of text.replace(/\r\n?/g, '\n').split('\n')) {
    if (/^Format:/i.test(line) && !fmt) {
      const cols = line.slice(7).split(',').map((s) => s.trim().toLowerCase());
      if (cols.includes('text')) fmt = cols;
    } else if (/^Dialogue:/i.test(line) && fmt) {
      const parts = line.slice(9).split(',');
      const textAt = fmt.indexOf('text');
      const row = parts.slice(0, textAt); row.push(parts.slice(textAt).join(','));
      const get = (k) => row[fmt.indexOf(k)];
      const start = parseTs(get('start')), end = parseTs(get('end'));
      const raw = get('text') || '';
      if (/\\p\d/.test(raw)) continue; // vector drawing, not words
      const t = cleanText(raw);
      if (t && Number.isFinite(start) && Number.isFinite(end)) out.push({ start, end, text: t });
    }
  }
  return out;
}
function parseSubtitleText(text, ext) {
  const cues = /^\.(ass|ssa)$/i.test(ext || '') || /^\[Script Info\]/m.test(text) ? cuesFromAss(text) : cuesFromBlocks(text);
  cues.sort((a, b) => a.start - b.start);
  return cues;
}
function loadCues(file) {
  const buf = fs.readFileSync(file);
  if (buf.length > 20 * 1024 * 1024) throw new Error('Subtitle file is over 20 MB');
  return parseSubtitleText(decodeBytes(buf), path.extname(file));
}

/* ---------- language guess (function-word share; cheap and good enough to catch a wrong track) ---------- */
const FUNCTION_WORDS = {
  english: ['the', 'and', 'you', 'that', 'was', 'for', 'are', 'with', 'this', 'have', 'not', 'what', 'but', 'it', 'is', 'to', 'of', 'in', 'i'],
  spanish: ['que', 'los', 'las', 'una', 'por', 'con', 'para', 'esto', 'pero', 'como', 'del', 'está', 'yo', 'el', 'la', 'es', 'de', 'en'],
  french: ['que', 'les', 'des', 'une', 'pour', 'avec', 'dans', 'pas', 'mais', 'vous', 'est', 'je', 'le', 'la', 'et', 'de'],
  german: ['der', 'die', 'das', 'und', 'ist', 'nicht', 'ich', 'sie', 'mit', 'ein', 'eine', 'auf', 'den', 'zu'],
  portuguese: ['que', 'não', 'uma', 'para', 'com', 'você', 'mas', 'como', 'os', 'as', 'um', 'é', 'de', 'em'],
};
function detectLanguage(text) {
  const words = (text.toLowerCase().match(/[\p{L}']+/gu) || []);
  if (words.length < 30) return null;
  const scores = {};
  for (const [lang, list] of Object.entries(FUNCTION_WORDS)) {
    const set = new Set(list);
    scores[lang] = words.filter((w) => set.has(w)).length / words.length;
  }
  const guess = Object.keys(scores).sort((a, b) => scores[b] - scores[a])[0];
  return { guess, scores };
}

/* ---------- the gate ---------- */
const chk = (name, level, ok, detail) => ({ name, level, ok: !!ok, detail });

function metrics(cues, duration) {
  const n = cues.length;
  if (!n) return { cues: 0, spokenS: 0, cuesPerMin: 0, meanDur: 0, charsPerCue: 0, wpm: 0, words: 0, firstStart: 0, lastEnd: 0, maxGap: 0, coverage: 0 };
  const spoken = cues.reduce((s, c) => s + Math.max(0, c.end - c.start), 0);
  const words = cues.reduce((s, c) => s + c.text.split(/\s+/).filter(Boolean).length, 0);
  const first = cues[0].start;
  const last = Math.max(...cues.map((c) => c.end));
  let maxGap = 0;
  for (let i = 1; i < n; i++) maxGap = Math.max(maxGap, cues[i].start - cues[i - 1].end);
  const spanMin = Math.max((last - first) / 60, 1e-6);
  const r = (x, d = 2) => Math.round(x * 10 ** d) / 10 ** d;
  return {
    cues: n, spokenS: r(spoken, 1), cuesPerMin: r(n / spanMin, 1), meanDur: r(spoken / n),
    charsPerCue: r(cues.reduce((s, c) => s + c.text.length, 0) / n, 1), wpm: spoken > 0 ? Math.round(words / spoken * 60) : 0,
    words, firstStart: r(first), lastEnd: r(last), maxGap: r(maxGap), coverage: duration > 0 ? r(spoken / duration, 3) : 0,
  };
}

/**
 * Structural checks. expect: 'english' | 'any'. For 'any' the language and script checks are skipped
 * (the footage may be in any language; the gate then only vouches for structure).
 */
function validate(cues, duration, { expect = 'any' } = {}) {
  const checks = [];
  const examples = [];
  const n = cues.length;
  const m = metrics(cues, duration);
  checks.push(chk('has_cues', 'fail', n > 0, `${n} cue(s) parsed`));
  const badDur = cues.filter((c) => !(c.end > c.start));
  const nonMono = cues.filter((c, i) => i > 0 && c.start < cues[i - 1].start - 0.05);
  checks.push(chk('cue_durations', 'fail', !badDur.length, `${badDur.length} cue(s) with end <= start`));
  checks.push(chk('monotonic', 'fail', !nonMono.length, `${nonMono.length} cue(s) out of order`));
  let overlaps = 0;
  for (let i = 1; i < n; i++) if (cues[i].start < cues[i - 1].end - 0.01) overlaps++;
  checks.push(chk('cue_overlap', 'warn', n === 0 || overlaps < n * 0.25, `${overlaps} of ${n} cue(s) start before the previous one ends`));
  for (const c of [...badDur, ...nonMono].slice(0, 4)) examples.push({ start: c.start, end: c.end, text: c.text.slice(0, 70), why: 'timing' });

  if (duration > 0) {
    const beyond = cues.filter((c) => c.end > duration + 2);
    checks.push(chk('in_range', 'fail', !beyond.length, `${beyond.length} cue(s) past the end (+2s)`));
    const tail = Math.max(0, duration - (m.lastEnd || 0));
    checks.push(chk('covers_end', 'warn', tail <= Math.max(60, duration * 0.10), `transcript ends ${Math.round(tail)}s before the video does`));
    for (const c of beyond.slice(0, 3)) examples.push({ start: c.start, end: c.end, text: c.text.slice(0, 70), why: 'past end of video' });
  }
  if (n) {
    checks.push(chk('cue_density', 'fail', m.cuesPerMin >= 0.4 && m.cuesPerMin <= 250, `${m.cuesPerMin} cues/min`));
    checks.push(chk('cue_length', 'warn', m.meanDur >= 0.3 && m.meanDur <= 12, `${m.meanDur}s mean cue length`));
    checks.push(chk('text_volume', 'warn', m.charsPerCue >= 2 && m.charsPerCue <= 220, `${Math.round(m.charsPerCue)} chars per cue`));
    checks.push(chk('speech_rate', 'warn', m.wpm >= 60 && m.wpm <= 300, `${m.wpm} words/min while speaking`));
  }
  const joined = cues.map((c) => c.text).join('\n');
  if (expect === 'english') {
    const letters = [...joined].filter((ch) => /\p{L}/u.test(ch));
    if (letters.length) {
      const ratio = letters.filter((ch) => ch.charCodeAt(0) < 128).length / letters.length;
      checks.push(chk('script_latin', ratio < 0.85 * 0.6 ? 'fail' : 'warn', ratio >= 0.85, `${(ratio * 100).toFixed(1)}% ASCII letters (need 85% for english)`));
    }
    const lang = detectLanguage(joined);
    if (lang) {
      const other = lang.scores[lang.guess] || 0;
      const eng = lang.scores.english || 0;
      const foreign = lang.guess !== 'english' && other > eng * 1.5 && other >= 0.06;
      checks.push(chk('language', 'fail', !foreign, `reads as ${lang.guess} (${(other * 100).toFixed(1)}% function words; english ${(eng * 100).toFixed(1)}%)`));
      if (foreign && cues[0]) examples.push({ start: cues[0].start, text: cues[0].text.slice(0, 70), why: `looks ${lang.guess}, not english` });
    }
  }
  const moji = joined.match(MOJIBAKE) || [];
  checks.push(chk('no_mojibake', 'fail', moji.length <= Math.max(2, Math.floor(n / 200)), `${moji.length} mojibake marker(s)`));
  const seen = new Map();
  let repeats = 0;
  for (const c of cues) {
    const k = c.text.toLowerCase();
    const v = (seen.get(k) || 0) + 1;
    seen.set(k, v);
    if (v === 6) repeats++;
  }
  checks.push(chk('no_repetition_spam', 'warn', n === 0 || repeats < Math.max(2, Math.floor(n / 100)), `${repeats} line(s) repeated 6+ times`));

  const fails = checks.filter((c) => !c.ok && c.level === 'fail');
  const warns = checks.filter((c) => !c.ok && c.level === 'warn');
  return { ok: fails.length === 0, checks, fails, warns, metrics: m, examples: examples.slice(0, 8) };
}

/**
 * Whisper-only signals, all warnings (they describe how the model felt about its own output; they never
 * overrule a structural check). segments: [{ start, end, text, avgLogprob, noSpeechProb, compressionRatio }].
 */
function whisperChecks(segments) {
  const out = [];
  const n = segments.length;
  if (!n) return out;
  const low = segments.filter((s) => typeof s.avgLogprob === 'number' && s.avgLogprob < -1.0);
  out.push(chk('decoder_confidence', 'warn', low.length <= Math.max(1, n * 0.15), `${low.length} of ${n} segment(s) below -1.0 average log-probability (the model was guessing)`));
  const loop = segments.filter((s) => typeof s.compressionRatio === 'number' && s.compressionRatio > 2.4);
  out.push(chk('repetition_risk', 'warn', loop.length === 0, `${loop.length} segment(s) compress suspiciously well (the decoder may have looped)`));
  const silent = segments.filter((s) => typeof s.noSpeechProb === 'number' && s.noSpeechProb > 0.6 && typeof s.avgLogprob === 'number' && s.avgLogprob < -0.7);
  out.push(chk('speech_in_silence', 'warn', silent.length <= Math.max(1, n * 0.05), `${silent.length} segment(s) the model itself rated as probably not speech`));
  return out;
}

/** Runs the gate and folds extra checks in. Returns the gate object plus `trusted` (no fails). */
function gate(cues, duration, opts = {}) {
  const g = validate(cues, duration, opts);
  if (opts.extraChecks && opts.extraChecks.length) {
    g.checks.push(...opts.extraChecks);
    g.fails = g.checks.filter((c) => !c.ok && c.level === 'fail');
    g.warns = g.checks.filter((c) => !c.ok && c.level === 'warn');
    g.ok = g.fails.length === 0;
  }
  return { ...g, trusted: g.ok };
}

/** Sidecar subtitle files next to a video: film.mp4 -> film.srt, film.en.srt ... */
function sidecars(video) {
  const dir = path.dirname(video);
  const stem = path.basename(video, path.extname(video)).toLowerCase();
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return []; }
  return names
    .filter((n) => SRT_EXTS.includes(path.extname(n).toLowerCase()) && path.basename(n, path.extname(n)).toLowerCase().split('.')[0] === stem.split('.')[0] && (path.basename(n, path.extname(n)).toLowerCase() === stem || path.basename(n, path.extname(n)).toLowerCase().startsWith(stem + '.')))
    .map((n) => path.join(dir, n));
}

module.exports = { decodeBytes, parseTs, parseSubtitleText, loadCues, detectLanguage, metrics, validate, whisperChecks, gate, sidecars, cleanText, SRT_EXTS };
