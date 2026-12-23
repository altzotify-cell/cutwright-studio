'use strict';
/*
 * Persistence, journal, undo/redo, proposals and "what changed" for the timeline document.
 *
 *   projects/<slug>/project.json      the document, under the key "timeline" (single source of truth)
 *   projects/<slug>/.doc/journal.jsonl one line per revision: who, what, plain-language summary
 *   projects/<slug>/.doc/snap/<rev>.json  the document as it was after that revision (undo/redo restore these)
 *   projects/<slug>/.doc/state.json    { undo: [revs], redo: [revs] }
 *
 * Write order: project.json first (the truth), then snapshot, journal, state. A crash in between can lose a
 * journal line, never the document.
 */
const fs = require('fs');
const path = require('path');
const M = require('./model');
const { COMMANDS, fmtT, plural } = require('./commands');
const { DocError } = M;

const ACTORS = ['user', 'agent'];
const META = ['undo', 'redo', 'propose', 'accept_proposal', 'reject_proposal', 'batch'];
const PROPOSABLE = Object.keys(COMMANDS).filter((n) => !['lock', 'unlock'].includes(n));
const KEEP_SNAPS = 300, KEEP_UNDO = 200, JOURNAL_MAX = 5000, JOURNAL_KEEP = 3000;

const readRaw = (p, fb) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return fb; } };
function writeAtomic(p, text) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = `${p}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, p);
}
const clone = (o) => JSON.parse(JSON.stringify(o));

module.exports = function createStore({ migrate } = {}) {
  const pj = (dir) => path.join(dir, 'project.json');
  const docDir = (dir) => path.join(dir, '.doc');
  const journalFile = (dir) => path.join(docDir(dir), 'journal.jsonl');
  const stateFile = (dir) => path.join(docDir(dir), 'state.json');
  const snapFile = (dir, rev) => path.join(docDir(dir), 'snap', `${rev}.json`);

  function fpsOf(dir) { const f = Number((readRaw(pj(dir), {}) || {}).fps); return Number.isFinite(f) && f >= 1 ? f : 30; }

  /** Current document (repaired). A project without one gets a default, migrated from its compositions if `migrate` is given. */
  function load(dir) {
    const raw = readRaw(pj(dir), {});
    if (raw && raw.timeline && typeof raw.timeline === 'object') return M.repair(raw.timeline);
    const doc = M.newTimeline();
    if (migrate) { try { migrate(dir, doc, fpsOf(dir)); } catch { /* migration is best effort */ } }
    return doc;
  }

  function readState(dir) {
    const s = readRaw(stateFile(dir), {});
    const list = (a) => (Array.isArray(a) ? a.filter((n) => Number.isInteger(n)) : []);
    return { undo: list(s.undo), redo: list(s.redo) };
  }
  function readJournal(dir) {
    let text = '';
    try { text = fs.readFileSync(journalFile(dir), 'utf8'); } catch { return []; }
    const out = [];
    for (const line of text.split('\n')) { if (!line) continue; try { out.push(JSON.parse(line)); } catch { /* skip a torn line */ } }
    return out;
  }

  function saveDoc(dir, doc) {
    const raw = readRaw(pj(dir), null);
    if (!raw || typeof raw !== 'object') throw new DocError('no_project', 'This project has no project.json', 404);
    raw.timeline = doc;
    writeAtomic(pj(dir), JSON.stringify(raw, null, 2));
  }
  function ensureSnap(dir, doc) {
    if (!fs.existsSync(snapFile(dir, doc.rev))) writeAtomic(snapFile(dir, doc.rev), JSON.stringify(doc));
  }
  function loadSnap(dir, rev) {
    const s = readRaw(snapFile(dir, rev), null);
    if (!s) throw new DocError('gone', `The saved state for revision ${rev} is no longer available`, 410);
    return M.repair(s);
  }
  function prune(dir, head, state) {
    const dirSnap = path.join(docDir(dir), 'snap');
    const cut = head - KEEP_SNAPS;
    if (cut <= 0) return;
    try { for (const f of fs.readdirSync(dirSnap)) { const n = Number(f.replace('.json', '')); if (Number.isInteger(n) && n < cut) fs.unlinkSync(path.join(dirSnap, f)); } } catch { /* ignore */ }
    const j = readJournal(dir);
    const byRev = new Map(j.map((e) => [e.rev, e]));
    state.undo = state.undo.filter((r) => { const e = byRev.get(r); return e && e.parent >= cut; });
    state.redo = state.redo.filter((r) => r >= cut);
    if (j.length > JOURNAL_MAX) writeAtomic(journalFile(dir), j.slice(-JOURNAL_KEEP).map((e) => JSON.stringify(e)).join('\n') + '\n');
  }

  /** Persist a new revision. `doc` already holds the new content; this sets rev and writes everything. */
  function commit(dir, doc, parent, entry, { pushUndo }) {
    const head = parent.rev;
    doc.rev = head + 1;
    const state = readState(dir);
    ensureSnap(dir, parent); // the state before this change must exist for undo
    saveDoc(dir, doc);
    writeAtomic(snapFile(dir, doc.rev), JSON.stringify(doc));
    const line = JSON.stringify({ rev: doc.rev, ts: Date.now(), parent: head, ...entry });
    fs.mkdirSync(docDir(dir), { recursive: true });
    fs.appendFileSync(journalFile(dir), line + '\n');
    if (pushUndo) { state.undo.push(doc.rev); state.redo = []; if (state.undo.length > KEEP_UNDO) state.undo.shift(); }
    prune(dir, doc.rev, state);
    writeAtomic(stateFile(dir), JSON.stringify(state));
    return doc.rev;
  }
  function makeCtx(dir, actor, extra = {}) {
    return { actor, fps: fpsOf(dir), playhead: extra.playhead, viaProposal: !!extra.viaProposal, touched: new Set(), removed: new Set() };
  }
  function runOne(doc, name, args, ctx) {
    const fn = COMMANDS[name];
    if (!fn) throw new DocError('unknown_command', `Unknown command "${name}". Known: ${[...Object.keys(COMMANDS), ...META].join(', ')}`);
    return fn(doc, args === undefined ? {} : args, ctx);
  }
  function applyLocks(doc, ctx) {
    if (ctx.actor !== 'user' || ctx.viaProposal || !doc.settings.autoLock) return;
    for (const id of ctx.touched) if (doc.clips.some((c) => c.id === id)) doc.locks[id] = doc.rev + 1;
  }
  const shortArgs = (a) => { try { const s = JSON.stringify(a ?? {}); return s.length > 2000 ? { truncated: true } : a ?? {}; } catch { return {}; } };

  /** Run one command (or a meta command). Returns { rev, summary, result }. Throws DocError on any problem; nothing is saved then. */
  function execute(dir, { command, args, actor = 'user', expectedRev, playhead } = {}) {
    if (typeof command !== 'string' || !command) throw new DocError('bad_args', 'command is required');
    if (!ACTORS.includes(actor)) throw new DocError('bad_args', `actor must be one of: ${ACTORS.join(', ')}`);
    if (args !== undefined && (args === null || typeof args !== 'object' || Array.isArray(args))) throw new DocError('bad_args', 'args must be an object');
    if (playhead !== undefined && !(Number.isInteger(playhead) && playhead >= 0)) throw new DocError('bad_args', 'playhead must be a frame number');
    const head = load(dir);
    if (expectedRev !== undefined && expectedRev !== head.rev) {
      throw new DocError('conflict', `The project is at revision ${head.rev}, not ${expectedRev}. Ask for the changes since ${expectedRev} and try again.`, 409);
    }
    if (command === 'undo') return undoRedo(dir, head, actor, 'undo');
    if (command === 'redo') return undoRedo(dir, head, actor, 'redo');

    const doc = clone(head);
    const ctx = makeCtx(dir, actor, { playhead });
    let summary, result, pushUndo = true, failedAfter = null;

    if (command === 'batch') {
      const list = args && args.commands;
      if (!Array.isArray(list) || !list.length || list.length > 100) throw new DocError('bad_args', 'commands must be a list of 1 to 100 commands');
      const sums = [], results = [];
      list.forEach((it, i) => {
        if (!it || typeof it.command !== 'string') throw new DocError('bad_args', `commands[${i}] needs a command name`);
        if (META.includes(it.command)) throw new DocError('bad_args', `commands[${i}]: ${it.command} cannot be used inside a batch`);
        try { const r = runOne(doc, it.command, it.args, ctx); sums.push(r.summary); results.push(r.result); }
        catch (e) { if (e instanceof DocError) { e.message = `commands[${i}] (${it.command}): ${e.message} Nothing was changed.`; } throw e; }
      });
      summary = sums.join('; '); result = results;
    } else if (command === 'propose') {
      const list = args && args.commands;
      if (!Array.isArray(list) || !list.length || list.length > 100) throw new DocError('bad_args', 'commands must be a list of 1 to 100 commands');
      if (doc.proposals.filter((p) => p.status === 'pending').length >= M.LIMITS.proposals) throw new DocError('limit', 'Too many pending proposals. Ask the user to accept or reject some.');
      const probe = clone(doc), pctx = makeCtx(dir, 'agent', { viaProposal: true });
      list.forEach((it, i) => {
        if (!it || !PROPOSABLE.includes(it.command)) throw new DocError('bad_args', `commands[${i}]: "${it && it.command}" cannot be proposed (allowed: ${PROPOSABLE.join(', ')})`);
        try { runOne(probe, it.command, it.args, pctx); } catch (e) { if (e instanceof DocError) e.message = `commands[${i}] (${it.command}): ${e.message}`; throw e; }
      });
      const p = { id: M.nextId(doc, 'p'), by: actor, note: M.str(args.note, 'note', 300), commands: list.map((it) => ({ command: it.command, args: it.args || {} })), status: 'pending', createdRev: doc.rev, error: '' };
      doc.proposals.push(p);
      summary = `proposed ${plural(list.length, 'change')} (${p.id})${p.note ? `: ${p.note}` : ''}`; result = { proposalId: p.id };
    } else if (command === 'accept_proposal' || command === 'reject_proposal') {
      if (actor !== 'user') throw new DocError('forbidden', 'Only the user can accept or reject proposals', 403);
      const p = doc.proposals.find((x) => x.id === (args && args.proposalId));
      if (!p) throw new DocError('not_found', `No proposal "${args && args.proposalId}"`, 404);
      if (p.status !== 'pending') throw new DocError('bad_args', `Proposal ${p.id} is already ${p.status}`);
      if (command === 'reject_proposal') { p.status = 'rejected'; summary = `rejected proposal ${p.id}`; result = {}; }
      else {
        const actx = makeCtx(dir, 'agent', { viaProposal: true, playhead });
        const sums = [];
        try { for (const it of p.commands) sums.push(runOne(doc, it.command, it.args, actx).summary); }
        catch (e) {
          if (!(e instanceof DocError)) throw e;
          // the project moved on since the proposal was made: record that, keep everything else untouched
          const stale = clone(head);
          const sp = stale.proposals.find((x) => x.id === p.id);
          sp.status = 'stale'; sp.error = clean300(e.message);
          commit(dir, stale, head, { actor: 'system', command: 'accept_proposal', args: { proposalId: p.id }, summary: `proposal ${p.id} could no longer be applied (${sp.error})`, kind: 'normal' }, { pushUndo: false });
          throw new DocError('stale', `Proposal ${p.id} no longer fits the project: ${e.message} It was marked stale.`, 409);
        }
        p.status = 'accepted';
        summary = `accepted proposal ${p.id}: ${sums.join('; ')}`; result = { applied: sums.length };
        ctx.viaProposal = true; // the user approved it, so it takes no hand-edit locks
        for (const id of actx.removed) ctx.removed.add(id);
      }
    } else {
      ({ summary, result } = runOne(doc, command, args, ctx));
    }

    applyLocks({ ...doc, rev: head.rev }, ctx); // locks record the revision about to be created
    for (const id of ctx.removed) delete doc.locks[id];
    const rev = commit(dir, doc, head, { actor, command, args: shortArgs(args), summary, kind: 'normal' }, { pushUndo });
    return { rev, summary: `${actor} ${summary}`, result: result ?? {} };
  }
  const clean300 = (s) => String(s).slice(0, 300);

  function undoRedo(dir, head, actor, which) {
    const state = readState(dir);
    const stack = which === 'undo' ? state.undo : state.redo;
    if (!stack.length) throw new DocError('nothing_to_' + which, `Nothing to ${which}`, 409);
    const top = stack[stack.length - 1];
    const e = readJournal(dir).find((x) => x.rev === top);
    if (!e) throw new DocError('gone', `The history for revision ${top} is no longer available`, 410);
    if (actor === 'agent' && e.actor !== 'agent') throw new DocError('forbidden', `The last change (${e.summary}) was made by ${e.actor === 'user' ? 'hand' : e.actor}, so the agent cannot ${which} it.`, 403);
    const target = loadSnap(dir, which === 'undo' ? e.parent : top);
    target.seq = Math.max(target.seq, head.seq); // never reuse an id
    stack.pop();
    if (which === 'undo') state.redo.push(top); else state.undo.push(top);
    // commit() reads and rewrites state itself, so write ours first and let it carry the stacks over
    writeAtomic(stateFile(dir), JSON.stringify(state));
    const rev = commit(dir, target, head, { actor, command: which, args: { of: top }, summary: `${which === 'undo' ? 'undid' : 'redid'} the change from revision ${top}: ${e.summary}`, kind: which, ref: top }, { pushUndo: false });
    return { rev, summary: `${actor} ${which === 'undo' ? 'undid' : 'redid'}: ${e.summary}`, result: { of: top } };
  }

  /** Plain-language list of what happened after revision `since`. */
  function changesSince(dir, since) {
    const doc = load(dir);
    if (!Number.isInteger(since) || since < 0) throw new DocError('bad_args', 'since must be a revision number (0 or more)');
    if (since > doc.rev) throw new DocError('bad_args', `The project is only at revision ${doc.rev}`);
    const all = readJournal(dir);
    const list = all.filter((e) => e.rev > since);
    const oldest = all.length ? all[0].rev : doc.rev + 1;
    const truncated = since + 1 < oldest && doc.rev > since;
    const changes = list.map((e) => ({ rev: e.rev, ts: e.ts, actor: e.actor, kind: e.kind || 'normal', text: `${e.actor} ${e.summary}` }));
    const lines = changes.map((c) => `r${c.rev}: ${c.text}`);
    const pend = doc.proposals.filter((p) => p.status === 'pending').length;
    const open = doc.comments.filter((c) => !c.resolved).length;
    const tail = [];
    if (pend) tail.push(`${plural(pend, 'proposal')} waiting for the user`);
    if (open) tail.push(`${plural(open, 'unresolved comment')}`);
    const head = changes.length ? `${plural(changes.length, 'change')} since revision ${since}:` : `No changes since revision ${since}.`;
    return {
      since, rev: doc.rev, changes, truncated,
      text: [head, ...lines, ...(truncated ? ['(older history was trimmed)'] : []), ...(tail.length ? [`Also: ${tail.join(', ')}.`] : [])].join('\n'),
    };
  }

  function journal(dir, limit = 50) {
    const n = Math.max(1, Math.min(500, Number(limit) || 50));
    return readJournal(dir).slice(-n);
  }
  function status(dir) { const s = readState(dir); return { canUndo: s.undo.length > 0, canRedo: s.redo.length > 0 }; }

  return { load, execute, changesSince, journal, status, fpsOf, ACTORS, META, PROPOSABLE };
};
