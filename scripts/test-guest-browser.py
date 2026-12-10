#!/usr/bin/env python3
"""Real Guest regression on the isolated two-invitation fixture; no live records.
Start run-guest-e2e-local.py --keep-running first. Tokens are never printed.
"""
import json
import os
import shutil
import sqlite3
from pathlib import Path
from playwright.sync_api import sync_playwright

root = Path(__file__).resolve().parents[1]
fixture_path = root / '.guest-e2e-browser.json'
if not fixture_path.is_file():
    raise SystemExit('Start python3 scripts/run-guest-e2e-local.py --keep-running first.')
fixture = json.loads(fixture_path.read_text())
base, token = fixture['baseUrl'], fixture['guestToken']
with sync_playwright() as p:
    browser = p.chromium.launch(headless=True, executable_path=shutil.which('chromium'), args=['--no-sandbox'])
    context = browser.new_context(viewport={'width': 390, 'height': 844})
    if os.environ.get('AXE_SCRIPT'):
        context.add_init_script(Path(os.environ['AXE_SCRIPT']).read_text())
    page = context.new_page()
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.goto(base + '/restaurant')
    page.wait_for_selector('main h1')
    assert page.title() == 'Restaurant · No Cap Snap'
    page.locator('nav[aria-label="Product areas"] a[href="/guest"]').click()
    page.wait_for_url('**/guest')
    assert page.title() == 'Guest · No Cap Snap'
    assert page.locator('a[href="/g/"]').get_attribute('data-sveltekit-reload') is not None
    page.locator('a[href="/g/"]').click()
    page.wait_for_url('**/g/')
    page.wait_for_selector('#gone:not([hidden])')
    page.goto('about:blank')
    exchanges = []
    def break_first_body(route):
        exchanges.append(route.request.url)
        if len(exchanges) == 1:
            response = route.fetch()
            route.fulfill(response=response, body='{')
        else:
            route.continue_()
    page.route('**/api/v1/guest/session', break_first_body)
    page.goto(base + '/g/#' + token)
    page.wait_for_selector('#offline:not([hidden])')
    page.locator('#retry').click()
    page.wait_for_selector('#form:not([hidden])')
    assert len(exchanges) == 2
    assert page.url == base + '/g/'
    assert page.locator('#dish').text_content() == 'E2E saffron cod'
    session_id = page.evaluate('sessionStorage.getItem("capsnap-guest-session")')
    assert session_id and token not in page.evaluate('JSON.stringify(sessionStorage)')
    page.reload()
    page.wait_for_selector('#form:not([hidden])')
    assert page.locator('#dish').text_content() == 'E2E saffron cod'
    assert page.locator('#send').is_disabled()
    image = page.locator('#photo')
    image.wait_for()
    assert image.evaluate('(im) => im.complete && im.naturalWidth > 0')
    session = next(c for c in context.cookies() if c['name'] == 'capsnap_guest_' + session_id)
    assert session['httpOnly'] and session['sameSite'] == 'Strict'
    assert session['path'] == '/api/v1/guest/sessions/' + session_id
    other = context.new_page()
    other.on('pageerror', lambda error: errors.append(str(error)))
    other.goto(base + '/g/#' + fixture['secondGuestToken'])
    other.wait_for_selector('#form:not([hidden])')
    assert other.locator('#dish').text_content() == 'E2E mushroom risotto'
    assert other.evaluate('sessionStorage.getItem("capsnap-guest-session")') != session_id
    # Other tab cookies cannot change A's authenticated photo destination.
    page.reload()
    page.wait_for_selector('#form:not([hidden])')
    assert page.locator('#dish').text_content() == 'E2E saffron cod'
    for width in (320, 390, 768, 1280):
        page.set_viewport_size({'width': width, 'height': 844})
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
        if os.environ.get('AXE_SCRIPT'):
            violations = page.evaluate("async () => (await axe.run(document, {runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21aa','wcag22aa','best-practice']}})).violations.map(v=>({id:v.id,nodes:v.nodes.map(n=>n.target)}))")
            assert not violations, violations
    page.set_viewport_size({'width': 390, 'height': 844})
    page.locator('input[name="rating"][value="5"]').check()
    comment = 'Synthetic browser test: A only, warmly served.'
    page.locator('#comment').fill(comment)
    posts = []
    def delay_feedback(route):
        posts.append(route.request.url)
        response = route.fetch()
        # During an in-flight request, edits and duplicate submit events are ignored.
        assert page.locator('#send').is_disabled()
        assert page.locator('#comment').is_disabled()
        assert page.locator('input[name="rating"][value="1"]').is_disabled()
        page.locator('#form').evaluate('(el) => el.dispatchEvent(new Event("submit", {bubbles:true,cancelable:true}))')
        route.fulfill(response=response)
    page.route('**/api/v1/guest/sessions/*/feedback', delay_feedback)
    page.locator('#send').click()
    page.wait_for_selector('#thanks:not([hidden])')
    assert len(posts) == 1
    assert page.evaluate('document.activeElement === document.querySelector("#thanks h1")')
    assert 'feedback was sent privately' in page.locator('#status').text_content()
    with sqlite3.connect(fixture['databasePath']) as db:
        destination = db.execute('SELECT c.dish_name FROM guest_feedback f JOIN guest_links gl ON gl.id=f.link_id JOIN captures c ON c.id=gl.capture_id WHERE f.comment=?', (comment,)).fetchall()
    assert destination == [('E2E saffron cod',)], destination
    other.reload()
    other.wait_for_selector('#form:not([hidden])')
    assert other.locator('#dish').text_content() == 'E2E mushroom risotto'
    other.locator('input[name="rating"][value="2"]').check()
    other.locator('#send').click()
    other.wait_for_selector('#thanks:not([hidden])')
    page.goto('about:blank')
    page.goto(base + '/g/#' + token)
    page.wait_for_selector('#gone:not([hidden])')
    assert not errors, errors
    assert page.evaluate('document.documentElement.scrollWidth <= window.innerWidth')
    browser.close()
print('PASS: product switch, full-document portal handoff, fragment privacy, reload recovery, authenticated photo/cookie scope, independent two-tab invitations, one in-flight submit, exact persisted destination, stable success/focus, replay rejection and zero page errors.')
