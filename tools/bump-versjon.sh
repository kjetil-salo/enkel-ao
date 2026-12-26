#!/bin/bash
# Bump appversjonen: VERSION i public/js/version.js og CACHE_NAME i public/sw.js.
#
# Bruk: tools/bump-versjon.sh v1.76.7
#
# CACHE_NAME må økes ved hver utrulling av frontend. Den er det som får installerte
# apper til å hente ny kode. Committer ikke, og skriver ikke changelog.

set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

NY="${1:-}"
if ! [[ "$NY" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "Bruk: tools/bump-versjon.sh vX.Y.Z" >&2
  exit 1
fi

GAMMEL="$(sed -nE "s/^export const VERSION = '(v[0-9.]+)';.*/\1/p" public/js/version.js)"
CACHE="$(sed -nE "s/^const CACHE_NAME = 'enkel-ao-v([0-9]+)';.*/\1/p" public/sw.js)"
if [ -z "$GAMMEL" ] || [ -z "$CACHE" ]; then
  echo "Fant ikke VERSION i version.js eller CACHE_NAME i sw.js" >&2
  exit 1
fi
if [ "$GAMMEL" = "$NY" ] || [ "$(printf '%s\n%s\n' "$GAMMEL" "$NY" | sort -V | tail -1)" != "$NY" ]; then
  echo "Ny versjon $NY er ikke høyere enn dagens $GAMMEL" >&2
  exit 1
fi

perl -pi -e "s/^export const VERSION = '[^']+'/export const VERSION = '$NY'/" public/js/version.js
perl -pi -e "s/^const CACHE_NAME = '[^']+'/const CACHE_NAME = 'enkel-ao-v$((CACHE + 1))'/" public/sw.js

echo "Versjon:    $GAMMEL → $NY"
echo "CACHE_NAME: enkel-ao-v$CACHE → enkel-ao-v$((CACHE + 1))"
echo "Gjenstår: changelog (public/changelog.html) og eventuelt docs/, så npm test."
