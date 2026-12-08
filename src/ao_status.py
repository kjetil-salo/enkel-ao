"""Er Artsobservasjoner oppe? (2026-12-08)

Én lett GET mot AOs forside, mellomlagret for HELE serveren — uansett hvor mange
brukere som spør: høyst ett kall i minuttet mot AO når den er oppe, fire når den er nede.

Nede = 5xx eller ingen forbindelse. En 4xx er ikke «nede» (AO svarer, bare ikke på
det vi ba om). Brukes av det gule banneret i appen (ao-status.js).
"""

from __future__ import annotations

import os
import threading
import time

import httpx

STATUS_TTL = 60
# Nede: sjekk oftere, så banneret forsvinner raskt når AO er tilbake
STATUS_TTL_NEDE = 15
TIMEOUT = 6.0

_lock = threading.Lock()
_cache: dict = {'ts': 0.0, 'svar': None}


def _sjekk() -> dict:
    url = os.environ.get('AO_URL', 'https://www.artsobservasjoner.no').rstrip('/') + '/'
    try:
        r = httpx.get(url, timeout=TIMEOUT, follow_redirects=True,
                      headers={'User-Agent': 'Mozilla/5.0 (compatible; Fugleobservasjoner/1.0)'})
        return {'nede': r.status_code >= 500, 'status': r.status_code}
    except httpx.HTTPError as e:
        return {'nede': True, 'status': type(e).__name__}


def hent_status(naa: float | None = None) -> dict:
    naa = time.time() if naa is None else naa
    with _lock:
        ttl = STATUS_TTL_NEDE if (_cache['svar'] or {}).get('nede') else STATUS_TTL
        if _cache['svar'] is not None and naa - _cache['ts'] < ttl:
            return {**_cache['svar'], 'sjekket': _cache['ts']}
    svar = _sjekk()
    with _lock:
        _cache['ts'], _cache['svar'] = naa, svar
    return {**svar, 'sjekket': naa}
