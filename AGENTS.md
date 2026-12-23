# Cutwright Studio — Agent Dev Rules & Per-Phase Workflow

This repository is the single working copy of **Cutwright Studio** (`https://github.com/altzotify-cell/cutwright-studio`).
Each development phase runs in a **fresh chat** to keep context clean.

## Protected Local Paths (Never Commit, Never Delete)
Ignored by `.gitignore`:
- `node_modules/`, `engine/node_modules/`, `ui/node_modules/`
- `venvs/`, `models/`, `keys.env`, `voices/`, `library/voices/`, `.voicelab/`
- `library/sfx/` (except `.gitkeep` and `README.md`)
- `projects/*/renders/*`, `projects/*/exports/*`, `project-zips/`, `trash/`

## Where Plans & Releases Live
- **Quick handoff state:** `PHASE_STATUS.md` (read this first!).
- **Detailed handoff & history:** `HANDOFF.md` and `REVIEW_NOTES.md`.
- **Full gameplan:** `gameplan.md` (and `AGENT_RULES.md` for agent-surface contracts).
- **Release zips:** `C:\Users\user\Downloads\cutwright\CutwrightStudio_phase<PHASE>_build<BUILD>.zip`.

## Per-Phase Lifecycle

### 1. Start of Phase
1. Read `PHASE_STATUS.md`, the top section of `HANDOFF.md`, and only the current phase's section in `gameplan.md`.
2. Follow the phase ritual in `gameplan.md` (ask the user once before touching code if needed; "go" means audit it yourself).
3. Summarize the phase plan briefly and list the files you'll add or modify.
4. Do not break contracts without a migration (`project.json`, command API, `voice.json`, SFX catalog ids, render queue API).

### 2. Build & Verify
- Environment on this Windows machine: `node`, `npm`, `python`, `ffmpeg` are on `PATH`.
- Run targeted test suites (`npm run test:doc`, `npm run test:review`, `npm run test:agent`, etc.) and any new tests for the phase.
- Report only verified results: **TESTED** (command + result), **FAILED**, **NOT TESTED** (why).

### 3. End of Phase (Handoff Checklist)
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
