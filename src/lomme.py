"""
Tallene i «lommen»: to tall i Dynamic Island og på låseskjermen i iPhone-appen (Live Activity).

Alt innhold styres herfra, så en ny konkurranse ikke krever en ny app-versjon:
- **Tavler** (tabellen `lomme_tavle`): to navn, to tall, farger og undertekst. Settes med
  kommandoen under, for hånd eller fra en telle-jobb.
- **Egne tall** (`EGNE_TALL`): hva brukeren kan velge å se av sine egne funn. Regnes ut på
  telefonen og sendes aldri hit. Har tallet `sti` og `felt`, leser telefonen det fra et
  endepunkt vi har fra før. Slik kan nye tall legges til uten ny app-versjon.
- **Automatisk** (`AUTO`): brukeren lar serveren bestemme. Da vises tavla som er satt som
  `--standard`, ellers `STANDARD_EGNE`.

En Live Activity kan ikke hente noe selv i bakgrunnen. Når en tavle endres, sender vi derfor
de nye tallene til telefonene som følger den, via APNs. iOS stopper en Live Activity etter
åtte timer. Da startes den på nytt herfra (iOS 17.2 og nyere).

    docker compose -f docker-compose.pi.yml exec enkel-ao python3 -m src.lomme \\
        sett nyttaar --navn "Nyttårskryss" --venstre Bergen --hoyre Resten --slutter 2027-01-01T23:59 --standard
    … python3 -m src.lomme tall nyttaar 41 57 --undertekst "Oppdatert 12:10"
    … python3 -m src.lomme status
    … python3 -m src.lomme slett nyttaar
"""
import argparse
import json
import logging
import re
import sqlite3
import sys
import threading
import time
from datetime import datetime
from zoneinfo import ZoneInfo

from src import apns, sqlite_log

logger = logging.getLogger('fugleobs')

EGNE_TALL = [
    {'id': 'arter-dag', 'navn': 'Arter i dag', 'kort': 'Arter',
     'navnEn': 'Species today', 'kortEn': 'Spp', 'hva': 'arter', 'periode': 'dag'},
    {'id': 'funn-dag', 'navn': 'Funn i dag', 'kort': 'Funn',
     'navnEn': 'Records today', 'kortEn': 'Rec', 'hva': 'funn', 'periode': 'dag'},
    {'id': 'individer-dag', 'navn': 'Fugler i dag', 'kort': 'Fugl',
     'navnEn': 'Birds today', 'kortEn': 'Birds', 'hva': 'individer', 'periode': 'dag'},
    {'id': 'steder-dag', 'navn': 'Lokaliteter i dag', 'kort': 'Lok',
     'navnEn': 'Sites today', 'kortEn': 'Sites', 'hva': 'steder', 'periode': 'dag'},
    {'id': 'arter-aar', 'navn': 'Arter i år (AO)', 'kort': 'I år',
     'navnEn': 'Species this year (AO)', 'kortEn': 'Year', 'sti': '/api/ao-my-species-stats', 'felt': 'fuglerIAr'},
    {'id': 'arter-totalt', 'navn': 'Arter totalt (AO)', 'kort': 'Alle',
     'navnEn': 'Species in total (AO)', 'kortEn': 'All', 'sti': '/api/ao-my-species-stats', 'felt': 'fuglerTotalt'},
]
AUTO = 'auto'
STANDARD_EGNE = ['arter-dag', 'arter-aar']
# Det som gjelder til brukeren velger selv: 'av', 'auto', 'egne' eller en tavle
FORVALGT = 'av'

# Må være det samme som navnet på Swift-typen i enkel-ao-ios (LommeAttributes.swift)
ATTRIBUTT_TYPE = 'LommeAttributes'
# iOS avslutter etter åtte timer. Vi fornyer litt før.
FORNY_ETTER_SEK = 7.75 * 3600
MAKS_ABONNENTER = 5000

_ID = re.compile(r'[a-z0-9-]{1,40}')
_ENHET = re.compile(r'[0-9a-f]{32}')
_TOKEN = re.compile(r'[0-9a-f]{64,1000}')
_FARGE = re.compile(r'#[0-9a-fA-F]{6}')
_laas = threading.Lock()


def _connect():
    conn = sqlite_log._connect()
    conn.execute("""CREATE TABLE IF NOT EXISTS lomme_tavle (
        id TEXT PRIMARY KEY, navn TEXT NOT NULL, innhold TEXT NOT NULL,
        slutter_ts REAL, oppdatert_ts REAL NOT NULL, standard INTEGER NOT NULL DEFAULT 0)""")
    conn.execute("""CREATE TABLE IF NOT EXISTS lomme_abonnent (
        enhet TEXT PRIMARY KEY, tavle TEXT NOT NULL, start_token TEXT NOT NULL DEFAULT '',
        token TEXT NOT NULL DEFAULT '', startet_ts REAL NOT NULL DEFAULT 0,
        pause_til REAL NOT NULL DEFAULT 0, oppdatert_ts REAL NOT NULL)""")
    conn.execute('CREATE TABLE IF NOT EXISTS lomme_side (tavle TEXT PRIMARY KEY, grupper TEXT NOT NULL)')
    return conn


# ---------------------------------------------------------------------------
# Det appen leser
# ---------------------------------------------------------------------------

def hent_meny(naa=None):
    """Valgene i Innstillinger i appen. Tavler som er slutt, er ikke med."""
    naa = naa or time.time()
    with _connect() as conn:
        rader = conn.execute('SELECT * FROM lomme_tavle WHERE slutter_ts IS NULL OR slutter_ts > ? '
                             'ORDER BY oppdatert_ts DESC', (naa,)).fetchall()
    return {
        'tavler': [{'id': r['id'], 'navn': r['navn'], 'innhold': json.loads(r['innhold']),
                    'slutterTs': r['slutter_ts']} for r in rader],
        'standard': next((r['id'] for r in rader if r['standard']), None),
        'egne': EGNE_TALL,
        'standardEgne': STANDARD_EGNE,
        'forvalgt': FORVALGT,
    }


def hent_side(tavle):
    """Det `/tavle.html` viser når noen trykker på tallene. None når tavla ikke finnes.
    Er konkurransen over, vises sluttstillingen til tavla slettes."""
    if not isinstance(tavle, str) or not _ID.fullmatch(tavle):
        return None
    with _connect() as conn:
        t = conn.execute('SELECT * FROM lomme_tavle WHERE id = ?', (tavle,)).fetchone()
        side = conn.execute('SELECT grupper FROM lomme_side WHERE tavle = ?', (tavle,)).fetchone()
    if not t:
        return None
    return {'id': t['id'], 'navn': t['navn'], 'innhold': json.loads(t['innhold']), 'slutterTs': t['slutter_ts'],
            'oppdatertTs': t['oppdatert_ts'], 'grupper': json.loads(side['grupper']) if side else []}


def abonner(data):
    """
    Føre hva en telefon følger. `startToken` lar oss starte aktiviteten, `token` oppdaterer
    den som vises nå. De kommer hver for seg, så felt som mangler, beholdes.
    """
    enhet, tavle = data.get('enhet'), data.get('tavle')
    if not (isinstance(enhet, str) and _ENHET.fullmatch(enhet) and isinstance(tavle, str) and _ID.fullmatch(tavle)):
        return False
    nye = {}
    for felt in ('startToken', 'token'):
        verdi = data.get(felt)
        if verdi is None:
            continue
        if not isinstance(verdi, str) or not _TOKEN.fullmatch(verdi):
            return False
        nye[felt] = verdi
    naa = time.time()
    with _laas, _connect() as conn:
        if tavle != AUTO and not conn.execute('SELECT 1 FROM lomme_tavle WHERE id = ?', (tavle,)).fetchone():
            return False
        gammel = conn.execute('SELECT * FROM lomme_abonnent WHERE enhet = ?', (enhet,)).fetchone()
        if not gammel and conn.execute('SELECT COUNT(*) FROM lomme_abonnent').fetchone()[0] >= MAKS_ABONNENTER:
            return False
        token = nye.get('token', gammel['token'] if gammel else '')
        # Nytt token betyr ny aktivitet. Klokka for de åtte timene starter da.
        ny_aktivitet = 'token' in nye and (not gammel or gammel['token'] != token)
        conn.execute(
            'INSERT OR REPLACE INTO lomme_abonnent VALUES (?,?,?,?,?,?,?)',
            (enhet, tavle, nye.get('startToken', gammel['start_token'] if gammel else ''), token,
             naa if ny_aktivitet else (gammel['startet_ts'] if gammel else 0), 0, naa))
    return True


def avslutt(enhet):
    if isinstance(enhet, str):
        with _laas, _connect() as conn:
            conn.execute('DELETE FROM lomme_abonnent WHERE enhet = ?', (enhet,))


# ---------------------------------------------------------------------------
# Tavler
# ---------------------------------------------------------------------------

def _side(navn, kort=None, farge=None, ikon=None, tall='0'):
    if farge and not _FARGE.fullmatch(farge):
        raise ValueError(f'Ugyldig farge: {farge} (bruk #rrggbb)')
    side = {'navn': navn[:24], 'kort': (kort or navn[:3])[:5], 'tall': str(tall)[:7]}
    if farge:
        side['farge'] = farge
    if ikon:
        side['ikon'] = ikon[:4]
    return side


def sett_tavle(tavle, navn, venstre, hoyre, undertekst='', slutter_ts=None, standard=False, tittel=None,
               rader=(), grupper=()):
    """Lag eller endre en tavle. `venstre` og `hoyre` er argumenter til `_side`.

    `navn` står i menyen i appen, `tittel` (ellers navnet) øverst på låseskjermen.
    `rader` er inntil fire `{navn, tall, farge?, ikon?}`, vist i stedet for underteksten fra app 1.4.0.
    Eldre apper viser underteksten, så send den i tillegg.
    `grupper` er lister til tavlas egen side: `{navn, navnEn?, farge?, arter}`, der `arter` er norske navn."""
    if not _ID.fullmatch(tavle) or tavle in (AUTO, 'av', 'egne'):
        raise ValueError('ID kan bare ha a-z, 0-9 og bindestrek, og ikke være auto, av eller egne')
    innhold = {'tittel': (tittel or navn)[:40], 'venstre': _side(**venstre), 'hoyre': _side(**hoyre),
               'undertekst': undertekst[:80], 'utlopt': 'Avsluttet',
               # Siden et trykk åpner, fra app 1.4.0. Må finnes i www/ i appen.
               'lenke': f'/tavle.html?id={tavle}'}
    if rader:
        # Uten `kort`, som bare brukes i lommen
        innhold['rader'] = [{k: v for k, v in _side(**rad).items() if k != 'kort'} for rad in rader[:4]]
    with _laas, _connect() as conn:
        if standard:
            conn.execute('UPDATE lomme_tavle SET standard = 0')
        conn.execute('INSERT OR REPLACE INTO lomme_tavle VALUES (?,?,?,?,?,?)',
                     (tavle, navn[:40], json.dumps(innhold, ensure_ascii=False), slutter_ts, time.time(), int(standard)))
        conn.execute('INSERT OR REPLACE INTO lomme_side VALUES (?,?)',
                     (tavle, json.dumps(list(grupper), ensure_ascii=False)))
    return innhold


def sett_tall(tavle, venstre, hoyre, undertekst=None):
    """Nye tall på en tavle som finnes. True hvis noe ble endret."""
    with _laas, _connect() as conn:
        rad = conn.execute('SELECT innhold FROM lomme_tavle WHERE id = ?', (tavle,)).fetchone()
        if not rad:
            raise ValueError(f'Ukjent tavle: {tavle}')
        innhold = json.loads(rad['innhold'])
        innhold['venstre']['tall'], innhold['hoyre']['tall'] = str(venstre)[:7], str(hoyre)[:7]
        if undertekst is not None:
            innhold['undertekst'] = undertekst[:80]
        ny = json.dumps(innhold, ensure_ascii=False)
        conn.execute('UPDATE lomme_tavle SET innhold = ?, oppdatert_ts = ? WHERE id = ?', (ny, time.time(), tavle))
    return ny != rad['innhold']


def slett_tavle(tavle):
    with _laas, _connect() as conn:
        conn.execute('DELETE FROM lomme_tavle WHERE id = ?', (tavle,))
        conn.execute('DELETE FROM lomme_side WHERE tavle = ?', (tavle,))


# ---------------------------------------------------------------------------
# Utsending
# ---------------------------------------------------------------------------

def lag_payload(hendelse, tavle, innhold, slutter_ts=None, naa=None, fornyes=False):
    naa = int(naa or time.time())
    aps = {'timestamp': naa, 'event': hendelse, 'content-state': innhold}
    if hendelse == 'end':
        aps['dismissal-date'] = naa if fornyes else naa + 3600
    elif slutter_ts:
        aps['stale-date'] = int(slutter_ts)
    if hendelse == 'start':
        # Uten denne får vi aldri tokenet til den nye aktiviteten (iOS 18 og nyere)
        aps['input-push-token'] = 1
        aps['attributes-type'] = ATTRIBUTT_TYPE
        aps['attributes'] = {'kilde': tavle, 'startet': naa}
        # Påkrevd av Apple ved start. Uten `sound` er den lydløs.
        aps['alert'] = {'title': innhold['tittel'],
                        'body': f"{innhold['venstre']['navn']} {innhold['venstre']['tall']} – "
                                f"{innhold['hoyre']['tall']} {innhold['hoyre']['navn']}"}
    return {'aps': aps}


def _post(klient, o, token, payload):
    """(ok, ugyldig, grunn). Et token fra en Xcode-bygd app gjelder bare i sandkassen."""
    hoder = {
        'authorization': f'bearer {apns._gyldig_jwt(o)}',
        'apns-topic': f"{o['topic']}.push-type.liveactivity",
        'apns-push-type': 'liveactivity',
        'apns-priority': '10',
        'apns-expiration': str(int(time.time()) + 900),
    }
    data = json.dumps(payload, ensure_ascii=False).encode()
    for vert in (apns.VERTER['prod'], apns.VERTER['sandbox']):
        svar = klient.post(f'{vert}/3/device/{token}', headers=hoder, content=data)
        try:
            grunn = svar.json().get('reason', '') if svar.content else ''
        except ValueError:
            grunn = ''
        if not (svar.status_code == 400 and grunn == 'BadDeviceToken'):
            break
    ugyldig = svar.status_code == 410 or grunn == 'BadDeviceToken'
    return svar.status_code == 200, ugyldig, f'{svar.status_code} {grunn}'.strip()


def _neste_midnatt(naa):
    d = datetime.fromtimestamp(naa, ZoneInfo('Europe/Oslo'))
    return naa + 86400 - (d.hour * 3600 + d.minute * 60 + d.second)


def send_ut(tavle, slutt=False, post=None, naa=None):
    """Send tavla til alle som følger den. Returnerer antall per utfall."""
    naa = naa or time.time()
    antall = {'oppdatert': 0, 'startet': 0, 'avsluttet': 0, 'pauset': 0, 'feilet': 0}
    with _connect() as conn:
        t = conn.execute('SELECT * FROM lomme_tavle WHERE id = ?', (tavle,)).fetchone()
        abonnenter = conn.execute(
            'SELECT * FROM lomme_abonnent WHERE tavle = ? OR (tavle = ? AND ?)',
            (tavle, AUTO, bool(t and t['standard']))).fetchall()
    # En konkurranse som er over, tas ned selv om telle-jobben fortsatt går
    slutt = slutt or bool(t and t['slutter_ts'] and t['slutter_ts'] < naa)
    if not t or not abonnenter:
        return antall
    innhold = json.loads(t['innhold'])
    klient = None
    if post is None:
        o = apns.oppsett()
        if not o:
            logger.warning('[LOMME] APNs er ikke satt opp')
            antall['feilet'] = len(abonnenter)
            return antall
        import httpx
        klient = httpx.Client(http2=True, timeout=10)

        def post(token, payload):
            return _post(klient, o, token, payload)

    def sett(enhet, **felt):
        with _laas, _connect() as conn:
            conn.execute(f"UPDATE lomme_abonnent SET {', '.join(f'{k} = ?' for k in felt)} WHERE enhet = ?",
                         (*felt.values(), enhet))

    def send(token, hendelse, fornyes=False):
        try:
            return post(token, lag_payload(hendelse, tavle, innhold, t['slutter_ts'], naa, fornyes))
        except Exception as e:
            return False, False, type(e).__name__

    try:
        for a in abonnenter:
            token = a['token']
            if slutt:
                if token:
                    ok, _, _ = send(token, 'end')
                    antall['avsluttet' if ok else 'feilet'] += 1
                if a['tavle'] == AUTO:
                    sett(a['enhet'], token='', startet_ts=0, pause_til=0)
                else:
                    avslutt(a['enhet'])
                continue
            if a['pause_til'] > naa:
                antall['pauset'] += 1
                continue
            utlopt = naa - a['startet_ts'] > FORNY_ETTER_SEK
            if token and not (utlopt and a['start_token']):
                ok, ugyldig, grunn = send(token, 'update')
                if ok:
                    antall['oppdatert'] += 1
                    continue
                if not ugyldig:
                    antall['feilet'] += 1
                    logger.warning(f'[LOMME] Oppdatering feilet: {grunn}')
                    continue
                sett(a['enhet'], token='')
                if not utlopt:
                    # Borte før tiden: brukeren har sveipet den bort. La den være i dag.
                    sett(a['enhet'], pause_til=_neste_midnatt(naa))
                    antall['pauset'] += 1
                    continue
            if not a['start_token'] or not utlopt:
                # Kan ikke startes herfra, eller er nettopp startet og venter på nytt token
                continue
            if token:
                send(token, 'end', fornyes=True)
            ok, ugyldig, grunn = send(a['start_token'], 'start')
            if ok:
                sett(a['enhet'], token='', startet_ts=naa)
                antall['startet'] += 1
            else:
                antall['feilet'] += 1
                logger.warning(f'[LOMME] Start feilet: {grunn}')
                if ugyldig:
                    sett(a['enhet'], start_token='')
    finally:
        if klient:
            klient.close()
    return antall


# ---------------------------------------------------------------------------
# Kommandolinje
# ---------------------------------------------------------------------------

def _tid(tekst):
    d = datetime.fromisoformat(tekst)
    return (d if d.tzinfo else d.replace(tzinfo=ZoneInfo('Europe/Oslo'))).timestamp()


def main(argv=None):
    p = argparse.ArgumentParser(prog='python3 -m src.lomme', description='To tall i lommen i iPhone-appen')
    under = p.add_subparsers(dest='kommando', required=True)
    under.add_parser('status', help='Vis tavler og antall som følger dem')
    s = under.add_parser('sett', help='Lag eller endre en tavle. Nullstiller tallene')
    s.add_argument('id')
    s.add_argument('--navn', required=True)
    for side in ('venstre', 'hoyre'):
        s.add_argument(f'--{side}', required=True, help='Navnet på siden')
        s.add_argument(f'--{side}-kort', help='Inntil 5 tegn, vises i lommen')
        s.add_argument(f'--{side}-farge', help='#rrggbb')
        s.add_argument(f'--{side}-ikon', help='Emoji, vises i lommen i stedet for kortnavnet')
    s.add_argument('--undertekst', default='')
    s.add_argument('--slutter', type=_tid, help='F.eks. 2027-01-01T23:59 (norsk tid)')
    s.add_argument('--standard', action='store_true', help='Vises for alle som har valgt Automatisk')
    n = under.add_parser('tall', help='Nye tall. Sendes til telefonene')
    n.add_argument('id')
    n.add_argument('venstre')
    n.add_argument('hoyre')
    n.add_argument('--undertekst')
    d = under.add_parser('slett', help='Fjern tavla, også fra telefonene')
    d.add_argument('id')
    a = p.parse_args(argv)
    try:
        if a.kommando == 'status':
            with _connect() as conn:
                for r in conn.execute('SELECT t.*, (SELECT COUNT(*) FROM lomme_abonnent a WHERE a.tavle = t.id) '
                                      'AS antall FROM lomme_tavle t'):
                    i = json.loads(r['innhold'])
                    slutt = time.strftime(' til %d.%m %H:%M', time.localtime(r['slutter_ts'])) if r['slutter_ts'] else ''
                    print(f"{r['id']}: {i['venstre']['navn']} {i['venstre']['tall']} – {i['hoyre']['tall']} "
                          f"{i['hoyre']['navn']}{slutt}{' (standard)' if r['standard'] else ''}, {r['antall']} følger")
                print('Automatisk:', conn.execute('SELECT COUNT(*) FROM lomme_abonnent WHERE tavle = ?',
                                                  (AUTO,)).fetchone()[0], 'følger')
        elif a.kommando == 'sett':
            sett_tavle(a.id, a.navn,
                       {'navn': a.venstre, 'kort': a.venstre_kort, 'farge': a.venstre_farge, 'ikon': a.venstre_ikon},
                       {'navn': a.hoyre, 'kort': a.hoyre_kort, 'farge': a.hoyre_farge, 'ikon': a.hoyre_ikon},
                       a.undertekst, a.slutter, a.standard)
            print(send_ut(a.id))
        elif a.kommando == 'tall':
            sett_tall(a.id, a.venstre, a.hoyre, a.undertekst)
            # Også uten endring: da fornyes de som nærmer seg åtte timer
            print(send_ut(a.id))
        else:
            print(send_ut(a.id, slutt=True))
            slett_tavle(a.id)
    except ValueError as e:
        print(e, file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
