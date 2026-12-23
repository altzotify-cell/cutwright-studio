# Footage assets API (Phase 2)

For an agent (or curl). Every POST needs the header `x-pastecut: 1`. Server: `http://localhost:3333`.
Frames are **timeline frames** at the project fps (`GET /api/doc` shows it). Times are seconds.

## Read the library first
`GET /api/assets/catalog` returns `text`: one plain-language line per asset (length, size, fps, audio, which analysis is ready,
transcript state, how many clips use it). Read that before editing. `assets` has the same data as JSON.
Add `?all=1` to include files that are in the library but not in the timeline.

## Ids
`vid_1`, `aud_2`, `img_3`. Never reused, even after a purge. Use them as `assetId` in `add_clip`.
The asset's length in timeline frames is its `durationFrames`; `add_clip` uses it when you omit `duration`.

## Import
- `POST /api/assets/import {"path": "C:\\Videos\\clip.mp4", "copy": false, "transcribe": false, "actor": "user"|"agent"}`
  Registers a file already on this PC. By default it is referenced in place (not copied): if you move it later, relink.
  `copy: true` copies it into `projects/<slug>/.assets/<id>/`. The same file imported twice returns the same asset (`duplicate: true`).
- `POST /api/assets/upload?name=clip.mp4[&transcribe=1]` with the raw file as the body (browser drag and drop). Always copied. Limit 40 GB.
Both return right after probing; the heavy work runs in the background (one job at a time). Poll `GET /api/assets/get?id=` or listen to SSE event `assets`.
Import goes through the command API (`register_asset`), so it appears in the journal and can be undone.

## Background steps (per asset, `steps` in the JSON: pending / running / done / failed)
- `media` (video): `proxy.mp4` (640 px wide or the source width if smaller, constant frame rate, keyframe every 15 frames) and thumbnails (one per second, or fewer for long files, max 160). Images get one thumbnail and a preview.
- `waveform`: `wave.bin`, one byte per 1/25 s (peak, 0 to 255).
- `scenes` (video): hard-cut and big-change times, found on the proxy.
- `subtitles`: looks for a trusted transcript without guessing: a `.srt/.vtt/.ass` next to the file (path imports only), then text subtitle tracks inside the file. Each is run through the trust gate.
A step that fails does not block the others. `POST /api/assets/reprocess {"id"}` retries failed steps (`"force": true` redoes everything). After a restart, interrupted steps resume by themselves.

## Look at the footage
- `GET /api/assets/frame?id=vid_1&frame=450&width=640` (or `time=15.0`) extracts one frame from the original (`source=proxy` for speed) and returns `{url}` under `/media/assets/<id>/frames/`. Seeking is frame-accurate for constant-frame-rate files. For variable-frame-rate sources the position can be off by a frame or two; the catalog says "variable frame rate" when that applies.
- `GET /api/assets/waveform?id=&from=&to=&points=200` peaks in 0..1.
- `GET /api/assets/scenes?id=` `[{seconds, frame}]`.
- Files: `/media/assets/<id>/proxy.mp4`, `/thumbs/0001.jpg`, `/wave.bin`, `/preview.jpg` (images).

## Transcripts and the trust gate
A transcript is trusted only if it passes structural checks (cues exist, in order, inside the video, sane density and speech rate, no mojibake, no vector-drawing "text", no repetition spam). Whisper output goes through the same gate plus three warnings from the model's own confidence (low average log-probability, loop-like compression ratio, probably-not-speech). A transcript that fails is stored but marked **NOT TRUSTED**; do not quote it as dialogue.
- `POST /api/assets/transcribe {"id", "whisper": true, "model": "tiny|base|small", "language": "en"}` runs local Whisper (needs the voice setup with the whisper engine; slow on a laptop, so it queues behind other work).
- `POST /api/assets/transcribe {"id", "subtitles": "C:\\subs\\clip.srt"}` gates a subtitle file you point at.
- `POST /api/assets/transcribe {"id"}` re-runs the free search (sidecar, embedded).
- `GET /api/assets/transcript?id=&from=&to=` cues (and word timings for Whisper) overlapping the span, with `trusted` and any `warning`.
Nothing is invented: when no source passes, the state is `needs_whisper`.

## Manage
- `POST /api/assets/remove {"id"}` takes it out of the timeline (refused with `in_use` while clips use it). Files stay.
- `POST /api/assets/register {"id"}` puts a library file back. `POST /api/assets/purge {"id"}` deletes its files (never the original of a referenced file; only when it is not in the timeline).
- `POST /api/assets/relink {"id", "path"}` points an asset at its moved source (refused if the length differs, so it cannot be a different file).

Document commands added in this phase: `update_asset` (name, path), `remove_asset`; `register_asset` accepts `info`.
