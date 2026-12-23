export const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
export const pad = (n, w = 2) => String(Math.floor(n)).padStart(w, '0');
/** frames -> 00:00:00:00 (h:m:s:f is overkill, so m:s:f) */
export function timecode(frame, fps) {
  const f = Math.max(0, Math.round(frame));
  const s = Math.floor(f / fps);
  return `${pad(s / 60)}:${pad(s % 60)}:${pad(f % fps)}`;
}
export function shortTime(frame, fps) {
  const s = frame / fps;
  if (s < 60) return `${s.toFixed(s < 10 ? 1 : 0)}s`;
  return `${Math.floor(s / 60)}m${pad(s % 60)}s`;
}
export const clipEnd = (c) => c.start + c.duration;
export const KIND_COLOR = { footage: '#3b82f6', image: '#14b8a6', audio: '#22c55e', voice: '#84cc16', sfx: '#f59e0b', music: '#a855f7', caption: '#ec4899', scene: '#f97316', overlay: '#06b6d4', title: '#e11d48' };
export const TRACK_ACCEPTS = { video: ['footage', 'image', 'scene', 'overlay', 'title'], audio: ['audio', 'voice', 'sfx', 'music'], caption: ['caption'] };
export const isTyping = (el) => el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);
export const assetClipType = (a) => (a.kind === 'video' ? 'footage' : a.kind === 'image' ? 'image' : 'audio');
export const assetTrackKind = (a) => (a.kind === 'audio' ? 'audio' : 'video');
