#!/usr/bin/env python3
"""Build a dedicated fixture and exercise the static shell + Rust through local nginx.

Requires the Rust debug binary and app/build, nginx, curl, and Pillow.
Does not read or change the production database. Cleans up its subprocesses on exit.
"""
from __future__ import annotations
import argparse
import datetime as dt
import hashlib
import json
import os
from pathlib import Path
import secrets
import subprocess
import tempfile
import time
import urllib.request


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--port', type=int, default=1428)
    parser.add_argument('--backend-port', type=int, default=8088)
    parser.add_argument('--keep-running', action='store_true', help='Keep isolated gateway running for manual browser testing after HTTP checks.')
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[1]
    binary = root / 'server/target/debug/capsnap-server'
    build = root / 'app/build'
    if not binary.is_file() or not (build / 'restaurant.html').is_file() or not (build / 'guest.html').is_file():
        raise SystemExit('Build Rust (cargo build --locked in server/) and Svelte (pnpm build in app/) first.')
    from PIL import Image
    base = f'http://127.0.0.1:{args.port}'
    with tempfile.TemporaryDirectory(prefix='capsnap-guest-e2e-') as tmp:
        work = Path(tmp)
        env = {**os.environ, 'CAPSNAP_PUBLIC_BASE_URL': base, 'CAPSNAP_DATA_DIR': str(work / 'data'), 'CAPSNAP_BIND': f'127.0.0.1:{args.backend_port}', 'CAPSNAP_INSECURE_COOKIES': '1'}
        def admin(*cmd, input=None):
            return subprocess.run([str(binary), *cmd], env=env, text=True, input=input, capture_output=True, check=True).stdout.strip().splitlines()[-1]
        admin('create-org', 'e2e-test', 'E2E Restaurant')
        location = admin('create-location', 'e2e-test', 'E2E Dining Room', 'America/Chicago')
        password = secrets.token_urlsafe(24)
        admin('create-staff', 'e2e-test', 'e2e-staff', 'E2E Staff', 'admin', location, input=password + '\n')
        menu = work / 'menu.json'
        menu.write_text(json.dumps([{'name': 'E2E saffron cod', 'category': 'Main'}, {'name': 'E2E mushroom risotto', 'category': 'Main'}]) + '\n')
        admin('import-menu', location, str(menu))
        log = (work / 'backend.log').open('w')
        backend = subprocess.Popen([str(binary), 'serve'], env=env, stdout=log, stderr=log)
        gateway = None
        try:
            for _ in range(100):
                try:
                    urllib.request.urlopen(f'http://127.0.0.1:{args.backend_port}/api/v1/health', timeout=1)
                    break
                except OSError:
                    if backend.poll() is not None:
                        raise RuntimeError('Isolated backend failed to start.')
                    time.sleep(.1)
            else:
                raise RuntimeError('Isolated backend readiness timed out.')
            config = work / 'nginx.conf'
            config.write_text(f'''pid {work}/nginx.pid;
error_log {work}/nginx-error.log;
events {{ worker_connections 128; }}
http {{
 include /etc/nginx/mime.types;
 access_log off;
 client_body_temp_path {work}/client;
 proxy_temp_path {work}/proxy;
 server {{
  listen 127.0.0.1:{args.port};
  root {build};
  location ^~ /api/ {{ proxy_pass http://127.0.0.1:{args.backend_port}; }}
  location ^~ /g/ {{ proxy_pass http://127.0.0.1:{args.backend_port}; }}
  location = /g {{ return 308 /g/; }}
  location = /privacy {{ proxy_pass http://127.0.0.1:{args.backend_port}; }}
  location / {{ try_files $uri $uri.html $uri/ =404; }}
 }}
}}
''')
            subprocess.run(['nginx', '-t', '-c', str(config), '-p', str(work)], check=True, capture_output=True)
            gateway = subprocess.Popen(['nginx', '-c', str(config), '-p', str(work), '-g', 'daemon off;'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            for _ in range(100):
                try:
                    urllib.request.urlopen(base + '/api/v1/health', timeout=1)
                    break
                except OSError:
                    if gateway.poll() is not None:
                        raise RuntimeError('Isolated gateway failed to start.')
                    time.sleep(.1)
            else:
                raise RuntimeError('Isolated gateway readiness timed out.')
            def request(path, payload=None, token=None, data=None, content_type='application/json', extra=None):
                headers = {'Content-Type': content_type}
                if token:
                    headers['Authorization'] = 'Bearer ' + token
                headers.update(extra or {})
                body = json.dumps(payload).encode() if payload is not None else data
                with urllib.request.urlopen(urllib.request.Request(base + path, data=body, headers=headers), timeout=20) as response:
                    return json.load(response)
            login = request('/api/v1/auth/sessions', {'login': 'e2e-staff', 'password': password, 'deviceLabel': 'isolated-e2e'})
            staff_token = login['token']
            items = request(f'/api/v1/locations/{location}/menu-items', token=staff_token)
            item = next(dish['id'] for dish in items if dish['name'] == 'E2E saffron cod')
            second_item = next(dish['id'] for dish in items if dish['name'] == 'E2E mushroom risotto')
            image = work / 'plate.jpg'
            Image.new('RGB', (48, 48), (253, 207, 16)).save(image, 'JPEG', quality=91)
            jpeg = image.read_bytes()
            media = request('/api/v1/media', token=staff_token, data=jpeg, content_type='image/jpeg', extra={'X-Content-SHA256': hashlib.sha256(jpeg).hexdigest()})['mediaId']
            def invitation(dish_id=item):
                ack = request('/api/v1/captures', {'clientId': 'e2e-' + secrets.token_hex(10), 'mediaId': media, 'locationId': location, 'menuItemId': dish_id, 'captureTimeUtc': dt.datetime.now(dt.timezone.utc).isoformat()}, token=staff_token)
                return ack['guestUrl'].split('#', 1)[1]
            guest = invitation()
            subprocess.run(['bash', str(root / 'scripts/test-guest-e2e.sh')], env={**os.environ, 'SHELL_BASE_URL': base, 'GUEST_TOKEN': guest}, check=True)
            if args.keep_running:
                # This token belongs only to a synthetic, isolated test capture.
                (root / '.guest-e2e-browser.json').write_text(json.dumps({'baseUrl': base, 'guestToken': invitation(), 'secondGuestToken': invitation(second_item), 'databasePath': str(work / 'data' / 'capsnap-server.db')}) + '\n')
                print('Isolated browser fixture ready; synthetic token stored in .guest-e2e-browser.json.', flush=True)
                while True:
                    time.sleep(60)
        finally:
            if gateway:
                gateway.terminate()
                gateway.wait(timeout=10)
            backend.terminate()
            backend.wait(timeout=10)
            log.close()
            (root / '.guest-e2e-browser.json').unlink(missing_ok=True)


if __name__ == '__main__':
    main()
