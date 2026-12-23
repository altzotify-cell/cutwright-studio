'use strict';
/*
 * Phase 8: Templates shelf HTTP routes.
 *   GET  /api/templates            list starter templates
 *   GET  /api/templates/get?id=... full template details + agent brief
 *   POST /api/templates/create     create a new project from a starter template
 *   POST /api/templates/apply      apply a template's brief, tracks & markers to the active project
 */
const fs = require('fs');
const path = require('path');
const { list, find } = require('./starters');

module.exports = function initTemplates(ctx) {
  const { api, sse, log, HttpError, readJson } = ctx;

  api['GET /api/templates'] = () => ({ templates: list() });

  api['GET /api/templates/get'] = (req, res, url) => {
    const id = url.searchParams.get('id') || '';
    const t = find(id);
    if (!t) throw new HttpError(404, `No template "${id}"`);
    return {
      template: {
        id: t.id, name: t.name, aspect: t.aspect, width: t.width, height: t.height, fps: t.fps,
        tagline: t.tagline, description: t.description, tags: t.tags, brief: t.brief,
        previewTimeline: t.buildTimeline(t.fps),
      },
    };
  };

  api['POST /api/templates/create'] = async (req) => {
    if (!ctx.pm || !ctx.switchProject) throw new HttpError(503, 'Project manager is not wired to templates.');
    const b = await readJson(req);
    const id = String((b && (b.templateId || b.id)) || '').trim();
    const t = find(id);
    if (!t) throw new HttpError(404, `No template "${id}"`);
    const name = String((b && b.name) || '').trim() || t.name;
    const slug = ctx.pm.createProject({
      name,
      kind: t.aspect === '9:16' ? 'portrait' : 'landscape',
      width: t.width,
      height: t.height,
      fps: t.fps,
      notes: `Starter template: ${t.name} (${t.id}). See AGENT_BRIEF.md.`,
    });
    const dir = ctx.pm.dirOf(slug);
    const pFile = path.join(dir, 'project.json');
    const pj = JSON.parse(fs.readFileSync(pFile, 'utf8'));
    pj.templateId = t.id;
    pj.timeline = t.buildTimeline(t.fps);
    fs.writeFileSync(pFile, JSON.stringify(pj, null, 2));
    fs.writeFileSync(path.join(dir, 'AGENT_BRIEF.md'), t.brief);
    log('projects', `Created "${name}" from template "${t.name}"`, 'ok');
    if (b.open !== false) await ctx.switchProject(slug);
    sse('doc', { timeline: 'main', rev: 0 });
    return { ok: true, slug, templateId: t.id, name, ...(ctx.projectsState ? ctx.projectsState() : {}) };
  };

  api['POST /api/templates/apply'] = async (req) => {
    if (!ctx.PROJECT || !ctx.doc || !ctx.doc.store) throw new HttpError(409, 'No active project.');
    const b = await readJson(req);
    const id = String((b && (b.templateId || b.id)) || '').trim();
    const t = find(id);
    if (!t) throw new HttpError(404, `No template "${id}"`);
    const tlId = (b && typeof b.timeline === 'string' && b.timeline) || 'main';
    const tlDir = ctx.doc.variants.resolve(ctx.PROJECT, tlId, HttpError);
    const actor = ctx.doc.checkAgentEdit ? ctx.doc.checkAgentEdit(req, b, tlDir) : 'user';
    const store = ctx.doc.store;
    const fps = store.fpsOf(tlDir);
    const doc = store.load(tlDir);
    const sample = t.buildTimeline(fps);

    // Non-destructive apply: add missing tracks & beat markers + write AGENT_BRIEF.md
    const cmds = [];
    for (const tr of sample.tracks) {
      const exists = doc.tracks.some((x) => x.kind === tr.kind && x.name.toLowerCase() === tr.name.toLowerCase());
      if (!exists) cmds.push({ command: 'add_track', args: { kind: tr.kind, name: tr.name } });
    }
    for (const m of sample.markers) {
      const exists = doc.markers.some((x) => x.frame === m.frame && x.label === m.label);
      if (!exists) cmds.push({ command: 'add_marker', args: { frame: m.frame, label: m.label, color: m.color } });
    }
    for (const c of sample.comments) {
      const exists = doc.comments.some((x) => x.text === c.text);
      if (!exists) cmds.push({ command: 'add_comment', args: { frame: c.frame, text: c.text } });
    }
    let rev = doc.rev;
    if (cmds.length) {
      const res = store.execute(tlDir, { command: 'batch', args: { commands: cmds }, actor });
      rev = res.rev;
    }
    fs.writeFileSync(path.join(ctx.PROJECT, 'AGENT_BRIEF.md'), t.brief);
    try {
      const pFile = path.join(ctx.PROJECT, 'project.json');
      const pj = JSON.parse(fs.readFileSync(pFile, 'utf8'));
      pj.templateId = t.id;
      fs.writeFileSync(pFile, JSON.stringify(pj, null, 2));
    } catch { /* non-fatal */ }
    sse('doc', { timeline: tlId, rev });
    sse('files', {});
    log('projects', `Applied template "${t.name}" brief and beat markers to current project`, 'ok');
    return { ok: true, templateId: t.id, appliedCommands: cmds.length, rev };
  };

  return { list, find };
};
