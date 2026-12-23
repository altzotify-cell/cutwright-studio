# Timeline command API (Phase 1)

The timeline lives in `project.json` under `timeline`. Nobody edits it directly: the UI and the agent both send commands.
Every successful command makes exactly one new **revision** (a number that only goes up), a journal line, and a snapshot for undo.
A failed command changes nothing.

## HTTP

| Route | Use |
|---|---|
| `GET /api/doc` | the document, `canUndo`, `canRedo` |
| `GET /api/doc/changes?since=N` | plain-language list of what happened after revision N, plus waiting proposals and open comments |
| `GET /api/doc/journal?limit=N` | raw journal lines (who, command, args, summary) |
| `GET /api/doc/commands` | command names |
| `POST /api/doc/command` | `{ command, args, actor: "user"\|"agent", expectedRev?, playhead? }` |
| `POST /api/doc/batch` | `{ commands: [{command, args}], actor }`. One revision, all or nothing |
| `POST /api/doc/undo`, `/redo` | `{ actor }` |

Errors are `{ error: "plain sentence", code }`. Codes: `bad_args` 400, `not_found` 404, `overlap` 400, `locked` 409, `conflict` 409 (expectedRev did not match), `stale` 409, `forbidden` 403, `nothing_to_undo`/`nothing_to_redo` 409, `unknown_command` 400, `not_empty`, `limit`.
Every POST needs the `x-pastecut: 1` header (existing rule).

## Units
Everything on the timeline is in **frames** (whole numbers). `start` is the timeline frame; `in` is the frame inside the source file; `speed` is 0.1 to 16.
For `trim`, `by` is how far the edge moves along the timeline: start edge `+10` cuts 10 frames off the front, end edge `-10` cuts 10 off the back.

## Commands
`set_settings` (ripple, snap, snapFrames, autoLock) · `add_track` · `remove_track` · `set_track` · `register_asset` · `update_asset` · `remove_asset` ·
`add_clip` · `move` · `trim` · `split` · `delete` · `ripple_delete` · `set_speed` · `set_clip` · `set_transition` ·
`lock` · `unlock` (user only) · `add_marker` · `move_marker` · `remove_marker` · `add_comment` · `resolve_comment` · `remove_comment` ·
meta: `batch` · `propose` · `accept_proposal` · `reject_proposal` (user only) · `undo` · `redo`

Track kinds and what they hold: video (footage, image, scene, overlay, title), audio (audio, voice, sfx, music), caption (caption).
Clips on one track never overlap; an overlapping command is refused.

## Editor defaults (decided in Phase 1)
- `delete` leaves the gap (ripple off). `ripple_delete` closes it. Setting `ripple: true` makes plain `delete` ripple; `ripple: false` on one call overrides it.
- Snapping is on for the **user** (clip edges, markers, playhead within `snapFrames`, default 6). The agent snaps only with `snap: true`.

## Locks and proposals
- Anything the **user** changes is locked against the agent (`autoLock`, on by default). The agent gets `locked` (409) and should `propose` instead.
- `propose { note, commands }` stores the commands as pending (checked against the current project first). The user accepts or rejects. Accepting applies them without adding locks. If the project changed so they no longer fit, the proposal becomes `stale`.
- The agent can undo/redo only its own latest change.
