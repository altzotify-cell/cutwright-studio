'use strict';
/*
 * Phase 8: Four starter templates (movie recap, comic recap, stat explainer, short-form clip).
 * Each template provides a valid timeline document plus an agent brief.
 * Templates are an optional shelf and never block creating a blank project.
 */
const M = require('../doc/model');

function makeTimeline({ tracks, clips = [], markers = [], comments = [] }) {
  const doc = M.newTimeline();
  doc.tracks = tracks.map((t, i) => ({ id: `t${i + 1}`, kind: t.kind, name: t.name, muted: false }));
  let seq = doc.tracks.length;
  const next = (p) => `${p}${++seq}`;
  doc.clips = clips.map((c) => ({
    id: next('c'),
    type: c.type,
    trackId: c.trackId,
    name: c.name || '',
    start: c.start || 0,
    duration: c.duration || 90,
    assetId: '',
    in: 0,
    speed: 1,
    volume: c.volume !== undefined ? c.volume : 1,
    text: c.text || '',
    scene: c.scene || '',
    bindId: '',
    transition: c.transition || null,
    props: c.props || {},
  }));
  doc.markers = markers.map((m) => ({
    id: next('m'),
    frame: m.frame,
    label: m.label || '',
    color: m.color || '#f59e0b',
  }));
  doc.comments = comments.map((c) => ({
    id: next('k'),
    frame: c.frame || 0,
    text: c.text,
    author: 'user',
    resolved: false,
  }));
  doc.seq = seq;
  return M.repair(doc);
}

const STARTERS = [
  {
    id: 'movie-recap',
    name: 'Movie Recap',
    aspect: '16:9',
    width: 1920,
    height: 1080,
    fps: 30,
    tagline: 'Narrated footage recap with fast cuts, beat markers, SFX, and ducked music.',
    description: 'Pre-configured tracks for main footage, Remotion callout overlays, captions, voiceover, SFX, and ducked background music.',
    tags: ['16:9', 'recap', 'footage', 'voiceover'],
    buildTimeline(fps = 30) {
      return makeTimeline({
        tracks: [
          { kind: 'video', name: 'Footage' },
          { kind: 'video', name: 'Overlays' },
          { kind: 'caption', name: 'Captions' },
          { kind: 'audio', name: 'Voice' },
          { kind: 'audio', name: 'SFX' },
          { kind: 'audio', name: 'Music' },
        ],
        clips: [
          { type: 'title', trackId: 't2', name: 'Hook Title', text: 'THE MOMENT EVERYTHING CHANGED', start: 0, duration: fps * 3, transition: { type: 'fade', frames: 12 }, props: { y: -320, scale: 0.72 } },
          { type: 'caption', trackId: 't3', name: 'Opening line', text: 'Drop voiceover or sync from Audio > Voice', start: 0, duration: fps * 3, props: { y: 380 } },
        ],
        markers: [
          { frame: 0, label: 'Hook (0:00)', color: '#ef4444' },
          { frame: fps * 15, label: 'Setup (0:15)', color: '#3b82f6' },
          { frame: fps * 45, label: 'Turning Point (0:45)', color: '#f59e0b' },
          { frame: fps * 90, label: 'Climax (1:30)', color: '#a855f7' },
          { frame: fps * 120, label: 'Payoff / Outro (2:00)', color: '#22c55e' },
        ],
        comments: [
          { frame: 0, text: 'Template brief: Import source movie clips into Media, generate/sync voiceover on the Voice track, and keep cuts brisk (2-4 s) with ducked music.' },
        ],
      });
    },
    brief: `# Agent Brief — Movie Recap (16:9)

## Goal & Format
- **Format:** 1920×1080 @ 30 fps narrated movie recap.
- **Tracks:** \`t1\` Footage, \`t2\` Overlays (titles/Remotion alpha plates), \`t3\` Captions (bound to Voice), \`t4\` Voice, \`t5\` SFX, \`t6\` Music.

## Editorial Rules
1. **Voice-first spine:** Sync generated voiceover segments onto \`t4\` (Voice) with bound captions on \`t3\` (Captions) before cutting footage.
2. **Pacing:** Aim for 2–4 second visual cuts on \`t1\` (Footage). Avoid static shots longer than 5 seconds; trim or speed-adjust slightly to match narration beats.
3. **Overlays:** Use \`t2\` (Overlays) sparingly for character names, timestamps, or key plot callouts. Keep text inside safe zones and clear of bottom captions.
4. **Audio mix:** Place subtle whoosh/impact SFX on \`t5\` at major beat transitions. Add background music on \`t6\` with \`duck: 1, duckTo: 0.22\`. Final render applies \`-16 LUFS\` loudnorm automatically.

## Review Stops
- Follow the 4 review stops (Cut list → Storyboard → Plates → Draft review) unless the user switches to Autopilot.
`,
  },

  {
    id: 'comic-recap',
    name: 'Comic / Manga Recap',
    aspect: '16:9',
    width: 1920,
    height: 1080,
    fps: 30,
    tagline: 'Panel-by-panel storytelling with motion, impact SFX, and clean narration.',
    description: 'Built for still panels and artwork with an Overlays lane for kinetic highlights, callouts, and dramatic transitions.',
    tags: ['16:9', 'comic', 'manga', 'panels'],
    buildTimeline(fps = 30) {
      return makeTimeline({
        tracks: [
          { kind: 'video', name: 'Panels' },
          { kind: 'video', name: 'Overlays' },
          { kind: 'caption', name: 'Captions' },
          { kind: 'audio', name: 'Voice' },
          { kind: 'audio', name: 'SFX' },
          { kind: 'audio', name: 'Music' },
        ],
        clips: [
          { type: 'title', trackId: 't2', name: 'Chapter Card', text: 'CHAPTER 1', start: 0, duration: fps * 2.5, transition: { type: 'zoom', frames: 12 }, props: { y: 0, scale: 0.9 } },
        ],
        markers: [
          { frame: 0, label: 'Cold Open (0:00)', color: '#ef4444' },
          { frame: fps * 10, label: 'Panel Reveal (0:10)', color: '#3b82f6' },
          { frame: fps * 30, label: 'Action Beat (0:30)', color: '#f59e0b' },
          { frame: fps * 60, label: 'Cliffhanger (1:00)', color: '#a855f7' },
        ],
        comments: [
          { frame: 0, text: 'Template brief: Import comic panels as images, vary framing/scale/transitions so it never feels like a static slideshow, and punctuate panel turns with SFX.' },
        ],
      });
    },
    brief: `# Agent Brief — Comic / Manga Recap (16:9)

## Goal & Format
- **Format:** 1920×1080 @ 30 fps comic or manga panel recap.
- **Tracks:** \`t1\` Panels (images/stills), \`t2\` Overlays (kinetic highlights/scenes), \`t3\` Captions, \`t4\` Voice, \`t5\` SFX, \`t6\` Music.

## Editorial Rules
1. **No static slideshow:** Give panels intentional framing (\`cover: 1\`, \`scale\`, \`x/y\` focus) and vary transitions (\`slide\`, \`zoom\`, \`wipe\`, \`cut\`) or Remotion camera scenes for hero panels.
2. **Speech bubble clearance:** Position captions (\`t3\`) and title callouts (\`t2\`) so they never cover key faces or dialogue bubbles.
3. **Punctuation SFX:** Use starter or library whooshes, hits, and risers on \`t5\` at dramatic reveals and page turns.
4. **Music & loudness:** Bed music on \`t6\` with \`duck: 1, duckTo: 0.25\`. Final render normalises to \`-16 LUFS\`.

## Review Stops
- Present Cut list (panel order vs lines), Storyboard (motion & transitions), Plates, then Draft review.
`,
  },

  {
    id: 'stat-explainer',
    name: 'Stat Explainer',
    aspect: '16:9',
    width: 1920,
    height: 1080,
    fps: 30,
    tagline: 'Data-driven explainer mixing Remotion charts, kinetic type, and tight audio.',
    description: 'Includes a Background lane and a Charts & Scenes lane ready for Remotion @kit components, plus voice, UI SFX, and music.',
    tags: ['16:9', 'charts', 'explainer', 'remotion'],
    buildTimeline(fps = 30) {
      return makeTimeline({
        tracks: [
          { kind: 'video', name: 'Background' },
          { kind: 'video', name: 'Charts & Scenes' },
          { kind: 'caption', name: 'Captions' },
          { kind: 'audio', name: 'Voice' },
          { kind: 'audio', name: 'SFX' },
          { kind: 'audio', name: 'Music' },
        ],
        clips: [
          { type: 'scene', trackId: 't2', name: 'Hello', scene: 'Hello', start: 0, duration: fps * 3 },
          { type: 'title', trackId: 't2', name: 'Key Metric', text: '3.4× FASTER', start: fps * 10, duration: fps * 3, transition: { type: 'fade', frames: 10 }, props: { y: -40, scale: 1.0 } },
        ],
        markers: [
          { frame: 0, label: 'Thesis Question (0:00)', color: '#3b82f6' },
          { frame: fps * 10, label: 'Data Point 1 (0:10)', color: '#22c55e' },
          { frame: fps * 25, label: 'Comparison (0:25)', color: '#f59e0b' },
          { frame: fps * 45, label: 'Takeaway (0:45)', color: '#a855f7' },
        ],
        comments: [
          { frame: 0, text: 'Template brief: Build data visuals as Remotion scenes/overlays on Charts & Scenes (using @kit charts/diagram/kinetic), one clear idea per beat.' },
        ],
      });
    },
    brief: `# Agent Brief — Stat Explainer (16:9)

## Goal & Format
- **Format:** 1920×1080 @ 30 fps data & stat explainer.
- **Tracks:** \`t1\` Background (B-roll or dark textured footage), \`t2\` Charts & Scenes (Remotion TSX scenes & alpha overlays), \`t3\` Captions, \`t4\` Voice, \`t5\` SFX, \`t6\` Music.

## Editorial Rules
1. **One idea per beat:** Each scene or overlay plate should communicate one metric or comparison with strong scale contrast (big hero number + concise label).
2. **Use the Remotion kit:** Prefer \`@kit\` helpers (\`charts\`, \`diagram\`, \`kinetic\`, \`layers\`) and run safe apply + look-and-fix rubric checks on every custom scene.
3. **Land numbers on speech:** Align key stat reveals and UI \`tick\`/\`pop\` SFX on \`t5\` with the exact spoken word on \`t4\`.
4. **Clean audio bed:** Use light, unobtrusive music on \`t6\` with \`duck: 1, duckTo: 0.25\`.

## Review Stops
- Check Cut list, Storyboard, Plates contact sheet (every chart/overlay), and Draft review before final render.
`,
  },

  {
    id: 'short-form',
    name: 'Short-Form Clip',
    aspect: '9:16',
    width: 1080,
    height: 1920,
    fps: 30,
    tagline: 'Vertical 9:16 edit for Shorts, Reels, and TikTok with a 3-second hook.',
    description: 'Portrait 1080×1920 timeline with hook markers, safe-zone title & caption defaults, SFX punctuation, and ducked music.',
    tags: ['9:16', 'shorts', 'reels', 'tiktok'],
    buildTimeline(fps = 30) {
      return makeTimeline({
        tracks: [
          { kind: 'video', name: 'Footage (9:16)' },
          { kind: 'video', name: 'Overlays' },
          { kind: 'caption', name: 'Captions' },
          { kind: 'audio', name: 'Voice' },
          { kind: 'audio', name: 'SFX' },
          { kind: 'audio', name: 'Music' },
        ],
        clips: [
          { type: 'title', trackId: 't2', name: '3-Second Hook', text: 'WAIT FOR THIS…', start: 0, duration: fps * 3, transition: { type: 'zoom', frames: 8 }, props: { y: -380, scale: 0.85 } },
          { type: 'caption', trackId: 't3', name: 'Hook Caption', text: 'Bold center-safe captions go here', start: 0, duration: fps * 3, props: { y: 320, scale: 1.05 } },
        ],
        markers: [
          { frame: 0, label: 'Scroll-Stop Hook (0:00)', color: '#ef4444' },
          { frame: fps * 3, label: 'Value / Reveal (0:03)', color: '#f59e0b' },
          { frame: fps * 15, label: 'Proof / Twist (0:15)', color: '#3b82f6' },
          { frame: fps * 27, label: 'Loop / CTA (0:27)', color: '#22c55e' },
        ],
        comments: [
          { frame: 0, text: 'Template brief: Vertical 9:16 clip. Use Fill the frame (cover: 1) on landscape footage, keep captions inside the portrait safe zone, and hook in the first 3 seconds.' },
        ],
      });
    },
    brief: `# Agent Brief — Short-Form Clip (9:16)

## Goal & Format
- **Format:** 1080×1920 @ 30 fps vertical clip (YouTube Shorts / Reels / TikTok).
- **Tracks:** \`t1\` Footage (9:16), \`t2\` Overlays, \`t3\` Captions, \`t4\` Voice, \`t5\` SFX, \`t6\` Music.

## Editorial Rules
1. **0–3s Hook:** Start with immediate visual motion and a punchy hook title/line in the first 3 seconds.
2. **Portrait framing:** Set \`props.cover = 1\` (and adjust \`focusX\`) on any 16:9 footage so it fills the 9:16 frame cleanly without black bars.
3. **Portrait safe zone:** Keep titles and captions clear of the bottom 25% (platform captions/controls) and right edge (like/share buttons).
4. **Tight pacing & punchy audio:** Cut every 1.5–2.5 seconds, add subtle \`pop\`/\`whoosh\` SFX on \`t5\`, and duck music on \`t6\` (\`duck: 1, duckTo: 0.25\`). Final render normalises to \`-16 LUFS\`.

## Review Stops
- Confirm Cut list, Storyboard, Plates, and Draft review (or switch to Autopilot for rapid iteration).
`,
  },
];

const list = () => STARTERS.map((t) => ({
  id: t.id,
  name: t.name,
  aspect: t.aspect,
  width: t.width,
  height: t.height,
  fps: t.fps,
  tagline: t.tagline,
  description: t.description,
  tags: t.tags,
  brief: t.brief,
}));

const find = (id) => STARTERS.find((t) => t.id === id) || null;

module.exports = { STARTERS, list, find };
