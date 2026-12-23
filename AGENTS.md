# Cutwright Studio — Agent Instructions

> **Which role are you doing?**
> - **Editing a video project in Cutwright Studio** (using the MCP server `cli/mcp.js` or `cutwright` CLI): follow **Part 1** and read `AGENT_RULES.md` in full.
> - **Modifying Cutwright Studio's own source code** (`server.js`, `doc/`, `render/`, `ui/`, `cli/`, etc.): follow **Part 2** below.

---

## Part 1: Video-Editing Agents (Operating a Project)

Read **`AGENT_RULES.md`** for the complete contract. Essential rules:
1. **Never edit `projects/*/project.json` by hand.** Use the MCP server (`cli/mcp.js`) or `cutwright` CLI so live sync, undo, hand-edit locks, and review stops stay intact.
2. **Start every turn** with `summary`, `review_status`, and `changes <lastRev>`. Call `commands` (or `commands <name>`) for exact parameter schemas before calling `do` / `batch`.
3. **Respect locks and review mode:** user-edited clips are locked (`propose` instead). In `review` mode, submit and wait at `cutlist`, `storyboard`, `plates`, `draft`.
4. **Verify visually:** take `still` / `sheet` / `stop_sheet` and read `qc` before claiming a frame or render looks right.
5. **Project pinning:** MCP auto-pins to the active project; if you receive `project_changed` (409), call `summary` or `switch_project` before editing.

---

## Part 2: Repo Developer Rules & Per-Phase Workflow

This repository is the single working copy of **Cutwright Studio** (`https://github.com/altzotify-cell/cutwright-studio`).
Each development phase runs in a **fresh chat** to keep context clean.

### Protected Local Paths (Never Commit, Never Delete)
Ignored by `.gitignore`:
- `node_modules/`, `engine/node_modules/`, `ui/node_modules/`
- `venvs/`, `models/`, `keys.env`, `voices/`, `library/voices/`, `.voicelab/`
- `library/sfx/` (except `.gitkeep` and `README.md`)
- `projects/*/renders/*`, `projects/*/exports/*`, `project-zips/`, `trash/`

### Where Plans & Releases Live
- **Quick handoff state:** `PHASE_STATUS.md` (read this first!).
- **Detailed handoff & history:** `HANDOFF.md` and `REVIEW_NOTES.md`.
- **Full gameplan:** `gameplan.md` (and `AGENT_RULES.md` for agent-surface contracts).
- **Release zips:** `C:\Users\user\Downloads\cutwright\CutwrightStudio_phase<PHASE>_build<BUILD>.zip`.

### Per-Phase Lifecycle

#### 1. Start of Phase
1. Read `PHASE_STATUS.md`, the top section of `HANDOFF.md`, and only the current phase's section in `gameplan.md`.
2. Follow the phase ritual in `gameplan.md` (ask the user once before touching code if needed; "go" means audit it yourself).
3. Summarize the phase plan briefly and list the files you'll add or modify.
4. Do not break contracts without a migration (`project.json`, command API, `voice.json`, SFX catalog ids, render queue API).

#### 2. Build & Verify
- Environment on this Windows machine: `node`, `npm`, `python`, `ffmpeg` are on `PATH`.
- Run targeted test suites (`npm run test:doc`, `npm run test:review`, `npm run test:polish`, `npm run test:api`, `npm run test:all`, etc.) and any new tests for the phase.
- Report only verified results: **TESTED** (command + result), **FAILED**, **NOT TESTED** (why).

#### 3. End of Phase (Handoff Checklist)
Do all 5 steps before finishing the chat:
1. **Bump `BUILD` / `WEB_BUILD`** and update `HANDOFF.md` (following the 7-part format in `gameplan.md`).
2. **Update `PHASE_STATUS.md`:** record the finished phase, new build number, test counts, and next phase.
3. **Commit & push to GitHub (`main`):**
   ```powershell
   git add -A
   git commit -m "Phase <P> (build <B>): <short summary>"
   git push origin main
   ```
   (Run `git` as its own command; never chain with `gh`.)
4. **Build clean release zip:**
   ```powershell
   powershell -ExecutionPolicy Bypass -File tools/package_release.ps1 -Phase <P> -Build <B>
   ```
5. **Give the user a 1-line kickoff prompt** they can paste into a brand-new chat for the next phase.
