"""
Meldingsvakt: push-varsel når det kommer nye meldinger eller varsler hos
Artsobservasjoner. BETA — se docs/push-ao-meldinger-design.md.

AO sender ingen varsler selv. Vakten spør derfor AOs telle-kall
(`/Notification/NewNotifications`) jevnlig på vegne av hver bruker som har slått
det på, og sender et push når tallet øker.

**Grunnregel: vanlig bruk av Enkel-AO skal ikke merke noe til vakten.**
- Vakten har sin EGEN AO-sesjon per bruker, laget ved en egen innlogging i det
  brukeren slår funksjonen på. Den deler verken cookie, logintoken eller cache
  med appen, og passordet lagres ikke. Målt 25.11.2026: en ekstra
  innlogging og vaktens token-rotasjon påvirker ikke enhetens sesjon.
- Telle-kallet sendes med KUN `.ASPXAUTHNO`, aldri `logintoken`. Med en utløpt
  cookie ville logintokenet ellers blitt brent (korreksjon 5 i
  docs/ao-token-autentisering.md).
- Passordet lagres aldri her og brukes aldri uten at brukeren er til stede. Dør
  sesjonen og vaktens eget logintoken ikke kan gjenopplive den, settes vakten på
  pause og brukeren får ETT varsel om å slå den på igjen.

**Når det sjekkes.** En runde hvert 10. minutt kl. 06–23 (norsk tid), ingen om
natta (besluttet av Kjetil 26.11.2026). Hver bruker har et fast spor
(`sha256(brukernavn) % 3`) og sjekkes bare i hver tredje runde: to ganger i
timen. Sesjonen dør over natta (målt: død etter 4 t urørt), så første sjekk
etter 06 gjenoppliver den med vaktens eget logintoken, én gang per bruker per
døgn. Det som kom om natta, varsles da, siden grunnlinjen er fra kvelden før.

**«Død sesjon» og «AO hikker» skilles.** 302 til `/LogOn` eller 401 er død
sesjon og gir revival. Alt annet (5xx, tidsavbrudd, rart innhold) er «vet ikke»:
ingenting endres, og ingen revival. Ellers ville hver driftsforstyrrelse hos AO
brent et token.

**AO 3** (fra v1.83.0): en vakt slått på i AO3-modus har AO3-cookier i `ao3_cookies` og spør
`/core/Inbox/UnreadCount`. Økta varer i 30 dager (målt 26.12.2026) og har ikke noe logintoken.
Når den er ute, settes vakten på pause med ett varsel, som for AO 2. En AO2-vakt som ikke har
fått svar på to døgn, settes også på pause, så varslene ikke slutter i det stille når AO 2 skrus av.

Startes bare med `AO_MELDINGSVAKT=1`, slik at lokal utvikling ikke spør AO.
"""
import hashlib
import json
import logging
import os
import random
import sqlite3
import threading
import time
from datetime import datetime
from zoneinfo import ZoneInfo

import httpx

from src import push_varsel

logger = logging.getLogger('fugleobs')

DB_PATH = os.environ.get('DB_PATH', '/data/stats.db')
AKTIV = os.environ.get('AO_MELDINGSVAKT') == '1'

EMNE = 'ao-meldinger'
OSLO = ZoneInfo('Europe/Oslo')

RUNDE_SEK = 600          # en runde hvert 10. minutt
ANTALL_SPOR = 3          # hver bruker sjekkes i hver tredje runde = 2 ganger i timen

# Testmodus, KUN for staging: AO_MELDINGSVAKT_TEST_MIN=8 gir én runde hvert 8. minutt
# der alle sjekkes. Settes aldri i prod — der gjelder trafikkavtalen over (2/time).
_TEST_MIN = int(os.environ.get('AO_MELDINGSVAKT_TEST_MIN') or 0)
if _TEST_MIN > 0:
    RUNDE_SEK = _TEST_MIN * 60
    ANTALL_SPOR = 1
SPREDNING_SEK = 300      # kallene i en runde spres over de første 5 minuttene
PUSH_FRA_TIME = 6
PUSH_TIL_TIME = 23

# Et varsel om en melding er utdatert etter noen timer. Haster litt mer enn en nyhet.
PUSH_TTL_SEK = 6 * 3600
PUSH_URGENCY = 'normal'

# Uten ett eneste svar så lenge er AO 2 borte, ikke bare treg.
STILLE_MAKS_SEK = 48 * 3600

TELLE_URL = 'https://www.artsobservasjoner.no/Notification/NewNotifications'
_HEADERS = {
    'User-Agent': 'Mozilla/5.0 (compatible; Fugleobservasjoner/1.0)',
    # AO svarer 400 på telle-kallet uten JSON Content-Type, også på GET
    'Content-Type': 'application/json; charset=UTF-8',
    'X-Requested-With': 'XMLHttpRequest',
    'Accept': '*/*',
}

_laas = threading.Lock()


def _connect():
    os.makedirs(os.path.dirname(DB_PATH) or '.', exist_ok=True)
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    return conn


def init_db():
    with _connect() as conn:
        conn.execute("""
            CREATE TABLE IF NOT EXISTS ao_meldingsvakt (
                ao_brukernavn   TEXT PRIMARY KEY,
                user_id         TEXT,
                auth_cookie     TEXT NOT NULL,
                login_token     TEXT NOT NULL,
                sist_meldinger  INTEGER,
                sist_varsler    INTEGER,
                sist_sjekket_ts REAL,
                pause_grunn     TEXT,
                pause_varslet   INTEGER NOT NULL DEFAULT 0,
                opprettet_ts    REAL NOT NULL
            )
        """)
        # Én vakt per AO-bruker, med ett eller flere push-endepunkter (enheter).
        conn.execute("""
            CREATE TABLE IF NOT EXISTS ao_meldingsvakt_endepunkt (
                endepunkt     TEXT PRIMARY KEY,
                ao_brukernavn TEXT NOT NULL
            )
        """)
        if 'ao3_cookies' not in {r['name'] for r in conn.execute('PRAGMA table_info(ao_meldingsvakt)')}:
            conn.execute('ALTER TABLE ao_meldingsvakt ADD COLUMN ao3_cookies TEXT')
        conn.commit()


def normaliser_brukernavn(brukernavn):
    return (brukernavn or '').strip().lower()


def spor(brukernavn):
    """Fast spor per bruker, stabilt uten lagring og jevnt fordelt."""
    h = hashlib.sha256(normaliser_brukernavn(brukernavn).encode('utf-8')).hexdigest()
    return int(h, 16) % ANTALL_SPOR


def rundenummer(naa):
    """Rundens nummer i døgnet (0–143), regnet i norsk tid."""
    return (naa.hour * 60 + naa.minute) // (RUNDE_SEK // 60)


def kan_pushe(naa):
    return PUSH_FRA_TIME <= naa.hour < PUSH_TIL_TIME


# ---------------------------------------------------------------------------
# AO
# ---------------------------------------------------------------------------

def tell(auth_cookie):
    """
    Spør AO om antall uleste, med KUN vaktens `.ASPXAUTHNO`.

    Returnerer `(status, tall, ny_cookie)`:
    - `('ok', (meldinger, varsler), ny_cookie_eller_None)`. Telle-kallet fornyer
      sesjonen (sliding expiration), og en ny cookie må lagres.
    - `('dod', None, None)` når AO sender oss til innlogging.
    - `('ukjent', None, None)` for alt annet.
    """
    try:
        with httpx.Client(cookies={'.ASPXAUTHNO': auth_cookie, 'AcceptCookies': '1'}) as client:
            resp = client.get(TELLE_URL, headers=_HEADERS, timeout=15, follow_redirects=False)
    except Exception as e:
        logger.info(f'[MELDINGSVAKT] Telle-kallet feilet: {type(e).__name__}')
        return 'ukjent', None, None

    if resp.status_code == 401:
        return 'dod', None, None
    if resp.status_code in (301, 302, 303):
        if '/logon' in resp.headers.get('location', '').lower():
            return 'dod', None, None
        return 'ukjent', None, None
    if resp.status_code != 200:
        return 'ukjent', None, None
    try:
        data = resp.json()
        tall = (int(data['numberOfNewMessages']), int(data['numberOfUnreadNotifications']))
    except Exception:
        logger.info('[MELDINGSVAKT] Telle-kallet ga uventet innhold')
        return 'ukjent', None, None

    ny_cookie = resp.cookies.get('.ASPXAUTHNO')
    if not ny_cookie or ny_cookie == auth_cookie:
        ny_cookie = None
    return 'ok', tall, ny_cookie


_AO3_VERT = 'mobil.artsobservasjoner.no'


def _ao3_cookies(klient):
    # Bare øktas cookier. Innloggingen legger også igjen engangscookier som ikke skal lagres.
    return json.dumps({c.name: c.value for c in klient.cookies.jar
                       if c.domain.lstrip('.') == _AO3_VERT and c.name.startswith('__Host-bff')}, sort_keys=True)


def tell_ao3(cookies):
    """Som `tell()`, mot AO 3. Bare antallet: kallet markerer ingenting som lest."""
    from src.ao3_import import _AO3_HEADERS, AO3
    try:
        with httpx.Client(timeout=15, headers={'User-Agent': 'Enkel-AO (rapportering)'}) as klient:
            for navn, verdi in json.loads(cookies).items():
                klient.cookies.set(navn, verdi, domain=_AO3_VERT, path='/')
            svar = klient.get(AO3 + '/core/Inbox/UnreadCount', headers=_AO3_HEADERS)
            if svar.status_code in (401, 403):
                # 403 kan også være en forbigående sperre. Økta er død først når AO 3 ikke kjenner den.
                hvem = klient.get(AO3 + '/bff/user', headers=_AO3_HEADERS)
                return ('dod' if hvem.status_code in (401, 403) else 'ukjent'), None, None
            uleste = svar.raise_for_status().json()
            tall = int(uleste['unreadConversationCount']), int(uleste['unreadNotificationCount'])
            nye = _ao3_cookies(klient)
            return 'ok', tall, nye if nye != cookies else None
    except Exception as e:
        logger.info(f'[MELDINGSVAKT] AO3-telleren feilet: {type(e).__name__}')
        return 'ukjent', None, None


def _logg_inn_ao3(epost, passord):
    """Vaktens egen AO3-innlogging. Gir cookiene. Passordet lagres ikke."""
    from src.ao3_import import _logg_inn, ao3_utilgjengelig
    try:
        with httpx.Client(timeout=12, headers={'User-Agent': 'Enkel-AO (rapportering)'}) as klient:
            _logg_inn(klient, epost, passord)
            cookies = _ao3_cookies(klient)
    except (httpx.HTTPError, ValueError, KeyError, TypeError, AttributeError) as feil:
        if ao3_utilgjengelig(feil):
            raise RuntimeError('AO 3 svarer ikke') from None
        raise ValueError('AO 3 godtok ikke innloggingen. Sjekk e-post og passord.') from None
    if cookies == '{}':
        raise RuntimeError('AO 3 ga ingen økt')
    return cookies


def _gjenoppliv(login_token, user_id):
    """Vaktens egen revival. Egen funksjon så testene kan bytte den ut."""
    from src.api_handlers import _refresh_with_logintoken
    return _refresh_with_logintoken(login_token, user_id)


def _logg_inn(brukernavn, passord):
    """
    Egen innlogging for vakten. `bind_token=False`: passordet lagres ikke, og
    vaktens token tar ikke en plass i `credentials.json`. `diskret=True`:
    brukernavn og sesjonsdata havner ikke i loggen.
    """
    from src.api_handlers import login_to_ao
    return login_to_ao(brukernavn, passord, bind_token=False, diskret=True)


# ---------------------------------------------------------------------------
# Lagring
# ---------------------------------------------------------------------------

def _endepunkt_har_emnet(endepunkt):
    return any(ab['endepunkt'] == endepunkt for ab in push_varsel.hent_abonnementer(emne=EMNE))


def slaa_paa(brukernavn, passord, endepunkt, ao3=False):
    """
    Slå på vakten for `brukernavn` og knytt `endepunkt` til den.

    Krever passordet hver gang, også når brukeren har en vakt fra en annen
    enhet: ellers kunne hvem som helst med et brukernavn knyttet sin egen
    telefon til en annens meldinger. Innloggingen gir vakten en fersk sesjon.
    Sist sette tall beholdes, så en ny enhet ikke gir et varsel om gamle meldinger.

    Kaster ValueError med en tekst til brukeren ved feil.
    """
    navn = normaliser_brukernavn(brukernavn)
    if not navn or not passord:
        raise ValueError('Mangler brukernavn eller passord.')
    if not _endepunkt_har_emnet(endepunkt):
        raise ValueError('Varsler er ikke slått på for denne enheten.')

    cookies = None
    if ao3:
        if '@' not in navn:
            raise ValueError('AO 3 krever e-postadressen din, ikke brukernavnet.')
        innlogging, auth = {'loginToken': ''}, ''
        cookies = _logg_inn_ao3(brukernavn.strip(), passord)
        status, tall, nye = tell_ao3(cookies)
        cookies = nye or cookies
    else:
        innlogging = _logg_inn(brukernavn.strip(), passord)  # ValueError ved feil passord
        auth = innlogging['authCookie']
        status, tall, ny_cookie = tell(auth)
        if ny_cookie:
            auth = ny_cookie

    naa = time.time()
    with _laas:
        with _connect() as conn:
            gammel = conn.execute(
                "SELECT sist_meldinger, sist_varsler FROM ao_meldingsvakt WHERE ao_brukernavn = ?",
                (navn,),
            ).fetchone()
            if gammel and gammel['sist_meldinger'] is not None:
                sist = (gammel['sist_meldinger'], gammel['sist_varsler'])
            elif status == 'ok':
                sist = tall
            else:
                sist = (None, None)  # første runde setter grunnlinjen
            conn.execute(
                "INSERT INTO ao_meldingsvakt (ao_brukernavn, user_id, auth_cookie, login_token, "
                "sist_meldinger, sist_varsler, sist_sjekket_ts, pause_grunn, pause_varslet, opprettet_ts, ao3_cookies) "
                "VALUES (?,?,?,?,?,?,?,NULL,0,?,?) ON CONFLICT(ao_brukernavn) DO UPDATE SET "
                "user_id = excluded.user_id, auth_cookie = excluded.auth_cookie, "
                "login_token = excluded.login_token, sist_meldinger = excluded.sist_meldinger, "
                "sist_varsler = excluded.sist_varsler, sist_sjekket_ts = excluded.sist_sjekket_ts, "
                "pause_grunn = NULL, pause_varslet = 0, ao3_cookies = excluded.ao3_cookies",
                (navn, innlogging.get('userId'), auth, innlogging['loginToken'],
                 sist[0], sist[1], naa, naa, cookies),
            )
            conn.execute(
                "INSERT INTO ao_meldingsvakt_endepunkt (endepunkt, ao_brukernavn) VALUES (?,?) "
                "ON CONFLICT(endepunkt) DO UPDATE SET ao_brukernavn = excluded.ao_brukernavn",
                (endepunkt, navn),
            )
            conn.commit()
    _rydd_foreldreløse()
    logger.info('[MELDINGSVAKT] Slått på for en bruker')


def slaa_av(endepunkt):
    """Fjern enheten fra vakten. Uten flere enheter slettes vakten med tokens."""
    if not isinstance(endepunkt, str) or not endepunkt:
        return
    with _laas:
        with _connect() as conn:
            conn.execute("DELETE FROM ao_meldingsvakt_endepunkt WHERE endepunkt = ?", (endepunkt,))
            conn.commit()
    _rydd_foreldreløse()


def status_for(endepunkt):
    """`{'aktiv': bool, 'pause': bool}` for enheten. Ukjent enhet er ikke aktiv."""
    with _connect() as conn:
        rad = conn.execute(
            "SELECT v.pause_grunn FROM ao_meldingsvakt_endepunkt e "
            "JOIN ao_meldingsvakt v ON v.ao_brukernavn = e.ao_brukernavn WHERE e.endepunkt = ?",
            (endepunkt,),
        ).fetchone()
    if not rad:
        return {'aktiv': False, 'pause': False}
    return {'aktiv': True, 'pause': bool(rad['pause_grunn'])}


def _rydd_foreldreløse():
    with _laas:
        with _connect() as conn:
            conn.execute(
                "DELETE FROM ao_meldingsvakt WHERE ao_brukernavn NOT IN "
                "(SELECT ao_brukernavn FROM ao_meldingsvakt_endepunkt)"
            )
            conn.commit()


def rydd():
    """
    Fjern enheter som ikke lenger har push-abonnement med emnet (slått av, eller
    slettet etter 404/410 fra push-tjenesten), og vakter uten enheter. Tokens
    skal ikke ligge igjen hos oss når brukeren har sluttet å bruke funksjonen.
    """
    gyldige = {ab['endepunkt'] for ab in push_varsel.hent_abonnementer(emne=EMNE)}
    with _laas:
        with _connect() as conn:
            koblet = [r['endepunkt'] for r in conn.execute("SELECT endepunkt FROM ao_meldingsvakt_endepunkt")]
            for endepunkt in koblet:
                if endepunkt not in gyldige:
                    conn.execute("DELETE FROM ao_meldingsvakt_endepunkt WHERE endepunkt = ?", (endepunkt,))
            conn.commit()
    _rydd_foreldreløse()


def _hent_vakter():
    with _connect() as conn:
        return [dict(r) for r in conn.execute("SELECT * FROM ao_meldingsvakt ORDER BY ao_brukernavn")]


def _oppdater(navn, **felt):
    if not felt:
        return
    sett = ', '.join(f'{k} = ?' for k in felt)
    with _laas:
        with _connect() as conn:
            conn.execute(f"UPDATE ao_meldingsvakt SET {sett} WHERE ao_brukernavn = ?",
                         (*felt.values(), navn))
            conn.commit()


# ---------------------------------------------------------------------------
# Varsling
# ---------------------------------------------------------------------------

def _flertall(n, entall, flertall):
    return f'{n} {entall if n == 1 else flertall}'


def kan_vaere_nytt(naa, sist):
    """
    Kan det ha kommet noe nytt i denne kategorien siden forrige sjekk?

    AO gir bare antall uleste, ikke hvilke. Sammenligner vi bare med «økt», mister
    vi et nytt varsel når brukeren leser mellom to sjekker: 2 uleste → leser alt →
    1 nytt gir 2 → 1, som ser ut som en nedgang (feltfunnet 01.12.2026). Derfor
    regnes enhver endring til et tall over null som mulig nytt. Prisen er ett
    unødvendig varsel når brukeren leser noen og lar resten ligge (3 → 1) — bedre
    enn å miste et ekte nytt varsel.
    """
    return naa > 0 and naa != sist


def lag_varsel(tall, sist):
    """Bare kategoriene som kan ha fått noe nytt. Innholdet hentes aldri, bare antallet."""
    deler = []
    if kan_vaere_nytt(tall[0], sist[0]):
        deler.append(_flertall(tall[0], 'ulest melding', 'uleste meldinger'))
    if kan_vaere_nytt(tall[1], sist[1]):
        deler.append(_flertall(tall[1], 'ulest varsel', 'uleste varsler'))
    melding = push_varsel.lag_melding(
        'Nytt på Artsobservasjoner',
        'Du har ' + ' og '.join(deler) + '.',
        url='/artsobservasjoner.html#ao-messages-section',
        tag=EMNE,
    )
    # Samme tag erstatter forrige varsel. Uten renotify kommer et nytt varsel stille.
    melding['renotify'] = True
    return melding


def _pausevarsel():
    melding = push_varsel.lag_melding(
        'Varsler om meldinger er satt på pause',
        'Innloggingen hos Artsobservasjoner er utløpt. Trykk for å slå på igjen.',
        url='/varsler.html',
        tag=EMNE,
    )
    melding['renotify'] = True
    return melding


def _send(navn, melding):
    with _connect() as conn:
        koblet = {r['endepunkt'] for r in conn.execute(
            "SELECT endepunkt FROM ao_meldingsvakt_endepunkt WHERE ao_brukernavn = ?", (navn,))}
    mottakere = [ab for ab in push_varsel.hent_abonnementer(emne=EMNE) if ab['endepunkt'] in koblet]
    if not mottakere:
        return
    try:
        r = push_varsel.send_til(mottakere, melding, ttl=PUSH_TTL_SEK, urgency=PUSH_URGENCY)
        logger.info(f'[MELDINGSVAKT] Push: sendt {r["sendt"]}, fjernet {r["fjernet"]}, feilet {r["feilet"]}')
    except Exception as e:
        logger.warning(f'[MELDINGSVAKT] Push feilet: {e}')


def sjekk_en(vakt):
    """Én sjekk for én bruker. Endrer aldri noe ved «vet ikke»."""
    navn = vakt['ao_brukernavn']
    if vakt['ao3_cookies']:
        status, tall, nye = tell_ao3(vakt['ao3_cookies'])
        if nye:
            _oppdater(navn, ao3_cookies=nye)
        if status == 'dod':
            logger.info('[MELDINGSVAKT] AO3-økta er ute, vakten settes på pause')
            _oppdater(navn, pause_grunn='sesjon', pause_varslet=0)
            return 'pause'
        return _vurder(vakt, status, tall)

    cookie = vakt['auth_cookie']
    status, tall, ny_cookie = tell(cookie)

    if status == 'dod':
        ny_auth, nytt_token = _gjenoppliv(vakt['login_token'], vakt['user_id'])
        if nytt_token:
            # Det roterte tokenet lagres straks, også om revival feilet: det gamle er brukt opp.
            _oppdater(navn, login_token=nytt_token)
        if not ny_auth:
            logger.info('[MELDINGSVAKT] Sesjonen kunne ikke gjenopplives, vakten settes på pause')
            _oppdater(navn, pause_grunn='sesjon', pause_varslet=0)
            return 'pause'
        logger.info('[MELDINGSVAKT] Sesjonen gjenopplivet med vaktens eget logintoken')
        cookie = ny_auth
        _oppdater(navn, auth_cookie=cookie)
        status, tall, ny_cookie = tell(cookie)

    if ny_cookie:
        cookie = ny_cookie
        _oppdater(navn, auth_cookie=cookie)
    if status == 'ukjent' and time.time() - (vakt['sist_sjekket_ts'] or vakt['opprettet_ts']) > STILLE_MAKS_SEK:
        logger.info('[MELDINGSVAKT] Ingen svar fra AO 2 på to døgn, vakten settes på pause')
        _oppdater(navn, pause_grunn='stille', pause_varslet=0)
        return 'pause'
    return _vurder(vakt, status, tall)


def _vurder(vakt, status, tall):
    navn = vakt['ao_brukernavn']
    if status != 'ok':
        return 'ukjent'

    sist = (vakt['sist_meldinger'], vakt['sist_varsler'])
    if sist[0] is None or sist[1] is None:
        _oppdater(navn, sist_meldinger=tall[0], sist_varsler=tall[1], sist_sjekket_ts=time.time())
        return 'grunnlinje'

    okte = kan_vaere_nytt(tall[0], sist[0]) or kan_vaere_nytt(tall[1], sist[1])
    if okte:
        _send(navn, lag_varsel(tall, sist))
    _oppdater(navn, sist_meldinger=tall[0], sist_varsler=tall[1], sist_sjekket_ts=time.time())
    return 'varslet' if okte else 'uendret'


def kjor_runde(naa=None, vent=time.sleep):
    """En runde: rydd, sjekk brukerne i dette sporet, send ventende pausevarsler.
    Utenfor 06–23 gjøres ingen kall mot AO."""
    naa = naa or datetime.now(OSLO)
    rydd()
    if not kan_pushe(naa):
        return 0
    vakter = _hent_vakter()
    dette_sporet = rundenummer(naa) % ANTALL_SPOR

    aktive = [v for v in vakter if not v['pause_grunn'] and spor(v['ao_brukernavn']) == dette_sporet]
    pause = SPREDNING_SEK / max(len(aktive), 1)
    for i, vakt in enumerate(aktive):
        if i:
            vent(random.uniform(0.5, 1.0) * pause)
        try:
            sjekk_en(vakt)
        except Exception as e:
            logger.warning(f'[MELDINGSVAKT] Sjekk feilet: {type(e).__name__}: {e}')

    for vakt in _hent_vakter():
        if vakt['pause_grunn'] and not vakt['pause_varslet']:
            _send(vakt['ao_brukernavn'], _pausevarsel())
            _oppdater(vakt['ao_brukernavn'], pause_varslet=1)
    return len(aktive)


def start():
    """Bakgrunnstråd: én runde ved hvert tiende minutt. Bare med AO_MELDINGSVAKT=1."""
    if not AKTIV:
        return

    def loop():
        vent = threading.Event()
        while True:
            # Til neste hele tiende minutt. En runde som tar for lang tid, hopper
            # dermed over neste i stedet for at rundene stables.
            vent.wait(RUNDE_SEK - (time.time() % RUNDE_SEK) + 1)
            start_ts = time.time()
            try:
                antall = kjor_runde()
                logger.info(f'[MELDINGSVAKT] Runde ferdig: {antall} sjekket på {time.time() - start_ts:.0f} s')
            except Exception as e:
                logger.warning(f'[MELDINGSVAKT] Runde feilet: {type(e).__name__}: {e}')

    threading.Thread(target=loop, daemon=True, name='ao-meldingsvakt').start()
    logger.info('[MELDINGSVAKT] Startet (beta)'
                + (f' — TESTMODUS: alle sjekkes hvert {_TEST_MIN}. minutt' if _TEST_MIN > 0 else ''))


try:
    init_db()
except Exception as e:
    logger.warning(f'[MELDINGSVAKT] Klarte ikke initialisere database: {e}')
