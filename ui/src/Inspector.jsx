import { useEffect, useState } from 'react';
import { useS, S, run, set, seek, clipById, assetOf, toast } from './store.js';
import { get, post, getTimelineId } from './api.js';
import { timecode, shortTime } from './util.js';

function Num({ label, value, onCommit, step = 1, min, max, unit, digits = 2 }) {
  const show = (v) => (v === undefined || v === null ? '' : String(Math.round(v * 10 ** digits) / 10 ** digits));
  const [t, setT] = useState(show(value));
  useEffect(() => setT(show(value)), [value]);
  const done = () => { const n = Number(t); if (t.trim() === '' || !Number.isFinite(n)) return setT(show(value)); if (n !== value) onCommit(n); };
  return (
    <label className="f"><span>{label}</span>
      <input type="number" value={t} step={step} min={min} max={max} onChange={(e) => setT(e.target.value)} onBlur={done} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') { setT(show(value)); e.currentTarget.blur(); } }} />
      {unit && <em>{unit}</em>}
    </label>
  );
}

function Text({ value, onCommit, rows = 3 }) {
  const [t, setT] = useState(value);
  useEffect(() => setT(value), [value]);
  return <textarea rows={rows} value={t} onChange={(e) => setT(e.target.value)} onBlur={() => { if (t !== value) onCommit(t); }} />;
}

export function Inspector() {
  const doc = useS((s) => s.doc);
  const sel = useS((s) => s.sel);
  const fps = useS((s) => s.fps);
  const c = doc && sel ? doc.clips.find((x) => x.id === sel) : null;
  if (!doc) return null;
  const s = doc.settings;
  if (!c) {
    return (
      <div className="insp">
        <div className="hint">Select a clip to edit it.<br /><br />
          <b>Shortcuts</b><br />Space play · S split · Delete remove · Shift+Delete remove and close the gap · Ctrl+Z / Ctrl+Y undo / redo · ← → step a frame · M marker · Ctrl+wheel zoom
        </div>
        <div className="group"><h4>Project editing</h4>
          <label className="chk"><input type="checkbox" checked={s.snap} onChange={(e) => run('set_settings', { snap: e.target.checked })} /> Snap to edges, markers and playhead</label>
          <label className="chk"><input type="checkbox" checked={s.ripple} onChange={(e) => run('set_settings', { ripple: e.target.checked })} /> Delete closes the gap (ripple)</label>
          <label className="chk"><input type="checkbox" checked={s.autoLock} onChange={(e) => run('set_settings', { autoLock: e.target.checked })} /> Lock my edits against the agent</label>
        </div>
      </div>
    );
  }
  const p = c.props || {};
  const locked = doc.locks[c.id] !== undefined;
  const asset = assetOf(c.assetId);
  const visual = ['footage', 'image', 'title', 'caption', 'scene', 'overlay'].includes(c.type);
  const hasSound = ['footage', 'audio', 'voice', 'sfx', 'music'].includes(c.type);
  const timed = ['footage', 'audio', 'voice', 'sfx', 'music'].includes(c.type);
  const setProp = (k, v) => run('set_clip', { clipId: c.id, props: { [k]: v } });
  const tr = c.transition || { type: 'none', frames: 15 };
  return (
    <div className="insp">
      <div className="group">
        <h4>{c.type[0].toUpperCase() + c.type.slice(1)} <span className="dim">{c.id}</span></h4>
        <label className="f"><span>Name</span><input defaultValue={c.name} key={c.id + c.name} onBlur={(e) => { if (e.target.value !== c.name) run('set_clip', { clipId: c.id, name: e.target.value }); }} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} /></label>
        {c.type === 'scene' && <SceneField c={c} />}
        {asset && <div className="dim small">From {asset.name}</div>}
        <div className="grid2">
          <Num label="Starts at (frame)" value={c.start} digits={0} min={0} onCommit={(v) => run('move', { clipId: c.id, start: Math.round(v) })} />
          <div className="f ro"><span>Length</span><b>{shortTime(c.duration, fps)} <i className="dim">({c.duration}f)</i></b></div>
        </div>
        <div className="dim small">{timecode(c.start, fps)} → {timecode(c.start + c.duration, fps)}</div>
      </div>

      {(c.type === 'title' || c.type === 'caption') && (
        <div className="group"><h4>Text</h4><Text value={c.text} onCommit={(t) => run('set_clip', { clipId: c.id, text: t })} /></div>
      )}

      {visual && (
        <div className="group"><h4>Position and look <button className="link" onClick={() => run('set_clip', { clipId: c.id, props: { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 } })}>reset</button></h4>
          <div className="grid2">
            <Num label="X" value={p.x || 0} digits={0} onCommit={(v) => setProp('x', v)} unit="px" />
            <Num label="Y" value={p.y || 0} digits={0} onCommit={(v) => setProp('y', v)} unit="px" />
            <Num label="Scale" value={p.scale === undefined ? 1 : p.scale} step={0.05} min={0.01} onCommit={(v) => setProp('scale', v)} unit="×" />
            <Num label="Rotate" value={p.rotation || 0} step={1} onCommit={(v) => setProp('rotation', v)} unit="°" />
          </div>
          <label className="f"><span>Opacity</span><input type="range" min="0" max="1" step="0.01" value={p.opacity === undefined ? 1 : p.opacity} onChange={(e) => setProp('opacity', Number(e.target.value))} /></label>
        </div>
      )}

      {(c.type === 'footage' || c.type === 'image') && (
        <div className="group"><h4>Fit in the frame</h4>
          <label className="chk"><input type="checkbox" checked={(p.cover || 0) >= 0.5} onChange={(e) => setProp('cover', e.target.checked ? 1 : 0)} /> Fill the frame (crop the edges)</label>
          {(p.cover || 0) >= 0.5 && <label className="f"><span>Crop focus: left ↔ right</span><input type="range" min="0" max="1" step="0.01" value={p.focusX === undefined ? 0.5 : p.focusX} onChange={(e) => setProp('focusX', Number(e.target.value))} /></label>}
        </div>
      )}

      {(timed || hasSound) && (
        <div className="group"><h4>Speed and sound</h4>
          <div className="grid2">
            {timed && <Num label="Speed" value={c.speed} step={0.1} min={0.1} max={16} onCommit={(v) => run('set_speed', { clipId: c.id, speed: v })} unit="×" />}
            {hasSound && <Num label="Volume" value={c.volume} step={0.1} min={0} max={4} onCommit={(v) => run('set_clip', { clipId: c.id, volume: v })} unit="×" />}
            {hasSound && <Num label="Fade in" value={p.fadeIn || 0} step={0.1} min={0} max={30} onCommit={(v) => setProp('fadeIn', v)} unit="s" />}
            {hasSound && <Num label="Fade out" value={p.fadeOut || 0} step={0.1} min={0} max={30} onCommit={(v) => setProp('fadeOut', v)} unit="s" />}
          </div>
        </div>
      )}

      {c.type === 'music' && (
        <div className="group"><h4>Music ducking</h4>
          <label className="chk"><input type="checkbox" checked={p.duck === undefined || p.duck >= 0.5} onChange={(e) => setProp('duck', e.target.checked ? 1 : 0)} /> Duck automatically under voice</label>
          {(p.duck === undefined || p.duck >= 0.5) && (
            <Num label="Duck level" value={p.duckTo === undefined ? 0.25 : p.duckTo} step={0.05} min={0.05} max={1} onCommit={(v) => setProp('duckTo', v)} unit="×" />
          )}
        </div>
      )}

      {c.bindId && (
        <div className="group"><h4>Voice binding</h4>
          <div className="dim small">Moves, trims, splits and deletes with clip <b>{c.bindId}</b>.</div>
          <div className="row-btns">
            <button className="mini" onClick={() => set({ sel: c.bindId })}>Select voice clip</button>
            <button className="mini" onClick={() => run('set_clip', { clipId: c.id, bindId: '' })}>Unbind</button>
          </div>
        </div>
      )}
      {c.type === 'voice' && doc.clips.some((x) => x.bindId === c.id) && (
        <div className="group"><h4>Bound caption</h4>
          <div className="row-btns">
            {doc.clips.filter((x) => x.bindId === c.id).map((cap) => (
              <button key={cap.id} className="mini" onClick={() => set({ sel: cap.id })}>Select caption {cap.id}</button>
            ))}
          </div>
        </div>
      )}

      {visual && (
        <div className="group"><h4>Transition in</h4>
          <div className="grid2">
            <label className="f"><span>Type</span>
              <select value={tr.type} onChange={(e) => run('set_transition', { clipId: c.id, type: e.target.value, ...(e.target.value !== 'none' && e.target.value !== 'cut' ? { frames: Math.min(tr.frames || 15, c.duration) } : {}) })}>
                {['none', 'cut', 'fade', 'dissolve', 'wipe', 'slide', 'zoom'].map((t) => <option key={t}>{t}</option>)}
              </select></label>
            {tr.type !== 'none' && tr.type !== 'cut' && <Num label="Frames" value={tr.frames} digits={0} min={1} max={c.duration} onCommit={(v) => run('set_transition', { clipId: c.id, type: tr.type, frames: Math.round(v) })} />}
          </div>
        </div>
      )}

      <div className="group row-btns">
        <button onClick={() => (S.playhead > c.start && S.playhead < c.start + c.duration ? run('split', { clipId: c.id, at: S.playhead }) : toast('Put the playhead inside this clip to split it.'))}>Split (S)</button>
        <button onClick={() => run('delete', { clipId: c.id })}>Delete</button>
        <button onClick={() => run('ripple_delete', { clipId: c.id })} title="Delete and close the gap">Delete + close gap</button>
        <button onClick={() => run(locked ? 'unlock' : 'lock', { clipId: c.id })}>{locked ? '🔓 Unlock for agent' : '🔒 Lock against agent'}</button>
      </div>
    </div>
  );
}

const STOP_NAMES = { cutlist: 'Cut list', storyboard: 'Storyboard', plates: 'Plates', draft: 'Draft review' };
/* Cut list / storyboard as pictures with rows. Made on demand: scene frames can take a while. */
function StopSheet({ stop, rev }) {
  const [j, setJ] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const load = (page = 1) => { setBusy(true); setErr(''); get(`/api/agent/stopsheet?stop=${stop}&page=${page}`).then(setJ).catch((e) => setErr(e.message)).finally(() => setBusy(false)); };
  return (
    <div>
      <button className="mini" disabled={busy} onClick={() => (j && j.rev === rev ? setJ(null) : load())}>{busy ? 'Making pictures…' : j && j.rev === rev ? `Hide ${STOP_NAMES[stop].toLowerCase()}` : `Show ${STOP_NAMES[stop].toLowerCase()}`}</button>
      {err && <div className="small">{err}</div>}
      {j && <div className="sheet">
        {j.rev !== rev && <div className="small">Made at an older revision. Show it again.</div>}
        {j.rows.map((r, i) => <figure key={i} onClick={() => r.frame !== null && seek(r.frame)}>{r.url && <img src={r.url} alt="" />}<figcaption className="small">{r.label}</figcaption></figure>)}
        {j.pages > 1 && <div className="row-btns"><button className="mini" disabled={busy || j.page <= 1} onClick={() => load(j.page - 1)}>‹ Previous</button><span className="small">{j.page}/{j.pages}</span><button className="mini" disabled={busy || j.page >= j.pages} onClick={() => load(j.page + 1)}>Next ›</button></div>}
      </div>}
    </div>
  );
}

/* A change asked for in plain words, and afterwards what the agent did about it. */
function Tweak({ t, rev }) {
  const [j, setJ] = useState(null);
  const [busy, setBusy] = useState(false);
  const show = () => { if (j && j.rev === rev) return setJ(null); setBusy(true); get(`/api/agent/tweak?id=${t.commentId}`).then(setJ).catch((e) => toast(e.message)).finally(() => setBusy(false)); };
  return (
    <div>
      <div className={`li${t.resolved ? ' done' : ''}`}><span className="txt">{t.text}</span><button className="mini" disabled={busy} onClick={show}>{busy ? '…' : j && j.rev === rev ? 'Hide' : 'What changed'}</button></div>
      {j && <div className="sheet">
        {(j.changes.length ? j.changes : ['No changes yet.']).map((x, i) => <div key={i} className="small">{x}</div>)}
        {j.pictures.map((p) => <div key={p.frame} className="pair" onClick={() => seek(p.frame)}>{['before', 'after'].map((k) => <figure key={k}>{p[k] ? <img src={p[k]} alt="" /> : <div className="small dim">nothing here</div>}<figcaption className="small dim">{k}, frame {p.frame}</figcaption></figure>)}</div>)}
        {j.notes.map((n, i) => <div key={i} className="small dim">{n}</div>)}
      </div>}
    </div>
  );
}

function Review() {
  const [ask, setAsk] = useState('');
  const rev = useS((s) => s.doc && s.doc.rev);
  const [r, setR] = useState(null);
  const [err, setErr] = useState('');
  const load = () => get('/api/doc/review').then(setR).catch((e) => setErr(e.message));
  // polled: a submit from the agent changes no revision
  useEffect(() => { load(); const t = setInterval(load, 3000); return () => clearInterval(t); }, [rev, getTimelineId()]);
  const send = (what, body) => post(`/api/doc/review/${what}`, body).then((j) => { setR(j); setErr(''); }).catch((e) => { setErr(e.message); load(); });
  if (!r) return null;
  const askNow = () => { if (ask.trim()) { send('tweak', { frame: S.playhead, text: ask.trim() }); setAsk(''); } };
  return (
    <div className="group"><h4>Review stops</h4>
      <select value={r.mode} onChange={(e) => send('mode', { mode: e.target.value })}>
        <option value="manual">Manual: agent only suggests</option>
        <option value="review">Review stops: agent waits for you</option>
        <option value="autopilot">Autopilot: agent does not wait</option>
      </select>
      {r.mode === 'review' && r.stops.map((s, i) => (
        <div key={s.name} className="li">
          <span>{STOP_NAMES[s.name]} <span className="dim small">{{ approved: 'approved', outdated: 'changed since approval', waiting: 'waiting for you', open: 'not approved' }[s.state]}</span>
            {s.note && <div className="dim small">{s.note}</div>}
            {s.since && s.since.map((x, k) => <div key={k} className="small">{x}</div>)}</span>
          {s.state !== 'approved' && <button className="mini" disabled={r.stops.slice(0, i).some((x) => x.state !== 'approved')} onClick={() => send('approve', { stop: s.name, hash: s.hash })}>Approve</button>}
        </div>
      ))}
      <StopSheet key={`c${getTimelineId()}`} stop="cutlist" rev={rev} />
      <StopSheet key={`s${getTimelineId()}`} stop="storyboard" rev={rev} />
      <div className="pathrow"><input value={ask} placeholder="Ask for a change at the playhead" onChange={(e) => setAsk(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') askNow(); }} />
        <button disabled={!ask.trim()} onClick={askNow}>Ask</button></div>
      {(r.tweaks || []).slice(-5).reverse().map((t) => <Tweak key={t.commentId} t={t} rev={rev} />)}
      {err && <div className="small">{err}</div>}
    </div>
  );
}

export function Notes() {
  const doc = useS((s) => s.doc);
  const fps = useS((s) => s.fps);
  const [text, setText] = useState('');
  if (!doc) return null;
  const pend = doc.proposals.filter((p) => p.status === 'pending');
  return (
    <div className="insp">
      <Review />
      {pend.length > 0 && (
        <div className="group"><h4>Agent suggestions</h4>
          {pend.map((p) => (
            <div key={p.id} className="prop">
              <div><b>{p.note || 'Proposed changes'}</b><div className="dim small">{p.commands.length} change{p.commands.length === 1 ? '' : 's'}: {[...new Set(p.commands.map((x) => x.command))].join(', ')}</div></div>
              <div className="row-btns"><button className="ok" onClick={() => run('accept_proposal', { proposalId: p.id })}>Accept</button><button onClick={() => run('reject_proposal', { proposalId: p.id })}>Reject</button></div>
            </div>
          ))}
        </div>
      )}
      <div className="group"><h4>Markers <button className="link" onClick={() => run('add_marker', { frame: S.playhead, label: '' })}>＋ at playhead (M)</button></h4>
        {doc.markers.length === 0 && <div className="dim small">None yet.</div>}
        {[...doc.markers].sort((a, b) => a.frame - b.frame).map((m) => (
          <div key={m.id} className="li"><a onClick={() => seek(m.frame)}>{timecode(m.frame, fps)}</a>
            <input className="inl" defaultValue={m.label} placeholder="label" onBlur={(e) => { /* label edit = remove + add is overkill; labels are set by the agent or on creation */ }} readOnly />
            <button className="mini" onClick={() => run('remove_marker', { markerId: m.id })}>✕</button></div>
        ))}
      </div>
      <div className="group"><h4>Comments</h4>
        <div className="pathrow"><input value={text} placeholder="Comment at the playhead" onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && text.trim()) { run('add_comment', { frame: S.playhead, text: text.trim() }); setText(''); } }} />
          <button disabled={!text.trim()} onClick={() => { run('add_comment', { frame: S.playhead, text: text.trim() }); setText(''); }}>Add</button></div>
        {doc.comments.length === 0 && <div className="dim small">None yet.</div>}
        {[...doc.comments].sort((a, b) => a.frame - b.frame).map((m) => (
          <div key={m.id} className={`li comment-row${m.resolved ? ' done' : ''}`}>
            <a onClick={() => seek(m.frame)}>{timecode(m.frame, fps)}</a>
            <span className="txt"><b>{m.author}:</b> {m.text}</span>
            <button className="mini" title={m.resolved ? 'Reopen' : 'Resolve'} onClick={() => run('resolve_comment', { commentId: m.id, resolved: !m.resolved })}>{m.resolved ? '↺' : '✓'}</button>
            <button className="mini" onClick={() => run('remove_comment', { commentId: m.id })}>✕</button>
          </div>
        ))}
      </div>
    </div>
  );
}

function SceneField({ c }) {
  const scenes = useS((s) => s.scenes);
  const ids = scenes.map((x) => x.id);
  const list = c.scene && !ids.includes(c.scene) ? [c.scene, ...ids] : ids;
  return (
    <label className="f"><span>Scene</span>
      <select value={c.scene || ''} onChange={(e) => run('set_clip', { clipId: c.id, scene: e.target.value })}>
        {list.map((id) => <option key={id} value={id}>{id}{ids.includes(id) ? '' : ' (not in project)'}</option>)}
      </select>
    </label>
  );
}
