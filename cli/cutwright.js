#!/usr/bin/env node
'use strict';
// cutwright: command line for an AI agent working on the same project as the user. Talks to the running Cutwright Studio.
// Run `cutwright help`. Rules for agents: AGENT_RULES.md (or `cutwright rules`).
const fs = require('fs');
const path = require('path');
const { makeClient, ApiError, normalizeRubric, formatCommandSchemas } = require('./client');

const HELP = `cutwright: work on the same project as the user (Studio must be running; default http://localhost:3333)

PROJECTS & TEMPLATES
  projects                                       list all projects and show the active project
  project create <name> [--kind landscape|portrait] [--width N --height N --fps N] [--no-open]
  project switch <slug>                          switch the active project
  templates                                      list starter templates (Movie Recap, Comic, Stat Explainer, Short-Form)
  template <id>                                  show full template details & AGENT_BRIEF.md
  template create <id> [name]                    create a new project from a starter template
  template apply <id>                            non-destructively add template tracks, markers & AGENT_BRIEF.md

READ
  summary                         the timeline as plain text (tracks, clips, locks, markers, comments, proposals)
  assets [--all]                  the media library as text (ids to use as assetId)
  asset <id>                      processing status and metadata of one footage asset
  import <path> [--copy] [--wait] import a local media file into the project library
  transcribe <id> [--whisper] [--subtitles path] [--model base] [--language en] [--wait]
  transcript <id>                 read an asset's transcript (and trust-gate status)
  timelines                       list all timeline versions (main, 9:16, ...)
  timeline create <name> [--width 1080 --height 1920 --reframe]
  changes <rev>                   what changed since revision <rev> (read this at the start of every turn)
  commands [name]                 command parameter schemas, types, ranges & examples (or one command)
  still <frame> [--tag name]      frame N of the finished picture, as a PNG file (draft size). Look at the file it prints.
  sheet [--from F --to T --count 12 --cols 4]   contact sheet of a range
  diff <tagA> <tagB>              how two tagged stills differ (take "before" and "after" stills with --tag)
  qc [--final] [--file name]      checks on the rendered mp4 of the current revision
  render-plan [--final]           what a render would do, and the time estimate
  cost                            how many looks, stills and checks this project has used

EDIT (always as the agent; a clip the user touched is LOCKED: propose instead)
  do <command> '<json args>' [--rev N] [--snap]   one command, e.g. do add_clip '{"trackId":"t1","type":"footage","assetId":"vid_1","start":0}'
  batch '<json array of {command,args}>' [--rev N]  several commands, one revision, all or nothing
  apply-scene <sceneId> <@file.tsx|code> [--track t1 --start 0 --duration N --type scene|overlay --note "..."]
                                  safe-apply a Remotion TSX scene (typecheck, contract check, rollback) and optionally place it
  propose "<note>" '<json array of {command,args}>'   suggest; the user accepts or rejects
  undo | redo                                      only your own latest change

AUDIO (VOICE, SFX, MUSIC)
  sfx list [--category C] [--query Q]             list library SFX sounds
  sfx starter                                     generate 12 built-in CC0 starter SFX sounds
  sfx add <id> [--start F --duration F --volume V --track t2 --fade-in S --fade-out S]
  sfx sync [--composition C]                      sync composition SFX cues onto timeline
  music list [--query Q]                          list library music tracks
  music add <id> [--start F --duration F --volume V --no-duck --duck-to 0.25 --fade-in S --fade-out S --track t2]
  voice status                                    show voiceover segments, readiness, and engines
  voice sync [--no-replace] [--no-captions]       place ready voice segments + bound captions onto timeline
  voice pronunciation                             show project & global TTS pronunciation dictionaries
  voice pronunciation set '<json>' [--scope project|global]

REVIEW (only the user approves and sets the mode)
  review                                           mode and the four stops
  review submit <cutlist|storyboard|plates|draft> "<note>"   ask the user to approve; then stop and wait
  review sheet <cutlist|storyboard|plates> [--page N]        numbered pictures and rows made from the timeline
  tweak <commentId> [--no-pictures]                what changed since the user asked, with before/after pictures

RENDER
  warm-plates [--wait]            pre-render scene/overlay plates into the cache (without making a draft video)
  render [--final] [--wait]       start a draft (default) or final render. --wait polls until done.
  render-status

LOOK AND FIX (budget 6 looks per scene, cap 10)
  rubric                          the yes/no items
  looks start <scene>             begin a loop for a scene (clip id or name)
  looks record <scene> --frame N --rubric '<json|@file>' [--note ".."]
                                  rate ALL items: {"on_picture":"yes: ...","layers":"no: only 2 layers", ...}
  looks extend <scene> --reason "..."   2 more looks, up to the cap
  looks status [scene]

OTHER
  rules                           print the agent rules
Flags: --url http://host:port   --project <slug>   --timeline <id>   --json (raw JSON)`;

function parseArgs(argv) {
  const pos = [], flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) { const k = a.slice(2); const n = argv[i + 1]; if (n !== undefined && !n.startsWith('--')) { flags[k] = n; i++; } else flags[k] = true; } else pos.push(a);
  }
  return { pos, flags };
}
const jsonArg = (s, what) => { if (s === undefined) throw new Error(`${what} is missing.`); try { return JSON.parse(s.startsWith('@') ? fs.readFileSync(s.slice(1), 'utf8') : s); } catch (e) { throw new Error(`${what} is not valid JSON (${e.message}). In PowerShell wrap it in single quotes or use @file.json.`); } };

async function main(argv) {
  const { pos, flags } = parseArgs(argv);
  const cmd = pos[0] || 'help';
  if (cmd === 'help' || flags.help) { console.log(HELP); return; }
  if (cmd === 'rules') { console.log(fs.readFileSync(path.join(__dirname, '..', 'AGENT_RULES.md'), 'utf8')); return; }
  const c = makeClient({
    base: flags.url,
    timeline: flags.timeline && flags.timeline !== true ? flags.timeline : undefined,
    project: flags.project && flags.project !== true ? flags.project : undefined,
  });
  const raw = !!flags.json;
  const out = (j, text) => console.log(raw ? JSON.stringify(j, null, 2) : text);
  const num = (v, name) => { if (v === undefined || v === true || !/^-?\d+$/.test(String(v))) throw new Error(`${name} must be a whole number.`); return Number(v); };
  const flt = (v, name) => { const n = Number(v); if (v === undefined || v === true || !Number.isFinite(n)) throw new Error(`${name} must be a number.`); return n; };
  const sub = pos[1];

  switch (cmd) {
    case 'projects': {
      const j = await c.get('/api/projects');
      return out(j, `Active: ${j.active}\n` + (j.projects || []).map((p) => `  ${p.slug}: "${p.name}" (${p.width}x${p.height} @ ${p.fps}fps)${p.slug === j.active ? ' [active]' : ''}`).join('\n'));
    }
    case 'project': {
      if (sub === 'create') {
        const name = pos[2];
        if (!name) throw new Error('Usage: project create <name> [--kind landscape|portrait] [--width N --height N --fps N] [--no-open]');
        const j = await c.post('/api/projects/create', {
          name,
          ...(flags.kind && flags.kind !== true ? { kind: flags.kind } : {}),
          ...(flags.width !== undefined ? { width: num(flags.width, '--width') } : {}),
          ...(flags.height !== undefined ? { height: num(flags.height, '--height') } : {}),
          ...(flags.fps !== undefined ? { fps: num(flags.fps, '--fps') } : {}),
          ...(flags['no-open'] ? { open: false } : {}),
        });
        return out(j, `Created project "${name}". Active project: ${j.active}`);
      }
      if (sub === 'switch') {
        if (!pos[2]) throw new Error('Usage: project switch <slug>');
        const j = await c.post('/api/projects/switch', { slug: pos[2] });
        return out(j, `Switched active project to "${j.active}".`);
      }
      throw new Error('Usage: project <create|switch> ...');
    }
    case 'templates': {
      const j = await c.get('/api/templates');
      return out(j, (j.templates || []).map((t) => `  ${t.id}: "${t.name}" (${t.aspect}, ${t.width}x${t.height} @ ${t.fps}fps) — ${t.tagline}`).join('\n'));
    }
    case 'template': {
      if (sub === 'create') {
        const id = pos[2];
        if (!id) throw new Error('Usage: template create <templateId> [name]');
        const j = await c.post('/api/templates/create', { templateId: id, ...(pos[3] ? { name: pos[3] } : {}), ...(flags['no-open'] ? { open: false } : {}) });
        return out(j, `Created "${j.name}" (slug: ${j.slug}) from template "${j.templateId}".`);
      }
      if (sub === 'apply') {
        const id = pos[2];
        if (!id) throw new Error('Usage: template apply <templateId>');
        const j = await c.post('/api/templates/apply', { templateId: id, timeline: c.getTimeline() });
        return out(j, `Applied template "${j.templateId}" (${j.appliedCommands} command(s), rev ${j.rev}).`);
      }
      if (!sub) throw new Error('Usage: template <id> | template create <id> [name] | template apply <id>');
      const j = await c.get('/api/templates/get', { id: sub });
      const t = j.template;
      return out(j, `${t.id}: "${t.name}" (${t.aspect}, ${t.width}x${t.height} @ ${t.fps}fps)\n${t.description}\n\n${t.brief}`);
    }
    case 'sfx': {
      if (sub === 'list' || !sub) {
        const j = await c.get('/api/sfx/state');
        let list = j.sounds || [];
        if (flags.category && flags.category !== true) list = list.filter((s) => String(s.category || '').toLowerCase() === String(flags.category).toLowerCase());
        if (flags.query && flags.query !== true) { const q = String(flags.query).toLowerCase(); list = list.filter((s) => `${s.id} ${s.name} ${s.category} ${(s.tags || []).join(' ')}`.toLowerCase().includes(q)); }
        return out({ sounds: list }, list.length ? list.map((s) => `  ${s.id} (${s.category || 'general'}, ${(s.duration || 0).toFixed(2)}s): ${s.name}`).join('\n') : 'No matching SFX sounds. Run: cutwright sfx starter');
      }
      if (sub === 'starter') {
        const j = await c.post('/api/sfx/starter', {});
        const st = await c.get('/api/sfx/state');
        return out({ ...j, count: (st.sounds || []).length }, `Starter SFX ready (${(st.sounds || []).length} sound(s) in library).`);
      }
      if (sub === 'add') {
        const id = pos[2];
        if (!id) throw new Error('Usage: sfx add <sfxId> [--start F --duration F --volume V --track t2 --fade-in S --fade-out S]');
        const j = await c.post('/api/sfx/add-clip', {
          id, timeline: c.getTimeline(),
          ...(flags.start !== undefined ? { start: num(flags.start, '--start') } : {}),
          ...(flags.duration !== undefined ? { duration: num(flags.duration, '--duration') } : {}),
          ...(flags.volume !== undefined ? { volume: flt(flags.volume, '--volume') } : {}),
          ...(flags.track && flags.track !== true ? { trackId: flags.track } : {}),
          ...(flags['fade-in'] !== undefined ? { fadeIn: flt(flags['fade-in'], '--fade-in') } : {}),
          ...(flags['fade-out'] !== undefined ? { fadeOut: flt(flags['fade-out'], '--fade-out') } : {}),
        });
        return out(j, `Placed SFX ${id} as ${j.clipId} on ${j.trackId} (rev ${j.rev}).`);
      }
      if (sub === 'sync') {
        const j = await c.post('/api/sfx/sync-timeline', { timeline: c.getTimeline(), ...(flags.composition && flags.composition !== true ? { composition: flags.composition } : {}) });
        return out(j, `Synced ${j.count} SFX cue(s) onto timeline (rev ${j.rev}).`);
      }
      throw new Error('Usage: sfx <list|starter|add|sync> ...');
    }
    case 'music': {
      if (sub === 'list' || !sub) {
        const j = await c.get('/api/music/state');
        let list = j.tracks || [];
        if (flags.query && flags.query !== true) { const q = String(flags.query).toLowerCase(); list = list.filter((t) => `${t.id} ${t.name} ${(t.tags || []).join(' ')}`.toLowerCase().includes(q)); }
        return out({ tracks: list }, list.length ? list.map((t) => `  ${t.id} (${(t.duration || 0).toFixed(1)}s): ${t.name}`).join('\n') : 'No matching music tracks in library/music/.');
      }
      if (sub === 'add') {
        const id = pos[2];
        if (!id) throw new Error('Usage: music add <musicId> [--start F --duration F --volume V --no-duck --duck-to 0.25 --fade-in S --fade-out S --track t2]');
        const j = await c.post('/api/music/add-clip', {
          id, timeline: c.getTimeline(),
          ...(flags.start !== undefined ? { start: num(flags.start, '--start') } : {}),
          ...(flags.duration !== undefined ? { duration: num(flags.duration, '--duration') } : {}),
          ...(flags.volume !== undefined ? { volume: flt(flags.volume, '--volume') } : {}),
          ...(flags['no-duck'] ? { duck: false } : {}),
          ...(flags['duck-to'] !== undefined ? { duckTo: flt(flags['duck-to'], '--duck-to') } : {}),
          ...(flags['fade-in'] !== undefined ? { fadeIn: flt(flags['fade-in'], '--fade-in') } : {}),
          ...(flags['fade-out'] !== undefined ? { fadeOut: flt(flags['fade-out'], '--fade-out') } : {}),
          ...(flags.track && flags.track !== true ? { trackId: flags.track } : {}),
        });
        return out(j, `Placed music ${id} as ${j.clipId} on ${j.trackId} (rev ${j.rev}).`);
      }
      throw new Error('Usage: music <list|add> ...');
    }
    case 'voice': {
      if (sub === 'status' || !sub) {
        const j = await c.get('/api/voice/state');
        const segs = (j.project && j.project.segments) || [];
        const ready = segs.filter((s) => s.ready).length;
        return out(j, `Voice: ${segs.length} segment(s) (${ready} ready). Engines: ${JSON.stringify(j.engines || {})}`);
      }
      if (sub === 'sync') {
        const j = await c.post('/api/voice/sync-timeline', {
          timeline: c.getTimeline(),
          replace: !flags['no-replace'],
          captions: !flags['no-captions'],
        });
        return out(j, `Synced ${j.count} voice segment(s) onto ${j.voiceTrackId}${j.captionTrackId ? ` + captions on ${j.captionTrackId}` : ''} (rev ${j.rev}).`);
      }
      if (sub === 'pronunciation') {
        if (pos[2] === 'set') {
          const dict = jsonArg(pos[3], 'pronunciation JSON');
          const cur = (await c.get('/api/voice/state')).pronunciation || { global: {}, project: {} };
          const scope = flags.scope === 'global' ? 'global' : 'project';
          const payload = scope === 'global' ? { global: dict, project: cur.project } : { global: cur.global, project: dict };
          const j = await c.post('/api/voice/pronunciation', payload);
          return out(j, `Updated ${scope} pronunciation dictionary (${Object.keys(j.pronunciation[scope]).length} entry/entries).`);
        }
        const j = await c.get('/api/voice/state');
        return out(j.pronunciation, JSON.stringify(j.pronunciation || { global: {}, project: {} }, null, 2));
      }
      throw new Error('Usage: voice <status|sync|pronunciation> ...');
    }
    case 'summary': { const j = await c.get('/api/agent/summary'); return out(j, j.text); }
    case 'assets': { const j = await c.get('/api/assets/catalog', flags.all ? { all: 1 } : undefined); return out(j, j.text); }
    case 'asset': {
      if (!sub) throw new Error('Usage: asset <assetId>');
      const j = await c.get('/api/assets/get', { id: sub });
      const a = j.asset;
      return out(j, `${a.id} "${a.name}" (${a.kind}): status=${a.status}${a.seconds != null ? `, ${a.seconds}s` : ''}${a.width ? `, ${a.width}x${a.height}` : ''}${a.transcript ? `, transcript=${a.transcript.trusted ? 'trusted' : 'NOT TRUSTED'}` : ''}`);
    }
    case 'import': {
      if (!sub) throw new Error('Usage: import <fullPath> [--copy] [--wait]');
      const j = await c.post('/api/assets/import', { path: path.resolve(sub), copy: !!flags.copy });
      let a = j.asset;
      if (flags.wait && a && a.id) {
        for (let i = 0; i < 600; i++) {
          const g = await c.get('/api/assets/get', { id: a.id });
          a = g.asset;
          if (['ready', 'partial', 'failed'].includes(a.status)) break;
          await new Promise((r) => setTimeout(r, 500));
        }
      }
      return out({ ...j, asset: a }, `${j.duplicate ? 'Already imported' : 'Imported'} ${a.id} "${a.name}" (${a.kind}), status=${a.status}${a.durationFrames ? `, ${a.durationFrames} frames` : ''}`);
    }
    case 'transcribe': {
      if (!sub) throw new Error('Usage: transcribe <assetId> [--whisper] [--subtitles path] [--model base] [--language en] [--wait]');
      const body = {
        id: sub,
        ...(flags.whisper ? { whisper: true } : {}),
        ...(flags.subtitles && flags.subtitles !== true ? { subtitles: path.resolve(flags.subtitles) } : {}),
        ...(flags.model && flags.model !== true ? { model: flags.model } : {}),
        ...(flags.language && flags.language !== true ? { language: flags.language } : {}),
      };
      const j = await c.post('/api/assets/transcribe', body);
      if (flags.wait) {
        for (let i = 0; i < 600; i++) {
          const t = await c.get('/api/assets/transcript', { id: sub });
          if (t.available || t.state === 'failed') break;
          await new Promise((r) => setTimeout(r, 300));
        }
      }
      return out(j, `Transcription ${flags.wait ? 'finished' : 'queued'} for ${sub}.`);
    }
    case 'transcript': {
      if (!sub) throw new Error('Usage: transcript <assetId>');
      const j = await c.get('/api/assets/transcript', { id: sub });
      if (!j.available) return out(j, `No transcript for ${sub} (state: ${j.state || 'none'}). ${j.hint || ''}`);
      const cues = Array.isArray(j.cues) ? j.cues : [];
      const lines = cues.map((s) => `[${(s.start || 0).toFixed(2)}-${(s.end || 0).toFixed(2)}] ${s.text}`);
      return out(j, `Transcript for ${sub}: ${j.trusted ? 'TRUSTED' : 'NOT TRUSTED'} (${lines.length} cue(s))${j.warning ? `\n${j.warning}` : ''}\n${lines.join('\n')}`);
    }
    case 'timelines': {
      const j = await c.get('/api/timelines');
      return out(j, `${j.timelines.map((t) => `${t.id}: "${t.name}" (${t.width}x${t.height})${t.main ? ' [main]' : ''}`).join('\n')}\nUse --timeline <id> (or CUTWRIGHT_TIMELINE=<id>) to target a version.`);
    }
    case 'timeline': {
      if (sub === 'create') {
        const name = pos[2] || 'Vertical 9:16';
        const j = await c.post('/api/timelines/create', {
          name,
          ...(flags.width !== undefined ? { width: num(flags.width, '--width') } : {}),
          ...(flags.height !== undefined ? { height: num(flags.height, '--height') } : {}),
          ...(flags.reframe ? { reframe: true } : {}),
        });
        return out(j, `Created timeline "${j.id}" (${name}). Use --timeline ${j.id} to edit it.`);
      }
      throw new Error('Usage: timeline create <name> [--width 1080 --height 1920 --reframe]');
    }
    case 'changes': { const j = await c.get('/api/doc/changes', { since: num(sub, 'revision') }); return out(j, j.text); }
    case 'commands': {
      const j = await c.get('/api/doc/commands', sub ? { command: sub } : undefined);
      return out(j, formatCommandSchemas(j, sub));
    }
    case 'do': {
      if (!sub) throw new Error('Usage: do <command> \'<json args>\'');
      const args = pos[2] !== undefined ? jsonArg(pos[2], 'args') : {};
      if (flags.snap && args.snap === undefined) args.snap = true;
      const j = await c.post('/api/doc/command', { command: sub, args, actor: 'agent', ...(flags.rev !== undefined ? { expectedRev: num(flags.rev, '--rev') } : {}) });
      return out(j, `r${j.rev}: ${j.summary}${j.result ? `\nresult: ${JSON.stringify(j.result)}` : ''}`);
    }
    case 'batch': {
      const list = jsonArg(sub, 'commands');
      const j = await c.post('/api/doc/batch', { commands: list, actor: 'agent', ...(flags.rev !== undefined ? { expectedRev: num(flags.rev, '--rev') } : {}) });
      return out(j, `r${j.rev}: ${j.summary}`);
    }
    case 'apply-scene': {
      const sceneId = sub, srcArg = pos[2];
      if (!sceneId || !srcArg) throw new Error('Usage: apply-scene <sceneId> <@file.tsx|code> [--track t1 --start 0 --duration N --type scene|overlay]');
      if (!/^[A-Za-z0-9_-]{1,80}$/.test(sceneId)) throw new Error('sceneId may only use letters, digits, - and _.');
      const content = srcArg.startsWith('@') ? fs.readFileSync(srcArg.slice(1), 'utf8') : (fs.existsSync(srcArg) && fs.statSync(srcArg).isFile() ? fs.readFileSync(srcArg, 'utf8') : srcArg);
      const ap = await c.post('/api/apply', { files: [{ path: `src/compositions/${sceneId}.tsx`, content, idAction: 'replace' }], note: flags.note && flags.note !== true ? flags.note : `Agent scene ${sceneId}` });
      if (ap.ok === false || ap.rolledBack) throw new Error(`Safe apply rejected scene ${sceneId}: ${ap.errors || ap.error || 'typecheck/contract check failed (rolled back)'}`);
      let placed = null;
      if (flags.track || flags.place || flags.start !== undefined) {
        const trackId = flags.track && flags.track !== true ? flags.track : 't1';
        const start = flags.start !== undefined ? num(flags.start, '--start') : 0;
        const duration = flags.duration !== undefined ? num(flags.duration, '--duration') : 90;
        const type = flags.type === 'overlay' ? 'overlay' : 'scene';
        placed = await c.post('/api/doc/command', { command: 'add_clip', args: { type, trackId, scene: sceneId, name: sceneId, start, duration }, actor: 'agent' });
      }
      return out({ apply: ap, placed }, `Safe-applied scene ${sceneId} (src/compositions/${sceneId}.tsx).${placed ? `\nPlaced on ${placed.result.clipId} (r${placed.rev}: ${placed.summary})` : ''}`);
    }
    case 'propose': {
      if (!sub) throw new Error('Usage: propose "<note>" \'<json commands>\'');
      const j = await c.post('/api/doc/command', { command: 'propose', args: { note: sub, commands: jsonArg(pos[2], 'commands') }, actor: 'agent' });
      return out(j, `r${j.rev}: ${j.summary}\nThe user will see it as ghost clips and can accept or reject it.`);
    }
    case 'undo': case 'redo': { const j = await c.post(`/api/doc/${cmd}`, { actor: 'agent' }); return out(j, `r${j.rev}: ${j.summary}`); }
    case 'still': {
      const j = await c.get('/api/agent/still', { frame: num(sub, 'frame'), tag: flags.tag === true ? undefined : flags.tag });
      return out(j, `Frame ${j.frame} (${j.seconds}s), ${j.width}x${j.height}, revision ${j.rev}, ${j.ms} ms.\nLayers: ${j.layers.length ? j.layers.map((l) => `${l.type} ${l.clip}${l.name ? ` "${l.name}"` : ''} [${l.from}]`).join('; ') : 'none'}${j.texts.length ? `\nText: ${j.texts.map((t) => `${t.type} "${t.text}"`).join('; ')}` : ''}${j.warnings.length ? `\nWarnings: ${j.warnings.join(' ')}` : ''}\nIMAGE FILE: ${j.file}`);
    }
    case 'sheet': {
      const j = await c.get('/api/agent/sheet', { from: flags.from, to: flags.to, count: flags.count, cols: flags.cols });
      return out(j, `Contact sheet, ${j.cols}x${j.rows}, ${j.order}, revision ${j.rev}, ${j.ms} ms:\n${j.frames.map((f) => `  ${f.n}. frame ${f.frame} (${f.seconds}s): ${f.layers.join(', ') || 'nothing'}`).join('\n')}\nIMAGE FILE: ${j.file}`);
    }
    case 'diff': {
      if (!sub || !pos[2]) throw new Error('Usage: diff <tagA> <tagB>');
      const j = await c.get('/api/agent/diff', { a: sub, b: pos[2] });
      return out(j, j.identical ? 'The two pictures are identical.' : `Changed: ${j.changedPercent}% of the picture, similarity ${j.ssim}${j.box ? `, inside the box x ${j.box.x1}-${j.box.x2}, y ${j.box.y1}-${j.box.y2}` : ''}.\nDIFF IMAGE FILE: ${j.file}`);
    }
    case 'qc': { const j = await c.get('/api/agent/qc', { draft: flags.final ? 0 : 1, file: flags.file === true ? undefined : flags.file }); return out(j, `Checks on ${j.file} (revision ${j.rev}): ${j.failed} failed, ${j.warned} warning(s)\n${j.text}`); }
    case 'render-plan': { const j = await c.get('/api/timeline-render/plan', { draft: flags.final ? 0 : 1 }); return out(j, `${j.ok ? 'OK' : 'Cannot render'}: ${j.width}x${j.height}, ${j.seconds}s, ${j.laneA} footage + ${j.laneB} scene/overlay clip(s), about ${j.estimate.seconds}s (${j.estimate.cached} cached, ${j.estimate.toRender} to render; ${j.estimate.basis}).${j.errors.length ? `\nErrors: ${j.errors.join(' ')}` : ''}${j.warnings.length ? `\nWarnings: ${j.warnings.join(' ')}` : ''}`); }
    case 'tweak': {
      const j = await c.get('/api/agent/tweak', { id: sub, pictures: flags['no-pictures'] ? 0 : undefined });
      return out(j, [`Request ${j.commentId}: "${j.text}" (asked at revision ${j.sinceRev}, now ${j.rev})`, ...(j.changes.length ? j.changes : ['No changes yet.']), ...j.pictures.map((p) => `frame ${p.frame}: before ${p.before || 'none'}  after ${p.after || 'none'}`), ...j.notes].join('\n'));
    }
    case 'review': {
      if (sub === 'sheet') { const j = await c.get('/api/agent/stopsheet', { stop: pos[2], page: flags.page }); return out(j, `${j.text}${j.file ? `\nSheet: ${j.file}` : ''}`); }
      const j = sub === 'submit' ? await c.post('/api/doc/review/submit', { stop: pos[2], note: pos[3] }) : await c.get('/api/doc/review');
      return out(j, `Mode: ${j.mode}\n${j.stops.map((s) => `  ${s.name}: ${s.state}`).join('\n')}`);
    }
    case 'warm-plates': {
      const j = await c.post('/api/timeline-render/warm-plates', {});
      if (j.alreadyCached) return out(j, `All ${j.cached} scene/overlay plate(s) are already cached (rev ${j.rev}).`);
      if (!flags.wait) return out(j, `Pre-rendering ${j.toRender} plate(s) into cache (${j.cached} already cached, rev ${j.rev}). Check: render-status`);
      for (;;) {
        await new Promise((r) => setTimeout(r, 1500));
        const s = await c.get('/api/timeline-render/status');
        if (s.state === 'running') { process.stderr.write(`\r${s.phase || ''} ${Math.round((s.progress || 0) * 100)}%   `); continue; }
        process.stderr.write('\n');
        if (s.state !== 'done') throw new Error(`Plate pre-render ${s.state}: ${s.error || ''}`);
        return out(s, `Plates cached (revision ${s.rev}).`);
      }
    }
    case 'render': {
      const j = await c.post('/api/timeline-render/start', { draft: !flags.final });
      if (!flags.wait) return out(j, `Started ${j.draft ? 'draft' : 'final'} render of revision ${j.rev} (about ${j.estimate.seconds}s). Check: render-status`);
      for (;;) {
        await new Promise((r) => setTimeout(r, 2000));
        const s = await c.get('/api/timeline-render/status');
        if (s.state === 'running') { process.stderr.write(`\r${s.phase || ''} ${Math.round((s.progress || 0) * 100)}%   `); continue; }
        process.stderr.write('\n');
        if (s.state !== 'done') throw new Error(`Render ${s.state}: ${s.error || ''}`);
        return out(s, `Done: ${s.file} (revision ${s.rev}).`);
      }
    }
    case 'render-status': { const s = await c.get('/api/timeline-render/status'); return out(s, s.state === 'running' ? `Running: ${s.phase} ${Math.round((s.progress || 0) * 100)}% (step ${s.step}/${s.steps})` : s.state ? `${s.state}${s.file ? `: ${s.file}` : ''}${s.error ? ` (${s.error})` : ''}` : 'No render yet.'); }
    case 'rubric': { const j = await c.get('/api/agent/rubric'); return out(j, `${j.how}\nBudget ${j.budget} looks per scene, cap ${j.cap}.\n${j.items.map((i) => `  ${i.id}: ${i.q}`).join('\n')}`); }
    case 'cost': { const j = await c.get('/api/agent/cost'); return out(j, Object.keys(j.tools).length ? Object.entries(j.tools).map(([k, v]) => `${k}: ${v.calls} call(s), ${v.seconds}s`).join('\n') : 'Nothing used yet.'); }
    case 'looks': {
      const scene = pos[2];
      if (sub === 'status') { const j = await c.get('/api/agent/looks', scene ? { scene } : undefined); return out(j, j.scenes ? (j.scenes.map((s) => `${s.scene}: ${s.used}/${s.budget} looks, ${s.state}`).join('\n') || 'No loops yet.') : `${j.scene}: ${j.used}/${j.budget} looks used, ${j.left} left, ${j.state}${(j.looks || []).map((l) => `\n  look ${l.n} frame ${l.frame}: ${l.passed ? 'passed' : `failing ${l.failing.map((f) => f.item).join(', ')}`}`).join('')}`); }
      if (!scene) throw new Error('Usage: looks <start|record|extend|status> <scene> ...');
      if (sub === 'start') { const j = await c.post('/api/agent/looks/start', { scene }); return out(j, `Loop started for ${j.scene}: ${j.budget} looks.\n${j.next}`); }
      if (sub === 'extend') { const j = await c.post('/api/agent/looks/extend', { scene, reason: flags.reason === true ? '' : flags.reason }); return out(j, `Budget is now ${j.budget} (cap ${j.cap}); ${j.left} left.`); }
      if (sub === 'record') {
        const j = await c.post('/api/agent/looks/record', { scene, frame: num(flags.frame, '--frame'), rubric: normalizeRubric(jsonArg(flags.rubric === true ? undefined : flags.rubric, '--rubric')), note: flags.note === true ? '' : flags.note, ...(flags.timeline && flags.timeline !== true ? { timeline: flags.timeline } : {}) });
        return out(j, `${j.passed ? 'PASSED' : 'NOT YET'}: look ${j.used}/${j.budget} for ${j.scene}.\n${j.failing.map((f) => `  fails ${f.item}: ${f.reason}`).join('\n')}${j.failing.length ? '\n' : ''}${j.next}`);
      }
      throw new Error('Usage: looks <start|record|extend|status> <scene> ...');
    }
    default: throw new Error(`Unknown command "${cmd}". Run: cutwright help`);
  }
}

main(process.argv.slice(2)).catch((e) => {
  const tag = e instanceof ApiError && e.code ? ` (${e.code})` : '';
  console.error(`Error${tag}: ${e.message}`);
  if (e instanceof ApiError && e.code === 'locked') console.error('Hint: the user edited that clip by hand. Use `cutwright propose "<why>" \'[...]\'` instead.');
  if (e instanceof ApiError && e.code === 'conflict') console.error('Hint: run `cutwright changes <rev>` to see what moved, then retry.');
  if (e instanceof ApiError && e.code === 'project_changed') console.error('Hint: run `cutwright projects` or `cutwright summary` to see the active project.');
  process.exit(1);
});
