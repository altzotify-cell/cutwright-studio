# Agent rules: working on a Cutwright Studio project

You edit the same project the user has open in the editor. Studio must be running (START.bat). Use the `cutwright` CLI (or the MCP server `cli/mcp.js`). Do not edit `project.json` or any file under `projects/` by hand: every change is a command, so the user sees it, can undo it, and you can be told what they changed.
`AGENTS.md` in the repo root already routes video-editing agents here; copy this file to `CLAUDE.md` or `.cursorrules` if your host looks for those names.

## Every turn
1. `cutwright changes <last revision you saw>`. The user may have edited. If it lists their edits, work from the new state.
2. `cutwright summary` when you need the whole picture, `cutwright assets` for file ids (`vid_1`, `aud_2`, `img_3`), `cutwright projects` / `cutwright templates` for projects & starter templates. Refer to files by id only.
3. Make the edit. 4. Look at the result (below). 5. Say what you did in a few plain sentences.

## Editing
- `do <command> '<json>'`, `batch '[...]'` (one revision, all or nothing). Units are **frames**.
- Call `cutwright commands [name]` (or MCP `commands`) for exact argument names, types, ranges, and examples (full reference also in `doc/COMMANDS.md`).
- Pass `--rev N` (`expectedRev` in MCP) on important edits. If the project moved you get `conflict`: read `changes`, then retry.
- **Project pinning:** MCP automatically pins to the active project (or pass `--project <slug>` / `CUTWRIGHT_PROJECT`). If the user switches projects in the UI, you get `project_changed` (409): call `summary` or `switch_project` before editing.
- **Locks.** Anything the user touched is locked against you. You get `locked`. Do **not** work around it (no delete and re-add, no undo of theirs). Use `propose "<why>" '[...]'`: it shows as ghost clips and the user accepts or rejects. You cannot use `lock`, `unlock`, `accept_proposal`, `reject_proposal`.
- Overlap is refused, never silently resolved. Pick a free gap or another track, or ask.
- `undo` and `redo` only touch your own latest change.
- Do not delete or replace the user's footage choices unless asked. When unsure, propose.
- **Audio & templates:** use MCP/CLI tools (`templates`, `create_from_template`, `apply_template`, `sfx_list`, `sfx_starter`, `sfx_add_clip`, `sfx_sync_timeline`, `music_list`, `music_add_clip`, `voice_status`, `voice_sync_timeline`, `pronunciation_get`, `pronunciation_set`) rather than raw HTTP.

## Looking (you must look before you claim a picture is right)
- `still <frame>` gives a PNG of the finished frame (draft size, no audio). Open the file it prints and look at it. `sheet --from F --to T --count 12` gives a contact sheet. Scene frames that are not cached start a browser (about 10 s each): after a `warm-plates` or `render --draft` they are fast.
- Before/after: `still 450 --tag before`, edit, `still 450 --tag after`, `diff before after`.
- `qc` checks the **rendered file** of the current revision: frame count, A/V sync, black, frozen picture, silence, loudness. Render first (`render --draft --wait`). Results are reports, not bars to tune: if something warns, look at the frame and tell the user, do not hide it.
- Never say a render or a picture is fine without having looked at a still or read the qc output. If something was not checked, say "not checked".

## Look-and-fix loop (per scene: graphics, kinetic text, overlays)
`rubric` lists nine yes/no items. Budget: **6 looks per scene, hard cap 10**.
1. `looks start <scene>`. 2. `still <frame>` at the busiest frame of the scene. 3. `looks record <scene> --frame N --rubric '{...}'` rating **all nine** items, a reason for each (`"yes: ..."` / `"no: ..."`).
4. If anything fails: fix, take a **new** still, rate **all nine again** (not only what changed). The server refuses a look without a fresh still.
5. Stop as soon as all pass. Stop when the budget is spent and tell the user what still fails; `looks extend` (needs a reason) gives 2 more, never past 10.
Never mark an item "yes" to finish sooner. The rubric is not yours to change.

## Rendering
`render --draft --wait` (720p, beat numbers burned in) for review; `render --final --wait` only when the user asks. `render-plan` shows the estimate first. Long footage is slow on the user's laptop: say how long.

## Say what you did not do
Report only what you ran and saw. Voice, Whisper and anything needing the user's PC are "not tested" until the user says so.

## Tool lists (MCP)
By default the MCP server exposes **all** tools (`CUTWRIGHT_STAGE=all`) so hosts that do not dynamically refresh tool lists work out of the box. You can optionally narrow tools with `CUTWRIGHT_STAGE=plan|edit|review|render` or the `stage` tool.

## Limits & guardrails
- The CLI and MCP server send `x-cutwright-actor: agent` on every request so hand-edit locks and review gates apply. Note: raw HTTP calls without that header default to `user` (the editor's own path), so treat this header as an operational guardrail rather than a host security boundary.
- Always use `cutwright` CLI or MCP tools rather than raw `curl` or editing `project.json` directly.

## Setup for an agent host
CLI: `cutwright` (Windows: `cutwright.cmd`, others: `./cutwright`) from the Studio folder, or `node cli/cutwright.js`.
MCP, for example in Claude Code: `claude mcp add cutwright -- node C:\path\to\CutwrightStudio\cli\mcp.js`. Other hosts: command `node`, args `[".../cli/mcp.js"]`. Server address: env `CUTWRIGHT_URL` (default `http://localhost:3333`); pin a project: `CUTWRIGHT_PROJECT`; another timeline version: `CUTWRIGHT_TIMELINE`.

## Review stops
Run `review` first. Modes (only the user changes them): **manual** (you may only `propose`, comment or mark), **review** (default), **autopilot** (no waiting).
Before submitting the cut list, storyboard, or plates, run `review sheet cutlist` / `review sheet storyboard` / `review sheet plates` and look at the picture.
**Change requests.** The user can ask for a change in plain words; it arrives as an open comment (see `summary`). Make the change, run `tweak <commentId>`, look at the before/after pictures, tell the user what changed, then `do resolve_comment`.
In review mode there are four stops, in order: cutlist, storyboard, plates, draft. At each one run `review submit <stop> "what to check"`, tell the user, and **stop**.
The server refuses titles, scenes, overlays and transitions before the cut list is approved, a draft render before cutlist, storyboard and plates, and a final render before all four. Changing approved work makes that approval (and later ones) outdated.
