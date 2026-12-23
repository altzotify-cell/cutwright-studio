'use strict';
// Plain-language project summary for the agent. Pure: takes the document, no file access.
const tc = (f, fps) => { const s = f / fps; const m = Math.floor(s / 60); const r = s - m * 60; return `${m}:${r < 10 ? '0' : ''}${r.toFixed(1)}`; };
const span = (c, fps) => `${tc(c.start, fps)} to ${tc(c.start + c.duration, fps)} (frames ${c.start}-${c.start + c.duration})`;

function summarize({ doc, fps, project = {}, timeline = 'main', otherTimelines = [], brief = '' }) {
  const L = [];
  const frames = doc.clips.reduce((m, c) => Math.max(m, c.start + c.duration), 0);
  L.push(`Project "${project.name || 'untitled'}"${timeline !== 'main' ? ` (version ${timeline})` : ''}: ${project.width || '?'}x${project.height || '?'} at ${fps} fps, ${tc(frames, fps)} long (${frames} frames), revision ${doc.rev}.`);
  if (project.templateId) L.push(`Template: ${project.templateId} (see AGENT_BRIEF.md for full brief).`);
  if (otherTimelines.length) L.push(`Other timelines: ${otherTimelines.join(', ')}.`);
  const s = doc.settings || {};
  L.push(`Settings: ripple ${s.ripple ? 'on' : 'off'}, snapping ${s.snap === false ? 'off' : 'on'} for the user (agent snaps only with snap:true), auto-lock of the user's edits ${s.autoLock === false ? 'off' : 'on'}.`);
  const assetName = (id) => (doc.assets && doc.assets[id] ? doc.assets[id].name || id : id);
  const lockedN = Object.keys(doc.locks || {}).length;
  L.push(`${doc.clips.length} clips on ${doc.tracks.length} tracks. ${lockedN ? `${lockedN} clip(s) are LOCKED because the user edited them: do not change those, propose instead.` : 'No clips are locked.'}`);
  L.push('Tracks, top of the picture first (a higher video track covers the ones below):');
  const order = [...doc.tracks].sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'video' ? -1 : a.kind === 'caption' ? 0 : 1));
  const vids = doc.tracks.filter((t) => t.kind === 'video'); const rank = new Map(vids.map((t, i) => [t.id, i]));
  order.sort((a, b) => (a.kind === 'video' && b.kind === 'video' ? rank.get(b.id) - rank.get(a.id) : 0));
  for (const t of order) {
    const clips = doc.clips.filter((c) => c.trackId === t.id).sort((a, b) => a.start - b.start);
    L.push(`- ${t.id} ${t.kind} track "${t.name || t.id}"${t.muted ? ' (muted)' : ''}: ${clips.length ? `${clips.length} clip(s)` : 'empty'}`);
    let end = 0;
    for (const c of clips) {
      if (c.start > end + 0) L.push(`    gap ${tc(end, fps)} to ${tc(c.start, fps)} (${c.start - end} frames)`);
      const bits = [`${c.id}`, c.type];
      if (c.name) bits.push(`"${c.name}"`);
      if (c.assetId) bits.push(`file ${c.assetId} ${assetName(c.assetId)}`);
      if (c.scene) bits.push(`scene ${c.scene}`);
      if (c.text) bits.push(`text "${String(c.text).slice(0, 60)}"`);
      bits.push(span(c, fps));
      if (c.in) bits.push(`source from frame ${c.in}`);
      if (c.speed && c.speed !== 1) bits.push(`speed ${c.speed}x`);
      if (c.volume !== undefined && c.volume !== 1 && t.kind !== 'video') bits.push(`volume ${c.volume}`);
      if (c.bindId) bits.push(`bound to ${c.bindId}`);
      if (c.transition) bits.push(`transition in: ${c.transition.type} ${c.transition.frames} frames`);
      const p = c.props || {};
      const pb = []; if (p.x || p.y) pb.push(`offset ${p.x || 0},${p.y || 0}`); if (p.scale !== undefined && p.scale !== 1) pb.push(`scale ${p.scale}`); if (p.rotation) pb.push(`rotation ${p.rotation}`); if (p.opacity !== undefined && p.opacity < 1) pb.push(`opacity ${p.opacity}`); if (p.cover >= 0.5) pb.push('fills the frame');
      if (c.type === 'music') pb.push(p.duck === 0 ? 'no ducking' : `ducks under voice to ${p.duckTo !== undefined ? p.duckTo : 0.25}`);
      if (p.fadeIn > 0) pb.push(`fade in ${p.fadeIn}s`);
      if (p.fadeOut > 0) pb.push(`fade out ${p.fadeOut}s`);
      if (pb.length) bits.push(pb.join(', '));
      if (doc.locks && doc.locks[c.id] !== undefined) bits.push('LOCKED (user edited it)');
      L.push(`    ${bits.join(' | ')}`);
      end = Math.max(end, c.start + c.duration);
    }
  }
  if (doc.markers.length) L.push(`Markers: ${doc.markers.map((m) => `${m.id} at ${tc(m.frame, fps)} (frame ${m.frame})${m.label ? ` "${m.label}"` : ''}`).join('; ')}.`);
  const open = doc.comments.filter((c) => !c.resolved);
  if (open.length) L.push(`Open comments: ${open.map((c) => `${c.id} at ${tc(c.frame, fps)} by ${c.author}: "${String(c.text).slice(0, 120)}"`).join('; ')}.`);
  const pend = (doc.proposals || []).filter((p) => p.status === 'pending');
  if (pend.length) L.push(`Waiting for the user to accept or reject: ${pend.map((p) => `${p.id} "${p.note}" (${p.commands.length} command(s))`).join('; ')}.`);
  if (brief) L.push(`\nAgent brief (AGENT_BRIEF.md):\n${brief}`);
  return L.join('\n');
}
module.exports = { summarize, tc };
