# Timeline command API

The timeline lives in `project.json` under `timeline`. Nobody edits it directly: the UI and the agent both send commands.
Every successful command makes exactly one new **revision** (a number that only goes up), a journal line, and a snapshot for undo.
A failed command changes nothing.

## HTTP

| Route | Use |
|---|---|
| `GET /api/doc` | the document, `canUndo`, `canRedo` |
| `GET /api/doc/changes?since=N` | plain-language list of what happened after revision N, plus waiting proposals and open comments |
| `GET /api/doc/journal?limit=N` | raw journal lines (who, command, args, summary) |
| `GET /api/doc/commands` | command names, `schemas` (full parameter docs), `props` ranges, `trackAccepts`; optional `?command=<name>` |
| `POST /api/doc/command` | `{ command, args, actor: "user"\|"agent", expectedRev?, playhead? }` |
| `POST /api/doc/batch` | `{ commands: [{command, args}], actor, expectedRev? }`. One revision, all or nothing |
| `POST /api/doc/undo`, `/redo` | `{ actor }` |

Errors are `{ error: "plain sentence", code }`. Codes: `bad_args` 400, `not_found` 404, `overlap` 400, `locked` 409, `conflict` 409 (`expectedRev` did not match), `project_changed` 409 (pinned `x-cutwright-project` / `?project=` no longer matches active project), `stale` 409, `forbidden` 403, `nothing_to_undo`/`nothing_to_redo` 409, `unknown_command` 400, `not_empty`, `limit`.
Every POST needs the `x-pastecut: 1` header. Agent clients also send `x-cutwright-actor: agent` and optionally `x-cutwright-project: <slug>`.

## Units & Track Rules
- Everything on the timeline is in **frames** (whole numbers). `start` is the timeline frame; `in` is the frame inside the source file; `speed` is `0.1` to `16`; `volume` is `0` to `4`.
- For `trim`, `by` is how far the edge moves along the timeline: `edge:"start"` with `+10` cuts 10 frames off the front; `edge:"end"` with `-10` cuts 10 off the back.
- Track kinds and allowed clip types:
  - `video`: `footage`, `image`, `scene`, `overlay`, `title`
  - `audio`: `audio`, `voice`, `sfx`, `music`
  - `caption`: `caption`
- Clips on one track never overlap; an overlapping command is refused.

## Clip `props` Reference
All optional numeric keys inside `args.props`:
- `x`, `y`: `-100000..100000` (pixel offset)
- `scale`: `0.01..100` (default `1`)
- `rotation`: `-3600..3600` (degrees)
- `opacity`: `0..1` (default `1`)
- `cover`: `0..1` (`>= 0.5` fills frame, e.g. 9:16 reframe)
- `focusX`: `0..1` (horizontal crop anchor when `cover` is on)
- `duck`: `0..1` (music ducking under voice: `1` on, `0` off)
- `duckTo`: `0.05..1` (ducked music volume multiplier, default `0.25`)
- `fadeIn`, `fadeOut`: `0..30` (seconds)

## Command Parameter Reference

| Command | Required args | Optional args |
|---|---|---|
| `set_settings` | *(at least one optional)* | `ripple` (bool), `snap` (bool), `snapFrames` (0..60), `autoLock` (bool) |
| `add_track` | `kind` (`video`\|`audio`\|`caption`) | `name` (<=40), `index` (int) |
| `remove_track` | `trackId` | `force` (bool; needed if non-empty or last of kind) |
| `set_track` | `trackId` | `name` (<=40), `muted` (bool) |
| `register_asset` | `kind` (`video`\|`audio`\|`image`) | `id`, `name`, `durationFrames` (>=1), `path`, `info` |
| `update_asset` | `id` | `name`, `path` |
| `remove_asset` | `id` | — |
| `add_clip` | `type`, `trackId`, `start` *(+ `assetId` for media, `scene` for scene, `duration` when source length unknown)* | `duration`, `assetId`, `scene`, `name`, `text`, `in`, `speed`, `volume`, `bindId` (clip id or `"$prev"`), `snap`, `props` |
| `move` | `clipId` *(+ `start` and/or `trackId`)* | `start`, `trackId`, `snap`, `unbind` (bool) |
| `trim` | `clipId`, `edge` (`start`\|`end`), `by` (non-zero int) | `ripple` (bool), `unbind` (bool) |
| `split` | `clipId`, `at` (int strictly inside clip) | — |
| `delete` | `clipId` | `ripple` (bool), `keepBound` (bool) |
| `ripple_delete` | `clipId` | `keepBound` (bool) |
| `set_speed` | `clipId`, `speed` (0.1..16) | — |
| `set_clip` | `clipId` *(+ at least one optional)* | `name`, `text`, `volume`, `scene`, `bindId`, `props` |
| `set_transition` | `clipId`, `type` (`none`\|`cut`\|`fade`\|`dissolve`\|`wipe`\|`slide`\|`zoom`) | `frames` (1..clip.duration, default min(15, duration)) |
| `lock` *(user only)* | `clipId` | — |
| `unlock` *(user only)* | `clipId` | — |
| `add_marker` | `frame` | `label` (<=80), `color` (<=20) |
| `move_marker` | `markerId`, `frame` | — |
| `remove_marker` | `markerId` | — |
| `add_comment` | `frame`, `text` | — |
| `resolve_comment` | `commentId` | `resolved` (bool, default `true`) |
| `remove_comment` | `commentId` | — |
| `propose` | `note`, `commands` (`[{command,args}]`) | — |
| `batch` | `commands` (`[{command,args}]`) | `expectedRev` (top-level body) |
| `accept_proposal` *(user only)* | `proposalId` | — |
| `reject_proposal` *(user only)* | `proposalId` | — |
| `undo` / `redo` | — | `actor` |

## Editor defaults
- `delete` leaves the gap (ripple off). `ripple_delete` closes it. Setting `ripple: true` makes plain `delete` ripple; `ripple: false` on one call overrides it.
- Snapping is on for the **user** (clip edges, markers, playhead within `snapFrames`, default 6). The agent snaps only with `snap: true`.

## Locks and proposals
- Anything the **user** changes is locked against the agent (`autoLock`, on by default). The agent gets `locked` (409) and should `propose` instead.
- `propose { note, commands }` stores the commands as pending (checked against the current project first). The user accepts or rejects. Accepting applies them without adding locks. If the project changed so they no longer fit, the proposal becomes `stale`.
- The agent can undo/redo only its own latest change.
