# Cutwright Studio Phase Status

- **Current build:** `Build 31` — **Phase 6 done** (Review stops, proposals, markers, stop sheets & tweak diffs)
- **Gameplan:** `gameplan.md` (in repo root)
- **Detailed handoff:** `HANDOFF.md` (in repo root)
- **Latest release zip:** `C:\Users\user\Downloads\cutwright\CutwrightStudio_phase6_build31.zip`
- **Last verified tests:** `npm run test:doc` (57/57), `npm run test:review` (all passed) on Windows (Node v24.18.0, Python 3.11.9, FFmpeg 7.1)

## Completed Phases
- **Phase 0** (Fork & baseline, builds 21–22)
- **Phase 1** (Project document, command API, journal, build 23)
- **Phase 2** (Footage assets, build 24)
- **Phase 3** (Timeline UI v1 React + Vite, build 25)
- **Phase 4** (Two-lane render from document, builds 26–28)
- **Phase 5** (Agent surface & verification tools, build 29)
- **Phase 6** (Review stops, proposals, markers, stop sheets & tweaks, builds 30–31)

## Remaining / Next Up
1. **Phase 7 — Voice, SFX, music as tracks** (`gameplan.md` Phase 7; files: `voice.js`, `sfx.js`, `music.js`, vendored workers):
   - **Must:** voice segments as clips bound to captions; SFX cues as clips; music track with ducking; loudnorm in the final mix; all three editable in the timeline.
   - **Should:** pronunciation list in the UI; Recap Studio SFX starter library imported.
   - **Could:** Chatterbox/Kokoro/Pocket setup button flow.
2. **Phase 8 — Templates shelf and polish** (`gameplan.md` Phase 8):
   - **Must:** four starter templates (movie recap, comic recap, stat explainer, short-form clip), each a document plus an agent brief; template picker that never blocks a blank project.
   - **Should:** cross-tab polish; docs and GUIDE update.
   - **Could:** character rig import.

## Kickoff Prompts for New Chats
- **For Phase 7:**
  > Start Phase 7. Follow AGENTS.md and PHASE_STATUS.md, read HANDOFF.md (top + section 7) and Phase 7 of gameplan.md, ask any Phase 7 questions or summarize the plan, build & verify Phase 7, then run the end-of-phase handoff checklist.
- **For Phase 8:**
  > Start Phase 8. Follow AGENTS.md and PHASE_STATUS.md, read HANDOFF.md and Phase 8 of gameplan.md, summarize the plan, build & verify Phase 8, then run the end-of-phase handoff checklist.
