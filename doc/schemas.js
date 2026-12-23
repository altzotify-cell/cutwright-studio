'use strict';
/*
 * Machine- and agent-readable parameter schemas for every timeline command.
 * Returned by GET /api/doc/commands, CLI `cutwright commands [name]`, and MCP `commands`.
 */
const M = require('./model');

const SCHEMAS = {
  set_settings: {
    summary: 'Change editor project settings.',
    args: {
      ripple: 'boolean (optional) — delete closes gaps by default',
      snap: 'boolean (optional) — snapping on for user',
      snapFrames: 'int 0..60 (optional) — snap range in frames',
      autoLock: 'boolean (optional) — auto-lock user edits against agent',
    },
  },
  add_track: {
    summary: 'Add a new track.',
    args: {
      kind: `required, one of: ${M.TRACK_KINDS.join(' | ')}`,
      name: 'string <=40 (optional)',
      index: 'int >=0 (optional) — insertion position',
    },
  },
  remove_track: {
    summary: 'Remove a track.',
    args: {
      trackId: 'required, track id (e.g. "t1")',
      force: 'boolean (optional) — required if track has clips or is the last of its kind',
    },
  },
  set_track: {
    summary: 'Rename or mute/unmute a track.',
    args: {
      trackId: 'required, track id',
      name: 'string <=40 (optional)',
      muted: 'boolean (optional)',
    },
  },
  register_asset: {
    summary: 'Register a media asset in the timeline document.',
    args: {
      kind: `required, one of: ${M.ASSET_KINDS.join(' | ')}`,
      id: 'string [A-Za-z0-9_-]{1,60} (optional, auto-generated if omitted)',
      name: 'string <=120 (optional)',
      durationFrames: 'int >=1 (optional)',
      path: 'string <=300 (optional)',
      info: 'object { fps, width, height, seconds, hasAudio, hasVideo } (optional)',
    },
  },
  update_asset: {
    summary: 'Rename or relink a registered timeline asset.',
    args: {
      id: 'required, asset id',
      name: 'string <=120 (optional)',
      path: 'string <=300 (optional)',
    },
  },
  remove_asset: {
    summary: 'Remove an unused asset from the timeline document.',
    args: {
      id: 'required, asset id (must not be used by any clip)',
    },
  },
  add_clip: {
    summary: 'Place a clip on a compatible track (video: footage/image/scene/overlay/title; audio: audio/voice/sfx/music; caption: caption).',
    args: {
      type: `required, one of: ${M.CLIP_TYPES.join(' | ')}`,
      trackId: 'required, track id (e.g. "t1", "t2", "t3")',
      start: 'required, int >=0 (timeline frame)',
      duration: 'int >=1 (required for image/title/caption/scene/overlay; optional for footage/audio if asset has durationFrames)',
      assetId: 'string (required for footage, image, audio, voice, sfx, music)',
      scene: 'string composition id (required for scene; optional for overlay)',
      name: 'string <=80 (optional)',
      text: 'string <=2000 (optional, used by title & caption)',
      in: 'int >=0 (optional, source start frame, default 0)',
      speed: 'number 0.1..16 (optional, default 1)',
      volume: 'number 0..4 (optional, default 1)',
      bindId: 'string clip id or "$prev" (optional, binds caption to a voice clip)',
      snap: 'boolean (optional, agent defaults false)',
      props: `object (optional) keys: ${Object.keys(M.PROP_RANGES).join(', ')}`,
    },
    example: { type: 'footage', trackId: 't1', assetId: 'vid_1', start: 0, duration: 90, in: 30 },
  },
  move: {
    summary: 'Move a clip to another start frame and/or compatible track.',
    args: {
      clipId: 'required, clip id (e.g. "c4")',
      start: 'int >=0 (optional, timeline frame)',
      trackId: 'string track id (optional)',
      snap: 'boolean (optional)',
      unbind: 'boolean (optional, true = do not move bound caption clips)',
    },
    example: { clipId: 'c4', start: 120, trackId: 't1' },
  },
  trim: {
    summary: 'Trim or extend a clip edge. `by` is timeline edge delta: positive moves right, negative moves left.',
    args: {
      clipId: 'required, clip id',
      edge: 'required, "start" | "end"',
      by: 'required, non-zero int frames (start: +N trims front, -N extends left; end: +N extends right, -N trims tail)',
      ripple: 'boolean (optional, default false)',
      unbind: 'boolean (optional, true = do not trim bound caption clips)',
    },
    example: { clipId: 'c4', edge: 'end', by: -15 },
  },
  split: {
    summary: 'Split a clip into two clips at timeline frame `at` (also splits bound captions proportionally).',
    args: {
      clipId: 'required, clip id',
      at: 'required, int strictly inside (clip.start, clip.start + clip.duration)',
    },
    example: { clipId: 'c4', at: 60 },
  },
  delete: {
    summary: 'Delete a clip (and any bound captions unless keepBound:true).',
    args: {
      clipId: 'required, clip id',
      ripple: 'boolean (optional, defaults to project ripple setting)',
      keepBound: 'boolean (optional, default false)',
    },
  },
  ripple_delete: {
    summary: 'Delete a clip and close the gap by shifting later clips left.',
    args: {
      clipId: 'required, clip id',
      keepBound: 'boolean (optional, default false)',
    },
  },
  set_speed: {
    summary: 'Change playback speed of a clip (adjusts clip duration proportionally).',
    args: {
      clipId: 'required, clip id',
      speed: 'required, number 0.1..16',
    },
  },
  set_clip: {
    summary: 'Update clip properties (name, text, volume, scene, bindId, or props).',
    args: {
      clipId: 'required, clip id',
      name: 'string <=80 (optional)',
      text: 'string <=2000 (optional)',
      volume: 'number 0..4 (optional)',
      scene: 'string composition id (optional, scene clips only)',
      bindId: 'string clip id or "" to unbind (optional)',
      props: `object (optional) — ${Object.entries(M.PROP_RANGES).map(([k, [a, b]]) => `${k}[${a}..${b}]`).join(', ')}`,
    },
    example: { clipId: 'c4', volume: 0.7, props: { opacity: 0.9, fadeIn: 0.5 } },
  },
  set_transition: {
    summary: 'Set or remove the incoming transition on a clip.',
    args: {
      clipId: 'required, clip id',
      type: `required, one of: ${M.TRANSITIONS.join(' | ')}`,
      frames: 'int 1..clip.duration (optional, default min(15, clip.duration); ignored if type="none")',
    },
    example: { clipId: 'c5', type: 'fade', frames: 12 },
  },
  lock: {
    summary: 'User only: lock a clip against agent edits.',
    userOnly: true,
    args: { clipId: 'required, clip id' },
  },
  unlock: {
    summary: 'User only: unlock a clip.',
    userOnly: true,
    args: { clipId: 'required, clip id' },
  },
  add_marker: {
    summary: 'Add a timeline marker.',
    args: {
      frame: 'required, int >=0',
      label: 'string <=80 (optional)',
      color: 'string <=20 (optional)',
    },
  },
  move_marker: {
    summary: 'Move an existing marker to a new frame.',
    args: {
      markerId: 'required, marker id (e.g. "m1")',
      frame: 'required, int >=0',
    },
  },
  remove_marker: {
    summary: 'Delete a marker.',
    args: { markerId: 'required, marker id' },
  },
  add_comment: {
    summary: 'Leave a timeline comment at a frame.',
    args: {
      frame: 'required, int >=0',
      text: 'required, string <=2000',
    },
  },
  resolve_comment: {
    summary: 'Mark a comment resolved (or reopened).',
    args: {
      commentId: 'required, comment id (e.g. "k1")',
      resolved: 'boolean (optional, default true)',
    },
  },
  remove_comment: {
    summary: 'Delete a comment.',
    args: { commentId: 'required, comment id' },
  },
  propose: {
    summary: 'Suggest a batch of commands for the user to accept or reject (required for locked clips or manual mode).',
    args: {
      note: 'required, string explaining why',
      commands: 'required, array of { command, args }',
    },
  },
  batch: {
    summary: 'Run multiple commands atomically as one revision (all or nothing).',
    args: {
      commands: 'required, array of { command, args }',
    },
  },
  accept_proposal: {
    summary: 'User only: accept and apply a pending proposal.',
    userOnly: true,
    args: { proposalId: 'required, proposal id (e.g. "p1")' },
  },
  reject_proposal: {
    summary: 'User only: reject a pending proposal.',
    userOnly: true,
    args: { proposalId: 'required, proposal id' },
  },
  undo: {
    summary: 'Undo your own latest revision (agent can only undo its own latest change).',
    args: {},
  },
  redo: {
    summary: 'Redo your own latest undone revision.',
    args: {},
  },
};

function formatSchema(name) {
  const s = SCHEMAS[name];
  if (!s) return null;
  const lines = [`${name}${s.userOnly ? ' [USER ONLY]' : ''}: ${s.summary}`];
  const entries = Object.entries(s.args || {});
  if (entries.length) {
    for (const [k, v] of entries) lines.push(`  ${k}: ${v}`);
  } else {
    lines.push('  (no arguments)');
  }
  if (s.example) lines.push(`  example: ${JSON.stringify(s.example)}`);
  return lines.join('\n');
}

function formatAllSchemas() {
  return Object.keys(SCHEMAS).map(formatSchema).join('\n\n');
}

module.exports = { SCHEMAS, formatSchema, formatAllSchemas };
