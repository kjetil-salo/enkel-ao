"""AOs eget navn på underarter.

AO-importen kjenner bare navnet fra sitt eget artsfelt. «mørkbuket ringgås» avvises
(«Angitt art ugyldig»), fordi AO kaller den «ringgås, underarten bernicla». Navnet slås opp
her, på serveren, så det også gjelder eldre appversjoner og funn som alt ligger i en liste.
Se docs/underarter-ao-navn.md.
"""
import json
from functools import lru_cache
from pathlib import Path

ARTSFIL = Path(__file__).resolve().parent.parent / 'public' / 'data' / 'norske_arter.json'


@lru_cache(maxsize=1)
def _underarter():
    paa_id, paa_navn = {}, {}
    for art in json.loads(ARTSFIL.read_text(encoding='utf-8')):
        for sub in art.get('subspecies') or []:
            paa_id[str(sub['taxonId'])] = sub['aoNavn']
            paa_navn[sub['norwegian'].casefold()] = sub['aoNavn']
    return paa_id, paa_navn


def ao_artsnavn(species):
    """Navnet AO godtar for arten i et funn (objekt med taxonName/taxonId, eller ren tekst)."""
    er_objekt = isinstance(species, dict)
    navn = str((species.get('taxonName') if er_objekt else species) or '')
    paa_id, paa_navn = _underarter()
    takson = str(species.get('taxonId') or '') if er_objekt else ''
    return paa_id.get(takson) or paa_navn.get(navn.strip().casefold()) or navn
