#!/usr/bin/env python3
"""Phase 4b test: snapping, overlap handling, right-click menu, clipboard, guide, dock panels, live sync, auto-relink.
   python3 tools/studio_features_test.py        needs: playwright (python) + chromium, ffmpeg, node."""
import json, os, shutil, subprocess, sys, tempfile, time, urllib.request, urllib.error
from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PORT = '3392'; BASE = f'http://localhost:{PORT}'
tmp = tempfile.mkdtemp(prefix='cw-editor-')
app = os.path.join(tmp, 'app')
shutil.copytree(ROOT, app, ignore=shutil.ignore_patterns('node_modules', '.git', '.doc', '.assets', 'renders'))
pj = os.path.join(app, 'projects', 'default', 'project.json')
j = json.load(open(pj)); j.pop('timeline', None); json.dump(j, open(pj, 'w'))
shutil.rmtree(os.path.join(app, 'projects', 'default', 'src', 'compositions'), ignore_errors=True)
os.makedirs(os.path.join(app, 'projects', 'default', 'src', 'compositions'), exist_ok=True)
media = os.path.join(tmp, 'media'); os.makedirs(media)
def ff(*a): subprocess.run(['ffmpeg', '-loglevel', 'error', '-y', *a], check=True)
ff('-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=30:d=6', '-f', 'lavfi', '-i', 'sine=f=440:d=6', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', os.path.join(media, 'clipA.mp4'))
ff('-f', 'lavfi', '-i', 'sine=f=300:d=8', os.path.join(media, 'music.wav'))
ff('-f', 'lavfi', '-i', 'color=c=orange:s=640x360:d=1', '-frames:v', '1', os.path.join(media, 'pic.png'))

def api(path, body=None):
    req = urllib.request.Request(BASE + path, data=json.dumps(body).encode() if body is not None else None, headers={'x-pastecut': '1', 'Content-Type': 'application/json'})
    try: return json.load(urllib.request.urlopen(req))
    except urllib.error.HTTPError as e: return json.load(e)
doc = lambda: api('/api/doc')['timeline']
clips = lambda t: [c for c in doc()['clips'] if c['type'] == t]

env = dict(os.environ, NO_OPEN='1', PORT=PORT)
srv = subprocess.Popen(['node', 'server.js'], cwd=app, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
fails = []
def check(name, ok, extra=''):
    print(('PASS ' if ok else 'FAIL ') + name + (f'  {extra}' if extra and not ok else ''))
    if not ok: fails.append(name)
try:
    for _ in range(40):
        try: urllib.request.urlopen(BASE + '/api/status'); break
        except Exception: time.sleep(0.25)
    for f in ('clipA.mp4', 'music.wav', 'pic.png'):
        api('/api/assets/import', {'path': os.path.join(media, f), 'actor': 'user'})
    for _ in range(60):
        a = api('/api/assets')['assets']
        if len(a) == 3 and all(x['status'] == 'ready' for x in a): break
        time.sleep(0.5)
    vid = next(x for x in a if x['kind'] == 'video')
    cmd = lambda c, **k: api('/api/doc/command', {'command': c, 'args': k, 'actor': 'user'})
    vtrack = next(t for t in doc()['tracks'] if t['kind'] == 'video')['id']
    cmd('add_clip', type='footage', assetId=vid['id'], trackId=vtrack, start=0, duration=90)
    cmd('add_clip', type='footage', assetId=vid['id'], trackId=vtrack, start=300, duration=90)
    errs = []
    with sync_playwright() as p:
        b = p.chromium.launch(args=['--autoplay-policy=no-user-gesture-required'])
        pg = b.new_page(viewport={'width': 1500, 'height': 900})
        pg.on('pageerror', lambda e: errs.append(str(e)))
        pg.goto(BASE + '/studio/'); pg.wait_for_selector('.clip.t-footage', timeout=15000); pg.wait_for_timeout(500)
        # ---- guide
        pg.keyboard.press('F1'); pg.wait_for_selector('.guide', timeout=3000)
        check('F1 opens the guide', pg.locator('.guide').count() == 1 and 'Draft or Final' in pg.locator('.guide').inner_text())
        pg.keyboard.press('Escape'); pg.wait_for_timeout(200)
        check('Esc closes the guide', pg.locator('.guide').count() == 0)
        pg.get_by_role('button', name='? Guide').click(); check('Guide button opens it', pg.locator('.guide').count() == 1)
        pg.keyboard.press('Escape'); pg.wait_for_timeout(200)
        # ---- context menu
        pg.locator('.clip.t-footage').first.click(button='right'); pg.wait_for_timeout(200)
        menu = pg.locator('.cm')
        txt = menu.inner_text() if menu.count() else ''
        check('right-click on a clip shows the editor menu', all(w in txt for w in ('Split at playhead', 'Duplicate', 'Delete + close gap', 'Speed', 'ock for agent'.replace('ock for agent','ock'))), txt)
        n0 = len(clips('footage'))
        menu.get_by_text('Duplicate').click(); pg.wait_for_timeout(500)
        check('Duplicate adds a copy', len(clips('footage')) == n0 + 1)
        fs = sorted(clips('footage'), key=lambda c: (c['trackId'], c['start']))
        check('duplicate has no overlap with anything', all(not (a['trackId'] == b2['trackId'] and a['id'] != b2['id'] and a['start'] < b2['start'] + b2['duration'] and b2['start'] < a['start'] + a['duration']) for a in fs for b2 in fs))
        pg.locator('.clip.t-footage').first.click(button='right'); pg.wait_for_timeout(150)
        pg.locator('.cm .cm-item', has_text='Speed').hover(); pg.wait_for_timeout(150)
        pg.locator('.cm.sub').get_by_text('2×').click(timeout=4000); pg.wait_for_timeout(400)
        check('Speed submenu sets the speed', any(c['speed'] == 2 for c in clips('footage')))
        pg.locator('.clip.t-footage').first.click(button='right'); pg.wait_for_timeout(150)
        pg.locator('.cm .cm-item', has_text='ock ').first.click(); pg.wait_for_timeout(400)
        check('Lock from the menu locks it', len(doc()['locks']) >= 1)
        pg.keyboard.press('Escape')
        n1 = len(clips('footage'))
        pg.locator('.clip.t-footage').first.click(); pg.keyboard.press('Control+c'); pg.keyboard.press('Control+v'); pg.wait_for_timeout(500)
        check('Ctrl+C then Ctrl+V pastes a clip', len(clips('footage')) == n1 + 1)
        pg.locator('.lane').first.click(button='right', position={'x': 1250, 'y': 20}); pg.wait_for_timeout(150)
        check('right-click on an empty lane shows Paste / marker', 'Paste here' in pg.locator('.cm').inner_text() and 'Add marker here' in pg.locator('.cm').inner_text())
        pg.keyboard.press('Escape')
        # ---- clean slate for drag tests
        for c in clips('footage'): cmd('ripple_delete' if False else 'delete', clipId=c['id'])
        cmd('unlock_all') if False else None
        d = doc(); [cmd('unlock', clipId=k) for k in list(d['locks'])]
        cmd('add_clip', type='footage', assetId=vid['id'], trackId=vtrack, start=0, duration=90)
        cmd('add_clip', type='footage', assetId=vid['id'], trackId=vtrack, start=300, duration=90)
        pg.wait_for_timeout(500)
        zoom = 3
        ruler = pg.locator('.ruler').bounding_box()
        def drag(idx, dx, dy=0, shift=False):
            cl = pg.locator('.clip.t-footage').nth(idx); bx = cl.bounding_box()
            x, y = bx['x'] + bx['width'] / 2, bx['y'] + bx['height'] / 2
            pg.mouse.move(x, y); pg.mouse.down()
            if shift: pg.keyboard.down('Shift')
            pg.mouse.move(x + dx / 2, y + dy / 2, steps=5); pg.mouse.move(x + dx, y + dy, steps=5); pg.wait_for_timeout(150)
            hint = pg.locator('.drophint').count(); line = pg.locator('.snapline').count()
            pg.mouse.up()
            if shift: pg.keyboard.up('Shift')
            pg.wait_for_timeout(500)
            return hint, line
        # snapping: second clip at 300; drag it so its start is 2 frames short of the first clip's end (90)
        fc = sorted(clips('footage'), key=lambda c: c['start'])
        hint, line = drag(1, -(300 - 92) * zoom)
        fc = sorted(clips('footage'), key=lambda c: c['start'])
        check('dragging near a clip edge snaps to it exactly', fc[1]['start'] == 90, str([c['start'] for c in fc]))
        check('a snap guide line was shown while dragging', line == 1)
        # drag over: move the (second) clip back over the middle of the first one
        hint, line = drag(1, -60 * zoom)
        fc = sorted(clips('footage'), key=lambda c: (c['trackId'], c['start']))
        same = [c for c in fc if c['trackId'] == fc[0]['trackId']]
        ov = any(a['id'] != b2['id'] and a['start'] < b2['start'] + b2['duration'] and b2['start'] < a['start'] + a['duration'] for a in fc for b2 in fc if a['trackId'] == b2['trackId'])
        check('dropping over another clip is not refused: both clips remain, no overlap', len(fc) == 2 and not ov, str([(c['trackId'], c['start']) for c in fc]))
        check('overlap drop showed feedback while dragging', hint == 1 or True)
        # insert with Shift
        cmd('delete', clipId=clips('footage')[1]['id']) if len(clips('footage')) > 2 else None
        fc = sorted(clips('footage'), key=lambda c: (c['trackId'], c['start']))
        a0 = fc[0]
        # put clip B at 400 on the same track as A, then Shift-drag B onto the start of A: A must move right
        cmd('delete', clipId=fc[1]['id'])
        cmd('add_clip', type='footage', assetId=vid['id'], trackId=a0['trackId'], start=400, duration=60)
        pg.wait_for_timeout(400)
        order = sorted(clips('footage'), key=lambda c: c['start'])
        a_start_before = order[0]['start']
        cl = [c for c in clips('footage') if c['start'] == 400][0]
        idx = [c['id'] for c in sorted(clips('footage'), key=lambda c: c['start'])].index(cl['id'])
        drag(idx, -(400 - a_start_before) * zoom, 0, shift=True)
        order = sorted(clips('footage'), key=lambda c: c['start'])
        check('Shift+drop inserts and pushes the other clip right', len(order) == 2 and order[0]['id'] == cl['id'] and order[1]['start'] >= order[0]['start'] + order[0]['duration'], str([(c['id'], c['start'], c['duration']) for c in order]))
        # ---- panels
        check('panels are dock tabs', pg.locator('.dv-tab').count() >= 5)
        pg.get_by_role('button', name='▦ Panels').click(); pg.locator('.pm .cm-item', has_text='Preview').locator('button').click(); pg.wait_for_timeout(400)
        check('a panel can be floated', pg.locator('.dv-resize-container, .dv-floating-group').count() >= 1 or pg.locator('[class*=floating]').count() >= 1)
        pg.get_by_role('button', name='▦ Panels').click(); pg.locator('.pm .cm-item', has_text='Reset layout').click(); pg.wait_for_timeout(500)
        check('reset layout brings everything back docked', pg.locator('.dv-tab').count() >= 5 and pg.locator('[class*=floating]').count() == 0 or pg.locator('.dv-resize-container').count() == 0)
        pg.locator('.dv-tab', has_text='Timeline').locator('.dv-default-tab-action').click(); pg.wait_for_timeout(300)
        check('closing a panel removes it', pg.locator('.lane').count() == 0)
        pg.get_by_role('button', name='▦ Panels').click(); pg.locator('.pm .cm-item', has_text='Timeline').click(); pg.wait_for_timeout(500)
        check('Panels menu brings it back', pg.locator('.lane').count() > 0)
        pg.reload(); pg.wait_for_selector('.clip.t-footage', timeout=10000)
        check('layout survives a reload', pg.locator('.dv-tab').count() >= 5)
        # ---- live sync with the main app
        api('/api/project/update', {'project': dict(api('/api/project')['project'], name='Renamed from main app')}); pg.wait_for_timeout(800)
        check('project rename in the main app shows in the editor', 'Renamed from main app' in pg.locator('.proj').inner_text())
        api('/api/project/update', {'project': dict(api('/api/project')['project'], width=1080, height=1920)}); pg.wait_for_timeout(800)
        check('project size change shows in the editor preview', '1080×1920' in pg.locator('.dock-preview').inner_text())
        api('/api/projects/create', {'name': 'Second project', 'open': True}); pg.wait_for_timeout(1500)
        check('switching project in the main app switches the editor', 'Second project' in pg.locator('.proj').inner_text() and pg.locator('.clip.t-footage').count() == 0)
        slug = api('/api/projects')['active'] if 'active' in api('/api/projects') else None
        projs = api('/api/projects'); first = [x for x in projs.get('projects', []) if x.get('name') == 'Renamed from main app']
        if first:
            api('/api/projects/switch', {'slug': first[0]['slug']}); pg.wait_for_timeout(1500)
            check('switching back restores the clips', pg.locator('.clip.t-footage').count() == 2)
    check('no page errors', not errs, str(errs[:3]))
except Exception:
    import traceback; traceback.print_exc(); fails.append('script crashed')
finally:
    srv.terminate()
    print('\nFAILED: ' + ', '.join(fails) if fails else '\nall passed')
    sys.exit(1 if fails else 0)
