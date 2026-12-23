# Timeline render (Phase 4)

Button: **🎬 Render** in the editor toolbar. API: `GET /api/timeline-render/plan?draft=0|1`, `POST .../start {draft}`, `GET .../status`, `POST .../cancel`, `POST .../clear-cache`. Output: `projects/<slug>/renders/timeline/timeline_<draft|final>_rev<N>.mp4` (N = document revision, so a file can always be traced to a state of the timeline). SSE event `timeline-render` carries the status.

## How a render works
1. **Plan** (`render/plan.js`, pure): the document becomes
   - **Lane A (ffmpeg)**: each footage/image clip becomes a cached full-frame segment (trim, speed, fit to canvas with black bars).
   - **Lane B (Remotion)**: each `scene` clip renders as an opaque mp4, each `overlay` clip as an RGBA MOV (PNG frames). Frames `in .. in+duration-1` of composition `clip.scene`. If the composition is shorter than the clip, the last frame is held (warning).
   - **Text**: titles and captions are burned in with one ASS file (libass). Draft adds a number on every footage/scene clip.
   - **Audio**: footage sound (unless the track is muted) and audio-track clips, trimmed, tempo-changed (`atempo` chain), volume, delayed, mixed (`amix normalize=0`), `alimiter`, AAC.
2. **Cache** (`projects/<slug>/.render-cache/`): file name = hash of what the clip's pixels depend on. Footage: source file fingerprint (size + mtime), in, length, speed, output size, fps, draft/final. Scene: composition file hash + hash of the project's shared `src/` files + frame range + size + fps. Draft and final share scene/overlay files. **Position, scale, rotation, opacity and transitions are not in the key** (applied at composite), so moving a clip re-renders nothing. Files unused for 14 days are removed at the start of a render.
3. **Composite** (one ffmpeg run): black canvas, every layer overlaid in track order (higher track on top) with its transform/transition, then the ASS, then the audio mix. Output is exactly the timeline length in frames.
4. **Estimate**: uncached frames ÷ rates. Rates start as defaults and are replaced by measured speeds (`.render-cache/stats.json`) after every render.
5. **Overlay alpha check**: the produced MOV is probed (must be RGBA) and a frame is sampled for transparent pixels. No alpha channel = the render fails with a plain message. Alpha present but fully opaque is only reported.

## Transitions (clip's "transition in")
`fade`/`dissolve`: fade in. `zoom`: grows from 40% to 100% while fading in. `slide`: slides in from the right. `wipe`: left-to-right reveal (ffmpeg `blend` with a moving edge, only evaluated while the wipe runs). The editor preview draws all five the same way. Titles and captions (burned with ASS) only get a fade for any transition (warning shown).

## Versions of the timeline (9:16 and others)
A version is a mini project in `projects/<slug>/variants/<id>/` (own `project.json` with its own width/height and timeline, own undo history). Media, scene source files and the render cache are shared with the project. Every `/api/doc*` and `/api/timeline-render/*` call takes `?timeline=<id>` (absent or `main` = the project's own). `POST /api/timelines/create {name,width,height,reframe}`, `POST /api/timelines/delete {id}`, `GET /api/timelines`.
Creating one copies the main timeline; with `reframe` (default) footage and images get `props.cover=1` (fill the frame by cropping; `props.focusX` 0..1 picks which part is kept), scale is reset to 1 and every clip is centred. Scene/overlay clips keep their own aspect and are fitted inside the frame (transparent bars for overlays). Version output: `timeline_<id>_<draft|final>_rev<N>.mp4`.
New clip props: `cover` (0/1) and `focusX` (0..1). Library files imported after a version was made are added to it when it is next loaded.

## Export to Premiere Pro and VideoPad (`POST /api/export/timeline {timeline?, premiere?, videopad?}`)
Writes `exports/<project>_<timeline>_rev<N>/` with `timeline.xml` (xmeml v4), `timeline.vpj`, `captions.srt`, `README.txt`, and `media/` (rendered scene/overlay files; for VideoPad also images and speed-changed clips, baked). Footage and audio are referenced in place with their in/out points; nothing big is copied.
- Premiere: one sequence with your video tracks in order, footage sound on its own audio lane per video track, audio tracks as they are, titles/captions and markers as sequence markers. Speed (Time Remap), scale/rotation/position (Basic Motion), opacity and audio level are written as FCP7-style effects.
- VideoPad: media + clips with in/out/offset on real tracks, passed through the existing `assembleVpj` and `checkVpj` self-check. Position/scale/rotation/opacity, speed on audio, transitions and "fill the frame" are NOT written (listed in the export warnings and README).

## Known limits (Backlog)
- Every scene/overlay starts its own Remotion bundle (about 6 to 10 s each). Batching several clips per bundle is the next speed-up.
- Scenes render at full size even for drafts (then scaled), because Remotion's `--scale` can give odd sizes.
- Text clips use ASS styling: close to the preview but not identical; fonts come from the system ("Arial" fallback).
- Premiere/VideoPad files were checked structurally (XML parses, counts and positions match, `checkVpj` passes) but never opened in the real programs (see HANDOFF 1c).
- Scenes in a 9:16 version are fitted inside the tall frame, not re-laid-out; a scene made for 16:9 shows with bars. Making scene compositions aware of the frame size is a later job.
- Loudness normalisation is not applied; the mix only has a limiter.
