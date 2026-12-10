#!/usr/bin/env bash
set -euo pipefail

# Consumes a fresh, dedicated test invitation. Never use a real guest's token.
# GUEST_TOKEN=<fresh-token> SHELL_BASE_URL=http://127.0.0.1:1420 scripts/test-guest-e2e.sh
SHELL_BASE_URL="${SHELL_BASE_URL:-http://127.0.0.1:1420}"
GUEST_TOKEN="${GUEST_TOKEN:-}"
RATING="${RATING:-5}"
COMMENT="${COMMENT:-Automated same-origin Guest workflow test.}"
[[ "$GUEST_TOKEN" =~ ^[A-Za-z0-9_-]{43}$ ]] || { echo 'Provide a fresh 43-character GUEST_TOKEN from a dedicated test capture.' >&2; exit 2; }
[[ "$RATING" =~ ^[1-5]$ ]] || { echo 'RATING must be 1 through 5.' >&2; exit 2; }
TMP_DIR=$(mktemp -d)
trap 'rm -rf "$TMP_DIR"' EXIT
COOKIE_JAR="$TMP_DIR/cookies"
CURL=(curl --silent --show-error --connect-timeout 5 --max-time 20)
request() { "${CURL[@]}" -o "$TMP_DIR/response" -w '%{http_code}' "$@"; }
expect() {
  local actual="$1" expected="$2" label="$3"
  [[ "$actual" == "$expected" ]] || { echo "FAIL: $label (HTTP $actual, expected $expected)" >&2; exit 1; }
  echo "PASS: $label"
}
for path in /restaurant /guest; do
  expect "$(request "$SHELL_BASE_URL$path")" 200 "public $path route"
  grep -Fq 'text/html' <("${CURL[@]}" -I "$SHELL_BASE_URL$path") || { echo "FAIL: $path is not HTML" >&2; exit 1; }
done
expect "$(request "$SHELL_BASE_URL/g/")" 200 'Rust Guest portal shares the shell origin'
grep -Fq 'Private feedback' "$TMP_DIR/response"
expect "$(request "$SHELL_BASE_URL/api/v1/guest/photo")" 404 'unauthenticated photo is inaccessible'
expect "$(request "$SHELL_BASE_URL/api/v1/guest/session" -H 'content-type: application/json' --data '{"token":"invalid"}')" 404 'invalid invitation is neutral'
expect "$(request "$SHELL_BASE_URL/api/v1/guest/session" -H 'content-type: application/json' --data "{\"token\":\"$GUEST_TOKEN\"}" -c "$COOKIE_JAR")" 200 'fresh token exchanges for a private session'
python3 - "$TMP_DIR/response" <<'PY'
import json, sys
view = json.load(open(sys.argv[1]))
assert view.get('dishName') and view.get('locationName') and view.get('hasPhoto') is True
PY
SESSION_ID=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["sessionId"])' "$TMP_DIR/response")
[[ "$SESSION_ID" =~ ^[a-f0-9-]{36}$ ]] || { echo 'FAIL: invalid session ID'; exit 1; }
GUEST_BASE="$SHELL_BASE_URL/api/v1/guest/sessions/$SESSION_ID"
expect "$(request "$GUEST_BASE" -b "$COOKIE_JAR")" 200 'unanswered session resumes without an invitation token'
expect "$(request "$GUEST_BASE/photo" -b "$COOKIE_JAR")" 200 'authenticated dish photo loads'
test -s "$TMP_DIR/response"
expect "$(request "$GUEST_BASE/feedback" -b "$COOKIE_JAR" -H 'content-type: application/json' --data '{"rating":0}')" 400 'rating outside 1–5 rejected without consuming invitation'
long_comment=$(python3 -c 'import json; print(json.dumps({"rating":5,"comment":"x"*2001}))')
expect "$(request "$GUEST_BASE/feedback" -b "$COOKIE_JAR" -H 'content-type: application/json' --data "$long_comment")" 400 'oversized private comment rejected'
feedback=$(python3 -c 'import json,sys; print(json.dumps({"rating":int(sys.argv[1]),"comment":sys.argv[2]}))' "$RATING" "$COMMENT")
expect "$(request "$GUEST_BASE/feedback" -b "$COOKIE_JAR" -H 'content-type: application/json' --data "$feedback")" 201 'private rating and comment stored'
python3 - "$TMP_DIR/response" <<'PY'
import json,sys
assert json.load(open(sys.argv[1])).get('received') is True
PY
expect "$(request "$GUEST_BASE/feedback" -b "$COOKIE_JAR" -H 'content-type: application/json' --data "$feedback")" 404 'duplicate submission rejected'
expect "$(request "$SHELL_BASE_URL/api/v1/guest/session" -H 'content-type: application/json' --data "{\"token\":\"$GUEST_TOKEN\"}")" 404 'consumed invitation cannot be replayed'
expect "$(request "$GUEST_BASE/photo" -b "$COOKIE_JAR")" 404 'photo inaccessible after feedback'
echo 'Guest HTTP end-to-end workflow passed.'
