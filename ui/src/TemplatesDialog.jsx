import { useEffect, useState } from 'react';
import { get, post } from './api.js';
import { S, reloadEverything, loadDoc, toast } from './store.js';

export default function TemplatesDialog({ onClose }) {
  const [list, setList] = useState([]);
  const [sel, setSel] = useState(null);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  useEffect(() => {
    get('/api/templates')
      .then((r) => {
        const items = r.templates || [];
        setList(items);
        if (items.length) setSel(items[0]);
      })
      .catch((e) => setErr(e.message));
  }, []);

  const createFromTemplate = async () => {
    if (!sel) return;
    setBusy(true); setErr('');
    try {
      const projName = name.trim() || sel.name;
      await post('/api/templates/create', { templateId: sel.id, name: projName, open: true });
      await reloadEverything();
      toast(`Created "${projName}" from ${sel.name}.`);
      onClose();
    } catch (e) { setErr(e.message); } finally { setBusy(false); }
  };

  const applyToCurrent = async () => {
    if (!sel) return;
    setBusy(true); setErr('');
    try {
      await post('/api/templates/apply', { templateId: sel.id, timeline: S.tl });
      await loadDoc();
      toast(`Applied ${sel.name} brief, tracks, and beat markers to this project.`);
      onClose();
    } catch (e) { setErr(e.message); } finally { setBusy(false); }
  };

  const createBlank = async () => {
    setBusy(true); setErr('');
    try {
      const projName = name.trim() || 'New project';
      await post('/api/projects/create', { name: projName, open: true });
      await reloadEverything();
      toast(`Created blank project "${projName}".`);
      onClose();
    } catch (e) { setErr(e.message); } finally { setBusy(false); }
  };

  return (
    <div className="modal-back" onPointerDown={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}>
      <div className="modal tpl-modal">
        <h3>
          Starter templates
          <button className="mini" onClick={onClose} disabled={busy}>✕</button>
        </h3>
        <div className="dim small">Optional starting points — each sets up tracks, beat markers, and an <code>AGENT_BRIEF.md</code>. You can always start from a blank project instead.</div>
        {err && <div className="errbox">{err}</div>}

        <div className="tpl-grid">
          {list.map((t) => (
            <button key={t.id} type="button" className={`tpl-card${sel && sel.id === t.id ? ' active' : ''}`} onClick={() => setSel(t)}>
              <div className="tpl-head">
                <b>{t.name}</b>
                <span className="eng-pill ok">{t.aspect}</span>
              </div>
              <div className="dim small">{t.tagline}</div>
              <div className="tpl-tags">{t.tags.map((tag) => <span key={tag}>{tag}</span>)}</div>
            </button>
          ))}
        </div>

        {sel && (
          <div className="group">
            <h4>{sel.name} · Agent Brief <span className="dim small">({sel.width}×{sel.height} @ {sel.fps} fps)</span></h4>
            <pre className="tpl-brief">{sel.brief}</pre>
          </div>
        )}

        <div className="pathrow">
          <input value={name} placeholder={sel ? `Project name (default: ${sel.name})` : 'Project name'} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && sel && !busy) createFromTemplate(); }} />
        </div>

        <div className="row-btns">
          <button className="primary" disabled={!sel || busy} onClick={createFromTemplate}>{busy ? 'Working…' : 'Create from template'}</button>
          <button disabled={!sel || busy} onClick={applyToCurrent} title="Add this template's tracks, beat markers, and AGENT_BRIEF.md to the currently open project">Apply to current project</button>
          <span className="grow" />
          <button disabled={busy} onClick={createBlank} title="Start with a completely blank project">New blank project</button>
        </div>
      </div>
    </div>
  );
}
