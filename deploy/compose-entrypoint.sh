#!/bin/sh
set -eu

for name in database_url session_secret encryption_key backup_key setup_token; do
  file="/run/secrets/$name"
  if [ -r "$file" ]; then
    variable=$(printf '%s' "$name" | tr '[:lower:]' '[:upper:]')
    export "$variable=$(cat "$file")"
  fi
done

exec "$@"
