import { useEffect, useRef } from 'react';
import { DockviewReact } from 'dockview-react';
import 'dockview-react/dist/styles/dockview.css';
import { useS, set } from './store.js';
import Bin from './Bin.jsx';
import AudioPanel from './AudioPanel.jsx';
import Preview from './Preview.jsx';
import Timeline from './Timeline.jsx';
import { Inspector, Notes } from './Inspector.jsx';

const KEY = 'cw.layout.v3';
export const PANELS = [
  { id: 'bin', title: 'Media' },
  { id: 'audio', title: 'Audio' },
  { id: 'preview', title: 'Preview' },
  { id: 'inspector', title: 'Inspector' },
  { id: 'notes', title: 'Notes' },
  { id: 'timeline', title: 'Timeline' },
];
const wrap = (C, cls) => () => <div className={`dock-fill ${cls || ''}`}><C /></div>;
const components = {
  bin: wrap(Bin, 'dock-bin'),
  audio: wrap(AudioPanel, 'dock-bin'),
  preview: wrap(Preview, 'dock-preview'),
  inspector: wrap(Inspector, 'dock-insp'),
  notes: wrap(Notes, 'dock-insp'),
  timeline: wrap(Timeline, 'dock-tl'),
};

let api = null;
const titleOf = (id) => (PANELS.find((p) => p.id === id) || {}).title || id;

function defaultLayout(a) {
  a.clear();
  a.addPanel({ id: 'preview', component: 'preview', title: 'Preview' });
  a.addPanel({ id: 'bin', component: 'bin', title: 'Media', position: { referencePanel: 'preview', direction: 'left' }, initialWidth: 290 });
  a.addPanel({ id: 'audio', component: 'audio', title: 'Audio', position: { referencePanel: 'bin' } });
  const binP = a.getPanel('bin'); if (binP) binP.api.setActive();
  a.addPanel({ id: 'inspector', component: 'inspector', title: 'Inspector', position: { referencePanel: 'preview', direction: 'right' }, initialWidth: 310 });
  a.addPanel({ id: 'notes', component: 'notes', title: 'Notes', position: { referencePanel: 'inspector' } });
  a.addPanel({ id: 'timeline', component: 'timeline', title: 'Timeline', position: { direction: 'below' }, initialHeight: 330 });
  const ins = a.getPanel('inspector'); if (ins) ins.api.setActive();
}
export function resetLayout() { if (!api) return; localStorage.removeItem(KEY); defaultLayout(api); }
export function showPanel(id) {
  if (!api) return;
  const p = api.getPanel(id);
  if (p) { p.api.setActive(); return; }
  const ref = id === 'notes' ? api.getPanel('inspector') : id === 'audio' ? api.getPanel('bin') : id === 'timeline' ? null : api.getPanel('preview');
  api.addPanel({ id, component: id, title: titleOf(id), ...(ref ? { position: { referencePanel: ref.id, direction: id === 'bin' ? 'left' : id === 'inspector' ? 'right' : 'within' } } : { position: { direction: 'below' } }) });
}
export function floatPanel(id) {
  if (!api) return; const p = api.getPanel(id); if (!p) return showPanel(id);
  api.addFloatingGroup(p, { x: 120, y: 90, width: 420, height: 320 });
}
export const openPanels = () => (api ? api.panels.map((p) => p.id) : []);

export default function Dock({ pending }) {
  const tab = useS((s) => s.rightTab);
  const saveT = useRef(0);
  useEffect(() => { if (!api) return; const p = api.getPanel(tab); if (p && !p.api.isActive) p.api.setActive(); }, [tab]);
  useEffect(() => { if (!api) return; const p = api.getPanel('notes'); if (p) p.api.setTitle(pending ? `Notes · ${pending}` : 'Notes'); }, [pending]);

  const onReady = (e) => {
    api = e.api;
    let ok = false;
    try { const raw = localStorage.getItem(KEY); if (raw) { api.fromJSON(JSON.parse(raw)); ok = api.panels.length > 0; } } catch { ok = false; }
    if (!ok) defaultLayout(api);
    api.onDidLayoutChange(() => {
      clearTimeout(saveT.current);
      saveT.current = setTimeout(() => { try { localStorage.setItem(KEY, JSON.stringify(api.toJSON())); } catch { /* private mode */ } }, 400);
    });
    api.onDidActivePanelChange((p) => { if (p && (p.id === 'inspector' || p.id === 'notes')) set({ rightTab: p.id }); });
  };
  useEffect(() => () => { api = null; }, []);
  return <DockviewReact className="dockview-theme-cw" components={components} onReady={onReady} />;
}
