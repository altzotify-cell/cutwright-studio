# Cutwright Studio gameplan v1: rebuild on Pastecut, one phase per chat

> Rebuild of Cutwright Studio on top of Pastecut (build 20). Pastecut credits: [altzotify](https://github.com/altzotify-cell)

Cutwright (the old Python + Kinocut + HyperFrames + manifest engine) is retired. The new Cutwright Studio is a **local video studio** with a real timeline editor that **the user and an AI agent both use on the same project**. It can make any video Remotion can make, and edit existing footage without restrictions.

## How the user starts every chat

Attach: the **latest Cutwright zip** (first chat: the Pastecut build 20 zip), `gameplan.md`, `HANDOFF.md`. Say:

> Read gameplan.md and HANDOFF.md, then start **Phase X**.

Reference zips (attach only when the phase says so): `cutwright-studio-main` (old Cutwright, for the ports in Section 3), `RecapStudio-full-E1` (standalone Recap Studio, for the kit and voice workers).

Phase order: **0, 1, 2, 3, 4, 5, 6, 7, 8**.

---

## Rules for the assistant

1. **One phase per chat.** Finish, zip, update the handoff, stop.
2. **Read only what the phase needs.** Use `grep -n`, `sed -n`, `view_range`. Never `cat` a file over 300 lines.
3. **Install the engine once per chat** and reuse it. Never reinstall.
4. **Short replies.** Notes go in `REVIEW_NOTES.md` and `HANDOFF.md`. Final message of a phase: at most about 15 lines.
5. **Checkpoint zips.** After the Must list is half done, and at the end, zip (no `node_modules`, `venvs`, `renders/*`, `exports/*`) and `present_files`. If the user says "checkpoint", do it at once.
6. **Tiers.** Each phase has Must / Should / Could. Leftovers go to the Backlog in `HANDOFF.md`.
7. **Targeted tests only**, in one bash call (start server, run checks, kill it).
8. **Never ask the user to run commands.** Everything is a button or an agent command. If something needs the user's PC, say what to click and what to report.
9. **Do not break contracts without a migration:** `project.json`, the command API (Section 2), `voice.json`, SFX catalog ids, the render queue API.
10. **No overclaiming.** Report only: TESTED (command and result), FAILED, NOT TESTED (why). "Verified on a real install" only when it ran. Otherwise "checked in code only".
11. **Do not game a threshold.** If a check fails, fix the video or ask the user. Never move a bar so a run passes.
12. **Every button works.** In every tab a phase touches, click through every control with Playwright (`PASTECUT_BROWSER=/opt/pw-browsers/chromium-1243/chrome-linux64/chrome`, localhost) and fix or remove anything dead. If the sandbox browser blocks localhost, test the endpoints each button calls and list the buttons as "needs a click pass on Windows".
13. **Sandbox limits.** The sandbox cannot download TTS or Whisper models. Voice and transcription are "checked in code only" until the user tests them on Windows.

## The phase ritual

1. **Orient.** Read `HANDOFF.md`, then `REVIEW_NOTES.md` if present, then only this phase's section.
2. **Ask the user once**, before touching code: what was wrong, missing or slow in the last phase; anything to throw out; plus the phase's own questions. "go" means audit it yourself.
3. **Verify first.** Run the phase's "Verify first" checks on the real engine.
4. **Audit.** Build a findings list (user reports first). Show a one-screen summary only.
5. **Build.** Must, then Should.
6. **Test.** Targeted tests plus the button click-through.
7. **Close out.** Bump `BUILD` / `WEB_BUILD`. Update `HANDOFF.md`. Zip, present.

---

## Section 0. What Cutwright Studio is

- **One project, two operators.** The user works in a timeline UI. The agent works through a command API (and a CLI/MCP on top of it). Both change the same project and each sees what the other did.
- **Wide, not narrow.** Anything Remotion can render (code scenes, 3D, charts, kinetic type) plus normal editing of existing footage (trim, split, ripple, speed, reframe, overlays, transitions, captions, voice, SFX, music).
- **Templates are a small shelf**, not the product: a few starting points (movie recap, comic recap, stat explainer, short-form clip) for when the user or agent is unsure. Nothing is forced through them.
- **Lightweight.** Runs on the user's i5-8350U laptop. Remotion renders about 5.7 fps there, so long footage must not go through Remotion frame by frame (see the two-lane render).
- **Local-first.** Everything runs on the user's PC.

## Section 1. Stack decisions (final, do not reopen without a reason)

| Part | Choice | Why |
|---|---|---|
| Server and engine | **Node.js**, the Pastecut server | It already does projects, safe apply, render queue, voice, SFX, music, export. Remotion is Node. One main language. |
| Editor UI | **React + Vite** | The timeline is heavy interactive state, and Remotion's `@remotion/player` is React, so preview and UI share one language. The old Pastecut tabs may stay vanilla until rebuilt. |
| Voice and Whisper | **Python workers**, as in Pastecut and Recap Studio | The TTS and Whisper tools are Python programs. The Node server starts them and reads their output. Python is not used anywhere else. |
| Media tools | **Full ffmpeg and ffprobe** (system install, doctor-checked) | Needed for fast footage cuts, proxies, loudnorm, alpha, compositing. Pastecut's bundled-only ffmpeg lacks `afade`, `alimiter`, `qtrle`, `alphaextract`. |
| Editor code | **Built here, not forked** | Existing open-source editors bring their own data model and renderer, and several have restrictive licences. Borrow small parts only (Section 4). |

## Section 2. Architecture

### 2.1 The project document
`project.json` is the single source of truth: assets, tracks, clips, markers, comments, captions, settings, revision number. Clip types: `footage`, `image`, `audio`, `voice`, `sfx`, `music`, `caption`, `scene` (a Remotion TSX scene), `overlay` (alpha or picture-in-picture plate), `title`.

### 2.2 Commands, not direct edits
Nobody writes `project.json` directly. The UI and the agent both send commands (`add_clip`, `trim`, `split`, `move`, `delete`, `set_speed`, `set_transition`, `add_marker`, `apply_scene`, ...). The server validates, applies, bumps the revision and appends to a journal. This gives:
- **Undo/redo** from the journal.
- **Change awareness:** the agent asks "what changed since revision N?" and gets a plain list ("user trimmed clip 7 by 12 frames; user deleted the plate at 0:34").
- **Hand-edit locks:** anything the user touched is locked against agent overwrites until released.
- **Proposals:** the agent can submit commands as a *pending proposal*. They show as ghost clips; the user accepts or rejects.

### 2.3 Scene clips (the Remotion escape hatch)
A `scene` clip is a TSX file that uses the Remotion kit. Agent-written scenes go through the existing safe apply (typecheck, contract check, rollback). This keeps "anything Remotion can do" next to normal editing.

### 2.4 Two-lane render
- **Lane A (ffmpeg):** footage cuts, concat, speed, reframe, audio mix, loudnorm, burned captions. Fast.
- **Lane B (Remotion):** scene clips, overlays, animated captions. Slow, so only where needed. Overlays render with alpha.
- **Composite:** ffmpeg overlays Lane B onto Lane A and mixes audio.
- Short pieces (under about 3 minutes) can be pure Remotion with `<OffthreadVideo>`.
- Each clip renders to a cache keyed by a content hash, so one tweak re-renders one clip.
- A **review/draft render** (720p, burned beat numbers) comes from the same pipeline as the final, never a separate one.

### 2.5 Footage assets
Import runs ffprobe, makes a proxy for smooth preview, thumbnails, waveform, scene-change points, and (optionally) a Whisper transcript. Assets get stable ids (like SFX ids). The agent refers to assets by id only.

---

## Section 3. Port and drop list

**Keep from Pastecut:** server, projects, safe apply, render queue, alpha overlays, voice (5 engines), captions, pronunciation, SFX library and cues, music and ducking, Premiere/VideoPad export, loudnorm.

**Vendor from `RecapStudio-full-E1`:** Remotion kit (`Footage`, `pip`, `camera`, `layers`, `kinetic`, `charts`, `diagram`...), `CONTRACT.md` / `KIT.md` / `STYLE_GUIDE.md` layout, voice workers (`tts_worker.py`, `setup_engines.py`), SFX starter library, ffmpeg ASS caption burn-in, separate 9:16 timelines, character rig (later, optional).

**Port from old Cutwright (small, stdlib Python or rewrite in Node):** `probe`, subtitle trust gate, `transcribe`, `moments`, frame extraction, post-render QC checks, the slideshow-risk heuristic, the blueprint/storyboard/cut-list/plates/draft review-stop design (handoff W0-W5), recap prompt templates.

**Drop:** Kinocut, HyperFrames bake-off, manifest/checkpoint engine, `recap.py`, the Edge-TTS timeline pipeline, the Cline-specific wrapper plumbing (replaced by the CLI/MCP).

## Section 4. Borrow, do not fork (check licence before adding)

- `@remotion/player` for preview.
- `react-moveable` for on-canvas move/resize/rotate.
- A waveform renderer, and possibly a timeline widget. **Check each licence and Remotion's own licence terms before adding. State the result in the handoff.**
- Use OpenCut (MIT) and similar editors as **UX reference only**: snapping, zoom, shortcuts, track layout.

---

## Section 5. Verification and review (kept from the wrapper handoff)

**Four review stops** (the agent never runs past one without approval, unless the user switched to Autopilot):
1. **Cut list:** which clip goes with which line, with frames, flagged `sure` / `unsure` / `replaced`.
2. **Storyboard:** what appears and moves, transitions included.
3. **Plates:** contact sheet of all overlay plates.
4. **Draft review:** rendered rough cut with beat numbers.

Approvals store a hash of what was approved. A changed plan invalidates later approvals.

**Look-and-fix loop:** budget of 6 looks per scene (cap 10), stop early when the rubric passes. The rubric is yes/no with a reason per item: graphics sit on the picture, at least three layers, strong scale contrast, more than one kind of motion, text inside safe zone and clear of captions, footage visible, key word lands on the spoken word, no generic template look, one idea. After each fix, re-measure everything, not only what changed.

**Agent verification tools:** still at frame N, contact sheet of a range, before/after frame diff, loudness and silence readout, transcript-alignment check, black/frozen-frame check, frame-count check, A/V sync check.

**Modes:** Manual (agent only suggests), Review stops (default), Autopilot (explicit user choice, recorded).

---

## Phase 0. Fork and baseline

Files: whole Pastecut tree (list only), `HANDOFF.md`, `GUIDE.md`.
Ask the user: project folder name; keep Pastecut UI tabs as they are for now? (default yes).
Verify first: install engine, boot server, one real Remotion render, one ffmpeg/ffprobe check, doctor output.
- **Must:** new repo layout renamed to Cutwright Studio with Pastecut credit kept; old Cutwright docs and code moved into `legacy/` (not deleted); doctor requires full ffmpeg and reports it; `HANDOFF.md` and `GUIDE.md` rewritten for the new project; this gameplan copied in.
- **Should:** vendor the Recap Studio kit into `engine/` behind the existing contract check; one smoke test script.
- **Could:** remove dead Pastecut code the plan replaces.

## Phase 1. Project document, command API, journal (no UI)

Files: `projects.js`, `server.js` (routes only), new `doc/` module.
Ask the user: any editor behaviours they insist on (ripple default on or off, magnetic snapping).
- **Must:** `project.json` schema with tracks and clips; command set (Section 2.2) with validation; revision number and journal; undo/redo; "changes since revision N" endpoint in plain language; migration from existing Pastecut projects; unit tests for every command, including bad input.
- **Should:** hand-edit locks; proposals (pending commands) with accept/reject.
- **Could:** snapshots and branches.

## Phase 2. Footage assets

Files: new `media/` module, `server.js` (routes).
Ask the user: typical source footage (length, resolution, container); proxy resolution preference.
- **Must:** import by file or drag-drop; ffprobe data; proxy; thumbnails; waveform; stable asset ids; asset list endpoint; catalog text the agent can read.
- **Should:** scene-change points; Whisper transcript with word timings and the subtitle trust gate; frame-accurate frame extraction.
- **Could:** `moments` port.

## Phase 3. Timeline UI v1 (React + Vite)

Files: new `ui/` app; reference only for UX.
Ask the user: layout preference (CapCut-like or Premiere-like); must-have shortcuts.
- **Must:** player preview with scrubbing and play; multi-track timeline; drag, trim (both edges), split, delete, ripple delete, snap, zoom, move between tracks; asset bin with drag-in; inspector (position, scale, speed, volume, text); on-canvas handles; undo/redo; live sync with the journal so agent edits appear immediately; markers and comments.
- **Should:** ghost-clip display of proposals; lock indicators; keyboard shortcut set; waveform and thumbnails on clips.
- **Could:** multi-select, group, copy/paste, track mute/solo.

## Phase 4. Two-lane render from the document

Files: render code in `server.js`, new `render/` module.
Verify first: measure render fps and a cache hit on this PC's spec where possible.
- **Must:** document to ffmpeg lane plan; document to Remotion overlay and scene clips (with alpha, verified on the produced file); composite and audio mix; per-clip cache by content hash; review/draft render; render time estimate before start.
- **Should:** 9:16 as a separate timeline; burned captions via ASS.
- **Could:** Premiere and VideoPad export from the document (keep existing export working).

## Phase 5. Agent surface and verification tools

Files: new `cli/` (and MCP wrapper), agent rules file.
Ask the user: which agent runs it (Cline with DeepSeek, Claude Code, other).
- **Must:** `cutwright` CLI over the command API; read tools (project summary, asset catalog, changes since revision, still at frame N, contact sheet, QC checks); agent rules file; look-and-fix loop with budget and rubric; write protection (agent cannot overwrite hand-edit locks).
- **Should:** MCP server; per-stage tool lists so the model sees few tools at a time.
- **Could:** a cost log of looks and render seconds.

## Phase 6. Review stops, proposals, markers

- **Must:** the four stops with hash approvals (Section 5); timeline-native proposals; markers and comments the agent reads; mode switch (Manual, Review stops, Autopilot).
- **Should:** storyboard and cut-list contact sheets generated from the document; plain-language tweak then diff.
- **Could:** A/B takes via branches.

## Phase 7. Voice, SFX, music as tracks

Files: `voice.js`, `sfx.js`, `music.js`, vendored workers.
- **Must:** voice segments as clips bound to captions; SFX cues as clips; music track with ducking; loudnorm in the final mix; all three editable in the timeline.
- **Should:** pronunciation list in the UI; Recap Studio SFX starter library imported.
- **Could:** Chatterbox/Kokoro/Pocket setup button flow.

## Phase 8. Templates shelf and polish

- **Must:** four starter templates (movie recap, comic recap, stat explainer, short-form clip), each a document plus an agent brief; template picker that never blocks a blank project.
- **Should:** cross-tab polish; docs and GUIDE update.
- **Could:** character rig import.

---

## Handoff format (every phase updates `HANDOFF.md`, short, in this order)

1. Status (build number, phase done, date)
2. What changed (bullets)
3. Contracts changed or migrated
4. TESTED / FAILED / NOT TESTED
5. Needs a Windows pass (buttons, voice, Whisper)
6. Backlog
7. Next phase's first action

## Test recipe reminders

- Start the server in the background, run the checks, `kill $PID`, all in one bash call.
- Sandbox browser: Playwright with `PASTECUT_BROWSER` set; localhost may be blocked, then test endpoints.
- Remotion real-render checks use a tiny composition (about 30 frames) to stay fast.
