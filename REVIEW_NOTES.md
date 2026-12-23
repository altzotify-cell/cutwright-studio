# REVIEW_NOTES

> Built on Pastecut by [altzotify](https://github.com/altzotify-cell). Old Pastecut notes: `legacy/pastecut/REVIEW_NOTES_pastecut.md`.

## Phase 0
User answers (chat): folder name = default (`CutwrightStudio`); keep Pastecut UI tabs as they are; nothing to remove; supplied `RecapStudio-full-E1.zip` so the kit could be vendored.
Findings:
- Zip named build20 but code said build 18 (now 21).
- Pastecut had no doctor and no scene contract check; the plan's "existing contract check" is the Recap `check_scenes.mjs`, now vendored.
- Pastecut preferred Remotion's bundled ffmpeg (no afade/alimiter/qtrle/alphaextract). Now prefers the full system ffmpeg.
- Sandbox cannot download Chrome; renders need `PASTECUT_BROWSER`.
Details and test results: `HANDOFF.md` section 4.

## Test sweep (build 22)
User asked for every test possible in the sandbox. Added `api_sweep`, `flow_test`, `kit_render_test`, `ui_clickthrough`. Bugs found: voice key pool answered 500 (now 400); SFX menu ignored Escape; kit scenes could not render (no `@kit` alias, now wired with a hash-guarded config migration). User's Windows Doctor output confirmed full ffmpeg 7.1 and showed Python 3.14.7, which the voice installer does not target (new Doctor row).

## Phase 1 (build 23)
User answers (chat): did not know what ripple delete or snapping were, so I decided: ripple OFF by default with a separate `ripple_delete` command, snapping ON for the user (agent snaps only on request). Both are project settings. No Phase 0 complaints given.
Findings while building:
- `cleanProject` strips unknown keys, so a `timeline` inside `project.json` would have been erased by the first settings save, and `POST /api/project` would have let a caller overwrite it. Now carried over from disk only, never taken from the caller; hidden from `readProject` / `listProjects`.
- `duplicateProject` rebuilt `project.json` from the settings only, which would have dropped the timeline. Fixed; the copy starts a fresh `.doc/` history.
- First trim summary read "extended ... by 12 frames" for a shortening. `trim.by` is now defined as how far the edge moves along the timeline, with matching wording.
- Source-length check had a one-frame slack that let a clip run 1 frame past its source. Now strict.
Details: `HANDOFF.md`, `doc/COMMANDS.md`.

## Phase 2
User skipped the questions ("just go"): defaults used (mixed 1080p MP4/MKV/MOV, 640 px proxy).
Findings:
- `media/` from the plan would have collided with `media.js`; the module is `footage/`.
- Real Whisper cannot run in the sandbox; the Node side is tested with a stand-in worker, the real run is the first thing to check on the PC.
- `test:flow` and the smoke render need the Remotion engine, absent in this sandbox.
- Bug found and fixed while testing: audio-only imports failed the waveform step because their folder was never created.

## Phase 3 (build 25)
User answers (chat): hybrid of CapCut and Premiere layout; shortcuts Space, S, Delete, Shift+Delete, Ctrl+Z/Y; had not tested Phase 2 yet.
Findings while building:
- Audio-only assets (WAV, etc.) had no browser-playable file, so audio clips would have been silent in the editor. Added `audio.m4a` and a route for older imports.
- A clip carrying an image had `durationFrames: null`, so adding it with no duration would have failed. The UI now always passes a duration (5 s default for stills).
- Moveable handles did not drag when another layer sat on top of the selected one. Fixed with `dragArea`.
- Test bug, not product bug: my first run dragged a clip into its neighbour; the server correctly refused it with a readable message.
- `smoke.js` fails the same 3 checks as in build 24 (no Remotion engine in this sandbox); unchanged by this phase.
Not done / decisions: no `@remotion/player` yet (see HANDOFF 1b); markers cannot be renamed in the UI (the command set has no rename; remove and re-add).

## Phase 4 (build 26)
User answer: "go" (audit myself). Findings:
- Overlay clips only worked in the old Render tab; the timeline had no way to turn them into video. Now rendered with an alpha check on the produced file.
- The first test run failed only because the test's pixel sampler used 1x1 crops (invalid on yuv420) and looked in the wrong folder (renders are per project: projects/<slug>/renders). Product code was right; fixed the test, not a threshold.
- Migration turns every composition in a project into a scene clip on first load. The test deletes them before building its own timeline.
- `api_sweep.js` did not scan `footage/index.js`'s newest routes before; it now also scans `render/index.js`.
- Decision: text clips are burned with ASS, not Remotion, so text-only edits never start a browser.
- The old Render tab and its queue are untouched; a timeline render refuses to start while that queue runs (and the reverse is not enforced yet: the old tab can start while a timeline render runs, because they use separate Remotion processes. Low risk, noted).

## Phase 4 follow-up (build 27): the items I had left out
User asked for all of it. Done: wipe + zoom transitions (render and preview, with pixel tests), 9:16 as a separate timeline, Premiere/VideoPad export from the document.
Bugs found by the tests, not by hand:
- The first slide expression used `\,` inside a quoted ffmpeg option. It passed here but is fragile: removed the escapes (quotes are enough). Slide is now pixel-tested.
- A 9:16 copy kept the main clip's 0.8 scale and 5 degree rotation. A scale chosen for a 16:9 frame is meaningless once the clip fills a tall one: reframe now resets scale.
- Switching timeline unmounted the preview while the new document loaded and the resize observer stayed attached to the old element, so the preview came back tiny. Fixed (observer follows the element).
- `api_sweep` found the delete-version route crashing on a non-text id. Fixed and the sweep now covers `render/*`.
Decisions: a version is a mini project folder so the existing store, undo and journal work unchanged; export references originals instead of copying them (large files), and bakes only what VideoPad cannot express.

## Phase 5 (build 29)
User answer: "continue" (defaults: agent-neutral CLI plus MCP, because the plan's question about which agent runs it was not answered).
Findings while building and testing:
- `POST /api/doc/command` defaults `actor` to `user` when none is sent, so an agent calling HTTP directly would skip every lock. Fixed for the CLI/MCP with a header that overrides the body; documented that raw HTTP without it is the user path.
- `api_sweep` found that a failing scene still returned HTTP 500 with a stack-trace fragment as the message (no browser reachable). Now 422 with the real error line, and the same clearer text for normal renders.
- My `diff` parsed ffmpeg's `bbox` output in the wrong order (x1 x2 y1 y2); the test checked the box against the known move and caught it.
- One test failure was mine, not the product: footage with a magenta pixel read as "red" by my check.
- Decision: a look must be backed by a fresh still, so "re-measure after every fix" is enforced by the server, not left to the agent.
- Decision: QC reports instead of passing or failing, except frame count, size and A/V sync (facts about the file). No bar was tuned to make a run pass.

## Phase 6 Should (build 31)
User answer: "continue" (audit myself).
- The build 30 `sheet` timeout was speed, not a crash: one browser start per scene frame. Now about twice as fast cold; the 20 s sweep limit was not changed.
- Pre-rendered overlays get the same alpha check as a render, because cached files are not checked again.
- Found while testing: CLI positional arguments, wrong track id in help, CSS class clash on comment rows.
