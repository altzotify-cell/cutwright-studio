# Timeline editor (Phase 3)

Open **http://localhost:3333/studio/** (or the "Editor" link in the main app). It is a React + Vite app in `ui/`; the built files in `ui/dist/` ship in the zip, so you do not need npm to use it.
To change the UI: `cd ui && npm install && npm run build` (or `npm run build:ui` from the project root). `npm run dev` in `ui/` gives hot reload on port 5173 and proxies `/api` and `/media` to 3333.

## Layout (CapCut-style top, Premiere-style bottom)
Media bin (left) · preview with on-canvas handles (centre) · Inspector / Notes tabs (right) · multi-track timeline (bottom, drag the thin bar above it to resize).
Track order top to bottom: video tracks (highest on top, it also draws on top), caption tracks, audio tracks.

## Shortcuts
Space play/pause · S split (selected clip, else the top clip under the playhead) · Delete remove · Shift+Delete remove and close the gap · Ctrl+Z undo · Ctrl+Y or Ctrl+Shift+Z redo · ← → one frame (Shift: one second) · Home/End · M marker · + / − zoom · Ctrl+wheel zoom at the pointer · Esc deselect.

## What the UI does
- Everything goes through `POST /api/doc/command` as `actor: "user"`. The UI holds no copy of the truth: after each command it reloads `/api/doc`; an SSE `doc` event (from the agent or another tab) reloads it too.
- Drag a clip to move it (also between tracks of the same kind), drag its edges to trim. The server does the snapping and refuses overlaps; refusals show as a red message.
- Drag from the bin onto a lane (kind must match), double-click or "+" to add at the playhead. If the lane is busy the clip goes to a free track, or a new one is made.
- Files dropped on the bin are uploaded (`/api/assets/upload`); a path box imports in place.
- Preview plays the 640 px proxies with `<video>`/`<audio>`, in step with the playhead. Titles and captions are drawn live. Scene and overlay clips auto-render fast preview plates in the background (reusing full cached plates when available, with transparent VP9 WebM for overlays) and swap live over SSE without page reloads or preview restarts.
- The agent's pending proposals show as dashed yellow ghost clips (for `add_clip`) and in the Notes tab with Accept / Reject. A 🔒 on a clip means the agent may not change it.

## Server additions in this phase
`audio.m4a` is made for audio-only assets (browsers cannot play WAV/FLAC/etc. reliably from arbitrary sources); `POST /api/assets/audio-preview {id}` makes it for older imports; asset JSON has `audio`. `/studio/` serves `ui/dist`.

## Phase 4 additions in the editor
- **Timeline** selector (toolbar): Main or a version. "＋ 9:16 version" copies the timeline into a vertical cut that fills the frame; each version has its own undo and its own render. "🗑 Version" deletes it.
- Inspector: "Fill the frame (crop the edges)" with a left/right crop focus for footage and images. Transition type (none, cut, fade, dissolve, wipe, slide, zoom) is drawn in the preview.
- **🎬 Render** dialog: draft/final render, plus "Open in another editor" (Premiere XML and VideoPad project).
