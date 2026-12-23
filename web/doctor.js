'use strict';
/* Doctor card (Files tab): runs GET /api/doctor and lists each check with a fix hint. */
(() => {
  const card = document.getElementById('doctorCard');
  if (!card) return;
  const out = document.getElementById('doctorOut');
  const btn = document.getElementById('btnDoctor');
  const sum = document.getElementById('doctorSummary');
  let busy = false;

  async function run() {
    if (busy) return;
    busy = true; btn.disabled = true; out.replaceChildren(el('p', { class: 'hint', text: 'Checking...' }));
    try {
      const r = await api('/api/doctor');
      sum.textContent = r.ok ? 'ready' : 'needs attention';
      sum.className = 'pill ' + (r.ok ? 'live' : 'off');
      out.replaceChildren(
        ...r.checks.map((c) => el('div', { class: 'row', style: 'align-items:flex-start;gap:10px;margin:6px 0' },
          el('span', { class: 'pill ' + (c.ok ? 'live' : c.level === 'required' ? 'off' : 'warn'), text: c.ok ? 'ok' : c.level === 'required' ? 'required' : 'optional' }),
          el('div', {}, el('b', { text: c.label }), el('div', { class: 'small muted', text: c.detail }), c.fix ? el('div', { class: 'small', text: 'Fix: ' + c.fix }) : null))),
        el('p', { class: 'hint', text: `${r.platform}${r.remotion ? ', Remotion ' + r.remotion : ''}. The full ffmpeg is required: Remotion's bundled one cannot do fades, limiting or transparency.` }),
      );
    } catch (e) {
      out.replaceChildren(el('p', { class: 'hint', text: 'Doctor failed: ' + e.message }));
    } finally { busy = false; btn.disabled = false; }
  }
  btn.addEventListener('click', run);
  card.addEventListener('toggle', () => { if (card.open && !out.childElementCount) run(); });
})();
