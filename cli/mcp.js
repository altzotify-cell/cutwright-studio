#!/usr/bin/env node
'use strict';
// Cutwright MCP server (stdio, newline-delimited JSON-RPC 2.0). Same tools as the CLI, same rules (always the agent actor).
// Defaults to CUTWRIGHT_STAGE=all so hosts that do not dynamically refresh tools/list work out of the box.
// Narrow stages (plan|edit|review|render) remain opt-in via CUTWRIGHT_STAGE or the "stage" tool.
const fs = require('fs');
const { makeClient, normalizeRubric, formatCommandSchemas } = require('./client');

const c = makeClient({ autoPin: true });
const STAGES = {
  plan: [
    'projects', 'create_project', 'switch_project', 'templates', 'template_get', 'create_from_template', 'apply_template',
    'review_status', 'review_submit', 'stop_sheet', 'summary', 'assets', 'asset_status', 'import_footage', 'transcribe_footage', 'read_transcript',
    'timelines', 'create_timeline', 'switch_timeline', 'changes', 'commands', 'rubric', 'sfx_list', 'music_list', 'voice_status', 'pronunciation_get',
  ],
  edit: [
    'projects', 'switch_project', 'templates', 'apply_template',
    'review_status', 'review_submit', 'summary', 'assets', 'asset_status', 'import_footage', 'transcribe_footage', 'read_transcript',
    'timelines', 'create_timeline', 'switch_timeline', 'changes', 'commands', 'do', 'batch', 'apply_scene', 'propose', 'undo', 'redo',
    'sfx_list', 'sfx_starter', 'sfx_add_clip', 'sfx_sync_timeline', 'music_list', 'music_add_clip', 'voice_status', 'voice_sync_timeline', 'pronunciation_get', 'pronunciation_set',
  ],
  review: ['review_status', 'review_submit', 'stop_sheet', 'tweak_diff', 'warm_plates', 'summary', 'changes', 'still', 'sheet', 'diff', 'looks_start', 'looks_record', 'looks_extend', 'looks_status', 'rubric', 'do', 'propose'],
  render: ['review_status', 'review_submit', 'warm_plates', 'summary', 'render', 'render_status', 'qc', 'cost'],
};
let stage = ['plan', 'edit', 'review', 'render', 'all'].includes(process.env.CUTWRIGHT_STAGE) ? process.env.CUTWRIGHT_STAGE : 'all';
const O = (props, required = []) => ({ type: 'object', properties: props, required });
const S = { type: 'string' }, N = { type: 'integer' }, F = { type: 'number' }, B = { type: 'boolean' };

const TOOLS = {
  /* ---- projects & templates ---- */
  projects: {
    d: 'List all projects and show which project is active (and pinned for this session).',
    s: O({}),
    run: async () => {
      const j = await c.get('/api/projects');
      return `Active project: ${j.active}${c.getProject() ? ` (session pinned: ${c.getProject()})` : ''}\n` +
        (j.projects || []).map((p) => `- ${p.slug}: "${p.name}" (${p.width}x${p.height} @ ${p.fps}fps)${p.slug === j.active ? ' [active]' : ''}`).join('\n');
    },
  },
  create_project: {
    d: 'Create a new blank project and optionally switch to it.',
    s: O({ name: S, kind: S, width: N, height: N, fps: N, open: B }, ['name']),
    run: async (a) => {
      const j = await c.post('/api/projects/create', a);
      if (a.open !== false && j.active && !c.hardPinned) { c.setProject(j.active); c.setTimeline('main'); }
      return `Created project. Active project is now "${j.active}".`;
    },
  },
  switch_project: {
    d: 'Switch the active project in Studio and update this MCP session project pin.',
    s: O({ slug: S }, ['slug']),
    run: async (a) => {
      const j = await c.post('/api/projects/switch', { slug: a.slug });
      if (!c.hardPinned) c.setProject(j.active);
      c.setTimeline('main');
      return `Switched active project to "${j.active}" (timeline reset to "main").`;
    },
  },
  templates: {
    d: 'List starter project templates (Movie Recap, Comic Recap, Stat Explainer, Short-Form Clip).',
    s: O({}),
    run: async () => {
      const j = await c.get('/api/templates');
      return (j.templates || []).map((t) => `- ${t.id}: "${t.name}" (${t.aspect}, ${t.width}x${t.height} @ ${t.fps}fps) — ${t.tagline}`).join('\n');
    },
  },
  template_get: {
    d: 'Read full details and AGENT_BRIEF.md for a starter template.',
    s: O({ id: S }, ['id']),
    run: async (a) => {
      const { template: t } = await c.get('/api/templates/get', { id: a.id });
      return `${t.id}: "${t.name}" (${t.aspect}, ${t.width}x${t.height} @ ${t.fps}fps)\n${t.description}\n\n${t.brief}`;
    },
  },
  create_from_template: {
    d: 'Create a new project from a starter template (with tracks, beat markers, and AGENT_BRIEF.md) and open it.',
    s: O({ templateId: S, name: S, open: B }, ['templateId']),
    run: async (a) => {
      const j = await c.post('/api/templates/create', a);
      if (a.open !== false && j.slug && !c.hardPinned) { c.setProject(j.slug); c.setTimeline('main'); }
      return `Created project "${j.name}" (slug: ${j.slug}) from template "${j.templateId}".`;
    },
  },
  apply_template: {
    d: 'Non-destructively apply a template (missing tracks, beat markers, AGENT_BRIEF.md) to the active project. Respects manual mode.',
    s: O({ templateId: S }, ['templateId']),
    run: async (a) => {
      const j = await c.post('/api/templates/apply', { templateId: a.templateId, timeline: c.getTimeline() });
      return `Applied template "${j.templateId}" (${j.appliedCommands} command(s), rev ${j.rev}).`;
    },
  },

  /* ---- read & inspect ---- */
  summary: {
    d: 'The timeline as plain text: tracks, clips, locks, markers, comments, proposals, and AGENT_BRIEF.md. Read first (also resyncs session project pin).',
    s: O({}),
    run: async () => {
      const j = await c.get('/api/agent/summary', undefined, { skipProjectPin: !c.hardPinned });
      if (!c.hardPinned && c.lastProject()) c.setProject(c.lastProject());
      return j.text;
    },
  },
  assets: { d: 'The media library as text (asset ids for add_clip).', s: O({ all: B }), run: async (a) => (await c.get('/api/assets/catalog', a.all ? { all: 1 } : undefined)).text },
  asset_status: { d: 'Processing status, probe info, and transcript trust state of one asset.', s: O({ id: S }, ['id']), run: async (a) => JSON.stringify((await c.get('/api/assets/get', { id: a.id })).asset) },
  import_footage: { d: 'Import a local media file into the project library (runs probe, proxy, thumbs, waveform). Respects manual mode.', s: O({ path: S, copy: B }, ['path']), run: async (a) => { const j = await c.post('/api/assets/import', { path: a.path, copy: !!a.copy }); return `${j.duplicate ? 'Already imported' : 'Imported'} ${j.asset.id} "${j.asset.name}" (${j.asset.kind}), status=${j.asset.status}`; } },
  transcribe_footage: { d: 'Request transcription (Whisper or a subtitle file) for an asset.', s: O({ id: S, whisper: B, subtitles: S, model: S, language: S }, ['id']), run: async (a) => { await c.post('/api/assets/transcribe', a); return `Transcription queued for ${a.id}. Poll asset_status then call read_transcript.`; } },
  read_transcript: { d: 'Read the transcript and trust-gate status for an asset.', s: O({ id: S }, ['id']), run: async (a) => JSON.stringify(await c.get('/api/assets/transcript', { id: a.id })) },
  timelines: { d: 'List timeline versions (main, 9:16, etc.) and show which timeline this session targets.', s: O({}), run: async () => { const j = await c.get('/api/timelines'); return `Active target: ${c.getTimeline()}\n` + j.timelines.map((t) => `${t.id}: "${t.name}" (${t.width}x${t.height})${t.main ? ' [main]' : ''}`).join('\n'); } },
  create_timeline: { d: 'Create a new timeline version (e.g. 9:16 vertical).', s: O({ name: S, width: N, height: N, reframe: B }, ['name']), run: async (a) => { const j = await c.post('/api/timelines/create', a); return `Created timeline "${j.id}". Call switch_timeline to target it.`; } },
  switch_timeline: { d: 'Switch which timeline version subsequent MCP tool calls target (e.g. "main" or a 9:16 id).', s: O({ timeline: S }, ['timeline']), run: async (a) => { const j = await c.get('/api/timelines'); if (!j.timelines.some((t) => t.id === a.timeline)) throw new Error(`No timeline "${a.timeline}". Known: ${j.timelines.map((t) => t.id).join(', ')}`); c.setTimeline(a.timeline); return `Switched active timeline target to "${c.getTimeline()}".`; } },
  changes: { d: 'What changed since a revision number (the user may have edited). Call at the start of every turn.', s: O({ since: N }, ['since']), run: async (a) => (await c.get('/api/doc/changes', { since: a.since })).text },
  commands: {
    d: 'Parameter schemas, argument types, ranges, and examples for timeline edit commands (pass optional command name to filter).',
    s: O({ command: S }),
    run: async (a) => formatCommandSchemas(await c.get('/api/doc/commands', a.command ? { command: a.command } : undefined), a.command),
  },

  /* ---- editing ---- */
  do: { d: 'Run ONE edit command as the agent (call commands first for exact arg names). Locked clips are refused: use propose.', s: O({ command: S, args: { type: 'object' }, expectedRev: N }, ['command']), run: async (a) => { const j = await c.post('/api/doc/command', { command: a.command, args: a.args || {}, actor: 'agent', ...(a.expectedRev !== undefined ? { expectedRev: a.expectedRev } : {}) }); return `r${j.rev}: ${j.summary}${j.result ? `\nresult: ${JSON.stringify(j.result)}` : ''}`; } },
  batch: { d: 'Several commands as one revision, all or nothing. Pass expectedRev to guard against stale edits.', s: O({ commands: { type: 'array', items: O({ command: S, args: { type: 'object' } }, ['command']) }, expectedRev: N }, ['commands']), run: async (a) => { const j = await c.post('/api/doc/batch', { commands: a.commands, actor: 'agent', ...(a.expectedRev !== undefined ? { expectedRev: a.expectedRev } : {}) }); return `r${j.rev}: ${j.summary}`; } },
  apply_scene: { d: 'Write and safe-apply a Remotion TSX scene (typecheck, contract check, rollback) and optionally place it on the timeline. Respects review mode.', s: O({ sceneId: S, code: S, note: S, place: B, trackId: S, start: N, duration: N, type: S }, ['sceneId', 'code']), run: async (a) => { if (!/^[A-Za-z0-9_-]{1,80}$/.test(a.sceneId)) throw new Error('sceneId may only use letters, digits, - and _'); const ap = await c.post('/api/apply', { files: [{ path: `src/compositions/${a.sceneId}.tsx`, content: a.code, idAction: 'replace' }], note: a.note || `Agent scene ${a.sceneId}` }); if (ap.ok === false || ap.rolledBack) throw new Error(`Safe apply failed (rolled back): ${ap.errors || ap.error || 'check failed'}`); let placed = ''; if (a.place || a.trackId !== undefined || a.start !== undefined) { const p = await c.post('/api/doc/command', { command: 'add_clip', args: { type: a.type === 'overlay' ? 'overlay' : 'scene', trackId: a.trackId || 't1', scene: a.sceneId, name: a.sceneId, start: a.start || 0, duration: a.duration || 90 }, actor: 'agent' }); placed = `\nPlaced ${p.result.clipId} (r${p.rev}: ${p.summary})`; } return `Safe-applied src/compositions/${a.sceneId}.tsx.${placed}`; } },
  propose: { d: 'Suggest commands for the user to accept or reject (use for anything locked or risky).', s: O({ note: S, commands: { type: 'array', items: O({ command: S, args: { type: 'object' } }, ['command']) } }, ['note', 'commands']), run: async (a) => { const j = await c.post('/api/doc/command', { command: 'propose', args: { note: a.note, commands: a.commands }, actor: 'agent' }); return `r${j.rev}: ${j.summary}`; } },
  undo: { d: 'Undo your own latest change.', s: O({}), run: async () => { const j = await c.post('/api/doc/undo', { actor: 'agent' }); return `r${j.rev}: ${j.summary}`; } },
  redo: { d: 'Redo your own latest undone change.', s: O({}), run: async () => { const j = await c.post('/api/doc/redo', { actor: 'agent' }); return `r${j.rev}: ${j.summary}`; } },

  /* ---- audio: SFX, music, voice & pronunciation ---- */
  sfx_list: {
    d: 'List SFX sounds in the library (optional category or query substring filter).',
    s: O({ category: S, query: S }),
    run: async (a) => {
      const j = await c.get('/api/sfx/state');
      let list = j.sounds || [];
      if (a.category) list = list.filter((s) => String(s.category || '').toLowerCase() === a.category.toLowerCase());
      if (a.query) { const q = a.query.toLowerCase(); list = list.filter((s) => `${s.id} ${s.name} ${s.category} ${(s.tags || []).join(' ')}`.toLowerCase().includes(q)); }
      if (!list.length) return 'No matching SFX sounds. Call sfx_starter to generate 12 CC0 starter sounds.';
      return list.slice(0, 120).map((s) => `- ${s.id} (${s.category || 'general'}, ${(s.duration || 0).toFixed(2)}s): ${s.name}`).join('\n');
    },
  },
  sfx_starter: {
    d: 'Generate the 12 built-in CC0 starter SFX sounds into the library (safe to run if library is empty).',
    s: O({}),
    run: async () => { await c.post('/api/sfx/starter', {}); const j = await c.get('/api/sfx/state'); return `Starter SFX ready. Library now has ${(j.sounds || []).length} sound(s).`; },
  },
  sfx_add_clip: {
    d: 'Place an SFX catalog sound onto an SFX audio track in the timeline.',
    s: O({ id: S, start: N, duration: N, volume: F, trackId: S, fadeIn: F, fadeOut: F }, ['id']),
    run: async (a) => { const j = await c.post('/api/sfx/add-clip', { ...a, timeline: c.getTimeline() }); return `Placed SFX ${a.id} as clip ${j.clipId} on track ${j.trackId} (rev ${j.rev}).`; },
  },
  sfx_sync_timeline: {
    d: 'Sync SFX cues declared in project compositions onto the timeline SFX track.',
    s: O({ composition: S }),
    run: async (a) => { const j = await c.post('/api/sfx/sync-timeline', { ...a, timeline: c.getTimeline() }); return `Synced ${j.count} SFX cue(s) onto timeline (rev ${j.rev}).`; },
  },
  music_list: {
    d: 'List music tracks in the library (optional query substring filter).',
    s: O({ query: S }),
    run: async (a) => {
      const j = await c.get('/api/music/state');
      let list = j.tracks || [];
      if (a.query) { const q = a.query.toLowerCase(); list = list.filter((t) => `${t.id} ${t.name} ${(t.tags || []).join(' ')}`.toLowerCase().includes(q)); }
      if (!list.length) return 'No matching music tracks in library/music/.';
      return list.slice(0, 100).map((t) => `- ${t.id} (${(t.duration || 0).toFixed(1)}s): ${t.name}`).join('\n');
    },
  },
  music_add_clip: {
    d: 'Place a library music track onto a Music track with automatic ducking under voice and fades.',
    s: O({ id: S, start: N, duration: N, volume: F, duck: B, duckTo: F, fadeIn: F, fadeOut: F, trackId: S }, ['id']),
    run: async (a) => { const j = await c.post('/api/music/add-clip', { ...a, timeline: c.getTimeline() }); return `Placed music ${a.id} as clip ${j.clipId} on track ${j.trackId} (rev ${j.rev}).`; },
  },
  voice_status: {
    d: 'Show voiceover segments, generated audio readiness, installed voice engines, and pronunciation counts.',
    s: O({}),
    run: async () => {
      const j = await c.get('/api/voice/state');
      const segs = (j.project && j.project.segments) || [];
      const ready = segs.filter((s) => s.ready).length;
      return `Voice segments: ${segs.length} total, ${ready} generated.\nEngines: ${JSON.stringify(j.engines || {})}\nPronunciation entries: project=${Object.keys((j.pronunciation && j.pronunciation.project) || {}).length}, global=${Object.keys((j.pronunciation && j.pronunciation.global) || {}).length}`;
    },
  },
  voice_sync_timeline: {
    d: 'Place ready voiceover segments onto the Voice track with bound Captions.',
    s: O({ replace: B, captions: B }),
    run: async (a) => { const j = await c.post('/api/voice/sync-timeline', { ...a, timeline: c.getTimeline() }); return `Synced ${j.count} voice segment(s) onto track ${j.voiceTrackId}${j.captionTrackId ? ` with bound captions on ${j.captionTrackId}` : ''} (rev ${j.rev}).`; },
  },
  pronunciation_get: {
    d: 'Read project and global TTS pronunciation override dictionaries (spoken form only; captions keep original spelling).',
    s: O({}),
    run: async () => JSON.stringify((await c.get('/api/voice/state')).pronunciation || { global: {}, project: {} }),
  },
  pronunciation_set: {
    d: 'Update project and/or global TTS pronunciation dictionaries (pass { project: {...}, global: {...} }; omitted scope is preserved).',
    s: O({ project: { type: 'object' }, global: { type: 'object' } }),
    run: async (a) => {
      const cur = (await c.get('/api/voice/state')).pronunciation || { global: {}, project: {} };
      const j = await c.post('/api/voice/pronunciation', { global: a.global !== undefined ? a.global : cur.global, project: a.project !== undefined ? a.project : cur.project });
      return `Saved pronunciation dictionaries (project: ${Object.keys(j.pronunciation.project).length}, global: ${Object.keys(j.pronunciation.global).length}).`;
    },
  },

  /* ---- looking, review & render ---- */
  still: { d: 'Frame N of the finished picture (draft size). Returns the image. Optional tag for before/after diffs.', s: O({ frame: N, tag: S }, ['frame']), image: true, run: async (a) => { const j = await c.get('/api/agent/still', { frame: a.frame, tag: a.tag }); return { text: `Frame ${j.frame} (${j.seconds}s), revision ${j.rev}. Layers: ${j.layers.map((l) => `${l.type} ${l.clip}`).join(', ') || 'none'}.`, file: j.file }; } },
  sheet: { d: 'Contact sheet of a frame range. Returns the image; frames listed in reading order.', s: O({ from: N, to: N, count: N, cols: N }), image: true, run: async (a) => { const j = await c.get('/api/agent/sheet', a); return { text: j.frames.map((f) => `${f.n}. frame ${f.frame}: ${f.layers.join(', ') || 'nothing'}`).join('\n'), file: j.file }; } },
  diff: { d: 'How two tagged stills differ.', s: O({ a: S, b: S }, ['a', 'b']), image: true, run: async (a) => { const j = await c.get('/api/agent/diff', a); return { text: j.identical ? 'Identical.' : `Changed ${j.changedPercent}% of the picture, similarity ${j.ssim}${j.box ? `, box ${j.box.x1},${j.box.y1} to ${j.box.x2},${j.box.y2}` : ''}.`, file: j.file }; } },
  rubric: { d: 'The yes/no look-and-fix rubric.', s: O({}), run: async () => { const j = await c.get('/api/agent/rubric'); return `${j.how}\n${j.items.map((i) => `${i.id}: ${i.q}`).join('\n')}`; } },
  looks_start: { d: 'Begin a look-and-fix loop for a scene (6 looks, cap 10).', s: O({ scene: S }, ['scene']), run: async (a) => { const j = await c.post('/api/agent/looks/start', a); return `${j.budget} looks. ${j.next}`; } },
  looks_record: { d: 'Record one look: rate ALL rubric items. rubric = {item: {pass, reason}} or {item: "yes: reason" | "no: reason"}. Needs a fresh still of that frame.', s: O({ scene: S, frame: N, rubric: { type: 'object' }, note: S }, ['scene', 'frame', 'rubric']), run: async (a) => { const j = await c.post('/api/agent/looks/record', { ...a, rubric: normalizeRubric(a.rubric) }); return `${j.passed ? 'PASSED' : 'NOT YET'} (${j.used}/${j.budget}). ${j.failing.map((f) => `${f.item}: ${f.reason}`).join('; ')}\n${j.next}`; } },
  looks_extend: { d: 'Ask for 2 more looks (cap 10). Needs a reason.', s: O({ scene: S, reason: S }, ['scene', 'reason']), run: async (a) => { const j = await c.post('/api/agent/looks/extend', a); return `Budget ${j.budget}, ${j.left} left.`; } },
  looks_status: { d: 'Look budget and history.', s: O({ scene: S }), run: async (a) => { const j = await c.get('/api/agent/looks', a.scene ? { scene: a.scene } : undefined); return JSON.stringify(j.scenes || j); } },
  review_status: { d: 'Mode and the four review stops.', s: O({}), run: async () => JSON.stringify(await c.get('/api/doc/review')) },
  stop_sheet: { d: 'Cut list, storyboard, or plates as numbered pictures and rows. Check it before review_submit.', s: O({ stop: S, page: N }, ['stop']), image: true, run: async (a) => { const j = await c.get('/api/agent/stopsheet', a); return { text: j.text, file: j.file }; } },
  warm_plates: { d: 'Pre-render uncached scene and overlay plates into the cache without producing a draft video. Allowed once cutlist is approved.', s: O({}), run: async () => { const j = await c.post('/api/timeline-render/warm-plates', {}); return j.alreadyCached ? `All ${j.cached} plate(s) already cached (rev ${j.rev}).` : `Pre-rendering ${j.toRender} plate(s) into cache (${j.cached} cached). Poll render_status.`; } },
  tweak_diff: { d: 'For a change the user asked for (a comment id): what changed since, with before/after picture files.', s: O({ id: S }, ['id']), run: async (a) => JSON.stringify(await c.get('/api/agent/tweak', a)) },
  review_submit: { d: 'Ask the user to approve a stop (cutlist, storyboard, plates, draft), then stop and wait.', s: O({ stop: S, note: S }, ['stop']), run: async (a) => JSON.stringify(await c.post('/api/doc/review/submit', a)) },
  render: { d: 'Start a draft (default) or final render of the current revision. Returns at once; poll render_status.', s: O({ final: B }), run: async (a) => { const j = await c.post('/api/timeline-render/start', { draft: !a.final }); return `Started ${j.draft ? 'draft' : 'final'} render of revision ${j.rev}, about ${j.estimate.seconds}s.`; } },
  render_status: { d: 'Progress of the running or last render.', s: O({}), run: async () => { const s = await c.get('/api/timeline-render/status'); return s.state === 'running' ? `Running: ${s.phase} ${Math.round((s.progress || 0) * 100)}%` : `${s.state || 'no render yet'}${s.file ? `: ${s.file}` : ''}${s.error ? ` (${s.error})` : ''}`; } },
  qc: { d: 'Checks on the rendered mp4 for the current revision: frame count, A/V sync, black, frozen picture, silence, loudness.', s: O({ final: B }), run: async (a) => { const j = await c.get('/api/agent/qc', { draft: a.final ? 0 : 1 }); return `${j.failed} failed, ${j.warned} warning(s)\n${j.text}`; } },
  cost: { d: 'Looks, stills and checks used so far.', s: O({}), run: async () => { const j = await c.get('/api/agent/cost'); return JSON.stringify(j.tools); } },
};
const visible = () => (stage === 'all' ? Object.keys(TOOLS) : STAGES[stage]);
const STAGE_TOOL = { name: 'stage', description: `Optional tool filter. all (default): every tool. plan: read/projects/templates. edit: timeline/audio edits. review: stills/sheets/looks. render: render/qc. Now: ${'${now}'}.`, inputSchema: O({ stage: { type: 'string', enum: ['plan', 'edit', 'review', 'render', 'all'] } }, ['stage']) };
const list = () => [{ ...STAGE_TOOL, description: STAGE_TOOL.description.replace('${now}', stage) }, ...visible().map((n) => ({ name: n, description: TOOLS[n].d, inputSchema: TOOLS[n].s }))];

const send = (o) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...o }) + '\n');
async function handle(m) {
  const { id, method, params } = m;
  if (method === 'initialize') return send({ id, result: { protocolVersion: (params && params.protocolVersion) || '2024-11-05', capabilities: { tools: { listChanged: true } }, serverInfo: { name: 'cutwright', version: '0.2.0' }, instructions: 'Read summary, review_status, and changes first. Call commands for exact parameter schemas before do/batch. Edit only through MCP tools (never edit project.json directly). Locked clips: propose. Look at stills before judging a scene. Stop when the look budget is spent.' } });
  if (method === 'ping') return send({ id, result: {} });
  if (method === 'tools/list') return send({ id, result: { tools: list() } });
  if (method === 'tools/call') {
    const name = params && params.name; const a = (params && params.arguments) || {};
    try {
      if (name === 'stage') { if (!['plan', 'edit', 'review', 'render', 'all'].includes(a.stage)) throw new Error('stage must be plan, edit, review, render or all'); stage = a.stage; send({ method: 'notifications/tools/list_changed' }); return send({ id, result: { content: [{ type: 'text', text: `Stage is now ${stage}. Tools: ${visible().join(', ')}.` }] } }); }
      const t = TOOLS[name]; if (!t || !visible().includes(name)) throw new Error(`Unknown or hidden tool "${name}". Current stage: ${stage}. Tools: ${visible().join(', ')}. Use the stage tool to switch.`);
      const r = await t.run(a);
      const content = typeof r === 'string' ? [{ type: 'text', text: r }] : [{ type: 'text', text: `${r.text}\nImage file: ${r.file}` }, { type: 'image', data: fs.readFileSync(r.file).toString('base64'), mimeType: /\.jpe?g$/i.test(r.file) ? 'image/jpeg' : 'image/png' }];
      return send({ id, result: { content } });
    } catch (e) { return send({ id, result: { isError: true, content: [{ type: 'text', text: `Error${e.code ? ` (${e.code})` : ''}: ${e.message}${e.code === 'locked' ? ' The user edited this by hand; use propose.' : ''}` }] } }); }
  }
  if (id !== undefined) send({ id, error: { code: -32601, message: `Method not found: ${method}` } });
}
let buf = '', chain = Promise.resolve();
process.stdin.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (!line) continue; let m; try { m = JSON.parse(line); } catch { send({ id: null, error: { code: -32700, message: 'Parse error' } }); continue; } chain = chain.then(() => handle(m)).catch((e) => { if (m.id !== undefined) send({ id: m.id, error: { code: -32603, message: e.message } }); }); } });
process.stdin.on('end', () => { chain.finally(() => process.exit(0)); });
