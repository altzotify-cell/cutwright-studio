import { useEffect, useState } from 'react';
import { get, post } from './api.js';
import { toast, S } from './store.js';

const fmt = (s) => (s < 90 ? `${Math.max(1, Math.round(s))} s` : `${Math.round(s / 60)} min`);

export default function RenderDialog({ onClose }) {
  const [plans, setPlans] = useState(null);
  const [st, setSt] = useState({ state: 'idle' });
  const [err, setErr] = useState('');
  const [xp, setXp] = useState({ premiere: true, videopad: true });
  const [exp, setExp] = useState(null);

  const loadPlans = async () => {
    try { const [d, f] = await Promise.all([get('/api/timeline-render/plan?draft=1'), get('/api/timeline-render/plan?draft=0')]); setPlans({ d, f }); setErr(''); }
    catch (e) { setErr(e.message); }
  };
  useEffect(() => { loadPlans(); get('/api/timeline-render/status').then(setSt).catch(() => {}); }, []);
  useEffect(() => {
    const t = setInterval(() => get('/api/timeline-render/status').then((s) => { setSt((o) => { if (o.state === 'running' && s.state !== 'running') loadPlans(); return s; }); }).catch(() => {}), 500);
    return () => clearInterval(t);
  }, []);

  const start = async (draft) => {
    try { await post('/api/timeline-render/start', { draft, timeline: S.tl }); setSt({ state: 'running', phase: 'Starting', progress: 0, draft }); }
    catch (e) { toast(e.message, 'error'); }
  };
  const cancel = () => post('/api/timeline-render/cancel', {}).catch((e) => toast(e.message, 'error'));
  const clear = async () => { try { const r = await post('/api/timeline-render/clear-cache', {}); toast(`Cleared ${r.removed} cached clip${r.removed === 1 ? '' : 's'}.`); loadPlans(); } catch (e) { toast(e.message, 'error'); } };

  const doExport = async () => {
    setExp(null);
    try { setSt({ state: 'running', phase: 'Exporting', progress: 0, draft: false }); const r = await post('/api/export/timeline', { timeline: S.tl, ...xp }); setExp(r); }
    catch (e) { toast(e.message, 'error'); }
  };
  const running = st.state === 'running';
  const p = plans && plans.f;
  const blocked = !p || p.errors.length > 0;
  const overall = running && st.steps ? Math.min(1, ((st.step - 1) + (st.progress || 0)) / st.steps) : 0;
  const Btn = ({ draft, label }) => { const q = draft ? plans && plans.d : plans && plans.f; return <button className={draft ? '' : 'primary'} disabled={running || blocked} onClick={() => start(draft)}>{label}{q ? ` · about ${fmt(q.estimate.seconds)}` : ''}</button>; };

  return (
    <div className="modal-back" onPointerDown={(e) => { if (e.target === e.currentTarget && !running) onClose(); }}>
      <div className="modal">
        <h3>Render the timeline <button className="mini" onClick={onClose} disabled={running}>✕</button></h3>
        {err && <div className="errbox">{err}</div>}
        {!p && !err && <div className="dim">Checking the timeline…</div>}
        {p && (
          <>
            <div className="facts">
              <div><b>{p.seconds}s</b><span>length</span></div>
              <div><b>{p.width}×{p.height}</b><span>final size</span></div>
              <div><b>{p.laneA}</b><span>footage / image clips (fast lane)</span></div>
              <div><b>{p.laneB}</b><span>scene / overlay clips (Remotion)</span></div>
              <div><b>{p.texts}</b><span>titles / captions</span></div>
              <div><b>{p.audio}</b><span>audio sources</span></div>
            </div>
            <div className="dim small">Already rendered and reused: {p.estimate.cached} of {p.laneA + p.laneB} clips. Time is a guess ({p.estimate.basis}). A <b>draft</b> is 720p with a number on every footage or scene clip; a <b>final</b> is full size.</div>
            {p.errors.length > 0 && <div className="errbox"><b>Fix these first:</b><ul>{p.errors.map((e, i) => <li key={i}>{e}</li>)}</ul></div>}
            {p.warnings.length > 0 && <div className="warnbox"><b>Heads up:</b><ul>{p.warnings.map((e, i) => <li key={i}>{e}</li>)}</ul></div>}
          </>
        )}
        {running && (
          <div className="prog">
            <div className="bar"><i style={{ width: `${Math.round(overall * 100)}%` }} /></div>
            <div className="small">{st.draft ? 'Draft' : 'Final'} · step {st.step} of {st.steps}: {st.phase} {st.progress ? `(${Math.round(st.progress * 100)}%)` : ''}</div>
          </div>
        )}
        {st.state === 'failed' && <div className="errbox">The last render failed: {st.error}</div>}
        {st.state === 'cancelled' && <div className="dim">The last render was cancelled.</div>}
        {st.state === 'done' && st.url && (
          <div className="result">
            <div className="small">Finished {st.draft ? 'draft' : 'final'} of revision {st.rev}: <a href={st.url} target="_blank" rel="noreferrer">{st.file}</a> (also in the project's renders/timeline folder)</div>
            <video src={st.url} controls preload="metadata" />
            {st.checks && st.checks.length > 0 && <div className="dim small">Alpha check: {st.checks.map((c) => `${c.comp}: ${c.note}`).join('; ')}</div>}
          </div>
        )}
        {p && (
          <div className="group">
            <h4>Open in another editor</h4>
            <div className="dim small">Writes your real clips and cuts (not a rendered video) so you can keep editing in Premiere Pro or VideoPad.</div>
            <div className="row-btns">
              <label className="chk"><input type="checkbox" checked={xp.premiere} onChange={(e) => setXp({ ...xp, premiere: e.target.checked })} /> Premiere Pro (.xml)</label>
              <label className="chk"><input type="checkbox" checked={xp.videopad} onChange={(e) => setXp({ ...xp, videopad: e.target.checked })} /> VideoPad (.vpj)</label>
              <button disabled={running || blocked || (!xp.premiere && !xp.videopad)} onClick={doExport}>Export project files</button>
            </div>
            {exp && (
              <div className="small">
                Done: <b>{exp.dir}</b> ({exp.files.join(', ')}). <button className="link" onClick={() => post('/api/export/open', { name: exp.dir }).catch((e) => toast(e.message, 'error'))}>Open the folder</button>
                {exp.problems && exp.problems.length > 0 && <div className="errbox">Self-check found: {exp.problems.join('; ')}</div>}
                {exp.warnings.length > 0 && <div className="warnbox"><b>Not carried over:</b><ul>{exp.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul></div>}
              </div>
            )}
          </div>
        )}
        <div className="row-btns">
          <Btn draft label="Draft render" />
          <Btn draft={false} label="Final render" />
          {running && <button onClick={cancel}>Cancel</button>}
          <span className="grow" />
          <button onClick={clear} disabled={running} title="Throw away reused clips; the next render does everything again">Clear cache</button>
        </div>
      </div>
    </div>
  );
}
