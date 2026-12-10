#!/usr/bin/env bash
# Atomically activate a staged static shell, touching only the CapSnap site and web-current.
# Usage (root): web-activate.sh activate /var/www/capsnap/web-releases/<id> [--domain HOST]
#               web-activate.sh rollback [SNAPSHOT] [--domain HOST]
#               web-activate.sh status
# Defaults require the existing install.sh install; no settings, certs or other vhosts change.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=${CAPSNAP_ROOT:-/var/www/capsnap}
ENV_FILE=${CAPSNAP_ENV_FILE:-/etc/capsnap/capsnap.env}
SITE=${CAPSNAP_NGINX_SITE:-}
HTTPS_PORT=${CAPSNAP_WEB_HTTPS_PORT:-443}
NGINX=${CAPSNAP_NGINX_BIN:-nginx}
NGINX_ARGS=()
[ -z "${CAPSNAP_NGINX_CONFIG:-}" ] || NGINX_ARGS=(-c "$CAPSNAP_NGINX_CONFIG")
DOMAIN=
COMMAND=${1:-status}
[ $# -eq 0 ] || shift
TARGET=
while [ $# -gt 0 ]; do
    case "$1" in
        --domain) [ $# -ge 2 ] || { echo 'missing --domain value' >&2; exit 2; }; DOMAIN=$2; shift 2 ;;
        *) [ -z "$TARGET" ] || { echo 'too many arguments' >&2; exit 2; }; TARGET=$1; shift ;;
    esac
done
say() { printf 'web-activate: %s\n' "$*"; }
die() { printf 'web-activate: %s\n' "$*" >&2; exit 1; }
[ "$(id -u)" -eq 0 ] || die 'run as root'
for tool in python3 "$NGINX" curl flock; do command -v "$tool" >/dev/null || die "$tool is not installed"; done
[[ -d "$ROOT" && -f "$ENV_FILE" ]] || die 'run install.sh first'
ROOT=$(readlink -f "$ROOT")
[[ $ROOT =~ ^/[a-zA-Z0-9_./-]+$ ]] || die 'unsafe CapSnap root'
[[ $HTTPS_PORT =~ ^[0-9]+$ && $HTTPS_PORT -ge 1 && $HTTPS_PORT -le 65535 ]] || die 'invalid HTTPS port'
base=$(sed -n 's/^CAPSNAP_PUBLIC_BASE_URL=//p' "$ENV_FILE" | tail -n 1 | tr -d '\r')
base=${base#\"}; base=${base%\"}; base=${base#\'}; base=${base%\'}
base=${base%/}
[ -n "$DOMAIN" ] || DOMAIN=${base#https://}
[[ $DOMAIN =~ ^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$ ]] || die 'invalid guest domain'
[ "$base" = "https://$DOMAIN" ] || die 'domain differs from guest base URL; refusing to change guest links'
if [ -z "$SITE" ]; then
    if [ -f /etc/nginx/sites-available/capsnap.conf ]; then SITE=/etc/nginx/sites-available/capsnap.conf;
    else SITE=/etc/nginx/conf.d/capsnap.conf; fi
fi
[ -f "$SITE" ] || die 'the existing CapSnap nginx site is missing'
SITE=$(readlink -f "$SITE")
[[ $SITE =~ ^/[a-zA-Z0-9_./-]+$ ]] || die 'unsafe site path'
[ ! -e "$ROOT/web-current" ] || [ -L "$ROOT/web-current" ] || die 'web-current must be a symlink'
install -d -m 0755 "$ROOT/web-rollbacks"
exec 9>"$ROOT/.web-deploy.lock"
flock -x 9
if [ "$COMMAND" = status ]; then
    say "current: $(readlink "$ROOT/web-current" 2>/dev/null || echo none)"
    say "rollback: $(readlink "$ROOT/web-rollback" 2>/dev/null || echo none)"
    "$NGINX" "${NGINX_ARGS[@]}" -t
    exit 0
fi
case "$COMMAND" in activate|rollback) ;; *) die 'command must be activate, rollback or status' ;; esac
"$NGINX" "${NGINX_ARGS[@]}" -t || die 'existing nginx configuration is broken; nothing changed'

snapshot=$(mktemp -d "$ROOT/web-rollbacks/$(date -u +%Y%m%d%H%M%S)-XXXXXX")
chmod 0700 "$snapshot"
cp -p "$SITE" "$snapshot/site.conf"
printf '%s\n' "$SITE" >"$snapshot/site.path"
if [ -L "$ROOT/web-current" ]; then cp -P "$ROOT/web-current" "$snapshot/web-current"; fi
candidate=$(mktemp "$(dirname "$SITE")/.capsnap-web-XXXXXX")
changed=0
reload_attempted=0
work=$(mktemp -d)
reload_nginx() {
    # The signal mode is for a private nginx instance in local rehearsal only.
    if [ "${CAPSNAP_WEB_RELOAD_MODE:-systemctl}" = signal ]; then
        "$NGINX" "${NGINX_ARGS[@]}" -s reload
    else
        systemctl reload nginx
    fi
}
point_link() {
    local target=$1 link=$2
    ln -s "$target" "$link.new.$$" || return 1
    mv -Tf "$link.new.$$" "$link" || return 1
}
restore_snapshot() {
    local from=$1
    cp -p "$from/site.conf" "$candidate" || return 1
    mv -f "$candidate" "$SITE" || return 1
    if [ -L "$from/web-current" ]; then
        point_link "$(readlink "$from/web-current")" "$ROOT/web-current"
    else
        rm -f "$ROOT/web-current"
    fi
}
cleanup() {
    local status=$?
    trap - EXIT INT TERM
    if [ "$status" -ne 0 ] && [ "$changed" -eq 1 ]; then
        say "activation failed; restoring ONLY $SITE and the previous web-current" >&2
        if restore_snapshot "$snapshot" && "$NGINX" "${NGINX_ARGS[@]}" -t; then
            if [ "$reload_attempted" -eq 1 ]; then
                reload_nginx || say 'CRITICAL: restored config did not reload; inspect nginx immediately' >&2
            fi
            say "restored snapshot $snapshot" >&2
        else
            say "CRITICAL: automatic restore failed; recover from $snapshot before reloading nginx" >&2
        fi
    fi
    rm -f "$candidate" "$ROOT/web-current.new.$$" "$ROOT/web-rollback.new.$$"
    rm -rf "$work"
    exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

shell_expected=0
if [ "$COMMAND" = activate ]; then
    [ -n "$TARGET" ] || die 'activate requires a staged web release'
    data_dir=$(sed -n 's/^CAPSNAP_DATA_DIR=//p' "$ENV_FILE" | tail -n 1 | tr -d '\r')
    data_dir=${data_dir#\"}; data_dir=${data_dir%\"}; data_dir=${data_dir#\'}; data_dir=${data_dir%\'}
    [ ! -e "${data_dir:-/var/lib/capsnap}/BACKUP_FAILED" ] ||
        die 'backup failure pauses activation; fix the backup first (rollback remains allowed)'
    release=$(readlink -f "$TARGET") || die 'web release does not exist'
    case "$release" in "$ROOT"/web-releases/*) ;; *) die 'web releases must live under web-releases/' ;; esac
    [[ ${release#"$ROOT/web-releases/"} =~ ^[A-Za-z0-9_-]+$ ]] || die 'invalid web release id'
    [[ -f "$release/index.html" && -f "$release/200.html" && -d "$release/_app/immutable" ]] ||
        die 'shell release needs index.html, 200.html and _app/immutable/'
    # Static artifacts must not expose symlinks or secret/dot files.
    [ -z "$(find "$release" -type l -print -quit)" ] || die 'web release contains a symlink'
    [ -z "$(find "$release" -mindepth 1 -name '.*' -print -quit)" ] || die 'web release contains dot files'
    python3 "$HERE/render-web-site.py" "$SITE" "$ROOT/web-current" "$ENV_FILE" "$DOMAIN" \
        "$HERE/nginx/web-shell.locations.in" >"$candidate"
    chmod 0644 "$candidate"
    changed=1
    point_link "$release" "$ROOT/web-current"
    mv -f "$candidate" "$SITE"
    shell_expected=1
else
    [ -n "$TARGET" ] || TARGET="$ROOT/web-rollback"
    target_snapshot=$(readlink -f "$TARGET") || die 'no rollback snapshot'
    case "$target_snapshot" in "$ROOT"/web-rollbacks/*) ;; *) die 'rollback snapshots must live under web-rollbacks/' ;; esac
    [[ -f "$target_snapshot/site.conf" && -f "$target_snapshot/site.path" ]] || die 'incomplete rollback snapshot'
    [ "$(cat "$target_snapshot/site.path")" = "$SITE" ] || die 'snapshot belongs to a different site'
    if [ -L "$target_snapshot/web-current" ]; then
        previous=$(readlink "$target_snapshot/web-current")
        case "$previous" in /*) previous_path=$previous ;; *) previous_path="$ROOT/$previous" ;; esac
        [ -d "$previous_path" ] || die 'the previous web release is missing'
        shell_expected=1
    fi
    changed=1
    restore_snapshot "$target_snapshot"
fi
"$NGINX" "${NGINX_ARGS[@]}" -t || die 'nginx rejected candidate; no reload performed'
reload_attempted=1
reload_nginx || die 'nginx reload failed'

# Real same-origin HTTPS checks with verified TLS; never use curl -k.
# --resolve bypasses public DNS propagation, not certificate verification.
base="https://$DOMAIN"
[ "$HTTPS_PORT" -eq 443 ] || base="$base:$HTTPS_PORT"
request() {
    local path=$1
    curl -sS --noproxy '*' --max-time 5 --resolve "$DOMAIN:$HTTPS_PORT:127.0.0.1" \
        -o "$work/body" -D "$work/headers" -w '%{http_code}' "$base$path"
}
healthy() {
    local code path
    code=$(request /api/v1/health) || return 1
    [ "$code" = 200 ] && grep -q '"status":"ok"' "$work/body" || return 1
    code=$(request /g/) || return 1
    [ "$code" = 200 ] && grep -q '<title>Private feedback</title>' "$work/body" || return 1
    code=$(request /privacy) || return 1
    [ "$code" = 200 ] || return 1
    if [ "$shell_expected" -eq 1 ]; then
        for path in / /restaurant /guest; do
            code=$(request "$path") || return 1
            [ "$code" = 200 ] && grep -Eiq '<!doctype html|<html' "$work/body" || return 1
            grep -Eiq '^cache-control:.*no-cache' "$work/headers" || return 1
            grep -Eiq '^x-content-type-options: *nosniff' "$work/headers" || return 1
        done
        code=$(request /g) || return 1
        [ "$code" = 308 ] && tr -d '\r' <"$work/headers" | grep -Eiq '^location: .*\/g/$' || return 1
        code=$(request /capsnap-unknown-health-route-404) || return 1
        [ "$code" = 404 ] || return 1
        asset=$(find "$ROOT/web-current/_app/immutable" -type f -print -quit)
        [ -n "$asset" ] || return 1
        code=$(request "${asset#"$ROOT/web-current"}") || return 1
        [ "$code" = 200 ] && grep -Eiq '^cache-control:.*immutable' "$work/headers" || return 1
    fi
}
health_ok=0
for attempt in 1 2 3 4 5; do
    if healthy; then health_ok=1; break; fi
    say "waiting for same-origin health checks (attempt $attempt/5)" >&2
    sleep 1
done
[ "$health_ok" -eq 1 ] || die 'HTTPS shell/backend health checks failed'
point_link "$snapshot" "$ROOT/web-rollback"
changed=0
say "$COMMAND succeeded; rollback snapshot: $snapshot"
