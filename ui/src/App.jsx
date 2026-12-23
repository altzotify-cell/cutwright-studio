import { useEffect, useRef, useState } from 'react';
import { useS, S, set, connect, run, undo, redo, switchTimeline, createVertical, deleteTimeline, togglePlay, pause, scrub, splitAtPlayhead, deleteSelected, timelineEnd, toast, copyClip, cutClip, pasteAt, duplicateClip, setGuide, closeMenu } from './store.js';
import { isTyping, clamp } from './util.js';
import Dock, { PANELS, openPanels, showPanel, floatPanel, resetLayout } from './Dock.jsx';
import ContextMenu from './ContextMenu.jsx';
import Guide from './Guide.jsx';
import RenderDialog from './RenderDialog.jsx';
import TemplatesDialog from './TemplatesDialog.jsx';

function Toolbar({ onRender, onTemplates }) {
  const doc = useS((s) => s.doc);
  const canUndo = useS((s) => s.canUndo), canRedo = useS((s) => s.canRedo);
  const zoom = useS((s) => s.zoom);
  const proj = useS((s) => s.proj);
  const rev = useS((s) => s.rev);
  const sel = useS((s) => s.sel);
  const tl = useS((s) => s.tl), timelines = useS((s) => s.timelines);
  const review = useS((s) => s.review);
  const waitingStop = review && review.mode === 'review' ? (review.stops || []).find((x) => x.state === 'waiting') : null;
  const s = doc ? doc.settings : {};
  return (
    <div className="toolbar">
      <a className="brand" href="/" title="Back to the main Cutwright app"><img src="/logo.png" alt="" className="brand-logo" />Cutwright Studio<span className="agent-tag" title="An AI agent can operate this studio alongside you">agent</span></a>
      <span className="dim proj">{proj.name}</span>
      <span className="sep" />
      <label className="dim" title="Different versions of the same edit, e.g. a 9:16 cut for phones">Timeline
        <select value={tl} onChange={(e) => switchTimeline(e.target.value)} style={{ marginLeft: 6 }}>
          {timelines.map((t) => <option key={t.id} value={t.id}>{t.name} ({t.width}×{t.height})</option>)}
        </select></label>
      {timelines.length === 1 && <button onClick={createVertical} title="Copy this timeline into a 9:16 version that fills the tall frame">＋ 9:16 version</button>}
      {tl !== 'main' && <button onClick={() => { if (window.confirm('Delete this version? The main timeline is not affected.')) deleteTimeline(tl); }} title="Delete this version">🗑 Version</button>}
      <span className="sep" />
      <button disabled={!canUndo} onClick={undo} title="Undo (Ctrl+Z)">↶ Undo</button>
      <button disabled={!canRedo} onClick={redo} title="Redo (Ctrl+Y)">↷ Redo</button>
      <span className="sep" />
      <button onClick={splitAtPlayhead} title="Split at the playhead (S)">✂ Split</button>
      <button disabled={!sel} onClick={() => deleteSelected(false)} title="Delete (Delete)">🗑 Delete</button>
      <button disabled={!sel} onClick={() => deleteSelected(true)} title="Delete and close the gap (Shift+Delete)">🗑 Delete + close gap</button>
      <span className="sep" />
      <label className="chk" title="Clip edges snap to each other, to markers and to the playhead"><input type="checkbox" checked={!!s.snap} onChange={(e) => run('set_settings', { snap: e.target.checked })} /> Snap</label>
      <label className="chk" title="When on, plain Delete also closes the gap"><input type="checkbox" checked={!!s.ripple} onChange={(e) => run('set_settings', { ripple: e.target.checked })} /> Ripple</label>
      <span className="grow" />
      <span className="dim">Zoom</span>
      <input type="range" min="-2" max="5" step="0.05" value={Math.log2(zoom)} onChange={(e) => set({ zoom: 2 ** Number(e.target.value) })} style={{ width: 120 }} />
      <button onClick={() => { const end = timelineEnd(); const w = (document.querySelector('.tl-scroll')?.clientWidth || 900) - 200; if (end > 0) set({ zoom: clamp(w / end, 0.15, 40) }); }} title="Fit the whole timeline">Fit</button>
      <PanelsMenu />
      {waitingStop && (
        <button className="review-pill" onClick={() => showPanel('notes')} title="Agent is waiting for your approval — click to open Review stops">
          ⏳ Review: {waitingStop.name} waiting
        </button>
      )}
      <button onClick={onTemplates} title="Starter templates shelf (never required for blank projects)">📋 Templates</button>
      <button onClick={() => setGuide(true)} title="Guide and keyboard shortcuts (F1)">? Guide</button>
      <span className="dim rev">rev {rev}</span>
      <button className="primary" onClick={onRender} title="Render the timeline to a video file">🎬 Render</button>
    </div>
  );
}


function PanelsMenu() {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return;
    const away = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    window.addEventListener('pointerdown', away, true); return () => window.removeEventListener('pointerdown', away, true);
  }, [open]);
  const shown = open ? openPanels() : [];
  return (
    <span className="pmenu" ref={ref}>
      <button onClick={() => setOpen(!open)} title="Show, float or reset panels">▦ Panels</button>
      {open && (
        <div className="cm pm" role="menu">
          {PANELS.map((p) => {
            const on = shown.includes(p.id);
            return (
              <div key={p.id} className="cm-item" onClick={() => { showPanel(p.id); setOpen(false); }}>
                <span className="cm-l"><i className="cm-ck">{on ? '✓' : ''}</i>{p.title}</span>
                <button className="mini" title="Pop this panel out as a floating window" onClick={(e) => { e.stopPropagation(); floatPanel(p.id); setOpen(false); }}>float</button>
              </div>
            );
          })}
          <div className="cm-sep" />
          <div className="cm-item" onClick={() => { resetLayout(); setOpen(false); }}><span className="cm-l">Reset layout</span></div>
          <div className="cm-hint">Drag a tab to move a panel. Shift+drag floats it.</div>
        </div>
      )}
    </span>
  );
}

export default function App() {
  const ready = useS((s) => s.ready);
  const offline = useS((s) => s.offline);
  const error = useS((s) => s.error);
  const tab = useS((s) => s.rightTab);
  const tst = useS((s) => s.toast);
  const doc = useS((s) => s.doc);
  const [showRender, setShowRender] = useState(false);
  const [showTemplates, setShowTemplates] = useState(false);

  useEffect(() => { connect(); }, []);
  useEffect(() => {
    const onKey = (e) => {
      if (isTyping(e.target)) return;
      const mod = e.ctrlKey || e.metaKey;
      const k = e.key;
      if (mod && (k === 'z' || k === 'Z')) { e.preventDefault(); return e.shiftKey ? redo() : undo(); }
      if (mod && (k === 'y' || k === 'Y')) { e.preventDefault(); return redo(); }
      if (mod && (k === 'c' || k === 'C')) { e.preventDefault(); return copyClip(); }
      if (mod && (k === 'x' || k === 'X')) { e.preventDefault(); return cutClip(); }
      if (mod && (k === 'v' || k === 'V')) { e.preventDefault(); return pasteAt(S.playhead); }
      if (mod && (k === 'd' || k === 'D')) { e.preventDefault(); return duplicateClip(); }
      if (mod) return;
      if (k === 'F1' || k === '?') { e.preventDefault(); return setGuide(); }
      if (k === ' ') { e.preventDefault(); return togglePlay(); }
      if (k === 's' || k === 'S') { e.preventDefault(); return splitAtPlayhead(); }
      if (k === 'Delete' || k === 'Backspace') { e.preventDefault(); return deleteSelected(e.shiftKey); }
      if (k === 'ArrowLeft') { e.preventDefault(); return scrub(S.playhead - (e.shiftKey ? S.fps : 1)); }
      if (k === 'ArrowRight') { e.preventDefault(); return scrub(S.playhead + (e.shiftKey ? S.fps : 1)); }
      if (k === 'Home') { e.preventDefault(); return scrub(0); }
      if (k === 'End') { e.preventDefault(); return scrub(timelineEnd()); }
      if (k === 'Escape') { closeMenu(); return set({ sel: null }); }
      if (k === 'm' || k === 'M') return run('add_marker', { frame: S.playhead, label: '' });
      if (k === '=' || k === '+') return set({ zoom: clamp(S.zoom * 1.25, 0.15, 40) });
      if (k === '-' || k === '_') return set({ zoom: clamp(S.zoom / 1.25, 0.15, 40) });
    };
    const noNative = (e) => { if (!isTyping(e.target)) e.preventDefault(); };
    window.addEventListener('keydown', onKey); window.addEventListener('contextmenu', noNative);
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('contextmenu', noNative); };
  }, []);

  const pending = doc ? doc.proposals.filter((p) => p.status === 'pending').length : 0;
  return (
    <div className="app">
      <Toolbar onRender={() => { pause(); setShowRender(true); }} onTemplates={() => { pause(); setShowTemplates(true); }} />
      {offline && <div className="banner">Lost contact with the Cutwright Studio server. Reconnecting… (is the black console window still open?)</div>}
      {!ready && !error && <div className="loading">Loading…</div>}
      {error && !ready && <div className="loading err">Could not load the project: {error}<br />Open this page from the running Cutwright Studio (http://localhost:3333/studio/).</div>}
      {ready && <div className="dock-host"><Dock pending={pending} /></div>}
      {showRender && <RenderDialog onClose={() => setShowRender(false)} />}
      {showTemplates && <TemplatesDialog onClose={() => setShowTemplates(false)} />}
      <ContextMenu />
      <Guide />
      {tst && <div className={`toast ${tst.kind}`} key={tst.id}>{tst.text}</div>}
    </div>
  );
}
