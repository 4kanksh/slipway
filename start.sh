#!/bin/bash
# Starts Slipway, then shows its logs. Press Ctrl+C to stop watching; add "stop" to shut it down.
cd "$(dirname "$0")" || exit 1
sh setup.sh
if docker compose version >/dev/null 2>&1; then
  compose() { docker compose "$@"; }
else
  # No compose plugin installed, so use the official image that includes it.
  compose() { docker run --rm -v /var/run/docker.sock:/var/run/docker.sock -v "$PWD:$PWD" -w "$PWD" docker:27-cli docker compose "$@"; }
fi
if [ "$1" = stop ]; then compose stop; exit; fi
compose up -d --build || exit 1
echo
echo "Slipway is ready: http://localhost:3000"
echo "Keep this window open while you use it."
compose logs -f --tail 5
