import { useRef, useState } from 'react';
import { useS, S, addAsset, addTitle, addCaption, toast, loadAssets, run, openMenu } from './store.js';
import { post, upload } from './api.js';
import { shortTime } from './util.js';
import { dragState } from './Timeline.jsx';

const STATUS = { ready: 'Ready', queued: 'Queued', processing: 'Processing', failed: 'Problem', partial: 'Partly ready' };

async function relink(a) {
  const p = window.prompt(`Full path of the file for "${a.name}" on this PC:`, '');
  if (!p) return;
  try { await post('/api/assets/relink', { id: a.id, path: p.trim().replace(/^"|"$/g, ''), actor: 'user' }); await loadAssets(); toast('Relinked.'); }
  catch (e) { toast(e.message, 'error'); }
}
function Card({ a, fps }) {
  const missing = a.source && a.source.missing;
  const menu = (e) => openMenu(e, [
    { label: 'Add to timeline at playhead', onClick: () => addAsset(a.id, S.playhead) },
    { label: 'Add to the end of the timeline', onClick: () => { const end = S.doc ? S.doc.clips.reduce((m, c) => Math.max(m, c.start + c.duration), 0) : 0; addAsset(a.id, end); } },
    { sep: true },
    { label: missing ? 'Relink missing file…' : 'Relink to another file…', onClick: () => relink(a) },
  ]);
  const thumb = a.kind === 'image' ? `/media/assets/${a.id}/preview.jpg` : a.thumbnails ? a.thumbnails.urlPattern.replace('%04d', '0001') : null;
  const busy = a.status && a.status !== 'ready';
  return (
    <div className="card" draggable onDragStart={(e) => { dragState.assetId = a.id; e.dataTransfer.setData('text/x-cutwright-asset', a.id); e.dataTransfer.effectAllowed = 'copy'; }}
      onDragEnd={() => { dragState.assetId = null; }} onDoubleClick={() => addAsset(a.id, S.playhead)} onContextMenu={menu} title="Drag to the timeline, or double-click to add at the playhead">
      <div className="thumb">{thumb ? <img src={thumb} alt="" draggable={false} /> : <span className="ico">{a.kind === 'audio' ? '♪' : '▭'}</span>}
        {a.seconds != null && <span className="dur">{shortTime(a.durationFrames || a.seconds * fps, fps)}</span>}
      </div>
      <div className="meta">
        <b className="nm">{a.name}</b>
        <span className="sub">{a.kind}{a.width ? ` · ${a.width}×${a.height}` : ''}{a.source && a.source.missing ? ' · file missing' : ''}</span>
        {busy && <span className={`badge ${a.status}`}>{STATUS[a.status] || a.status}{a.progress != null && typeof a.progress === 'number' ? ` ${Math.round(a.progress * 100)}%` : ''}</span>}
      </div>
      {missing && <button className="add" title="The file could not be found automatically. Point to it." onClick={() => relink(a)}>🔗</button>}
      <button className="add" title="Add at the playhead" onClick={() => addAsset(a.id, S.playhead)}>＋</button>
    </div>
  );
}

export default function Bin() {
  const assets = useS((s) => s.assets);
  const unmanaged = useS((s) => s.unmanaged);
  const fps = useS((s) => s.fps);
  const queue = useS((s) => s.queue);
  const [path, setPath] = useState('');
  const [hot, setHot] = useState(false);
  const [busy, setBusy] = useState('');
  const fileRef = useRef(null);

  const importPath = async () => {
    const p = path.trim().replace(/^"|"$/g, ''); if (!p) return;
    try { setBusy('Importing…'); await post('/api/assets/import', { path: p, actor: 'user' }); setPath(''); await loadAssets(); toast('Imported. Proxies and thumbnails are being made.'); }
    catch (e) { toast(e.message, 'error'); } finally { setBusy(''); }
  };
  const uploadFiles = async (files) => {
    for (const f of files) {
      try { setBusy(`Uploading ${f.name}…`); await upload(f, f.name); await loadAssets(); }
      catch (e) { toast(`${f.name}: ${e.message}`, 'error'); }
    }
    setBusy('');
  };

  return (
    <div className={`bin${hot ? ' hot' : ''}`}
      onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setHot(true); } }}
      onDragLeave={() => setHot(false)}
      onDrop={(e) => { setHot(false); if (e.dataTransfer.files.length) { e.preventDefault(); uploadFiles([...e.dataTransfer.files]); } }}>
      <div className="panel-title">Media {queue > 0 && <span className="badge processing">{queue} processing</span>}</div>
      <div className="bin-actions">
        <button onClick={() => fileRef.current.click()}>Import files…</button>
        <input ref={fileRef} type="file" multiple hidden accept="video/*,audio/*,image/*,.mkv,.mov" onChange={(e) => { uploadFiles([...e.target.files]); e.target.value = ''; }} />
        <button onClick={() => addTitle(S.playhead)} title="Add a title at the playhead">＋ Title</button>
        <button onClick={() => addCaption(S.playhead)} title="Add a caption at the playhead">＋ Caption</button>
      </div>
      <div className="pathrow">
        <input value={path} placeholder="…or a file path on this PC" onChange={(e) => setPath(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') importPath(); }} />
        <button onClick={importPath} disabled={!path.trim()}>Add</button>
      </div>
      {busy && <div className="note">{busy}</div>}
      <div className="cards">
        {assets.length === 0 && unmanaged.length === 0 && <div className="empty">Drop video, audio or images here.<br />Big files are copied once; a small preview copy is made for smooth editing.</div>}
        {assets.map((a) => <Card key={a.id} a={a} fps={fps} />)}
        {unmanaged.map((a) => (
          <div key={a.id} className="card" draggable onDragStart={(e) => { dragState.assetId = a.id; e.dataTransfer.setData('text/x-cutwright-asset', a.id); }} onDragEnd={() => { dragState.assetId = null; }}>
            <div className="thumb"><span className="ico">?</span></div>
            <div className="meta"><b className="nm">{a.name}</b><span className="sub">no preview files</span></div>
            <button className="add" onClick={() => addAsset(a.id, S.playhead)}>＋</button>
          </div>
        ))}
      </div>
    </div>
  );
}
