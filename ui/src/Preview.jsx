import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import Moveable from 'react-moveable';
import { useS, S, assetOf, run, set, orderedTracks, togglePlay, scrub, timelineEnd, toast, warmPreview } from './store.js';
import { clipEnd, timecode, clamp } from './util.js';

const VISUAL = ['footage', 'image', 'title', 'caption', 'scene', 'overlay'];
const srcTime = (clip, frame, fps) => (clip.in + (frame - clip.start) * clip.speed) / fps;

/** One <video> per active footage clip. Keeps itself in step with the playhead. */
function ClipVideo({ clip, url, muted, fps, fit }) {
  const ref = useRef(null);
  const playhead = useS((s) => s.playhead);
  const playing = useS((s) => s.playing);
  useEffect(() => {
    const v = ref.current; if (!v) return;
    const want = srcTime(clip, playhead, fps);
    v.muted = muted;
    v.volume = clamp(clip.volume, 0, 1);
    v.playbackRate = clamp(clip.speed, 0.0625, 16);
    if (playing) {
      if (Math.abs(v.currentTime - want) > 0.3) { try { v.currentTime = want; } catch { /* not ready */ } }
      if (v.paused) v.play().catch(() => {});
    } else {
      if (!v.paused) v.pause();
      if (Math.abs(v.currentTime - want) > 0.5 / fps) { try { v.currentTime = want; } catch { /* not ready */ } }
    }
  }, [playhead, playing, muted, clip.in, clip.start, clip.speed, clip.volume, url]);
  return <video ref={ref} src={url} preload="auto" playsInline style={{ width: '100%', height: '100%', objectFit: fit.cover ? 'cover' : 'contain', objectPosition: `${fit.fx * 100}% 50%`, display: 'block', pointerEvents: 'none' }} />;
}

/** One <video> per active Remotion scene or overlay plate. Plate time 0 corresponds to clip.start. */
function ClipPlate({ clip, url, fps, rendered }) {
  const ref = useRef(null);
  const playhead = useS((s) => s.playhead);
  const playing = useS((s) => s.playing);
  const maxSec = Math.max(0, ((rendered || clip.duration) - 1) / fps);
  const sync = (v, force = false) => {
    if (!v) return;
    const want = clamp((playhead - clip.start) / fps, 0, maxSec);
    v.muted = true;
    v.playbackRate = 1;
    if (playing) {
      if (force || Math.abs(v.currentTime - want) > 0.25) { try { v.currentTime = want; } catch { /* not ready */ } }
      if (want >= maxSec) { if (!v.paused) v.pause(); }
      else if (v.paused) v.play().catch(() => {});
    } else {
      if (!v.paused) v.pause();
      if (force || Math.abs(v.currentTime - want) > 0.5 / fps) { try { v.currentTime = want; } catch { /* not ready */ } }
    }
  };
  useEffect(() => { sync(ref.current, false); }, [playhead, playing, clip.start, maxSec, url]);
  return (
    <video
      ref={ref}
      src={url}
      muted
      preload="auto"
      playsInline
      onLoadedMetadata={(e) => sync(e.currentTarget, true)}
      style={{ width: '100%', height: '100%', objectFit: 'contain', display: 'block', pointerEvents: 'none' }}
    />
  );
}

/** Hidden audio element for an active audio-type clip. */
function ClipAudio({ clip, url, muted, fps, duckFactor = 1 }) {
  const ref = useRef(null);
  const playhead = useS((s) => s.playhead);
  const playing = useS((s) => s.playing);
  useEffect(() => {
    const a = ref.current; if (!a) return;
    const want = srcTime(clip, playhead, fps);
    a.muted = muted; a.volume = clamp(clip.volume * duckFactor, 0, 1); a.playbackRate = clamp(clip.speed, 0.0625, 16);
    if (playing) {
      if (Math.abs(a.currentTime - want) > 0.3) { try { a.currentTime = want; } catch { /* not ready */ } }
      if (a.paused) a.play().catch(() => {});
    } else {
      if (!a.paused) a.pause();
      // only follow a scrub while paused, no sound
    }
  }, [playhead, playing, muted, duckFactor, clip.in, clip.start, clip.speed, clip.volume, url]);
  return <audio ref={ref} src={url} preload="auto" />;
}

/** 0..1 progress of the clip's "transition in" at this frame (1 = finished or none). */
function transProgress(clip, frame) {
  const t = clip.transition;
  if (!t || !t.frames || t.type === 'none' || t.type === 'cut') return 1;
  return clamp((frame - clip.start) / Math.min(t.frames, clip.duration), 0, 1);
}
function layerStyle(clip, k, frame, stageW) {
  const p = clip.props || {};
  const pr = transProgress(clip, frame); const tt = clip.transition ? clip.transition.type : 'none';
  let x = (p.x || 0) * k, y = (p.y || 0) * k, sc = p.scale === undefined ? 1 : p.scale, op = p.opacity === undefined ? 1 : p.opacity;
  const rot = p.rotation || 0; const st = {};
  if (pr < 1) {
    if (tt === 'fade' || tt === 'dissolve') op *= pr;
    else if (tt === 'zoom') { op *= pr; sc *= 0.4 + 0.6 * pr; }
    else if (tt === 'slide') x += (1 - pr) * stageW;
    else if (tt === 'wipe') st.clipPath = `inset(0 ${(1 - pr) * 100}% 0 0)`;
  }
  return { ...st, transform: `translate(${x}px, ${y}px) rotate(${rot}deg) scale(${sc})`, opacity: op };
}

export default function Preview() {
  const doc = useS((s) => s.doc);
  const fps = useS((s) => s.fps);
  const playhead = useS((s) => s.playhead);
  const playing = useS((s) => s.playing);
  const sel = useS((s) => s.sel);
  const proj = useS((s) => s.proj);
  const assets = useS((s) => s.assets);
  const plates = useS((s) => s.plates);
  const lastPlateUrls = useS((s) => s.lastPlateUrls);
  const wrapRef = useRef(null);
  const [box, setBox] = useState({ w: 640, h: 360 });
  const [target, setTarget] = useState(null);
  const gesture = useRef(null);

  useLayoutEffect(() => {
    const el = wrapRef.current; if (!el) return;
    const ro = new ResizeObserver(() => setBox({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el); setBox({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, [!!doc]);
  const k = Math.max(0.05, Math.min((box.w - 16) / proj.width, (box.h - 16) / proj.height));
  const stageW = Math.round(proj.width * k), stageH = Math.round(proj.height * k);

  const layers = useMemo(() => {
    if (!doc) return { visual: [], audio: [] };
    const order = orderedTracks(doc);
    const visual = [], audio = [];
    // draw lowest track first so higher tracks sit on top
    for (const t of [...order].reverse()) {
      for (const c of doc.clips) {
        if (c.trackId !== t.id || playhead < c.start || playhead >= clipEnd(c)) continue;
        if (t.kind === 'audio') audio.push({ c, t }); else visual.push({ c, t });
      }
    }
    return { visual, audio };
  }, [doc, playhead]);

  const selClip = doc && sel ? doc.clips.find((c) => c.id === sel) : null;
  const selActive = selClip && layers.visual.some((l) => l.c.id === sel);
  const frame = useRef({ tx: 0, ty: 0, scale: 1, rot: 0 });
  const targetId = selActive ? sel : null;
  useEffect(() => {
    if (!targetId) { setTarget(null); return; }
    const el = wrapRef.current && wrapRef.current.querySelector(`[data-layer="${targetId}"]`);
    setTarget(el || null);
  }, [targetId, doc, k, playhead === playhead]);

  if (!doc) return <div className="preview-empty">Loading…</div>;
  const end = timelineEnd();

  const urlFor = (c) => {
    const a = assetOf(c.assetId);
    if (!a) return null;
    if (c.type === 'image') return `/media/assets/${a.id}/preview.jpg`;
    return a.proxy ? a.proxy.url : null;
  };
  const audioUrl = (c) => {
    const a = assetOf(c.assetId) || S.unmanaged.find((u) => u.id === c.assetId);
    if (!a) return null;
    return a.audio || a.url || (a.proxy ? a.proxy.url : null);
  };
  const voiceActive = layers.audio.some(({ c, t }) => c.type === 'voice' && !t.muted);

  const commit = () => {
    const f = frame.current;
    if (!selClip) return;
    run('set_clip', { clipId: selClip.id, props: { x: Math.round(f.tx / k), y: Math.round(f.ty / k), scale: Math.round(f.scale * 1000) / 1000, rotation: Math.round(f.rot * 10) / 10 } });
  };
  const applyFrame = (el) => { const f = frame.current; el.style.transform = `translate(${f.tx}px, ${f.ty}px) rotate(${f.rot}deg) scale(${f.scale})`; };

  const startFrame = () => {
    const p = (selClip && selClip.props) || {};
    frame.current = { tx: (p.x || 0) * k, ty: (p.y || 0) * k, scale: p.scale === undefined ? 1 : p.scale, rot: p.rotation || 0 };
  };

  return (
    <div className="preview">
      <div className="preview-stagewrap" ref={wrapRef} onPointerDown={(e) => { if (e.target === e.currentTarget) set({ sel: null }); }}>
        <div className="stage" style={{ width: stageW, height: stageH }}>
          {layers.visual.map(({ c, t }) => {
            const url = urlFor(c);
            const muted = t.muted;
            const isText = c.type === 'title' || c.type === 'caption';
            const cls = `layer${isText ? ' layer-text' : ''}${c.id === sel ? ' is-sel' : ''}`;
            const st = layerStyle(c, k, playhead, stageW);
            const fit = { cover: !!(c.props && c.props.cover >= 0.5), fx: c.props && c.props.focusX !== undefined ? c.props.focusX : 0.5 };
            return (
              <div key={c.id} data-layer={c.id} className={cls} style={st} onPointerDown={(e) => { e.stopPropagation(); set({ sel: c.id, rightTab: 'inspector' }); }}>
                {c.type === 'footage' && (url ? <ClipVideo clip={c} url={url} muted={muted} fps={fps} fit={fit} /> : <div className="ph">No preview yet for {c.name || c.assetId}</div>)}
                {c.type === 'image' && (url ? <img src={url} alt="" draggable={false} style={{ width: '100%', height: '100%', objectFit: fit.cover ? 'cover' : 'contain', objectPosition: `${fit.fx * 100}% 50%`, pointerEvents: 'none' }} /> : <div className="ph">No preview yet</div>)}
                {isText && <div className={`txt ${c.type}`} style={{ fontSize: Math.max(10, (c.type === 'title' ? 96 : 56) * k) }}>{c.text || (c.type === 'title' ? 'Title' : 'Caption')}</div>}
                {(c.type === 'scene' || c.type === 'overlay') && (() => {
                  const pl = plates && plates.clips ? plates.clips[c.id] : null;
                  const liveUrl = (pl && pl.url) || lastPlateUrls[c.id] || null;
                  const updating = !!(pl && (pl.status === 'rendering' || pl.status === 'queued'));
                  const pct = pl && pl.progress ? Math.round(pl.progress * 100) : 0;
                  const title = c.scene || c.name || c.id;
                  if (liveUrl) {
                    return (
                      <>
                        <ClipPlate clip={c} url={liveUrl} fps={fps} rendered={pl && pl.rendered ? pl.rendered : c.duration} />
                        {updating && <div className="plate-badge">Updating {title}… {pct ? `${pct}%` : ''}</div>}
                        {pl && pl.status === 'error' && (
                          <div className="plate-badge err" onPointerDown={(e) => e.stopPropagation()}>
                            Preview update failed <button className="mini" onClick={() => warmPreview(c.id)}>Retry</button>
                          </div>
                        )}
                      </>
                    );
                  }
                  return (
                    <div className="ph scene">
                      <b>{c.type === 'scene' ? 'Scene' : 'Overlay'}: {title}</b>
                      {updating ? (
                        <>
                          <span>{pl.status === 'rendering' ? `Rendering live preview… ${pct}%` : 'Queued for live preview…'}</span>
                          <div className="plate-prog"><i style={{ width: `${Math.max(6, pct)}%` }} /></div>
                        </>
                      ) : pl && pl.status === 'error' ? (
                        <>
                          <span className="plate-err">{pl.error || 'Could not render preview.'}</span>
                          <button className="mini" onPointerDown={(e) => e.stopPropagation()} onClick={() => warmPreview(c.id)}>Retry preview</button>
                        </>
                      ) : plates && plates.hasDeps === false ? (
                        <span>Install Remotion dependencies in the main app to preview scenes.</span>
                      ) : (
                        <button className="mini" onPointerDown={(e) => e.stopPropagation()} onClick={() => warmPreview(c.id)}>Render preview</button>
                      )}
                    </div>
                  );
                })()}
              </div>
            );
          })}
          {layers.audio.map(({ c, t }) => {
            const u = audioUrl(c);
            const p = c.props || {};
            const duckFactor = c.type === 'music' && voiceActive && (p.duck === undefined || p.duck >= 0.5) ? (p.duckTo === undefined ? 0.25 : p.duckTo) : 1;
            return u ? <ClipAudio key={c.id} clip={c} url={u} muted={t.muted} fps={fps} duckFactor={duckFactor} /> : null;
          })}
          {layers.visual.length === 0 && <div className="stage-hint">{doc.clips.length ? 'Nothing at this frame' : 'Drag footage from the Media bin to the timeline'}</div>}
          {layers.visual.filter(({ c }) => c.type === 'footage').length === 0 && null}
        </div>
        {target && !playing && selClip && (
          <Moveable
            key={`${selClip.id}-${k.toFixed(3)}`}
            target={target}
            draggable scalable rotatable keepRatio origin={false} dragArea
            throttleDrag={0} throttleScale={0} throttleRotate={0}
            onDragStart={(e) => { startFrame(); e.set([frame.current.tx, frame.current.ty]); }}
            onDrag={(e) => { frame.current.tx = e.beforeTranslate[0]; frame.current.ty = e.beforeTranslate[1]; applyFrame(e.target); }}
            onDragEnd={(e) => { if (e.isDrag) commit(); }}
            onScaleStart={(e) => { startFrame(); e.set([frame.current.scale, frame.current.scale]); e.dragStart && e.dragStart.set([frame.current.tx, frame.current.ty]); }}
            onScale={(e) => { frame.current.scale = clamp(e.scale[0], 0.01, 100); if (e.drag) { frame.current.tx = e.drag.beforeTranslate[0]; frame.current.ty = e.drag.beforeTranslate[1]; } applyFrame(e.target); }}
            onScaleEnd={(e) => { if (e.isDrag) commit(); }}
            onRotateStart={(e) => { startFrame(); e.set(frame.current.rot); e.dragStart && e.dragStart.set([frame.current.tx, frame.current.ty]); }}
            onRotate={(e) => { frame.current.rot = e.beforeRotation; if (e.drag) { frame.current.tx = e.drag.beforeTranslate[0]; frame.current.ty = e.drag.beforeTranslate[1]; } applyFrame(e.target); }}
            onRotateEnd={(e) => { if (e.isDrag) commit(); }}
          />
        )}
      </div>
      <div className="transport">
        <button title="Go to start (Home)" onClick={() => scrub(0)}>⏮</button>
        <button title="Back one frame (←)" onClick={() => scrub(playhead - 1)}>◀︎</button>
        <button className="play" title="Play / pause (Space)" onClick={togglePlay}>{playing ? '⏸' : '▶︎'}</button>
        <button title="Forward one frame (→)" onClick={() => scrub(playhead + 1)}>▶︎|</button>
        <button title="Go to end (End)" onClick={() => scrub(end)}>⏭</button>
        <span className="tc">{timecode(playhead, fps)}</span>
        <span className="tc dim">/ {timecode(end, fps)}</span>
        <span className="grow" />
        {plates && plates.running && (
          <span className="transport-live" title="Updating live scene preview in the background">
            ● Updating {plates.activeComp || 'scene'} {plates.progress ? `${Math.round(plates.progress * 100)}%` : '…'}
          </span>
        )}
        <span className="dim">{proj.width}×{proj.height} · {fps} fps</span>
      </div>
    </div>
  );
}
