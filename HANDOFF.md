# HANDOFF: Cutwright Studio

> Built on **Pastecut** by [altzotify](https://github.com/altzotify-cell). Plan: `gameplan.md`. Old Pastecut handoffs: `legacy/pastecut/`.
> Start every chat with: **"Read gameplan.md and HANDOFF.md, then start Phase X."** Attach the latest Cutwright zip, `gameplan.md`, `HANDOFF.md`.

## 1. Status
- **Build 36**. **Realtime scene/overlay preview & live-sync pass done** (all Phases 0–8 + agent gaps + polish + realtime preview complete). 2026-12-23.

## 1x. What changed (Realtime scene/overlay preview & live sync, build 36)
- **Live scene & overlay video playback in `/studio/` (`render/index.js`, `ui/src/Preview.jsx`, `ui/src/store.js`, `ui/src/api.js`, `ui/src/styles.css`):** Replaced the stale Phase 3 placeholder card (`"The preview shows scenes in Phase 4."`) with real synced `<video>` playback (`ClipPlate`) for both `scene` and transparent `overlay` clips.
  - Added `/media/plates/` serving `.render-cache/` (with HTTP Range `206` seeking and path containment), `GET /api/preview/plates?timeline=&auto=1`, and `POST /api/preview/warm`.
  - Opaque `scene` clips play full cached `scn_<key>.mp4` when available, or auto-build a fast half-scale preview `prv_<key>.mp4` in a non-blocking background worker.
  - Transparent `overlay` clips auto-generate a browser-playable VP9+alpha WebM (`prv_<key>.webm`) alongside `ovl_<key>.mov` (or fast-transcode from an already-cached `.mov` without launching Remotion) so transparent overlays composite live over footage.
  - Background preview yields immediately when a full/draft timeline render or main-app render starts, cancels stale keys mid-render if source code or clip timing changes, and streams progress + ready URLs via SSE `preview-plates`.
  - `Preview.jsx` keeps the last ready video visible with a subtle `"Updating… %"` pill while a new plate builds (zero grey-box flash), syncs playhead on metadata load, holds cleanly on the last frame when extended past scene duration, and shows a live transport indicator.
- **Live `src/` file watcher (`server.js`):** Added debounced recursive `fs.watch` on `projects/<slug>/src/` (re-attached on `switchProject`, closed on shutdown, ignoring `registry.generated.ts`). Any external or agent edit to `.tsx`/`.ts`/`.css`/`.json` immediately updates `src/registry.generated.ts`, emits SSE `files`, and triggers live preview plate refresh — no manual "Restart preview" or page reload required.
- **Instant Review SSE & reconnect recovery (`doc/index.js`, `ui/src/Inspector.jsx`, `ui/src/App.jsx`, `ui/src/store.js`, `web/app.js`):** Review `submit`, `approve`, `mode`, and `tweak` now broadcast SSE `review` immediately (removing 3s polling lag). Added a clickable `⏳ Review: <stop> waiting` toolbar pill in `/studio/` that jumps straight to Notes. Enabled scene selector for `overlay` clips in Inspector. Both `/studio/` and the main app auto-reload full state on SSE reconnect after a server restart.
- **Contracts:** Backward-compatible additions only (`GET /api/preview/plates`, `POST /api/preview/warm`, `/media/plates/*`, SSE events `preview-plates` and `review`). `project.json`, commands, `voice.json`, SFX ids, and render queue API unchanged.
- **TESTED (Windows, Node v24.18.0, Python 3.11.9, FFmpeg 7.1):** `npm run build:ui` (Vite built cleanly), `npm run test:all` — **10/10 core suites passed (0 failed)**: `test:doc` (57/57), `test:review` (all passed), `test:relpath` (OK), `test:footage` (31/31), `test:audio` (7/7), `test:templates` (4/4), `test:fixup` (8/8), `test:polish` (7/7), `test:preview` (6/6 — plates API, Range `206`, full-plate upgrade, traversal block, RGBA MOV → VP9+alpha WebM background transcode + SSE, live `fs.watch` registry + key invalidation, instant `review` SSE), `test:api` (333 calls across 46 GET + 94 POST routes, PASS).
- **NOT TESTED:** 8 optional suites skipped by `test:all` because `engine/node_modules` (Remotion) and Playwright are not installed in this working copy (`smoke`, `test:flow`, `test:kit-render`, `test:ui`, `test:editor`, `test:studio`, `test:render`, `test:agent`); live cold-cache Remotion render inside `makePreviewPlate` (FFmpeg/overlay transcode path + serving/SSE/watcher paths were tested live; Remotion invocation mirrors existing `makeRemotion`).

## 1w. What changed (Agent-friendliness & reliability polish, build 35)
- **Command parameter schemas (`doc/schemas.js`, `doc/index.js`, `doc/COMMANDS.md`):** `GET /api/doc/commands` now returns full `schemas`, `props` ranges, and `trackAccepts` alongside `commands`/`actors`/`proposable` (plus optional `?command=<name>`). CLI `commands [name]` and MCP `commands` print parameter names, types, ranges, and examples so agents never guess `do`/`batch` args.
- **MCP default stage & Phase 7/8 coverage (`cli/mcp.js`, `cli/cutwright.js`, `cli/client.js`):** Default `CUTWRIGHT_STAGE` changed from `edit` to `all` (narrow stages `plan|edit|review|render` remain opt-in via env or `stage` tool). Added full CLI + MCP tools for **projects** (`projects`, `create_project`, `switch_project`), **templates** (`templates`, `template_get`, `create_from_template`, `apply_template`), **SFX** (`sfx_list`, `sfx_starter`, `sfx_add_clip`, `sfx_sync_timeline`), **music** (`music_list`, `music_add_clip`), and **voice/pronunciation** (`voice_status`, `voice_sync_timeline`, `pronunciation_get`, `pronunciation_set`).
- **Project pinning (`server.js`, `cli/client.js`, `cli/mcp.js`, `cli/cutwright.js`):** Server emits `X-Cutwright-Active-Project` and checks optional `x-cutwright-project` / `?project=` on project-scoped routes, returning `409 project_changed` if the user switched projects in the UI. MCP auto-pins on first response and resyncs via `summary` or `switch_project`; CLI supports `--project <slug>` / `CUTWRIGHT_PROJECT`.
- **Agent actor & manual-mode guardrails on audio/template helpers:** `doc/index.js` exposes `checkAgentEdit`; `sfx.js`, `music.js`, `voice.js`, and `templates/index.js` now respect `x-cutwright-actor: agent` and `manual` mode so agent-placed clips aren't falsely user-locked and `manual` mode cannot be bypassed.
- **Windows-safe atomic writes (`doc/atomic.js`):** Shared `writeAtomic` using unique per-write temp filenames (`pid.ts.seq.tmp`) + brief Windows `EPERM`/`EBUSY` rename retry, wired into `doc/store.js`, `doc/variants.js`, `doc/review.js`, `footage/index.js`, `agent/index.js`, `music.js`, and `sfx.js`.
- **Dual-render mutual exclusion (`server.js`):** `POST /api/render`, `POST /api/render-test-overlay`, and `busyReason()` now check `ctx.timelineRender.status().state === 'running'` so the legacy Render tab and project switching cannot collide with an active timeline render.
- **Role routing in `AGENTS.md` + cross-platform tests:** `AGENTS.md` now routes video-editing agents cleanly to `AGENT_RULES.md` (Part 1) while keeping repo-dev rules in Part 2. Rewrote `tools/api_sweep.js` to use cross-platform `fs.cpSync` + `taskkill` (passes on Windows!), added `tools/run_all_tests.js` for `npm run test:all`, and added `npm run test:polish` (`tools/agent_polish_test.js`).
- **Contracts:** Backward-compatible additions only (`schemas`/`props`/`trackAccepts` on `GET /api/doc/commands`; optional `x-cutwright-project` header + `X-Cutwright-Active-Project` response header + `409 project_changed`). `project.json`, commands, `voice.json`, SFX ids, render queue API unchanged.
- **TESTED (Windows, Node v24.18.0, Python 3.11.9, FFmpeg 7.1):** `npm run test:all` — **9/9 core suites passed (0 failed)**: `test:doc` (57/57), `test:review` (all passed), `test:relpath` (OK), `test:footage` (31/31), `test:audio` (7/7), `test:templates` (4/4), `test:fixup` (8/8), `test:polish` (7/7), `test:api` (329 calls across 45 GET + 93 POST routes, PASS).
- **NOT TESTED:** 8 optional suites skipped by `test:all` because `engine/node_modules` (Remotion) and Playwright are not installed in this working copy (`smoke`, `test:flow`, `test:kit-render`, `test:ui`, `test:editor`, `test:studio`, `test:render`, `test:agent`).

## 1v. What changed (Fix-up pass: agent gaps, build 34)
- **A1 (`review submit` args):** Verified already fixed (`cli/cutwright.js` uses parsed `pos[2]`/`pos[3]`, tested with `--timeline main` before positional args).
- **A2 (Plate cache warming — breaks catch-22):** Added `POST /api/timeline-render/warm-plates` (`render/index.js`), CLI `warm-plates [--wait]`, MCP `warm_plates`, and `stop=plates` in `GET /api/agent/stopsheet` (`agent/stopsheet.js`). Pre-renders uncached Lane B (`scene`/`overlay`) clips into `.render-cache/` (with alpha verification) once `cutlist` is approved, without producing a draft video (`RV.blockWarmPlates`).
- **A3 (Approval hashes in `doc/review.js`):** Scene source resolution (`resolveSceneFile`, `collectSceneSources`) now matches composition `id` even when filename differs, recursively hashes local project imports under `src/`, and uses a `MISSING:<scene>` sentinel instead of `''`. `MEDIA` now includes `sfx` and `music`, and `cutlist` hashes `volume` and audio props (`duck`, `duckTo`, `fadeIn`, `fadeOut`).
- **A4 (Review gate gaps):** `RV.blockCommands(st, list, doc)` now blocks `set_clip`, `move`, `trim`, `split`, `delete`, `ripple_delete`, `set_speed` on existing `scene`/`overlay`/`title` clips (and `remove_track` containing them) before `cutlist` approval. `POST /api/apply` also blocks agent writes in `manual` mode or before `cutlist` approval. `POST /api/assets/import` and `POST /api/timelines/create|delete` respect `x-cutwright-actor: agent` and `manual` mode.
- **A5 (Contact sheet timeout root cause):** `GET /api/agent/sheet` and `GET /api/agent/stopsheet` previously rendered uncached 1080p scenes at full res just to scale tiles to 320px wide. Added `{ thumb: true }` mode in `render/index.js` (`warmStills` + `stillAt`) using a separate `.render-cache/thumb_<key>.<ext>` at `--scale=0.35 --crf=28 --x264-preset=ultrafast` (~8× fewer pixels, without polluting full-res `scn_`/`ovl_` cache), plus `--x264-preset=veryfast` on full Lane B renders.
- **A6 (`batch --rev`):** Added `--rev` in `cli/cutwright.js` `batch` and `expectedRev` in `cli/mcp.js` `batch`.
- **B1–B3 (CLI & MCP additions):** Added footage `import [--copy] [--wait]`, `asset <id>`, `transcribe [--whisper] [--subtitles] [--wait]`, `transcript <id>`; `apply-scene` / `apply_scene` (safe-apply + optional timeline placement); and `timelines` / `timeline create` / MCP `switch_timeline` (with `setTimeline` in `cli/client.js` and async stdin drain fix in `cli/mcp.js`).
- **C (Guardrail documentation):** Kept `x-cutwright-actor: agent` as an operational guardrail (no breaking session token) and documented this limit explicitly in `AGENT_RULES.md`.
- **TESTED (Windows, Node v24.18.0, Python 3.11.9, FFmpeg 7.1):**
  - `npm run test:fixup` (`tools/fixup_agent_gaps_test.js`, **8/8 passed**): A1–A4, A6, B1–B3, plus full scripted CLI+MCP end-to-end flow (import MP4 → SRT transcript → `batch --rev` cut → review gates → cutlist approval → `warm-plates` + `review sheet plates` → timelines create/switch → storyboard & plates approvals → draft render → QC `0 failed`).
  - `npm run test:review` (all passed), `npm run test:doc` (57/57), `npm run test:footage` (31/31), `npm run test:audio` (7/7), `npm run test:templates` (4/4), `npm run test:relpath` (OK).
- **NOT TESTED:** `test:api` (uses POSIX `cp -a` on Linux), `test:agent` / `test:render` / `test:editor` / `test:studio` (require Remotion `engine/node_modules` and Playwright Chromium, not installed in this working copy); live Remotion cold-cache timing of `{ thumb: true }` on `GET /api/agent/sheet` (code-verified, needs Remotion engine installed to benchmark).

## 1u. What changed (Phase 8, build 33)
- **Four starter templates (`templates/starters.js`, `templates/index.js`):** **Movie Recap** (16:9), **Comic / Manga Recap** (16:9), **Stat Explainer** (16:9), and **Short-Form Clip** (9:16). Each produces a schema-repaired timeline document (tracks, starter title/scene/caption structure, beat markers, guidance comment) plus a full `AGENT_BRIEF.md`.
- **Template API & Agent integration:** `GET /api/templates`, `GET /api/templates/get?id=`, `POST /api/templates/create` (creates project with timeline + `AGENT_BRIEF.md`), and `POST /api/templates/apply` (non-destructively adds tracks, beat markers, and `AGENT_BRIEF.md` to an existing project). `agent/index.js` and `agent/summary.js` surface `templateId` and `AGENT_BRIEF.md` automatically in `GET /api/agent/summary` / `cutwright summary`. Blank project creation (`POST /api/projects/create`) is never blocked.
- **Non-blocking Templates picker & Guide polish:** Added `📋 Templates` button in [App.jsx](file:///c:/Users/user/Downloads/cutwright/cutwright-studio/ui/src/App.jsx) opening [TemplatesDialog.jsx](file:///c:/Users/user/Downloads/cutwright/cutwright-studio/ui/src/TemplatesDialog.jsx) (with "Create from template", "Apply to current project", and "New blank project"). Updated in-editor [Guide.jsx](file:///c:/Users/user/Downloads/cutwright/cutwright-studio/ui/src/Guide.jsx) and rewrote root [GUIDE.md](file:///c:/Users/user/Downloads/cutwright/cutwright-studio/GUIDE.md) for the complete Phases 0–8 studio. Added `templates/index.js` to `tools/api_sweep.js`.
- **Contracts:** Optional `templateId` field on `project.json` and `AGENT_BRIEF.md` file in project folder; old projects load unchanged. New routes under `/api/templates*`.
- **TESTED (Windows, Node v24.18.0, Python 3.11.9, FFmpeg 7.1):** `npm run test:templates` (4/4), `npm run test:audio` (7/7), `npm run test:doc` (57/57), `npm run test:review` (all passed), `npm run test:relpath` (OK), `cd ui && npm run build` (Vite clean).
- **NOT TESTED:** Character rig import (Could tier — deferred to backlog); Playwright UI click-through; Remotion-dependent suites (`test:render`, `test:agent`).
- **Windows pass:** Open `/studio/` > click **📋 Templates** in toolbar, inspect all 4 briefs, test "Create from template" and "New blank project", open **? Guide**.

## 1t. What changed (Phase 7, build 32)
- **Voice segments as clips bound to captions:** `doc/model.js` & `doc/commands.js` gained optional `bindId` on clips (backward-compatible) and `$prev` batch binding. Moving, trimming, splitting (proportional word split), or deleting a `voice` clip automatically updates its bound `caption` clip (and undoes together). New `POST /api/voice/sync-timeline` places ready voice segments onto a `Voice` track + bound captions onto `Captions`.
- **SFX cues as clips & starter library:** New `POST /api/sfx/add-clip` and `POST /api/sfx/sync-timeline` place catalog SFX sounds onto an `SFX` audio track. `POST /api/sfx/starter` populates 12 CC0 starter sounds into `library/sfx/` (tested & ready).
- **Music track with ducking:** New `POST /api/music/add-clip` places music tracks onto a `Music` track with `props: { duck, duckTo, fadeIn, fadeOut }` (`PROP_RANGES` extended in `doc/model.js`). `render/plan.js` merges voice intervals (`mergeIntervals`) and builds a smooth ffmpeg volume ramp (`duckExpr`, 0.15s attack / 0.35s release) applied in `render/index.js` `buildComposite` alongside `afade` fades.
- **Loudnorm in final mix:** Final renders (`!plan.draft` with audio) run `loudnorm=I=-16:TP=-1.5:LRA=11,aresample=48000` before `alimiter=limit=0.97` in `render/index.js`; draft renders skip loudnorm to stay fast.
- **Timeline UI (`ui/src/`):** New docked **Audio** panel (`AudioPanel.jsx`) with Voice (sync to timeline, **Pronunciation list** editor for Project & Global dicts, **Voice engines setup** for Edge/Kokoro/Pocket/Chatterbox/Whisper), SFX (filter, preview, Starter SFX button, add at playhead), and Music (preview, add with ducking). `Inspector.jsx` gained ducking, fade in/out, and voice-caption binding controls. `Preview.jsx` plays unmanaged voice/SFX/music assets via `/media/audio/`, `/media/sfx/`, `/media/music/` URLs (resolved in `footage/index.js`) with live ducking under active voice clips. `Timeline.jsx` shows `🔗` binding and `⬇` ducking badges. `agent/summary.js` reports bindings, ducking, and fades.
- **Contracts:** `project.json` clips gained optional `bindId` and audio props (`duck`, `duckTo`, `fadeIn`, `fadeOut`); old documents load unchanged. New routes: `POST /api/voice/sync-timeline`, `POST /api/sfx/add-clip`, `POST /api/sfx/sync-timeline`, `POST /api/music/add-clip`. `voice.json`, SFX catalog ids, render queue API unchanged.
- **TESTED (Windows, Node v24.18.0, Python 3.11.9, FFmpeg 7.1):** `npm run test:audio` (7/7: voice-caption binding move/trim/split/delete/undo, audio props validation, plan/duckExpr/loudnorm, starter SFX 12 sounds + add-clip + `/media/sfx/` URL, pronunciation round-trip, `sync-timeline` + `/media/audio/` URL, real FFmpeg render verifying -14.0 dB ducking during voice and -15.8 LUFS final loudnorm), `npm run test:doc` (57/57), `npm run test:review` (all passed), `npm run test:relpath` (OK), `npm run build:ui` (Vite built cleanly).
- **NOT TESTED:** Live TTS model downloads / Whisper / Chatterbox / Kokoro / Pocket installs (checked in code & API wiring only; needs user click in Audio > Voice > Install selected engines on PC); browser click-through of Audio panel tabs (Playwright not run this pass); `test:agent`/`test:render`/`test:api` (Remotion engine not installed in this working copy).
- **Windows pass:** Open `/studio/` > Audio tab: click **Starter SFX**, preview & add an SFX clip; add a pronunciation entry and save; sync voice segments if generated; add a music clip and inspect ducking/fade controls in Inspector; run a Final render to verify loudness.

## 1s. What changed (build 31)
- Cut list and storyboard sheets from the timeline: `GET /api/agent/stopsheet?stop=&page=` (`agent/stopsheet.js`), CLI `review sheet`, MCP `stop_sheet`, buttons in Notes > Review stops.
- Change requests: "Ask for a change" box (route `POST /api/doc/review/tweak`, user only; stored as a comment plus its revision). `GET /api/agent/tweak?id=`, CLI `tweak`, MCP `tweak_diff` give plain-language changes and before/after pictures. An outdated approval now lists what changed since.
- Stills: when several frames fall in one uncached scene, it is rendered once (`warmStills`). 12-frame sheet of the Hello scene on 1 core: 100 s before, 47 s now, 4 s repeated.
- Fixed: CLI `review submit` read the wrong arguments when a flag came first; CLI help used track `V1` (ids are `t1`); comment rows in Notes took the context menu's CSS class and floated out of the panel.
- Contracts: new routes above; `review.json` gained `tweaks` and `approvedRev` (old files load). `project.json`, commands, render queue unchanged.
- TESTED (Linux, real Remotion/ffmpeg/Chromium): `test:review`, `test:doc` 57, `test:agent` 70, `test:render`, `test:editor`, `test:studio`; Chromium clicks of storyboard show/hide, Ask, What changed.
- FAILED: `test:api`, 1 problem: `GET /api/agent/sheet` still exceeds the sweep's 20 s wait on a cold cache (answers 200 after 47 s). Limit left as is; user to decide on a longer wait for that route.
- NOT TESTED: cut list pictures clicked in the UI (endpoint tested, same component as storyboard); paging buttons (more than 24 rows); footage/relpath/smoke/flow suites; Windows.
- Not built: sure/unsure/replaced flags on the cut list and script lines (the document has no field for them); A/B takes (Could).
- Windows pass: Notes tab > Show cut list / Show storyboard, type a request, let the agent act, then What changed.

## 1r. What changed (Phase 6)
- `doc/review.js`: four stops, approvals hashed per stop (`<timeline>/.agent/review.json`); a change outdates that approval and later ones. Modes manual / review (default) / autopilot.
- Server gates (agent header only): manual = propose/comment/marker only, no renders; review = no titles/scenes/overlays/transitions before cut list, draft needs 3 stops, final needs 4.
- Contracts: new routes `GET /api/doc/review`, `POST /api/doc/review/submit|approve|mode` (approve and mode user only). CLI `review`, MCP `review_status`/`review_submit`. UI: Notes tab > Review stops. `test:agent` now sets autopilot first.
- TESTED: `test:review`, `test:doc` 57, `test:agent` all passed; live curl of gates; Chromium click of Approve and mode.
- FAILED: `test:api` 1 problem, `GET /api/agent/sheet` timed out (first run with the engine installed; likely slow scene stills, not confirmed).
- NOT TESTED: render/editor/studio/footage suites, Windows.
- Limits: the agent can still edit scene `.tsx` files directly (outdates plates, not blocked); raw HTTP without the agent header counts as the user; no storyboard/cut-list contact sheets yet.

## 1p. What changed (Phase 5)
- `cutwright` CLI (`cli/cutwright.js`; `cutwright.cmd` on Windows, `./cutwright` elsewhere; `npm` bin too). Read: `summary`, `assets`, `changes <rev>`, `commands`, `still <frame> [--tag]`, `sheet`, `diff <tagA> <tagB>`, `qc`, `render-plan`, `cost`. Edit (always as the agent): `do`, `batch`, `propose`, `undo`, `redo`. `render [--final] [--wait]`, `render-status`. Loop: `rubric`, `looks start|record|extend|status`. `help`, `rules`.
- **Write protection**: the CLI/MCP send header `x-cutwright-actor: agent`; `doc/index.js` `actorOf()` makes that header win over a body `actor`, so an agent cannot pose as the user to get past hand-edit locks. Locks, `unlock`/`accept_proposal` (user only) and conflicts (`--rev`) already existed in the store; now tested through the CLI. A bare HTTP call with no header still defaults to `user` (the editor's own behaviour).
- `agent/` module (routes in `agent/index.js`, header comment lists them): plain-text summary (`summary.js`), still at frame N, contact sheet, before/after diff, QC (`qc.js`), look-and-fix loop with budget (6, cap 10) and rubric (`rubric.js`, nine yes/no items from the gameplan), cost log. Files under `projects/<slug>/.agent/`, served at `/media/agent/`.
- **Still at frame N** (`render/index.js` `stillAt`): each layer is cut down to the one frame it shows (cached render file if present, else straight from the source, else a Remotion `still` for scenes/overlays), then the same `buildComposite` runs over a window no longer than one transition, so transforms, opacity and transitions match the real render. Draft size, no audio. `buildComposite` got an `opts.stillFrame` branch; the full render path is unchanged.
- **Look protection**: a look is refused unless a still of that frame at the current revision was taken after the previous look; all nine items need yes/no plus a reason; a 7th look needs `extend` with a reason; the cap of 10 holds; a passed scene accepts no more looks.
- **QC** reports (never gates): frame count and size (fail on mismatch), A/V sync, black stretches where a clip should show, frozen picture under moving clips, silence under clips with sound, integrated loudness and true peak. Loudness is still not normalised (Backlog).
- **MCP server** `cli/mcp.js` (stdio, no dependencies): same tools; stages `plan` / `edit` / `review` / `render` / `all` via the `stage` tool (sends `tools/list_changed`) or env `CUTWRIGHT_STAGE`. `still`, `sheet`, `diff` return the image to the model.
- `AGENT_RULES.md` (root): the agent rules and host setup; copy to `CLAUDE.md` / `AGENTS.md` if the host wants that name.
- `render/index.js`: failed processes now report the error lines instead of the last three lines of a stack trace (found by `api_sweep`).
- `api_sweep` now scans `agent/index.js`.

### Contracts changed
- New: header `x-cutwright-actor`, routes `/api/agent/*`, `ctx.timelineRender` gained `stillAt`, `outDir`, `outName`, `status`. Unchanged: `project.json`, commands, `voice.json`, SFX ids, render queue API.

### TESTED / FAILED / NOT TESTED (Phase 5)
- TESTED (sandbox, Linux, real Remotion 4.0.547 + Chromium + ffmpeg 6.1): `npm run test:agent` (63 checks). CLI read/edit; locked clip refused, forged body actor overridden, `unlock` refused, proposals, stale `--rev` conflict; stills of footage, image, speed-2 footage, scene (Remotion still), alpha overlay (pixel checks), title text, fade transition (first frame faded, later frame visible); stills compared with the same frames of a real draft render by SSIM (0.95 to 0.999; the 0.95 one is frame 40, where the render has burned beat numbers the still does not); contact sheet; diff (box checked against the move); QC on a good render (all pass) and on a deliberately bad file (frame count fails, black and silence warn); the whole look budget (6, extend, cap 10, fresh-still rule, missing items, empty reason, pass then stop); MCP (stages, hidden tool message, image result, locked refusal).
- Regression: `test:doc` 57, `test:relpath`, `test:footage` 31, `test:api` (clean), `test:render` (46 pass), `test:editor` and `test:studio` (no failures).
- NOT TESTED: transcript-alignment check (not built, see Backlog); a real agent host driving the CLI/MCP (Cline, Claude Code): only scripted calls; Windows (CLI quoting of JSON in PowerShell is documented in the error message, `@file.json` works too; Remotion browser download on first scene still); clips over 3 minutes; QC thresholds (black 0.5 s, frozen 2 s, silence 1 s at -50 dB) were chosen by me, not measured against real footage.
- FAILED: nothing open. `smoke.js` and `test:flow` not run (need the engine in their own harness; unchanged code).

## 1q. Needs a Windows pass (Phase 5)
Run `cutwright summary` in a terminal in the Studio folder while Studio is open; `cutwright still 30` (the first scene still may download Remotion's browser); then connect your agent (rules: `AGENT_RULES.md`; MCP: `claude mcp add cutwright -- node <path>\cli\mcp.js` or the host's equivalent). Tell me which agent you use and where it stumbles.

## 1b. Build 28: fixes from the Windows diagnostic (all done, all tested)
- **Render bug**: asset paths stored relative to the project (`.assets/<id>/source.mp4`) are now resolved against the project dir everywhere. One helper, `render/paths.js` `resolveAssetPath(dir, p)`; used by `render/index.js` (`resolveAssetFor`) and `render/export_doc.js` (the Premiere/VideoPad export had the same bug). **Rule: never `fs.existsSync(asset.path)` directly.** Missing-file errors now say "import again" (managed `.assets` copy) or "relink" (linked file moved) instead of pointing at a tab that does not exist. Test: `tools/relpath_test.js`.
- **Auto-relink**: `footage/index.js` `autoRelink()` runs when assets are listed; looks in the project-relative path, `.assets/<id>/source.*`, the old folder, `media/`, `public/`, project root; accepts only a file of the imported size; fixes the registry and the timeline asset. Throttled to once per 15 s per asset. UI: right-click a Media card > Relink, and a 🔗 button on cards whose file is still missing. Test: `footage_test.js`.
- **Live sync**: `ui/src/store.js` now listens to the `project` SSE event (project switch / name / size / fps: full reload of project, timelines, doc, assets, scenes) and `files` (scenes list + assets, debounced). New `S.scenes`; the Inspector has a Scene dropdown for scene clips.
- **Snapping and overlap**: `ui/src/snap.js` (pure). Clips snap to clip edges, markers, playhead (zoom-aware range, a yellow guide line is drawn, Alt = free move). Dropping over another clip never refuses: slides to the nearest free gap if close, else a free track of the same kind, else makes a new track (hint shown while dragging). **Shift on drop = insert** (later clips on the track ripple right). Trims snap too. Bin drops snap.
- **Right-click menus** (`ContextMenu.jsx`, one component, state in `S.menu`): clip (Split, Cut/Copy/Paste/Duplicate, Delete, Delete + close gap, Speed submenu, Lock/Unlock, playhead to start), empty lane (Paste here, Add title/caption, marker, mute, add track), ruler (marker, zoom to fit), Media card (Add at playhead / at end, Relink). The browser menu is suppressed except in text fields. Keys: Ctrl+C/X/V/D, F1 or ? for the guide.
- **Dockable panels**: `Dock.jsx` on `dockview-react` (MIT). Media, Preview, Inspector, Notes, Timeline are tabs that can be dragged, split, resized, floated (Shift+drag a tab, or Panels > float), closed and restored from the **Panels** menu; layout saved in localStorage `cw.layout.v2`; Reset layout there too.
- **In-editor Guide**: `Guide.jsx`, "? Guide" button, F1 / ?.
- **Branding**: new `web/logo.png` and `pastecut.ico` (clapperboard with an AI sparkle and agent node network), an `AGENT` pill in the /studio/ header.
- Tests: `npm run test:studio` (new, `tools/studio_features_test.py`, 26 checks), `test:editor` (updated for dock tabs), `test:relpath`.
- **Dropped-asset note**: because dockview lets drop events through, `Timeline.jsx` `onLaneDrop` validates track kind itself. Keep that check.

### Backport to original Pastecut (when ready)
The editor is self-contained, so it is a copy plus four server pieces. Copy: `ui/` (then `npm i && npm run build` in `ui/`), `doc/`, `footage/`, `render/` (incl. `paths.js`), and the route wiring in `server.js` (`/studio/` static mount from `ui/dist`, `/api/doc*`, `/api/assets*`, `/api/timeline*`, `/media/assets/`), plus the `project` / `files` / `doc` / `assets` / `timelines` SSE events. Pastecut needs `ctx.PROJECT`, `ctx.sse`, `ctx.mediaDirs`, `ctx.projectHooks`. Drop the agent-only bits: the `AGENT` pill (`App.jsx`, `.agent-tag`), proposals/Notes tab and locks UI if you want a purely manual editor, and use the original logo (`web/logo.png`).

## 1a. What changed (Phase 4)
- `render/plan.js` (pure planner), `render/index.js` (executor, cache, API), `render/export_doc.js` (Premiere/VideoPad export), `doc/variants.js` (extra timelines). Details: `doc/RENDER.md`.
- Doc API: every `/api/doc*` route accepts `?timeline=<id>`; new `GET /api/timelines`, `POST /api/timelines/create|delete`. New clip props `cover`, `focusX`. `exports.js` now exposes `module.exports.lib`.
- Editor: Render dialog, timeline switcher, 9:16 button, Fill-the-frame control, transitions drawn in the preview.
- Tests: `npm run test:render` (`tools/render_test.py`: real Remotion + ffmpeg + Chromium; render, alpha, cache, transitions, 9:16, export) and `npm run test:editor` (browser). `api_sweep` scans `render/*` and found one real bug (junk id on the delete route), fixed.

### TESTED / FAILED / NOT TESTED (Phase 4)
- TESTED (sandbox, Linux, Remotion 4.0.547 + Chromium + ffmpeg, pixel checks on the output): footage, image, speed-2 clip, scene, alpha overlay, title, audio; exact size/frame count; cache (move/scale/rotate = 0 re-renders, trim = 1, scene edit = that scene); draft 720p with beat numbers; wipe, zoom, slide, fade; 9:16 version (1080x1920, footage fills the frame, overlay fitted, own undo, main untouched); export XML (well-formed, track/clip counts, positions, Time Remap 200% on the speed clip, file paths), VPJ (self-check passes), SRT.
- NOT TESTED: opening the exported files in real Premiere Pro or VideoPad (Time Remap, Basic Motion and Opacity effect names/values follow the FCP7 xmeml spec from memory; centre-point units are the likeliest to be off); Windows (ASS font lookup, paths); clips over 3 minutes; 4K; cancel in the middle of a Remotion render.
- FAILED: nothing open. `smoke.js` still fails the same 3 checks as build 24 where the engine is not installed.

## 1c. Needs a Windows pass
Editor > 🎬 Render: Draft then Final on real footage (numbers visible, audio, titles); a scene and an overlay from your own compositions; make a 9:16 version and render it; Export project files and open the .xml in Premiere and the .vpj in VideoPad. Report anything off: especially clip positions/speed in Premiere.

## 1b. What changed (Phase 3)
- New `ui/` (React 19 + Vite, `react-moveable` MIT for the on-canvas handles). Built output `ui/dist/` is in the zip and served at `/studio/`. Details and shortcuts: `doc/UI.md`.
- Preview is plain HTML `<video>`/`<audio>` on the proxies, not `@remotion/player`: the player needs compiled scenes (Phase 4) and its licence needs a check for company use. Scene/overlay clips show a placeholder until Phase 4.
- `footage/`: `audio.m4a` preview copy for audio-only assets, route `POST /api/assets/audio-preview`, `audio` field in asset JSON. `server.js`: `/studio/` static route, `.m4a` MIME. `web/index.html`: "Editor" link.
- Test: `npm run test:editor` (`tools/editor_test.py`, 19 checks in real Chromium against a scratch server with generated media). Added to `test:all`.

## 2. What changed (Phase 2, no UI)
- New `footage/` module (named `footage`, not `media`, because `media.js` already exists and `require('./media')` would pick the file): `index.js` (registry, import, queue, routes, catalog), `analyze.js` (ffprobe, proxy + thumbnails in one decode pass, waveform, scene changes, frame extraction), `subs.js` (subtitle parsing and the trust gate, ported to JS from the old `subs.py`), `transcribe_worker.py` (faster-whisper), `ASSETS.md` (API reference for an agent).
- Library lives in `projects/<slug>/.assets/` (`index.json` + one folder per asset). Stable ids `vid_N`, `aud_N`, `img_N`, never reused. Same file imported twice gives the same asset (content fingerprint: size + first and last MB).
- Import by full path (referenced in place, or `copy: true`) or by upload (raw body, for drag-drop later). Import registers the asset through the command API, so it is journaled and undoable.
- Background queue, one job at a time: proxy + thumbnails, waveform, scene changes, subtitle search. Interrupted jobs resume after a restart. A failing step never blocks the others.
- Whisper is queued behind everything else. Whisper and subtitle files are run through one trust gate; failures are stored but flagged NOT TRUSTED everywhere (catalog, transcript endpoint).
- Document: `register_asset` accepts `info`, new `update_asset`, `remove_asset` (refused while clips use the asset). Asset `info` survives load/repair.
- 15 routes under `/api/assets` (see `footage/ASSETS.md`), SSE event `assets`, media served from `/media/assets/<id>/...` (range requests work, so the proxy can be scrubbed).
- Catalog text for the agent: `GET /api/assets/catalog`.

## 3. Contracts changed or migrated
- Timeline asset entries may carry `info {fps,width,height,seconds,hasAudio,hasVideo}`. Old documents load unchanged.
- New command names: `update_asset`, `remove_asset`. Existing commands unchanged.
- `ctx.doc` is now set in `server.js` (the footage module needs the document store).
- Unchanged: render queue, `voice.json`, SFX ids, composition `meta`.

## 4. TESTED / FAILED / NOT TESTED
Run on Linux, Node 22, ffmpeg 6.1.1. No Remotion engine installed in the sandbox.

TESTED, all passing:
- `npm run test:footage` (new, 30), on real ffmpeg-generated media: import (path and upload), probe values, proxy not upscaled, 6 thumbnails for 6 s, waveform silent-then-tone, 2 scene cuts found at 2 s and 4 s, sidecar srt becomes a trusted transcript, duplicate import, audio and image import, non-media / missing / relative / wrong-extension / directory refused with nothing left behind, frame extraction (colour checked: frame 75 is blue), cache reuse, range errors, catalog text, remove refused while in use, register again, purge safety (original never deleted), ids never reused, moved source reported missing, relink refuses a different file, upload copy + content de-duplication + cleanup of broken uploads, restart recovery, SSE and journal. Gate: good srt passes, cues past end, out-of-order, zero-length, mojibake, wrong language (with `expect: english`), Whisper confidence warnings, vtt/ass/cp1252 parsing.
- Whisper path with a **stand-in worker script** (good result trusted with word timings, bad result flagged NOT TRUSTED, missing install gives a plain error, subtitle file the user points at).
- `npm run test:doc` now 57 (asset info, update_asset, remove_asset incl. undo).
- Live server over HTTP: import, background processing, catalog, proxy range request (206), thumbnail, waveform, path-traversal attempt (404), upload.
- `test:api` route sweep includes the new routes: "every route answers cleanly; guards hold".

FAILED in the sandbox, not caused by this phase: `npm test` smoke (8 checks) and `test:flow` stop at "engine is not installed" (no `react`/`remotion` modules here). They need the engine on your PC or a machine with `npm install` done. Phase 1 ran them in a prepared environment.

NOT TESTED:
- **Real Whisper** (`faster-whisper` is not installed here, the model needs a download). Only the Node side and the worker's error path are exercised. First real run on your PC is the test.
- Windows runtime of the new code (paths with spaces and drive letters are handled with `path`, checked in code only).
- Large files: no 2-hour file was processed. Proxy + thumbnails decode the whole file once, so expect it to take a good fraction of the file's length on an i5-8350U.
- HDR sources, rotated phone clips and variable frame rate are handled in code (rotation swap, `variableFrameRate` flag, HDR note) but only constant-frame-rate SDR clips were run.
- `test:kit-render`, `test:ui` not re-run (no render or UI code changed).

## 5. Needs a Windows pass (short)
No screen yet. Optional check with a real clip, in PowerShell:
`curl.exe -X POST -H "x-pastecut: 1" http://localhost:3333/api/assets/import -d "{\"path\":\"C:\\Videos\\clip.mp4\"}"` then open `http://localhost:3333/api/assets/catalog` and wait until it says "Ready: preview proxy, ...". Tell me how long it took and the clip length.

## 6. Backlog
- Could-tier not done: snapshots and branches (A/B takes are Phase 6).
- `apply_scene` from the plan is not a command yet. Scene clips are added with `add_clip` (`type: scene`, `scene: <composition id>`). Hooking it to safe apply is Phase 4/5.
- Scene clips are imported once at migration; compositions added later are not auto-added to the timeline. Decide in Phase 3/4 (an "add scene to timeline" button or an `import_scenes` command).
- Project export zips include `project.json` (so the timeline) but not `.doc/` history. Intended; confirm in Phase 3.
- Plain-language "project summary" (tracks and clips as text for the agent) belongs to Phase 5 read tools.
- Carried from Phase 0: `@kit` missing in customised configs (Doctor row), run `check_scenes.mjs` in safe apply, kit not yet in `prompts/PRIMER.md`, in-app Guide rewrite (Phase 8), voice workers (Phase 7), licence check of `@remotion/player`, `react-moveable`, waveform/timeline widgets and Remotion's own terms (Phase 3), port list for Phase 2+ in `legacy/cutwright-old/cutwright/`, voice setup on Python 3.14 unverified.

## 7. Next phase's first action
All planned phases (0–8) are complete! Next focus: Windows live verification pass across `/studio/` (Media, Audio, Templates, Notes/Review stops, Draft/Final render + Premiere/VideoPad export) and backlog items (character rig import, transcript-alignment QC, Remotion engine full `test:all` pass).

## 8. Backlog (added in Phase 5)
- Transcript-alignment check (needs captions made from a trusted transcript, or voice clips from Phase 7).
- Loudness normalisation in the mix (loudnorm); QC only reports it.
- Still of a scene that is not cached starts a browser per frame (about 10 s); a batch still for a whole sheet could share one bundle.
- Stills show no beat numbers (draft renders do); the look protection is per project, keyed by scene name.
- `looks` rubric item "key word lands on the spoken word" is self-reported by the agent; nothing checks it against a transcript yet.
