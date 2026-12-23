#!/usr/bin/env node
'use strict';
// Cutwright MCP server (stdio, newline-delimited JSON-RPC 2.0). Same tools as the CLI, same rules (always the agent actor).
// To keep the tool list short, tools come in STAGES; the model switches with the "stage" tool (or CUTWRIGHT_STAGE=plan|edit|review|render|all).
const fs = require('fs');
const { makeClient, normalizeRubric } = require('./client');

const c = makeClient({});
const STAGES = {
  plan: ['review_status', 'review_submit', 'stop_sheet', 'summary', 'assets', 'changes', 'rubric'],
  edit: ['review_status', 'review_submit', 'summary', 'assets', 'changes', 'commands', 'do', 'batch', 'propose', 'undo', 'redo'],
  review: ['review_status', 'review_submit', 'stop_sheet', 'tweak_diff', 'summary', 'changes', 'still', 'sheet', 'diff', 'looks_start', 'looks_record', 'looks_extend', 'looks_status', 'rubric', 'do', 'propose'],
  render: ['review_status', 'review_submit', 'summary', 'render', 'render_status', 'qc', 'cost'],
};
let stage = ['plan', 'edit', 'review', 'render', 'all'].includes(process.env.CUTWRIGHT_STAGE) ? process.env.CUTWRIGHT_STAGE : 'edit';
const O = (props, required = []) => ({ type: 'object', properties: props, required });
const S = { type: 'string' }, N = { type: 'integer' };
const TOOLS = {
  summary: { d: 'The timeline as plain text: tracks, clips, locks, markers, comments, proposals. Read first.', s: O({}), run: async () => (await c.get('/api/agent/summary')).text },
  assets: { d: 'The media library as text (asset ids for add_clip).', s: O({ all: { type: 'boolean' } }), run: async (a) => (await c.get('/api/assets/catalog', a.all ? { all: 1 } : undefined)).text },
  changes: { d: 'What changed since a revision number (the user may have edited). Call at the start of every turn.', s: O({ since: N }, ['since']), run: async (a) => (await c.get('/api/doc/changes', { since: a.since })).text },
  commands: { d: 'Names of the edit commands. You cannot use lock, unlock, accept_proposal, reject_proposal.', s: O({}), run: async () => (await c.get('/api/doc/commands')).commands.join(', ') },
  do: { d: 'Run ONE edit command as the agent. Locked clips (user edited) are refused: use propose.', s: O({ command: S, args: { type: 'object' }, expectedRev: N }, ['command']), run: async (a) => { const j = await c.post('/api/doc/command', { command: a.command, args: a.args || {}, actor: 'agent', ...(a.expectedRev !== undefined ? { expectedRev: a.expectedRev } : {}) }); return `r${j.rev}: ${j.summary}${j.result ? `\nresult: ${JSON.stringify(j.result)}` : ''}`; } },
  batch: { d: 'Several commands as one revision, all or nothing.', s: O({ commands: { type: 'array', items: O({ command: S, args: { type: 'object' } }, ['command']) } }, ['commands']), run: async (a) => { const j = await c.post('/api/doc/batch', { commands: a.commands, actor: 'agent' }); return `r${j.rev}: ${j.summary}`; } },
  propose: { d: 'Suggest commands for the user to accept or reject (use for anything locked or risky).', s: O({ note: S, commands: { type: 'array', items: O({ command: S, args: { type: 'object' } }, ['command']) } }, ['note', 'commands']), run: async (a) => { const j = await c.post('/api/doc/command', { command: 'propose', args: { note: a.note, commands: a.commands }, actor: 'agent' }); return `r${j.rev}: ${j.summary}`; } },
  undo: { d: 'Undo your own latest change.', s: O({}), run: async () => { const j = await c.post('/api/doc/undo', { actor: 'agent' }); return `r${j.rev}: ${j.summary}`; } },
  redo: { d: 'Redo your own latest undone change.', s: O({}), run: async () => { const j = await c.post('/api/doc/redo', { actor: 'agent' }); return `r${j.rev}: ${j.summary}`; } },
  still: { d: 'Frame N of the finished picture (draft size). Returns the image. Optional tag for before/after diffs.', s: O({ frame: N, tag: S }, ['frame']), image: true, run: async (a) => { const j = await c.get('/api/agent/still', { frame: a.frame, tag: a.tag }); return { text: `Frame ${j.frame} (${j.seconds}s), revision ${j.rev}. Layers: ${j.layers.map((l) => `${l.type} ${l.clip}`).join(', ') || 'none'}.`, file: j.file }; } },
  sheet: { d: 'Contact sheet of a frame range. Returns the image; frames listed in reading order.', s: O({ from: N, to: N, count: N, cols: N }), image: true, run: async (a) => { const j = await c.get('/api/agent/sheet', a); return { text: j.frames.map((f) => `${f.n}. frame ${f.frame}: ${f.layers.join(', ') || 'nothing'}`).join('\n'), file: j.file }; } },
  diff: { d: 'How two tagged stills differ.', s: O({ a: S, b: S }, ['a', 'b']), image: true, run: async (a) => { const j = await c.get('/api/agent/diff', a); return { text: j.identical ? 'Identical.' : `Changed ${j.changedPercent}% of the picture, similarity ${j.ssim}${j.box ? `, box ${j.box.x1},${j.box.y1} to ${j.box.x2},${j.box.y2}` : ''}.`, file: j.file }; } },
  rubric: { d: 'The yes/no look-and-fix rubric.', s: O({}), run: async () => { const j = await c.get('/api/agent/rubric'); return `${j.how}\n${j.items.map((i) => `${i.id}: ${i.q}`).join('\n')}`; } },
  looks_start: { d: 'Begin a look-and-fix loop for a scene (6 looks, cap 10).', s: O({ scene: S }, ['scene']), run: async (a) => { const j = await c.post('/api/agent/looks/start', a); return `${j.budget} looks. ${j.next}`; } },
  looks_record: { d: 'Record one look: rate ALL rubric items. rubric = {item: {pass, reason}} or {item: "yes: reason" | "no: reason"}. Needs a fresh still of that frame.', s: O({ scene: S, frame: N, rubric: { type: 'object' }, note: S }, ['scene', 'frame', 'rubric']), run: async (a) => { const j = await c.post('/api/agent/looks/record', { ...a, rubric: normalizeRubric(a.rubric) }); return `${j.passed ? 'PASSED' : 'NOT YET'} (${j.used}/${j.budget}). ${j.failing.map((f) => `${f.item}: ${f.reason}`).join('; ')}\n${j.next}`; } },
  looks_extend: { d: 'Ask for 2 more looks (cap 10). Needs a reason.', s: O({ scene: S, reason: S }, ['scene', 'reason']), run: async (a) => { const j = await c.post('/api/agent/looks/extend', a); return `Budget ${j.budget}, ${j.left} left.`; } },
  looks_status: { d: 'Look budget and history.', s: O({ scene: S }), run: async (a) => { const j = await c.get('/api/agent/looks', a.scene ? { scene: a.scene } : undefined); return JSON.stringify(j.scenes || j); } },
  review_status: { d: 'Mode and the four review stops.', s: O({}), run: async () => JSON.stringify(await c.get('/api/doc/review')) },
  stop_sheet: { d: 'Cut list or storyboard as numbered pictures and rows. Check it before review_submit.', s: O({ stop: S, page: N }, ['stop']), image: true, run: async (a) => { const j = await c.get('/api/agent/stopsheet', a); return { text: j.text, file: j.file }; } },
  tweak_diff: { d: 'For a change the user asked for (a comment id): what changed since, with before/after picture files.', s: O({ id: S }, ['id']), run: async (a) => JSON.stringify(await c.get('/api/agent/tweak', a)) },
  review_submit: { d: 'Ask the user to approve a stop (cutlist, storyboard, plates, draft), then stop and wait.', s: O({ stop: S, note: S }, ['stop']), run: async (a) => JSON.stringify(await c.post('/api/doc/review/submit', a)) },
  render: { d: 'Start a draft (default) or final render of the current revision. Returns at once; poll render_status.', s: O({ final: { type: 'boolean' } }), run: async (a) => { const j = await c.post('/api/timeline-render/start', { draft: !a.final }); return `Started ${j.draft ? 'draft' : 'final'} render of revision ${j.rev}, about ${j.estimate.seconds}s.`; } },
  render_status: { d: 'Progress of the running or last render.', s: O({}), run: async () => { const s = await c.get('/api/timeline-render/status'); return s.state === 'running' ? `Running: ${s.phase} ${Math.round((s.progress || 0) * 100)}%` : `${s.state || 'no render yet'}${s.file ? `: ${s.file}` : ''}${s.error ? ` (${s.error})` : ''}`; } },
  qc: { d: 'Checks on the rendered mp4 for the current revision: frame count, A/V sync, black, frozen picture, silence, loudness.', s: O({ final: { type: 'boolean' } }), run: async (a) => { const j = await c.get('/api/agent/qc', { draft: a.final ? 0 : 1 }); return `${j.failed} failed, ${j.warned} warning(s)\n${j.text}`; } },
  cost: { d: 'Looks, stills and checks used so far.', s: O({}), run: async () => { const j = await c.get('/api/agent/cost'); return JSON.stringify(j.tools); } },
};
const visible = () => (stage === 'all' ? Object.keys(TOOLS) : STAGES[stage]);
const STAGE_TOOL = { name: 'stage', description: `Switch which tools are listed. plan: read and think. edit: change the timeline. review: look at pictures and run the look-and-fix loop. render: render and check the file. all: everything. Now: ${'${now}'}.`, inputSchema: O({ stage: { type: 'string', enum: ['plan', 'edit', 'review', 'render', 'all'] } }, ['stage']) };
const list = () => [{ ...STAGE_TOOL, description: STAGE_TOOL.description.replace('${now}', stage) }, ...visible().map((n) => ({ name: n, description: TOOLS[n].d, inputSchema: TOOLS[n].s }))];

const send = (o) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...o }) + '\n');
async function handle(m) {
  const { id, method, params } = m;
  if (method === 'initialize') return send({ id, result: { protocolVersion: (params && params.protocolVersion) || '2024-11-05', capabilities: { tools: { listChanged: true } }, serverInfo: { name: 'cutwright', version: '0.1.0' }, instructions: 'Read summary and changes first. Edit only through do/batch/propose. Locked clips: propose. Look at stills before judging a scene. Stop when the look budget is spent.' } });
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
let buf = '';
process.stdin.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (!line) continue; let m; try { m = JSON.parse(line); } catch { send({ id: null, error: { code: -32700, message: 'Parse error' } }); continue; } handle(m).catch((e) => { if (m.id !== undefined) send({ id: m.id, error: { code: -32603, message: e.message } }); }); } });
process.stdin.on('end', () => process.exit(0));
