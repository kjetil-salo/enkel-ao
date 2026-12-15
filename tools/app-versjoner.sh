#!/usr/bin/env bash
# Viser hvilke versjoner av iPhone-appen som har kalt prod-serveren (tabellen appversjon).
# En versjon som ikke er sett på 30 dager regnes som død. Se ios-kontrakt.md.
#   tools/app-versjoner.sh            # prod
#   tools/app-versjoner.sh --staging  # Pi-staging
set -euo pipefail
cd "$(dirname "$0")/.."
source deploy.env
DIR="$PI_DIR"; COMPOSE=docker-compose.pi.yml; TJENESTE=enkel-ao
if [ "${1:-}" = "--staging" ]; then DIR="$PI_STAGING_DIR"; COMPOSE=docker-compose.staging.yml; TJENESTE=enkel-ao-staging; fi
ssh "$PI_HOST" "cd $DIR && docker compose -f $COMPOSE exec -T $TJENESTE python -c '
import time
from src.app_versjon import hent_alle
for r in hent_alle():
    dager = (time.time() - r[\"sist\"]) / 86400
    print(f\"{r[\"app\"]:40} sist {time.strftime(\"%Y-%m-%d %H:%M\", time.localtime(r[\"sist\"]))}  ({dager:.0f} d)  {r[\"antall\"]} kall\")
'"
