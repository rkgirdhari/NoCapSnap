#!/usr/bin/env bash
# Run on the existing VPS as root; publish.sh transfers artifacts and this deploy kit first.
# Usage: activate-staged.sh STAGE RELEASE_ID DOMAIN
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
[ "$(id -u)" -eq 0 ] || { echo 'activate-staged: run as root' >&2; exit 1; }
[ $# -eq 3 ] || { echo 'usage: activate-staged.sh STAGE RELEASE_ID DOMAIN' >&2; exit 2; }
STAGE=$(readlink -f "$1")
RELEASE=$2
DOMAIN=$3
ROOT=${CAPSNAP_ROOT:-/var/www/capsnap}
[[ $RELEASE =~ ^[0-9]{14}-[a-f0-9]{12}$ ]] || { echo 'invalid release ID' >&2; exit 2; }
[[ $DOMAIN =~ ^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$ ]] || { echo 'invalid domain' >&2; exit 2; }
command -v capsnap-release >/dev/null || { echo 'run install.sh on the VPS first' >&2; exit 1; }
# Fixed filenames only; never accept arbitrary paths from the checksum manifest.
cd "$STAGE"
for artifact in capsnap-server capsnap-web.tar.gz; do
    read -r expected name <"$artifact.sha256"
    [[ $expected =~ ^[a-f0-9]{64}$ && $name = "$artifact" ]]
    [ "$(wc -l <"$artifact.sha256")" -eq 1 ]
    sha256sum -c "$artifact.sha256"
done
[ ! -e /var/lib/capsnap/BACKUP_FAILED ] || { echo 'backup failure pauses deployment; fix the backup first' >&2; exit 1; }
install -d -m 0755 "$ROOT/web-releases" "$ROOT/releases"
web="$ROOT/web-releases/$RELEASE"
[ ! -e "$web" ] || { echo 'web release already exists; choose a new release ID' >&2; exit 1; }
staging=$(mktemp -d "$ROOT/web-releases/.staging-XXXXXX")
trap 'rm -rf "$staging"' EXIT
# Validate every archive member before extraction: only regular files/directories,
# no escaping paths, links, hidden files, devices or unexpected payload size.
python3 - "$STAGE/capsnap-web.tar.gz" "$staging" <<'PY'
import pathlib
import shutil
import sys
import tarfile
with tarfile.open(sys.argv[1], "r:gz") as archive:
    members = archive.getmembers()
    if len(members) > 20000 or sum(m.size for m in members) > 512 * 1024 * 1024:
        sys.exit("shell archive exceeds staging limits")
    for member in members:
        path = pathlib.PurePosixPath(member.name)
        if path.is_absolute() or ".." in path.parts or any(p.startswith(".") for p in path.parts):
            sys.exit(f"unsafe archive path: {member.name}")
        if not (member.isdir() or member.isfile()):
            sys.exit(f"unsupported archive member: {member.name}")
    # Copy validated regular files ourselves: no tar ownership/modes, links or
    # extraction-filter version dependency on an otherwise supported older VPS.
    root = pathlib.Path(sys.argv[2])
    for member in members:
        destination = root.joinpath(*pathlib.PurePosixPath(member.name).parts)
        if member.isdir():
            destination.mkdir(parents=True, exist_ok=True)
        else:
            destination.parent.mkdir(parents=True, exist_ok=True)
            with archive.extractfile(member) as source, destination.open("wb") as output:
                shutil.copyfileobj(source, output)
PY
[ -f "$staging/index.html" ] && [ -f "$staging/200.html" ] && [ -d "$staging/_app/immutable" ]
# nginx needs read/traverse access; files are not executable and releases are root-owned.
find "$staging" -type d -exec chmod 0755 {} +
find "$staging" -type f -exec chmod 0644 {} +
mv "$staging" "$web"
install -D -m 0755 "$STAGE/capsnap-server" "$ROOT/releases/$RELEASE/capsnap-server"
# Existing release logic, retention and backup-failure pause remain authoritative.
install -m 0755 "$HERE/bin/capsnap-release" /usr/local/sbin/capsnap-release
capsnap-release activate "$ROOT/releases/$RELEASE"
bash "$HERE/web-activate.sh" activate "$web" --domain "$DOMAIN"
