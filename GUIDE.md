# Cutwright Studio Guide

> Built on [Pastecut](https://github.com/altzotify-cell) by altzotify.

Cutwright Studio is a **local-first video studio** with a multi-track timeline editor that **you and an AI agent operate together on the same project**. It combines fast FFmpeg footage editing (trim, split, ripple, speed, reframe, transitions, captions, voice, SFX, ducked music, loudnorm) with Remotion TSX scenes and alpha overlays.

## Quick Start
1. Install **Node.js (LTS)** from nodejs.org.
2. Install a **full FFmpeg + ffprobe** on `PATH` (Windows: `winget install Gyan.FFmpeg`, then reopen your terminal).
3. Double-click `START.bat` (Windows) or run `./start.sh`. Open `http://localhost:3333` for the main studio or `http://localhost:3333/studio/` for the timeline editor.
4. Click **Install dependencies** once to install Remotion into `engine/`.
5. Run **Doctor** (Files tab or `npm run doctor`) and verify all `required` checks are `ok`.

Port 3333 busy? Close the previous window or start with `PORT=3400 node server.js`.

## Timeline Editor (`/studio/`)
- **Dockable workspace:** Media, Audio, Preview, Inspector, Notes, and Timeline panels can be dragged, split, resized, floated (`Shift+drag`), and reset via **Panels**.
- **Media bin:** Drag-and-drop or import footage, audio, and images. Proxies, thumbnails, waveforms, scene-change points, and optional Whisper transcripts are generated in the background. Originals are never modified.
- **Timeline editing:** Multi-track video, caption, and audio lanes with snapping (`Alt` = free drag), overlap resolution (`Shift` on drop = insert/ripple), trim, split (`S`), ripple delete (`Shift+Delete`), copy/paste/duplicate, right-click menus, markers (`M`), and full undo/redo (`Ctrl+Z` / `Ctrl+Y`).
- **9:16 vertical versions:** Click **＋ 9:16 version** in the toolbar to branch a vertical timeline (`1080×1920`) with independent edits and fill-the-frame framing.

## Voice, SFX, Music & Loudnorm
- **Audio panel (next to Media):**
  - **Voice:** Sync generated voiceover segments onto the `Voice` track with **bound captions** on `Captions` (moving, trimming, splitting, or deleting a voice clip updates its bound caption automatically). Edit **Project** and **Global** pronunciation lists (TTS-only respellings) and install local voice engines (Edge, Kokoro, Pocket, Chatterbox, Whisper).
  - **SFX:** Click **Starter SFX** to generate 12 CC0 starter sound effects, preview them, and drop cues onto the `SFX` track at the playhead.
  - **Music:** Drop music tracks onto the `Music` track with automatic **voice ducking** (live in Preview and smooth ramp in renders) plus fade in/out in the Inspector.
- **Two-lane render & Loudnorm:** Click **🎬 Render** for a fast **Draft** (720p, burned beat numbers, cached per clip) or **Final** (full resolution, **−16 LUFS loudnorm** on the audio mix). Export editable project files to Premiere Pro (`.xml`) and VideoPad (`.vpj`).

## Starter Templates Shelf
- Click **📋 Templates** in the Studio toolbar to pick from four optional starter templates (**Movie Recap**, **Comic / Manga Recap**, **Stat Explainer**, **Short-Form Clip 9:16**).
- Each template creates a ready-to-edit timeline with tracks, beat markers, and an `AGENT_BRIEF.md` that the AI agent reads automatically in `cutwright summary`.
- Templates are strictly optional and never block creating a blank project.

## Working with an AI Agent
- **CLI & MCP:** Use `cutwright` (`cli/cutwright.js`) or the stdio MCP server (`cli/mcp.js`) so your agent can inspect `summary`, `assets`, `still`, `sheet`, `diff`, `qc`, edit via the command API, and run the look-and-fix rubric loop. See `AGENT_RULES.md`.
- **Hand-edit locks & proposals:** Anything you edit by hand is locked (`🔒`) against agent overwrites; the agent submits proposals that appear as ghost clips for you to accept or reject.
- **Review stops (Notes panel):** Switch between **Manual**, **Review stops** (default: Cut list → Storyboard → Plates → Draft review with hash approvals and contact sheets), and **Autopilot**. Ask for plain-language tweaks and inspect before/after diffs.

## Folders
- `doc/`: Timeline document model, command API (`doc/COMMANDS.md`), journal, variants, review stops.
- `footage/`: Media import, proxies, thumbnails, waveforms, Whisper transcription & trust gate.
- `render/`: Two-lane FFmpeg + Remotion planner/renderer, ducking, loudnorm, Premiere/VideoPad export.
- `agent/` & `cli/`: Agent read tools, stills, contact sheets, QC, rubric loop, CLI & MCP server.
- `templates/`: Project base and the four starter templates + agent briefs.
- `ui/`: React + Vite timeline editor (prebuilt in `ui/dist/`).
- `voice/`, `voice.js`, `sfx.js`, `music.js`: Voice engines/pronunciation, SFX catalog, music & loudness.
- `engine/`: Shared Remotion install + `@kit` scene library.
- `projects/` & `library/`: Your projects and shared SFX/music/voices/pronunciation libraries.

## Test Commands
- `npm run doctor`: Environment check.
- `npm run test:doc`: Timeline document & command unit tests (57 checks).
- `npm run test:review`: Review stops, gates, stop sheets, and tweak diffs.
- `npm run test:audio`: Voice-caption binding, SFX starter + clips, pronunciation, real FFmpeg ducking & loudnorm.
- `npm run test:templates`: Starter templates schema, agent briefs, and project creation.
- `npm run test:relpath`: Relative/managed asset path resolution.
- `npm run test:footage`: Media import, proxies, waveforms, subtitle trust gate.
- `npm run build:ui`: Rebuild `ui/dist/` after editing `ui/src/`.
- `npm run test:all`: Full regression suite (runs on a throwaway copy; requires Remotion engine installed).
