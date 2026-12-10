#!/bin/sh
# Unit regression for the release controller. External systemd is isolated here;
# the Actions kit gate additionally exercises the real systemd service and nginx.
set -eu
HERE=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)
T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT HUP INT TERM
mkdir -p "$T/bin" "$T/root/releases/20260101000000-good" "$T/root/releases/20260101000001-bad" "$T/data"
export CAPSNAP_ROOT="$T/root" CAPSNAP_ENV_FILE="$T/env" CAPSNAP_DATA_DIR="$T/data" TEST_STATE="$T"
printf 'CAPSNAP_BIND=127.0.0.1:8088\n' > "$T/env"
for name in good bad; do
    printf '#!/bin/sh\nexit 0\n' > "$T/root/releases/2026010100000$( [ "$name" = good ] && echo 0 || echo 1 )-$name/capsnap-server"
done
chmod +x "$T/root"/releases/*/capsnap-server
ln -s "$T/root/releases/20260101000000-good" "$T/root/current"
cat > "$T/bin/systemctl" <<'EOF'
#!/bin/sh
set -eu
printf '%s\n' "$*" >> "$TEST_STATE/systemctl.log"
case "$1" in
    reset-failed) rm -f "$TEST_STATE/start-limit" ;;
    restart)
        [ ! -e "$TEST_STATE/start-limit" ] || exit 1
        case "$(readlink "$CAPSNAP_ROOT/current")" in
            *-bad) touch "$TEST_STATE/start-limit"; exit 1 ;;
        esac
        ;;
    is-active) [ ! -e "$TEST_STATE/start-limit" ] ;;
    *) exit 1 ;;
esac
EOF
cat > "$T/bin/curl" <<'EOF'
#!/bin/sh
case "$(readlink "$CAPSNAP_ROOT/current")" in
    *-good) printf '{"status":"ok"}\n' ;;
    *) exit 1 ;;
esac
EOF
cat > "$T/bin/id" <<'EOF'
#!/bin/sh
printf '0\n'
EOF
chmod +x "$T/bin"/*
PATH="$T/bin:$PATH"
export PATH
touch "$T/start-limit"
sh "$HERE/deploy/bin/capsnap-release" activate "$T/root/releases/20260101000000-good"
test ! -e "$T/start-limit"
if sh "$HERE/deploy/bin/capsnap-release" activate "$T/root/releases/20260101000001-bad" > "$T/output" 2>&1; then
    echo 'FAIL: immediate restart failure was accepted' >&2
    exit 1
fi
test "$(readlink -f "$T/root/current")" = "$T/root/releases/20260101000000-good"
test ! -e "$T/start-limit"
grep -q 'switched back to 20260101000000-good' "$T/output"
sh "$HERE/deploy/bin/capsnap-release" status | grep -q 'health:   ok'
python3 - "$T/systemctl.log" <<'EOF'
import sys
from pathlib import Path
commands = Path(sys.argv[1]).read_text().splitlines()
for i, command in enumerate(commands):
    if command == 'restart capsnap':
        assert i > 0 and commands[i - 1] == 'reset-failed capsnap', commands
assert commands.count('restart capsnap') == 3, commands
EOF
printf 'PASS: stale start limit cleared; immediate restart failure rolls back; restored release healthy\n'
