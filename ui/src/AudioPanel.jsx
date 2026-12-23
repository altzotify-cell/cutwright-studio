import { useEffect, useRef, useState } from 'react';
import { get, post } from './api.js';
import { S, loadAssets, loadDoc, toast } from './store.js';

const ENGINES = [
  { id: 'edge', label: 'Edge-TTS (cloud, free)' },
  { id: 'kokoro', label: 'Kokoro (local, fast)' },
  { id: 'pocket', label: 'Pocket TTS (local, cloning)' },
  { id: 'chatterbox', label: 'Chatterbox (local, expressive)' },
  { id: 'whisper', label: 'Whisper (word timings & transcription)' },
];

export default function AudioPanel() {
  const [tab, setTab] = useState('voice');
  const [voice, setVoice] = useState(null);
  const [sfx, setSfx] = useState([]);
  const [music, setMusic] = useState([]);
  const [sfxFilter, setSfxFilter] = useState('');
  const [busy, setBusy] = useState('');
  const [pronScope, setPronScope] = useState('project');
  const [pronDict, setPronDict] = useState({ global: {}, project: {} });
  const [word, setWord] = useState('');
  const [spoken, setSpoken] = useState('');
  const [pickEng, setPickEng] = useState({ kokoro: true, pocket: false, chatterbox: false, edge: false, whisper: false });
  const playerRef = useRef(null);

  const loadVoice = async () => {
    try {
      const v = await get('/api/voice/state');
      setVoice(v);
      if (v && v.pronunciation) {
        setPronDict({ global: { ...(v.pronunciation.global || {}) }, project: { ...(v.pronunciation.project || {}) } });
      }
    } catch { /* optional module */ }
  };
  const loadSfx = async () => {
    try { const r = await get('/api/sfx/state'); setSfx(r.sounds || []); } catch { /* optional */ }
  };
  const loadMusic = async () => {
    try { const r = await get('/api/music/state'); setMusic(r.tracks || []); } catch { /* optional */ }
  };

  useEffect(() => { loadVoice(); loadSfx(); loadMusic(); }, []);

  const previewSound = (url) => {
    const a = playerRef.current; if (!a) return;
    a.src = url; a.currentTime = 0; a.play().catch(() => {});
  };

  const syncVoice = async () => {
    setBusy('Syncing voice…');
    try {
      const r = await post('/api/voice/sync-timeline', { timeline: S.tl, replace: true, captions: true });
      await Promise.all([loadDoc(), loadAssets()]);
      toast(`Synced ${r.count} voice clip${r.count === 1 ? '' : 's'} and bound captions to the timeline.`);
    } catch (e) { toast(e.message, 'error'); } finally { setBusy(''); }
  };

  const savePron = async (nextDict) => {
    try {
      const r = await post('/api/voice/pronunciation', nextDict);
      if (r && r.pronunciation) setPronDict(r.pronunciation);
      toast('Pronunciation list saved.');
    } catch (e) { toast(e.message, 'error'); }
  };
  const addPron = () => {
    const w = word.trim(), sp = spoken.trim();
    if (!w || !sp) return;
    const next = { ...pronDict, [pronScope]: { ...(pronDict[pronScope] || {}), [w]: sp } };
    setPronDict(next); setWord(''); setSpoken('');
    savePron(next);
  };
  const delPron = (k) => {
    const copy = { ...(pronDict[pronScope] || {}) };
    delete copy[k];
    const next = { ...pronDict, [pronScope]: copy };
    setPronDict(next);
    savePron(next);
  };

  const setupEngines = async () => {
    const engines = Object.keys(pickEng).filter((k) => pickEng[k]);
    if (!engines.length) return toast('Pick at least one engine to install.', 'error');
    setBusy('Starting engine setup…');
    try {
      await post('/api/voice/setup', { engines, variants: ['turbo'], gpu: 'auto' });
      toast('Voice engine setup started. Check the main app log for progress.');
      setTimeout(loadVoice, 3000);
    } catch (e) { toast(e.message, 'error'); } finally { setBusy(''); }
  };

  const loadStarterSfx = async () => {
    setBusy('Generating starter SFX…');
    try {
      await post('/api/sfx/starter', {});
      setTimeout(async () => { await loadSfx(); setBusy(''); toast('Starter SFX library loaded.'); }, 1200);
    } catch (e) { setBusy(''); toast(e.message, 'error'); }
  };
  const addSfx = async (id) => {
    try {
      await post('/api/sfx/add-clip', { id, start: S.playhead, timeline: S.tl });
      await Promise.all([loadDoc(), loadAssets()]);
      toast('Added SFX clip at playhead.');
    } catch (e) { toast(e.message, 'error'); }
  };

  const addMusic = async (id) => {
    try {
      await post('/api/music/add-clip', { id, start: S.playhead, timeline: S.tl, duck: true, duckTo: 0.25 });
      await Promise.all([loadDoc(), loadAssets()]);
      toast('Added music clip with voice ducking.');
    } catch (e) { toast(e.message, 'error'); }
  };

  const readySegs = voice && Array.isArray(voice.segments) ? voice.segments.filter((s) => s.state === 'ready').length : 0;
  const totalSegs = voice && Array.isArray(voice.segments) ? voice.segments.length : 0;
  const filteredSfx = sfx.filter((s) => !sfxFilter.trim() || `${s.name} ${s.category} ${(s.tags || []).join(' ')}`.toLowerCase().includes(sfxFilter.trim().toLowerCase()));
  const curDict = pronDict[pronScope] || {};
  const installed = (voice && voice.installed) || {};

  return (
    <div className="bin audio-panel">
      <audio ref={playerRef} preload="none" />
      <div className="audio-tabs">
        <button className={tab === 'voice' ? 'active' : ''} onClick={() => { setTab('voice'); loadVoice(); }}>Voice</button>
        <button className={tab === 'sfx' ? 'active' : ''} onClick={() => { setTab('sfx'); loadSfx(); }}>SFX ({sfx.length})</button>
        <button className={tab === 'music' ? 'active' : ''} onClick={() => { setTab('music'); loadMusic(); }}>Music ({music.length})</button>
      </div>
      {busy && <div className="note">{busy}</div>}

      {tab === 'voice' && (
        <div className="audio-body">
          <div className="group">
            <h4>Voiceover on timeline</h4>
            <div className="dim small">{readySegs} of {totalSegs} voice segment{totalSegs === 1 ? '' : 's'} ready.</div>
            <div className="row-btns">
              <button className="primary" disabled={!readySegs || !!busy} onClick={syncVoice}>Sync voice + captions to timeline</button>
              <a className="btn-link" href="/" target="_blank" rel="noreferrer">Open Voice tab ↗</a>
            </div>
          </div>

          <div className="group">
            <h4>Pronunciation list
              <span className="pron-scope">
                <button className={`mini${pronScope === 'project' ? ' active' : ''}`} onClick={() => setPronScope('project')}>Project</button>
                <button className={`mini${pronScope === 'global' ? ' active' : ''}`} onClick={() => setPronScope('global')}>Global</button>
              </span>
            </h4>
            <div className="dim small">Respell tricky words for TTS only; captions keep the real spelling.</div>
            <div className="pron-add">
              <input value={word} placeholder="Word (e.g. Remotion)" onChange={(e) => setWord(e.target.value)} />
              <input value={spoken} placeholder="Spoken as (e.g. ree-motion)" onChange={(e) => setSpoken(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') addPron(); }} />
              <button className="mini" disabled={!word.trim() || !spoken.trim()} onClick={addPron}>Add</button>
            </div>
            <div className="pron-list">
              {Object.keys(curDict).length === 0 && <div className="dim small">No {pronScope} overrides yet.</div>}
              {Object.entries(curDict).map(([k, v]) => (
                <div key={k} className="pron-row">
                  <span><b>{k}</b> → {v}</span>
                  <button className="mini" title="Remove" onClick={() => delPron(k)}>✕</button>
                </div>
              ))}
            </div>
          </div>

          <div className="group">
            <h4>Voice engines setup</h4>
            <div className="eng-list">
              {ENGINES.map((e) => {
                const ok = e.id === 'chatterbox' ? Array.isArray(installed.chatterbox) && installed.chatterbox.length > 0 : !!installed[e.id];
                return (
                  <label key={e.id} className="chk eng-row">
                    <input type="checkbox" checked={!!pickEng[e.id]} onChange={(ev) => setPickEng({ ...pickEng, [e.id]: ev.target.checked })} />
                    <span>{e.label}</span>
                    <span className={`eng-pill${ok ? ' ok' : ''}`}>{ok ? 'installed' : 'not installed'}</span>
                  </label>
                );
              })}
            </div>
            <button disabled={!!busy} onClick={setupEngines}>Install selected engines</button>
          </div>
        </div>
      )}

      {tab === 'sfx' && (
        <div className="audio-body">
          <div className="bin-actions">
            <input value={sfxFilter} placeholder="Filter SFX…" onChange={(e) => setSfxFilter(e.target.value)} style={{ flex: 1 }} />
            <button onClick={loadStarterSfx} disabled={!!busy} title="Generate 12 CC0 starter sound effects">Starter SFX</button>
          </div>
          <div className="cards">
            {filteredSfx.length === 0 && <div className="empty">No SFX in the library yet.<br />Click <b>Starter SFX</b> to load the 12 starter sounds.</div>}
            {filteredSfx.map((s) => (
              <div key={s.id} className="card">
                <button className="add" title="Preview" onClick={() => previewSound(`/media/sfx/${s.file}`)}>▶</button>
                <div className="meta">
                  <b className="nm">{s.name || s.id}</b>
                  <span className="sub">{s.category || 'sfx'}{s.duration ? ` · ${s.duration.toFixed(2)}s` : ''}</span>
                </div>
                <button className="add" title="Add SFX at playhead" onClick={() => addSfx(s.id)}>＋</button>
              </div>
            ))}
          </div>
        </div>
      )}

      {tab === 'music' && (
        <div className="audio-body">
          <div className="dim small" style={{ padding: '4px 8px' }}>Music clips automatically duck under voice clips. Adjust duck level in the Inspector.</div>
          <div className="cards">
            {music.length === 0 && <div className="empty">No music tracks in the library yet.<br />Import tracks in the main app's <a href="/" target="_blank" rel="noreferrer">Music tab</a>.</div>}
            {music.map((t) => (
              <div key={t.id} className="card">
                <button className="add" title="Preview" onClick={() => previewSound(`/media/music/${t.file}`)}>▶</button>
                <div className="meta">
                  <b className="nm">{t.name || t.id}</b>
                  <span className="sub">{t.mood || 'music'}{t.duration ? ` · ${Math.round(t.duration)}s` : ''}</span>
                </div>
                <button className="add" title="Add music at playhead (with ducking)" onClick={() => addMusic(t.id)}>＋</button>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
