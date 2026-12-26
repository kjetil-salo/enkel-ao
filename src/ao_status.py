"""Er Artsobservasjoner oppe? (2026-12-08)

Én lett GET mot AOs forside, mellomlagret for HELE serveren — uansett hvor mange
brukere som spør: høyst ett kall i minuttet mot AO når den er oppe, fire når den er nede.

Nede = 5xx, ingen forbindelse, eller at adressen ikke lenger gir AO 2 (`borte`: 404/410,
omdirigert til et annet nettsted, eller AO 3 på samme adresse). Andre 4xx er ikke «nede».
`varig` = nede i minst to sjekker på rad. Først da går appen over til AO 3 av seg selv, så
ett tregt svar ikke flytter alle brukerne. Brukes av ao-status.js og `kjent_nede()`.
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
# To feil teller som «på rad» når de er minst så langt, og høyst så langt, fra hverandre.
VARIG_MIN = 10
VARIG_MAKS = 600
_AO3_MERKE = '<title>Artsobservasjoner Mobil</title>'

_lock = threading.Lock()
_cache: dict = {'ts': 0.0, 'svar': None}


def _er_borte(r, url: str) -> bool:
    if r.status_code in (404, 410):
        return True
    ny = getattr(r, 'url', None)
    if ny is not None and httpx.URL(str(ny)).host != httpx.URL(url).host:
        return True
    return _AO3_MERKE in getattr(r, 'text', '')


def _sjekk() -> dict:
    url = os.environ.get('AO_URL', 'https://www.artsobservasjoner.no').rstrip('/') + '/'
    try:
        r = httpx.get(url, timeout=TIMEOUT, follow_redirects=True,
                      headers={'User-Agent': 'Mozilla/5.0 (compatible; Fugleobservasjoner/1.0)'})
        borte = _er_borte(r, url)
        return {'nede': borte or r.status_code >= 500, 'status': r.status_code, 'borte': borte}
    except httpx.HTTPError as e:
        return {'nede': True, 'status': type(e).__name__, 'borte': False}


def hent_status(naa: float | None = None) -> dict:
    naa = time.time() if naa is None else naa
    with _lock:
        ttl = STATUS_TTL_NEDE if (_cache['svar'] or {}).get('nede') else STATUS_TTL
        if _cache['svar'] is not None and naa - _cache['ts'] < ttl:
            return {**_cache['svar'], 'sjekket': _cache['ts']}
    svar = _sjekk()
    with _lock:
        forrige, siden = _cache['svar'] or {}, naa - _cache['ts']
        svar['varig'] = bool(svar['nede'] and forrige.get('nede') and siden <= VARIG_MAKS
                             and (siden >= VARIG_MIN or forrige.get('varig')))
        _cache['ts'], _cache['svar'] = naa, svar
    return {**svar, 'sjekket': naa}


def kjent_nede() -> bool:
    """Vet vi allerede at AO 2 er nede? Gjør aldri et nettverkskall.

    Brukes for å la være å vente på tidsavbrudd mot AO 2 når svaret er kjent.
    """
    with _lock:
        svar = _cache['svar'] or {}
        return bool(svar.get('varig')) and time.time() - _cache['ts'] < STATUS_TTL
