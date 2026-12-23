let timeline = 'main';
export const setTimelineId = (id) => { timeline = id || 'main'; };
export const getTimelineId = () => timeline;
const withTl = (p) => (timeline !== 'main' && (p.startsWith('/api/doc') || p.startsWith('/api/timeline-render') || p.startsWith('/api/preview')) ? p + (p.includes('?') ? '&' : '?') + 'timeline=' + encodeURIComponent(timeline) : p);
const HEAD = { 'x-pastecut': '1', 'Content-Type': 'application/json' };

async function parse(r) {
  let j = {};
  try { j = await r.json(); } catch { /* not json */ }
  if (!r.ok) { const e = new Error(j.error || `${r.status} ${r.statusText}`); e.code = j.code; e.status = r.status; throw e; }
  return j;
}
export const get = (p) => fetch(withTl(p)).then(parse);
export const post = (p, body) => fetch(withTl(p), { method: 'POST', headers: HEAD, body: JSON.stringify(body || {}) }).then(parse);
export const upload = (file, name, onDone) =>
  fetch(`/api/assets/upload?name=${encodeURIComponent(name || file.name)}`, { method: 'POST', headers: { 'x-pastecut': '1', 'Content-Type': 'application/octet-stream' }, body: file }).then(parse);
