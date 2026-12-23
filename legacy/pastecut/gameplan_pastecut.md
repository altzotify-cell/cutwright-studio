# Pastecut gameplan v3: review and repair, one phase per chat

> Made by [altzotify](https://github.com/altzotify-cell)

GPT built Phases A to G on top of the skeleton (build 7). Nothing in that build has been run against a real Remotion install or a real UI by the assistant. The user tested it and found bugs, sloppy parts and workflow slowdowns. This plan **reviews, fixes and rethinks each phase on its own**, in its own chat, so no single chat runs into usage limits.

## How the user starts every chat

Attach: the **latest Pastecut zip**, `gameplan.md`, `HANDOFF.md`. Say:

> Read gameplan.md and HANDOFF.md, then start **Phase X**.

Only the latest zip is the working copy. Older zips are reference only. At the end of each phase the assistant hands back a new zip and an updated `HANDOFF.md`; those two go into the next chat.

Phase order: **0 (done), B, C1, C2, D, E, F, G, H (done)**. Phase A (projects and safe apply) was accepted by the user as already good and is dropped.

---

## Rules for the assistant (read first, they exist to avoid usage limits)

1. **One phase per chat.** Do not start the next phase, even if there is room left. Finish, zip, update the handoff, stop.
2. **Read only what the phase needs.** The "Files" line of each phase lists them. Use `grep -n`, `sed -n 'a,bp'` and `view_range`; never `cat` a file over 300 lines. `server.js` is about 1700 lines and `web/voice.js` and `voice.js` are 800 to 900 each.
3. **Do the cheap checks first, once.** Install the shared engine once per chat (`engine/`, `npm install --no-audit --no-fund`), reuse it for every check, never reinstall.
4. **Short replies.** Do not narrate. No long plans in chat. Put notes in `REVIEW_NOTES.md` and `HANDOFF.md`. The final message of a phase is at most about 15 lines.
5. **Checkpoint zips.** After the Must list is half done, and again at the end, build the zip (without `node_modules`, `venvs`, `.history`, `renders/*`, `exports/*`) and call `present_files`. If a limit hits, the user still has the work. If the user says **"checkpoint"**, do it immediately.
6. **Tiers.** Every phase has **Must / Should / Could**. Finish Must, then Should. Whatever is left goes into the "Backlog" section of `HANDOFF.md`, not into this chat.
7. **Targeted tests only.** Test what this phase touched, with a short script, in ONE bash call (start the server, run the checks, kill it with `kill $PID`). Do not rerun the whole 81-check suite every time.
8. **Never ask the user to run commands.** Everything is a button. If a fix needs the user's machine, say what to click and what to report back.
9. **Do not break contracts** without migrating them: voice.json shape, `voice.generated.ts`, SFX catalog ids and `sfx` cue literal, render queue API, project.json. If a contract is wrong, change it, add a migration, and write the change in the handoff.
10. **No overclaiming.** Say "verified on a real install" only when it ran. Say "checked in code only" otherwise.
11. **UI scope.** Convenience fixes in the tab this phase touches are welcome (working buttons, clear states, less clicking). A full UI overhaul is a separate chat later; do not start one.
12. **Every button works.** In every tab the phase touches, click through every button and control (Playwright, `PASTECUT_BROWSER=/opt/pw-browsers/chromium-1243/chrome-linux64/chrome`, localhost) and fix or remove anything that does nothing, errors silently or leaves a stuck state. If the sandbox browser blocks localhost, say so, fall back to HTTP tests of the endpoints each button calls, and list the buttons as "needs a click pass on Windows".

---

## The phase ritual (every phase follows these 8 steps)

**Step 1. Orient (cheap).** Read `HANDOFF.md`, then `REVIEW_NOTES.md` if it exists (skip any item already answered there), then only this phase's section here.

**Step 2. Ask the user (always, once, before touching code).** The user prefers to report bugs inside each phase chat, so do not ask for a global dump. Send this short message and wait for the reply:

> Phase X starts. Before I change anything:
> 1. What did you find **wrong, buggy or slow** in GPT's version of this part? (Even rough notes are fine: "button Y does nothing", "preview freezes after Z".)
> 2. What is **missing** that you expected?
> 3. Anything GPT did that you want **thrown out and redone differently**?
> Plus the phase-specific questions: (copy them from the phase's "Ask the user" list.)
> If you have nothing, say "go" and I will audit it myself.

Write the answers into `REVIEW_NOTES.md` under the phase heading. Then continue without further questions unless blocked.

**Step 3. Verify first.** Run the phase's "Verify first" checks on the real engine. Record results in `REVIEW_NOTES.md` as `verified` / `failed` / `could not check here`.

**Step 4. Audit.** Read the phase's files. Build a findings list: the user's reports first, then your own (bugs, dead buttons, sloppy or fragile code, things that disagree with Section 0 or the verified facts, missing error handling, unclear UI states). Sort into Must / Should / Could. Show the user only a **one-screen summary** (not the full list) and proceed.

**Step 5. Fix and rethink.** Fix the user's reports first. Then use your own judgement: if GPT's approach is worse than a plan listed under "Rethink" for the phase, replace it. Record every replacement in the handoff (what, why).

**Step 6. Test.** Targeted tests plus the button click-through for touched tabs (rule 12).

**Step 7. Close out.** Bump `BUILD` and `WEB_BUILD` together if any API changed. Update `GUIDE.md` only for the parts that changed. Update `HANDOFF.md` (see "Handoff format"). Zip, present.

**Step 8. Tell the user the next message.** Finish with: what was fixed, what is still unverified on Windows (a short checklist of buttons to click), and the exact line to start the next phase.

---

## Section 0. What Pastecut is (keep scope honest)

A general Remotion studio, not a promo maker. Anything Remotion can do must stay possible. Starting templates are optional.

Constraints that do not change:
- Windows user. Gemini, Claude and ChatGPT in the browser. Everything free and local. No paid API required.
- **No API-based sound search or fetch.** The user was burned by name-matched downloads returning the wrong sound.
- Optional modules stay optional. The app must behave as before if a module is never used.
- Everything is a button.

## Facts already established (from chat 1 on a real Remotion 4.0.547 install; re-check cheaply, do not redo from scratch)

- Shared `engine/node_modules` via the `projects/node_modules` link works: `remotion compositions` found a project's compositions.
- `--public-dir=<abs path>` is accepted.
- `--width` / `--height` override worked on `remotion still` (a 1080x1920 PNG from a 1920x1080 composition). **Not yet confirmed for `remotion render`.** Check this in Phase B.
- Alpha ProRes 4444 works (`--codec=prores --prores-profile=4444 --pixel-format=yuva444p10le --image-format=png`; the file reports `yuva444p12le`, corner pixel (0,0,0,0)). VP9 alpha works (`--pixel-format=yuva420p --image-format=png`). PNG sequence is RGBA; Remotion names the files `element-N.png`.
- Remotion's bundled ffmpeg has **no `qtrle`** encoder and no `afade`. PNG-in-MOV works (`-c:v png -pix_fmt rgba`), small files.
- Recap Studio's code treats **QuickTime Animation as the VideoPad-safe alpha format, PNG-in-MOV as the smaller alternative, and ProRes 4444 as "not for VideoPad"**. That is from Recap's comments, not tested here. The user's one-clip test settles it.
- Not checkable in the sandbox: VideoPad or Premiere reading alpha, Windows junction creation, duplicate-id output of `remotion compositions`.

## Known gaps seen in GPT's build 7 (from a quick static pass; confirm during each phase)

- `node --check` passes for all JS. Browser, Remotion preview and render were never exercised.
- **No PNG-in-MOV format**; the transparent list is ProRes 4444, WebM VP9, PNG sequence, color+matte. The sequence filename pattern `-[frame].png` does not match Remotion's real `element-N.png` naming.
- **No checkerboard preview** for transparent compositions.
- **No `src/lib/layout.ts` (`useLayout`, 9:16 safe zones)** in the project template; only `sfx.tsx` and `voice.tsx` exist in `lib/`. The theme file is generated by `projects.js`.
- SFX cues support numeric seconds only; `word:N` / segment-relative timing from the plan was not built.
- `HANDOFF.md` contains two stacked "build 7" headers and older build 5 text; it is out of date and partly contradictory. Phase 0 replaces it.
- Several front-end files (`web/sfx.js`, parts of `web/voice.js`) are written as dense one-liners, which makes bugs hard to find. Reformat a function when you touch it; do not reformat whole files.

---

## Phase 0. Baseline and intake (small; do this first)

**Goal:** get a trustworthy starting point and collect the user's complete bug list once.

**Files:** `server.js` (startup, `setActive`, engine link only), `projects.js`, `package.json`, `engine/package.json`, `START.bat`, `web/index.html` (tab list only).

**Ask the user (in addition to the ritual):**
- Paste or list everything you found wrong anywhere, grouped however you like. Even a dump is fine; I will sort it into phases.
- What do you do most often, in order? (e.g. paste, apply, preview, render, export.) That loop gets fixed first and fastest.
- Windows version, and does `START.bat` start cleanly for you today?

**Must**
1. Install the shared engine once, start the server headless, hit `/api/status` and the main read endpoints, and confirm the server boots with no exceptions. Run the **Check setup** logic (`Files > Project > Check setup`) and fix whatever it reports.
2. Create `REVIEW_NOTES.md`. Sort the user's dump into phase headings (0, B, C1, C2, D, E, F, G) so later phases do not re-ask.
3. Replace `HANDOFF.md` with the clean version (template below). Move the old file to `docs/HANDOFF_old.md` untouched.
4. (Phase 0 status: done in code; real-engine items could not run, sandbox has no network. Re-run if installs are allowed.) Run the verify-first checks that the whole app depends on: shared `node_modules` resolution for Studio, `tsc` and render; one real render lands in `projects/<slug>/renders/`.

**Should**
5. Fix any boot-time or tab-switch errors visible in the browser console (Playwright load of every tab, console errors only).
6. Fix the **core loop** problems the user listed (paste, apply, preview, render). Those jump the queue.

**Could**
7. Make `START.bat` print a clear message if Node or Python is missing.

**Done when:** the app boots on a real engine, a render works, `REVIEW_NOTES.md` has the user's list sorted, the handoff is clean.

---

## Phase B. Render upgrades

**Files:** `server.js` (render section: `runRenderItem`, queue, `completeRenderItem`, `/api/render*`, packs), `web/app.js` (Render tab), `exports.js` (overlay handling), `templates/project-base/src/lib/` and `Root.tsx`, `prompts/PRIMER.md`.

**Ask the user:** Which render formats do you actually use in VideoPad and Premiere? Which of GPT's render options felt confusing or slow? Do you want presets (YouTube, Shorts, GIF, draft) up front or hidden?

**Verify first (real engine)**
1. `--width` / `--height` on `remotion render` (not just `still`).
2. Real PNG sequence file names versus what GPT's `-[frame].png` pattern expects.
3. Color + matte: does the bundled ffmpeg have `alphaextract`? (GPT only tested with system ffmpeg.)
4. ProRes 4444 alpha, VP9 alpha, PNG sequence: pixel check of an actual corner pixel from the output of each.
5. Queue: failed item, cancel mid-render, resume with skip-existing.

**Must**
1. Fix everything that fails in the verify list and everything the user reported.
2. **Add PNG-in-MOV** (Remotion renders a PNG sequence, then wrap with the bundled ffmpeg `-c:v png -pix_fmt rgba`) as the **default transparent format for VideoPad**. Keep ProRes 4444 labelled "for Premiere / After Effects, not confirmed in VideoPad".
3. A **"Make a test overlay" button** next to the format list: renders a 1-second transparent clip in the selected format so the user can drag it into VideoPad and settle the alpha question in one minute. Record the user's result in `REVIEW_NOTES.md` and in the UI labels.
4. Render tab works smoothly end to end: pick composition(s) or a pack, format, size, background mode, Start, progress, cancel, Open folder, summary of results.

**Should**
- **Checkerboard preview** for transparent compositions (check what Remotion Studio offers; if nothing clean exists, a wrapper around the preview iframe).
- Parse-time warning when `meta.transparent: true` but the composition appears to paint a full-frame background.
- Add **`src/lib/layout.ts`** (`useLayout()` returning `{orientation, safe}` with the 9:16 safe zones top 12%, bottom 22%, sides 8%) and the matching primer rules ("size everything from `useVideoConfig()`, no fixed pixels").
- Overlays default to muted; confirm the Export tab places transparent clips on V2 in the Premiere XML and on an extra track in the `.vpj`, with a note that alpha in VideoPad is only confirmed after the test overlay.
- Variants contact sheet: one still per ratio side by side before a batch, with a "make this responsive" prompt when a ratio looks broken.

**Could:** render presets, GIF output polish, estimated render time.

**Done when:** each alpha format passes a pixel check from the real output, the queue survives a failed item and a cancel, and the test overlay button works.

---

## Phase C1. SFX library: catalog, ids, audition, cues

**Files:** `sfx.js`, `web/sfx.js`, the SFX tab part of `web/index.html` and `web/style.css`, `templates/project-base/src/lib/sfx.tsx`, `prompts/PRIMER.md` (SFX block), `server.js` (SFX wiring, unknown-id paste warnings).

**Ask the user:** Which sounds did you try and which were wrong or missing? Do the synthesized starter sounds sound right to your ears (whooshes, risers, hits)? How do you want to audition: one at a time, or a quick grid? Any sounds you already know you need?

**Verify first**
1. Scan a real or realistic pack tree (a fake Kenney-style tree is fine): ids are stable across rescans, no duplicates, normalized files are 48 kHz.
2. Starter generation produces audibly distinct sounds with correct durations (check duration and peak with ffprobe; the user judges the sound).
3. Prompt catalog block: size in tokens for about 500 sounds; the LLM sees ids only.
4. A paste containing an unknown id is flagged with suggestions and never silently replaced; a `missing` cue lands in "Needs a sound".
5. `SfxTrack` type-checks with the shared `tsc` and plays at peak-aligned times in a real preview/render (render a 3-second composition with one cue and check the audio onset with ffmpeg).

**Must:** the user's reports; Library tab with search, filter, play, edit name/tags/category, favorite, delete, vetted badge; audition mode that steps through unvetted sounds; Needs-a-sound list; per-project cue panel (swap, mute, volume) stored as picks.

**Should**
- **Cue timing beyond numeric seconds:** support `at: 'word:N'` (sync to a spoken word) and a segment-relative form, decide the final syntax, and document it in the primer. This was in the plan and never built.
- Catalog block degrades gracefully: if over the size budget, send categories with counts plus favorites, and let the user tick categories on the Ask tab.
- Keyboard-friendly audition (space = play, arrows = next/previous, Enter = mark ok).

**Could:** bulk tag edit, duplicates detection, licence badge filters.

**Rethink candidates:** if the catalog schema or the cue literal is awkward to parse, fix it now (before more projects depend on it) and add a migration.

**Done when:** audition and cue validation work in the browser and a real render contains the sound at the right time.

---

## Phase C2. SFX trimmer, export tracks, URL import

**Files:** `sfx.js` (trim, waveform, import), `web/sfx.js` (trimmer UI), `exports.js` (A3 / VideoPad track 3), the URL import parts of `sfx.js` and `server.js`.

**Ask the user:** What kind of source files do you trim (own recordings, video files, downloaded clips)? What is awkward about the trimmer? Do you use URL import at all, or can it be hidden until needed?

**Verify first**
1. Trimmer: waveform peaks for wav/mp3/m4a/ogg/flac and a video file; trim, fades, trim-leading-silence and normalize produce the expected duration and loudness (ffprobe plus loudnorm measure).
2. Export: Premiere XML parses; `.vpj` passes the self-check (and Recap's original `check_vpj` if present); SFX appears on A3 and VideoPad audio track 3 with the right start times and bus volume.
3. URL import (only if yt-dlp can be installed here; otherwise mark as "mocked only"): non-HTTP(S) URLs rejected, missing yt-dlp handled, no shell string built from user text.

**Must:** the user's reports; a trimmer that is comfortable to use (drag handles, play selection, zoom, fade fields, snap to zero crossing, save as new catalog entry); correct SFX placement in both export formats.

**Should:** long sources open zoomed out; max length 6 s with an explicit override; credits file and the "unknown license" reminder appear at export; URL import hidden behind an "Advanced" fold.

**Could:** undo in the trimmer, preview the sound against a muted video.

**Done when:** a trimmed sound goes from import to catalog to cue to render to export without any manual file moving.

---

## Phase D. Captions and pronunciation

**Files:** `voice.js` (pronunciation, timing alignment, SRT/VTT, transcribe), `web/voice.js` (captions and pronunciation cards), `templates/project-base/src/lib/voice.tsx`, `prompts/PRIMER.md`.

**Ask the user:** Which caption looks do you want (karaoke, bold boxed, minimal)? Which words did the TTS mispronounce? Do captions ever show respelled text, drift out of sync or break on 9:16?

**Verify first**
1. Respelling changes the audio but not the caption text: generate a segment with a dictionary entry and compare the stored caption words with the spoken words.
2. Word alignment with respelled text (`difflib`-style matching, gap interpolation): feed a case with an acronym, a number and a punctuation-heavy name.
3. SRT and VTT output matches the word timings; open both in a parser.
4. All six presets compile with `tsc` and render a frame without errors; safe zones respected on 9:16 (uses `layout.ts` from Phase B).
5. Which TTS engines honor plain respelling (all) versus inline phonemes (check Kokoro, Edge, ElevenLabs before the UI mentions them).
6. Whisper transcription of an imported file: only if Whisper is installable here; otherwise "could not check here".

**Must:** the user's reports; pronunciation dictionary global plus project (project wins), applied only to TTS text, in the segment signature; a **Test** button for one word; captions that never show respelled text; per-segment caption override; SRT/VTT export.

**Should:** "Suggest candidates" scan; caption preview inside the Voice tab; presets tuned to the user's taste.

**Could:** per-engine precision (phoneme tags), `@remotion/captions` grouping helper (verify its current API first).

**Done when:** a segment with a respelled name sounds right, shows the real spelling in captions, and SRT timings line up.

---

## Phase E. Music and audio mix

**Files:** `music.js`, `web/music.js`, `exports.js` (final mix, ducking, loudnorm), Export tab in `web/index.html` and `web/voice.js`/`web/app.js` wherever it lives.

**Ask the user:** Do you want the mixed `final_mix.wav` or only separate tracks? Is the ducking too strong, too weak or too slow? What loudness target do you publish at?

**Verify first**
1. `loudnorm` two-pass hits the target within tolerance on a real mix (measure the output).
2. Ducking lowers music only while voice is present and returns afterwards; check with a test music tone.
3. Fades use `volume` expressions (no `afade` in the bundled ffmpeg); check on the bundled binary, not the system one.
4. Music import and scan: stable ids, licence kept as `unknown` or `unverified`, never implied cleared.

**Must:** the user's reports; Export tab flow (pick render, tracks, voice, music, SFX bus, mix, Build) is clear and every control works; mix output verified.

**Should:** ducking amount/attack/release controls with sensible defaults; mix preview audio player on the Export tab.

**Could:** a small CC0 music starter list and music audition polish.

**Done when:** one export builds Premiere XML, `.vpj` and an optional final mix from the real project without manual steps.

---

## Phase F. Optional extras check: scaffolds and transitions

(URL import itself was covered in C2.)

**Files:** parts of `server.js` for scaffolds and transitions, `library/transitions/*.tsx`, `reference/PHASE_G_CHARACTER_ANIMATION.md`.

**Ask the user:** Which of the nine transition and lower-third components did you try? Which look bad or do not work?

**Verify first:** each of the nine starter components type-checks with the real `tsc` and renders a mid-animation frame as a still (they are prop-driven and frame-driven; no clock use).

**Must:** fix components that fail; the "Copy into project" button and primer catalog line work.

**Should:** make each component's props discoverable (a short props table in `CATALOG.md`); a preview still for each so the user can see them before copying.

**Could:** add missing common transitions the user asks for.

---

## Phase G. Voice scaffolds, references, fonts, presets

**Files:** the Phase G parts of `server.js`, `web/app.js` (Files tab), `projects.js`.

**Ask the user:** Did scene scaffolds from voice segments give you something useful? Do reference uploads, fonts and presets behave?

**Verify first:** scaffold composition from a voice timeline type-checks and renders; reference thumbnails load; a local font appears in the generated loader and in a render; optional character packages install into the shared `engine/` at the matching Remotion version without breaking the engine.

**Must:** the user's reports and anything above that fails.

**Should:** presets (YouTube, Shorts, Instagram, GIF, draft) and their interplay with Phase B's queue.

**Done when:** the Files tab has no dead buttons and the optional packages do not break a plain project.

---

## Optional final pass (only if the user asks): Cross-tab polish

Navigation, empty states, error toasts, naming consistency, tab order. Stop at convenience; the full UI overhaul is a separate chat with its own brief.

## Phase H. Three.js (done, build 16)

Opt-in `@remotion/three` + `three` + `@react-three/fiber` install (pinned set in `server.js` `THREE_PINS`), primer rules for deterministic frame-driven 3D, a copy-example button, a WebGL (`--gl`) mode setting (Auto = `angle` only when a composition imports `@remotion/three`) and a CPU-vs-GPU speed test. See HANDOFF section 2h.

---

## Handoff format (every phase must update `HANDOFF.md` using these headings, in this order, and keep it short)

1. **Build and status:** build number, one line per phase: `not reviewed | reviewed, fixes done | needs Windows check`.
2. **Just changed (this phase):** bullets of what was fixed and what was replaced and why.
3. **Verified on a real engine / Not verified (and why).**
4. **Windows checklist for the user:** the exact buttons to click and what to report.
5. **Backlog:** the Should/Could items that were not done.
6. **Contracts:** only changes to voice.json, catalog entries, cue literal, render queue API, project.json.
7. **Pitfalls** (keep the list; add new ones).

`REVIEW_NOTES.md` is the working file for answers from the user and verify results. It does not need to be pretty.

## Test recipe reminders

- Start the server and run every check in ONE bash call; kill with `kill $PID` (never `pkill -f "node server.js"`).
- Environment: `NO_OPEN=1 PORT=... STUDIO_PORT=...`; hidden voice test engine: `PASTECUT_TEST_ENGINE=1` with `venvs/core` made from `python3 -m venv`.
- Every POST needs the header `x-pastecut: 1`; the server is localhost-only.
- Keep `BUILD` in `server.js` and `WEB_BUILD` in `web/app.js` equal; bump together on any API change.
- Zip without `node_modules`, `venvs`, `.history`, `renders/*`, `exports/*`.
