# HANDOFF: Pastecut (build 18, Phase H + refresh timing, test UI removed)

> Made by [altzotify](https://github.com/altzotify-cell)

Old handoffs: `docs/HANDOFF_old.md`. Start every chat with: **"Read gameplan.md and HANDOFF.md, then start Phase X."** Phase order: 0 (done), B (done), C1 (done), C2 (done), D (done, user-tested), E (done, user-tested), F (done, user-tested), G (done, needs Windows look), H (done, needs Windows look). Phase A dropped (accepted).

## 1. Build and status

Build 18 (`BUILD` = `WEB_BUILD` = 18) removes the test controls from the UI (section 2i) on top of build 17, which added **Refresh timing** (section 2h item 8) on top of build 16, which added Phase H (section 2h) and the altzotify credit; nothing else changed. Build 15 (`BUILD` = `WEB_BUILD` = 15): the closed Phase G build merged with a handful of ideas from the separate from-scratch build (section 2f). Nothing else about the base changed, and the Render tab is exactly as in build 14. Build 14 (`BUILD` = `WEB_BUILD` = 14; bumped for Phase G: `packages` in `/api/phase-g/state`, media deletes in `/api/file-action`). Build 13 was Phase F, 12 Phase E, 11 Phase D.

| Phase | State |
|---|---|
| 0 Baseline | done; engine now installs in the sandbox (network on), Remotion 4.0.547 works |
| A | accepted, skipped |
| B Render upgrades | reviewed, fixes done; Windows check passed (progress bar, transparent overlays) |
| C1 SFX library | rebuilt from scratch; user confirmed on Windows: Find Kenney packs + import work |
| C2 Trimmer, export tracks, URL import | done; user confirmed trimmer fine and SFX land on A3 in Premiere; URL import only in the closed Advanced fold of the import card |
| D Captions and pronunciation | done (see section 2b); user tested on Windows, OK |
| E Music and audio mix | done (see section 2c); user tested on Windows, OK |
| F Transitions (starter components) | done, user-tested on Windows |
| G Scaffolds, references, fonts, packages | reviewed, fixes done; needs Windows look (see section 4) |
| H Three.js | done; user tested on Windows (3D install, Spin3D render, speed test all ran; laptop has no GPU, so speed test showed no gain and was removed) |

## 2. Just changed (Phase C1)

GPT's SFX tab was replaced, not patched. Why: the old analysis and waveform used a raw-audio output the bundled ffmpeg does not have, 8 of 12 starter sounds could not be generated, file import crashed (undefined variable), and the cue panel never affected the render.

- **New backend `sfx.js`** (+ `sfx_url.js` for the optional yt-dlp import). One decode pass per sound (wav on a pipe) gives duration, loudest moment (`peak_s`), `loudness` and a level-matching `gain`. Imported files are kept as they came (ogg stays ogg); nothing is re-encoded and there is no vetting or auditioning step (the `vetted` field is gone; every sound is usable at once).
- **Import:** `find-packs` (looks for "kenney" in Downloads, Desktop, Documents), `import-path` (folder, zip, or a file; zips inside folders too), `upload` (browser zips or single sounds; single sounds become 48 kHz wav in `mine/`, level kept). Duplicates (zip + extracted folder, wav + ogg) are collapsed; `src_key` makes re-import skip everything already in. Runs as a job with progress (`GET /api/sfx/import-status`).
- **Ids** are handed out in sorted order before the parallel analysis, so they are stable. Categories come from the pack name first (interface=ui, impact=impact, sci-fi/digital=scifi, rpg=foley, jingles=stinger), then name words.
- **LLM list:** `llmText()` (grouped per category, `[n]` = seconds when over 1.5 s), used by the Ask prompt hook, the **Copy list for LLM** button and `library/sfx/SOUNDS.md` (rewritten on every catalog change).
- **Delete** one, many, or a whole pack (removes Pastecut's copy and empty folders).
- **Cue panel edits the composition literal** (`POST /api/sfx/cue`, with an undo snapshot) instead of `sfx_picks.json`: time, id swap, vol, `muted`, remove, fill a "missing" cue. `collectCues` no longer merges picks, so render and export agree. Comments inside the literal are tolerated when reading but are lost when Pastecut rewrites it. A literal that cannot be parsed shows a warning row.
- **Trimmer:** small dialog, drag handles, fades (default 3 / 10 ms), volume, saves a NEW sound to `mine/` (original untouched). Opened from a sound or a cue; from a cue it also repoints the cue.
- **Starter sounds** now synthesized in plain JS (12 sounds). Kenney has almost no whooshes or risers, so these matter.
- `SfxTrack` (template, refreshed into every project) honours `muted` and `gain`; `SFX_CATALOG` entries gain optional `gain`; export multiplies by `gain`.
- **Hide preview** toggle in the top bar (remembered), so tabs can use full width.
- Word-synced cues (`at: 'word:N'`) NOT built, on purpose: voiced compositions already get word times from `voice.generated.ts`, and the LLM writes seconds. A string `at` would complicate every parser for little gain.

- **C2 so far:** cue panel warns when a composition has an `sfx` list but never renders `<SfxTrack>` (the real cause of "imported but silent"), with an "Add it for me" button (`POST /api/sfx/add-track`). C2 closed by the user: trimmer fine, A3 placement tested by the user in Premiere, URL import unused (menu entry removed, stays in the Advanced fold). VideoPad track 3 confirmed working by the user.

## 2b. Just changed (Phase D)

User: captions already "look amazing" (existing styles untouched, same timing); wanted everyday looks: plain white, spoken word recoloured, spoken word in a pill, others; LLM may pick the style.
- **New styles** in `voice.tsx` `<Captions>`: `pill` (spoken word in a pill, `highlight` = pill colour, new `highlightText` = text colour on it, default `#111111`; pill stays on a word until the next starts, no flicker) and `oneword` (one big word at a time). `plain`, `clean`, `bold`, `karaoke`, `pop`, `boxed` unchanged. `boxed` no longer also gets the text outline. PRIMER/prompt hook text lists all styles. Contract: `captionDefaults` / `segmentCaptions` gain optional `highlightText`; style list in `cleanCaptionSettings` is `CAPTION_STYLES`.
- **Caption preview** in the Captions card (16:9 / 9:16, Play preview, uses words of the first recorded segment). It mirrors the component in plain DOM; if the component's look changes, change `captionPreview` in `web/voice.js` too.
- **Pronunciation:** replaced the per-entry regex loop with ONE pass (longest rule first, a respelling is never re-replaced, case-insensitive whole words). **Test word** no longer saves or marks segments stale: it sends the rules (and optional `word = respelling`) with `/api/voice/say` as `pronunciation`; one audio player, Enter key works. **Suggest candidates** now gives clickable chips (skips sentence-start words, common words, words already in a dictionary); a click adds `word = ` to the project rules.
- **Fixed:** Transcribe toast used the Response object (`r.id`), now `j.id`; SRT/VTT cue end extends to the next cue when the gap is under 0.4 s; per-segment override dropdown lists all styles.
- Already right (verified, not changed): captions use the real spelling (`displayTokens` of the script, the respelling goes to TTS only); the pronunciation text is in the segment signature, so a rule change marks segments `stale`; alignment copes with `GPT-4` spoken as "G P T four", numbers and punctuation (monotonic, gaps interpolated).
- **Verified on a real install (Remotion 4.0.547, Linux):** `tsc` clean; stills of plain, bold, karaoke, pill, boxed, oneword at 16:9 and pill at 9:16 show real spelling and safe-zone placement; SRT and VTT match word timings; Playwright click-through of the Voice tab (style selects, preview, aspect toggle, Suggest + chip, Test word, Export SRT): no page errors.
- **Not verified:** actual TTS audio (no voice engine in the sandbox, so Test word only reached the "engine not installed" message); which engines honour inline phoneme tags (not checked, the UI only promises plain respelling, which works for all); Whisper transcription of an imported file; a real render of the pill style with audio.

## 2c. Just changed (Phase E)

User: music only existed in Export (no way to put a song into a composition or hear it in the preview); wanted trim, delete, drag and drop like the SFX tab, a music volume with a way to hear it, and a way to hear levels in Export. Separate tracks stay the default.
- **Music in compositions (new).** `templates/project-base/src/lib/music.tsx` (`<MusicTrack {...music} />`, refreshed into every project by a project hook, like `sfx.tsx`) plus generated `src/music.generated.ts` (`MUSIC_CATALOG`, written for the ids in use; files copied to `public/music/`). Contract: `export const music = {id, vol, at, from, fadeIn, fadeOut, loop, duck, duckTo, muted}` (a plain object literal, ONE per composition). Plays in the Remotion preview, in renders, and is the default source in Export. Ducking in the component follows `voice.generated.ts` segment/word times (attack 0.18 s, release 0.7 s, pauses under 0.45 s do not release). Render with "Mute audio" ticked when the music should go to the editor as its own track (otherwise it plays twice; Export warns when a render already has sound).
- **Music tab rewritten** (`web/music.js`, `music.js`): drag and drop anywhere on the tab (several files, non-audio skipped), file picker accepts several; per-track player with a **live level slider** (Web Audio gain, 0 to 200%, you hear it while dragging); **Save as default level** (`vol` on the track); trimmer (waveform, handles, fades in seconds, gain, saves a NEW track, optionally repoints a composition); delete one, many, with files removed (normalized copy, original upload, project copy); **In this project** panel: per composition track, level, start, fades, duck on/off and duck depth, loop, mute, trim, remove, "Hear at this level"; warning + "Add it for me" when a literal has no `<MusicTrack>`.
- **Backend:** `POST /api/music/{use,remove,add-track,trim,waveform}`, `delete` now takes `ids`, `update` takes `vol`, `GET /api/music/state` also returns `items, errors, usage, compositions, hasVoice`. Prompt hook gives the LLM the music ids and the literal format (empty when no music). `/api/parse` warns on unknown music id, missing `<MusicTrack>` and volume outside 0 to 2. After Apply the music catalog refreshes.
- **Shared helper:** `literal.js` (parseLiteral, hasTag, insertJsx) moved out of `sfx.js`; SFX behaviour unchanged (add-track re-verified).
- **Export:** music select lists **From composition X** first and copies its level, start, fades and ducking into the fields; music volume has a slider; fades and start time are visible (not in a fold); new **Hear the mix** box: `POST /api/export/build` with `preview:{start,length}` builds the real mix (same ducking and loudness as the final mix) into `exports/.preview/preview.wav` and plays it; re-renders automatically after a level change (debounced). `music.at` (start offset) is baked into `music_bed.wav` as leading silence, so Premiere/VideoPad clips still start at 0. `music.from` is not supported in export (warning; use Trim). Music bed rendering is one helper, `renderMusicBed`.
- **Bug fixed (was there before):** final mix never worked on the bundled ffmpeg (`alimiter` missing). Removed; loudnorm holds the peak.
- **Verified on a real install (Remotion 4.0.547, Linux):** import (two files, bad format rejected), update, use/patch/remove, add-track, trim (+repoint), delete (files gone), waveform, tsc clean with the composition, real render with voice fixture and measurement of level/duck/fades/loop, mix preview loudness (-14.1/-14.4 LUFS), start offset, build of Premiere XML and VPJ with the music bed, and a Playwright click-through of every Music tab control and the new Export controls: no page errors.
- **Not verified:** listening in the Remotion Studio preview player itself (the same component renders correctly, but the sandbox has no Studio audio); Windows paths; real songs (fixtures were generated tones); playback in Premiere/VideoPad of the new `music_bed.wav` with leading silence; real TTS voice (a tone fixture stood in for speech).

## 2d. Just changed (Phase F)

User said "go" (no reports). Audit on the real engine plus reading.
- **All nine starters rewritten readably** (`library/transitions/*.tsx`), same names and named exports. Fixed: `TitleCard` font size was `8%` (about 1 px, now from the short side); `Glitch` showed only a strip of its children and never went clean (now full picture, seeded slices and a ghost, clean after `duration`); `ColorFlood` threw with `hold=0` (found by real tsc/still); `Wipe`/`ShapeReveal` covered the screen and never left.
- **Behaviour change:** `Wipe`, `ShapeReveal`, `ColorFlood` now cover and then uncover (`mode='inout'` default; `duration` = frames per half, Sequence needs 2 x duration). `mode='in'` is the old behaviour. `LowerThird` and `TitleCard` take optional `duration` (total frames) and exit; `LowerThird` sits above the 9:16 bottom safe zone. New small props: Whip `up/down` + `blur`, Zoom `fade`, Counter `prefix/decimals`, Glitch `slices`.
- **`library/transitions/catalog.json`** is the single source (kind, description, props, example, preview frame). Used by the primer line (now lists props), the Files card and `CATALOG.md` (regenerated table).
- **Previews:** `library/transitions/previews/*.jpg` (one mid-animation still each, rendered on the real engine), served at `/starter-previews/<Name>.jpg`.
- **Apply copies missing starters:** a pasted file that imports `components/transitions/X` gets X added in the same apply (note shown, included in the type check and rollback). The primer no longer tells the LLM to copy first.
- **Files tab card:** preview thumbnail, kind, description, props, **copy into project**, **update to latest starter** (shown only when your copy differs; confirm, History can undo), **copy example**.
- **Verified on a real install (Remotion 4.0.547, Linux):** tsc clean with all nine; stills of all nine at 16:9, three at 9:16; HTTP tests (state, preview route + traversal 403, copy / 409 / replace / unknown name, apply auto-copy with type check); Playwright pass of the card (9 cards, 9 images load, copy, copy example, update): no page errors.
- **Not verified:** a full video render of the transitions in motion (stills only); Windows; how they look to your eye in the Studio preview.

## 2e. Just changed (Phase G)

User said "go" (no reports). Audit on the real engine plus a Playwright pass.
- **Fixed: scene scaffolds duplicated on every click.** Each scaffold now starts with `// pastecut-scene: <segment id>`; the button skips segments that have a marker, or a `Scene-<id>.tsx` / `_Scene-<id>.tsx` file (scenes made by older builds). Status text says how many already had a scene. Copies already made by the old bug (`Scene-intro-2` ...) are not removed; delete them in Files.
- **Fixed: binary files could not be deleted** (images, fonts, audio, video in `public/`): `POST /api/file-action` delete only accepted text extensions, so the Assets card delete and any font/reference delete failed. `checkWritable(rel, {allowMedia})` now allows media extensions under `public/` for delete only. Files over 50 MB are removed without an undo copy (the confirm says so); smaller ones are in History and undo works. Fonts: the loader is regenerated after delete and after undo.
- **Phase G card:** references get **copy snippet** and **delete**; fonts get **copy usage** (import line plus `fontFamily`) and **delete**; Lottie, Rive and Google Fonts buttons show "installed" (`packages` in `/api/phase-g/state`); **Copy Lottie example** and **Copy Rive example** (a `delayRender` loader, and `RemotionRiveCanvas`, props checked against the installed types).
- Already right (verified, not changed): scaffold output type-checks; local font renders in a real still; upload route rejects wrong types and serves with traversal blocked; the package endpoint has an allowlist, installs at the engine's Remotion version, and a plain project still renders after all three installs; presets are Phase B's and unchanged.
- **Verified on a real install (Remotion 4.0.547, Linux):** see REVIEW_NOTES Phase G.
- **Not verified:** Windows; a Google font actually loading in a render (no DNS here); an actual Lottie or Rive file playing in a render (only imports type-check); scaffold rendered with real voice audio (fixture timeline only); deleting a file over 50 MB.

## 2f. Just changed (merge, build 15)

Ported from the from-scratch build; everything else is the user-tested closed build. A "render quality" select was tried and **removed on request** (keep the Render tab simple).

1. **SFX overlap lanes** (`exports.js`): effects that overlap in time go to A4, A5... in the Premiere XML and VideoPad project (greedy lanes; a clip only gets a new track when it overlaps one still playing, so a non-overlapping export is identical to before). Export card also has **SFX from** (one composition, default all) and **SFX start offset (s)** (`sfxComp`, `sfxStart` in the build body; `sfxCompositions` in `/api/export/state`).
2. **Font family / weight / italic** (`server.js`, Files > Phase G): `fonts.json` in the project root holds per-file overrides. Files sharing a family name become one family with several weights. `POST /api/phase-g/font-update`; the generated loader has `font-weight`/`font-style` and preloads each face; history/undo regenerates the loader.
3. **More optional packages**: `@remotion/gif` and `@remotion/media-utils` (same allowlisted install route as Lottie/Rive; buttons show ✓ installed).
4. **Loudness check of a finished video** (`music.js`, Music tab card): `POST /api/music/measure-render` and `/api/music/normalize-render` (writes `name-14LUFS.ext` beside the original, video stream copied, original untouched).
5. **Layout helpers** (`lib/layout.ts`, now in MANAGED): added `unit`, `ratio`, `pick`, `safeStyle`, `isLandscape/isPortrait/isSquare`. `orientation` values and `u` unchanged.
6. SFX URL import note about copyrighted sounds.
7. **UI fixes (web only, no server change):** (a) the "⋯" popup menus (SFX library, project menu) now slide back inside the visible area instead of opening off the left edge (`fit()` in `web/app.js`); (b) the 8 tabs stay on one line and fit at the default 520 px panel (the row scrolls sideways when the panel is narrower, and the active tab scrolls into view); (c) **draggable divider** between the side panel and the live preview (`#splitter`): min 400 px, the preview always keeps at least 300 px, remembered in `localStorage` (`pastecut.sideWidth`), double-click or Home resets to the default 520, arrow keys nudge it, the preview is click-through while dragging so a drag can never get stuck, window resize re-clamps, and it is hidden when the preview is hidden or the window is 900 px or narrower (stacked layout); (d) header buttons no longer wrap.

Tested in the sandbox (Remotion 4.0.547, real renders): 74 server checks (lanes have no overlapping clips, VideoPad self-check clean, offset = exact frames, bold font still has more ink than regular, loudness copy lands within 1.5 LU of target, undo/validation/path-traversal) and a Playwright click-through of every tab plus the new controls. **Not tested on Windows.** The Remotion Studio console message "Could not get original location of Sequence" also appears on the untouched base build in the sandbox; it is harmless.

## 2g. Just changed (UI port: home page, guide, appearance, glass)

Web-only change (no server change, BUILD stays 15). The user and Gemini redesigned the UI as a single mock file (`pastecut.html`); it is now ported into `web/` for real.

1. **Port.** `index.html` / `style.css` are the new design. The mock's fake `fetch`/`EventSource` layer was NOT carried over; the real `app.js projects.js voice.js sfx.js music.js` are unchanged and every original control id is present (diffed: none missing; Gemini only reordered cards and collapsed some into `<details>`). New: `ui.js` (views, Director-Bot, Appearance), `glass.js`, `guide.js`, `logo.png` (extracted from the mock's inline image).
2. **Bug fixed: the project "..." menu was cut off.** Cause: `.top` had `overflow-x:auto`, which clips absolutely positioned children. The bar now wraps instead of scrolling, sits at `z-index:40`, and `.menu-pop` is opaque. Tested at 1440/1100/820/600 px.
3. **Bug fixed: home page was skipped on load** in the mock (project list filling counted as "new project"). Now only a project created or imported from the home page opens the workspace (`enterOnNewProject` in `ui.js`).
4. **Guide page** (`#guideView`, content in `web/guide.js`, edit the `SECTIONS` array). Reached from: home "Guide" and "Read the guide", the project "..." menu ("Guide & help"), Appearance ("Open the guide"), the `?` key, and `#guide` / `#guide/<section>` links. Nothing was added to the workspace top bar. Has a contents list, search, and a final "Ask an AI anything" section: zip the folder (leave out `keys.env`, `engine/node_modules`, `models`, `venvs`, renders/exports), drop it into an LLM, with a copyable starter prompt. Esc goes back.
5. **Appearance** (`ui.js`, localStorage `pastecut.shape|theme|accent|glass|tint`): new **Style** switch: *Rounded (pills)* default, or *Sustainable (straight edges)*: square corners, solid colours, system fonts (the Google Fonts link is removed/never added), no blur/shadows/animation/orbs/bot, glass settings ignored. `data-shape` on `<html>` is set by an inline script in `<head>` before first paint.
6. **Real liquid glass.** Levels: Solid, Frosted, Matte (default, 2), Liquid (3), Pure (4). Levels 3-4 use `glass.js`: per glass surface it draws a rounded-rect displacement map to a canvas, builds an SVG `feDisplacementMap` filter (3 channels, slight colour fringe) and sets `--lg-url`; `style.css` applies it via `backdrop-filter`. Chromium only (Chrome/Edge); other browsers get the same glass without bending. Backdrop gets a faint grid and brighter blobs at 3-4 so the bending is visible. Dialogs never drop below 60% opacity.
7. **Tested** (Playwright against the real server with the engine installed): home/guide/appearance controls, every project-menu action, 4 window widths, all 8 tabs with every button clicked (no page errors), paste then Apply then composition listed then Undo, SFX starter sounds, Music import, both styles, light theme. Not tested: real Windows/Firefox/Safari, Install deps button (run once manually in the sandbox: `npm install` works), voice engine installs, renders (sandbox cannot download the headless browser).

## 2h. Just changed (Phase H, Three.js, build 16)

User asked for "the next phase" with no reports, so no questions were asked. Opt-in only: a plain project and the base engine are unchanged until the user clicks Install.
1. **Install 3D support** (Files > Phase G > "3D with Three.js"): `POST /api/phase-g/install-character-package` with `name:'three'` installs `@remotion/three@<engine Remotion version>`, `three@0.180.0`, `@react-three/fiber@9.4.0` (React 19 needs R3F 9) and `@types/three@0.180.0` as a dev dependency. Pins live in `THREE_PINS` in `server.js`; they were tested together on Remotion 4.0.547. `packages.three` in `/api/phase-g/state` is true only when all three are present.
2. **Copy 3D example**: a `Spin3D` composition (cube plus orbiting sphere, all from `useCurrentFrame`). Source text is `THREE_EXAMPLE` in `web/app.js`.
3. **Primer** (`prompts/PRIMER.md`): new 3D bullet (one `ThreeCanvas` with explicit width/height, frame-driven only, no `useFrame`/controls/clocks/random, textures through `useLoader` + `staticFile`, lights, keep it light for CPU, one canvas at a time).
4. **WebGL mode**: `settings.glMode` in `pastecut.json` (`POST /api/three/gl-mode`). `auto` (default) adds `--gl=angle` to renders and stills only when a composition imports `@remotion/three`; otherwise no flag, exactly as before. Other values: angle, swangle, egl, swiftshader, vulkan, angle-egl (allowlist). The alpha test overlay never gets a flag. `glFlag()` is the single place.
5. **Test speed** (`POST /api/three/benchmark`): one untimed warm-up render (bundling), then 30 frames with `swangle` and with `angle`, temp files in `renders/.bench` (deleted), result saved in `settings.threeBench` and shown under the card.
6. **Credit "Made by altzotify"** (github.com/altzotify-cell): home footer, Appearance dialog, an About section at the end of the guide, the start-up banner, `package.json` author, and the top of GUIDE.md, HANDOFF.md, gameplan.md, REVIEW_NOTES.md. Keep it when editing those files.
8. **Refresh timing** (Files > Phase G, next to Create scenes from voice; `POST /api/phase-g/refresh-scene-timing`, build 17): re-reads `voice.generated.ts` and, for every scene with a `// pastecut-scene:` marker, sets `durationInFrames` in its `meta` to ceil(segment seconds x the scene's own fps). Only that number is rewritten, so scenes the user or an LLM rewrote keep their code. One undo snapshot. Reports updated scenes (old to new frames), scenes whose segment no longer exists (left alone), and scenes where `durationInFrames` could not be found. Tested with a fixture timeline: no change on a repeat click, one changed length updated, a hand-edited scene kept its edit, an orphan reported. Not tested on a real voiceover or on Windows. Not done: updating the placeholder text or adding scenes for new segments (Create scenes does that).
7. **Verified** on Remotion 4.0.547 in the sandbox (no GPU): install through the real API, example type-checks and renders (still and mp4), texture loading renders, both `angle` and `swangle` work, speed test returns numbers (swangle 8.2 s vs angle 7.9 s for 30 frames: no GPU here). **Not verified:** Windows, a real GPU, egl/vulkan/angle-egl/swiftshader, Studio preview of 3D in the browser (the Studio uses your own browser's WebGL).

## 2i. Just changed (test controls removed, build 18)

User ran the Windows tests (log attached in chat) and asked to remove the test stuff from the UI.
- **Removed from the UI:** the Render tab card "Transparent overlays: test your editor first" (Make a test overlay, Open test folder, "Works in VideoPad/Premiere" buttons; Phase B was confirmed on Windows) and **Test speed** in Files > Phase G > 3D (Phase H; the user's laptop has no GPU). Matching text removed from the guide, GUIDE.md and the format hints. The **WebGL mode** select stays (Auto is fine without a GPU).
- **Removed from the server:** `POST /api/three/benchmark` and `three.bench` in the phase-g state.
- **Kept on purpose (not visible in the UI any more):** `POST /api/render-test-overlay`, `POST /api/alpha-result`, `alphaResults` (old saved results still tick the format list), the `alphaTest` render path. **Test word** (Voice tab pronunciation) is a real feature and stays.
- Windows result for Phase H from the user's log: install (`@remotion/three`, `three`, `@react-three/fiber`, `@types/three`) worked, Spin3D pasted and passed the check, rendered an MP4 with `--gl=angle` (headless shell downloaded on first render), and both benchmark renders worked. No GPU, so no speed difference to report.
- **Seen in the same log, NOT fixed (needs the user's files):** in the project `pastecutpromovid` every check reports `src/lib/voice.tsx(97,5): TS2698 Spread types may only be created from object types`. Fresh projects (`three.js check`) check clean, so it is that project's own old `voice.tsx` or `voice.generated.ts`. It is a warning (only the pasted file can fail a paste), but it makes the check say "exited with code 2". Ask the user for those two files (or the first 15 lines of `voice.generated.ts`). Also the user's own composition threw `durationInFrames must be positive, but got -131` (a `<Sequence>` in an LLM-written scene), not a Pastecut bug.

## 3. Verified / not verified

**Verified on a real Remotion 4.0.547 install (Linux sandbox, bundled ffmpeg):** import of 25 sounds from 6 zips plus a duplicate extracted folder (dedupe, ids, categories, CC0 detection), re-import skips all, delete (single, many, pack), cue edits land in the file and type-check, trim into cue, LLM list, paste warnings for unknown ids, a real h264 render with the audio peaks at 1.51 s / 2.50 s for cues at 1.5 / 2.5 and a muted cue silent, 30-step Playwright click-through of the tab (all pass), starter sounds.

**Not verified:** real Kenney files (fixtures were generated tones with Kenney-style names, so categories/ids for unusual real names may need small tweaks); Windows paths with spaces or `%USERPROFILE%`; SFX clip start/volume in Premiere/VideoPad after the `gain` change (user does not know; treat as fine unless reported); URL import (yt-dlp not installable here, only the URL rejection path ran); token count for about 500 real sounds.

## 4. Windows checklist for the user

Phase H (new): Files > Phase G > 3D with Three.js. (1) Click **Install 3D support** (needs internet); the button should change to installed. (2) **Copy 3D example**, paste it in the Paste tab, Apply: does the preview show a spinning cube? Render it (MP4). (3) (Done by the user; the speed test was removed.) (4) If a 3D render is black or fails, change **WebGL mode** to `swangle` or `egl` and try again; report which one worked. (5) With a real voiceover and scenes made: change the voice text, regenerate, click **Refresh timing**: scene lengths should follow, with a status line listing them. (6) Check the credit line on the home page, in Appearance and at the bottom of the guide.

Phase G (new): Files > Phase G. (1) Generate a voiceover, click **Create scenes from voice** twice: the second click must say nothing new. (2) Add a local font, click **copy usage**, use it in a composition: does the preview show it? Then delete it. (3) Add a reference image, click **copy snippet**, delete it. Also delete an image from the **Assets in public/** card (this failed before). (4) Click **Install Lottie** (needs internet): the label should change to installed; then try **Copy Lottie example** with a real `.json` in `public/`. Report anything that looks off.

Phase F: tested by the user, closed.

Older: Phases D and E were tested by the user (chat, build 12). Not tested by anyone: VideoPad/Premiere playback of the music bed with a start offset (leading silence), Phase E leftovers listed in section 5.





1. (Find Kenney packs + import: confirmed working by the user.)
2. **Copy list for LLM**, paste in a chat: does it read clearly? Does the token estimate under the title look OK?
3. Paste an LLM reply with an `sfx` list in Paste, then check **In this project**: change a volume, mute one, swap one, remove one; confirm the preview follows.
4. Scissors on a sound: trim, Save, then use it. Delete a sound and a whole pack.
5. Export tab with an SFX cue: does A3 / VideoPad track 3 have the sound at the right place and a sane volume?

## 5. Backlog

Phase G: refresh timing does not remove or rename scenes whose segment is gone; scene order/start offsets are not tracked.

Phase H: richer 3D starters (text extrusion, a GLB model loader example, camera moves); a Studio-side note when the browser has no WebGL; test speed for egl/vulkan.

Phase G: scaffolds are still plain placeholders (a title and the segment text); a richer scaffold (caption words, `useSegment`) or an "update scene timing" action when the voice changes; group fonts by family and weight (each file is its own family name now); reference notes or tags; one-click cleanup of scaffolds made by the old duplicate bug.

Phase F: more transitions on request (slide, fade through black, spin); a 'transitions' variant that sees both scenes (needs TransitionSeries from @remotion/transitions, not installed); animated GIF previews instead of stills.


Phase E leftovers: music `from` (skip intro) in export; a level meter in the music player; word-synced ducking in the export (it detects silence in the voice files, fine for now); a small CC0 starter music list; Export tab visual pass (selects are narrow beside the preview pane).


Should: choose categories for the copied LLM list; rename or recategorize a sound in the UI (backend `update` supports it); bulk tag edit; long-source zoom in the trimmer. Could: duplicate detection across packs, licence filters, undo inside the trimmer, preview against the video. Export: re-verify SFX clip start times and bus volume against Premiere and VideoPad (C2). Earlier Phase B backlog stays: warning when `meta.transparent` paints a full-frame background, GIF polish, estimated render time, word-synced overlay start times, qtrle path if VideoPad rejects PNG alpha (it does not: tested OK).

## 6. Contracts

- Build 17: new `POST /api/phase-g/refresh-scene-timing` returns `{updated:[{scene,from,to}],unchanged,orphaned[],unreadable[]}`.

- Phase H: `GET /api/phase-g/state` gains `packages.three` and a `three` object (`usesThree, glMode, glModes, compositions, bench`). New `POST /api/three/gl-mode {mode}` and `POST /api/three/benchmark {composition?}`. `POST /api/phase-g/install-character-package` accepts `name:'three'` (a group). `settings.glMode` / `settings.threeBench` in `pastecut.json`. Renders may carry `--gl=<mode>`.

- Phase G: scaffold compositions start with `// pastecut-scene: <segment id>` (idempotency marker; do not remove). `GET /api/phase-g/state` gains `packages:{lottie,rive,googleFonts}`. `POST /api/file-action` `delete` accepts media files under `public/` (still text-only for `src/` and for edits).

- Phase F: starter props changed as in 2d (Wipe/ShapeReveal/ColorFlood default `mode='inout'`; `duration` is per half). Projects that already copied the old starters keep working; use **update to latest starter**. `GET /api/phase-g/state` transitions gain `kind, desc, props, example, preview, differs`. `POST /api/phase-g/copy-transition` accepts `replace:true`.

- **Catalog entry:** `{id, file, src_key, pack, name, category, tags, duration, peak_s, loudness, gain, license, author, source, added, favorite}`. `vetted` removed (ignored if present). Ids unchanged: `<category>/<name>-NN`. Old entries (with `normalized/` files) keep working.
- **Cue literal:** `{at, id?, vol?, muted?, missing?}`. `muted` is new. `sfx_picks.json` is no longer read or written (old picks were never applied to renders; they are dropped).
- **`SFX_CATALOG`** entries: `{file, duration, peak_s, gain?}`.
- **API:** new `POST /api/sfx/{find-packs,import-path,upload,cue,llm-text,llm-file,delete(ids|pack)}`, `GET /api/sfx/import-status`. `GET /api/sfx/state` now also returns `cues, cueErrors, usage, job, packs, llm`. Removed: `POST /api/sfx/picks`. `POST /api/sfx/import` is an alias of `upload`. `POST /api/sfx/trim` accepts `replace:{composition,index}`.
- Unchanged: render queue API, voice.json, project.json.

## 7. Code map

- `sfx.js` / `sfx_url.js` / `web/sfx.js`: the SFX library (all of C1). `server.js` exposes `snapshot` on ctx for cue edits.
- `server.js`: HTTP server, parse/apply, snapshots, registry generator, render queue (`RENDER_FORMATS`, `makeRenderSpec`, `wrapFramesToMov`, `completeRenderItem`, `runRenderItem`, `/api/render*`), SFX and music wiring, Phase G endpoints. Routes live in `api['METHOD /path']`.
- `projects.js`, `voice.js`, `exports.js` (Premiere XML, `.vpj`, overlays, tracks, final mix, mix preview), `sfx.js`, `music.js` (library + composition music), `literal.js` (shared literal parser and JSX inserter), `media.js`.
- `web/`: `ui.js` (views, appearance), `glass.js` (refraction), `guide.js` (in-app guide), `app.js` (shell, Paste, Ask, Files, Render), `voice.js` (Voice and Export tabs), `sfx.js`, `music.js`, `projects.js`, `index.html`, `style.css`.
- `templates/project-base/` (now includes `src/lib/layout.ts`), `library/`, `prompts/PRIMER.md`.

## 8. Pitfalls

- Bundled ffmpeg is a stripped build: no `alimiter`/`alimit`/`acompressor` (final mix must not use them; loudnorm limits the peak), no raw/f32le muxer (decode audio to `-f wav -` on a pipe), no `anoisesrc`, `tremolo`, `afade`, `qtrle`, `alphaextract`, `overlay`, `geq`, `extractplanes`, rawvideo muxer. It has `png` encoder, `volume`, `loudnorm`, `silencedetect`, `scale`, `crop`. Fades use `volume='expr':eval=frame`. Use PNG output for pixel checks. VP9 alpha needs `-c:v libvpx-vp9` to decode.
- Windows `spawn` with `shell:true` needs one pre-validated string; never pass raw user text. Commands run `node <engine>/node_modules/@remotion/cli/<bin>` by path.
- `pkill -f "node server.js"` kills your own shell; use `kill $PID`. Start, test, kill in ONE call.
- The sandbox needs `PASTECUT_BROWSER=/opt/pw-browsers/chromium-1243/chrome-linux64/chrome` for renders and `NODE_PATH=$(npm root -g)` for Playwright. Engine installs now work (network on).
- Test renders add a test composition to the registry; remove it and regenerate `registry.generated.ts` before zipping.
- Zip excludes `node_modules`, `projects/node_modules` (link), `venvs`, `.history`, `renders/*`, `exports/*`.
- Parser accepts raw code without fences when it starts with `// FILE:`. Never use an API to search or download sounds.
