#!/usr/bin/env bash
# Focused integration test using a private nginx master, TLS and loopback Rust stand-in.
# Does not alter /etc/nginx, system nginx, certificates, live data or any deployed release.
# Optional argument: the production capsnap-web.tar.gz artifact; otherwise use tiny fixtures.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
[ "$(id -u)" -eq 0 ] || { echo 'web-rehearsal: run as root' >&2; exit 1; }
for tool in nginx openssl python3 curl; do command -v "$tool" >/dev/null; done
work=$(mktemp -d /tmp/capsnap-web-test-XXXXXXXX)
chmod 0755 "$work"
upstream_pid=
cleanup() {
    local status=$?
    trap - EXIT
    if [ -f "$work/nginx.pid" ]; then nginx -c "$work/nginx.conf" -s quit || true; fi
    [ -z "$upstream_pid" ] || kill "$upstream_pid" 2>/dev/null || true
    if [ "$status" -ne 0 ]; then
        cat "$work/error.log" "$work/upstream.log" 2>/dev/null || true
    fi
    rm -rf "$work"
    exit "$status"
}
trap cleanup EXIT
read -r http_port https_port upstream_port < <(python3 - <<'PY'
import socket
sockets = [socket.socket() for _ in range(3)]
for sock in sockets:
    sock.bind(("127.0.0.1", 0))
print(*(sock.getsockname()[1] for sock in sockets))
PY
)
export CAPSNAP_ROOT="$work/capsnap" CAPSNAP_ENV_FILE="$work/capsnap.env"
export CAPSNAP_NGINX_SITE="$work/site.conf" CAPSNAP_NGINX_CONFIG="$work/nginx.conf"
export CAPSNAP_WEB_HTTPS_PORT="$https_port" CAPSNAP_WEB_RELOAD_MODE=signal
export CURL_CA_BUNDLE="$work/cert.pem"
mkdir -p "$CAPSNAP_ROOT/web-releases/first/_app/immutable" "$work/log"
cat >"$CAPSNAP_ENV_FILE" <<EOF
CAPSNAP_PUBLIC_BASE_URL=https://capsnap.test
CAPSNAP_BIND=127.0.0.1:$upstream_port
CAPSNAP_DATA_DIR=$work/data
EOF
openssl req -x509 -newkey rsa:2048 -nodes -keyout "$work/key.pem" -out "$work/cert.pem" \
    -days 2 -subj /CN=capsnap.test -addext subjectAltName=DNS:capsnap.test >/dev/null 2>&1
sed -e 's|@DOMAIN@|capsnap.test|g' -e "s|@UPSTREAM@|127.0.0.1:$upstream_port|g" \
    -e "s|@CERT@|$work/cert.pem|g" -e "s|@KEY@|$work/key.pem|g" \
    -e "s|listen 80;|listen 127.0.0.1:$http_port;|g" -e "s|listen 443 ssl;|listen 127.0.0.1:$https_port ssl;|g" \
    -e '/# ipv6$/d' -e "s|/var/log/nginx/|$work/log/|g" "$HERE/nginx/capsnap.conf.in" >"$CAPSNAP_NGINX_SITE"
cat >"$work/other.conf" <<EOF
server { listen 127.0.0.1:$http_port; server_name other.test; location / { return 200 "other-vhost-untouched"; } }
EOF
cat >"$work/nginx.conf" <<EOF
pid $work/nginx.pid;
error_log $work/error.log;
events { worker_connections 128; }
http {
    include /etc/nginx/mime.types;
    default_type application/octet-stream;
    access_log off;
    include $work/site.conf;
    include $work/other.conf;
}
EOF
cat >"$work/upstream.py" <<'PY'
import http.server
import pathlib
import sys
class Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        status = 200
        body = b"<!doctype html><title>Live privacy policy</title>"
        if self.path == "/api/v1/health":
            status = 503 if pathlib.Path(sys.argv[2]).exists() else 200
            body = b'{"status":"ok"}' if status == 200 else b'{"status":"bad"}'
        elif self.path == "/g/":
            body = b"<!doctype html><title>Private feedback</title>"
        elif self.path != "/privacy":
            status, body = 404, b"rust-not-found"
        self.send_response(status)
        self.send_header("Content-Type", "text/html")
        self.end_headers()
        self.wfile.write(body)
http.server.HTTPServer(("127.0.0.1", int(sys.argv[1])), Handler).serve_forever()
PY
python3 "$work/upstream.py" "$upstream_port" "$work/health-broken" >"$work/upstream.log" 2>&1 &
upstream_pid=$!
release="$CAPSNAP_ROOT/web-releases/first"
if [ $# -gt 0 ]; then
    tar -xzf "$1" -C "$release"
else
    printf '<!doctype html><title>Shell</title>\n' >"$release/index.html"
    cp "$release/index.html" "$release/200.html"
    cp "$release/index.html" "$release/restaurant.html"
    cp "$release/index.html" "$release/guest.html"
    printf 'console.log("immutable")\n' >"$release/_app/immutable/test.js"
fi
# Always exercise a typed .html deep link, independent of the evolving application routes.
mkdir -p "$release/restaurant"
printf '<!doctype html><title>Typed route</title>\n' >"$release/restaurant/rehearsal.html"
find "$CAPSNAP_ROOT" -type d -exec chmod 0755 {} +
find "$CAPSNAP_ROOT" -type f -exec chmod 0644 {} +
cp "$CAPSNAP_NGINX_SITE" "$work/original.conf"
sha256sum "$work/other.conf" "$CAPSNAP_ENV_FILE" >"$work/unchanged.sha256"
nginx -c "$work/nginx.conf" -t
nginx -c "$work/nginx.conf"
for _attempt in 1 2 3 4 5; do
    curl -fsS --noproxy '*' "http://127.0.0.1:$upstream_port/api/v1/health" >/dev/null 2>&1 && break
    sleep 1
done
activate() { bash "$HERE/web-activate.sh" "$@"; }
code() {
    curl -sS --noproxy '*' --max-time 5 --resolve "capsnap.test:$https_port:127.0.0.1" \
        -o /dev/null -w '%{http_code}' "https://capsnap.test:$https_port$1"
}
expect_failure() {
    if "$@"; then echo "web-rehearsal: unexpectedly succeeded: $*" >&2; exit 1; fi
    cmp "$work/good.conf" "$CAPSNAP_NGINX_SITE"
    [ "$(readlink -f "$CAPSNAP_ROOT/web-current")" = "$release" ]
    sha256sum -c "$work/unchanged.sha256"
    nginx -c "$work/nginx.conf" -t
}
activate activate "$release"
first_snapshot=$(readlink "$CAPSNAP_ROOT/web-rollback")
[ "$(code /restaurant/rehearsal)" = 200 ]
[ "$(code /restaurant/unknown-rehearsal)" = 404 ]
[ "$(code /unknown-rehearsal)" = 404 ]
[ "$(code /privacy)" = 200 ]
[ "$(code /g)" = 308 ]
# The HTTP block and existing certificate/upstream settings must survive verbatim.
python3 - "$work/original.conf" "$CAPSNAP_NGINX_SITE" <<'PY'
import pathlib
import sys
old, new = (pathlib.Path(p).read_text() for p in sys.argv[1:])
assert old.split("# BEGIN tls")[0] == new.split("# BEGIN tls")[0]
for line in old.splitlines():
    if "ssl_" in line or "proxy_set_header" in line:
        assert line.strip() in new
PY
sha256sum -c "$work/unchanged.sha256"
cp "$CAPSNAP_NGINX_SITE" "$work/good.conf"
cp -a "$release" "$CAPSNAP_ROOT/web-releases/second"
second="$CAPSNAP_ROOT/web-releases/second"
# Preserve a pre-existing relative web link as well as the usual absolute link.
ln -sfn web-releases/first "$CAPSNAP_ROOT/web-current"
mkdir -p "$work/data"
touch "$work/data/BACKUP_FAILED"
expect_failure activate activate "$second"
rm "$work/data/BACKUP_FAILED"
# Real nginx -t rejection: inject an invalid directive in a copied test kit, never in the live kit.
cp -a "$HERE" "$work/bad-kit"
printf '\ninvalid_capsnap_directive on;\n' >>"$work/bad-kit/nginx/web-shell.locations.in"
expect_failure bash "$work/bad-kit/web-activate.sh" activate "$second"
# A reload failure must restore the site and link, then reload the restored config.
cat >"$work/nginx-fail-once" <<EOF
#!/usr/bin/env bash
if [[ "\$*" == *'-s reload'* ]] && [ ! -e '$work/reload-failed-once' ]; then
    touch '$work/reload-failed-once'
    exit 1
fi
exec nginx "\$@"
EOF
chmod 0755 "$work/nginx-fail-once"
expect_failure env CAPSNAP_NGINX_BIN="$work/nginx-fail-once" bash "$HERE/web-activate.sh" activate "$second"
# Valid nginx + bad same-origin API health must still roll back.
touch "$work/health-broken"
expect_failure activate activate "$second"
rm "$work/health-broken"
activate activate "$second"
[ "$(readlink -f "$CAPSNAP_ROOT/web-current")" = "$second" ]
# Explicit rollback restores the previous shell. A second explicit rollback can restore
# the first-install proxy-only site, with no dangling web-current left behind.
touch "$work/data/BACKUP_FAILED"
activate rollback
rm "$work/data/BACKUP_FAILED"
[ "$(readlink -f "$CAPSNAP_ROOT/web-current")" = "$release" ]
activate rollback "$first_snapshot"
[ ! -L "$CAPSNAP_ROOT/web-current" ]
cmp "$work/original.conf" "$CAPSNAP_NGINX_SITE"
[ "$(code /)" = 404 ]
[ "$(code /g/)" = 200 ]
sha256sum -c "$work/unchanged.sha256"
[ "$(curl -fsS --noproxy '*' -H 'Host: other.test' "http://127.0.0.1:$http_port/")" = other-vhost-untouched ]
printf '\nPASS: typed routes, 404s, TLS, proxy preservation, immutable cache, health checks, nginx-test/reload/health rollback, relative-link recovery, backup pause, explicit rollback and first-install compatibility\n'
