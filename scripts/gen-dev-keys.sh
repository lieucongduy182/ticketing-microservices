#!/usr/bin/env bash
set -euo pipefail

ENV_FILE="${1:-.env}"
umask 077
touch "$ENV_FILE"
chmod 600 "$ENV_FILE"

if grep -Eq '^JWT_KID=.+' "$ENV_FILE"; then
  echo "JWT_KID already set in $ENV_FILE; nothing to do"
  exit 0
fi

pem=$(openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 2>/dev/null)
escaped=$(printf '%s\n' "$pem" | awk 'BEGIN{ORS="\\n"} {print}')
kid="dev-$(date +%Y%m%d)-$(openssl rand -hex 4)"

# Drop the empty placeholders from .env.example, then append real values.
sed -i.bak -E '/^JWT_(PRIVATE_KEY_PEM|KID)=$/d' "$ENV_FILE" && rm -f "$ENV_FILE.bak"
printf 'JWT_PRIVATE_KEY_PEM="%s"\nJWT_KID=%s\n' "$escaped" "$kid" >> "$ENV_FILE"
echo "Wrote JWT_PRIVATE_KEY_PEM and JWT_KID to $ENV_FILE"
