#!/bin/bash
# Deploy enkel-ao STAGING til Raspberry Pi (aos.efugl.no)
#
# Egen mappe (~/enkel-ao-staging) og egen database, atskilt fra produksjon —
# samme mønster som dagens-funn-staging på Pi-en. Stedssøk bruker en egen
# SQLite-kopi i data/staging-locations.db, slik at staging ikke skriver til
# produksjonens shared-locations. Kopien klargjøres før første utrulling.
#
# Bruk:
#   ./deploy-staging-pi.sh             # kjører pytest + vitest først (standard)
#   ./deploy-staging-pi.sh --uten-test # hopper over testene, for raske runder på staging

set -e

SOURCE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SOURCE_DIR"

source "$SOURCE_DIR/deploy.env"
: "${PI_HOST:?Sett PI_HOST i deploy.env}"
: "${PI_STAGING_DIR:?Sett PI_STAGING_DIR i deploy.env}"
PI_DIR="$PI_STAGING_DIR"

KJOR_TESTER=1
for arg in "$@"; do
  case "$arg" in
    --uten-test) KJOR_TESTER=0 ;;
    *) echo "Ukjent valg: $arg (bruk --uten-test)"; exit 1 ;;
  esac
done

if [ "$KJOR_TESTER" = 1 ]; then
  echo "🧪 Kjører tester..."
  # .venv har pytest; systemets python3 har det ikke alltid
  PYTHON="python3"
  [ -x "$SOURCE_DIR/.venv/bin/python" ] && PYTHON="$SOURCE_DIR/.venv/bin/python"
  "$PYTHON" -m pytest --maxfail=3
  npm test
else
  echo "⚠️  Hopper over testene (--uten-test)"
fi

echo "📤 Synker filer til Pi (staging)..."
rsync -av --delete \
  --exclude '.git' \
  --exclude '.venv' \
  --exclude '__pycache__' \
  --exclude '*.pyc' \
  --exclude '.env' \
  --exclude '/deploy.env' \
  --exclude '.codex-tmp' \
  --exclude '.codex' \
  --exclude '.claude' \
  --exclude '.pytest_cache' \
  --exclude '.coverage' \
  --exclude '.DS_Store' \
  --exclude '*.log' \
  --exclude '/test-results' \
  --exclude 'node_modules' \
  --exclude 'tests' \
  --exclude 'tools' \
  --exclude 'docs' \
  --exclude 'fly.toml' \
  --exclude 'fly.staging.toml' \
  --exclude 'mock' \
  --exclude 'docker-compose.pi.yml' \
  --exclude '/data' \
  "$SOURCE_DIR/" \
  "$PI_HOST:$PI_DIR/"

echo "🏗️  Bygger og starter staging-container på Pi..."
ssh "$PI_HOST" "cd $PI_DIR && docker compose -f docker-compose.staging.yml up -d --build"

echo "✅ Staging (Pi) deploy ferdig: https://aos.efugl.no"
