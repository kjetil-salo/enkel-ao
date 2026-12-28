"""
Stillingen i nyttårskrysset i Hordaland, til tavla i lommen (`src/lomme.py`).

Kjøres fra cron hvert 10. minutt: `python3 -m src.nyttaarskryss`. Gjør ingenting utenom
konkurransen og om natta. Teller arter per lag direkte i AO 3, som er åpent uten innlogging.

Hele helgen er rundt 3000 funn, altså 30 sider. Derfor spørres det bare etter arter laget
ikke har fått ennå, og lista krymper for hver side. Det ga samme svar som full telling for
2025/26 (99–89) med 3 kall per område. Resten av Hordaland telles i tre delområder, og laget
får unionen av dem: en art som er sett i to av dem, teller én gang. Hver runde teller fra bunnen, så et funn som slettes
eller rettes hos AO, faller ut av seg selv.
"""

import argparse
import json
import sys
import time
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

import httpx

from src import lomme
from src.ao3_import import _AO3_HEADERS, AO3

OSLO = ZoneInfo('Europe/Oslo')
TAVLE = 'nyttaarskryss'
NAVN = 'Nyttårskryss i Hordaland'
START, SLUTT = date(2026, 12, 31), date(2027, 1, 2)
STILLE_TIL_KL = 6

# AOs område-ID for kommunene. Kommunen funnet er gjort i, avgjør laget.
MIDTHORDLAND = [94244, 94241, 94227, 95058, 94239, 94250]  # Askøy, Austevoll, Bergen, Bjørnafjorden, Samnanger, Øygarden
# Navnene står på låseskjermen. Alle tre med tall må få plass på én linje der.
RESTEN = {
    'Nordhordland': [95059, 94258, 94252, 94253, 94247, 94248, 94246],  # Alver, Austrheim, Fedje, Masfjorden, Modalen, Osterøy, Vaksdal
    'Voss/Hardanger': [94232, 94236, 94217, 94233, 94235],              # Eidfjord, Kvam, Ullensvang, Ulvik, Voss
    'Sunnhordland': [94231, 94229, 94211, 94213, 94210, 94230, 94212],  # Bømlo, Etne, Fitjar, Kvinnherad, Stord, Sveio, Tysnes
}
MIDT_FARGE, REST_FARGE = '#ff5a5f', '#5ab0ff'

_ARTSLISTE = Path(__file__).resolve().parent.parent / 'public' / 'data' / 'norske_arter.json'
_SIDE = 100  # AO 3 gir aldri flere per side
_MAKS_KALL = 30
_FUGLER = 8


def _art(latin):
    """Underarter teller som arten: «Corvus corone corone» → «Corvus corone»."""
    return ' '.join((latin or '').split()[:2])


def _alle_arter():
    """{latinsk artsnavn: [takson-ID]}. Familier og «ub.» er ikke arter og teller ikke."""
    arter = {}
    for a in json.loads(_ARTSLISTE.read_text(encoding='utf-8')):
        if not a.get('erGruppe') and isinstance(a.get('taxonId'), int):
            arter.setdefault(_art(a['latinName']), []).append(a['taxonId'])
    return arter


def _midnatt(dag):
    return datetime(dag.year, dag.month, dag.day, tzinfo=OSLO).astimezone(timezone.utc).strftime('%Y-%m-%dT%H:%M:%S.000Z')


def finn_arter(klient, omrader, fra, til, pause=0.5):
    """Fugleartene i områdene, som latinske navn. Kaster ved feil, så et halvt svar aldri blir et tall."""
    igjen = _alle_arter()
    sett, side = set(), 1
    for _ in range(_MAKS_KALL):
        sok = {'speciesGroupId': _FUGLER, 'areaIds': omrader, 'fromDate': _midnatt(fra), 'toDate': _midnatt(til)}
        if sett:
            sok.update(taxonIds=[i for ider in igjen.values() for i in ider], includeChildTaxon=True)
        svar = klient.post(AO3 + '/core/SightingSearch/SearchAsList', headers=_AO3_HEADERS, timeout=45, json={
            'searchParameters': sok,
            'pagination': {'pageNumber': side, 'pageSize': _SIDE},
            'sortOrder': {'sortBy': 'StartDate', 'sortDescending': True},
        }).raise_for_status().json()
        nye = {_art(r['taxon']['scientificName']['name']) for r in svar['sightings']
               if r.get('taxon') and not r.get('unsureDetermination') and not r.get('unspontaneous')} & igjen.keys()
        for art in nye:
            del igjen[art]
        sett |= nye
        if side * _SIDE >= svar['totalCount']:
            return sett
        side = 1 if nye else side + 1
        time.sleep(pause)
    raise RuntimeError(f'Ikke ferdig etter {_MAKS_KALL} kall')


def finn_lagene(klient, fra, til):
    """(artene i Midthordland, artene i resten, {delområde: artene})."""
    midt = finn_arter(klient, MIDTHORDLAND, fra, til)
    deler = {navn: finn_arter(klient, ider, fra, til) for navn, ider in RESTEN.items()}
    return midt, set().union(*deler.values()), deler


def _grupper(midt, rest):
    """Artslistene på tavlas side. Det bare ett lag har, står først: det er det de andre mangler."""
    navn = {}
    for a in json.loads(_ARTSLISTE.read_text(encoding='utf-8')):
        if not a.get('erGruppe'):
            navn.setdefault(_art(a['latinName']), a['nameNob'])

    def gruppe(tittel, tittel_en, arter, farge=None):
        ut = {'navn': tittel, 'navnEn': tittel_en, 'arter': sorted(navn[a] for a in arter)}
        return {**ut, 'farge': farge} if farge else ut
    return [gruppe('Bare Midthordland', 'Midthordland only', midt - rest, MIDT_FARGE),
            gruppe('Bare resten av Hordaland', 'Rest of Hordaland only', rest - midt, REST_FARGE),
            gruppe('Begge lag', 'Both teams', midt & rest)]


def _forrige():
    for t in lomme.hent_meny()['tavler']:
        if t['id'] == TAVLE:
            return int(t['innhold']['venstre']['tall']) + int(t['innhold']['hoyre']['tall'])
    return 0


def kjor(klient, naa=None, start=START, slutt=SLUTT, navn=NAVN):
    """Tell, oppdater tavla og send den ut. None når det ikke er noe å gjøre."""
    naa = naa or datetime.now(OSLO)
    # Funn føres gjerne sent siste kveld, så tavla står til midt på dagen etter
    ned = datetime(slutt.year, slutt.month, slutt.day, 12, tzinfo=OSLO) + timedelta(days=1)
    if naa.date() < start or naa.hour < STILLE_TIL_KL or naa > ned:
        # Etterpå tar en siste utsending tavla ned hos dem som fortsatt har den
        return lomme.send_ut(TAVLE, naa=naa.timestamp()) if naa > ned else None
    midt_arter, rest_arter, del_arter = finn_lagene(klient, start, slutt)
    midt, rest, deler = len(midt_arter), len(rest_arter), {navn: len(arter) for navn, arter in del_arter.items()}
    if midt + rest == 0 and _forrige():
        raise RuntimeError('AO svarte uten funn, beholder forrige stilling')
    lomme.sett_tavle(
        TAVLE, navn,
        {'navn': 'Midthordland', 'kort': 'Midt', 'farge': MIDT_FARGE, 'tall': midt},
        {'navn': 'Resten av Hordaland', 'kort': 'Rest', 'farge': REST_FARGE, 'tall': rest},
        undertekst=' · '.join(f'{d} {n}' for d, n in deler.items()),
        rader=[{'navn': d, 'tall': n, 'farge': REST_FARGE} for d, n in deler.items()],
        tittel=f'{navn} · kl. {naa:%H.%M}', slutter_ts=ned.timestamp(), standard=True,
        grupper=_grupper(midt_arter, rest_arter))
    return {'stilling': (midt, rest), **deler, **lomme.send_ut(TAVLE, naa=naa.timestamp())}


def main(argv=None):
    p = argparse.ArgumentParser(prog='python3 -m src.nyttaarskryss', description='Stillingen i nyttårskrysset til lommen')
    p.add_argument('--vis', nargs=2, type=date.fromisoformat, metavar=('FRA', 'TIL'),
                   help='Bare tell og skriv ut for en periode, uten å endre eller sende noe')
    p.add_argument('--prov', nargs=2, type=date.fromisoformat, metavar=('FRA', 'TIL'),
                   help='Generalprøve: kjør som vanlig, men med disse datoene og «Test» i tittelen')
    a = p.parse_args(argv)
    try:
        with httpx.Client(headers={'User-Agent': 'Enkel-AO (https://ao.efugl.no)'}) as klient:
            if a.vis:
                midt, rest, deler = finn_lagene(klient, *a.vis)
                print(len(midt), len(rest), {navn: len(arter) for navn, arter in deler.items()})
            else:
                ut = kjor(klient, None, *a.prov, 'Test: Nyttårskryss') if a.prov else kjor(klient)
                if ut:
                    print(f'{datetime.now(OSLO):%d.%m %H:%M}', ut)
    except (httpx.HTTPError, ValueError, KeyError, RuntimeError) as e:
        print(f'{datetime.now(OSLO):%d.%m %H:%M} Feil: {type(e).__name__}: {e}', file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
