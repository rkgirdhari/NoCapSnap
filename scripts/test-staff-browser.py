#!/usr/bin/env python3
"""Synthetic browser design-preview workflow, NOT Android/native/backend proof.
All state stays in the preview bridge; never point this test at production.
"""
import argparse
import io
import json
import os
from pathlib import Path
from PIL import Image
from playwright.sync_api import sync_playwright

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--base', default='http://127.0.0.1:1420')
parser.add_argument('--output', required=True)
args = parser.parse_args()
output = Path(args.output)
output.mkdir(parents=True, exist_ok=True)
image = io.BytesIO()
Image.new('RGB', (640, 480), (253, 207, 16)).save(image, format='JPEG')
results = []
state_checks = []
with sync_playwright() as p:
    browser = p.chromium.launch(executable_path='/usr/bin/chromium', headless=True, args=['--no-sandbox'])
    context = browser.new_context(viewport={'width': 320, 'height': 900}, reduced_motion='reduce')
    if os.environ.get('AXE_SCRIPT'):
        context.add_init_script(path=os.environ['AXE_SCRIPT'])
    page = context.new_page()
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))

    def audit_state(label):
        for width in (320, 390, 768, 1280):
            page.set_viewport_size({'width': width, 'height': 900})
            assert page.evaluate('document.documentElement.scrollWidth <= innerWidth'), f'{label} overflows at {width}'
            if os.environ.get('AXE_SCRIPT'):
                violations = page.evaluate('''async () => (await axe.run(document, {
                    runOnly: {type:'tag',values:['wcag2a','wcag2aa','wcag21aa','wcag22aa','best-practice']}
                })).violations.map(v=>({id:v.id,nodes:v.nodes.map(n=>n.failureSummary)}))''')
                assert not violations, (label, width, violations)
            state_checks.append({'state': label, 'width': width, 'overflow': False,
                                 'axeChecked': bool(os.environ.get('AXE_SCRIPT'))})
        page.set_viewport_size({'width': 320, 'height': 900})

    page.goto(args.base + '/', wait_until='networkidle')
    page.wait_for_function('document.documentElement.dataset.shell === "preview"')
    assert 'nothing is saved' in page.locator('.ribbon').text_content()
    page.locator('.tab[href="/settings"]').click()
    page.get_by_label('Name for the greeting').fill('Chef QA')
    page.get_by_role('button', name='Save name', exact=True).click()
    page.get_by_text('Saved on this device.', exact=True).wait_for()
    page.get_by_label('Server address', exact=True).fill('https://synthetic.preview.invalid')
    page.get_by_label('Sign-in name', exact=True).fill('admin')
    page.get_by_label('Password', exact=True).fill('synthetic-test-password')
    page.get_by_role('button', name='Sign in', exact=True).click()
    page.get_by_role('button', name='Sign out', exact=True).wait_for()
    assert 'Signed in as Ada' in page.locator('main').inner_text()
    assert page.get_by_label('Name for the greeting').input_value() == 'Chef QA'
    results.append('Synthetic sign-in and independent greeting')
    page.locator('.tab[href="/"]').click()
    invitations = []
    for index, name in enumerate(('Saffron butter cod', 'Wild mushroom risotto')):
        page.locator('a[href="/capture"]').click()
        page.get_by_role('heading', name='Which dish?').wait_for()
        assert page.get_by_role('button', name='Continue to camera').is_disabled()
        page.locator('.dish').filter(has_text=name).click()
        page.get_by_placeholder('e.g. 12B').fill(str(index + 1))
        page.get_by_role('button', name='Continue to camera').click()
        switch = page.get_by_role('button', name='Use the phone camera app instead')
        if switch.count():
            switch.click()
        with page.expect_file_chooser() as chooser:
            page.locator('.picker').click()
        chooser.value.set_files({'name': 'synthetic-plate.jpg', 'mimeType': 'image/jpeg', 'buffer': image.getvalue()})
        page.get_by_role('heading', name='The plate, as served.').wait_for()
        audit_state(f'capture-review-{index}')
        page.screenshot(path=str(output / f'capture-review-{index}-320.png'), full_page=True)
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth'), 'Capture review overflows'
        page.get_by_role('button', name='Save this capture').click()
        page.wait_for_url('**/invite?**')
        page.get_by_role('heading', name='Saved on this device.').wait_for()
        invitations.append(page.url)
        assert name in page.locator('.dish').inner_text()
        page.screenshot(path=str(output / f'invite-pending-{index}-320.png'), full_page=True)
        page.locator('a[href="/"]').get_by_text('Done', exact=True).click()
    page.locator('.tab[href="/history"]').click()
    assert page.locator('a.list-card').count() == 2
    page.locator('.tab[href="/insights"]').click()
    page.get_by_text('captured today', exact=True).wait_for()
    assert page.locator('.num strong').first.inner_text() == '2'
    results.append('Two synthetic captures, complete history and exact preview activity')
    page.locator('.tab[href="/settings"]').click()
    page.locator('main').get_by_role('button', name='Sync now', exact=True).click()
    page.get_by_text('2 synced, 0 waiting.', exact=True).wait_for()
    # Use a router-intercepted link rather than a full reload, preserving preview state.
    def navigate(url):
        page.evaluate('(url) => { const a=document.createElement("a"); a.href=url; a.textContent="fixture navigation"; document.body.append(a); a.click(); a.remove(); }', url)
        page.wait_for_url(url)
        page.wait_for_load_state('networkidle')
    navigate(invitations[0])
    page.get_by_role('heading', name='Ready to share.').wait_for()
    assert 'Saffron butter cod' in page.locator('.dish').inner_text()
    navigate(invitations[1])
    page.get_by_role('heading', name='Ready to share.').wait_for()
    assert 'Wild mushroom risotto' in page.locator('.dish').inner_text()
    assert page.locator('.qr svg').count() == 1
    audit_state('invite-ready')
    page.screenshot(path=str(output / 'invite-ready-320.png'), full_page=True)
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth'), 'Ready invitation overflows'
    results.append('Synthetic sync/QR and same-route invitation identity')
    navigate(args.base + '/settings')
    page.get_by_label('Restaurant website', exact=True).fill('https://restaurant.example')
    page.locator('.import form input[type=checkbox]').check()
    page.get_by_role('button', name='Read the menu', exact=True).click()
    page.locator('.review').wait_for()
    audit_state('menu-review')
    assert page.get_by_role('button', name='Save 4 dishes', exact=True).is_disabled()
    page.locator('.review .consent input[type=checkbox]').check()
    page.get_by_role('button', name='Save 4 dishes', exact=True).click()
    page.locator('.import .ok').wait_for()
    assert '4 dishes on the menu' in page.locator('main').inner_text()
    page.get_by_role('button', name='Sign out', exact=True).click()
    page.get_by_role('button', name='Sign in', exact=True).wait_for()
    results.append('Explicit destination-bound synthetic menu review/save and sign-out')
    assert not errors, errors
    browser.close()
report = {'mode': 'synthetic-preview-only', 'passed': results, 'stateChecks': state_checks, 'pageErrors': errors,
          'limits': 'Does not verify Tauri, camera hardware, durable SQLite, offline or real sync/QR.'}
(output / 'staff-browser-results.json').write_text(json.dumps(report, indent=2) + '\n')
print(json.dumps(report, indent=2))
