# HANDOFF: Pastecut (build 7, Phases A–G implemented)

## BUILD 7 STATUS
- **Phase A:** multi-project + safe apply (see detailed notes below).
- **Phase B:** render upgrades are included in the supplied Phase B base.
- **Phase C:** local SFX library, stable IDs, starter synthesis, scan/import, audition/vetting, cue discovery/validation, project-local sound copies, `SfxTrack`, trim waveform/selection/fades, and A3 export tracks are implemented in this build.
- **Phase D:** captions and pronunciation dictionary are implemented in the Voice tab, including per-segment caption presets, SRT/VTT export, imported-media transcription hooks, TTS-only pronunciation respelling and timed-word alignment.
- **Phase F:** optional URL import for missing sounds is implemented.
- **Phase G:** voice scene scaffolds, reusable transition/lower-third components, optional character packages, reference media, local/Google font helpers and render quick presets are implemented.
- **Phase E:** local Music Library (catalog IDs, import/scan, audition, license metadata), speech-aware music ducking, two-pass loudness mastering and optional `media/final_mix.wav` export are implemented.
- **Verification status:** `node --check` passes for the server, SFX, export and browser modules. Fake Kenney-pack scan verified stable IDs, 48 kHz stereo normalization and repeat-scan idempotence; waveform peaks/zero crossings and trimming with fades passed; a test export produced an XML document that parsed, a VideoPad project with no self-check problems, an A3 SFX clip, and an attribution `credits.txt`. HTTP tests confirmed starter generation, prompt catalog injection and unknown-ID/volume warnings. The sandbox browser blocked localhost navigation, so the interactive browser pass, real Remotion preview/render, Windows drag behavior, and real Premiere/VideoPad import still need the user's machine verification.

### Phase E implementation map
- `music.js`: shared `library/music/` catalog, stable `music/<slug>-NN` IDs, manual pack scanning, local import and 48 kHz stereo / -18 LUFS normalization, license and author metadata, favorites and safe catalog lookup.
- `web/music.js`, `web/index.html`, `web/style.css`: Music Library tab with import, scan, audition, metadata editing and favorites. The Export tab can select shared Music Library tracks or existing project assets.
- `exports.js`: optional `final_mix.wav` generation. Voice activity is detected locally with FFmpeg `silencedetect`; a smoothed attack/hold/release gain envelope ducks only the music bed. The mixed output is mastered to the selected LUFS target (default -14 LUFS, -1.5 dBTP ceiling) using two-pass `loudnorm` when measurements are available. Existing separate Premiere/VideoPad tracks are retained.
- Music is never fetched online. Imported tracks default to `unknown` license; manually scanned pack files remain `unverified` until the user records the license. The app does not imply that unknown/unverified music is cleared for publishing.

### Phase E verification
- `node --check` passed for all shipped JavaScript modules.
- Generated local test voice, music and video fixtures. Export produced a valid `final_mix.wav`, Premiere XML and VideoPad VPJ; VideoPad self-check returned no problems.
- FFmpeg measured the final mix at -13.99 LUFS against the -14 LUFS target. A 220 Hz music-component check measured about 0.41 amplitude during speech versus the post-speech return window, confirming that ducking lowered the music.
- Music import test created a stable catalog ID, normalized the track, exposed it in Export state and successfully selected it for an export.
- Browser Playwright/UI interaction, Windows file-picker behavior, and real Premiere/VideoPad import remain to be verified on the user's machine.

### Phase C implementation map
- `sfx.js`: shared catalog under `library/sfx/`, pack scan, generated starter sounds, import, waveform peaks/zero-crossings, trim, cue collection, stable catalog IDs, prompt hook, project-specific `src/sfx.generated.ts` and `public/sfx/` copies.
- `templates/project-base/src/lib/sfx.tsx`: `SfxTrack` with peak-aligned cue playback.
- `web/sfx.js`, `web/index.html`, `web/style.css`, `web/app.js`: SFX Library tab, search/filter, audition, vetting, edits, favorites, needs-a-sound list, cue picks/volume/mute, import and waveform trimmer.
- `exports.js`: Premiere A3 and VideoPad audio track 3 SFX clip export. Separate mode retains voice A1 and music A2.
- `server.js`: optional module wiring and unknown-ID paste warnings. SFX failures do not stop Pastecut.

### Phase C caveats
- Pack downloads are intentionally manual. No API sound search/download was added. Scanned packs carry a “verify pack license” marker until the user confirms the actual license in the catalog.
- Cue timing is numeric seconds from composition start; `at` means the loudest peak, not file start. Word/segment cue timing is not implemented in this phase.
- The trimmer accepts a maximum 6-second selection by default (override available in API), uses local ffmpeg, and normalizes to the library target. Waveform snap uses decoded zero crossings. The Export tab exposes an SFX bus-volume control (default 0.4), multiplied by each cue's volume.
- The generated starter set is deterministic and local. The user can regenerate it from the SFX tab.

---
# HANDOFF: Pastecut (build 7, Phases A–G done)

## BUILD 7 STATUS (read this first; older sections below still describe build 5 and say `project/`)

**Done: Phase A (multi-project + safe apply), Phase B (render upgrades), Phase C (SFX), Phase D (captions/pronunciation), Phase E (audio mix), Phase F (URL import) and Phase G (creative extras) are included in this package. Phase G real-browser/Remotion checks still need a Windows pass. Phase H (Three.js) is not started.

Path map (supersedes the old paths in sections 1 to 6; current build 7):
| Old (build 5) | Now (build 6) |
|---|---|
| `project/` | `projects/<slug>/` (the ACTIVE project; `pastecut.json` holds `active` and `settings`) |
| `project/node_modules`, `project/package.json` | `engine/` (one shared install). `projects/node_modules` is a junction/symlink to it. Each project has a tiny `package.json` with no dependencies so Remotion treats the project as its root. |
| `renders/`, `exports/`, `.history/`, `voice.json` | inside each project |
| `voices/` (reference voices, `profiles.json`) | `library/voices/` (shared) |

Code map: `projects.js` (folders, project.json, brand kit -> `src/lib/theme.ts`, migration, zip export/import, engine link), `zip.js` (dependency-free zip), `templates/project-base/` (new-project skeleton; `Root.tsx` and `index.ts` are rewritten from it on every start), `server.js` (`setActive`, `stagingCheck`, `analyzeClashes`, `/api/projects/*`), `web/projects.js` (switcher, New dialog, Project card). `voice.js`/`exports.js`/`media.js` read the project through `ctx.PROJECT` / `ctx.RENDERS` getters (never cache them); register `ctx.projectHooks` to react to a switch; `ctx.mediaDirs` values may be functions.

Behaviour added:
- Id clashes: checked at parse time (`/api/parse`, re-checked by `/api/clashes`) and again in `/api/apply` (`idAction`: replace | keep | skip is the client's job). Illegal id characters are rewritten. `genRegistry` skips the NEWER of two same-id files and reports `registryWarnings`. `Root.tsx` also guards at runtime.
- Safe apply: write -> (await npm install in `engine/` if `NPM:` lines) -> `stagingCheck` (ids; `tsc --noEmit`, errors only count when they are in the written files or Pastecut's generated files, other errors are warnings; optional "deep check" = `remotion compositions`, setting `deepCheck`, default off) -> automatic rollback via `restoreSnapshot`, response `{ok:false, rolledBack, errors, culprits, fixPrompt}`. Client offers Copy fix prompt, Apply anyway (`anyway:true`), Apply with the culprit disabled (`disable:[path]`).
- Commands run `node <engine>/node_modules/@remotion/cli/<bin>` and `typescript/bin/tsc` by path (npx would not find the shared install), with `--public-dir` pointing at the project.
- Migration (`projects.migrate()`): on first start, an old `project/` becomes `projects/default`, node_modules and package.json go to `engine/`, renders/exports/.history/voices are moved, a backup of the old project (without node_modules) is kept in `backup-build5/`.

**NOT verified here (this sandbox had no network, so Remotion could not be installed):** everything that needs the real packages. Tested instead against a stub `@remotion/cli` and stub `tsc` (plumbing only). Please verify on a real install, in this order, and use the Files tab > Project > "Check setup" button first:
1. Remotion Studio, `tsc` and the bundler find React/Remotion through the `projects/node_modules` link (the `remotion.config.ts` webpack override is the fallback). If Windows junction creation fails, the log says so.
2. `--public-dir=<abs path>` and a package.json-less/tiny-package.json project folder: assets in `public/` must load in the preview and in renders.
3. `remotion compositions src/index.ts --public-dir=...` output when two ids clash (deep check parses only the exit code and file names it finds in the output).
4. A real render lands in `projects/<slug>/renders/`.
5. Upgrade path: extract the build 6 zip over a build 5 folder (or copy `project/`, `renders/`, `voices/` next to the new files) and start; the migration should run.

Tests (scratchpad, not shipped): 81 HTTP checks (migration, clashes, rollback, deep check, project create/duplicate/rename/zip round trip/trash, isolation, voice + export per project) and a Playwright UI pass. Recipe: build a fake build 5 folder, overlay build 6, stub the CLI/tsc in `project/node_modules`, create `venvs/core` with `python3 -m venv` for the tone engine, `PASTECUT_TEST_ENGINE=1 NO_OPEN=1 PORT=... STUDIO_PORT=... node server.js`.

Phase B implementation in this package:
- Transparent intent reads `meta.transparent: true`; Render Background supports Auto / Opaque / Transparent. Alpha outputs: ProRes 4444, VP9 WebM, PNG sequence, and Color + matte (ProRes alpha plus an `alphaextract` MP4 generated by the bundled ffmpeg).
- Render packs persist in each project's `render-packs.json`.
- Batch queue runs sequentially, reports progress, continues after failed items, supports cancel and skip-existing. Batch output names are stable so a resumed batch can skip completed files.
- Aspect variants use Remotion `--width` / `--height` overrides; the Preview variants action renders frame-zero PNGs into a contact-sheet grid.
- Finished renders are listed recursively, including batch subfolders.

Tests run in the authoring sandbox used a stub Remotion CLI/engine: API tests covered pack save, alpha command construction, auto-follow of `meta.transparent`, batch sequencing, stable skip-existing, variant stills, PNG sequence paths, and continued queue execution after an invalid item. The Color + matte post-step was also exercised using a generated ProRes 4444 alpha test clip and system FFmpeg; `ffprobe` confirmed the matte is H.264/yuv420p and the color master retains an alpha pixel format. **Not verified with a real Remotion install:** actual Remotion rendering and pixel alpha from its bundled compositor, real width-height override rendering, bundled ffmpeg `alphaextract` (the sandbox test used system ffmpeg), Chromium UI/preview render, and Premiere / VideoPad compatibility. A Playwright UI attempt was blocked by the sandbox Chromium policy (`ERR_BLOCKED_BY_ADMINISTRATOR`), so the UI still needs a Windows pass. Run Files > Project > Check setup, then verify a real alpha ProRes, VP9 alpha, PNG sequence, matte pair, and one variant render on Windows.

Next: Phase H (Three.js), after Phase G real-Remotion and Windows UI verification. Remember: keep `BUILD`/`WEB_BUILD` matched (currently 7), every POST needs `x-pastecut: 1`.

---

# (older notes, build 5) Voice + Export module

Drop this zip into a new chat and say: **"Read HANDOFF.md and continue with step 1."**
(If you also have `RecapStudio-full-R7b-sound-shelved.zip`, attach it too. It is the reference, but the key parts are already excerpted in `reference/`.)

## 0. Context

Pastecut is the user's local Remotion studio: paste LLM code, preview, render (see `GUIDE.md`, `server.js`, `web/`).
The user is on **Windows**, uses Gemini/Claude/ChatGPT in the browser, wants everything **free and local**, and loves it.
They asked for an **optional Voice module** (like Recap Studio's): all Recap Studio TTS engines and voices, very customizable, plus **Premiere XML and VideoPad .vpj export**. **No sound effects.** Voice must be optional: Pastecut works exactly as before if it is never touched.

**The version the user is running today is build 4 and works. Nothing new is wired into `server.js` yet**, so this zip still runs exactly like build 4. The new files are present but not connected.

## 1. What exists (new files)

| File | State |
|---|---|
| `media.js` | Written. ffmpeg/ffprobe discovery (Remotion's bundled compositor binaries first, PATH fallback), `ff(args)`, `probe(file)`. Syntax-checked only. |
| `voice/engine.py` | **Tested** (via the hidden `tone` test engine): JSON-lines daemon with `status`, `edge_voices`, `say_raw`, `words`, `quit`. Handles edge, kokoro (blend, pauses), chatterbox + pocket (via `tts_worker.py` in their own venvs), chunking, `[pause]`/`[long pause]` tags, reference-voice resolution, word boundaries shifted across chunks. |
| `voice/tts_worker.py` | Copied from Recap Studio unchanged (Chatterbox/Pocket worker). |
| `voice/setup_voice.py` | **Dry-run tested.** Non-interactive port of Recap's `setup_engines.py`. `--engines edge,kokoro,pocket,chatterbox,whisper --variants nano,turbo,english,multilingual --gpu auto|yes|no`. Writes `models/engines.json`. |
| `voice.js` | Written, **NOT run yet**, syntax-checked. The whole Node side: settings schema/sanitizers, `keys.env` read/write (values never sent to browser), Daemon class, text/tag prep, ElevenLabs + MiniMax calls with key rotation, `finishAudio` (ffmpeg), word-timing align/even, segment generation job with cache signature, manifest, `src/voice.generated.ts` writer, full-voiceover concat, presets, reference-voice upload, all `/api/voice/*` endpoints, prompt hook. |
| `exports.js` | Written. **Verified:** JS-built `.vpj` passes both my JS `checkVpj` and **Recap Studio's original Python `check_vpj`** (0 problems); Premiere XML is well-formed. Endpoint code (`/api/export/*`) NOT run yet. |
| `vpj_template.json` | The known-good VideoPad template strings extracted verbatim from Recap's `recap.py`. |
| `reference/` | Excerpts of Recap Studio: Kokoro voices/Edge lists/defaults (`recap_voice_lists_and_defaults.py.txt`) and its voice-settings UI (`recapstudio_voice_settings_ui.js.txt`) to model the front-end on. |

## 2. Contracts (keep these consistent)

**Voice profile** (`project/voice.json` > `profile`, presets in `voices/profiles.json`):
`{engine: edge|kokoro|chatterbox|pocket|elevenlabs|minimax, tts: {...flat Recap-style keys, see DEFAULT_TTS in voice.js}, common: {normalize, lead, tail, tag_mode: perform|strip, format: wav|mp3, timing: auto|even, whisper_model, language}}`.
`project/voice.json` = `{profile, segments: [{id, text, pause_before?}], gap}`.

**Outputs:** `project/public/audio/<id>.wav|mp3`, `public/audio/_manifest.json` (`{id: {sig, file, seconds, words:[{w,s,e}], method: engine|whisper|even}}`), `public/audio/_voiceover_full.wav`, and generated `project/src/voice.generated.ts`:
`export const voice: {gap, total, segments: [{id, text, file:'audio/x.wav', start, seconds, end, words}]}` (all **seconds**).
Default final format is **WAV** (see pitfalls).

**Export tracks:** V1 = rendered video from `renders/`, A1 = voice (one stereo 48k WAV per segment, padded to whole frames, plus one Premiere marker per segment), A2 = music bed (looped, faded with `volume` expression). Everything is copied into `exports/<name>-<stamp>/media/`.
Audio modes: `separate` (voice + music tracks; video imported picture-only), `embedded` (use the render's own audio; needs a render made without Mute), `none`.

**What `voice.js` and `exports.js` expect from `server.js`** (this is step 1 below). `init(ctx)` where:
```js
ctx = { api, log, sse, emitStatus, HttpError, readJson, ROOT, PROJECT, RENDERS, startJob, jobs,
        killTree, openInOs,
        media: require('./media')(PROJECT),
        statusHooks: [], promptHooks: [], onShutdown: [], mediaDirs: {} }
const voice = require('./voice')(ctx);          // returns { daemon, timeline() }
require('./exports')(ctx, voice);
```
`api[...]` handlers have signature `(req, res, url)` and return JSON (same as existing handlers).

## 3. STATUS: steps 1 to 5 are done (build 5). Only the items under 'Not verified here' remain.

Not verified here (sandbox had no internet): `npm install`/`tsc` on `project/src/lib/voice.tsx` (it transpiles cleanly but was not type-checked against Remotion's types), a real Remotion render with `--muted`, a real Premiere/VideoPad import, and the real engines (Edge, Kokoro, Chatterbox, Pocket, ElevenLabs, MiniMax). Tested with the hidden `tone` engine, lavfi test video, Playwright UI pass.

## 3a. Original TODO list (kept for reference)

1. **DONE (build 5, smoke-tested): Wire into `server.js`** (bump `BUILD` and `WEB_BUILD` in `web/app.js` to 5 so a stale server shows the yellow bar):
   - build `ctx` as above, after `api` is defined and before `server.listen`; call `genRegistry()` unaffected.
   - `status()`: `for (const h of ctx.statusHooks) Object.assign(out, h())`.
   - static: `/media/<dir>/<file>` for each `ctx.mediaDirs` prefix (`/media/audio/`, `/media/lab/`, `/media/voices/`, `/media/exports/`); resolve inside the dir only; reuse `serveFile` (has Range support).
   - `shutdown()` and the `exit` handler: run `ctx.onShutdown`.
   - `PROTECTED` set: add `src/voice.generated.ts`.
   - `primer()`: replace `{{VOICE}}` with `ctx.promptHooks.map(f=>f()).filter(Boolean).join('\n\n')` (add the token to `prompts/PRIMER.md` too); `buildPrompt()` (non-full) should append the same text.
   - `POST /api/cancel`: also allow job `voice-setup`.
   - `POST /api/render`: accept `muted` -> `--muted` (so the picture can be rendered silent for editors).
   - `.gitignore`: add `keys.env`, `venvs/`, `models/`, `voices/*` (keep `voices/profiles.json` out too), `exports/`, `.voicelab/`. Ship a `keys.env.example` with `ELEVENLABS_API_KEY=`, `MINIMAX_API_KEY=`, `HF_TOKEN=` (comma-separated lists allowed for rotation).
2. **Remotion helpers** `project/src/lib/voice.tsx` (+ stub `project/src/voice.generated.ts` so imports compile before first use; `voice.js` rewrites it at startup): `<Voiceover volume only/>` (a `<Sequence layout="none">` + `<Audio src={staticFile(file)}>` per segment at `Math.round(start*fps)`), `useSegment(id)` -> `{from, durationInFrames, localFrame, progress, activeWord}`, `secondsToFrames(s, fps)`, `<Captions id? style='karaoke'|'pop'|'plain' maxWords color highlight .../>` driven by `words`. Mention them in `prompts/PRIMER.md` (`{{VOICE}}` text is produced by the prompt hook already).
3. **Front end** (`web/voice.js` loaded after `app.js`; add tabs **Voice** and **Export** in `web/index.html`; add `tabHooks` support in `showTab` of `app.js`; add a "Mute audio" checkbox on the Render tab; side panel can widen to ~520px):
   - **Voice tab:** (a) Setup card: Python found? (`/api/voice/state`), engine checklist with sizes (Edge ~1 MB, Kokoro ~350 MB, Pocket ~1 GB, Chatterbox nano/turbo/english/multilingual, Word timing/Whisper), GPU select, Install button -> `POST /api/voice/setup`, log shows in the existing log panel (job `voice-setup`); API keys card (`POST /api/voice/keys`, show only "set (n keys)"). (b) Voice card: engine select + per-engine controls generated from a declarative schema (copy the controls/ranges/hints from `reference/recapstudio_voice_settings_ui.js.txt`): Edge (voice picker with "load all voices" from `GET /api/voice/edge-voices` + curated fallback, rate/pitch/volume), Kokoro (voice list from `reference/recap_voice_lists...`, voice 2 + mix %, speed, sentence/clause pauses), Chatterbox (variant, reference voice, language for multilingual, exaggeration, cfg, temperature, seed, speed, device, repetition penalty/top-p/top-k), Pocket (built-in voices or reference, temperature, LSD steps, EOS threshold, speed), ElevenLabs (fetch voices via `POST /api/voice/eleven-voices`, model, stability/similarity/style/speaker boost/speed; v3 works best at 0 / 0.5 / 1 stability), MiniMax (voice id, model text with suggestions, speed/vol/pitch). Common: normalize, lead, tail, tag mode, format, timing. Reference-voice manager (upload drop zone -> `POST /api/voice/ref-upload?name=`, list, play via `/media/voices/`, delete). Presets (save/load/delete -> `/api/voice/preset`). Voice Lab: textarea + Speak -> `POST /api/voice/say` -> `<audio src=url>`. (c) Script card: segments (id, text, optional pause_before), add / split pasted script on blank lines or `---`, reorder, delete, gap, per-segment status badge (ready/stale/missing) + play + error, Generate all / Generate stale / Cancel / Build one full voiceover file, total length. Save with `POST /api/voice/project`; refresh on SSE event `voice` (add `es.addEventListener('voice', ...)` and also handle `exports`).
   - **Export tab:** pick a render (`GET /api/export/state`), show probe info (`/api/export/probe`), checkboxes Premiere / VideoPad, audio mode, include voice, music file + volume + fades, name, **Build** (`POST /api/export/build`), show warnings/problems, list recent exports, Open folder (`/api/export/open`). Include short import instructions (Premiere: File > Import; VideoPad: Open Project > "Try Load").
4. **Docs:** extend `GUIDE.md` (Voice + Export sections, API keys, engines table, the free/paid note, Chatterbox needs Python 3.11, Pocket cloning needs HF token), update `PRIMER.md`, update `GUIDE` troubleshooting.
5. **Tests** (see recipes below): tone-engine end to end through HTTP; `finishAudio` timing; manifest cache (second Generate is a no-op); word timing align cases; export build on a lavfi test video; run Recap's `check_vpj` on the output; muted render; Playwright UI pass. Then re-zip (without `node_modules`, `venvs`, `.history`, `renders/*`, `exports/*`).

## 4. Pitfalls learned (do not rediscover)

- **Remotion's bundled ffmpeg has no `afade` filter.** Fades use `volume='expr':eval=frame`. It does have `atempo`, `loudnorm`, `adelay`, `apad`, `anullsrc`, `concat`, `libmp3lame`.
- **MP3 output through that ffmpeg prints dts warnings** (file is fine). Default to **WAV** (exact length, editors like it); MP3 stays an option.
- Premiere audio clips are written stereo/48 kHz/16-bit WAV padded to whole frames, matching Recap's approach.
- Edge-TTS `boundary="WordBoundary"` may not be honored by newer `edge-tts`; code falls back gracefully and timing falls back to Whisper (if installed) then an even estimate.
- Chatterbox needs **Python 3.11 (or 3.10)**; Nano needs the GitHub `master` build (handled in setup). Pocket TTS voice cloning needs a free Hugging Face token (+ accepting the model terms).
- A reference voice should be a clean mono 16-bit WAV, 5-15 s; non-WAV uploads are converted.
- Windows: `spawn` with `shell:true` needs ONE pre-validated command string (no raw user text); never pass user text to a shell.
- `pkill -f "node server.js"` inside the sandbox kills your own shell. Use `kill $PID`.
- Background processes do not survive between sandbox tool calls: start the server, run all tests, and kill it inside ONE bash call.
- Parser accepts raw code without fences (Gemini's copy button drops them) when it starts with `// FILE:`.
- The server is localhost-only, rejects bad `Host`/`Origin`, and requires `x-pastecut: 1` on POSTs. Keep that for new endpoints (the front-end `api()` helper sends it; raw uploads must send it too).
- Always bump `BUILD`/`WEB_BUILD` when the API changes; the page shows a "restart the server" banner on mismatch.

## 5. Sandbox test recipes

```bash
cd PasteCut/project && npm install --no-audit --no-fund          # Remotion + bundled ffmpeg (~30 s)
# fake voice with no models/internet: hidden "tone" engine
mkdir -p ../venvs/core && python3 -m venv ../venvs/core           # core venv; stdlib is enough for the tone engine
PASTECUT_TEST_ENGINE=1 NO_OPEN=1 PORT=3333 node ../server.js &    # then curl the /api/voice/* endpoints with -H x-pastecut:1
# real render in the sandbox (Chrome can't be downloaded here):
PASTECUT_BROWSER=/opt/pw-browsers/chromium-1243/chrome-linux64/chrome
# UI tests: python playwright is installed (chromium at the path above).
```
Daemon-level test script idea: send `{"cmd":"say_raw","engine":"tone",...}` lines to `python3 voice/engine.py` with `PASTECUT_FFMPEG` pointing at `project/node_modules/@remotion/compositor-linux-x64-gnu/ffmpeg`.
Recap's original VideoPad validator: extract `check_vpj` from `/tmp/rs/_template/recap.py` (see how it was done: `exec` the function source with `re` in scope).

## 6. Not in scope

Sound effects (the user explicitly does not want them). Hyperframes backend. Desktop (Electron) app.


## 5. Phase D (build 6): captions and pronunciation

Implemented in this build: project caption presets (karaoke/pop/bold/clean/boxed/off), placement and portrait-safe defaults, per-segment style overrides, SRT/VTT generation from voice word timings, global + project pronunciation dictionaries applied only to TTS input, a pronunciation candidate scan/test action, and local Whisper transcription of imported audio/video into a timed voice segment. Imported speech audio is copied into the active project's `public/audio/` and included in the generated voice timeline.

Verification still needed on a Windows machine with the optional Whisper engine installed: transcribe a real audio/video file, inspect timing alignment, preview all six caption presets in Remotion, and import the generated SRT/VTT in an editor. `node --check` is the local syntax gate; a full Remotion `tsc`/render check requires the shared engine dependencies to be installed.

## Phase F (Build 6): optional SFX URL import
- Library > SFX Library includes an optional URL importer. It uses yt-dlp as an argument-array subprocess (never a shell command), downloads audio only to WAV, and immediately selects the imported item in the existing waveform trimmer.
- yt-dlp is detected on PATH or in `Pastecut/venvs/core`. The Install yt-dlp button creates that venv and installs `yt-dlp[default]`; no API key or paid service is used. ffmpeg comes from Pastecut's existing Remotion engine.
- URL-imported catalog entries retain `source_url`, default to `unknown (personal use)`, and are unvetted until auditioned. Trimming preserves the original URL and license on the saved derivative. The existing export credits reminder continues to warn about unknown licenses.
- URL import is optional: no yt-dlp installation is attempted at startup, and the rest of Pastecut remains available when it is absent.
- Phase F smoke test: URL-import status, rejection of non-HTTP(S) URLs, clear missing-yt-dlp handling, mocked yt-dlp download-to-catalog flow (including URL/license provenance), SFX state, and JS syntax checks. A live third-party download was not exercised in the build environment.


## Phase G (Build 7)
- Voice tab generated timeline can create one scaffold composition per voiced segment from Files > Phase G. Scaffolds include segment text, timing, id, duration and project dimensions.
- `library/transitions/` contains nine prop-driven starter components. Copy them from Files > Phase G into `src/components/transitions/`; the prompt primer lists their exports.
- Optional character packages install into shared `engine/` at the exact current Remotion version (4.0.547 in this archive). SVG rigs and sprite sheets remain dependency-free.
- Reference media uploads go to project `public/references/`; local fonts go to `public/fonts/` and regenerate `src/lib/fonts.generated.tsx`.
- Files > Phase G includes reference thumbnails and font listing. Render quick presets configure aspect-ratio batch variants, codec and output folder; they do not rewrite a composition's design.
- Validation run for this build: all shipped JavaScript passed `node --check`; all nine starter TSX components, a generated local-font loader and a generated scene scaffold passed TypeScript TSX transpilation. HTTP smoke tests passed for scene creation, undo, transition copying, reference/font uploads and reference thumbnail serving. Real Remotion preview/render and the Windows interactive UI still need the user-machine pass.
