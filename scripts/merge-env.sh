#!/usr/bin/env bash
# Appends keys that <example> defines and <target> lacks, so older .env files pick up new settings.
# Existing values are never changed and no value is printed.
set -euo pipefail

example="${1:?usage: merge-env.sh <example> <target>}"
target="${2:?usage: merge-env.sh <example> <target>}"

umask 077
touch "$target"
chmod 600 "$target"

# Guard against a target that lacks a trailing newline.
if [ -s "$target" ] && [ -n "$(tail -c1 "$target")" ]; then
  echo >> "$target"
fi

added=0
while IFS= read -r line; do
  case "$line" in
    [A-Za-z_]*=*) ;;
    *) continue ;;
  esac
  key="${line%%=*}"
  if ! grep -q "^${key}=" "$target"; then
    printf '%s\n' "$line" >> "$target"
    added=$((added + 1))
  fi
done < "$example"

echo "merge-env: $added key(s) added to $target"
