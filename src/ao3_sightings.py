"""
Hent brukerens egne publiserte funn fra AO 3, i samme svarformat som `ao_sightings.py`.

Verifisert mot ekte AO 3 25.12.2026 (`docs/ao2-ao3-modus.md`, «Tidligere sendt»):

    POST /core/SightingSearch/SearchAsList  → art, sted, tid, bilde og rapportør
    GET  /core/Sightings/{id}               → antall, aktivitet og kommentar

Bare lesing: SearchAsList er et søk, selv om det er en POST. Søket gir ikke antall og
aktivitet, så de hentes funn for funn, med tak på antall, samtidighet og tid.
"""

import logging
import time
from concurrent.futures import ThreadPoolExecutor
from functools import lru_cache

import httpx

from src.ao3_import import _AO3_HEADERS, _logg_inn, _lokal_tid, AO3, ao3_utilgjengelig
from src.ao_sightings import DEFAULT_DAYS, DEFAULT_LIMIT, FUGLER, MAX_DAYS, MAX_ROWS

logger = logging.getLogger('fugleobs')

_SIDE = 50
# Et enkeltfunn svarte på 0,1–0,2 s. Fire om gangen er hensynsfullt mot AO og gir
# 200 funn på rundt fem sekunder. Fristen gjelder når AO er treg.
_MAKS_DETALJER = 200
_SAMTIDIGE = 4
_DETALJ_FRIST_S = 12


def _tomt(**ekstra):
    return {'sightings': [], 'total': 0, 'truncated': False, 'via': 'ao3', **ekstra}


@lru_cache(maxsize=1)
def _aktivitetsnavn():
    svar = httpx.get(AO3 + '/lists/Lists/GetAllLists', params={'languageCode': 'nb'},
                     headers=_AO3_HEADERS, timeout=8).raise_for_status().json()
    fugl = next(r for r in svar['speciesGroupActivities'] if r['speciesGroupId'] == int(FUGLER))
    return {a['id']: a['resourceLabel'].strip()
            for kategori in fugl['activityCategories'] for a in kategori['activity']}


def _sok_side(klient, dager, side):
    # lastNumberOfDays må alltid være med: et søk uten tidsrom svarte ikke på 20 sekunder.
    # myReports og myObservations sammen gir unionen, altså alt brukeren er med på.
    svar = klient.post(AO3 + '/core/SightingSearch/SearchAsList', headers=_AO3_HEADERS, timeout=25, json={
        'searchParameters': {'speciesGroupId': int(FUGLER), 'lastNumberOfDays': dager,
                             'myReports': True, 'myObservations': True},
        'pagination': {'pageNumber': side, 'pageSize': _SIDE},
        'sortOrder': {'sortBy': 'StartDate', 'sortDescending': True},
    }).raise_for_status().json()
    return svar['sightings'], svar['totalCount']


def _hent_detaljer(klient, ider):
    """{id: detaljer} for dem som svarte innen fristen. En feil på ett funn velter ikke lista."""
    frist = time.monotonic() + _DETALJ_FRIST_S

    def hent(funn_id):
        if time.monotonic() > frist:
            return funn_id, None
        try:
            return funn_id, klient.get(f'{AO3}/core/Sightings/{funn_id}', headers=_AO3_HEADERS,
                                       timeout=8).raise_for_status().json()
        except (httpx.HTTPError, ValueError):
            return funn_id, None

    with ThreadPoolExecutor(max_workers=_SAMTIDIGE) as pool:
        return {i: d for i, d in pool.map(hent, ider) if isinstance(d, dict)}


def _normaliser(rad, bruker_id, detalj, aktiviteter):
    """Samme felt som `ao_sightings.normalize_row()`. Hviteliste, ikke videresending."""
    funn_id = rad['sightingId']
    rapportor = rad.get('reporter') or {}
    taxon = rad['taxon']
    sted = rad.get('site') or {}
    vitenskapelig = (taxon.get('scientificName') or {}).get('name') or ''
    fra, til = rad.get('startTime') or '', rad.get('endTime') or ''
    detalj = detalj or {}
    antall = detalj.get('quantity')
    return {
        'sightingId': funn_id,
        'taxonId': taxon.get('id'),
        'taxonName': (taxon.get('vernacularName') or {}).get('name') or vitenskapelig,
        'scientificName': vitenskapelig,
        'quantity': str(antall) if antall else '',
        'activity': aktiviteter.get(detalj.get('activityId'), ''),
        # Datoen er norsk midnatt som UTC: 17. nov. kl. 23 UTC er 18. nov.
        'date': _lokal_tid(rad['startDate']).date().isoformat(),
        'time': f'{fra}-{til}' if fra and til and fra != til else fra or til,
        'siteName': sted.get('name') or '',
        'siteId': sted.get('id'),
        'hasImage': rad.get('hasImages') is True,
        # AO 3 gir bare en statuskode, ikke teksten AO 2 viser. Bedre tomt enn gjettet.
        'validationStatus': '',
        'triggeredRules': '',
        'publicComment': detalj.get('comment') or '',
        'reporter': rapportor.get('name') or '',
        'isReporter': rapportor.get('id') == bruker_id,
        # Fjerning av seg selv finnes bare mot AO 2 (ao_coobserver.py).
        'canRemoveSelf': False,
        'url': f'{AO3}/sighting/{funn_id}',
    }


def fetch_my_sightings_ao3(epost, passord, days=DEFAULT_DAYS, limit=DEFAULT_LIMIT):
    """
    Som `ao_sightings.fetch_my_sightings()`, men fra AO 3. Passordet brukes bare til dette
    kallet og lagres ikke.

    `needsLogin` = AO 3 godtok ikke innloggingen. `degradert` = AO 3 svarte ikke som
    ventet, altså «vet ikke» og ikke «ingen funn». `utenDetaljer` = antall funn der
    antall og aktivitet ikke ble hentet.
    """
    days = max(1, min(int(days or DEFAULT_DAYS), MAX_DAYS))
    limit = max(1, min(int(limit or DEFAULT_LIMIT), MAX_ROWS))
    try:
        with httpx.Client(timeout=12, headers={'User-Agent': 'Enkel-AO (rapportering)'}) as klient:
            try:
                bruker_id = int(_logg_inn(klient, epost, passord)['user_id'])
            except (httpx.HTTPError, ValueError, KeyError, TypeError, AttributeError) as feil:
                if ao3_utilgjengelig(feil):
                    return _tomt(degradert=True)
                return _tomt(needsLogin=True)

            rader, total, lest, avbrutt = {}, 0, 0, False
            side = 1
            while len(rader) < limit:
                try:
                    treff, total = _sok_side(klient, days, side)
                except (httpx.HTTPError, ValueError, KeyError, TypeError):
                    if side == 1:
                        raise
                    avbrutt = True  # behold det vi har, og si fra at lista er ufullstendig
                    break
                lest += len(treff)
                for rad in treff:
                    if rad['taxon'].get('speciesGroupId') == int(FUGLER):
                        rader.setdefault(rad['sightingId'], rad)
                if len(treff) < _SIDE:
                    break
                side += 1

            valgte = list(rader.values())[:limit]
            # Nyeste først også innenfor dagen, så detaljtaket rammer de eldste.
            valgte.sort(key=lambda r: (r['startDate'], r.get('startTime') or ''), reverse=True)
            detaljer = _hent_detaljer(klient, [r['sightingId'] for r in valgte[:_MAKS_DETALJER]])
            try:
                aktiviteter = _aktivitetsnavn() if detaljer else {}
            except (httpx.HTTPError, ValueError, KeyError, TypeError, StopIteration):
                aktiviteter = {}
            return {
                'sightings': [_normaliser(r, bruker_id, detaljer.get(r['sightingId']), aktiviteter)
                              for r in valgte],
                'total': total,
                'truncated': avbrutt or len(rader) > limit or lest < total,
                'utenDetaljer': len(valgte) - len(detaljer),
                'via': 'ao3',
            }
    except Exception as feil:
        logger.warning('[AO3-FUNN] Kunne ikke hente egne funn: %s', type(feil).__name__)
        return _tomt(degradert=True)
