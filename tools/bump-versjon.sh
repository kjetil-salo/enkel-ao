#!/bin/bash
# Bump appversjonen alle steder den står, i én operasjon.
#
# Bruk:
#   tools/bump-versjon.sh v1.76.7          # gjør endringene
#   tools/bump-versjon.sh v1.76.7 --tørt   # vis bare hva som ville blitt endret
#
# Gjør dette (se «Versjonering» i CLAUDE.md for hvorfor hvert punkt finnes):
#   1. Den gamle versjonen (lest fra public/js/version.js) → ny i public/*.html|js|css,
#      utenom changelog.html, som er historikk. Dekker VERSION i version.js, de to
#      inline-konstantene i index.html og SERVICE_WORKER_URL i offline-db.js.
#   2. ALLE ?v=vX.Y.Z i public/*.html|js|css → ny versjon, også gamle rester som er
#      glemt i en tidligere bump (style.css sto på v1.59.4 i lang tid).
#   3. ?v=<gammel> i tests/unit/*.test.js → ny. Det er vi.mock()-stier som må speile
#      kildens imports; bommer de, blir mocken stille ubrukt. Andre versjoner i
#      testene er fikstur og røres ikke.
#   4. CACHE_NAME i public/sw.js +1, så installerte PWA-er henter ny kode.
#
# Committer ikke, og skriver ikke changelog — det gjør du selv etterpå.

set -euo pipefail

ROT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROT"

NY="${1:-}"
TORT=0
[ "${2:-}" = "--tørt" ] && TORT=1

if ! [[ "$NY" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "Bruk: tools/bump-versjon.sh vX.Y.Z [--tørt]" >&2
  exit 1
fi

GAMMEL="$(sed -nE "s/^export const VERSION = '(v[0-9]+\.[0-9]+\.[0-9]+)';.*/\1/p" public/js/version.js)"
if [ -z "$GAMMEL" ]; then
  echo "Fant ikke VERSION i public/js/version.js" >&2
  exit 1
fi
if [ "$GAMMEL" = "$NY" ]; then
  echo "Versjonen er allerede $NY" >&2
  exit 1
fi
# Ny versjon må være høyere enn den gamle (sort -V forstår versjonsnummer)
if [ "$(printf '%s\n%s\n' "${GAMMEL#v}" "${NY#v}" | sort -V | tail -1)" != "${NY#v}" ]; then
  echo "Ny versjon $NY er lavere enn dagens $GAMMEL" >&2
  exit 1
fi

GAMMEL_RE="${GAMMEL//./\\.}"

# Kildefilene i public/ som kan inneholde versjonen (ikke changelog, ikke .md)
kildefiler() {
  find public -type f \( -name '*.html' -o -name '*.js' -o -name '*.css' \) \
    ! -name 'changelog.html' -print0
}

# Filene som faktisk blir endret
ENDRES=$( {
  kildefiler | xargs -0 grep -lE "${GAMMEL_RE}|\?v=v[0-9]+\.[0-9]+\.[0-9]+" || true
  grep -lF "?v=${GAMMEL}" tests/unit/*.test.js 2>/dev/null || true
  echo public/sw.js
} | sort -u)

GAMMEL_CACHE="$(sed -nE "s/^const CACHE_NAME = 'enkel-ao-v([0-9]+)';.*/\1/p" public/sw.js)"
if [ -z "$GAMMEL_CACHE" ]; then
  echo "Fant ikke CACHE_NAME i public/sw.js" >&2
  exit 1
fi
NY_CACHE=$((GAMMEL_CACHE + 1))

echo "Versjon:    $GAMMEL → $NY"
echo "CACHE_NAME: enkel-ao-v$GAMMEL_CACHE → enkel-ao-v$NY_CACHE"
echo "Filer ($(echo "$ENDRES" | wc -l | tr -d ' ')):"
echo "$ENDRES" | sed 's/^/  /'

if [ "$TORT" = 1 ]; then
  echo "(tørt: ingenting er endret)"
  exit 0
fi

# 1 + 2: public/
kildefiler | xargs -0 perl -pi -e "s/\\?v=v\\d+\\.\\d+\\.\\d+/?v=${NY}/g; s/${GAMMEL_RE}(?![\\d.]*\\d)/${NY}/g"
# 3: vi.mock-stier i testene
for f in tests/unit/*.test.js; do
  grep -qF "?v=${GAMMEL}" "$f" && perl -pi -e "s/\\?v=${GAMMEL_RE}(?!\\d)/?v=${NY}/g" "$f"
done
# 4: CACHE_NAME
perl -pi -e "s/^const CACHE_NAME = 'enkel-ao-v${GAMMEL_CACHE}';/const CACHE_NAME = 'enkel-ao-v${NY_CACHE}';/" public/sw.js

# Kontroll: ingen gammel versjon igjen, og VERSION/CACHE_NAME står riktig
FEIL=0
REST=$(kildefiler | xargs -0 grep -nE "${GAMMEL_RE}([^0-9.]|$)" || true)
if [ -n "$REST" ]; then
  echo "❌ Gammel versjon står igjen:"; echo "$REST"; FEIL=1
fi
ANDRE=$(kildefiler | xargs -0 grep -noE "\?v=v[0-9]+\.[0-9]+\.[0-9]+" | grep -v "?v=${NY}$" || true)
if [ -n "$ANDRE" ]; then
  echo "❌ ?v= med annen versjon enn $NY:"; echo "$ANDRE"; FEIL=1
fi
grep -q "^export const VERSION = '${NY}';" public/js/version.js || { echo "❌ version.js ble ikke oppdatert"; FEIL=1; }
grep -q "^const CACHE_NAME = 'enkel-ao-v${NY_CACHE}';" public/sw.js || { echo "❌ CACHE_NAME ble ikke oppdatert"; FEIL=1; }
[ "$FEIL" = 0 ] || exit 1

echo "✅ Ferdig. Gjenstår: changelog (public/changelog.html) og eventuelt docs/, så npm test."
