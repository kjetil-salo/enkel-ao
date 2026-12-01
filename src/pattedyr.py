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
