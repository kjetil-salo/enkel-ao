"""Versjonssperre og bruksregister for iPhone-appen (../enkel-ao-ios).

iPhone-appen har web-koden frosset inne i seg fra den dagen den ble sluppet, og
kaller API-et slik det så ut da. Appen sender «X-App: enkel-ao-ios/1.0.0 (202612151430)»
på alle API-kall. Her føres hvilke versjoner som fortsatt er i bruk (tabellen
`appversjon` i stats.db), og `/api/app-status` forteller appen hvilken versjon som
minst kreves. Se ios-kontrakt.md.
"""
import logging
import re
import sqlite3
import threading
import time

from src import sqlite_log

logger = logging.getLogger('fugleobs')

# Eldre app-versjoner enn dette får skjermen «Oppdater Enkel-AO». Hev bare når en
# endring krever det, og bare forbi versjoner som ikke er sett på 30 dager.
IOS_MIN_VERSJON = '1.0.0'
# Lenke til appen i App Store. Tom til appen er sluppet.
IOS_APP_STORE_URL = 'https://apps.apple.com/no/app/id6848593302'

_GYLDIG = re.compile(r'enkel-ao-ios/\d{1,4}(\.\d{1,4}){1,2} \(\d{1,14}\)')

# Appen sender headeren på hvert API-kall, også ved panorering på kartet. Tellingen
# samles i minnet og skrives høyst én gang per FLUSH_SEK per versjon.
FLUSH_SEK = 300
_lock = threading.Lock()
_ventende = {}   # app -> antall kall ikke skrevet ennå
_sist_skrevet = {}  # app -> tidspunkt for siste skriving


def app_status() -> dict:
    """Svaret på GET /api/app-status. Formen endres aldri: alle app-versjoner leser den."""
    return {'minVersjon': IOS_MIN_VERSJON, 'oppdaterUrl': IOS_APP_STORE_URL}


def _sikre_tabell(conn):
    conn.execute(
        """CREATE TABLE IF NOT EXISTS appversjon (
               app TEXT PRIMARY KEY,
               forst INTEGER NOT NULL,
               sist INTEGER NOT NULL,
               antall INTEGER NOT NULL
           )"""
    )


def merk(header, naa=None) -> bool:
    """Før X-App-headeren i registeret. Ukjent form ignoreres. Feiler aldri utad."""
    if not header or len(header) > 60 or not _GYLDIG.fullmatch(header):
        return False
    naa = int(naa if naa is not None else time.time())
    with _lock:
        _ventende[header] = _ventende.get(header, 0) + 1
        if naa - _sist_skrevet.get(header, 0) < FLUSH_SEK:
            return True
        antall = _ventende.pop(header)
        _sist_skrevet[header] = naa
    try:
        with sqlite_log._lock:
            with sqlite_log._connect() as conn:
                _sikre_tabell(conn)
                conn.execute(
                    """INSERT INTO appversjon (app, forst, sist, antall) VALUES (?, ?, ?, ?)
                       ON CONFLICT(app) DO UPDATE SET sist = excluded.sist,
                                                      antall = antall + excluded.antall""",
                    (header, naa, naa, antall),
                )
    except sqlite3.Error as e:
        logger.warning(f'[appversjon] kunne ikke føre {header}: {e}')
    return True


def hent_alle() -> list:
    """Alle registrerte app-versjoner, sist sett først."""
    with sqlite_log._connect() as conn:
        _sikre_tabell(conn)
        rader = conn.execute(
            'SELECT app, forst, sist, antall FROM appversjon ORDER BY sist DESC').fetchall()
    return [{'app': a, 'forst': f, 'sist': s, 'antall': n} for a, f, s, n in rader]
