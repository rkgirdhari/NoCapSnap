#!/usr/bin/env python3
"""Test the real synthetic Guest invitation from run-guest-e2e-local.py --keep-running.

Requires Playwright with Chromium installed. Fixture token is never printed.
"""
import json
from pathlib import Path
import shutil
from playwright.sync_api import sync_playwright

root = Path(__file__).resolve().parents[1]
fixture_path = root / '.guest-e2e-browser.json'
if not fixture_path.is_file():
    raise SystemExit('Start python3 scripts/run-guest-e2e-local.py --keep-running first.')
fixture = json.loads(fixture_path.read_text())
base, token = fixture['baseUrl'], fixture['guestToken']
with sync_playwright() as p:
    executable = shutil.which('chromium')
    browser = p.chromium.launch(headless=True, executable_path=executable)
    context = browser.new_context(viewport={'width': 390, 'height': 844})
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
    assert 'no longer available' in page.locator('#gone').inner_text()
    page.goto('about:blank')
    page.goto(base + '/g/#' + token)
    page.wait_for_selector('#form:not([hidden])')
    assert page.url == base + '/g/'
    assert page.locator('#dish').text_content() == 'E2E saffron cod'
    assert page.locator('#place').text_content() == 'E2E Dining Room'
    assert page.locator('#send').is_disabled()
    image = page.locator('img')
    image.wait_for()
    assert image.evaluate('(im) => im.complete && im.naturalWidth > 0')
    cookies = context.cookies()
    session = next(c for c in cookies if c['name'] == 'capsnap_guest')
    assert session['httpOnly'] and session['sameSite'] == 'Strict'
    page.locator('input[name="rating"][value="5"]').check(force=True)
    page.locator('#comment').fill('Synthetic browser test: warmly served and balanced.')
    assert not page.locator('#send').is_disabled()
    page.locator('#send').click()
    page.wait_for_selector('#thanks:not([hidden])')
    assert 'Thank you.' in page.locator('#thanks').inner_text()
    assert 'straight to the kitchen' in page.locator('#thanks').inner_text()
    page.goto('about:blank')
    page.goto(base + '/g/#' + token)
    page.wait_for_selector('#gone:not([hidden])')
    assert 'no longer available' in page.locator('#gone').inner_text()
    assert not errors, errors
    assert page.evaluate('document.documentElement.scrollWidth <= window.innerWidth')
    browser.close()
print('PASS: mobile product switch, full-document portal handoff, invalid link, fragment removal, real dish/photo, private session cookie, rating/comment, thank-you, replay rejection, zero browser errors.')
