# Cutwright Studio guide

> Built on [Pastecut](https://github.com/altzotify-cell) by altzotify.

Cutwright Studio is becoming a local video studio with a timeline editor that you and an AI agent use on the same project (see `gameplan.md`). **Right now (Phase 0)** it is Pastecut underneath: paste Remotion code from an LLM, preview it, render it, add voice, SFX and music, export to Premiere or VideoPad. The timeline arrives in Phase 3.

## Start it
1. Install Node.js (LTS) from nodejs.org.
2. Install a **full ffmpeg** and put it on PATH. Windows: `winget install Gyan.FFmpeg`, then close and reopen the window. Remotion's own bundled ffmpeg is too limited (no fades, limiter or transparency tools).
3. Double-click `START.bat` (Windows) or run `./start.sh`. Your browser opens `http://localhost:3333`.
4. Click **Install dependencies** the first time (installs Remotion into `engine/`).
5. Open the **Files** tab and the **Doctor** card, click **Run doctor**. Everything marked `required` must be `ok`. From a terminal: `node doctor.js`.

Port 3333 busy? An old window is still open. Close it, or run `PORT=3400 node server.js`.

## What works today
The eight tabs (Paste, Ask, Files, Render, Voice, Export, SFX Library, Music Library) are unchanged from Pastecut build 18. The full tab-by-tab guide is kept in `legacy/pastecut/GUIDE_pastecut.md`; the in-app **Guide** button shows the same Pastecut workflow.

## Working with an AI agent (Phase 5)
With Studio running, an agent uses the `cutwright` command (or the MCP server `cli/mcp.js`) to read the timeline, edit it, look at frames, render and check the file. Anything you edit by hand is locked against it; it can only propose. Its rules are in `AGENT_RULES.md`. Try `cutwright summary` and `cutwright still 30` in a terminal in this folder.

## Folders
- `engine/`: the one shared Remotion install, plus `engine/kit/` (Recap Studio scene kit, rules in `kit/CONTRACT.md`) and `engine/tools/` (scene contract check).
- `projects/`: your projects. `library/`: SFX, music, voices, pronunciation.
- `legacy/`: the old Python Cutwright and old Pastecut docs, kept for reference and for the ports listed in `gameplan.md`.
- `doc/`: the timeline document and its command API (`doc/COMMANDS.md`). No screen for it yet (Phase 3); an agent or script can already use it.
- `gameplan.md`: the plan. `HANDOFF.md`: where we are.

## Checks
- `npm run doctor`: environment check (also the Doctor card on the Files tab).
- `npm run test:doc`: timeline document unit tests (about 1 second, no server).
- `npm test`: quick smoke (doctor, kit, boot, endpoints, one real 30-frame render).
- `npm run test:all`: everything (API sweep, end-to-end flows, kit scene renders, UI click-through). About 5 minutes. All of them run on a throwaway copy, so your projects and library are never touched.
- Renders need a browser: Remotion downloads one on the first render, or set `PASTECUT_BROWSER` to a Chrome path.
- Voice engines are set up for Python 3.10 to 3.13. If Doctor warns about Python, install 3.12 next to your current one (`winget install Python.Python.3.12`).
