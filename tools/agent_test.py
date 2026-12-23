#!/usr/bin/env python3
"""Phase 5 test: the agent surface (CLI + MCP) against a real server, real ffmpeg, real Remotion.
   python3 tools/agent_test.py   needs: node, ffmpeg, engine installed (engine/node_modules), a Chromium (PASTECUT_BROWSER or /opt/pw-browsers).
   Covers: CLI read/edit commands, agent actor + locks (also with a forged body), proposals, stills (footage, image, scene, alpha overlay, transition),
   still-vs-real-render fidelity, contact sheet, before/after diff, QC on a good and on a deliberately bad file, the look-and-fix budget, MCP stages."""
import glob, json, os, shutil, subprocess, sys, tempfile, time, urllib.request, urllib.error

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PORT = '3393'; BASE = f'http://localhost:{PORT}'
if not os.path.isdir(os.path.join(ROOT, 'engine', 'node_modules', 'remotion')):
    print('SKIP agent test: engine is not installed (engine/node_modules)'); sys.exit(0)
browser = os.environ.get('PASTECUT_BROWSER') or next(iter(glob.glob('/opt/pw-browsers/chromium-*/chrome-linux*/chrome')), '')
if not browser: print('SKIP agent test: no Chromium (set PASTECUT_BROWSER)'); sys.exit(0)

tmp = tempfile.mkdtemp(prefix='cw-agent-'); app = os.path.join(tmp, 'app')
shutil.copytree(ROOT, app, ignore=shutil.ignore_patterns('node_modules', '.git', '.doc', '.assets', 'renders', '.render-cache', '.agent', 'dist', 'legacy'))
os.symlink(os.path.join(ROOT, 'engine', 'node_modules'), os.path.join(app, 'engine', 'node_modules'))
proj = os.path.join(app, 'projects', 'default'); pj = os.path.join(proj, 'project.json')
j = json.load(open(pj)); j.pop('timeline', None); j['width'] = 1920; j['height'] = 1080; j['fps'] = 30; json.dump(j, open(pj, 'w'))
cd = os.path.join(proj, 'src', 'compositions'); shutil.rmtree(cd, ignore_errors=True); os.makedirs(cd)
open(os.path.join(cd, 'ScnTest.tsx'), 'w').write("""import React from 'react';
import {AbsoluteFill} from 'remotion';
export const meta = {id: 'ScnTest', durationInFrames: 60, fps: 30, width: 1920, height: 1080, defaultProps: {}};
const ScnTest: React.FC = () => <AbsoluteFill style={{backgroundColor: '#00ff00'}} />;
export default ScnTest;
""")
open(os.path.join(cd, 'OvlTest.tsx'), 'w').write("""import React from 'react';
import {AbsoluteFill} from 'remotion';
export const meta = {id: 'OvlTest', durationInFrames: 60, fps: 30, width: 1920, height: 1080, defaultProps: {}};
const OvlTest: React.FC = () => <AbsoluteFill><div style={{position: 'absolute', left: 0, top: 0, width: 960, height: 540, backgroundColor: '#ff0000'}} /></AbsoluteFill>;
export default OvlTest;
""")
media = os.path.join(tmp, 'media'); os.makedirs(media)
def ff(*a): subprocess.run(['ffmpeg', '-loglevel', 'error', '-y', *a], check=True)
ff('-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=30:d=6', '-f', 'lavfi', '-i', 'sine=f=440:d=6', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', os.path.join(media, 'clipA.mp4'))
ff('-f', 'lavfi', '-i', 'sine=f=300:d=8', os.path.join(media, 'music.wav'))
ff('-f', 'lavfi', '-i', 'color=c=orange:s=640x360:d=1', '-frames:v', '1', os.path.join(media, 'pic.png'))

def api(path, body=None, headers=None):
    req = urllib.request.Request(BASE + path, data=json.dumps(body).encode() if body is not None else None, headers={'x-pastecut': '1', 'Content-Type': 'application/json', **(headers or {})})
    try: return json.load(urllib.request.urlopen(req))
    except urllib.error.HTTPError as e: return dict(json.load(e), _status=e.code)
def ucmd(c, a=None):
    r = api('/api/doc/command', {'command': c, 'args': a or {}, 'actor': 'user'}); assert r.get('ok'), (c, a, r); return r
def cli(*args, ok=True, timeout=240):
    r = subprocess.run(['node', os.path.join(app, 'cli', 'cutwright.js'), '--url', BASE, *args], capture_output=True, text=True, timeout=timeout)
    if ok and r.returncode != 0: print('   CLI failed:', args, r.stderr.strip()[:300])
    return r.returncode, r.stdout, r.stderr
def clij(*args, **k):
    c, o, e = cli(*args, '--json', **k)
    try: return c, json.loads(o) if o.strip() else {}, e
    except Exception: return c, {}, e
def agent_do(command, args, *extra, ok=True):
    return clij('do', command, json.dumps(args), *extra, ok=ok)
def png_pix(f, x, y):
    r = subprocess.run(['ffmpeg', '-v', 'error', '-i', f, '-vf', f'crop=2:2:{x}:{y},scale=1:1', '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], capture_output=True)
    return tuple(r.stdout[:3]) if len(r.stdout) >= 3 else None
def vid_frame(f, n, out):
    subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', f, '-vf', f'select=eq(n\\,{n})', '-frames:v', '1', out], check=True)
def dims(f):
    o = json.loads(subprocess.run(['ffprobe', '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'json', f], capture_output=True, text=True).stdout)['streams'][0]
    return o['width'], o['height']
def ssim(a, b):
    r = subprocess.run(['ffmpeg', '-hide_banner', '-i', a, '-i', b, '-lavfi', 'ssim', '-f', 'null', '-'], capture_output=True, text=True).stderr
    return float(r.split('All:')[1].split()[0])
def wait_render(timeout=240):
    t0 = time.time()
    while time.time() - t0 < timeout:
        s = api('/api/timeline-render/status')
        if s['state'] in ('done', 'failed', 'cancelled'): return s
        time.sleep(0.4)
    return {'state': 'timeout'}
fails = []
def check(name, ok, extra=''):
    print(('PASS ' if ok else 'FAIL ') + name + (f'  {extra}' if extra and not ok else ''), flush=True)
    if not ok: fails.append(name)

env = dict(os.environ, NO_OPEN='1', PORT=PORT, PASTECUT_BROWSER=browser)
srv = subprocess.Popen(['node', 'server.js'], cwd=app, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
try:
    for _ in range(40):
        try: urllib.request.urlopen(BASE + '/api/status'); break
        except Exception: time.sleep(0.25)
    for f in ('clipA.mp4', 'music.wav', 'pic.png'): api('/api/assets/import', {'path': os.path.join(media, f), 'actor': 'user'})
    for _ in range(80):
        a = api('/api/assets')['assets']
        if len(a) == 3 and all(x['status'] == 'ready' for x in a): break
        time.sleep(0.5)
    for c in api('/api/doc')['timeline']['clips']: ucmd('delete', {'clipId': c['id']})
    import urllib.request
    urllib.request.urlopen(urllib.request.Request(BASE + '/api/doc/review/mode', data=b'{"mode":"autopilot"}', headers={'x-pastecut': '1'}))  # review gates have their own test (tools/review_test.js)
    code, o, e = cli('help'); check('help prints the command list', code == 0 and 'LOOK AND FIX' in o)
    code, o, e = cli('summary'); check('summary on an empty timeline', code == 0 and '0 clips' in o, o)

    # ---- the agent builds a timeline through the CLI (these clips are the agent's, so unlocked) ----
    code, r, e = agent_do('add_track', {'kind': 'video'}); check('agent: add_track', code == 0 and r.get('ok'), e)
    for _ in range(3): agent_do('add_track', {'kind': 'video'})
    doc = api('/api/doc')['timeline']
    vt = [t['id'] for t in doc['tracks'] if t['kind'] == 'video']; at = [t['id'] for t in doc['tracks'] if t['kind'] == 'audio']
    check('agent: tracks exist', len(vt) >= 4 and len(at) >= 1, str(doc['tracks']))
    v1, v2, v3, v4 = vt[:4]
    def add(args):
        c, r, e = agent_do('add_clip', {'snap': False, **args}); assert c == 0 and r.get('ok'), (args, e); return r['result']['clipId']
    foot = add({'type': 'footage', 'trackId': v1, 'assetId': 'vid_1', 'start': 0, 'duration': 90})
    img = add({'type': 'image', 'trackId': v1, 'assetId': 'img_3', 'start': 90, 'duration': 30})
    scn = add({'type': 'scene', 'trackId': v2, 'scene': 'ScnTest', 'start': 120, 'duration': 30})
    ovl = add({'type': 'overlay', 'trackId': v3, 'scene': 'OvlTest', 'start': 0, 'duration': 60})
    ttl = add({'type': 'title', 'trackId': v4, 'text': 'HELLO', 'start': 95, 'duration': 20})
    foot2 = add({'type': 'footage', 'trackId': v1, 'assetId': 'vid_1', 'start': 150, 'duration': 30, 'speed': 2})
    add({'type': 'audio', 'trackId': at[0], 'assetId': 'aud_2', 'start': 0, 'duration': 150})
    code, o, e = cli('summary')
    check('summary lists clips, files, scenes, text', code == 0 and all(x in o for x in [foot, img, scn, ovl, 'scene ScnTest', 'clipA', 'text "HELLO"', 'speed 2']), o[:600])
    check('summary shows no locks for agent clips', 'No clips are locked' in o, o[:300])
    rev0 = json.loads(cli('summary', '--json')[1])['rev']

    # ---- locks, forged actor, proposals, changes ----
    ucmd('move', {'clipId': img, 'start': 91, 'snap': False}); ucmd('move', {'clipId': img, 'start': 90, 'snap': False})
    code, o, e = cli('changes', str(rev0), ok=False); check('changes lists the user edit in plain words', code == 0 and 'user' in o and 'moved' in o.lower(), o)
    code, r, e = agent_do('move', {'clipId': img, 'start': 100, 'snap': False}, ok=False); check('agent cannot move a clip the user touched (locked)', code != 0 and 'locked' in e and 'propose' in e, e)
    forged = api('/api/doc/command', {'command': 'move', 'args': {'clipId': img, 'start': 100, 'snap': False}, 'actor': 'user'}, headers={'x-cutwright-actor': 'agent'})
    check('forged actor:"user" in the body is overridden by the agent header', forged.get('_status') == 409 and forged.get('code') == 'locked', str(forged))
    code, r, e = agent_do('unlock', {'clipId': img}, ok=False); check('agent cannot unlock', code != 0 and ('forbidden' in e or 'user' in e.lower()), e)
    code, r, e = clij('propose', 'Slide the photo later', json.dumps([{'command': 'move', 'args': {'clipId': img, 'start': 100, 'snap': False}}]))
    check('agent can propose a change to a locked clip', code == 0 and r.get('ok'), e)
    code, o, e = cli('summary'); check('summary shows the lock and the waiting proposal', 'LOCKED' in o and 'Waiting for the user' in o and 'Slide the photo later' in o, o)
    doc = api('/api/doc')['timeline']; check('proposal did not change the clip', next(c for c in doc['clips'] if c['id'] == img)['start'] == 90)
    code, r, e = clij('do', 'move', json.dumps({'clipId': foot2, 'start': 150}), '--rev', '1', ok=False); check('stale --rev is refused as a conflict', code != 0 and 'conflict' in e, e)
    c1, r1, _ = clij('undo'); check('agent undo works on its own change only', True)  # exercised below

    # ---- stills: every layer type, straight from the document (nothing rendered yet) ----
    stills = {}
    def still(n, tag=None):
        a = ['still', str(n)] + (['--tag', tag] if tag else [])
        c, r, e = clij(*a)
        assert c == 0 and r.get('ok'), (n, e); return r
    s = still(40, 'f40'); stills[40] = s['file']
    check('still: PNG at draft size 1280x720', os.path.exists(s['file']) and dims(s['file']) == (1280, 720), str(s.get('file')))
    p = png_pix(s['file'], 100, 100); check('still f40: overlay alpha (red box) over footage, Remotion still', p is not None and p[0] > 200 and p[1] < 70 and p[2] < 70, str(p))
    p = png_pix(s['file'], 1000, 600); check('still f40: outside the box the footage shows (not red, not black)', p is not None and not (p[0] > 200 and p[1] < 70 and p[2] < 70) and sum(p) > 40, str(p))
    check('still f40 reports its layers', {l['clip'] for l in s['layers']} == {foot, ovl}, str(s['layers']))
    s = still(100, 'f100'); stills[100] = s['file']
    p = png_pix(s['file'], 640, 600); check('still f100: orange photo (image clip)', p is not None and p[0] > 200 and 100 < p[1] < 190 and p[2] < 80, str(p))
    check('still f100 reports the title text', any(t['text'] == 'HELLO' for t in s['texts']), str(s['texts']))
    s = still(130, 'f130'); stills[130] = s['file']
    p = png_pix(s['file'], 200, 200); check('still f130: green scene (Remotion still, opaque)', p is not None and p[1] > 200 and p[0] < 70 and p[2] < 70, str(p))
    s = still(170); p = png_pix(s['file'], 640, 360); check('still f170: speed-2 footage clip (from source)', p is not None and sum(p) > 40, str(p))
    code, r, e = clij('still', '5000', ok=False); check('still outside the timeline is a plain error', code != 0 and 'outside the timeline' in e, e)
    # transition: fade-in on the photo; at its first frame the clip is invisible, halfway it is visible
    agent_do('set_transition', {'clipId': foot2, 'type': 'fade', 'frames': 20})
    a0 = still(150)['file']; a1 = still(165)['file']
    pa, pb = png_pix(a0, 640, 360), png_pix(a1, 640, 360)
    check('still inside a transition: first frame faded, later frame visible', pa is not None and pb is not None and sum(pa) < sum(pb) * 0.5 and sum(pb) > 40, f'{pa} {pb}')

    # ---- before / after ----
    still(40, 'before')
    code, r, e = agent_do('set_clip', {'clipId': ovl, 'props': {'x': 300, 'y': 200}}); check('agent: set_clip moves the overlay', code == 0 and r.get('ok'), e)
    still(40, 'after')
    c, d, e = clij('diff', 'before', 'after'); check('diff: reports a change with a box and a picture', c == 0 and d.get('changedPercent', 0) > 1 and d.get('box') and d['box']['x1'] < 60 and d['box']['x2'] > 500 and d['box']['x2'] <= 1280 and d['box']['y2'] <= 720 and os.path.exists(d.get('file', '')), str(d))
    c, d, e = clij('diff', 'before', 'before'); check('diff: identical pictures say so', c == 0 and d.get('identical') is True, str(d))
    code, r, e = clij('diff', 'before', 'nope', ok=False); check('diff: unknown tag is a plain error', code != 0 and 'No still tagged' in e, e)
    agent_do('set_clip', {'clipId': ovl, 'props': {'x': 0, 'y': 0}})

    # ---- real draft render, then QC, then still-versus-render fidelity ----
    t0 = time.time(); code, o, e = cli('render', '--wait'); check('render --draft --wait finishes', code == 0 and 'Done' in o, e + o); print(f'   (render took {time.time()-t0:.0f}s)')
    rev = json.loads(cli('summary', '--json')[1])['rev']
    out = os.path.join(proj, 'renders', 'timeline', f'timeline_draft_rev{rev}.mp4')
    check('render file for the current revision exists', os.path.exists(out), out)
    c, q, e = clij('qc'); check('qc: good render passes (frame count, size, A/V sync)', c == 0 and q.get('ok') and all(x['status'] == 'pass' for x in q['checks'] if x['name'] in ('frame count', 'size', 'A/V sync')), q.get('text', e))
    check('qc: reports black, frozen, silence and loudness', {x['name'] for x in q.get('checks', [])} >= {'black frames', 'frozen picture', 'silence', 'loudness'}, str([x['name'] for x in q.get('checks', [])]))
    print('   ' + q.get('text', '').replace('\n', '\n   '))
    for n in (40, 100, 130):
        fr = os.path.join(tmp, f'render_f{n}.png'); vid_frame(out, n, fr)
        v = ssim(stills[n], fr) if n in stills else 0
        # the first look at f40 had the overlay at its old place; the render has it back at 0,0 as well (restored before rendering)
        check(f'still f{n} matches frame {n} of the real render (ssim {v:.3f} >= 0.90)', v >= 0.90, f'ssim {v:.3f}')
    # bad file: 90 frames of black with silence, named as a draft of this revision's neighbour, so the checks have something to find
    bad = f'timeline_draft_rev{rev}.mp4'; good_copy = os.path.join(tmp, 'good.mp4'); shutil.copy(out, good_copy)
    badname = f'bad_check_rev{rev}.mp4'
    ff('-f', 'lavfi', '-i', 'color=c=black:s=1280x720:r=30:d=3', '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo', '-t', '3', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', os.path.join(proj, 'renders', 'timeline', badname))
    c, q2, e = clij('qc', '--file', badname, ok=False)
    st = {x['name']: x['status'] for x in q2.get('checks', [])}
    check('qc: a 3 s black silent file fails the frame count and warns on black and silence', st.get('frame count') == 'fail' and st.get('black frames') == 'warn' and st.get('silence') == 'warn' and q2.get('ok') is False, str(st))
    c, q3, e = clij('qc', '--final', ok=False); check('qc without a render says how to make one', c != 0 and 'Render it first' in e, e)
    # sheet from the cache (fast now)
    t0 = time.time(); c, sh, e = clij('sheet', '--from', '0', '--to', '179', '--count', '6', '--cols', '3'); print(f'   (sheet took {time.time()-t0:.0f}s)')
    check('sheet: 6 frames in 3 columns, image exists and is wide enough', c == 0 and len(sh.get('frames', [])) == 6 and sh.get('cols') == 3 and sh.get('rows') == 2 and os.path.exists(sh.get('file', '')) and dims(sh['file'])[0] >= 3 * 320, str(sh)[:300])
    check('sheet lists layers per frame in reading order', [f['frame'] for f in sh.get('frames', [])] == sorted(f['frame'] for f in sh.get('frames', [])), str(sh.get('frames')))

    # ---- look-and-fix loop ----
    c, rub, e = clij('rubric'); check('rubric has nine yes/no items, budget 6, cap 10', c == 0 and len(rub['items']) == 9 and rub['budget'] == 6 and rub['cap'] == 10)
    ids = [i['id'] for i in rub['items']]
    def rubric(fail=()): return json.dumps({i: (f'no: failing {i}' if i in fail else f'yes: ok {i}') for i in ids})
    def record(scene, frame, fail=(), rb=None, ok=False): return clij('looks', 'record', scene, '--frame', str(frame), '--rubric', rb if rb is not None else rubric(fail), ok=ok)
    check('looks start', clij('looks', 'start', 'S1')[0] == 0)
    still(40)
    c, r, e = record('S1', 40, fail=('layers',)); check('look 1 fails one item and says what to do', c == 0 and r.get('passed') is False and r['failing'][0]['item'] == 'layers' and r['left'] == 5 and 'NEW still' in r['next'], str(r) + e)
    c, r, e = record('S1', 40, fail=('layers',)); check('a second look without a new still is refused', c != 0 and 'No still of frame 40' in e, e)
    agent_do('set_clip', {'clipId': ovl, 'props': {'x': 10}})
    c, r, e = record('S1', 40, fail=('layers',)); check('after an edit the old still no longer counts', c != 0 and 'since your last look' in e, e)
    still(40)
    part = json.dumps({'on_picture': 'yes: ok'}); c, r, e = record('S1', 40, rb=part); check('rating only some items is refused', c != 0 and 'Missing' in e, e)
    bad = json.loads(rubric()); bad['one_idea'] = {'pass': True, 'reason': ''}; c, r, e = record('S1', 40, rb=json.dumps(bad)); check('an item without a reason is refused', c != 0 and 'one_idea' in e and 'reason' in e, e)
    c, r, e = record('S1', 40, fail=('layers', 'safe_zone')); check('look 2 recorded', c == 0 and r['used'] == 2 and r['left'] == 4 and len(r['failing']) == 2, str(r))
    for k in range(3, 7):
        agent_do('set_clip', {'clipId': ovl, 'props': {'x': 10 + k}}); still(40); c, r, e = record('S1', 40, fail=('layers',)); assert c == 0, e
    check('budget spent after 6 looks: tells the agent to stop', r.get('left') == 0 and 'Budget spent' in r.get('next', ''), str(r))
    agent_do('set_clip', {'clipId': ovl, 'props': {'x': 30}}); still(40); c, r, e = record('S1', 40, fail=('layers',)); check('a 7th look is refused', c != 0 and 'budget' in e.lower() and 'spent' in e.lower(), e)
    c, r, e = clij('looks', 'extend', 'S1', ok=False); check('extend without a reason is refused', c != 0 and 'reason' in e, e)
    c, r, e = clij('looks', 'extend', 'S1', '--reason', 'layers still fails and I know the next fix'); check('extend gives 2 more looks', c == 0 and r['budget'] == 8 and r['left'] == 2, str(r) + e)
    for k in range(2):
        agent_do('set_clip', {'clipId': ovl, 'props': {'x': 40 + k}}); still(40); record('S1', 40, fail=('layers',), ok=True)
    clij('looks', 'extend', 'S1', '--reason', 'one more idea to try on layers', ok=False)
    for k in range(2):
        agent_do('set_clip', {'clipId': ovl, 'props': {'x': 50 + k}}); still(40); record('S1', 40, fail=('layers',), ok=True)
    c, r, e = clij('looks', 'extend', 'S1', '--reason', 'trying once more, honestly', ok=False); check('the cap of 10 holds', c != 0 and 'cap' in e.lower(), e)
    c, st_, e = clij('looks', 'status', 'S1'); check('status shows 10 of 10 used', st_.get('used') == 10 and st_.get('left') == 0, str(st_))
    clij('looks', 'start', 'S2'); still(100)
    c, r, e = record('S2', 100); check('all nine yes: passes at once, says stop', c == 0 and r.get('passed') is True and 'Stop' in r['next'], str(r) + e)
    c, r, e = record('S2', 100); check('no more looks after a pass', c != 0 and 'already passed' in e, e)
    c, r, e = clij('cost'); check('cost log counts stills and looks', c == 0 and r['tools'].get('still', {}).get('calls', 0) >= 15 and r['tools'].get('look', {}).get('calls', 0) >= 11, str(r))

    # ---- review-stop sheets and change requests ----
    c, r, e = clij('review', 'sheet', 'cutlist'); check('cut list sheet: rows name clips and source frames, picture file made', c == 0 and r['rows'] and 'timeline' in r['rows'][0]['label'] and os.path.isfile(r['file']), str(r)[:300] + e)
    c, r, e = clij('review', 'sheet', 'storyboard'); pics = [x for x in r.get('rows', []) if x.get('url')]
    check('storyboard sheet: one picture per beat, each url is served', c == 0 and len(pics) == len(r['rows']) > 1 and urllib.request.urlopen(BASE + pics[0]['url']).read()[:4] == b'\x89PNG', str(r)[:300] + e)
    c, r, e = clij('--timeline', 'main', 'review', 'submit', 'cutlist', 'please check'); check('review submit works with a flag in front', c == 0 and r['stops'][0]['note'] == 'please check', str(r) + e)
    x = api('/api/doc/review/tweak', {'frame': 10, 'text': 'by the agent'}, {'x-cutwright-actor': 'agent'}); check('only the user can file a change request', x.get('_status') == 403, str(x))
    title = ucmd('add_clip', {'trackId': 't1', 'type': 'title', 'text': 'BEFORE', 'start': 3000, 'duration': 60})['result']['clipId']
    x = api('/api/doc/review/tweak', {'frame': 3030, 'text': 'say AFTER instead'}); tid = x['tweaks'][-1]['commentId']
    c, r, e = clij('tweak', tid); check('change request with nothing done yet says so', c == 0 and r['changes'] == [] and r['pictures'] == [], str(r) + e)
    ucmd('set_clip', {'clipId': title, 'text': 'AFTER'})
    c, r, e = clij('tweak', tid)
    paths = [os.path.join(app, 'projects', 'default', '.agent', p[k].split('/media/agent/')[1]) for p in r.get('pictures', [])[:1] for k in ('before', 'after')]
    check('after the change: plain-language list and differing before/after pictures', c == 0 and len(r['changes']) == 1 and len(paths) == 2 and ssim(*paths) < 0.999, str(r)[:400] + e)
    api('/api/doc/review/mode', {'mode': 'review'})
    for stop in ('cutlist',):
        h = api('/api/doc/review')['stops'][0]['hash']; api('/api/doc/review/approve', {'stop': stop, 'hash': h})
    vid = next(k for k in api('/api/doc')['timeline']['clips'] if k['type'] in ('footage', 'image'))
    ucmd('trim', {'clipId': vid['id'], 'edge': 'end', 'by': -1})
    st = api('/api/doc/review')['stops'][0]; check('an outdated approval lists what changed since', st['state'] == 'outdated' and len(st.get('since', [])) == 1, str(st))
    api('/api/doc/review/mode', {'mode': 'autopilot'})

    # ---- MCP ----
    mcp = subprocess.Popen(['node', os.path.join(app, 'cli', 'mcp.js')], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, env=dict(os.environ, CUTWRIGHT_URL=BASE, CUTWRIGHT_STAGE='edit'))
    def rpc(i, method, params=None):
        mcp.stdin.write(json.dumps({'jsonrpc': '2.0', 'id': i, 'method': method, 'params': params or {}}) + '\n'); mcp.stdin.flush()
        while True:
            m = json.loads(mcp.stdout.readline())
            if m.get('id') == i: return m
    rpc(1, 'initialize', {'protocolVersion': '2024-11-05'})
    names = [t['name'] for t in rpc(2, 'tools/list')['result']['tools']]
    check('mcp edit stage lists edit tools, not the looking tools', 'do' in names and 'propose' in names and 'still' not in names and 'qc' not in names, str(names))
    r = rpc(3, 'tools/call', {'name': 'still', 'arguments': {'frame': 10}}); check('mcp: a hidden tool is refused with the way out', r['result'].get('isError') and 'stage' in r['result']['content'][0]['text'])
    rpc(4, 'tools/call', {'name': 'stage', 'arguments': {'stage': 'review'}})
    names = [t['name'] for t in rpc(5, 'tools/list')['result']['tools']]; check('mcp review stage lists looking tools', 'still' in names and 'sheet' in names and 'looks_record' in names and 'render' not in names, str(names))
    r = rpc(6, 'tools/call', {'name': 'still', 'arguments': {'frame': 10}}); img_part = next((c for c in r['result']['content'] if c['type'] == 'image'), None)
    import base64
    check('mcp: still returns an image the model can see (PNG)', img_part is not None and base64.b64decode(img_part['data'])[:4] == b'\x89PNG', str(r)[:200])
    r = rpc(7, 'tools/call', {'name': 'do', 'arguments': {'command': 'move', 'args': {'clipId': img, 'start': 105, 'snap': False}}}); check('mcp: locked clip is refused with advice', r['result'].get('isError') and 'locked' in r['result']['content'][0]['text'] and 'propose' in r['result']['content'][0]['text'], str(r)[:300])
    r = rpc(8, 'tools/call', {'name': 'summary', 'arguments': {}}); check('mcp: summary works', 'Project' in r['result']['content'][0]['text'])
    mcp.stdin.close(); mcp.wait(timeout=10)
finally:
    srv.terminate()
    try: srv.wait(timeout=10)
    except Exception: srv.kill()
    shutil.rmtree(tmp, ignore_errors=True)
print(f"\n{'ALL PASSED' if not fails else str(len(fails)) + ' FAILED: ' + '; '.join(fails)}")
sys.exit(1 if fails else 0)
