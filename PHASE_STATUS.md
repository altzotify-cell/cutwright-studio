# Cutwright Studio Phase Status

- **Current build:** `Build 36` — **All Phases 0–8 + Agent Gaps + Agent Polish + Realtime Preview done**
- **Gameplan:** `gameplan.md` (in repo root)
- **Detailed handoff:** `HANDOFF.md` (in repo root)
- **Latest release zip:** `C:\Users\user\Downloads\cutwright\CutwrightStudio_phase8_build36.zip`
- **Last verified tests:** `npm run test:all` (10/10 core suites passed, 0 failed): `test:doc` (57/57), `test:review` (all passed), `test:relpath` (OK), `test:footage` (31/31), `test:audio` (7/7), `test:templates` (4/4), `test:fixup` (8/8), `test:polish` (7/7), `test:preview` (6/6), `test:api` (333 calls, PASS) on Windows (Node v24.18.0, Python 3.11.9, FFmpeg 7.1)

## Completed Phases
- **Phase 0** (Fork & baseline, builds 21–22)
- **Phase 1** (Project document, command API, journal, build 23)
- **Phase 2** (Footage assets, build 24)
- **Phase 3** (Timeline UI v1 React + Vite, build 25)
- **Phase 4** (Two-lane render from document, builds 26–28)
- **Phase 5** (Agent surface & verification tools, build 29)
- **Phase 6** (Review stops, proposals, markers, stop sheets & tweaks, builds 30–31)
- **Phase 7** (Voice, SFX, music as tracks, ducking & loudnorm, build 32)
- **Phase 8** (Templates shelf, agent briefs, Guide & polish, build 33)
- **Fix-up Pass** (`FIXUP_agent_gaps.md`: review hashes/gates, plate cache warming, thumb-scale sheet stills, `batch --rev`, CLI/MCP footage + safe-apply scene + timelines, build 34)
- **Agent Polish Pass** (command schemas, MCP `all` default + projects/templates/SFX/music/voice tools, project pinning `409 project_changed`, Windows-safe `writeAtomic`, dual-render mutex, `AGENTS.md` dual-role routing, cross-platform `test:api` & `test:all`, build 35)
- **Realtime Preview & Live Sync Pass** (live `<video>` playback for scenes & transparent VP9+alpha WebM overlays in `/studio/`, background auto-warming preview plate worker + SSE `preview-plates`, live `fs.watch` on `projects/<slug>/src/` auto-updating registry & preview without restarts/reloads, instant `review` SSE + waiting toolbar pill, SSE reconnect auto-recovery, `test:preview`, build 36)
