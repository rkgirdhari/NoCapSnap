#!/usr/bin/env bash
# Run on the Actions runner after downloading both artifacts and pinning the SSH host key.
# Required: VPS_HOST, VPS_PORT, VPS_USER, CAPSNAP_DOMAIN, GITHUB_SHA; optional ARTIFACT_DIR.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
ARTIFACT_DIR=${ARTIFACT_DIR:-dist}
for variable in VPS_HOST VPS_PORT VPS_USER CAPSNAP_DOMAIN GITHUB_SHA; do
    [ -n "${!variable:-}" ] || { echo "publish: $variable is missing" >&2; exit 2; }
done
[[ $VPS_HOST =~ ^[A-Za-z0-9_.:-]+$ && $VPS_USER =~ ^[a-z_][a-z0-9_-]*$ ]] || { echo 'invalid SSH destination' >&2; exit 2; }
[[ $VPS_PORT =~ ^[0-9]+$ && $VPS_PORT -ge 1 && $VPS_PORT -le 65535 ]] || { echo 'invalid SSH port' >&2; exit 2; }
[[ $CAPSNAP_DOMAIN =~ ^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$ ]] || { echo 'invalid domain' >&2; exit 2; }
[[ $GITHUB_SHA =~ ^[a-f0-9]{40}$ ]] || { echo 'invalid revision' >&2; exit 2; }
(cd "$ARTIFACT_DIR" && sha256sum -c capsnap-server.sha256 && sha256sum -c capsnap-web.tar.gz.sha256)
release="$(date -u +%Y%m%d%H%M%S)-${GITHUB_SHA:0:12}"
opts=(-i "$HOME/.ssh/deploy_key" -o StrictHostKeyChecking=yes -o BatchMode=yes -o ConnectTimeout=15)
remote() { ssh "${opts[@]}" -p "$VPS_PORT" "$VPS_USER@$VPS_HOST" "$@"; }
sudo_args=()
[ "$VPS_USER" = root ] || sudo_args=(sudo -n)
# The uploaded kit and artifacts live in a private random directory, not a shared path.
stage=$(remote 'umask 077; mktemp -d /tmp/capsnap-deploy-XXXXXXXX')
[[ $stage =~ ^/tmp/capsnap-deploy-[A-Za-z0-9]+$ ]] || { echo 'invalid remote staging path' >&2; exit 1; }
cleanup() { remote "rm -rf -- '$stage'" || true; }
trap cleanup EXIT
scp_host="$VPS_HOST"
[[ $VPS_HOST != *:* ]] || scp_host="[$VPS_HOST]"
scp "${opts[@]}" -P "$VPS_PORT" \
    "$ARTIFACT_DIR/capsnap-server" "$ARTIFACT_DIR/capsnap-server.sha256" \
    "$ARTIFACT_DIR/capsnap-web.tar.gz" "$ARTIFACT_DIR/capsnap-web.tar.gz.sha256" \
    "$VPS_USER@$scp_host:$stage/"
tar -C "$HERE" -czf - . | remote "mkdir '$stage/deploy' && tar -xzf - -C '$stage/deploy'"
# A short, validated command invokes an auditable script; no inline nginx overwrite.
remote "${sudo_args[*]} bash '$stage/deploy/activate-staged.sh' '$stage' '$release' '$CAPSNAP_DOMAIN'"
