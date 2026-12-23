#!/usr/bin/env python3
"""
UI click-through: python3 tools/ui_clickthrough.py
Boots the server on a THROWAWAY COPY, opens the app in headless Chromium and clicks every visible, enabled button on the
home page, in the top bar and in every tab. A click is "dead" when nothing at all happens: no request to /api/, no change
to the page, no dialog. Also records page errors, console errors (except blocked external fonts) and failed /api/ calls.
Buttons that start long jobs or downloads are listed as "covered by API flow tests" and not clicked.
"""
import json, os, re, shutil, signal, subprocess, sys, tempfile, time
from playwright.sync_api import sync_playwright

SRC = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
PORT = 3391
BROWSER = os.environ.get('PASTECUT_BROWSER') or '/opt/pw-browsers/chromium-1243/chrome-linux64/chrome'
LONG = re.compile(r'install|setup|download|generate|transcribe|render|build|import from|start|update|fetch|find|scan|measure|normali[sz]e|run doctor', re.I)
tmp = tempfile.mkdtemp(prefix='cw-ui-')
work = os.path.join(tmp, 'app')
subprocess.run(['cp', '-a', SRC, work], check=True)
nm = os.path.join(work, 'engine', 'node_modules')
shutil.rmtree(nm, ignore_errors=True)
os.symlink(os.path.join(SRC, 'engine', 'node_modules'), nm)
shutil.rmtree(os.path.join(work, 'legacy'), ignore_errors=True)
env = dict(os.environ, PORT=str(PORT), STUDIO_PORT=str(PORT + 100), PASTECUT_BROWSER=BROWSER)
srv = subprocess.Popen(['node', 'server.js'], cwd=work, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, preexec_fn=os.setsid)
def cleanup():
    try: os.killpg(os.getpgid(srv.pid), signal.SIGKILL)
    except Exception: pass
    shutil.rmtree(tmp, ignore_errors=True)

report = {'clicked': 0, 'dead': [], 'errors': [], 'failed_api': [], 'skipped_long': [], 'tabs': {}}
try:
    time.sleep(3)
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=BROWSER, args=['--no-sandbox'])
        ctx = b.new_context(viewport={'width': 1500, 'height': 950}, accept_downloads=True)
        pg = ctx.new_page()
        state = {'reqs': 0, 'dialog': 0, 'where': ''}
        def on_req(r):
            if '/api/' in r.url and r.method == 'POST': state['reqs'] += 1
        def on_resp(r):
            if '/api/' in r.url and r.status >= 500: report['failed_api'].append(f"{state['where']}: {r.request.method} {r.url.split('/api/')[1]} -> {r.status}")
        def on_dialog(d):
            state['dialog'] += 1
            try: d.accept('Test' if d.type == 'prompt' else None)
            except Exception: pass
        def on_fc(fc):
            state['dialog'] += 1
            try: fc.set_files([])
            except Exception: pass
        pg.on('filechooser', on_fc)
        pg.on('request', on_req); pg.on('response', on_resp); pg.on('dialog', on_dialog)
        pg.on('pageerror', lambda e: report['errors'].append(f"{state['where']}: pageerror {str(e)[:160]}"))
        pg.on('console', lambda m: report['errors'].append(f"{state['where']}: console {m.text[:160]}") if m.type == 'error' and 'ERR_NAME_NOT_RESOLVED' not in m.text and 'Failed to load resource' not in m.text and 'original location' not in m.text and not re.search(r"Cannot find module './compositions/|ENOENT.*src/compositions/", m.text) else None)  # filtered: Remotion Studio source-map fetch while the preview restarts, and the momentary hot-reload blip after a composition file is deleted (registry regenerates, verified)

        def boot():
            pg.goto(f'http://localhost:{PORT}/'); pg.wait_for_timeout(900)
            pg.evaluate("""() => { window.__mut = 0; new MutationObserver(m => { window.__mut += m.length; }).observe(document.body, {subtree: true, childList: true, attributes: true, characterData: true}); }""")
        def enter():
            if pg.locator('#btnHomeOpenActive').count() and pg.locator('#btnHomeOpenActive').is_visible():
                pg.locator('#btnHomeOpenActive').click(); pg.wait_for_timeout(700)

        def sweep(scope_sel, label, tab=None):
            """Click each visible enabled button inside scope. Re-query by index each time (the DOM re-renders)."""
            state['where'] = label
            def labels():
                out = []
                loc = pg.locator(f'{scope_sel} button, {scope_sel} [role=button], {scope_sel} summary')
                for i in range(loc.count()):
                    e = loc.nth(i)
                    try:
                        if e.is_visible() and e.is_enabled():
                            out.append((i, (e.inner_text() or e.get_attribute('title') or e.get_attribute('id') or '?').strip().replace('\n', ' ')[:50], e.get_attribute('id') or ''))
                    except Exception: pass
                return out
            items = labels()
            report['tabs'][label] = len(items)
            for idx, text, bid in items:
                if LONG.search(text) or (bid and LONG.search(bid)):
                    report['skipped_long'].append(f'{label}: {text}'); continue
                if re.search(r'^close|back|cancel', text, re.I) and label != 'home': pass
                try:
                    loc = pg.locator(f'{scope_sel} button, {scope_sel} [role=button], {scope_sel} summary')
                    if idx >= loc.count(): continue
                    e = loc.nth(idx)
                    if not (e.is_visible() and e.is_enabled()): continue
                    state['reqs'] = 0; state['dialog'] = 0
                    pg.evaluate('window.__mut = 0')
                    url0 = pg.url
                    e.click(timeout=2500, no_wait_after=True)
                    pg.wait_for_timeout(450)
                    mut = pg.evaluate('window.__mut')
                    report['clicked'] += 1
                    if state['reqs'] == 0 and state['dialog'] == 0 and mut == 0 and pg.url == url0:
                        report['dead'].append(f'{label}: "{text}" {("#" + bid) if bid else ""}')
                    pg.keyboard.press('Escape'); pg.wait_for_timeout(120)
                except Exception as ex:
                    try: gone = not loc.nth(idx).is_visible()
                    except Exception: gone = True
                    if gone:
                        report.setdefault('vanished', []).append(f'{label}: {text}'); continue
                    report['errors'].append(f'{label}: click on "{text}" raised {str(ex)[:int(os.environ.get("ERRLEN", "100"))]}')
                    try: boot(); enter()
                    except Exception: pass
                    if tab:
                        try: pg.locator(f'.tab-btn[data-tab="{tab}"]').click(); pg.wait_for_timeout(300)
                        except Exception: pass

        if not os.environ.get('ONLY_TAB'):
            boot(); sweep('body', 'home')
        boot(); enter()
        # top bar (buttons outside the tab panels)
        if not os.environ.get('ONLY_TAB'): sweep(':is(header, .topbar, #topbar)', 'topbar')
        tabs = [t.get_attribute('data-tab') for t in pg.locator('.tab-btn').all()]
        only = os.environ.get('ONLY_TAB')
        for t in tabs:
            if only and t != only: continue
            boot(); enter()
            pg.locator(f'.tab-btn[data-tab="{t}"]').click(); pg.wait_for_timeout(500)
            sweep(f'#tab-{t}', f'tab:{t}', tab=t)
        b.close()
finally:
    cleanup()

print(f"clicked {report['clicked']} controls across: " + ', '.join(f'{k}={v}' for k, v in report['tabs'].items()))
print(f"skipped on purpose (long jobs/downloads, covered by API flow tests): {len(report['skipped_long'])}")
for s in report['skipped_long']: print('   skip  ' + s)
print(f"controls that disappeared when the page state changed (not a defect): {len(report.get('vanished', []))}")
print(f"DEAD controls (click did nothing): {len(report['dead'])}")
for d in report['dead']: print('   dead  ' + d)
print(f"page/console errors: {len(report['errors'])}")
for e in report['errors'][:25]: print('   err   ' + e)
print(f"API 5xx during clicks: {len(report['failed_api'])}")
for e in report['failed_api'][:25]: print('   5xx   ' + e)
sys.exit(1 if (report['errors'] or report['failed_api']) else 0)
