import { useEffect } from 'react';
import { useS, setGuide } from './store.js';

const K = ({ children }) => <kbd>{children}</kbd>;
const Row = ({ k, children }) => <tr><td className="gk">{k}</td><td>{children}</td></tr>;

export default function Guide() {
  const open = useS((s) => s.guide);
  useEffect(() => {
    if (!open) return;
    const key = (e) => { if (e.key === 'Escape') { e.stopPropagation(); setGuide(false); } };
    window.addEventListener('keydown', key, true); return () => window.removeEventListener('keydown', key, true);
  }, [open]);
  if (!open) return null;
  return (
    <div className="guide-back" onPointerDown={(e) => { if (e.target === e.currentTarget) setGuide(false); }}>
      <aside className="guide" role="dialog" aria-label="Editor guide">
        <h3>Editor guide <button className="mini" onClick={() => setGuide(false)} title="Close (Esc)">✕</button></h3>

        <h4>The basics</h4>
        <ol>
          <li><b>Add media.</b> Drag video, audio or pictures into the Media panel (or use Import). A small preview copy is made so playback stays smooth. Your original is never changed.</li>
          <li><b>Put it on the timeline.</b> Drag a card down onto a track, or double-click it to add at the playhead.</li>
          <li><b>Cut and arrange.</b> Click a clip to select it, move the playhead, press <K>S</K> to split. Drag clips to move them, drag a clip's edges to trim.</li>
          <li><b>Render.</b> Press <b>🎬 Render</b>. Use <b>Draft</b> to check the edit quickly, <b>Final</b> for the real thing.</li>
        </ol>

        <h4>Moving clips</h4>
        <ul>
          <li>Clips <b>snap</b> to the edges of other clips, to markers and to the playhead. A thin line shows what you are snapping to. Turn it off with <b>Snap</b> in the toolbar, or hold <K>Alt</K> while dragging.</li>
          <li>Drag a clip <b>over</b> another one and it slides to the nearest free spot beside it. If that is far away it goes to a free track, or a new track is made. Nothing is ever deleted by a drop.</li>
          <li>Hold <K>Shift</K> as you let go to <b>insert</b>: later clips on that track move right to make room.</li>
        </ul>

        <h4>Right-click</h4>
        <p>Right-click a clip for Split, Copy, Cut, Paste, Duplicate, Delete, Delete + close gap, Speed, Lock. Right-click an empty part of a track to paste there or add a title or caption. Right-click the ruler to add a marker. Right-click a media card for Add to timeline.</p>

        <h4>Keyboard</h4>
        <table><tbody>
          <Row k="Space">Play / pause</Row>
          <Row k="S">Split the selected clip (or the clip under the playhead)</Row>
          <Row k="Delete">Delete the selected clip</Row>
          <Row k="Shift + Delete">Delete and close the gap</Row>
          <Row k="Ctrl + C / X / V">Copy / cut / paste at the playhead</Row>
          <Row k="Ctrl + D">Duplicate the clip right after itself</Row>
          <Row k="Ctrl + Z / Ctrl + Y">Undo / redo</Row>
          <Row k="← →">One frame back / forward (Shift = one second)</Row>
          <Row k="Home / End">Start / end of the timeline</Row>
          <Row k="M">Add a marker at the playhead</Row>
          <Row k="+ / −  or Ctrl + wheel">Zoom the timeline</Row>
          <Row k="F1 or ?">Open this guide</Row>
        </tbody></table>

        <h4>Panels</h4>
        <p>Drag a panel's tab to move it next to or on top of another panel. Drag the lines between panels to resize. Hold <K>Shift</K> while dragging a tab to make it float. The <b>Panels</b> menu in the toolbar brings back a closed panel or resets the layout. Your layout is remembered.</p>

        <h4>Audio, Voice, SFX &amp; Music</h4>
        <ul>
          <li>Open the <b>Audio</b> tab (next to Media) to sync generated voice segments with <b>bound captions</b> (moving, trimming, splitting, or deleting a voice clip updates its caption automatically).</li>
          <li>Use the <b>Pronunciation list</b> to respell tricky words for TTS only while keeping normal spelling in captions.</li>
          <li>Load the 12 CC0 <b>Starter SFX</b> in one click, preview sounds, and drop SFX or Music clips at the playhead.</li>
          <li><b>Music ducking:</b> Music clips automatically duck under voice clips (live in Preview and in renders). Tune ducking and fade in/out in the Inspector.</li>
        </ul>

        <h4>Review stops, Agent &amp; Templates</h4>
        <ul>
          <li><b>Notes panel:</b> Switch between <b>Manual</b>, <b>Review stops</b> (default), and <b>Autopilot</b>. Inspect Cut list &amp; Storyboard contact sheets, approve stops, or ask for a plain-language change and view before/after diffs.</li>
          <li><b>📋 Templates:</b> Optional starter shelf (Movie Recap, Comic Recap, Stat Explainer, Short-Form 9:16) with tracks, beat markers, and an <code>AGENT_BRIEF.md</code>. Blank projects never require a template.</li>
        </ul>

        <h4>Draft or Final?</h4>
        <p>A <b>Draft</b> is small (720p), quick, and puts a number on each clip so you can say "clip 7 is too long". A <b>Final</b> is full size and applies <b>−16 LUFS loudnorm</b> to the audio mix. Pieces that did not change are reused, so the second render is faster than the first.</p>

        <h4>When something goes wrong</h4>
        <ul>
          <li><b>"Source file is missing"</b>: the editor already tries to find it again by itself. If a clip you linked from elsewhere on the PC was moved, right-click its card in Media and choose Relink, or put the file back. If it was a copy Cutwright made, import the file again.</li>
          <li><b>Nothing happens on a clip</b>: it may be locked (🔒). Right-click, Unlock.</li>
          <li><b>No preview yet</b>: the preview copy is still being made. The Media card shows a Processing badge.</li>
          <li><b>"Lost contact with the server"</b>: the black console window was closed. Start Cutwright again; the editor reconnects on its own.</li>
          <li><b>Changes from the main app</b> (switching project, project size, new scenes) appear here by themselves.</li>
        </ul>
      </aside>
    </div>
  );
}
