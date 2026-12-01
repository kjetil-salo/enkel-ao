"""
Pattedyr (MVP): det lille som skiller en pattedyrimport fra en fugleimport hos AO.

Pattedyr er bevisst holdt utenfor hovedappen. De har sin egen side
(`public/pattedyr.html`) og egne ruter (`/api/pattedyr/...`). Hovedappen vet ikke
at de finnes. Utgangspunktet var Espens PR #15, se docs/pattedyr-mvp.md.

AOs importmal for pattedyr (artsgruppe 11) har ikke kolonnen «Superlokalitet»,
men har «Enhet» etter Antall og «Metode» etter Aktivitet. Alt annet er likt
fugleformatet. CSV-en bygges derfor fra `observations_to_csv` og flyttes om på
etterpå, i stedet for å kopiere formateringen av dato, tid, kommentarer og
importmarkør. Fuglekoden røres ikke.
"""

import logging

from src.ao_import import observations_to_csv

logger = logging.getLogger('fugleobs')

PATTEDYR_GRUPPE_ID = '11'

_SUPERLOKALITET = 2   # indeks i fuglemalen
_ANTALL = 10          # indeks i fuglemalen, før Superlokalitet fjernes
_AKTIVITET = 13       # indeks i fuglemalen, før Superlokalitet fjernes


def pattedyr_csv(observations):
    """Bygg AO-import-CSV i pattedyrformatet (artsgruppe 11)."""
    fugl = observations_to_csv(observations).split('\r\n')
    linjer = []
    for nr, linje in enumerate(fugl):
        kolonner = linje.split('\t')
        if nr == 0:
            enhet, metode = 'Enhet', 'Metode'
        else:
            obs = observations[nr - 1]
            enhet, metode = obs.get('unit') or '', obs.get('discoveryMethod') or ''
        # Sett inn bakfra, så indeksene foran ikke forskyves underveis
        kolonner.insert(_AKTIVITET + 1, metode)
        kolonner.insert(_ANTALL + 1, enhet)
        del kolonner[_SUPERLOKALITET]
        linjer.append('\t'.join(kolonner))
    return '\r\n'.join(linjer)


PATTEDYR_MAKS_PER_SENDING = 100

_TEKSTFELT = ('unit', 'activity', 'discoveryMethod', 'comment', 'privateComment')


def pattedyr_obs(obs):
    """Plukk ut feltene pattedyrsiden har, eller None hvis funnet ikke kan sendes.

    Lokaliteten må være en ID (brukerens egen private lokalitet). Et navn alene
    ville latt AO gjette, og AO tillater uansett ikke pattedyr på felles lokaliteter.
    """
    if not isinstance(obs, dict):
        raise TypeError('Funn må være et objekt')
    art = obs.get('species')
    navn = (art.get('taxonName') or '').strip() if isinstance(art, dict) else ''
    sted = str(obs.get('placeId') or '').strip()
    tid = obs.get('timestamp')
    if not navn or not sted.isdigit() or not isinstance(tid, str) or not tid:
        return None
    antall = obs.get('count')
    if antall is not None:
        antall = int(antall)
        if antall < 1:
            return None
    renset = {
        'species': {'taxonName': navn, 'taxonId': art.get('taxonId')},
        'placeId': int(sted),
        'timestamp': tid,
        'count': antall,
    }
    if isinstance(obs.get('tilKlokkeslett'), str) and obs['tilKlokkeslett']:
        renset['tilKlokkeslett'] = obs['tilKlokkeslett']
    for felt in _TEKSTFELT:
        verdi = obs.get(felt)
        if isinstance(verdi, str) and verdi.strip():
            renset[felt] = verdi.strip()[:1000]
    return renset


# --- Former (polygon og radius) for egne lokaliteter på pattedyrkartet ----------------
#
# Lista over egne private lokaliteter (`/api/ao-private-sites`) har bare punkt og
# nøyaktighet. Polygonet finnes i AO3 `ByBoundingBox`, som har med alle lokaliteter i
# utsnittet, også private, uten innlogging. Fuglekartet leser de samme feltene
# (`isPolygon`, `polygonCoordinates`, `accuracy`, se renderSites() i map.js).

_MAKS_BOKS_GRADER = 0.5   # vern mot å be AO om halve landet i ett kall
_MAKS_IDER = 200


def former_fra_rader(rader, ider):
    """ByBoundingBox-rader → {id: {polygon: [[lat, lon], ...] | None, radius: m | None}}."""
    ut = {}
    for r in rader:
        if not isinstance(r, dict):
            continue
        try:
            sid = int(r.get('id'))
        except (TypeError, ValueError):
            continue
        if sid not in ider:
            continue
        polygon = None
        koordinater = r.get('polygonCoordinates')
        if r.get('isPolygon') and isinstance(koordinater, list) and len(koordinater) >= 3:
            try:
                polygon = [[round(float(p[1]), 6), round(float(p[0]), 6)] for p in koordinater]
            except (TypeError, ValueError, IndexError):
                polygon = None
        try:
            radius = float(r.get('accuracy')) if r.get('accuracy') is not None else None
        except (TypeError, ValueError):
            radius = None
        ut[sid] = {'polygon': polygon, 'radius': radius if radius and radius > 0 else None}
    return ut


def _rader_med_deling(boks, ao_base_url, dybde=0):
    """ByBoundingBox, men delt i fire når AO3 svarer 400 (utsnittet er for stort for AO3).

    Målt 01.12.2026: 0,58 × 0,10 grader ved Bergen ga «400 Bad Request».
    """
    import httpx
    from src.api_handlers import _fetch_public_sites
    try:
        return _fetch_public_sites(boks, ao_base_url)
    except httpx.HTTPStatusError as e:
        if e.response.status_code != 400 or dybde >= 3:
            raise
    mx, my = (boks['min_x'] + boks['max_x']) / 2, (boks['min_y'] + boks['max_y']) / 2
    rader = []
    for b in ({'min_x': boks['min_x'], 'max_x': mx, 'min_y': boks['min_y'], 'max_y': my},
              {'min_x': mx, 'max_x': boks['max_x'], 'min_y': boks['min_y'], 'max_y': my},
              {'min_x': boks['min_x'], 'max_x': mx, 'min_y': my, 'max_y': boks['max_y']},
              {'min_x': mx, 'max_x': boks['max_x'], 'min_y': my, 'max_y': boks['max_y']}):
        rader.extend(_rader_med_deling(b, ao_base_url, dybde + 1))
    return rader


def hent_former(nord, sor, ost, vest, ider, ao_base_url):
    """Former for de oppgitte lokalitets-ID-ene i utsnittet. AO-feil gir tomt svar."""

    nord, sor, ost, vest = (float(v) for v in (nord, sor, ost, vest))
    ider = {int(i) for i in ider if str(i).strip().isdigit()}
    if (not ider or len(ider) > _MAKS_IDER or nord <= sor or ost <= vest
            or nord - sor > _MAKS_BOKS_GRADER or ost - vest > _MAKS_BOKS_GRADER * 2):
        return {}
    try:
        rader = _rader_med_deling({'min_x': vest, 'max_x': ost, 'min_y': sor, 'max_y': nord}, ao_base_url)
        return former_fra_rader(rader, ider)
    except Exception as e:
        logger.warning(f'[PATTEDYR] Henting av former feilet: {e}')
        return {}
