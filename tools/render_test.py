#!/usr/bin/env python3
"""Phase 4 test: the timeline renders for real (ffmpeg lane + Remotion lane + composite + audio), caching, draft mode, alpha.
   python3 tools/render_test.py     needs: node, ffmpeg, engine installed (engine/node_modules), a Chromium (PASTECUT_BROWSER or /opt/pw-browsers)."""
import glob, json, os, shutil, subprocess, sys, tempfile, time, urllib.request, urllib.error

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PORT = '3392'; BASE = f'http://localhost:{PORT}'
if not os.path.isdir(os.path.join(ROOT, 'engine', 'node_modules', 'remotion')):
    print('SKIP render test: engine is not installed (engine/node_modules)'); sys.exit(0)
browser = os.environ.get('PASTECUT_BROWSER') or next(iter(glob.glob('/opt/pw-browsers/chromium-*/chrome-linux*/chrome')), '')
if not browser: print('SKIP render test: no Chromium (set PASTECUT_BROWSER)'); sys.exit(0)

tmp = tempfile.mkdtemp(prefix='cw-render-')
app = os.path.join(tmp, 'app')
shutil.copytree(ROOT, app, ignore=shutil.ignore_patterns('node_modules', '.git', '.doc', '.assets', 'renders', '.render-cache', 'dist'))
os.symlink(os.path.join(ROOT, 'engine', 'node_modules'), os.path.join(app, 'engine', 'node_modules'))
proj = os.path.join(app, 'projects', 'default')
pj = os.path.join(proj, 'project.json'); j = json.load(open(pj)); j.pop('timeline', None); j['width'] = 1920; j['height'] = 1080; j['fps'] = 30; json.dump(j, open(pj, 'w'))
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

def api(path, body=None):
    req = urllib.request.Request(BASE + path, data=json.dumps(body).encode() if body is not None else None, headers={'x-pastecut': '1', 'Content-Type': 'application/json'})
    try: return json.load(urllib.request.urlopen(req))
    except urllib.error.HTTPError as e: return dict(json.load(e), _status=e.code)
def cmd(c, a=None): 
    r = api('/api/doc/command', {'command': c, 'args': a or {}, 'actor': 'user'})
    assert r.get('ok'), (c, a, r); return r
def probe(f, entries):
    return subprocess.run(['ffprobe', '-v', 'error', *entries, '-of', 'json', f], capture_output=True, text=True).stdout
def pix(f, frame, x, y):
    r = subprocess.run(['ffmpeg', '-v', 'error', '-i', f, '-vf', f'select=eq(n\\,{frame}),crop=2:2:{x}:{y},scale=1:1', '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], capture_output=True)
    return tuple(r.stdout[:3]) if len(r.stdout) >= 3 else None
def bright_in_row(f, frame, y, x0, x1):
    r = subprocess.run(['ffmpeg', '-v', 'error', '-i', f, '-vf', f'select=eq(n\\,{frame}),crop={x1-x0}:2:{x0}:{y}', '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], capture_output=True).stdout
    return any(r[i] > 235 and r[i+1] > 235 and r[i+2] > 235 for i in range(0, len(r) - 2, 3))
def any_above(f, frame, y, x0, x1, thr):
    r = subprocess.run(['ffmpeg', '-v', 'error', '-i', f, '-vf', f'select=eq(n\\,{frame}),crop={x1-x0}:2:{x0}:{y}', '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], capture_output=True).stdout
    return any(max(r[i:i+3]) > thr for i in range(0, len(r) - 2, 3))
def green(p): return p is not None and p[1] > 200 and p[0] < 70 and p[2] < 70
def wait_render(timeout=240):
    t0 = time.time()
    while time.time() - t0 < timeout:
        s = api('/api/timeline-render/status')
        if s['state'] in ('done', 'failed', 'cancelled'): return s
        time.sleep(0.4)
    return {'state': 'timeout'}
def rnd(draft):
    r = api('/api/timeline-render/start', {'draft': draft}); assert r.get('ok'), r
    return wait_render()

fails = []
def check(name, ok, extra=''):
    print(('PASS ' if ok else 'FAIL ') + name + (f'  {extra}' if extra and not ok else ''))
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
    doc = api('/api/doc')['timeline']
    for c in doc['clips']: cmd('delete', {'clipId': c['id']})  # the migration turned the two test scenes into clips; start clean
    doc = api('/api/doc')['timeline']
    v1 = [t for t in doc['tracks'] if t['kind'] == 'video'][0]['id']; a1 = [t for t in doc['tracks'] if t['kind'] == 'audio'][0]['id']
    cmd('add_track', {'kind': 'video'}); cmd('add_track', {'kind': 'video'}); cmd('add_track', {'kind': 'video'})
    vt = [t['id'] for t in api('/api/doc')['timeline']['tracks'] if t['kind'] == 'video']
    foot = cmd('add_clip', {'type': 'footage', 'trackId': v1, 'assetId': 'vid_1', 'start': 0, 'duration': 90, 'snap': False})['result']['clipId']
    cmd('add_clip', {'type': 'image', 'trackId': v1, 'assetId': 'img_3', 'start': 90, 'duration': 30, 'snap': False})
    cmd('add_clip', {'type': 'footage', 'trackId': v1, 'assetId': 'vid_1', 'start': 150, 'duration': 30, 'speed': 2, 'snap': False})
    scn = cmd('add_clip', {'type': 'scene', 'trackId': vt[1], 'scene': 'ScnTest', 'start': 120, 'duration': 30, 'snap': False})['result']['clipId']
    cmd('add_clip', {'type': 'overlay', 'trackId': vt[2], 'scene': 'OvlTest', 'start': 0, 'duration': 60, 'snap': False})
    cmd('add_clip', {'type': 'title', 'trackId': vt[3], 'text': 'HELLO', 'start': 95, 'duration': 20, 'snap': False})
    cmd('add_clip', {'type': 'audio', 'trackId': a1, 'assetId': 'aud_2', 'start': 0, 'duration': 150, 'snap': False})

    plan = api('/api/timeline-render/plan?draft=0')
    check('plan: clips sorted into lanes, estimate given', plan.get('ok') and plan['laneA'] == 3 and plan['laneB'] == 2 and plan['texts'] == 1 and plan['audio'] == 3 and plan['estimate']['seconds'] > 0 and plan['estimate']['cached'] == 0, json.dumps(plan)[:400])
    s1 = rnd(False)
    check('final render succeeds', s1['state'] == 'done', s1.get('error'))
    out = os.path.join(proj, 'renders', 'timeline', s1.get('file') or 'none.mp4')
    info = json.loads(probe(out, ['-show_entries', 'stream=codec_type,width,height,nb_frames,r_frame_rate,duration'])) if os.path.exists(out) else {'streams': []}
    v = next((s for s in info['streams'] if s['codec_type'] == 'video'), {}); au = next((s for s in info['streams'] if s['codec_type'] == 'audio'), None)
    check('output is 1920x1080, 30 fps, exactly 180 frames', (v.get('width'), v.get('height'), v.get('r_frame_rate'), v.get('nb_frames')) == (1920, 1080, '30/1', '180'), str(v))
    check('output has an audio track', au is not None)
    vol = subprocess.run(['ffmpeg', '-hide_banner', '-i', out, '-af', 'volumedetect', '-vn', '-f', 'null', '-'], capture_output=True, text=True).stderr
    mean = [float(l.split('mean_volume:')[1].split()[0]) for l in vol.splitlines() if 'mean_volume' in l]
    check('audio is not silent', bool(mean) and mean[0] > -50, str(mean))
    p = pix(out, 10, 100, 100); check('overlay alpha: red box covers the top-left quadrant', p is not None and p[0] > 200 and p[1] < 60 and p[2] < 60, str(p))
    p = pix(out, 10, 1500, 900); check('overlay alpha: outside the box the footage shows through', p is not None and not (p[0] > 200 and p[1] < 60 and p[2] < 60), str(p))
    p = pix(out, 80, 100, 100); check('overlay is gone after its clip ends (footage again)', p is not None and not (p[0] > 200 and p[1] < 60 and p[2] < 60), str(p))
    p = pix(out, 135, 960, 540); check('scene clip shows (green)', p is not None and p[1] > 200 and p[0] < 60 and p[2] < 60, str(p))
    p = pix(out, 105, 20, 20); check('image clip shows (orange)', p is not None and p[0] > 200 and 100 < p[1] < 220 and p[2] < 80, str(p))
    check('title is burned in (white text over the orange image)', bright_in_row(out, 105, 540, 500, 1420))
    check('overlay check recorded in the result', any(c.get('ok') and c.get('transparent') for c in (s1.get('checks') or [])), str(s1.get('checks')))

    # cache: nothing changed -> everything cached; a move/scale does not re-render clips
    pl = api('/api/timeline-render/plan?draft=0'); check('after a render, every clip is cached', pl['estimate']['toRender'] == 0 and pl['estimate']['cached'] == 5, json.dumps(pl['estimate']))
    cmd('set_clip', {'clipId': foot, 'props': {'x': 100, 'scale': 0.8, 'rotation': 5, 'opacity': 0.9}})
    pl = api('/api/timeline-render/plan?draft=0'); check('moving/scaling/rotating a clip needs no re-render', pl['estimate']['toRender'] == 0)
    s2 = rnd(False); check('re-render with transforms works and is a new revision', s2['state'] == 'done' and s2['file'] != s1['file'], s2.get('error'))
    # transitions on the scene clip (frames 120..150, nothing under it, so unrevealed areas are black)
    def trans(t, frames=20):
        cmd('set_transition', {'clipId': scn, 'type': t, 'frames': frames})
        r = rnd(False); assert r['state'] == 'done', r
        return os.path.join(proj, 'renders', 'timeline', r['file'])
    o = trans('wipe')
    check('wipe: halfway, the left half shows the scene and the right half does not', green(pix(o, 130, 200, 540)) and not green(pix(o, 130, 1700, 540)), f"{pix(o,130,200,540)} {pix(o,130,1700,540)}")
    check('wipe: finished, the whole frame shows the scene', green(pix(o, 145, 1700, 540)))
    o = trans('zoom')
    check('zoom: halfway the scene is smaller than the frame and fading in, at the end it fills the frame', (lambda c, e, f: c is not None and 70 < c[1] < 200 and e is not None and e[1] < 20 and green(f))(pix(o, 130, 960, 540), pix(o, 130, 60, 60), pix(o, 145, 60, 60)), f"{pix(o,130,960,540)} {pix(o,130,60,60)} {pix(o,145,60,60)}")
    o = trans('slide')
    check('slide: at the start the scene is still off to the right, at the end it fills the frame', not green(pix(o, 121, 200, 540)) and green(pix(o, 145, 200, 540)), f"{pix(o,121,200,540)} {pix(o,145,200,540)}")
    o = trans('fade')
    p0 = pix(o, 121, 960, 540); p1 = pix(o, 145, 960, 540)
    check('fade: the scene starts dark and ends solid', p0 is not None and p0[1] < 120 and green(p1), f"{p0} {p1}")
    cmd('set_transition', {'clipId': scn, 'type': 'none'})
    cmd('trim', {'clipId': foot, 'edge': 'end', 'by': -10, 'snap': False})
    pl = api('/api/timeline-render/plan?draft=0'); check('trimming one clip re-renders only that clip', pl['estimate']['toRender'] == 1, json.dumps(pl['estimate']))
    open(os.path.join(cd, 'ScnTest.tsx'), 'a').write('\n// changed\n')
    pl = api('/api/timeline-render/plan?draft=0'); check('editing a scene file re-renders only that scene', pl['estimate']['toRender'] == 2, json.dumps(pl['estimate']))

    # draft: 720p, numbered beats, shares the cache for scenes
    d = rnd(True); check('draft render succeeds', d['state'] == 'done', d.get('error'))
    dout = os.path.join(proj, 'renders', 'timeline', d.get('file') or 'none.mp4')
    dv = json.loads(probe(dout, ['-show_entries', 'stream=width,height,nb_frames', '-select_streams', 'v:0']))['streams'][0] if os.path.exists(dout) else {}
    check('draft is 1280x720', (dv.get('width'), dv.get('height')) == (1280, 720), str(dv))
    check('draft summary lists beat numbers', d['summary']['beats'] == 3, str(d['summary']))
    cmd('set_clip', {'clipId': foot, 'props': {'x': 0, 'scale': 1, 'rotation': 0, 'opacity': 1}})
    # export the real clips to Premiere (xmeml) and VideoPad (.vpj)
    ex = api('/api/export/timeline', {'premiere': True, 'videopad': True})
    check('export succeeds and writes xml, vpj, srt, readme', ex.get('ok') and set(ex['files']) >= {'timeline.xml', 'timeline.vpj', 'captions.srt', 'README.txt'}, str(ex)[:300])
    if ex.get('ok'):
        import xml.etree.ElementTree as ET
        ed = os.path.join(proj, 'exports', ex['dir'])
        root_el = ET.parse(os.path.join(ed, 'timeline.xml')).getroot()
        seq = root_el.find('.//sequence')
        vt = seq.findall('./media/video/track'); at = seq.findall('./media/audio/track')
        vclips = [c for t in vt for c in t.findall('clipitem')]; aclips = [c for t in at for c in t.findall('clipitem')]
        check('xml: well-formed, 180 frames, 4 video tracks, 5 video clips', seq.findtext('duration') == '180' and len(vt) == 4 and len(vclips) == 5, f"{seq.findtext('duration')} {len(vt)} {len(vclips)}")
        starts = sorted(int(c.findtext('start')) for c in vclips)
        check('xml: clips sit at their timeline positions', starts == [0, 0, 90, 120, 150], str(starts))
        sp = [c for c in vclips if c.findtext('start') == '150']
        check('xml: the speed-2 clip has a Time Remap of 200% and reads 60 source frames', bool(sp) and sp[0].findtext('.//effect[name="Time Remap"]/parameter[parameterid="speed"]/value') == '200' and (sp[0].findtext('in'), sp[0].findtext('out')) == ('0', '60'), ET.tostring(sp[0])[:200] if sp else 'none')
        check('xml: footage points at the original file, scene/overlay at rendered files in media/', any('clipA.mp4' in (c.findtext('.//pathurl') or '') for c in vclips) and sum('/exports/' in (c.findtext('.//pathurl') or '') for c in vclips) == 2)
        check('xml: audio clips written (music + footage sound), title is a marker', len(aclips) >= 3 and any((m.findtext('name') or '').startswith('title') for m in seq.findall('marker')))
        check('vpj: passes the structural self-check', ex['problems'] == [] and os.path.getsize(os.path.join(ed, 'timeline.vpj')) > 1000, str(ex['problems'])[:300])
        vtxt = open(os.path.join(ed, 'timeline.vpj'), encoding='utf8').read()
        check('vpj: references the original footage and the rendered scene files', 'clipA.mp4' in vtxt.replace('%2F', '/') and any(f.endswith(('.mp4', '.mov')) for f in os.listdir(os.path.join(ed, 'media'))))
        check('srt: has the title text with timing', 'HELLO' in open(os.path.join(ed, 'captions.srt'), encoding='utf8').read())
    # a 9:16 version of the same project
    vr = api('/api/timelines/create', {'name': 'Vertical', 'width': 1080, 'height': 1920, 'reframe': True})
    check('create a 9:16 version', vr.get('ok') and vr['id'] == 'vertical' and len(vr['timelines']) == 2, str(vr))
    vdoc = api('/api/doc?timeline=vertical')['timeline']; mdoc = api('/api/doc')['timeline']
    check('the version starts as a copy with media shared, footage set to fill the frame', len(vdoc['clips']) == len(mdoc['clips']) and set(vdoc['assets']) == set(mdoc['assets']) and any(c['props'].get('cover') == 1 for c in vdoc['clips'] if c['type'] == 'footage'))
    vf = [c for c in vdoc['clips'] if c['type'] == 'footage'][0]
    r = api('/api/doc/command?timeline=vertical', {'command': 'move', 'args': {'clipId': vf['id'], 'start': vf['start'] + 5, 'snap': False}, 'actor': 'user'})
    check('editing the version leaves the main timeline alone', r.get('ok') and [c['start'] for c in api('/api/doc')['timeline']['clips'] if c['id'] == vf['id']] == [vf['start']] and not api('/api/doc?timeline=vertical')['canRedo'])
    api('/api/doc/command?timeline=vertical', {'command': 'move', 'args': {'clipId': vf['id'], 'start': vf['start'], 'snap': False}, 'actor': 'user'})
    r = api('/api/doc/undo?timeline=vertical', {}); check('the version has its own undo history', r.get('ok') and api('/api/doc')['canUndo'] is not None)
    pv = api('/api/timeline-render/plan?draft=0&timeline=vertical')
    check('plan for the version is 1080x1920', pv.get('width') == 1080 and pv.get('height') == 1920 and pv['output'].startswith('timeline_vertical_final'), json.dumps(pv)[:300])
    r = api('/api/timeline-render/start', {'draft': False, 'timeline': 'vertical'}); assert r.get('ok'), r
    sv = wait_render(); check('9:16 render succeeds', sv['state'] == 'done', sv.get('error'))
    vo = os.path.join(proj, 'renders', 'timeline', sv.get('file') or 'none.mp4')
    vi = json.loads(probe(vo, ['-show_entries', 'stream=width,height,nb_frames', '-select_streams', 'v:0']))['streams'][0] if os.path.exists(vo) else {}
    check('9:16 output is 1080x1920', (vi.get('width'), vi.get('height')) == (1080, 1920), str(vi))
    check('footage fills the tall frame (picture reaches the top, no black bars)', any_above(vo, 30, 20, 0, 1080, 90))
    p = pix(vo, 10, 100, 700); check('9:16: the 16:9 overlay is fitted inside the tall frame (red box in its quadrant)', p is not None and p[0] > 200 and p[1] < 70, str(p))
    api('/api/timelines/delete', {'id': 'vertical'}); check('a version can be deleted', len(api('/api/timelines')['timelines']) == 1)
    # errors and guards
    cmd('remove_clip', {}) if False else None
    bad = api('/api/timeline-render/cancel', {}); check('cancel with nothing running is refused', bad.get('_status') == 409)
    r = api('/api/timeline-render/clear-cache', {}); check('clear cache works', r.get('ok') and r['removed'] > 0, str(r))
finally:
    srv.terminate()
sys.exit(1 if fails else 0)
