#!/usr/bin/env bash
# Installs the named Playwright browsers and the system packages they need on a GitHub-hosted
# Ubuntu runner, for example: scripts/install_playwright_browsers.sh chromium webkit
#
# The runner image lists Microsoft's package repository, which the tests do not use. When that
# repository refuses apt (an unsigned or forbidden index), `apt-get update` fails and so does the
# whole install, so it is left out first. A short retry covers other passing mirror hiccups.
set -euo pipefail

if [ "$#" -eq 0 ]; then
  echo "Name at least one browser, for example: $0 chromium" >&2
  exit 2
fi

for source in /etc/apt/sources.list.d/*; do
  if [ -f "$source" ] && grep -q 'packages\.microsoft\.com' "$source"; then
    echo "Leaving out the unused package source $source"
    sudo rm -f "$source"
  fi
done

for attempt in 1 2 3; do
  if npx playwright install --with-deps "$@"; then
    exit 0
  fi
  if [ "$attempt" -lt 3 ]; then
    echo "Installing the Playwright browsers failed (attempt $attempt of 3); trying again." >&2
    sleep $((attempt * 15))
  fi
done
echo "Installing the Playwright browsers failed three times." >&2
exit 1
