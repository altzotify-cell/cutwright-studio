#!/usr/bin/env python3
"""Phase 3 test: the timeline editor in a real browser against a real server (scratch copy, generated media).
   python3 tools/editor_test.py        needs: playwright (python) + chromium, ffmpeg, node."""
import json, os, shutil, subprocess, sys, tempfile, time, urllib.request, urllib.error
from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PORT = '3391'; BASE = f'http://localhost:{PORT}'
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
    check('assets ready, audio preview made', len(a) == 3 and all(x['status'] == 'ready' for x in a) and any(x.get('audio') for x in a))
    errs = []
    with sync_playwright() as p:
        b = p.chromium.launch(args=['--autoplay-policy=no-user-gesture-required'])
        pg = b.new_page(viewport={'width': 1500, 'height': 900})
        pg.on('pageerror', lambda e: errs.append(str(e)))
        pg.goto(BASE + '/studio/'); pg.wait_for_selector('.card', timeout=15000)
        check('bin shows 3 assets', pg.locator('.card').count() == 3)
        rows = lambda k: pg.evaluate(f"[...document.querySelectorAll('.row')].findIndex(r=>r.querySelector('.head.k-{k}'))")
        pg.locator('.card').nth(0).drag_to(pg.locator('.lane').nth(rows('video')), target_position={'x': 60, 'y': 20}); pg.wait_for_timeout(500)
        check('drop video on lane adds footage clip', len(clips('footage')) == 1)
        pg.locator('.card').nth(1).drag_to(pg.locator('.lane').nth(rows('audio')), target_position={'x': 30, 'y': 15}); pg.wait_for_timeout(500)
        check('drop audio on lane adds audio clip', len(clips('audio')) == 1)
        pg.locator('.card').nth(0).drag_to(pg.locator('.lane').nth(rows('audio')), target_position={'x': 300, 'y': 15}); pg.wait_for_timeout(300)
        check('video cannot be dropped on an audio lane', len(clips('footage')) == 1)
        f0 = clips('footage')[0]
        pg.locator('.clip.t-footage').first.click()
        box = pg.locator('.ruler').bounding_box(); zoom = 3
        pg.mouse.click(box['x'] + (f0['start'] + 90) * zoom, box['y'] + 10); pg.wait_for_timeout(200)
        pg.keyboard.press('s'); pg.wait_for_timeout(400)
        check('S splits at the playhead', len(clips('footage')) == 2)
        pg.keyboard.press('Control+z'); pg.wait_for_timeout(300)
        check('Ctrl+Z undoes', len(clips('footage')) == 1)
        pg.keyboard.press('Control+y'); pg.wait_for_timeout(300)
        check('Ctrl+Y redoes', len(clips('footage')) == 2)
        pg.locator('.clip.t-footage').nth(1).click(); pg.keyboard.press('Delete'); pg.wait_for_timeout(300)
        check('Delete removes the selected clip', len(clips('footage')) == 1)
        pg.keyboard.press('Control+z'); pg.wait_for_timeout(300)
        before = sorted(c['start'] for c in clips('footage'))
        pg.locator('.clip.t-footage').nth(0).click(); pg.keyboard.press('Shift+Delete'); pg.wait_for_timeout(300)
        after = sorted(c['start'] for c in clips('footage'))
        check('Shift+Delete closes the gap', len(after) == 1 and after[0] <= before[0], f'{before} -> {after}')
        pg.keyboard.press('Control+z'); pg.wait_for_timeout(300)
        c = pg.locator('.clip.t-footage').nth(1); bb = c.bounding_box(); s0 = [x for x in clips('footage')][1]['duration']
        pg.mouse.move(bb['x'] + bb['width'] - 3, bb['y'] + 20); pg.mouse.down(); pg.mouse.move(bb['x'] + bb['width'] - 63, bb['y'] + 20, steps=5); pg.mouse.up(); pg.wait_for_timeout(400)
        check('dragging the right edge trims', sorted(clips('footage'), key=lambda x: x['start'])[1]['duration'] == s0 - 20)
        pg.keyboard.press('Home'); pg.keyboard.press(' '); pg.wait_for_timeout(1500)
        v = pg.evaluate("(()=>{const v=document.querySelector('.stage video');return v?[v.currentTime,v.paused]:null})()")
        check('Space plays and the video advances', bool(v) and v[0] > 0.3 and not v[1], str(v))
        pg.keyboard.press(' ')
        pg.get_by_text('＋ Title').click(); pg.wait_for_timeout(500)
        ta = pg.locator('.insp textarea'); ta.fill('Hello world'); ta.blur(); pg.wait_for_timeout(300)
        check('title text edits in the inspector', [c['text'] for c in clips('title')] == ['Hello world'])
        t = clips('title')[0]
        pg.mouse.click(box['x'] + (t['start'] + 10) * zoom, box['y'] + 10); pg.wait_for_timeout(200)
        pg.locator('.clip.t-title').click(); pg.wait_for_timeout(300)
        lb = pg.locator('.layer-text').first.bounding_box()
        pg.mouse.move(lb['x'] + lb['width'] / 2, lb['y'] + lb['height'] / 2); pg.mouse.down(); pg.mouse.move(lb['x'] + lb['width'] / 2 + 60, lb['y'] + lb['height'] / 2 + 30, steps=6); pg.mouse.up(); pg.wait_for_timeout(500)
        pr = clips('title')[0]['props']
        check('dragging on the preview moves the clip', pr.get('x', 0) != 0 or pr.get('y', 0) != 0, str(pr))
        pg.keyboard.press('m'); pg.wait_for_timeout(300)
        check('M adds a marker', len(doc()['markers']) == 1)
        f1 = sorted(clips('footage'), key=lambda x: x['start'])[0]
        pg.locator('.clip.t-footage').first.click()
        pg.mouse.click(box['x'] + (f1['start'] + 3) * zoom, box['y'] + 10); pg.wait_for_timeout(200)
        pg.locator('.insp select').select_option('wipe'); pg.wait_for_timeout(500)
        check('transition is saved and the preview draws the wipe', any(c['transition'] and c['transition']['type'] == 'wipe' for c in clips('footage')) and 'clip-path' in (pg.locator('.layer.is-sel').first.get_attribute('style') or ''), pg.locator('.layer.is-sel').first.get_attribute('style') or '')
        pg.locator('.insp select').select_option('none'); pg.wait_for_timeout(300)
        pg.locator('.insp input[type=checkbox]').first.click(); pg.wait_for_timeout(400)
        check('"Fill the frame" is saved on the clip and the preview uses cover', clips('footage')[0]['props'].get('cover') == 1 and pg.evaluate("document.querySelector('.stage video')?.style.objectFit") == 'cover')
        pg.locator('.insp input[type=checkbox]').first.click(); pg.wait_for_timeout(300)
        n_main = len(doc()['clips'])
        pg.get_by_role('button', name='＋ 9:16 version').click(); pg.wait_for_timeout(1200)
        sb = pg.locator('.stage').bounding_box()
        check('9:16 version opens with a tall preview frame and its own copy of the clips', sb['height'] > sb['width'] * 1.5 and pg.locator('.toolbar select').input_value() == 'vertical-9-16' and pg.locator('.clip').count() >= 3, str(sb))
        pg.locator('.clip.t-footage').first.click(); pg.keyboard.press('Delete'); pg.wait_for_timeout(500)
        check('deleting in the version leaves the main timeline alone', len(doc()['clips']) == n_main)
        pg.locator('.toolbar select').select_option('main'); pg.wait_for_timeout(800)
        sb = pg.locator('.stage').bounding_box()
        check('switching back shows the wide main timeline', sb['width'] > sb['height'] and pg.locator('.toolbar select').input_value() == 'main')
        fc = clips('footage')[0]
        r = api('/api/doc/command', {'command': 'move', 'args': {'clipId': fc['id'], 'start': fc['start'] + 1}, 'actor': 'agent'})
        check('agent is locked out of clips the user edited', r.get('code') == 'locked')
        api('/api/doc/command', {'command': 'propose', 'args': {'note': 'Add pic', 'commands': [{'command': 'add_clip', 'args': {'type': 'image', 'trackId': 't1', 'assetId': 'img_3', 'start': 500, 'duration': 60}}]}, 'actor': 'agent'})
        pg.wait_for_timeout(600)
        check('proposal shows as a ghost clip', pg.locator('.clip.ghost').count() == 1)
        pg.locator('.dv-tab', has_text='Notes').first.click(); pg.get_by_role('button', name='Accept').click(); pg.wait_for_timeout(500)
        check('accepting the proposal adds the clip', len(clips('image')) == 1 and pg.locator('.clip.ghost').count() == 0)
        pg.get_by_role('button', name='🎬 Render').click(); pg.wait_for_selector('.modal .facts', timeout=10000)
        check('Render dialog shows the plan and an estimate', pg.locator('.modal').inner_text().count('about') >= 2)
        pg.get_by_role('button', name='Draft render').click()
        pg.wait_for_selector('.modal .result video', timeout=120000)
        check('draft render from the dialog finishes and shows the result', pg.locator('.modal .result a').count() == 1)
        pg.get_by_role('button', name='Export project files').click()
        pg.wait_for_function("document.querySelector('.modal')?.innerText.includes('timeline.xml')", timeout=60000)
        check('export from the dialog lists the written files', 'timeline.vpj' in pg.locator('.modal').inner_text())
        pg.get_by_role('button', name='Clear cache').click(); pg.wait_for_timeout(400)
        pg.locator('.modal h3 button').click(); pg.wait_for_timeout(200)
        check('dialog closes', pg.locator('.modal').count() == 0)
        pg.screenshot(path=os.path.join(tmp, 'editor.png'))
        b.close()
    check('no page errors', not errs, str(errs))
finally:
    srv.terminate()
    print('screenshot:', os.path.join(tmp, 'editor.png'))
sys.exit(1 if fails else 0)
