#!/usr/bin/env python3
"""Audit real public pages and optional, explicitly synthetic staff preview.

Requires Playwright, Chromium and a caller-supplied axe-core script; it does not
write guest feedback or production records. Reports and screenshots stay outside
source by default. Preview results never certify physical Tauri capabilities.
"""
import argparse
import json
import os
from pathlib import Path
from playwright.sync_api import sync_playwright


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--public-base', default='http://127.0.0.1:1428')
    parser.add_argument('--staff-base')
    parser.add_argument('--axe-script', required=True)
    parser.add_argument('--output', required=True)
    parser.add_argument('--widths', default='320,390,768,1280')
    args = parser.parse_args()
    output = Path(args.output)
    output.mkdir(parents=True, exist_ok=True)
    widths = [int(width) for width in args.widths.split(',')]
    rows = []
    targets = [('public', args.public_base, route) for route in
               ('/', '/restaurant', '/guest', '/g/', '/capture')]
    if args.staff_base:
        targets += [('synthetic-staff-preview', args.staff_base, route) for route in
                    ('/', '/restaurant', '/guest', '/capture', '/history', '/insights', '/invite', '/settings')]
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(
            executable_path=os.environ.get('CHROMIUM_PATH', '/usr/bin/chromium'),
            headless=True, args=['--no-sandbox'])
        for mode, base, route in targets:
            for width in widths:
                context = browser.new_context(viewport={'width': width, 'height': 900},
                                              reduced_motion='reduce', bypass_csp=True)
                page = context.new_page()
                errors = []
                console_errors = []
                page.on('pageerror', lambda error: errors.append(str(error)))
                page.on('console', lambda message: console_errors.append(message.text)
                        if message.type == 'error' else None)
                response = page.goto(base.rstrip('/') + route, wait_until='networkidle')
                page.add_script_tag(path=args.axe_script)
                accessibility = page.evaluate("""async () => {
                    const result = await axe.run(document, {
                        runOnly: {type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa', 'best-practice']}
                    });
                    return result.violations.map(v => ({id: v.id, impact: v.impact,
                        description: v.description, help: v.help, helpUrl: v.helpUrl,
                        nodes: v.nodes.map(n => ({target: n.target, html: n.html, failureSummary: n.failureSummary}))}));
                }""")
                geometry = page.evaluate("""() => ({
                    horizontalOverflow: document.documentElement.scrollWidth > innerWidth,
                    documentWidth: document.documentElement.scrollWidth,
                    viewportWidth: innerWidth,
                    cardControlOverflow: [...document.querySelectorAll('.card button,.card input,.card select,.card textarea')]
                      .map(el => ({el, rect: el.getBoundingClientRect(), card: el.closest('.card').getBoundingClientRect()}))
                      .filter(({rect,card}) => rect.width > 0 && rect.height > 0 &&
                        (rect.left < card.left - 1 || rect.right > card.right + 1))
                      .map(({el,rect,card}) => ({tag: el.tagName, label: el.getAttribute('aria-label') || el.textContent.trim().slice(0,80),
                        left: rect.left, right: rect.right, cardLeft: card.left, cardRight: card.right})),
                    smallTargets: [...document.querySelectorAll('button,a,input,select,textarea,[role=button]')]
                      .filter(el => !el.disabled && !el.closest('[hidden]'))
                      .map(el => ({el, rect: el.getBoundingClientRect()}))
                      .filter(({rect}) => rect.width > 0 && rect.height > 0 && (rect.width < 24 || rect.height < 24))
                      .map(({el,rect}) => ({tag: el.tagName, label: el.getAttribute('aria-label') || el.textContent.trim().slice(0,80),
                        width: rect.width, height: rect.height})),
                    titles: [...document.querySelectorAll('h1')].map(el => el.textContent.trim())
                })""")
                focus = []
                for _ in range(12):
                    page.keyboard.press('Tab')
                    focus.append(page.evaluate("""() => {
                        const el = document.activeElement, css = getComputedStyle(el);
                        return {tag: el.tagName, label: el.getAttribute('aria-label') || el.textContent.trim().slice(0,70),
                            outline: css.outline, boxShadow: css.boxShadow};
                    }"""))
                name = route.strip('/').replace('/', '-') or 'home'
                screenshot = output / f'{mode}-{name}-{width}.png'
                page.screenshot(path=str(screenshot), full_page=True)
                row = {'mode': mode, 'route': route, 'width': width,
                       'status': response.status if response else None,
                       'pageErrors': errors, 'consoleErrors': console_errors,
                       'accessibilityViolations': accessibility, 'geometry': geometry,
                       'keyboardFocus': focus, 'screenshot': str(screenshot)}
                rows.append(row)
                print(f'{mode} {route} {width}: HTTP {row["status"]}; '
                      f'axe={len(accessibility)}; overflow={geometry["horizontalOverflow"]}; errors={len(errors)}', flush=True)
                context.close()
        browser.close()
    report = output / 'browser-results.json'
    report.write_text(json.dumps(rows, indent=2) + '\n')
    failures = [row for row in rows if row['status'] != 200 or row['pageErrors']
                or row['accessibilityViolations'] or row['geometry']['horizontalOverflow']
                or row['geometry']['cardControlOverflow']]
    print(f'Report: {report}; {len(rows)} page/viewport checks, {len(failures)} failing checks', flush=True)
    return int(bool(failures))


if __name__ == '__main__':
    raise SystemExit(main())
