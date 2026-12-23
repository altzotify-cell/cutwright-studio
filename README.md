<div align="center">

<img src="web/logo.png" alt="Cutwright Studio Logo" width="96" />

# Cutwright Studio

**A local-first video studio and multi-track timeline editor operated jointly by you and an AI agent on the same project.**

[![Node.js](https://img.shields.io/badge/Node.js-18%2B-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![FFmpeg](https://img.shields.io/badge/FFmpeg-Full%20Build-007808?logo=ffmpeg&logoColor=white)](https://ffmpeg.org/)
[![Remotion](https://img.shields.io/badge/Remotion-4.x-0B84F3)](https://www.remotion.dev/)
[![MCP](https://img.shields.io/badge/Agent-MCP%20%2B%20CLI-8B5CF6)](#-connecting-an-ai-agent)
[![Local-First](https://img.shields.io/badge/Local--First-Windows%20%7C%20macOS%20%7C%20Linux-111827)](#quick-start)

[Quick Start](#quick-start) · [Timeline Editor](#timeline-editor) · [Connect an AI Agent (MCP & CLI)](#-connecting-an-ai-agent) · [Starter Templates](#starter-templates) · [Testing](#testing)

</div>

---

## What is Cutwright Studio?

Cutwright Studio combines **fast FFmpeg editing** of real footage with **Remotion TSX scenes and alpha overlays**, backed by a single versioned timeline document (`project.json`) and a journaled command API.

- **One project, two operators:** Edit visually in the React timeline UI (`/studio/`) while your AI agent edits the exact same project via the **MCP server** (`cli/mcp.js`) or **CLI** (`cutwright`). Every change syncs live and is undoable.
- **Hand-edit locks & proposals:** Anything you touch by hand is locked (`🔒`) against agent overwrites; the agent submits proposals that appear as ghost clips for you to accept or reject.
- **Four review stops:** Keep the agent on rails with hash-verified approvals (**Cut list → Storyboard → Plates → Draft review**), generated contact sheets, plain-language tweak requests with before/after diffs, or switch to **Autopilot** / **Manual** mode anytime.
- **Two-lane render:**
  - **Lane A (FFmpeg):** Fast footage cuts, speed, reframe, transitions, ASS captions, audio mixing, smooth music ducking, and **`-16 LUFS` loudnorm** on final renders.
  - **Lane B (Remotion):** Custom TSX scenes and transparent alpha overlays, cached per clip by content hash.
  - Export editable timelines directly to **Premiere Pro (`.xml`)** and **VideoPad (`.vpj`)**.
- **Voice, SFX & Music as first-class tracks:** Voice segments bound to captions (moving, trimming, splitting, or deleting a voice clip updates its caption automatically), 12 CC0 starter SFX, pronunciation dictionaries (TTS-only), automatic music ducking under voice, and local TTS/Whisper engine setup (Edge, Kokoro, Pocket, Chatterbox, Whisper).

---

## Quick Start

### 1. Prerequisites
- **Node.js 18+** (LTS) — [nodejs.org](https://nodejs.org/)
- **FFmpeg & ffprobe (full build)** on `PATH`:
  - **Windows:** `winget install Gyan.FFmpeg` (then close and reopen your terminal)
  - **macOS:** `brew install ffmpeg`
  - **Linux:** `sudo apt install ffmpeg`
- **Python 3.10–3.13** *(optional — only needed for local TTS voice engines & Whisper transcription)*

### 2. Launch Studio
- **Windows:** Double-click `START.bat` (or run `node server.js`)
- **macOS / Linux:** Run `./start.sh` (or `node server.js`)

Open in your browser:
- **Timeline Editor:** [`http://localhost:3333/studio/`](http://localhost:3333/studio/)
- **Main Studio (Projects, Voice, Music, SFX, Doctor):** [`http://localhost:3333`](http://localhost:3333)

> Port `3333` busy? Run with a custom port: `PORT=3400 node server.js`

### 3. First-Time Engine Setup
1. In the main studio (`http://localhost:3333`), click **Install dependencies** (or run `cd engine && npm install`).
2. Run **Doctor** (Files tab → Doctor, or `npm run doctor`) and verify all `required` checks report `OK`.

---

## 🤖 Connecting an AI Agent

Studio must be running (`START.bat` / `node server.js`). You can connect any coding agent via **MCP** (recommended) or the **CLI**.

### Option A: MCP Server (`cli/mcp.js`)

The stdio MCP server exposes **all tools by default** (`CUTWRIGHT_STAGE=all`) — covering projects, templates, footage/transcripts, timeline command schemas & edits, SFX/music/voice audio tracks, review stops, stills/sheets/diffs (returned directly as images), and rendering/QC. Optional narrower stages (`plan`, `edit`, `review`, `render`) remain available via `CUTWRIGHT_STAGE` or the `stage` tool.

#### Cline (Add MCP Server UI)
Open **Customize → Installed → + Add MCP Server** and fill in:
- **Server name:** `cutwright`
- **Server type:** `Local` (stdio)
- **Command:** `node`
- **Args:** `C:\path\to\cutwright-studio\cli\mcp.js`
- **Environment variables** *(optional)*:
  - `CUTWRIGHT_URL` = `http://localhost:3333`
  - `CUTWRIGHT_STAGE` = `all` *(default; optional: `plan`, `edit`, `review`, `render`)*

#### Claude Code
```powershell
claude mcp add cutwright -- node "C:\path\to\cutwright-studio\cli\mcp.js"
```

#### Cursor / Windsurf / JSON MCP Config
```json
{
  "mcpServers": {
    "cutwright": {
      "command": "node",
      "args": ["C:\\path\\to\\cutwright-studio\\cli\\mcp.js"],
      "env": {
        "CUTWRIGHT_URL": "http://localhost:3333"
      }
    }
  }
}
```

### Option B: CLI (`cutwright.cmd` / `./cutwright`)

Works with any agent that has terminal access (zero restart required):

```powershell
.\cutwright.cmd help
.\cutwright.cmd summary
.\cutwright.cmd assets
.\cutwright.cmd import "C:\Videos\clip.mp4" --wait
.\cutwright.cmd review
.\cutwright.cmd render --wait
.\cutwright.cmd qc
```

### Copy-Paste Starter Prompt for Your Agent
Point your agent at the Cutwright Studio folder and paste:
> Read `AGENT_RULES.md`. Check `cutwright summary`, `cutwright assets`, and `cutwright review`, then help me edit this project.

---

## Timeline Editor

- **Dockable panels:** Media, Audio, Preview, Inspector, Notes, and Timeline can be dragged, split, resized, floated (`Shift+drag`), and restored from **Panels**.
- **Audio panel:** Sync voice segments + bound captions, edit Project/Global pronunciation overrides, load 12 CC0 Starter SFX, preview and drop SFX/Music clips, and set up local voice engines.
- **9:16 vertical versions:** Click **＋ 9:16 version** in the toolbar to branch an independent portrait timeline (`1080×1920`) with fill-the-frame framing.
- **Shortcuts:** `Space` play/pause · `S` split · `Delete` / `Shift+Delete` delete / ripple delete · `Ctrl+Z` / `Ctrl+Y` undo/redo · `Ctrl+C/X/V/D` copy/cut/paste/duplicate · `M` marker · `←/→` step frame · `F1` or `?` in-editor Guide.

---

## Starter Templates

Click **📋 Templates** in the Studio toolbar (always optional — never blocks a blank project):

| Template | Aspect | Included |
|---|---|---|
| **Movie Recap** | `16:9` | Footage, Overlays, Captions, Voice, SFX, Music tracks + beat markers + `AGENT_BRIEF.md` |
| **Comic / Manga Recap** | `16:9` | Panels, Overlays, Captions, Voice, SFX, Music tracks + chapter card + `AGENT_BRIEF.md` |
| **Stat Explainer** | `16:9` | Background, Charts & Scenes (`@kit` ready), Captions, Voice, SFX, Music + `AGENT_BRIEF.md` |
| **Short-Form Clip** | `9:16` | Portrait 1080×1920 tracks, 3-second hook card, safe-zone captions + `AGENT_BRIEF.md` |

---

## Project Layout

```text
cutwright-studio/
├── server.js            # Local HTTP + SSE server and safe-apply engine
├── doc/                 # Timeline document model, command API, journal, variants, review stops
├── footage/             # Media import, proxies, thumbnails, waveforms, Whisper & trust gate
├── render/              # Two-lane FFmpeg + Remotion planner/renderer, ducking, loudnorm, export
├── agent/ & cli/        # Agent stills, contact sheets, QC, rubric loop, CLI & MCP server
├── templates/           # Project base and four starter templates + agent briefs
├── ui/                  # React 19 + Vite timeline editor (prebuilt in ui/dist/)
├── voice/ & voice.js    # Voice engines (Edge, Kokoro, Pocket, Chatterbox, ElevenLabs, MiniMax)
├── sfx.js & music.js    # SFX starter/catalog, music library, loudness tools
└── engine/              # Shared Remotion install + @kit scene library
```

---

## Testing

```powershell
npm run doctor          # Environment & FFmpeg check
npm run test:doc        # Timeline document & command API (57 checks)
npm run test:review     # Review stops, hash approvals, gates & tweaks
npm run test:footage    # Media import, proxies, waveforms & subtitle trust gate (31 checks)
npm run test:audio      # Voice-caption binding, SFX, pronunciation, real FFmpeg ducking & loudnorm
npm run test:templates  # Starter templates, agent briefs & blank project flow
npm run test:fixup      # End-to-end scripted CLI + MCP flow (import -> transcript -> cut -> render -> QC)
npm run test:polish     # Command schemas, project pinning, MCP/CLI templates & audio, atomic writes, render lock
npm run test:api        # Cross-platform API sweep across every GET/POST route & security guard
npm run test:all        # Cross-platform full test runner (runs all available suites)
npm run build:ui        # Rebuild ui/dist/ after editing ui/src/
```

---

## Credits & Docs

- Built on **Pastecut** by [altzotify](https://github.com/altzotify-cell).
- Detailed workflow & contracts: [GUIDE.md](GUIDE.md) · [AGENT_RULES.md](AGENT_RULES.md) · [doc/COMMANDS.md](doc/COMMANDS.md) · [HANDOFF.md](HANDOFF.md)
