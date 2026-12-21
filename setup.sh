#!/bin/sh
# Creates .env with random secrets. Safe to run again: it never replaces an existing file.
cd "$(dirname "$0")" || exit 1
[ -f .env ] && { echo ".env already exists"; exit 0; }
random() { od -An -N32 -tx1 /dev/urandom | tr -d ' \n'; }
printf 'POSTGRES_PASSWORD=%s\nENCRYPTION_KEY=%s\nALLOW_EXAMPLES=true\n' "$(random)" "$(random)" > .env
echo "Created .env"
