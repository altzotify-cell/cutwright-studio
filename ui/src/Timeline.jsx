import { useEffect, useMemo, useRef, useState } from 'react';
import { useS, S, set, run, orderedTracks, assetOf, addAsset, scrub, toast, timelineEnd, planDrop, applyDrop, openMenu, copyClip, cutClip, pasteAt, duplicateClip, addTitle, addCaption, snapEnabled, splitAtPlayhead, clipById } from './store.js';
import { snapEdge, snapPoints } from './snap.js';
import { clamp, clipEnd, KIND_COLOR, TRACK_ACCEPTS, timecode, shortTime, assetTrackKind } from './util.js';

export const HEAD_W = 156;
const RULER_H = 30;
const ROW_H = { video: 58, audio: 46, caption: 38 };
export const dragState = { assetId: null };

/* ---------- waveform cache ---------- */
const waves = new Map();
function loadWave(url) {
  if (!waves.has(url)) waves.set(url, fetch(url).then((r) => (r.ok ? r.arrayBuffer() : null)).then((b) => (b ? new Uint8Array(b) : null)).catch(() => null));
  return waves.get(url);
}
function Wave({ url, from, to, width, height, color }) {
  const ref = useRef(null);
  useEffect(() => {
    let dead = false;
    loadWave(url).then((bytes) => {
      const cv = ref.current; if (dead || !cv || !bytes) return;
      const w = Math.max(1, Math.min(4000, Math.floor(width)));
      cv.width = w; cv.height = height;
      const g = cv.getContext('2d'); g.clearRect(0, 0, w, height);
      g.fillStyle = color;
      const pps = 25;
      for (let x = 0; x < w; x++) {
        const a = Math.floor((from + ((to - from) * x) / w) * pps), b = Math.max(a + 1, Math.floor((from + ((to - from) * (x + 1)) / w) * pps));
        let m = 0; for (let i = a; i < b && i < bytes.length; i++) if (bytes[i] > m) m = bytes[i];
        const h = Math.max(1, (m / 255) * height * 0.9);
        g.fillRect(x, (height - h) / 2, 1, h);
      }
    });
    return () => { dead = true; };
  }, [url, from, to, Math.floor(width), height, color]);
  return <canvas ref={ref} className="wave" style={{ width: Math.min(4000, width), height }} />;
}

function Thumbs({ asset, clip, fps, zoom, height, w }) {
  const t = asset.thumbnails; if (!t) return null;
  const tileW = Math.round(height * 16 / 9);
  const n = Math.min(60, Math.ceil(w / tileW));
  const interval = t.intervalSeconds || 1;
  const tiles = [];
  for (let i = 0; i < n; i++) {
    const sec = (clip.in + ((i * tileW) / zoom) * clip.speed) / fps;
    const idx = clamp(Math.floor(sec / interval) + 1, 1, t.count);
    tiles.push(<img key={i} draggable={false} alt="" src={t.urlPattern.replace('%04d', String(idx).padStart(4, '0'))} style={{ width: tileW, height }} />);
  }
  return <div className="thumbs">{tiles}</div>;
}

function ClipView({ clip, track, live, zoom, fps, selected, locked, onDown, onEdge, onMenu }) {
  const asset = assetOf(clip.assetId);
  const w = Math.max(3, live.duration * zoom);
  const h = ROW_H[track.kind] - 8;
  const color = KIND_COLOR[clip.type] || '#888';
  const showWave = asset && asset.waveform && (clip.type === 'audio' || clip.type === 'voice' || clip.type === 'sfx' || clip.type === 'music' || clip.type === 'footage');
  const showThumbs = asset && (clip.type === 'footage' || clip.type === 'image') && w > 40;
  const from = live.in / fps, to = (live.in + live.duration * clip.speed) / fps;
  const ghost = clip.ghost;
  return (
    <div
      className={`clip t-${clip.type}${selected ? ' sel' : ''}${ghost ? ' ghost' : ''}${live.moving ? ' moving' : ''}${live.insert ? ' inserting' : ''}${live.how && live.how !== 'free' && live.moving ? ' relocated' : ''}`}
      style={{ left: live.start * zoom, width: w, height: h, '--c': color }}
      onPointerDown={ghost ? undefined : onDown}
      onContextMenu={ghost ? undefined : onMenu}
      title={`${clip.name || clip.type} · ${shortTime(clip.duration, fps)}${clip.speed !== 1 ? ` · ${clip.speed}x` : ''}`}
    >
      {showThumbs && <Thumbs asset={asset} clip={{ ...clip, in: live.in }} fps={fps} zoom={zoom} height={showWave ? h * 0.62 : h} w={w} />}
      {showWave && <div className="wavebox" style={{ height: showThumbs ? h * 0.38 : h }}><Wave url={asset.waveform.url} from={from} to={to} width={w} height={showThumbs ? h * 0.38 : h} color="rgba(255,255,255,.75)" /></div>}
      <div className="clip-label">
        {locked && <span className="lock" title="Locked: the agent cannot change this clip">🔒</span>}
        {clip.bindId && <span className="lock" title={`Bound to ${clip.bindId}`}>🔗</span>}
        {clip.type === 'music' && (!clip.props || clip.props.duck === undefined || clip.props.duck >= 0.5) && <span className="lock" title="Ducks automatically under voice">⬇</span>}
        <span>{clip.type === 'title' || clip.type === 'caption' ? (clip.text || clip.name) : (clip.name || clip.type)}</span>
        {clip.transition && clip.transition.type !== 'none' && <span className="tr" title={`Transition: ${clip.transition.type}`}>◢</span>}
      </div>
      {!ghost && <div className="edge l" onPointerDown={(e) => onEdge(e, 'start')} />}
      {!ghost && <div className="edge r" onPointerDown={(e) => onEdge(e, 'end')} />}
    </div>
  );
}

function ruleStep(zoom, fps) {
  const target = 90 / zoom; // frames per label
  const opts = [1, 2, 5, 10, fps / 2, fps, fps * 2, fps * 5, fps * 10, fps * 30, fps * 60, fps * 300, fps * 600].map(Math.round).filter((v) => v > 0);
  return opts.find((o) => o >= target) || opts[opts.length - 1];
}

export default function Timeline() {
  const doc = useS((s) => s.doc);
  const fps = useS((s) => s.fps);
  const zoom = useS((s) => s.zoom);
  const sel = useS((s) => s.sel);
  const playhead = useS((s) => s.playhead);
  const assets = useS((s) => s.assets);
  const scroller = useRef(null);
  const lanes = useRef({});
  const [drag, setDrag] = useState(null);       // {clipId, mode, d, trackId, moved}
  const [over, setOver] = useState(null);       // lane highlighted for asset drop
  const [scrubbing, setScrubbing] = useState(false);
  const [overTrack, setOverTrack] = useState(null);

  const tracks = useMemo(() => (doc ? orderedTracks(doc) : []), [doc]);
  const end = doc ? timelineEnd() : 0;
  const viewW = scroller.current ? scroller.current.clientWidth : 1000;
  const contentW = Math.max(end + fps * 20, (viewW - HEAD_W) / zoom + fps * 2) * zoom;

  const xToFrame = (clientX) => {
    const r = scroller.current.getBoundingClientRect();
    return (clientX - r.left + scroller.current.scrollLeft - HEAD_W) / zoom;
  };

  // keep the playhead visible while playing
  useEffect(() => {
    const el = scroller.current; if (!el || !S.playing) return;
    const x = playhead * zoom + HEAD_W;
    if (x > el.scrollLeft + el.clientWidth - 40) el.scrollLeft = x - HEAD_W - 40;
    else if (x < el.scrollLeft + HEAD_W) el.scrollLeft = Math.max(0, x - HEAD_W - 40);
  }, [playhead]);

  // ctrl + wheel zooms around the pointer
  useEffect(() => {
    const el = scroller.current; if (!el) return;
    const onWheel = (e) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      const z = S.zoom, nz = clamp(z * (e.deltaY < 0 ? 1.15 : 1 / 1.15), 0.15, 40);
      const f = xToFrame(e.clientX);
      set({ zoom: nz });
      requestAnimationFrame(() => { const r = el.getBoundingClientRect(); el.scrollLeft = f * nz + HEAD_W - (e.clientX - r.left); });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [zoom]);

  /* ----- ruler scrubbing ----- */
  const onRulerDown = (e) => {
    e.preventDefault();
    setScrubbing(true);
    scrub(xToFrame(e.clientX));
    const move = (ev) => scrub(xToFrame(ev.clientX));
    const up = () => { setScrubbing(false); window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
  };

  /* ----- clip drag / trim ----- */
  const laneAt = (clientY, kinds) => {
    for (const t of tracks) {
      const el = lanes.current[t.id]; if (!el) continue;
      const r = el.getBoundingClientRect();
      if (clientY >= r.top && clientY < r.bottom) return kinds.includes(t.kind) ? t.id : null;
    }
    return null;
  };
  const beginDrag = (e, clip, mode) => {
    if (e.button !== 0) return;
    e.stopPropagation(); e.preventDefault();
    set({ sel: clip.id, rightTab: 'inspector' });
    const track = doc.tracks.find((t) => t.id === clip.trackId);
    const x0 = e.clientX, y0 = e.clientY;
    let cur = { clipId: clip.id, mode, d: 0, trackId: clip.trackId, moved: false, guide: null, plan: null, insert: false };
    const move = (ev) => {
      const dx = ev.clientX - x0, dy = ev.clientY - y0;
      let d = Math.round(dx / zoom);
      if (!cur.moved && Math.abs(dx) < 3 && Math.abs(dy) < 3) return;
      const useSnap = !ev.altKey; // hold Alt to move freely
      let tid = clip.trackId, guide = null, plan = null;
      if (mode === 'move') {
        const t = laneAt(ev.clientY, [track.kind]);
        if (t) tid = t;
        const want = Math.max(0, clip.start + d);
        plan = planDrop(clip, want, tid, { snap: useSnap });
        d = plan.start - clip.start; guide = plan.guide;
        // while the pointer is over a track the clip shows on that track; if it will be moved to another, show that one
        tid = plan.trackId === null ? tid : plan.trackId;
      } else {
        const srcBased = ['footage', 'audio', 'voice', 'sfx', 'music'].includes(clip.type);
        const pts = useSnap && snapEnabled() ? snapPoints(S.doc, clip.id, S.playhead) : [];
        const r = clamp(Math.round(10 / zoom), 2, 40);
        if (mode === 'start') {
          const minD = -Math.min(clip.start, srcBased ? Math.floor(clip.in / clip.speed) : clip.start);
          const sn = snapEdge(pts, clip.start + d, r); d = sn.frame - clip.start; guide = sn.guide;
          d = clamp(d, minD, clip.duration - 1);
        } else {
          const sn = snapEdge(pts, clip.start + clip.duration + d, r); d = sn.frame - (clip.start + clip.duration); guide = sn.guide;
          d = Math.max(d, -(clip.duration - 1));
        }
      }
      cur = { clipId: clip.id, mode, d, trackId: tid, lane: mode === 'move' ? laneAt(ev.clientY, [track.kind]) : null, moved: true, guide, plan, insert: ev.shiftKey && mode === 'move' };
      setDrag(cur);
    };
    const up = (ev) => {
      window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up);
      setDrag(null);
      if (!cur.moved) return;
      if (mode === 'move') {
        const plan = cur.plan; if (!plan) return;
        if (ev.shiftKey) applyDrop(clip, { start: plan.want, trackId: cur.lane || clip.trackId, how: 'free' }, { insert: true });
        else applyDrop(clip, plan, {});
      } else if (cur.d !== 0) {
        run('trim', { clipId: clip.id, edge: mode, by: cur.d, snap: false });
      }
    };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
  };

  /* what a clip looks like right now (during a drag) */
  const liveOf = (c) => {
    if (!drag || drag.clipId !== c.id || !drag.moved) return { start: c.start, duration: c.duration, in: c.in, trackId: c.trackId };
    if (drag.mode === 'move') return { start: c.start + drag.d, duration: c.duration, in: c.in, trackId: drag.trackId, moving: true, how: drag.plan && drag.plan.how, insert: drag.insert };
    if (drag.mode === 'start') return { start: c.start + drag.d, duration: c.duration - drag.d, in: c.in + Math.round(drag.d * c.speed), trackId: c.trackId };
    return { start: c.start, duration: c.duration + drag.d, in: c.in, trackId: c.trackId };
  };

  /* ----- drops from the bin ----- */
  const onLaneDragOver = (e, t) => {
    if (!dragState.assetId) return;
    const a = assets.find((x) => x.id === dragState.assetId);
    if (!a || assetTrackKind(a) !== t.kind) { setOver(null); return; }
    e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; setOver(t.id);
  };
  const onLaneDrop = (e, t) => {
    e.preventDefault(); setOver(null);
    const id = dragState.assetId || e.dataTransfer.getData('text/x-cutwright-asset'); dragState.assetId = null;
    if (!id) return;
    const a = assets.find((x) => x.id === id) || S.unmanaged.find((x) => x.id === id);
    if (a && assetTrackKind(a) !== t.kind) return toast(`That is ${a.kind === 'audio' ? 'an audio' : 'a ' + a.kind} file. Drop it on a ${assetTrackKind(a)} track.`);
    addAsset(id, Math.max(0, Math.round(xToFrame(e.clientX))), t.id);
  };


  /* ----- right-click menus ----- */
  const speedItems = (c) => [0.25, 0.5, 0.75, 1, 1.5, 2, 4].map((v) => ({ label: `${v}×`, checked: c.speed === v, onClick: () => run('set_speed', { clipId: c.id, speed: v }) }));
  const clipMenu = (e, c) => {
    set({ sel: c.id, rightTab: 'inspector' });
    const f = S.playhead, inside = f > c.start && f < clipEnd(c);
    const locked = doc.locks[c.id] !== undefined;
    const hasSpeed = ['footage', 'audio', 'voice', 'sfx', 'music'].includes(c.type);
    openMenu(e, [
      { label: 'Split at playhead', shortcut: 'S', disabled: !inside, onClick: () => run('split', { clipId: c.id, at: S.playhead }) },
      { sep: true },
      { label: 'Cut', shortcut: 'Ctrl+X', onClick: () => cutClip(c.id) },
      { label: 'Copy', shortcut: 'Ctrl+C', onClick: () => copyClip(c.id) },
      { label: 'Paste at playhead', shortcut: 'Ctrl+V', disabled: !S.clipboard, onClick: () => pasteAt(S.playhead, c.trackId) },
      { label: 'Duplicate', shortcut: 'Ctrl+D', onClick: () => duplicateClip(c.id) },
      { sep: true },
      { label: 'Delete', shortcut: 'Del', danger: true, onClick: () => run('delete', { clipId: c.id }) },
      { label: 'Delete + close gap', shortcut: 'Shift+Del', danger: true, onClick: () => run('ripple_delete', { clipId: c.id }) },
      { sep: true },
      ...(hasSpeed ? [{ label: 'Speed', sub: speedItems(c) }] : []),
      { label: locked ? '🔓 Unlock for agent' : '🔒 Lock against agent', onClick: () => run(locked ? 'unlock' : 'lock', { clipId: c.id }) },
      { label: 'Move playhead to start', onClick: () => scrub(c.start) },
    ]);
  };
  const laneMenu = (e, t) => {
    const at = Math.max(0, Math.round(xToFrame(e.clientX)));
    set({ sel: null });
    openMenu(e, [
      { label: 'Paste here', shortcut: 'Ctrl+V', disabled: !S.clipboard, onClick: () => pasteAt(at, t.id) },
      { sep: true },
      ...(t.kind === 'video' ? [{ label: 'Add title here', onClick: () => addTitle(at) }] : []),
      ...(t.kind === 'caption' ? [{ label: 'Add caption here', onClick: () => addCaption(at) }] : []),
      { label: 'Add marker here', shortcut: 'M', onClick: () => run('add_marker', { frame: at, label: '' }) },
      { label: 'Move playhead here', onClick: () => scrub(at) },
      { sep: true },
      { label: t.muted ? 'Unmute track' : 'Mute track', onClick: () => run('set_track', { trackId: t.id, muted: !t.muted }) },
      { label: 'Add a track', sub: ['video', 'audio', 'caption'].map((k) => ({ label: k[0].toUpperCase() + k.slice(1) + ' track', onClick: () => run('add_track', { kind: k }) })) },
    ]);
  };
  const rulerMenu = (e) => {
    const at = Math.max(0, Math.round(xToFrame(e.clientX)));
    openMenu(e, [
      { label: 'Add marker here', shortcut: 'M', onClick: () => run('add_marker', { frame: at, label: '' }) },
      { label: 'Move playhead here', onClick: () => scrub(at) },
      { label: 'Zoom to fit', onClick: () => { const end = timelineEnd(); const w = (scroller.current ? scroller.current.clientWidth : 900) - HEAD_W - 40; if (end > 0) set({ zoom: clamp(w / end, 0.15, 40) }); } },
    ]);
  };

  if (!doc) return <div className="timeline" />;

  const step = ruleStep(zoom, fps);
  const labels = [];
  for (let f = 0; f * zoom < contentW; f += step) labels.push(f);
  const pending = doc.proposals.filter((p) => p.status === 'pending');
  const ghosts = [];
  pending.forEach((p) => p.commands.forEach((cm, i) => {
    if (cm.command !== 'add_clip' || !cm.args) return;
    const a = cm.args; const as = a.assetId ? doc.assets[a.assetId] : null;
    const dur = a.duration || (as && as.durationFrames) || fps * 2;
    ghosts.push({ id: `ghost-${p.id}-${i}`, ghost: true, type: a.type || 'footage', trackId: a.trackId, start: a.start || 0, duration: dur, in: a.in || 0, speed: a.speed || 1, name: a.name || (as && as.name) || 'Proposed clip', assetId: a.assetId || '', text: a.text || '', transition: null, props: {} });
  }));

  return (
    <div className="timeline">
      <div className="tl-scroll" ref={scroller} onPointerDown={(e) => { if (e.target.classList.contains('lane') || e.target.classList.contains('tl-grid')) set({ sel: null }); }}>
        <div className="tl-grid" style={{ width: HEAD_W + contentW }}>
          <div className="rrow" style={{ height: RULER_H }}>
          <div className="tl-corner" style={{ width: HEAD_W, height: RULER_H }}>
            <button className="mini" title="Add a track" onClick={(e) => { const m = e.currentTarget.nextSibling; m.hidden = !m.hidden; }}>＋ Track</button>
            <div className="menu" hidden>
              {['video', 'audio', 'caption'].map((k) => <button key={k} onClick={(e) => { e.currentTarget.parentNode.hidden = true; run('add_track', { kind: k }); }}>{k[0].toUpperCase() + k.slice(1)} track</button>)}
            </div>
          </div>
          <div className="ruler" style={{ width: contentW, height: RULER_H }} onPointerDown={onRulerDown} onContextMenu={rulerMenu}>
            {labels.map((f) => <div key={f} className="tick" style={{ left: f * zoom }}><span>{timecode(f, fps)}</span></div>)}
            {doc.markers.map((m) => <div key={m.id} className="marker" title={m.label || 'Marker'} style={{ left: m.frame * zoom, '--m': m.color || '#eab308' }} onPointerDown={(e) => { e.stopPropagation(); scrub(m.frame); }} />)}
            {doc.comments.filter((c) => !c.resolved).map((c) => <div key={c.id} className={`cmark by-${c.author}`} title={`${c.author}: ${c.text}`} style={{ left: c.frame * zoom }} onPointerDown={(e) => { e.stopPropagation(); scrub(c.frame); set({ rightTab: 'notes' }); }}>💬</div>)}
            <div className="cap" style={{ left: playhead * zoom }} />
          </div>
          </div>
          {tracks.map((t) => {
            const h = ROW_H[t.kind];
            const rowClips = [...doc.clips.filter((c) => liveOf(c).trackId === t.id), ...ghosts.filter((g) => g.trackId === t.id)];
            const hasClips = doc.clips.some((c) => c.trackId === t.id);
            return (
              <div key={t.id} className="row" style={{ height: h }}>
                <div className={`head k-${t.kind}`} style={{ width: HEAD_W }}>
                  <span className="tname" title="Double-click to rename" onDoubleClick={() => { const n = window.prompt('Track name', t.name); if (n && n.trim()) run('set_track', { trackId: t.id, name: n.trim() }); }}>{t.name}</span>
                  <button className={`mini${t.muted ? ' on' : ''}`} title={t.muted ? 'Unmute' : 'Mute this track'} onClick={() => run('set_track', { trackId: t.id, muted: !t.muted })}>{t.muted ? '🔇' : '🔊'}</button>
                  <button className="mini" title="Remove this track" onClick={() => { if (!hasClips || window.confirm(`${t.name} still has clips. Remove the track and its clips?`)) run('remove_track', { trackId: t.id, force: hasClips }); }}>✕</button>
                </div>
                <div className={`lane${over === t.id ? ' over' : ''}`} ref={(el) => { lanes.current[t.id] = el; }} style={{ left: HEAD_W, width: contentW, height: h }}
                  onDragOver={(e) => onLaneDragOver(e, t)} onDragLeave={() => setOver(null)} onDrop={(e) => onLaneDrop(e, t)}
                  onContextMenu={(e) => laneMenu(e, t)}
                  onPointerDown={(e) => { if (e.target === e.currentTarget) { set({ sel: null }); scrub(xToFrame(e.clientX)); } }}>
                  {rowClips.map((c) => (
                    <ClipView key={c.id} clip={c} track={t} live={c.ghost ? { start: c.start, duration: c.duration, in: c.in } : liveOf(c)} zoom={zoom} fps={fps}
                      selected={sel === c.id} locked={doc.locks[c.id] !== undefined}
                      onDown={(e) => beginDrag(e, c, 'move')} onEdge={(e, edge) => beginDrag(e, c, edge)} onMenu={(e) => clipMenu(e, c)} />
                  ))}
                </div>
              </div>
            );
          })}
          {drag && drag.moved && drag.guide != null && <div className="snapline" style={{ left: HEAD_W + drag.guide * zoom, top: RULER_H }} />}
          {drag && drag.moved && drag.mode === 'move' && drag.plan && drag.plan.how !== 'free' && !drag.insert && <div className="drophint">{drag.plan.how === 'slid' ? 'Slides to the nearest free spot' : drag.plan.how === 'track' ? 'Goes to a free track' : 'A new track will be made'} · hold Shift to insert</div>}
          {drag && drag.moved && drag.insert && <div className="drophint ins">Insert: later clips move right</div>}
          <div className="playhead" style={{ left: HEAD_W + playhead * zoom, top: RULER_H }} />
        </div>
      </div>
    </div>
  );
}
