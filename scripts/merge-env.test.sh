#!/usr/bin/env bash
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

printf 'A=1\nNEW_KEY=fresh\n# comment\nB=2\n' > "$tmp/example"
printf 'A=custom\nB=2\n' > "$tmp/target"
chmod 600 "$tmp/target"

out=$("$here/merge-env.sh" "$tmp/example" "$tmp/target")

fail() { echo "FAIL: $1"; exit 1; }
grep -qx 'NEW_KEY=fresh' "$tmp/target" || fail "missing key was not appended"
grep -qx 'A=custom' "$tmp/target" || fail "existing value was changed"
[ "$(grep -c '^A=' "$tmp/target")" = 1 ] || fail "existing key was duplicated"
[ "$(stat -f %Lp "$tmp/target" 2>/dev/null || stat -c %a "$tmp/target")" = 600 ] || fail "mode is not 600"
case "$out" in *fresh*|*custom*) fail "values were printed" ;; esac

"$here/merge-env.sh" "$tmp/example" "$tmp/target" >/dev/null
[ "$(grep -c '^NEW_KEY=' "$tmp/target")" = 1 ] || fail "second run appended again"
echo "PASS"
