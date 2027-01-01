#!/usr/bin/env python3
"""
HTTP server for fugleobservasjoner.

Håndterer routing og HTTP-forespørsler, delegerer API-logikk til separate moduler.
"""

try:
    from dotenv import load_dotenv
    load_dotenv()
except ImportError:
    pass

import json
import logging
import os
import re
import sqlite3
import threading
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs

import httpx

# Konfigurerbart log-nivå via miljøvariabel (DEBUG, INFO, WARNING, ERROR)
LOG_LEVEL = os.environ.get('LOG_LEVEL', 'INFO').upper()

# Loggen skrives alltid til konsollen (Docker/Dozzle live-visning).
_log_handlers = [logging.StreamHandler()]

# Persistent logg: hvis LOG_DIR er satt, skrives loggen i tillegg til en roterende
# fil. På Pi peker LOG_DIR til det varige /data-volumet, slik at logghistorikken
# overlever container-rebuild og restart (Docker json-file-loggen gjør ikke det).
# Uten LOG_DIR (lokal utvikling) logges kun til konsoll — ingen atferdsendring.
LOG_DIR = os.environ.get('LOG_DIR')
if LOG_DIR:
    try:
        from logging.handlers import RotatingFileHandler
        os.makedirs(LOG_DIR, exist_ok=True)
        _log_handlers.append(RotatingFileHandler(
            os.path.join(LOG_DIR, 'fugleobs.log'),
            maxBytes=10 * 1024 * 1024,  # 10 MB per fil
            backupCount=5,              # behold 5 gamle filer (~60 MB totalt)
            encoding='utf-8',
        ))
    except Exception as e:
        # Fil-logging er en bonus – aldri la det stoppe oppstart.
        logging.getLogger('fugleobs').warning(f'Kunne ikke sette opp fil-logging til {LOG_DIR}: {e}')

logging.basicConfig(
    level=getattr(logging, LOG_LEVEL, logging.INFO),
    format='%(asctime)s [%(levelname)s] %(message)s',
    datefmt='%Y-%m-%d %H:%M:%S',
    handlers=_log_handlers,
)
logging.getLogger('httpx').setLevel(logging.WARNING)
logging.getLogger('httpcore').setLevel(logging.WARNING)
logger = logging.getLogger('fugleobs')

from src.api_handlers import handle_species_search, handle_reverse_geocoding, handle_stedsnavn_naer, handle_ao_sites_search, login_to_ao, mask_token, Ao2InnloggingBorte
from src.ao_status import kjent_nede
from src.html_templates import (generate_stats_page, generate_error_page,
                                generate_feedback_admin_page, generate_share_page,
                                generate_share_missing_page)
from src import stats_store
from src import lomme
from src import adminsti
from src import feedback_store
from src import medobs_store
from src import push_varsel
from src import ao_meldingsvakt
from src import share_store
from src import fellestur_store
from src import fellestur_peer
from src import email_notify
from src.utils import parse_user_agent
from src.pattedyr import PATTEDYR_GRUPPE_ID, PATTEDYR_MAKS_PER_SENDING, pattedyr_obs
from src.pattedyr import hent_former as hent_pattedyr_former
from src.ao_import_httpx import (AO2_DRIFTSFEIL, Ao2ImportUavklart, Ao2UtilgjengeligForInnsending,
                                 post_with_curl, number_of_sightings_submitted,
                                 upload_photo_to_published_sighting, fetch_new_notifications,
                                 fetch_ao_inbox_preview, fetch_ao_conversation_latest_message,
                                 fetch_ao_notifications_preview)
from src.ao3_import import hent_ao3_konto, logg_inn_pa_ao3, send_via_ao3, sok_medobservatorer
from src.ao3_sightings import fetch_my_sightings_ao3
from src.ao3_endre import (hent_detaljer_ao3, lagre_endring_ao3, legg_til_bilde_ao3, medobservatorer_klar_ao3,
                           slett_funn_ao3)
from src.ao3_konto import (hent_arter_ao3, hent_artstall_ao3, hent_innboks_ao3, hent_koantall_ao3,
                           hent_prosjekter_ao3, hent_siste_melding_ao3, hent_sjeldenhet_ao3,
                           hent_uleste_ao3, hent_varsler_ao3, opprett_lokalitet_ao3)
from src.ao_sightings import fetch_my_sightings, fetch_raw_row
from src.ao_species_stats import hent_mine_artstall, hent_mine_arter
from src.ao_fornavn import hent_fornavn, hent_fornavn_ao3
from src.ao_projects import hent_prosjekter
from src import ao_edit
from src.ao_coobserver import fjern_meg
from src.ao_observers import observer_setup, observere_fra_rad, slaa_opp_alias, valider_aliaser
from src.ao_delete import slett_funn, er_rapportor, gjelder_gruppe
from src import arbeidsliste_store
from src.arbeidsliste_auth import hent_ao_konto

# Lokal lokasjons-database (feature toggle via LOCATION_DB_PATH)
_location_db = None
_location_db_path = os.environ.get('LOCATION_DB_PATH')
if _location_db_path:
    try:
        from src.location_db import LocationDB
        _location_db = LocationDB(_location_db_path)
    except Exception as e:
        logging.getLogger('fugleobs').error(f'Kunne ikke initialisere LocationDB: {e}')

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
PUBLIC_DIR = os.path.join(BASE_DIR, 'public')

_ARBEIDSLISTE_API = '/api/arbeidsliste-overforing'
# iPhone-appens faste opprinnelse. Eneste fremmede opprinnelse overførings-API-et godtar.
_IOS_ORIGIN = 'capacitor://localhost'
_ENHETS_ID = re.compile(r'[0-9a-f]{32}')  # lages av enhetsId() i utils.js


def _les_app_skall():
    """CACHE_NAME fra public/sw.js, altså utgaven denne serveren har."""
    try:
        with open(os.path.join(PUBLIC_DIR, 'sw.js'), encoding='utf-8') as f:
            treff = re.search(r"^const CACHE_NAME = '([^']+)'", f.read(), re.M)
        return treff.group(1) if treff else None
    except OSError:
        return None


APP_SKALL = _les_app_skall()
_arbeidsliste_aktiv = os.environ.get('ARBEIDSLISTE_OVERFORING', '1') != '0'
_arbeidsliste_lager = arbeidsliste_store.ArbeidslisteLager(os.environ.get('DB_PATH', '/data/stats.db'))
_arbeidsliste_overforinger = threading.BoundedSemaphore(3)
_arbeidsliste_innlogginger = threading.BoundedSemaphore(2)


def _er_arbeidsliste_api(path):
    return path == _ARBEIDSLISTE_API or path.startswith(_ARBEIDSLISTE_API + '/')


# iPhone-appen kaller /api/v1/... (skriver om i app-skall.js), PWA-en /api/...
# Appen har frontenden frosset inne, så v1 er kontrakten for appversjoner som ligger
# ute, mens /api/ kan følge PWA-en. I dag er de like. Et brudd i /api/x lages med
# den gamle oppførselen beholdt under /api/v1/x. Se ios-kontrakt.md.
_API_V1 = '/api/v1/'


def _uten_api_versjon(sti):
    return '/api/' + sti[len(_API_V1):] if sti.startswith(_API_V1) else sti

# Miljømerking av snarveien på hjemskjermen. Staging og prod serverer identiske
# filer, så uten dette får begge navnet «Enkel-AO» og samme ikon — umulig å se
# hvilken app man faktisk registrerer funn i. Tom verdi = produksjon, og da
# serveres manifest.json og index.html helt statisk som før (null ekstra arbeid
# i den varme stien).
APP_ENV = os.environ.get('APP_ENV', '').strip().lower()
APP_NAME_SUFFIX = '-S' if APP_ENV == 'staging' else ''

# Nedtonede (gråtonede) ikonvarianter — se public/*-staging*.png.
STAGING_ICON_MAP = {
    '/favicon.png': '/favicon-staging.png',
    '/icon-192.png': '/icon-staging-192.png',
    '/icon-512.png': '/icon-staging-512.png',
    '/apple-touch-icon.png': '/apple-touch-icon-staging.png',
}

# Enkel in-memory statistikk (beskyttet av lock)
_stats_lock = threading.Lock()
_stats = {
    'total': 0,
    'per_ip': {},
    'per_ua': {},
    'devices': set(),
}

# Enkel throttling av tilbakemeldinger per IP (anonymt endepunkt → spam-vern).
# Maks FEEDBACK_MAX_PER_WINDOW innmeldinger per FEEDBACK_WINDOW_SEC sekunder.
_feedback_lock = threading.Lock()
_feedback_hits = {}  # ip -> liste av unix-tidsstempler
FEEDBACK_MAX_PER_WINDOW = 5
FEEDBACK_WINDOW_SEC = 600

# Deling har egen kvote — den som deler flere turlister skal ikke miste
# muligheten til å melde fra om en feil, og omvendt.
_share_hits = {}
SHARE_MAX_PER_WINDOW = 10
SHARE_WINDOW_SEC = 600

# Fellestur er skrive-tung av natur (flere personer legger inn og retter
# fortløpende gjennom en hel feltøkt, hver +/- 1-endring er ett synk-kall) —
# og flere deltakere deler ofte samme WiFi/mobilnett og dermed samme IP mot
# denne kvoten. 60/10 min viste seg i praksis for stramt for to enheter som
# testet sammen (ingen server-feil i loggen, bare stille 429 — den avvisningen
# logges ikke). Romsligere kvote enn deling/tilbakemelding.
_fellestur_hits = {}
FELLESTUR_MAX_PER_WINDOW = 600
FELLESTUR_WINDOW_SEC = 600

# Fellestur-peer er internett-eksponert uten kontoer (kun bearer-token) —
# egen, strammere kvote enn den vanlige fellestur-trafikken siden dette kun
# skal treffes av konfigurerte servere, ikke ekte brukere.
_fellestur_peer_hits = {}
FELLESTUR_PEER_MAX_PER_WINDOW = 200
FELLESTUR_PEER_WINDOW_SEC = 600

# Fellestur-koden er kun 5 sifre (100 000 mulige, src/fellestur_store.py), og
# GET (polling) var tidligere HELT uten kvote — en gjettbar kode uten brems på
# oppslag er ingen reell hemmelighet. Egen bøtte, ikke delt med skrive-kvoten
# over: polling skjer kontinuerlig (hvert 12. sek per deltaker, se
# public/js/fellestur.js POLL_MS) og skal ikke spise skrivekvoten til de som
# faktisk registrerer. Samme størrelsesorden som skrive-kvoten (romslig nok
# for flere deltakere på samme IP, se begrunnelsen over), men likevel et tak.
_fellestur_poll_hits = {}
FELLESTUR_POLL_MAX_PER_WINDOW = 600
FELLESTUR_POLL_WINDOW_SEC = 600

# AO-login er en innloggingsproxy mot et ekte AO-brukernavn/passord — uten
# kvote kan serveren brukes til å brute force/credential-stuffe AO-kontoer
# gratis for angriperen, bak vår IP. Strammere enn tilbakemelding: en ekte
# bruker som har tastet feil passord trenger noen få nye forsøk, ikke hundre.
_ao_login_hits = {}
_ao3_private_sites_hits = {}
# Egen bøtte: hver henting av «Tidligere sendt» via AO 3 er også en innlogging der.
_ao3_funn_hits = {}
AO3_FUNN_MAX_PER_WINDOW = 20
# Arts-tall, artsliste og uleste meldinger. Hvert kall er en AO3-innlogging.
_ao3_konto_hits = {}
AO3_KONTO_MAX_PER_WINDOW = 30
# Sjeldenhet, prosjektsøk, køteller og ny lokalitet: ett kall per art eller søk, men økta mot
# AO 3 gjenbrukes, så de fleste er ikke en innlogging.
_ao3_oppslag_hits = {}
# Endring, sletting og bilde på sendte funn. En massehandling er ett kall per funn.
_ao3_endre_hits = {}
AO3_ENDRE_MAX_PER_WINDOW = 200
AO3_OPPSLAG_MAX_PER_WINDOW = 150
AO_LOGIN_MAX_PER_WINDOW = 10
AO_LOGIN_WINDOW_SEC = 600
_aktive_ao3_sendinger = set()
_ao3_sending_laas = threading.Lock()

# Samme proxy-resonnement for søk i AOs brukerregister (FindUsersByName) —
# romsligere enn login siden det er debouncet fritekstsøk (400 ms) under
# normal bruk, men fortsatt et tak mot skraping av AOs register via vår IP.
_ao_search_observers_hits = {}
AO_SEARCH_OBSERVERS_MAX_PER_WINDOW = 100
AO_SEARCH_OBSERVERS_WINDOW_SEC = 600

# Medobs-backupen er egen database (ikke en AO-proxy), men fortsatt anonymt
# nøklet kun på et selvvalgt brukernavn — en kvote hindrer at endepunktet
# brukes til å fylle databasen med useriøse rader.
_medobs_hits = {}
MEDOBS_MAX_PER_WINDOW = 100
MEDOBS_WINDOW_SEC = 600

# Push-abonnementer: et ekte abonnement registreres én gang per enhet, pluss en
# idempotent fornyelse når Innstillinger åpnes. Taket hindrer bare søppelrader.
_push_hits = {}
_lomme_hits = {}
PUSH_MAX_PER_WINDOW = 30
PUSH_WINDOW_SEC = 600

# Rent opplysende statistikk-endepunkter, men fortsatt anonyme og ubeskyttet —
# uten tak kan de spammes for å forurense /stats og eksport-tellerne.
_logview_hits = {}
LOGVIEW_MAX_PER_WINDOW = 120
LOGVIEW_WINDOW_SEC = 600

_log_export_hits = {}
LOG_EXPORT_MAX_PER_WINDOW = 120
LOG_EXPORT_WINDOW_SEC = 600

_arbeidsliste_ip_hits = {}
_arbeidsliste_skrive_hits = {}

# Talekommandoer (POC): hvert kall koster et Gemini-kall
_tale_hits = {}
TALE_MAX_PER_WINDOW = 60
TALE_WINDOW_SEC = 600
# Tak på modellkall per døgn (UTC) for hele serveren, så regningen er begrenset uansett
# hvem som kaller. Høyeste målte døgn var 47 (13.12.2026).
TALE_MAKS_PER_DOGN = int(os.environ.get('TALE_MAKS_PER_DOGN', '300'))
# Nettadressene som får bruke tale, i tillegg til den serveren selv svarer på. Listes
# fordi Host bak tunnelen ikke er adressen brukeren skrev inn.
_TALE_OPPRINNELSER = {o.strip().lower() for o in os.environ.get(
    'TALE_OPPRINNELSER', 'https://ao.efugl.no,https://aos.efugl.no').split(',') if o.strip()}

# Lokalitetsbasen skal kunne brukes i appen, men ikke tappes. Romslig: et kartdrag er ett
# kall, et søk ett per tastepause, og flere brukere kan dele IP på mobilnettet.
# Arealet per kall begrenses i handle_ao_sites_search().
_ao_sites_hits = {}
AO_SITES_MAX_PER_WINDOW = 300
_ao_autocomplete_hits = {}
AO_AUTOCOMPLETE_MAX_PER_WINDOW = 600
LOKALITET_WINDOW_SEC = 600

# Alle rate-limit-bøttene over, kun for den periodiske oppryddingen i _rate_ok:
# uten den vokser hver dict med én nøkkel per unike IP noen gang sett, for alltid.
_ALLE_RATE_HITS = (
    _tale_hits, _ao_sites_hits, _ao_autocomplete_hits,
    _feedback_hits, _share_hits, _fellestur_hits, _fellestur_peer_hits,
    _fellestur_poll_hits, _ao_login_hits, _ao3_private_sites_hits, _ao3_funn_hits, _ao3_konto_hits, _ao3_oppslag_hits, _ao3_endre_hits, _ao_search_observers_hits,
    _logview_hits, _log_export_hits, _medobs_hits, _push_hits, _lomme_hits,
    _arbeidsliste_ip_hits, _arbeidsliste_skrive_hits,
)
_siste_rate_opprydding = [0.0]
_RATE_OPPRYDDING_INTERVALL_SEC = 3600

# Tak for ett enkelt bilde som lastes opp til et publisert AO-funn, målt i tegn i
# data-URL-en. Klienten skalerer til maks 1600 px (samme grense AO selv bruker), så
# et reelt bilde lander typisk under 1 MB. Taket er en ren minnebeskyttelse mot en
# vilt stor body, ikke en kvalitetsgrense — AO komprimerer uansett selv.
MAX_UPLOAD_PHOTO_CHARS = 12 * 1024 * 1024

# Samme tak, men på hele request-bodyen, håndhevet på Content-Length før noe leses.
# Litt romsligere enn bildet selv, siden JSON-en har litt omkringliggende felt.
MAX_UPLOAD_BODY_BYTES = 13 * 1024 * 1024


# Største lovlige request-body per POST-endepunkt, håndhevet på Content-Length
# FØR noe leses. Uten tak leste hvert endepunkt hele lengden klienten oppga rett
# inn i minnet: ett kall på 300 MB mot /api/feedback tok serveren fra 60 til
# 646 MB, og minnet ble ikke gitt tilbake. Pi-en har 4 GB.
#
# Tallene er satt etter det største en ekte klient sender, ikke stramt:
# - import: mange funn med hvert sitt bilde på inntil 1600 px. Satt lik
#   Cloudflares egen grense (100 MB), så ingen sending som kom fram før, stoppes nå
# - deling: inntil 2,5 MB bilder (share_store) som base64, pluss tekst
# - fellestur-sync: inntil 300 funn à 20 KB (fellestur_store)
# - lagring av redigert funn: AOs skjema-HTML følger med
_MAX_BODY_DEFAULT = 1 * 1024 * 1024
_MAX_BODY_PER_PATH = {
    '/api/ao-import': 100 * 1024 * 1024,
    '/api/ao-import-stream': 100 * 1024 * 1024,
    '/api/ao3-import': 100 * 1024 * 1024,
    '/api/ao-upload-image': MAX_UPLOAD_BODY_BYTES,
    '/api/share': 5 * 1024 * 1024,
    '/api/share-update': 5 * 1024 * 1024,
    # Normal bruk sender bare sightingId+endringer (noen hundre bytes) — den
    # ekstra takhøyden er kun for dryRun-feilsøkingsveien, der et utvikler-limt
    # AO-skjema (opptil ~312 KB) følger med i bodyen.
    '/api/ao-sighting-save': 5 * 1024 * 1024,
    '/api/fellestur-sync': 8 * 1024 * 1024,
    # Talekommando: noen sekunder lyd som base64 (src/tale.py, MAKS_LYD_BYTES)
    '/api/tale-kommando': 5 * 1024 * 1024,
    # Maks 50 rader à navn (200 tegn) + aktiv-flagg — se src/medobs_store.py
    '/api/medobs-save': 64 * 1024,
    '/api/medobs-load': 4 * 1024,
    # Et PushSubscription-objekt er et endepunkt (<1 KB) og to korte nøkler
    '/api/push-subscribe': 4 * 1024,
    '/api/push-unsubscribe': 4 * 1024,
    '/api/lomme-abonner': 4 * 1024,
    '/api/lomme-avslutt': 4 * 1024,
    '/api/ao-meldingsvakt-paa': 4 * 1024,
    '/api/ao-meldingsvakt-av': 4 * 1024,
    '/api/ao-meldingsvakt-status': 4 * 1024,
    _ARBEIDSLISTE_API: arbeidsliste_store.MAKS_BODY_BYTES + 1024,
    _ARBEIDSLISTE_API + '/innlogging': 4096,
    _ARBEIDSLISTE_API + '/slett': 1024,
    _ARBEIDSLISTE_API + '/logg-ut': 1024,
}
_MAX_BODY_FELLESTUR_PEER = 2 * 1024 * 1024  # inntil 50 events à 20 KB


def _max_body_bytes(path):
    if path.startswith('/api/fellestur-peer/'):
        return _MAX_BODY_FELLESTUR_PEER
    return _MAX_BODY_PER_PATH.get(path, _MAX_BODY_DEFAULT)


def _rydd_stale_rate_entries(now):
    """Fjern IP-nøkler uten noen tidsstempel innenfor den siste timen.

    Ingen av vindusbreddene vi bruker er over FELLESTUR_WINDOW_SEC (600s), så
    en nøkkel uten treff de siste 3600s er garantert utløpt i ALLE bøttene —
    trygt å fjerne uansett hvilket vindu den opprinnelig ble satt med.
    """
    for hits in _ALLE_RATE_HITS:
        for ip in [ip for ip, ts in hits.items() if not ts or now - ts[-1] > _RATE_OPPRYDDING_INTERVALL_SEC]:
            del hits[ip]


def _rate_ok(hits, ip, max_per_window, window_sec):
    """Vindusbasert throttling for anonyme skrive-endepunkter."""
    import time
    now = time.time()
    with _feedback_lock:
        if now - _siste_rate_opprydding[0] > _RATE_OPPRYDDING_INTERVALL_SEC:
            _siste_rate_opprydding[0] = now
            _rydd_stale_rate_entries(now)
        nylige = [t for t in hits.get(ip, []) if now - t < window_sec]
        if len(nylige) >= max_per_window:
            hits[ip] = nylige
            return False
        nylige.append(now)
        hits[ip] = nylige
        return True


def _tell_bilder_ved_sending(observations, result):
    """
    Tell bilder som fulgte med selve sendingen til AO.

    Bare bilder som FAKTISK kom fram telles: `imagesFailed` trekkes fra. Et
    forsøk som endte i ingenting er ikke en opplasting, og skal ikke se ut som
    en i statistikken.

    Egen hendelse fra `BILDE_ETTERPA`, slik at vi kan se om folk legger bilder
    på med én gang eller når de kommer hjem — det er to ganske ulike vaner.
    """
    try:
        med_bilde = sum(1 for o in observations if o.get('photo'))
        if not med_bilde:
            return
        feilet = len(result.get('imagesFailed') or [])
        for _ in range(max(0, med_bilde - feilet)):
            stats_store.log_export(stats_store.BILDE_VED_SENDING)
    except Exception as e:
        logger.warning(f'[stats] Kunne ikke telle bilder ved sending: {e}')


def _ao2_reserveinfo(status, fase):
    logger.warning('[AO3-RESERVE] AO2 svarte HTTP %s under %s. AO3-import kan tilbys.', status, fase)
    return {'code': 'ao2_unavailable_before_import', 'error': 'Artsobservasjoner svarer ikke akkurat nå.'}


def _innlogging_avvist(feil):
    """
    Svar når AO avviser innloggingen. iPhone-appene som er ute, viser `error` ordrett, så
    teksten må si hva brukeren kan gjøre. Andre feil fra AO (f.eks. sperret konto) sendes uendret.
    """
    if not re.search(r'(feil|kontroller|ugyldig) (epost|e-post|brukernavn|passord)', feil, re.IGNORECASE):
        return {'error': feil}
    return {'code': 'ao_innlogging_avvist', 'error': (
        'Artsobservasjoner godtok ikke e-posten eller passordet. Bruk det samme som på '
        'artsobservasjoner.no. Der kan du også velge «Glemt passord?». '
        'Har du ikke konto der, må du lage en først. Det er gratis.')}


class EnkelAOServer(ThreadingHTTPServer):
    """Gi innkommende forbindelser plass når appfiler hentes parallelt."""

    request_queue_size = 128


class Handler(SimpleHTTPRequestHandler):
    """HTTP request handler med API-routing."""

    # 'v1' når forespørselen kom som /api/v1/... (iPhone-appen), ellers None (PWA-en).
    # Et endepunkt som må endres på en måte appen ikke tåler, beholder den gamle
    # oppførselen med `if self.api_versjon == 'v1':`. Se ios-kontrakt.md.
    api_versjon = None

    def _les_api_versjon(self):
        sti = _uten_api_versjon(self.path)
        self.api_versjon = 'v1' if sti != self.path else None
        self.path = sti

    def do_OPTIONS(self):
        """Håndter CORS preflight requests."""
        self._les_api_versjon()
        if _er_arbeidsliste_api(urlparse(self.path).path):
            if self.headers.get('Origin') != _IOS_ORIGIN:
                self._send_json({'error': 'Overførings-API-et er kun for denne appen.'}, status=405)
                return
            self.send_response(204)
            self.send_header('Access-Control-Allow-Origin', _IOS_ORIGIN)
            self.send_header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
            self.send_header('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Arbeidsliste-Kopi, X-App')
            self.send_header('Vary', 'Origin')
            self.end_headers()
            return
        self.send_response(200)
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
        self.send_header('Access-Control-Allow-Headers', 'Content-Type, X-AO-User-Id, X-AO-Login-Token, X-AO-Auth-Cookie, X-AO-Username, X-App')
        self.end_headers()

    def do_POST(self):
        """Håndter POST-forespørsler."""
        self._les_api_versjon()
        parsed = urlparse(self.path)

        # Negativ lengde ville gitt rfile.read(-1), som leser til forbindelsen lukkes.
        try:
            lengde = int(self.headers.get('Content-Length', 0) or 0)
        except ValueError:
            lengde = -1
        if lengde < 0 or lengde > _max_body_bytes(parsed.path):
            self.close_connection = True
            self._send_json({'ok': False, 'error': 'Innholdet er for stort til å sendes'}, status=413)
            return

        if _er_arbeidsliste_api(parsed.path):
            self._handle_arbeidsliste(parsed.path, lengde)
            return

        self._merk_appversjon(parsed.path)

        if parsed.path == '/api/logview':
            self._handle_logview_post()
            return

        if parsed.path == '/api/ao-import':
            self._handle_ao_import_post()
            return

        if parsed.path == '/api/ao-import-stream':
            self._handle_ao_import_stream_post()
            return

        if parsed.path == '/api/pattedyr/send':
            self._handle_pattedyr_send(lengde)
            return

        if parsed.path == '/api/ao3-import':
            self._handle_ao3_import_post(lengde)
            return

        if parsed.path == '/api/ao-private-sites':
            self._handle_ao3_private_sites_post(lengde)
            return

        if parsed.path == '/api/ao-queue-count':
            self._handle_ao_queue_count_post()
            return

        if parsed.path == '/api/ao-fornavn':
            self._handle_ao_fornavn_post()
            return

        if parsed.path == '/api/ao-my-species-stats':
            self._handle_ao_my_species_stats_post()
            return

        if parsed.path == '/api/ao-my-species-list':
            self._handle_ao_my_species_list_post()
            return

        if parsed.path == '/api/ao-projects':
            self._handle_ao_projects_post()
            return

        if parsed.path == '/api/ao-messages':
            self._handle_ao_messages_post()
            return

        if parsed.path == '/api/ao-messages-preview':
            self._handle_ao_messages_preview_post()
            return

        if parsed.path == '/api/ao-conversation-latest':
            self._handle_ao_conversation_latest_post()
            return

        if parsed.path == '/api/ao-notifications-preview':
            self._handle_ao_notifications_preview_post()
            return

        if parsed.path == '/api/ao-my-sightings':
            self._handle_ao_my_sightings_post()
            return

        if parsed.path == '/api/ao-remove-me':
            self._handle_ao_remove_me_post()
            return

        if parsed.path == '/api/ao-coobserver-setup':
            self._handle_ao_coobserver_setup_post()
            return

        if parsed.path == '/api/ao-delete-sighting':
            self._handle_ao_delete_sighting_post()
            return

        if parsed.path == '/api/ao-upload-image':
            self._handle_ao_upload_image_post()
            return

        if parsed.path == '/api/ao-sighting-details':
            self._handle_ao_sighting_details_post()
            return

        if parsed.path == '/api/ao-sighting-save':
            self._handle_ao_sighting_save_post()
            return

        if parsed.path == '/api/ao-login':
            self._handle_ao_login_post()
            return

        if parsed.path == '/api/ao-refresh':
            self._handle_ao_refresh_post()
            return

        if parsed.path == '/api/ao-rarity':
            self._handle_ao3_rarity_post()
            return

        if parsed.path == '/api/ao-create-site':
            self._handle_ao_create_site_post()
            return

        if parsed.path == '/api/tale-kommando':
            self._handle_tale_kommando_post()
            return

        if parsed.path == '/api/log-export':
            self._handle_log_export_post()
            return

        if parsed.path == '/api/ao-search-observers':
            self._handle_ao_search_observers_post()
            return

        if parsed.path == '/api/share':
            self._handle_share_post()
            return

        if parsed.path == '/api/share-update':
            self._handle_share_update_post()
            return

        if parsed.path == '/api/share-delete':
            self._handle_share_delete_post()
            return

        if parsed.path == '/api/medobs-load':
            self._handle_medobs_load_post()
            return

        if parsed.path == '/api/medobs-save':
            self._handle_medobs_save_post()
            return

        if parsed.path == '/api/push-subscribe':
            self._handle_push_subscribe_post()
            return

        if parsed.path in ('/api/lomme-abonner', '/api/lomme-avslutt'):
            self._handle_lomme_post(parsed.path)
            return

        if parsed.path == '/api/push-unsubscribe':
            self._handle_push_unsubscribe_post()
            return

        if parsed.path == '/api/ao-meldingsvakt-paa':
            self._handle_meldingsvakt_paa_post()
            return

        if parsed.path == '/api/ao-meldingsvakt-av':
            self._handle_meldingsvakt_av_post()
            return

        if parsed.path == '/api/ao-meldingsvakt-status':
            self._handle_meldingsvakt_status_post()
            return

        if parsed.path == '/api/feedback':
            self._handle_feedback_post()
            return

        if parsed.path == '/api/feedback-status':
            self._handle_feedback_status_post(parsed)
            return

        if parsed.path == '/api/fellestur':
            self._handle_fellestur_post()
            return

        if parsed.path == '/api/fellestur-bli-med':
            self._handle_fellestur_bli_med_post()
            return

        if parsed.path == '/api/fellestur-oppdater':
            self._handle_fellestur_oppdater_post()
            return

        if parsed.path == '/api/fellestur-sync':
            self._handle_fellestur_sync_post()
            return

        if parsed.path.startswith('/api/fellestur-peer/') and parsed.path.endswith('/events'):
            kode = parsed.path[len('/api/fellestur-peer/'):-len('/events')]
            self._handle_fellestur_peer_events_post(kode)
            return

        # For alt annet, returner 404
        self.send_response(404)
        self.end_headers()
    
    def _handle_log_export_post(self):
        """Håndter logging av eksport-hendelse."""
        if not _rate_ok(_log_export_hits, self._client_ip(), LOG_EXPORT_MAX_PER_WINDOW, LOG_EXPORT_WINDOW_SEC):
            self._send_json({'ok': False}, status=429)
            return
        try:
            content_length = int(self.headers.get('Content-Length', 0))
            body = json.loads(self.rfile.read(content_length)) if content_length else {}
            export_type = body.get('type', 'unknown')
            if export_type == 'copy_ao3':
                logger.info('[AO3-RESERVE] Brukeren kopierte funn til AO3-import.')
            else:
                if export_type not in stats_store.KJENTE_HENDELSER:
                    export_type = 'unknown'
                stats_store.log_export(export_type, device_id=self._enhets_id(body))
        except Exception as e:
            logger.warning(f"[log-export] Feil: {e}")
        self._send_json({'ok': True})

    def _handle_ao_search_observers_post(self):
        """Proxy for å søke etter medobservatører på AO."""
        import httpx

        if not _rate_ok(_ao_search_observers_hits, self._client_ip(),
                         AO_SEARCH_OBSERVERS_MAX_PER_WINDOW, AO_SEARCH_OBSERVERS_WINDOW_SEC):
            self._send_json([], status=429)
            return

        try:
            content_length = int(self.headers.get('Content-Length', 0))
            body = json.loads(self.rfile.read(content_length)) if content_length else {}
            search = body.get('search', '').strip()

            if body.get('mode') == 'ao3':
                # AO3s personsøk er åpent og trenger ingen AO2-sesjon.
                self._send_json(sok_medobservatorer(search) if len(search) >= 3 else [])
                return

            login_token = body.get('loginToken', '').strip()
            auth_cookie = body.get('authCookie', '').strip()

            if not login_token or not auth_cookie:
                self._send_json({'error': 'Ikke innlogget'}, status=401)
                return

            if len(search) < 3:
                self._send_json([])
                return

            # Normaliser auth cookie
            auth_val = auth_cookie
            if auth_val.startswith('.ASPXAUTHNO='):
                auth_val = auth_val.split('=', 1)[1]

            cookies = {
                'logintoken': login_token,
                'logintoken_ssl': '1',
                '.ASPXAUTHNO': auth_val,
                'AcceptCookies': '1',
            }

            ao_payload = {
                'Search': search,
                'FilterByHasCollection': False,
                'IncludeAccountsFromOldPortals': False,
                'IncludeCurrentUserInResult': False,
                'includeDeletedUsersInResult': False,
                'TopListUsers': False,
            }

            with httpx.Client(cookies=cookies) as client:
                resp = client.post(
                    'https://www.artsobservasjoner.no/User/FindUsersByName',
                    json=ao_payload,
                    headers={
                        'Content-Type': 'application/json; charset=UTF-8',
                        'X-Requested-With': 'XMLHttpRequest',
                        'User-Agent': 'Mozilla/5.0 (compatible; Fugleobservasjoner/1.0)',
                    },
                    timeout=10,
                )
                resp.raise_for_status()
                data = resp.json()

            # alias (AOs UserAlias) er unik, i motsetning til PresentationName — flere
            # kontoer kan hete nøyaktig det samme (verifisert: 4 "Terje Hansen" 10.11.2026).
            # Frontend lagrer alias sammen med navnet slik at eksporten kan sende alias i
            # Medobservatør-kolonnen og unngå å gjette blant likelydende navn.
            results = []
            for user in data:
                results.append({
                    'id': user.get('Id'),
                    'name': user.get('PresentationName', '').strip(),
                    'alias': user.get('UserAlias', ''),
                    'city': user.get('City', ''),
                    'isCoObserver': user.get('IsCoObserver', False),
                })

            self._send_json(results)

        except Exception as e:
            logger.error(f'[AO-SEARCH-OBSERVERS] Feil: {e}')
            self._send_json([], status=200)

    def _enhets_id(self, body):
        """Enhetens tilfeldige ID, eller '' når den er ukjent.

        Cookien går først, ellers ville alle som alt har en blitt talt på nytt.
        iPhone-appen kaller oss fra capacitor://localhost og får aldri cookien med
        tilbake, så den sender ID-en fra localStorage i bodyen.
        """
        from http.cookies import CookieError, SimpleCookie
        try:
            cookie = SimpleCookie(self.headers.get('Cookie', '')).get('device_id')
        except CookieError:
            cookie = None
        if cookie and cookie.value:
            return cookie.value
        enhet = body.get('deviceId') if isinstance(body, dict) else None
        return enhet if isinstance(enhet, str) and _ENHETS_ID.fullmatch(enhet) else ''

    def _handle_logview_post(self):
        """Håndter logging av sidevisning."""
        import uuid

        real_ip = self._client_ip()

        if not _rate_ok(_logview_hits, real_ip, LOGVIEW_MAX_PER_WINDOW, LOGVIEW_WINDOW_SEC):
            self._send_json({'ok': False}, status=429)
            return

        user_agent = self.headers.get('User-Agent', '-')

        try:
            content_length = int(self.headers.get('Content-Length', 0))
            body = json.loads(self.rfile.read(content_length)) if content_length else {}
        except ValueError:
            body = {}
        device_id = self._enhets_id(body)

        # App-versjoner som ikke sender ID-en selv, føres uten. En ny ID her ville
        # blitt én ny «enhet» for hver gang appen åpnes.
        fra_appen = self.headers.get('Origin') == _IOS_ORIGIN or self.headers.get('X-App')
        set_cookie = False
        if not device_id and not fra_appen:
            device_id = str(uuid.uuid4())
            set_cookie = True

        logger.debug(f"[LOGVIEW] IP: {real_ip} | UA: {user_agent} | Device: {device_id[:8]}...")

        # Oppdater in-memory statistikk
        with _stats_lock:
            _stats['total'] += 1
            _stats['per_ip'][real_ip] = _stats['per_ip'].get(real_ip, 0) + 1
            _stats['per_ua'][user_agent] = _stats['per_ua'].get(user_agent, 0) + 1
            if device_id:
                _stats['devices'].add(device_id)

        # Logg til alle backends (fasaden håndterer SQLite + Supabase)
        stats_store.log_view(real_ip, user_agent, device_id=device_id)

        # Sett cookie hvis ny enhet (2 år levetid)
        if set_cookie:
            self.send_response(200)
            self.send_header('Content-Type', 'application/json')
            self.send_header('Set-Cookie', f'device_id={device_id}; Path=/; Max-Age=63072000; SameSite=Lax')
            self.end_headers()
            self.wfile.write(b'{"ok":true}')
        else:
            self._send_json({'ok': True})

    def _feedback_rate_ok(self, ip):
        """True hvis IP-en ikke har oversteget throttlegrensen for tilbakemeldinger."""
        return _rate_ok(_feedback_hits, ip, FEEDBACK_MAX_PER_WINDOW, FEEDBACK_WINDOW_SEC)

    def _client_ip(self):
        """Klientens IP, slik proxyen foran oss så den.

        Bak Cloudflare er `CF-Connecting-IP` fasiten. Uten den brukes SISTE ledd i
        `X-Forwarded-For`: det er det proxyen la til. Første ledd er det klienten
        selv skrev i headeren — med det kunne hvem som helst velge sin egen IP,
        komme rundt kvotene på tilbakemelding og deling, og legge HTML inn i
        IP-lista på statistikksiden.
        """
        cf = (self.headers.get('CF-Connecting-IP') or '').strip()
        if cf:
            return cf
        xff = self.headers.get('X-Forwarded-For')
        if xff:
            siste = xff.split(',')[-1].strip()
            if siste:
                return siste
        return self.client_address[0]

    def _handle_share_post(self):
        """Lag en delbar lenke av observasjonene brukeren har valgt."""
        try:
            content_length = int(self.headers.get('Content-Length', 0))
            body = self.rfile.read(content_length).decode('utf-8') if content_length else '{}'
            data = json.loads(body)

            if not _rate_ok(_share_hits, self._client_ip(), SHARE_MAX_PER_WINDOW, SHARE_WINDOW_SEC):
                self._send_json({'error': 'For mange delinger — prøv igjen om litt.'}, status=429)
                return

            result = share_store.create_share(
                data.get('observations', []),
                display_name=data.get('displayName', ''),
                email=data.get('email', ''),
            )
            if not result:
                self._send_json({'error': 'Ingen observasjoner å dele'}, status=400)
                return

            logger.info(f"[SHARE] Ny deling {result['slug']}")
            self._send_json({
                'ok': True,
                'slug': result['slug'],
                'url': f"/d/{result['slug']}",
                'deleteKey': result['deleteKey'],
                'expiresTs': result['expiresTs'],
                'photosDropped': result.get('photosDropped', 0),
            })
        except Exception as e:
            logger.error(f'[SHARE] Feil ved oppretting: {e}')
            self._send_json({'error': 'Kunne ikke lage deling'}, status=500)

    def _handle_share_update_post(self):
        """Oppdater innholdet i en eksisterende deling — samme lenke, ferske funn."""
        try:
            content_length = int(self.headers.get('Content-Length', 0))
            body = self.rfile.read(content_length).decode('utf-8') if content_length else '{}'
            data = json.loads(body)

            if not _rate_ok(_share_hits, self._client_ip(), SHARE_MAX_PER_WINDOW, SHARE_WINDOW_SEC):
                self._send_json({'error': 'For mange delinger — prøv igjen om litt.'}, status=429)
                return

            result = share_store.update_share(
                data.get('slug', ''),
                data.get('deleteKey', ''),
                data.get('observations', []),
                display_name=data.get('displayName', ''),
                email=data.get('email', ''),
            )
            if not result:
                self._send_json({'error': 'Fant ikke delingen, eller feil nøkkel'}, status=404)
                return

            logger.info(f"[SHARE] Oppdatert {result['slug']}")
            self._send_json({
                'ok': True,
                'slug': result['slug'],
                'expiresTs': result['expiresTs'],
                'photosDropped': result.get('photosDropped', 0),
            })
        except Exception as e:
            logger.error(f'[SHARE] Feil ved oppdatering: {e}')
            self._send_json({'error': 'Kunne ikke oppdatere deling'}, status=500)

    def _handle_share_delete_post(self):
        """Trekk tilbake en deling. Krever nøkkelen som ble utstedt ved oppretting."""
        try:
            content_length = int(self.headers.get('Content-Length', 0))
            body = self.rfile.read(content_length).decode('utf-8') if content_length else '{}'
            data = json.loads(body)

            ok = share_store.delete_share(data.get('slug', ''), data.get('deleteKey', ''))
            self._send_json({'ok': ok}, status=200 if ok else 404)
        except Exception as e:
            logger.error(f'[SHARE] Feil ved sletting: {e}')
            self._send_json({'error': 'Kunne ikke slette deling'}, status=500)

    def _handle_medobs_load_post(self):
        """Backup-henting: medobs-lista for en AO-bruker (se src/medobs_store.py)."""
        try:
            if not _rate_ok(_medobs_hits, self._client_ip(), MEDOBS_MAX_PER_WINDOW, MEDOBS_WINDOW_SEC):
                self._send_json({'list': []}, status=429)
                return
            data = self._read_json_body()
            username = data.get('username', '')
            self._send_json({'list': medobs_store.load_list(username)})
        except Exception as e:
            logger.warning(f'[medobs] Feil ved henting: {e}')
            self._send_json({'list': []}, status=500)

    def _handle_medobs_save_post(self):
        """Backup-lagring: medobs-lista for en AO-bruker (se src/medobs_store.py)."""
        try:
            if not _rate_ok(_medobs_hits, self._client_ip(), MEDOBS_MAX_PER_WINDOW, MEDOBS_WINDOW_SEC):
                self._send_json({'ok': False}, status=429)
                return
            data = self._read_json_body()
            username = data.get('username', '')
            raw_list = data.get('list', [])
            if not username or not isinstance(raw_list, list):
                self._send_json({'ok': False, 'error': 'Mangler brukernavn eller ugyldig liste'}, status=400)
                return
            ok = medobs_store.save_list(username, raw_list)
            self._send_json({'ok': ok}, status=200 if ok else 500)
        except Exception as e:
            logger.warning(f'[medobs] Feil ved lagring: {e}')
            self._send_json({'ok': False, 'error': 'Kunne ikke lagre'}, status=500)

    def _handle_push_subscribe_post(self):
        """Lagre et push-abonnement (se src/push_varsel.py). Sender aldri noe selv."""
        try:
            if not _rate_ok(_push_hits, self._client_ip(), PUSH_MAX_PER_WINDOW, PUSH_WINDOW_SEC):
                self._send_json({'ok': False}, status=429)
                return
            data = self._read_json_body()
            if not push_varsel.lagre_abonnement(data.get('subscription'), data.get('emner')):
                self._send_json({'ok': False, 'error': 'Ugyldig abonnement'}, status=400)
                return
            self._send_json({'ok': True})
        except Exception as e:
            logger.warning(f'[PUSH] Feil ved lagring av abonnement: {e}')
            self._send_json({'ok': False, 'error': 'Kunne ikke lagre'}, status=500)

    def _handle_lomme_post(self, sti):
        """iPhone-appen sier hvilken tavle den viser i lommen (se src/lomme.py)."""
        try:
            if not _rate_ok(_lomme_hits, self._client_ip(), PUSH_MAX_PER_WINDOW, PUSH_WINDOW_SEC):
                self._send_json({'ok': False}, status=429)
                return
            data = self._read_json_body()
            if sti == '/api/lomme-avslutt':
                lomme.avslutt(data.get('enhet'))
            elif not lomme.abonner(data):
                self._send_json({'ok': False, 'error': 'Ugyldig abonnement'}, status=400)
                return
            self._send_json({'ok': True})
        except Exception as e:
            logger.warning(f'[LOMME] Feil i {sti}: {type(e).__name__}')
            self._send_json({'ok': False, 'error': 'Kunne ikke lagre'}, status=500)

    def _handle_push_unsubscribe_post(self):
        """Fjern et push-abonnement. Ukjent endepunkt er ikke en feil."""
        try:
            if not _rate_ok(_push_hits, self._client_ip(), PUSH_MAX_PER_WINDOW, PUSH_WINDOW_SEC):
                self._send_json({'ok': False}, status=429)
                return
            data = self._read_json_body()
            push_varsel.slett_abonnement(data.get('endpoint'))
            self._send_json({'ok': True})
        except Exception as e:
            logger.warning(f'[PUSH] Feil ved sletting av abonnement: {e}')
            self._send_json({'ok': False, 'error': 'Kunne ikke slette'}, status=500)

    def _handle_meldingsvakt_paa_post(self):
        """
        Slå på push ved nye AO-meldinger for denne enheten (beta, se
        src/ao_meldingsvakt.py). Krever passordet: det gir vakten en egen
        innlogging og er samtykket. Passordet lagres ikke.
        """
        if not ao_meldingsvakt.AKTIV:
            self._send_json({'ok': False, 'error': 'Varsler om meldinger er ikke tilgjengelig ennå.'})
            return
        if not _rate_ok(_ao_login_hits, self._client_ip(), AO_LOGIN_MAX_PER_WINDOW, AO_LOGIN_WINDOW_SEC):
            self._send_json({'ok': False, 'error': 'For mange forsøk. Vent litt og prøv igjen.'}, status=429)
            return
        try:
            data = self._read_json_body()
            brukernavn = data.get('username')
            passord = data.get('password')
            endepunkt = data.get('endpoint')
            if not all(isinstance(v, str) for v in (brukernavn, passord, endepunkt)):
                self._send_json({'ok': False, 'error': 'Mangler brukernavn, passord eller enhet.'}, status=400)
                return
            ao_meldingsvakt.slaa_paa(brukernavn, passord, endepunkt, ao3=data.get('mode') == 'ao3')
            self._send_json({'ok': True})
        except ValueError as e:
            self._send_json({'ok': False, 'error': str(e)})
        except Exception as e:
            logger.warning(f'[MELDINGSVAKT] Påslag feilet: {type(e).__name__}')
            self._send_json({'ok': False, 'error': 'Fikk ikke kontakt med Artsobservasjoner. Prøv igjen senere.'})

    def _handle_meldingsvakt_av_post(self):
        """Slå av for denne enheten. Uten flere enheter slettes vaktens innlogging."""
        try:
            if not _rate_ok(_push_hits, self._client_ip(), PUSH_MAX_PER_WINDOW, PUSH_WINDOW_SEC):
                self._send_json({'ok': False}, status=429)
                return
            data = self._read_json_body()
            ao_meldingsvakt.slaa_av(data.get('endpoint'))
            self._send_json({'ok': True})
        except Exception as e:
            logger.warning(f'[MELDINGSVAKT] Avslag feilet: {e}')
            self._send_json({'ok': False, 'error': 'Kunne ikke slå av'}, status=500)

    def _handle_meldingsvakt_status_post(self):
        """`{aktiv, pause}` for denne enheten."""
        try:
            if not _rate_ok(_push_hits, self._client_ip(), PUSH_MAX_PER_WINDOW, PUSH_WINDOW_SEC):
                self._send_json({'aktiv': False, 'pause': False}, status=429)
                return
            data = self._read_json_body()
            endepunkt = data.get('endpoint')
            if not isinstance(endepunkt, str):
                self._send_json({'aktiv': False, 'pause': False})
                return
            self._send_json(ao_meldingsvakt.status_for(endepunkt))
        except Exception as e:
            logger.warning(f'[MELDINGSVAKT] Status feilet: {e}')
            self._send_json({'aktiv': False, 'pause': False})

    def _read_json_body(self):
        content_length = int(self.headers.get('Content-Length', 0))
        body = self.rfile.read(content_length).decode('utf-8') if content_length else '{}'
        return json.loads(body)

    def _handle_fellestur_post(self):
        """Opprett en ny fellestur — delt kladdebok for en gruppe på samme tur."""
        try:
            data = self._read_json_body()

            if not _rate_ok(_fellestur_hits, self._client_ip(), FELLESTUR_MAX_PER_WINDOW, FELLESTUR_WINDOW_SEC):
                self._send_json({'error': 'For mange forespørsler — prøv igjen om litt.'}, status=429)
                return

            result = fellestur_store.create_fellestur(
                navn=data.get('navn', ''),
                medobservatorer=data.get('medobservatorer', []),
            )
            if not result:
                self._send_json({'error': 'Kunne ikke opprette fellestur'}, status=500)
                return

            logger.info(f"[FELLESTUR] Ny fellestur {result['kode']}")
            self._send_json({'ok': True, 'kode': result['kode'], 'expiresTs': result['expiresTs']})
        except Exception as e:
            logger.error(f'[FELLESTUR] Feil ved oppretting: {e}')
            self._send_json({'error': 'Kunne ikke opprette fellestur'}, status=500)

    def _handle_fellestur_bli_med_post(self):
        """Bli med via kode; ukjent ekstern tur krever uttrykkelig bekreftelse."""
        try:
            data = self._read_json_body()
            if not isinstance(data, dict):
                self._send_json({'error': 'Ugyldig forespørsel'}, status=400)
                return
            if not _rate_ok(_fellestur_hits, self._client_ip(), FELLESTUR_MAX_PER_WINDOW, FELLESTUR_WINDOW_SEC):
                self._send_json({'error': 'For mange forespørsler — prøv igjen om litt.'}, status=429)
                return
            kode = data.get('kode')
            if not fellestur_store._gyldig_kode_format(kode):
                self._send_json({'error': 'Koden skal være 5 siffer.'}, status=400)
                return
            tur = fellestur_store.get_fellestur(kode)
            ubekreftet = not tur or (tur['opprinnelse'] == 'ekstern' and not tur['eksternBekreftet'])
            if ubekreftet and data.get('godtaUbekreftet') is not True:
                self._send_json({'error': 'Turen er ikke bekreftet. Kontroller koden med turfølget.'}, status=409)
                return
            if not tur:
                tur = fellestur_store.ensure_external_fellestur(kode)
            if not tur:
                self._send_json({'error': 'Kunne ikke koble til turen — prøv igjen.'}, status=500)
                return
            self._send_json({'ok': True, **tur})
        except json.JSONDecodeError:
            self._send_json({'error': 'Ugyldig forespørsel'}, status=400)
        except Exception as e:
            logger.error(f'[FELLESTUR] Feil ved påmelding med kode: {e}')
            self._send_json({'error': 'Kunne ikke koble til turen — prøv igjen.'}, status=500)

    def _handle_fellestur_oppdater_post(self):
        """Oppdater turnavn, medobservatører og/eller avsluttet-varsel — alle med koden kan gjøre dette."""
        try:
            data = self._read_json_body()

            if not _rate_ok(_fellestur_hits, self._client_ip(), FELLESTUR_MAX_PER_WINDOW, FELLESTUR_WINDOW_SEC):
                self._send_json({'error': 'For mange forespørsler — prøv igjen om litt.'}, status=429)
                return

            ok = fellestur_store.update_fellestur(
                data.get('kode', ''),
                navn=data.get('navn'),
                medobservatorer=data.get('medobservatorer'),
                avsluttet_av=data.get('avsluttetAv'),
            )
            self._send_json({'ok': ok}, status=200 if ok else 404)
        except Exception as e:
            logger.error(f'[FELLESTUR] Feil ved oppdatering av tur: {e}')
            self._send_json({'error': 'Kunne ikke oppdatere fellesturen'}, status=500)

    def _handle_fellestur_sync_post(self):
        """
        Anvend en batch med endringer (upserts + deletes) mot den delte
        loggen og returner hele turen. Erstatter de tidligere per-rad-
        endepunktene (fellestur-obs/-oppdater/-slett) — klienten sender nå
        en diff mot sist bekreftede server-tilstand i stedet.
        """
        try:
            data = self._read_json_body()

            if not _rate_ok(_fellestur_hits, self._client_ip(), FELLESTUR_MAX_PER_WINDOW, FELLESTUR_WINDOW_SEC):
                # Logges eksplisitt — i motsetning til andre feil her skrives denne
                # ALDRI til logger andre steder, og var usynlig da vi feilsøkte den
                # første gangen kvoten faktisk ble truffet i praksis.
                logger.warning(f"[FELLESTUR] Rate-limit truffet for {self._client_ip()} på fellestur-sync")
                self._send_json({'error': 'For mange forespørsler — prøv igjen om litt.'}, status=429)
                return

            kode = data.get('kode', '')
            registrert_av = data.get('registrertAv', '')
            peer_endringer = []
            resultat = fellestur_store.apply_sync(
                kode,
                upserts=data.get('upserts', []),
                deletes=data.get('deletes', []),
                registrert_av=registrert_av,
                on_event=lambda t, oid, obs: peer_endringer.append((t, oid, obs)),
            )
            if not resultat:
                self._send_json({'error': 'Fant ikke fellesturen, eller den er utløpt'}, status=404)
                return

            # Forwarding til konfigurerte providere (Feltlogg m.fl.) — no-op
            # uten providers-fil, kjører uansett på egen bakgrunnstråd og
            # blokkerer aldri dette svaret. Se src/fellestur_peer.py.
            if peer_endringer:
                try:
                    fellestur_peer.fan_out(kode, peer_endringer, resultat, registrert_av)
                except Exception as e:
                    logger.warning(f'[FELLESTUR-PEER] Feil ved fan-out: {e}')

            self._send_json({'ok': True, **resultat})
        except Exception as e:
            logger.error(f'[FELLESTUR] Feil ved synk: {e}')
            self._send_json({'error': 'Kunne ikke synke fellesturen'}, status=500)

    def _handle_fellestur_peer_events_post(self, kode):
        """
        Motta en batch federasjons-events fra en peer-server (f.eks.
        Feltlogg). Se src/fellestur_peer.py for kontraktsdetaljer.
        """
        logger.info('[FELLESTUR-PEER] Innkommende kall kode=%r ip=%r', kode[:64], self._client_ip()[:64])
        try:
            if not _rate_ok(_fellestur_peer_hits, self._client_ip(), FELLESTUR_PEER_MAX_PER_WINDOW, FELLESTUR_PEER_WINDOW_SEC):
                logger.warning('[FELLESTUR-PEER] Avvist kode=%r status=429: For mange forespørsler', kode[:64])
                self._send_json({'error': 'For mange forespørsler'}, status=429)
                return

            if not fellestur_peer.verify_inbound_token(self.headers.get('Authorization', '')):
                logger.warning('[FELLESTUR-PEER] Avvist kode=%r status=401: Ugyldig eller manglende token', kode[:64])
                self._send_json({'error': 'Ugyldig eller manglende token'}, status=401)
                return

            data = self._read_json_body()
            body, status = fellestur_peer.apply_peer_batch(kode, data.get('events'))
            events = data.get('events')
            logger.info(
                '[FELLESTUR-PEER] Resultat kode=%r status=%s hendelser=%s godtatt=%s seq=%s feil=%r',
                kode[:64], status, len(events) if isinstance(events, list) else '-',
                len(body.get('accepted', [])), body.get('seq', '-'), body.get('error', ''),
            )
            self._send_json(body, status=status)
        except json.JSONDecodeError:
            logger.warning('[FELLESTUR-PEER] Avvist kode=%r status=400: Ugyldig JSON', kode[:64])
            self._send_json({'error': 'Ugyldig JSON'}, status=400)
        except Exception as e:
            logger.error('[FELLESTUR-PEER] Feil ved mottak kode=%r status=500: %s', kode[:64], e)
            self._send_json({'error': 'Intern feil'}, status=500)

    def _handle_fellestur_get(self, parsed):
        """Hent turnavn, medobservatører og alle oppføringer — brukes til polling.

        Koden er bare 5 sifre (100 000 mulige) — uten kvote her er den ingen
        reell hemmelighet, bare en forsinkelse på millisekunder for noen som
        vil brute-force seg til en fremmed, aktiv fellestur.
        """
        if not _rate_ok(_fellestur_poll_hits, self._client_ip(), FELLESTUR_POLL_MAX_PER_WINDOW, FELLESTUR_POLL_WINDOW_SEC):
            self._send_json({'error': 'For mange forespørsler — prøv igjen senere.'}, status=429)
            return
        qs = parse_qs(parsed.query)
        kode = qs.get('kode', [''])[0].upper()
        tur = fellestur_store.get_fellestur(kode)
        if not tur:
            self._send_json({'error': 'Fant ikke fellesturen, eller den er utløpt'}, status=404)
            return
        self._send_json({'ok': True, **tur})

    def _handle_share_page(self, parsed):
        """Vis en delt observasjonsliste. Ukjent og utløpt lenke gir samme side."""
        slug = parsed.path[len('/d/'):].strip('/')
        share = share_store.get_share(slug)
        if not share:
            self._send_html_response(generate_share_missing_page(), status=404)
            return

        host = self.headers.get('Host', '')
        base_url = f'https://{host}' if host else ''
        self._send_html_response(generate_share_page(share, base_url=base_url))

    def _handle_feedback_post(self):
        """Ta imot en brukertilbakemelding (feil/ønske) fra anonym bruker."""
        try:
            content_length = int(self.headers.get('Content-Length', 0))
            body = self.rfile.read(content_length).decode('utf-8') if content_length else '{}'
            data = json.loads(body)

            # Honeypot: skjult felt som bare bots fyller ut. Later som alt gikk bra,
            # men lagrer ingenting.
            if (data.get('website') or '').strip():
                self._send_json({'ok': True, 'caseNo': feedback_store._generate_case_no()})
                return

            real_ip = self._client_ip()

            if not self._feedback_rate_ok(real_ip):
                self._send_json({'error': 'For mange innsendinger — prøv igjen senere.'}, status=429)
                return

            message = data.get('message', '')
            if not (message or '').strip():
                self._send_json({'error': 'Melding er påkrevd'}, status=400)
                return

            case_no = feedback_store.create_feedback(
                message=message,
                fb_type=data.get('type', 'annet'),
                email=data.get('email', ''),
                app_version=data.get('appVersion', ''),
                user_agent=self.headers.get('User-Agent', ''),
                ip=real_ip,
            )
            if not case_no:
                self._send_json({'error': 'Kunne ikke lagre tilbakemeldingen'}, status=500)
                return

            logger.info(f'[FEEDBACK] Ny sak {case_no} (type={data.get("type", "annet")})')

            # Send eier-varsel i bakgrunnen (best effort, no-op hvis ukonfigurert)
            # slik at brukerens svar ikke forsinkes av epost-utsending.
            ua_info = parse_user_agent(self.headers.get('User-Agent', ''))
            device = ' / '.join(v for v in (
                ua_info['device_type'], ua_info['os'], ua_info['browser']) if v and v != 'unknown')
            threading.Thread(
                target=email_notify.send_feedback_notification,
                kwargs={
                    'case_no': case_no,
                    'fb_type': data.get('type', 'annet'),
                    'message': (message or '').strip(),
                    'email': (data.get('email') or '').strip(),
                    'app_version': (data.get('appVersion') or '').strip(),
                    'device': device,
                },
                daemon=True,
            ).start()

            self._send_json({'ok': True, 'caseNo': case_no})
        except (json.JSONDecodeError, ValueError) as e:
            self._send_json({'error': f'Ugyldig forespørsel: {e}'}, status=400)
        except Exception as e:
            logger.error(f'[FEEDBACK] Feil: {e}')
            self._send_json({'error': 'Server-feil'}, status=500)

    def _handle_feedback_status_post(self, parsed):
        """Oppdater status på en sak (key-beskyttet admin-handling)."""
        qs = parse_qs(parsed.query)
        if not adminsti.sti_stemmer(qs.get('s', [''])[0]):
            self._send_json({'error': 'Ugyldig adresse'}, status=404)
            return
        try:
            content_length = int(self.headers.get('Content-Length', 0))
            data = json.loads(self.rfile.read(content_length).decode('utf-8')) if content_length else {}
            ok = feedback_store.set_status(data.get('caseNo', ''), data.get('status', ''))
            self._send_json({'ok': ok}, status=200 if ok else 400)
        except Exception as e:
            self._send_json({'error': f'Ugyldig forespørsel: {e}'}, status=400)

    def _handle_ao_queue_count_post(self):
        """
        Hvor mange funn ligger allerede til gjennomgang («Kontroller funn») hos AO?

        Brukes til å varsle brukeren FØR sending om at køen ikke er tom, slik at det er
        synlig hva scoped publisering vil skåne (se `post_with_curl` og
        `docs/ao-publish-selective-capture.md`). Ren opplysning — påvirker ikke selve
        sendingen, som teller køen på nytt når den faktisk kjører.

        Svarer `{'count': N}`, eller `{'count': None}` hvis AO ikke kunne spørres. `None`
        betyr «vet ikke», IKKE «tom» — frontend skal ikke si «køen er tom» på et None.
        Følger ekstern-API-konvensjonen: aldri 500 ut til klienten, kun degradert svar.
        """
        try:
            content_length = int(self.headers.get('Content-Length', 0))
            data = json.loads(self.rfile.read(content_length).decode('utf-8'))
            if data.get('mode') == 'ao3':
                self._send_json(self._oppslag_via_ao3(data, hent_koantall_ao3, {'count': None}), status=200)
                return
            login_token = data.get('loginToken')
            auth_cookie = data.get('authCookie')

            if not login_token or not auth_cookie:
                self._send_json({'count': None}, status=200)
                return

            count = number_of_sightings_submitted(login_token, auth_cookie)
            self._send_json({'count': count}, status=200)
        except Exception as e:
            logger.error(f'[AO-QUEUE] Kunne ikke hente kø-antall: {e}')
            self._send_json({'count': None}, status=200)

    def _handle_ao_projects_post(self):
        """
        Prosjekter brukeren kan knytte et funn til, for prosjektvelgeren i detaljvinduet.
        Body: `{loginToken, authCookie, search}`. Tomt søk gir brukerens egne prosjekter.

        Svarer `{'projects': [{id, name, mine}], 'needsLogin': bool}`, se
        src/ao_projects.py. Uinnlogget eller AO-feil gir tom liste, aldri 500.
        """
        try:
            data = self._read_json_body()
            if data.get('mode') == 'ao3':
                sok = str(data.get('search') or '')
                self._send_json(self._oppslag_via_ao3(
                    data, lambda e, p: hent_prosjekter_ao3(e, p, sok), {'projects': [], 'needsLogin': False}), status=200)
                return
            login_token = data.get('loginToken')
            auth_cookie = data.get('authCookie')
            if not login_token or not auth_cookie:
                self._send_json({'projects': [], 'needsLogin': True}, status=200)
                return
            self._send_json(hent_prosjekter(login_token, auth_cookie, str(data.get('search') or '')),
                            status=200)
        except Exception as e:
            logger.error(f'[AO-PROSJEKT] Kunne ikke hente prosjekter: {e}')
            self._send_json({'projects': [], 'needsLogin': False}, status=200)

    def _med_ao_fornyelse(self, login_token, auth_cookie, hent):
        """
        Kjør `hent(auth_cookie)`. Svarer den needsLogin (død sesjon), fornyes sesjonen
        ÉN gang med logintokenet (`_full_relogin`, med gjenbruks-cachen) og kallet
        prøves på nytt. Returnerer `(resultat, fornyet_cookie, fornyet_token)`;
        de to siste sendes til klienten så den lagrer dem.

        Fornyelsen skjer bare når AO faktisk sier at sesjonen er død — kallene dette
        brukes til kjører ved hver sidevisning, og en forhåndssjekk ville doblet
        trafikken mot AO.
        """
        resultat = hent(auth_cookie)
        if not (isinstance(resultat, dict) and resultat.get('needsLogin')) or not login_token:
            return resultat, None, None
        from src.api_handlers import _full_relogin
        user_id = login_token.split(':')[0] if ':' in login_token else None
        ny_cookie, nytt_token = _full_relogin(user_id, login_token, client_ip=self._client_ip())
        if not ny_cookie:
            return {'needsLogin': True}, None, nytt_token
        return hent(ny_cookie), ny_cookie, nytt_token

    @staticmethod
    def _legg_til_fornyelse(svar, cookie, token):
        if cookie:
            svar['refreshedAuthCookie'] = cookie
        if token:
            svar['refreshedLoginToken'] = token
        return svar

    def _handle_ao_fornavn_post(self):
        """Fornavnet til kontomerket i toppraden (src/ao_fornavn.py). `null` = vet ikke. Aldri 500."""
        tomt = {'fornavn': None}
        try:
            data = self._read_json_body()
            if data.get('mode') == 'ao3':
                self._send_json(self._konto_via_ao3(data, hent_fornavn_ao3, tomt), status=200)
                return
            login_token, auth_cookie = data.get('loginToken'), data.get('authCookie')
            if not login_token or not auth_cookie:
                self._send_json(tomt, status=200)
                return
            svar, cookie, token = self._med_ao_fornyelse(
                login_token, auth_cookie, lambda ac: hent_fornavn(login_token, ac))
            self._send_json(self._legg_til_fornyelse({**tomt, **(svar or {})}, cookie, token), status=200)
        except Exception as e:
            logger.error(f'[FORNAVN] Kunne ikke hente fornavnet: {type(e).__name__}')
            self._send_json(tomt, status=200)

    def _handle_ao_my_species_stats_post(self):
        """
        Brukerens egne arts-tall hos AO (kun Fugler denne runden) — antall
        arter totalt og i inneværende år, se src/ao_species_stats.py.

        Svarer `{'fuglerTotalt': N, 'fuglerIAr': N}`, eller begge `None` hvis
        AO ikke kunne spørres. Følger ekstern-API-konvensjonen: aldri 500 ut
        til klienten, kun degradert svar.
        """
        try:
            data = self._read_json_body()
            if data.get('mode') == 'ao3':
                self._send_json(self._konto_via_ao3(
                    data, hent_artstall_ao3, {'fuglerTotalt': None, 'fuglerIAr': None}), status=200)
                return
            login_token = data.get('loginToken')
            auth_cookie = data.get('authCookie')

            if not login_token or not auth_cookie:
                self._send_json({'fuglerTotalt': None, 'fuglerIAr': None}, status=200)
                return

            result, cookie, token = self._med_ao_fornyelse(
                login_token, auth_cookie, lambda ac: hent_mine_artstall(login_token, ac))
            if result is None:
                result = {'fuglerTotalt': None, 'fuglerIAr': None}
            elif result.get('needsLogin'):
                result = {'fuglerTotalt': None, 'fuglerIAr': None, 'needsLogin': True}
            self._send_json(self._legg_til_fornyelse(result, cookie, token), status=200)
        except Exception as e:
            logger.error(f'[ARTSTALL] Kunne ikke hente arts-tall: {e}')
            self._send_json({'fuglerTotalt': None, 'fuglerIAr': None}, status=200)

    def _handle_ao_my_species_list_post(self):
        """
        Brukerens fuglearter hos AO, alle år eller ett år (`aar`), se
        `hent_mine_arter` i src/ao_species_stats.py. Brukes av /arter.html.

        Svarer `{'arter': [...]}`, `{'arter': [], 'needsLogin': True}` ved utløpt
        sesjon, eller `{'arter': None}` hvis AO ikke kunne spørres. Aldri 500.
        """
        try:
            data = self._read_json_body()
            login_token = data.get('loginToken')
            auth_cookie = data.get('authCookie')
            aar = data.get('aar')
            if aar is not None and not (isinstance(aar, int) and 2000 <= aar <= 2100):
                self._send_json({'arter': None, 'error': 'Ugyldig år'}, status=400)
                return
            if data.get('mode') == 'ao3':
                self._send_json(self._konto_via_ao3(
                    data, lambda e, p: hent_arter_ao3(e, p, aar), {'arter': None}), status=200)
                return
            if not login_token or not auth_cookie:
                self._send_json({'arter': [], 'needsLogin': True}, status=200)
                return
            result, cookie, token = self._med_ao_fornyelse(
                login_token, auth_cookie, lambda ac: hent_mine_arter(login_token, ac, aar=aar))
            if result is None:
                result = {'arter': None}
            elif result.get('needsLogin'):
                result = {'arter': [], 'needsLogin': True}
            self._send_json(self._legg_til_fornyelse(result, cookie, token), status=200)
        except Exception as e:
            logger.error(f'[ARTSLISTE] Kunne ikke hente arter: {e}')
            self._send_json({'arter': None}, status=200)

    def _handle_ao_messages_post(self):
        """
        Hvor mange uleste meldinger og driftsvarsler brukeren har hos AO.

        Rent opplysende — samme tall AOs eget sideskall allerede viser (det kjører
        dette kallet på hver side, se `fetch_new_notifications`). Brukes til å
        synliggjøre at Artsobservasjoner har noe å si, for brukere som sjelden er
        innom AO lenger siden Enkel-AO dekker hele feltarbeidet.

        Svarer `{'nyeMeldinger': N, 'nyeVarsler': N}`, eller begge `None` hvis AO
        ikke kunne spørres. Følger ekstern-API-konvensjonen: aldri 500 ut til klienten.
        """
        try:
            data = self._read_json_body()
            if data.get('mode') == 'ao3':
                self._send_json(self._konto_via_ao3(
                    data, hent_uleste_ao3, {'nyeMeldinger': None, 'nyeVarsler': None}), status=200)
                return
            login_token = data.get('loginToken')
            auth_cookie = data.get('authCookie')

            if not login_token or not auth_cookie:
                self._send_json({'nyeMeldinger': None, 'nyeVarsler': None}, status=200)
                return

            result, cookie, token = self._med_ao_fornyelse(
                login_token, auth_cookie, lambda ac: fetch_new_notifications(login_token, ac))
            if result is None:
                result = {'nyeMeldinger': None, 'nyeVarsler': None}
            elif result.get('needsLogin'):
                result = {'nyeMeldinger': None, 'nyeVarsler': None, 'needsLogin': True}
            self._send_json(self._legg_til_fornyelse(result, cookie, token), status=200)
        except Exception as e:
            logger.error(f'[AO-MELDINGER] Kunne ikke hente meldingstall: {e}')
            self._send_json({'nyeMeldinger': None, 'nyeVarsler': None}, status=200)

    def _handle_ao_messages_preview_post(self):
        """
        Kort forhåndsvisning (emne, avsender, dato) av de nyeste radene i AOs
        Innboks - for nysgjerrige brukere som vil se NOE uten å gå til AO.

        I MOTSETNING til `/api/ao-messages`: dette er en tyngre, EKSPLISITT
        handling (full HTML-sidelasting hos AO), ikke noe som skal kalles i
        bakgrunnen eller på et tidsintervall. Frontend skal kun kalle dette
        når brukeren selv ber om å se innholdet - se docs/ao-meldinger.md om
        hvorfor (sidevisning kan ha bieffekter hos AO).

        Svarer `{'meldinger': [...]}`, eller `{'meldinger': None}` hvis AO
        ikke kunne spørres eller siden ikke kunne tolkes. Følger
        ekstern-API-konvensjonen: aldri 500 ut til klienten.
        """
        try:
            data = self._read_json_body()
            if data.get('mode') == 'ao3':
                self._send_json(self._konto_via_ao3(data, hent_innboks_ao3, {'meldinger': None}), status=200)
                return
            login_token = data.get('loginToken')
            auth_cookie = data.get('authCookie')

            if not login_token or not auth_cookie:
                self._send_json({'meldinger': None}, status=200)
                return

            meldinger = fetch_ao_inbox_preview(login_token, auth_cookie)
            self._send_json({'meldinger': meldinger}, status=200)
        except Exception as e:
            logger.error(f'[AO-MELDINGER] Kunne ikke hente forhåndsvisning: {e}')
            self._send_json({'meldinger': None}, status=200)

    def _handle_ao_conversation_latest_post(self):
        """
        Siste innlegg (menneskeskrevet eller automatisk statusendring) i én
        AO-samtaletråd - selve meldingsteksten Innboks-forhåndsvisningen
        over ikke har (den har kun emnet, ikke innholdet).

        `samtaleId` valideres HER, FØR fetch-funksjonen i det hele tatt
        kalles, som et eget sikkerhetslag mot SSRF - i tillegg til
        valideringen i fetch_ao_conversation_latest_message selv. Klienten
        skal ALDRI kunne sende en vilkårlig URL; kun et rent, positivt
        heltall, som serveren selv bygger AO-URL-en fra.

        Samme forsiktighet som forhåndsvisningen: EKSPLISITT handling, ikke
        noe frontend kaller automatisk - se docs/ao-meldinger.md.

        Svarer `{'melding': {...}}`, eller `{'melding': None}` ved
        feil/uinnlogget/ugyldig id. Følger ekstern-API-konvensjonen: aldri
        500 ut til klienten.
        """
        try:
            data = self._read_json_body()
            login_token = data.get('loginToken')
            auth_cookie = data.get('authCookie')
            samtale_id = data.get('samtaleId')

            if (not isinstance(samtale_id, int) or isinstance(samtale_id, bool)
                    or samtale_id < 1):
                self._send_json({'melding': None}, status=200)
                return
            if data.get('mode') == 'ao3':
                self._send_json(self._konto_via_ao3(
                    data, lambda e, p: hent_siste_melding_ao3(e, p, samtale_id), {'melding': None}), status=200)
                return
            if not login_token or not auth_cookie:
                self._send_json({'melding': None}, status=200)
                return

            melding = fetch_ao_conversation_latest_message(login_token, auth_cookie, samtale_id)
            self._send_json({'melding': melding}, status=200)
        except Exception as e:
            logger.error(f'[AO-MELDINGER] Kunne ikke hente samtaleinnhold: {e}')
            self._send_json({'melding': None}, status=200)

    def _handle_ao_notifications_preview_post(self):
        """
        Kort forhåndsvisning av AOs Driftsmeldinger - avsender, FULL tekst
        (ikke bare et emne, ulikt Innboks) og tidspunkt, for nysgjerrige
        brukere som vil se NOE uten å gå til AO.

        **Viktig bieffekt:** dette kallet gjør nøyaktig samme HTTP-forespørsel
        som en vanlig sidevisning, og å ÅPNE denne AO-siden markerer varsler
        som lest (bekreftet 20.11.2026, se docs/ao-meldinger.md). Frontend
        skal KUN kalle dette fra en eksplisitt brukerhandling, og tydelig
        varsle om at badge-tallet kan forsvinne som følge av det - se samme
        forsiktighet i `/api/ao-messages-preview`.

        Svarer `{'meldinger': [...]}`, eller `{'meldinger': None}` hvis AO
        ikke kunne spørres eller siden ikke kunne tolkes. Følger
        ekstern-API-konvensjonen: aldri 500 ut til klienten.
        """
        try:
            data = self._read_json_body()
            if data.get('mode') == 'ao3':
                self._send_json(self._konto_via_ao3(data, hent_varsler_ao3, {'meldinger': None}), status=200)
                return
            login_token = data.get('loginToken')
            auth_cookie = data.get('authCookie')

            if not login_token or not auth_cookie:
                self._send_json({'meldinger': None}, status=200)
                return

            meldinger = fetch_ao_notifications_preview(login_token, auth_cookie)
            self._send_json({'meldinger': meldinger}, status=200)
        except Exception as e:
            logger.error(f'[AO-MELDINGER] Kunne ikke hente driftsmelding-forhåndsvisning: {e}')
            self._send_json({'meldinger': None}, status=200)

    def _handle_ao_my_sightings_post(self):
        """
        Brukerens EGNE publiserte funn hos AO, nyeste først.

        Gjør «Tidligere sendt» uavhengig av hvilken enhet funnene ble sendt fra:
        lista bor hos AO, så mobilen i felt og PC-en hjemme ser det samme. Dekker
        også funn registrert utenom appen, og overlever bytte av telefon.

        Svarer `{'sightings': [...]}`. Uinnlogget bruker eller AO-feil gir en tom
        liste med status 200 — aldri 500, jf. ekstern-API-konvensjonen.
        """
        try:
            data = self._read_json_body()
            if data.get('mode') == 'ao3':
                self._send_json(self._egne_funn_via_ao3(data), status=200)
                return
            login_token = data.get('loginToken')
            auth_cookie = data.get('authCookie')

            if not login_token or not auth_cookie:
                self._send_json({'sightings': [], 'total': 0, 'truncated': False,
                                 'needsLogin': True}, status=200)
                return

            # `days` kommer fra klienten. Alt som ikke er et tall faller tilbake til
            # standardvinduet i stedet for å velte kallet lenger nede.
            try:
                days = int(data.get('days') or 14)
            except (TypeError, ValueError):
                days = 14

            result = fetch_my_sightings(login_token, auth_cookie, days=days)
            logger.info(f'[AO-FUNN] Hentet {len(result["sightings"])} egne funn fra AO')
            self._send_json(result, status=200)
        except Exception as e:
            logger.error(f'[AO-FUNN] Kunne ikke hente egne funn: {e}')
            self._send_json({'sightings': [], 'total': 0, 'truncated': False, 'feilet': True}, status=200)

    def _konto_via_ao3(self, data, hent, tomt, hits=None, maks=AO3_KONTO_MAX_PER_WINDOW):
        """Som `_egne_funn_via_ao3`: e-post og passord følger kallet og lagres aldri. `tomt` = vet ikke."""
        epost, passord = data.get('username'), data.get('password')
        if not isinstance(epost, str) or '@' not in epost or not isinstance(passord, str) or not passord:
            return {**tomt, 'needsLogin': True}
        if not _rate_ok(_ao3_konto_hits if hits is None else hits, self._client_ip(), maks, AO_LOGIN_WINDOW_SEC):
            return tomt
        return {**tomt, **(hent(epost.strip(), passord) or {})}

    def _oppslag_via_ao3(self, data, hent, tomt):
        return self._konto_via_ao3(data, hent, tomt, _ao3_oppslag_hits, AO3_OPPSLAG_MAX_PER_WINDOW)

    def _endre_via_ao3(self, data, handling):
        """Kjør `handling(epost, passord, funn_id)` mot AO 3. Svarformen er den samme som AO2-veien."""
        epost, passord = data.get('username'), data.get('password')
        if not isinstance(epost, str) or '@' not in epost or not isinstance(passord, str) or not passord:
            return {'ok': False, 'needsLogin': True, 'error': 'Du må være innlogget på Artsobservasjoner'}
        if not _rate_ok(_ao3_endre_hits, self._client_ip(), AO3_ENDRE_MAX_PER_WINDOW, AO_LOGIN_WINDOW_SEC):
            return {'ok': False, 'error': 'For mange endringer på kort tid. Ingenting er endret. Vent litt og prøv igjen.'}
        return handling(epost.strip(), passord, data.get('sightingId'))

    def _egne_funn_via_ao3(self, data):
        """AO 3 har ingen tokens hos klienten, så e-post og passord følger kallet. Lagres aldri."""
        tomt = {'sightings': [], 'total': 0, 'truncated': False, 'via': 'ao3'}
        epost, passord = data.get('username'), data.get('password')
        if not isinstance(epost, str) or '@' not in epost or not isinstance(passord, str) or not passord:
            return {**tomt, 'needsLogin': True}
        if not _rate_ok(_ao3_funn_hits, self._client_ip(), AO3_FUNN_MAX_PER_WINDOW, AO_LOGIN_WINDOW_SEC):
            return {**tomt, 'degradert': True}
        try:
            days = int(data.get('days') or 14)
        except (TypeError, ValueError):
            days = 14
        resultat = fetch_my_sightings_ao3(epost.strip(), passord, days=days)
        logger.info('[AO3-FUNN] Hentet %d egne funn fra AO 3 (dager=%d, degradert=%s)',
                    len(resultat['sightings']), days, resultat.get('degradert', False))
        return resultat

    def _handle_ao_remove_me_post(self):
        """Fjern gjeldende bruker som medobservatør, aldri rapportøren."""
        try:
            data = self._read_json_body()
            valg = {'expected_group': data['expectedGroup']} if 'expectedGroup' in data else {}
            self._send_json(fjern_meg(data.get('loginToken'), data.get('authCookie'),
                                      data.get('sightingId'), **valg), status=200)
        except Exception as exc:
            logger.warning('[AO-OBSERVATOER] Forespørselen feilet: %s', type(exc).__name__)
            self._send_json({'ok': False, 'error': 'Kunne ikke behandle forespørselen.'},
                            status=200)

    def _handle_ao_coobserver_setup_post(self):
        """Les observatører uten å åpne eksisterende funn for redigering."""
        try:
            data = self._read_json_body()
            if data.get('mode') == 'ao3':
                self._send_json(self._endre_via_ao3(data, lambda *a: medobservatorer_klar_ao3(
                    *a, data.get('expectedGroup'))))
                return
            self._send_json(observer_setup(data.get('loginToken'), data.get('authCookie'),
                                           data.get('sightingId'), data.get('expectedGroup')),
                            status=200)
        except Exception:
            self._send_json({'ok': False, 'error': 'Kunne ikke lese observatørvalgene.'}, status=200)

    def _handle_ao_delete_sighting_post(self):
        """Slett bare egne funn; rolle og tillatelse kontrolleres hos AO."""
        try:
            data = self._read_json_body()
            if data.get('mode') == 'ao3':
                self._send_json(self._endre_via_ao3(data, lambda *a: slett_funn_ao3(*a, data.get('expectedGroup'))))
                return
            valg = {'expected_group': data['expectedGroup']} if 'expectedGroup' in data else {}
            self._send_json(slett_funn(data.get('loginToken'), data.get('authCookie'),
                                       data.get('sightingId'), **valg), status=200)
        except Exception as exc:
            logger.warning('[AO-SLETT] Forespørselen feilet: %s', type(exc).__name__)
            self._send_json({'ok': False, 'error': 'Kunne ikke behandle forespørselen.'},
                            status=200)

    # ---------------------------------------------------------------
    # Endring av et publisert funn hos AO
    # ---------------------------------------------------------------
    # Å ÅPNE redigeringsskjemaet gjør funnet UPUBLISERT med én gang hos AO —
    # det er usynlig for alle andre inntil det publiseres igjen. Det kan vi
    # ikke gjøre noe med (det er AOs egen oppførsel), men VI bestemmer NÅR det
    # skjer: `/api/ao-sighting-details` er rent lesende og åpner ALDRI
    # skjemaet, mens `/api/ao-sighting-save` gjør åpning+lagring+publisering i
    # ÉTT sammenhengende kall (`ao_edit.rediger_atomisk()`) — funnet er aldri
    # upublisert mens en bruker sitter og venter i et grensesnitt, bare i
    # millisekundene et serverkall tar. Det fjerner behovet for et eget
    # «avbryt åpningen»-endepunkt: det finnes ingen åpen, upublisert
    # mellomtilstand å angre fra klientens side lenger.
    #
    # Full bakgrunn: docs/ao-rediger-maling-2026-10-26.md

    def _ao_edit_legitimasjon(self, data):
        """Hent tokens fra bodyen, eller svar needsLogin. Returnerer None hvis ikke OK."""
        login_token = data.get('loginToken')
        auth_cookie = data.get('authCookie')
        if not login_token or not auth_cookie:
            self._send_json({'ok': False, 'needsLogin': True}, status=200)
            return None
        return login_token, auth_cookie

    def _handle_ao_sighting_details_post(self):
        """
        Les funnets nåværende detaljer — rent lesende, åpner ALDRI AOs skjema.

        Funnet forblir publisert og synlig for andre gjennom hele kallet. Brukt
        til å fylle «Endre funn»-modalen FØR brukeren har bestemt seg for noe.
        """
        try:
            data = self._read_json_body()
            if data.get('mode') == 'ao3':
                self._send_json(self._endre_via_ao3(data, hent_detaljer_ao3))
                return
            cred = self._ao_edit_legitimasjon(data)
            if not cred:
                return
            login_token, auth_cookie = cred

            sighting_id = data.get('sightingId')
            if not sighting_id:
                self._send_json({'ok': False, 'error': 'sightingId mangler'}, status=200)
                return

            rad = fetch_raw_row(login_token, auth_cookie, sighting_id)
            if not rad:
                self._send_json({'ok': False,
                                 'error': 'Fant ikke funnet blant dine egne funn hos AO.'},
                                status=200)
                return

            rapportor = str(rad.get('ReporterUserAlias') or '').casefold()
            self._send_json({'ok': True, 'funn': ao_edit.funn_fra_rad(rad),
                             'coobservers': [o for o in observere_fra_rad(rad)
                                             if o['alias'].casefold() != rapportor]},
                            status=200)
        except ao_edit.AoSessionExpired:
            self._send_json({'ok': False, 'needsLogin': True,
                             'error': 'Sesjonen mot Artsobservasjoner er utløpt.'},
                            status=200)
        except Exception as e:
            logger.error(f'[AO-EDIT] Kunne ikke hente funnets detaljer: {e}')
            borte = isinstance(e, httpx.RequestError)
            self._send_json({'ok': False, 'error': 'Artsobservasjoner svarer ikke akkurat nå. Prøv igjen senere.'
                             if borte else str(e)}, status=200)

    def _handle_ao_sighting_save_post(self):
        """
        Åpne, lagre og publiser funnet — i ett sammenhengende kall.

        Funnet er upublisert KUN innenfor dette kallet (se `ao_edit.rediger_atomisk()`),
        aldri mens en bruker venter i et grensesnitt. `bekreftet` er AOs eget
        svar på om endringen tok — ikke vår antakelse. Den har tre tilstander:
        `True`, `False`, og `None` for «vet ikke».
        """
        try:
            data = self._read_json_body()
            if data.get('mode') == 'ao3':
                endringer = {k: v for k, v in (data.get('endringer') or {}).items() if v is not None}
                self._send_json(self._endre_via_ao3(data, lambda *a: lagre_endring_ao3(
                    *a, endringer, data.get('expectedGroup'))))
                return

            # Bygg bodyen og rapporter den uten å poste — rent lokalt, ingen
            # AO-kontakt. For feilsøking av HTML-rekonstruksjonen mot et
            # skjema utvikleren selv limer inn, der et avvik ellers bare viser
            # seg som en HTTP 500 fra Save uten noen forklaring.
            if data.get('dryRun'):
                form_html = data.get('formHtml')
                if not form_html:
                    self._send_json({'ok': False, 'error': 'formHtml mangler for dryRun'},
                                    status=200)
                    return
                endringer = {k: v for k, v in (data.get('endringer') or {}).items()
                             if v is not None}
                body = ao_edit.bygg_save_body(form_html, data.get('funn') or {}, endringer)
                self._send_json({
                    'ok': True, 'dryRun': True,
                    'entries': len(body),
                    'unike': len({n for n, _ in body}),
                    'navn': [n for n, _ in body],
                    'dubletter': sorted(
                        n for n in {k for k, _ in body}
                        if sum(1 for k, _ in body if k == n) > 1),
                    'noekkelverdier': {
                        kort: [v for n, v in body if n == fullt]
                        for kort, fullt in [
                            ('Quantity', ao_edit._S + 'Quantity'),
                            ('Activity', ao_edit._S + 'Activity'),
                            ('Taxon', ao_edit._S + 'Taxon'),
                            ('StartDate', ao_edit._S + 'StartDate'),
                            ('SiteId', ao_edit._V + 'SelectedSite.Id'),
                            ('TempSightings', ao_edit._V + 'SelectedTempSightings'),
                            ('siteName', 'selectedSiteName'),
                        ]},
                }, status=200)
                return

            cred = self._ao_edit_legitimasjon(data)
            if not cred:
                return
            login_token, auth_cookie = cred

            sighting_id = data.get('sightingId')
            if not sighting_id:
                self._send_json({'ok': False, 'error': 'sightingId mangler'}, status=200)
                return

            endringer = {k: v for k, v in (data.get('endringer') or {}).items()
                         if v is not None}

            # Funnets egne data hentes FRISKT her, ikke gjenbrukt fra en
            # tidligere /api/ao-sighting-details-respons klienten måtte ha
            # mellomlagret — unngår å bygge videre på noe som kan ha blitt
            # utdatert mens brukeren så på modalen.
            rad = fetch_raw_row(login_token, auth_cookie, sighting_id)
            if not rad:
                self._send_json({'ok': False,
                                 'error': 'Fant ikke funnet blant dine egne funn hos AO.'},
                                status=200)
                return
            if not er_rapportor(rad):
                self._send_json({'ok': False,
                                 'error': 'Bare rapportøren kan endre dette funnet.'},
                                status=200)
                return
            if not gjelder_gruppe(rad, data.get('expectedGroup')):
                self._send_json({'ok': False,
                                 'error': 'Funnet tilhører ikke lenger valgt sted og dato. Ingen endring er sendt.'},
                                status=200)
                return
            funn = ao_edit.funn_fra_rad(rad)

            with ao_edit.ny_klient(login_token, auth_cookie) as client:
                kø = ao_edit.ko_rader(client)
                if kø:
                    self._send_json({
                        'ok': False, 'queueNotEmpty': True, 'queueCount': len(kø),
                        'error': (f'Du har {len(kø)} funn som venter på publisering hos '
                                  'Artsobservasjoner. Publiser dem først — ellers kan '
                                  'redigering her påvirke dem.')}, status=200)
                    return

                if 'coobservers' in endringer:
                    # Bruker-ID-ene slås opp HER, før funnet åpnes: bygg_save_body()
                    # gjør ingen nettverkskall. Dicten bygges på nytt, så klienten
                    # aldri kan sende egne ID-er.
                    ao_edit.valider_medobs_endring(endringer['coobservers'])
                    aliaser = valider_aliaser(endringer['coobservers']['aliases'])
                    rapportor = str(rad.get('ReporterUserAlias') or '').casefold()
                    treff = [slaa_opp_alias(client, a) for a in aliaser
                             if a.casefold() != rapportor]
                    endringer['coobservers'] = {
                        'mode': endringer['coobservers']['mode'],
                        'aliases': [t['alias'] for t in treff],
                        'ids': [t['id'] for t in treff],
                    }

                res = ao_edit.rediger_atomisk(
                    client, sighting_id, funn, endringer,
                    hent_rad=lambda sid: fetch_raw_row(login_token, auth_cookie, sid))

            logger.info(f'[AO-EDIT] Lagret funn {sighting_id}, '
                        f'bekreftet={res.get("bekreftet")}')
            self._send_json(res, status=200)
        except ao_edit.AoSessionExpired:
            self._send_json({'ok': False, 'needsLogin': True,
                             'error': 'Sesjonen mot Artsobservasjoner er utløpt.'},
                            status=200)
        except Exception as e:
            logger.error(f'[AO-EDIT] Lagring feilet: {e}')
            self._send_json({'ok': False, 'error': str(e)}, status=200)

    def _handle_ao_upload_image_post(self):
        """
        Legg et bilde på et funn som allerede er publisert hos AO.

        Brukes fra «Tidligere sendt» når brukeren kommer hjem med bilder fra kamera
        til funn som ble rapportert fra mobilen i felt. Egen flyt fra bildene som
        følger med selve sendingen (`post_with_curl`), som må skje mens funnet ligger
        i gjennomgangskøen.

        Svarer alltid 200 med `{'ok': bool}` — en feil her er brukerens å forholde seg
        til, ikke en serverfeil, og skal vises som tekst i grensesnittet.
        """
        try:
            # Taket på hele bodyen (MAX_UPLOAD_BODY_BYTES) håndheves i do_POST før
            # noe leses, se _MAX_BODY_PER_PATH.
            data = self._read_json_body()
            sighting_id = data.get('sightingId')
            photo = data.get('photo')
            login_token = data.get('loginToken')
            auth_cookie = data.get('authCookie')
            media_license = str(data.get('mediaLicense') or '10')
            ao3 = data.get('mode') == 'ao3'

            if not ao3 and (not login_token or not auth_cookie):
                self._send_json({'ok': False, 'error': 'Du må være innlogget på Artsobservasjoner'})
                return

            if not sighting_id or not photo:
                self._send_json({'ok': False, 'error': 'Mangler funn-ID eller bilde'})
                return

            if len(photo) > MAX_UPLOAD_PHOTO_CHARS:
                self._send_json({'ok': False, 'error': 'Bildet er for stort'})
                return

            if ao3:
                result = self._endre_via_ao3(data, lambda *a: legg_til_bilde_ao3(*a, photo))
            else:
                result = upload_photo_to_published_sighting(
                    sighting_id, photo, login_token, auth_cookie, media_license=media_license)

            if result.get('ok'):
                logger.info(f'[AO-BILDE] Bilde lagt på funn {sighting_id}')
                # Telles serverside, ikke i frontend: da er det faktiske opplastinger
                # til AO som telles, ikke knappetrykk som kanskje feilet.
                stats_store.log_export(stats_store.BILDE_ETTERPA)
            else:
                logger.warning(f'[AO-BILDE] Funn {sighting_id}: {result.get("error")}')
            self._send_json(result)
        except Exception as e:
            logger.error(f'[AO-BILDE] Uventet feil ved bildeopplasting: {e}')
            self._send_json({'ok': False, 'error': 'Kunne ikke laste opp bildet'})

    def _handle_ao3_import_post(self, lengde):
        """Bruk AO3 ved en bekreftet driftsfeil før AO2-importen."""
        if not _rate_ok(_ao_login_hits, self._client_ip(), AO_LOGIN_MAX_PER_WINDOW, AO_LOGIN_WINDOW_SEC):
            self._send_json({'success': False, 'code': 'ao3_manual'}, status=429)
            return
        try:
            data = json.loads(self.rfile.read(lengde))
            epost = data['username'].strip()
            passord = data['password']
            observasjoner = data['observations']
            if ('@' not in epost or not isinstance(passord, str) or not passord
                    or not isinstance(observasjoner, list) or not observasjoner):
                raise ValueError
        except (ValueError, TypeError, KeyError, AttributeError):
            self._send_json({'success': False, 'code': 'ao3_manual'}, status=400)
            return

        konto = epost.casefold()
        with _ao3_sending_laas:
            sender_allerede = konto in _aktive_ao3_sendinger
            if not sender_allerede:
                _aktive_ao3_sendinger.add(konto)
        if sender_allerede:
            self._send_json({'success': False, 'code': 'ao3_unconfirmed'}, status=409)
            return
        try:
            valg = {'eier': data['arbeidslisteEier']} if data.get('arbeidslisteEier') is not None else {}
            resultat = send_via_ao3(epost, passord, observasjoner, **valg)
        finally:
            with _ao3_sending_laas:
                _aktive_ao3_sendinger.remove(konto)
        if resultat['success']:
            logger.info('[AO3-RESERVE] AO3 bekreftet publisering av %d funn.', resultat['count'])
            _tell_bilder_ved_sending(observasjoner, resultat)
        else:
            logger.warning('[AO3-RESERVE] Direkte AO3-sending: %s.', resultat['code'])
        self._send_json(resultat)

    def _handle_ao_import_post(self):
        """Håndter direkte posting av observasjoner til AO (kun for eier)."""
        # Les request body
        try:
            content_length = int(self.headers.get('Content-Length', 0))
            body = self.rfile.read(content_length).decode('utf-8')
            data = json.loads(body)
            observations = data.get('observations', [])
            login_token = data.get('loginToken')
            auth_cookie = data.get('authCookie')
            area_id = data.get('areaId', '')

            if not observations:
                self._send_json({'error': 'Ingen observasjoner å importere'}, status=400)
                return

            if not login_token or not auth_cookie:
                self._send_json({'error': 'Mangler loginToken eller authCookie'}, status=400)
                return

            logger.info(f'[AO-IMPORT] Mottatt {len(observations)} observasjoner, area={area_id}')

            # Post til AO med curl (tokens fra klient)
            result = post_with_curl(observations, login_token, auth_cookie, area_id=area_id)

            logger.info(f'[AO-IMPORT] Suksess: {result}')
            _tell_bilder_ved_sending(observations, result)
            self._send_json(result)

        except Ao2UtilgjengeligForInnsending as e:
            self._send_json(_ao2_reserveinfo(e.status, e.fase), status=503)
        except Ao2ImportUavklart as e:
            self._send_json({'code': 'ao2_import_unconfirmed', 'error': str(e)}, status=502)
        except ValueError as e:
            # Valideringsfeil eller AO-feil
            logger.error(f'[AO-IMPORT] Feil: {e}')
            self._send_json({'error': str(e)}, status=400)
        except Exception as e:
            # Uventet feil
            logger.error(f'[AO-IMPORT] Uventet feil: {e}')
            self._send_json({'error': f'Server-feil: {str(e)}'}, status=500)

    def _handle_ao_import_stream_post(self):
        """
        Som _handle_ao_import_post, men streamer fremdrift til klienten via SSE.

        Sender events (data: {json}\\n\\n) med fasene: importing → publishing → done/error.
        Fremdriften polles fra AO (NumberOfSightingsImporting) i post_with_curl.
        """
        # Valider request FØR vi bytter til event-stream (så vi kan svare med vanlig JSON-feil)
        try:
            content_length = int(self.headers.get('Content-Length', 0))
            body = self.rfile.read(content_length).decode('utf-8')
            data = json.loads(body)
            observations = data.get('observations', [])
            login_token = data.get('loginToken')
            auth_cookie = data.get('authCookie')
            area_id = data.get('areaId', '')

            if not observations:
                self._send_json({'error': 'Ingen observasjoner å importere'}, status=400)
                return
            if not login_token or not auth_cookie:
                self._send_json({'error': 'Mangler loginToken eller authCookie'}, status=400)
                return
        except Exception as e:
            self._send_json({'error': f'Ugyldig forespørsel: {e}'}, status=400)
            return

        # Start SSE-strøm med HTTP/1.1 chunked transfer encoding
        self.protocol_version = 'HTTP/1.1'
        self.send_response(200)
        self.send_header('Content-Type', 'text/event-stream; charset=utf-8')
        self.send_header('Cache-Control', 'no-cache, no-transform')
        self.send_header('X-Accel-Buffering', 'no')
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Transfer-Encoding', 'chunked')
        self.send_header('Connection', 'close')
        self.close_connection = True
        self.end_headers()

        def emit(event):
            try:
                payload = f'data: {json.dumps(event)}\n\n'.encode('utf-8')
                chunk_header = f'{len(payload):X}\r\n'.encode('ascii')
                self.wfile.write(chunk_header + payload + b'\r\n')
                self.wfile.flush()
            except Exception:
                pass  # Klienten kan ha koblet fra — la importen fullføre uansett

        logger.info(f'[AO-IMPORT-STREAM] Mottatt {len(observations)} observasjoner, area={area_id}')
        try:
            result = post_with_curl(observations, login_token, auth_cookie,
                                    area_id=area_id, progress_cb=emit)
            if result.get('success'):
                _tell_bilder_ved_sending(observations, result)
                emit({'phase': 'done', **result})
            else:
                emit({'phase': 'error', **result})
            logger.info(f'[AO-IMPORT-STREAM] Ferdig: {result}')
        except Ao2UtilgjengeligForInnsending as e:
            emit({'phase': 'error', **_ao2_reserveinfo(e.status, e.fase)})
        except Ao2ImportUavklart as e:
            logger.warning('[AO-IMPORT-STREAM] %s', e)
            emit({'phase': 'error', 'code': 'ao2_import_unconfirmed', 'error': str(e)})
        except ValueError as e:
            logger.error(f'[AO-IMPORT-STREAM] Feil: {e}')
            emit({'phase': 'error', 'error': str(e)})
        except Exception as e:
            logger.error(f'[AO-IMPORT-STREAM] Uventet feil: {e}')
            emit({'phase': 'error', 'error': f'Server-feil: {str(e)}'})
        finally:
            try:
                # Korrekt HTTP/1.1 chunked encoding terminering
                self.wfile.write(b'0\r\n\r\n')
                self.wfile.flush()
            except Exception:
                pass

    def _handle_arbeidsliste(self, sti, lengde=None):
        handling = sti.removeprefix(_ARBEIDSLISTE_API)
        if not self._arbeidsliste_samme_opprinnelse():
            self._send_json({'error': 'Overførings-API-et er kun for denne appen.'}, status=403)
            return
        if handling == '/status' and lengde is None:
            self._send_json({'aktiv': _arbeidsliste_aktiv})
            return
        if not _arbeidsliste_aktiv:
            self._send_json({'error': 'Listeoverføring er midlertidig utilgjengelig.'}, status=503)
            return
        if not _rate_ok(_arbeidsliste_ip_hits, self._client_ip(), 60, 600):
            self._send_json({'error': 'For mange forespørsler. Prøv igjen senere.'}, status=429)
            return
        kapasitet = _arbeidsliste_innlogginger if handling == '/innlogging' else _arbeidsliste_overforinger
        if not kapasitet.acquire(blocking=False):
            self._send_json({'error': 'Overføring er opptatt. Prøv igjen om litt.'}, status=503)
            return
        try:
            self.connection.settimeout(15)
            self._arbeidsliste_svar(handling, lengde)
        except arbeidsliste_store.UgyldigListe as feil:
            self._send_json({'error': str(feil)}, status=400)
        except arbeidsliste_store.Listekonflikt as feil:
            self._send_json({'error': str(feil)}, status=409)
        except arbeidsliste_store.LagerFullt as feil:
            self._send_json({'error': str(feil)}, status=507)
        except (ValueError, RecursionError):
            self._send_json({'error': 'Ugyldig forespørsel for listeoverføring.'}, status=400)
        except (ConnectionError, TimeoutError):
            self.close_connection = True
        except (sqlite3.Error, OSError):
            self._send_json({'error': 'Overføring kunne ikke fullføres. Prøv igjen om litt.'}, status=503)
        finally:
            kapasitet.release()

    def _arbeidsliste_samme_opprinnelse(self):
        """Kom forespørselen fra appen selv?

        `Sec-Fetch-Site` avgjør når nettleseren oppgir den. Headeren settes av
        nettleseren og kan ikke overstyres av en side, så `same-origin` (og
        `none`, altså adresselinja) ER appen selv.

        Origin mot Host er fallback for klienter uten `Sec-Fetch-*`, og kan
        IKKE stå alene: bak en proxy er Host ikke nødvendigvis den verten
        brukeren skrev inn. Målt i prod 13.11.2026 så serveren
        `Host: ao-pi.efugl.no` mens nettleseren sendte
        `Origin: https://ao.efugl.no` — hver eneste POST (innlogging, lagring,
        sletting) ble avvist med 403, mens GET-ene slapp gjennom fordi
        nettlesere ikke sender Origin på dem. Funksjonen så derfor levende ut
        helt til man trykket «Bruk AO-innlogging».

        iPhone-appen har sin egen, faste opprinnelse. En nettside kan ikke sette
        `Origin` selv, så den slipper ikke inn denne veien.
        """
        if self.headers.get('Origin') == _IOS_ORIGIN:
            return True
        sted = self.headers.get('Sec-Fetch-Site')
        if sted:
            return sted in ('same-origin', 'none')
        origin = self.headers.get('Origin')
        if origin is None:
            return True
        host = self.headers.get('Host', '').lower()
        return bool(host) and origin.lower() in (f'https://{host}', f'http://{host}')

    def _arbeidsliste_body(self, lengde):
        if self.headers.get_content_type() != 'application/json':
            raise ValueError('Innholdstype')
        data = json.loads(self.rfile.read(lengde))
        if not isinstance(data, dict):
            raise ValueError('Forespørselen må være et objekt')
        return data

    def _arbeidsliste_svar(self, handling, lengde):
        if handling == '/innlogging' and lengde is not None:
            self._arbeidsliste_innlogging(lengde)
            return
        auth = self.headers.get('Authorization', '')
        token = auth.removeprefix('Bearer ') if auth.startswith('Bearer ') else None
        eier = _arbeidsliste_lager.hent_sesjonseier(token)
        if eier is None:
            self._send_json({'error': 'Logg inn for å overføre arbeidslista.'}, status=401)
            return
        if lengde is None and handling == '':
            self._send_json({'kopi': _arbeidsliste_lager.siste_kopi(eier)})
        elif lengde is None and handling == '/innhold':
            kopi = _arbeidsliste_lager.hent_kopi(eier, self.headers.get('X-Arbeidsliste-Kopi'))
            if kopi is None:
                self._send_json({'error': 'Denne kopien er ikke lenger tilgjengelig.'}, status=404)
            else:
                self._send_json(kopi)
        elif lengde is not None and handling == '/logg-ut':
            _arbeidsliste_lager.slett_sesjon(token)
            self._send_json({'ok': True})
        elif lengde is not None and handling in ('', '/slett'):
            if not (_rate_ok(_arbeidsliste_skrive_hits, eier, 15, 600)
                    and _rate_ok(_arbeidsliste_skrive_hits, 'global', 120, 600)):
                self._send_json({'error': 'For mange lagringer. Prøv igjen senere.'}, status=429)
                return
            data = self._arbeidsliste_body(lengde)
            if handling == '/slett':
                if not isinstance(data.get('id'), str):
                    raise ValueError('Mangler kopi-ID')
                _arbeidsliste_lager.slett_kopi(eier, data['id'])
                self._send_json({'ok': True})
            else:
                if set(data) != {'liste', 'kilde', 'forsok', 'erstatter'}:
                    raise ValueError('Ugyldig lagringsforespørsel')
                kopi = _arbeidsliste_lager.lagre_kopi(eier, data['liste'], data['kilde'],
                                                        data['forsok'], data['erstatter'])
                self._send_json({'kopi': kopi})
        else:
            self._send_json({'error': 'Overføringshandlingen finnes ikke.'}, status=404)

    def _arbeidsliste_innlogging(self, lengde):
        if not _rate_ok(_ao_login_hits, self._client_ip(), AO_LOGIN_MAX_PER_WINDOW, AO_LOGIN_WINDOW_SEC):
            self._send_json({'error': 'For mange innloggingsforsøk. Prøv igjen senere.'}, status=429)
            return
        data = self._arbeidsliste_body(lengde)
        brukernavn, passord = data.get('username'), data.get('password')
        if not isinstance(brukernavn, str) or not isinstance(passord, str) or not brukernavn.strip() or not passord:
            self._send_json({'error': 'Brukernavn og passord er påkrevd.'}, status=400)
            return
        brukernavn, konto = brukernavn.strip(), None
        # `mode` er nytt. Uten feltet spørres AO 2 først, som før.
        if data.get('mode') != 'ao3' and not kjent_nede():
            try:
                resultat = login_to_ao(brukernavn, passord, bind_token=False, diskret=True)
                konto = hent_ao_konto(resultat['authCookie'])
            except Exception:
                pass
        if konto is None and '@' in brukernavn:
            konto = hent_ao3_konto(brukernavn, passord)
        if konto is None:
            self._send_json({'error': 'Kunne ikke bekrefte AO-kontoen. Sjekk innloggingen og prøv igjen.'})
            return
        eier, alias = konto
        sesjon = _arbeidsliste_lager.opprett_sesjon(eier)
        self._send_json({'sesjon': {**sesjon, 'alias': alias}})

    def _handle_ao_login_post(self):
        """Håndter innlogging til AO med brukernavn/passord."""
        if not _rate_ok(_ao_login_hits, self._client_ip(), AO_LOGIN_MAX_PER_WINDOW, AO_LOGIN_WINDOW_SEC):
            self._send_json({'error': 'For mange innloggingsforsøk — prøv igjen senere.'}, status=429)
            return
        try:
            content_length = int(self.headers.get('Content-Length', 0))
            data = json.loads(self.rfile.read(content_length))
            username, password = data.get('username'), data.get('password')
            if not isinstance(username, str) or not isinstance(password, str) or not username.strip() or not password.strip():
                raise ValueError
        except (ValueError, AttributeError):
            self._send_json({'error': 'Brukernavn og passord er påkrevd'}, status=400)
            return

        username = username.strip()
        # `reason` kommer fra klienten og er KUN til logging (aldri sensitivt) — se
        # loggInnMedLagretLegitimasjon() i public/js/api.js. Måler hvor ofte brukere
        # ender opp med å levere passordet på nytt fordi et token ble avvist som
        # utløpt ('token-avvist'), mot "aldri hadde et token" ('mangler-token'),
        # mot et eksplisitt innloggingsskjema ('manuell', ingen reason sendt).
        reason = data.get('reason')
        if reason not in ('mangler-token', 'token-avvist', 'needs-login'):
            reason = 'manuell'
        kopi_eier = data.get('arbeidslisteEier')
        if data.get('mode') == 'ao3':
            # Brukervalgt AO3-modus (docs/ao2-ao3-modus.md): AO2 spørres aldri.
            if kopi_eier is not None:
                # Eieren av en innhentet arbeidsliste kan bare bekreftes via AO2.
                self._send_json({'code': 'ao3_arbeidsliste',
                                 'error': 'En innhentet arbeidsliste kan bare sendes med AO 2.'}, status=409)
                return
            if '@' not in username:
                self._send_json({'code': 'ao3_requires_email',
                                 'error': 'AO 3 krever e-postadressen til AO-kontoen.'}, status=400)
                return
            resultat = logg_inn_pa_ao3(username, password, med_lokaliteter=data.get('includePrivateSites') is True,
                                       skill_nede=True)
            if resultat is not None and resultat.get('code') == 'ao3_unavailable':
                logger.warning('[AO3-MODUS] AO3 svarte ikke under innlogging.')
                self._send_json({'code': 'ao3_unavailable',
                                 'error': 'AO 3 svarer ikke akkurat nå. Prøv igjen senere.'}, status=503)
                return
            if resultat is None:
                logger.warning(f'[AO3-MODUS] Innlogging avvist eller ubekreftet (reason={reason}, ip={self._client_ip()})')
                self._send_json({'code': 'ao3_login_failed',
                                 'error': 'AO 3 godtok ikke innloggingen. Sjekk e-post og passord.'}, status=401)
                return
            logger.info(f'[AO3-MODUS] Vellykket innlogging (reason={reason})')
            self._send_json(resultat)
            return
        try:
            if kjent_nede():
                raise Ao2InnloggingBorte('Artsobservasjoner svarer ikke akkurat nå.')
            if kopi_eier is None:
                logger.info(f'[AO-LOGIN] Innloggingsforsøk (reason={reason})')
                result = login_to_ao(username, password)
                logger.info(f'[AO-LOGIN] Vellykket for user_id={result.get("userId")} (reason={reason}, ip={self._client_ip()})')
            else:
                # For en innhentet liste sjekkes eieren med sesjonen som skal sende til AO.
                try:
                    result = login_to_ao(username, password, bind_token=False, diskret=True)
                    konto = hent_ao_konto(result['authCookie'], forbereder_import=True)
                except httpx.HTTPStatusError as e:
                    if e.response.status_code in AO2_DRIFTSFEIL:
                        raise
                    konto = None
                except Ao2InnloggingBorte:
                    raise
                except Exception:
                    konto = None
                if konto is None:
                    self._send_json({'error': 'Kunne ikke bekrefte AO-kontoen. Sjekk innloggingen og prøv igjen.'})
                    return
                if konto[0] != kopi_eier:
                    self._send_json({'error': 'Logg inn på AO-kontoen som eier den innhentede lista.'}, status=403)
                    return

            self._send_json({
                'success': True,
                'authCookie': result['authCookie'],
                'loginToken': result['loginToken'],
                'userId': result['userId']
            })

        except (httpx.HTTPError, ValueError) as e:
            ao2_status = e.response.status_code if isinstance(e, httpx.HTTPStatusError) else None
            driftsfeil = (ao2_status in AO2_DRIFTSFEIL
                          or isinstance(e, (httpx.RequestError, Ao2InnloggingBorte)))
            if data.get('allowAo3') is True and kopi_eier is None and '@' in username:
                resultat = logg_inn_pa_ao3(username, password, med_lokaliteter=data.get('includePrivateSites') is True)
                if resultat is not None:
                    logger.info('[AO3-RESERVE] Bekreftet AO3-innlogging etter feil i AO2.')
                    self._send_json(resultat)
                    return
                if driftsfeil:
                    self._send_json({'code': 'ao3_login_unconfirmed',
                                     'error': 'Kunne ikke bekrefte innloggingen hos AO3.'}, status=503)
                    return
            if driftsfeil:
                feil = _ao2_reserveinfo(ao2_status or 'uten svar', 'innlogging')
                self._send_json(feil, status=503)
            elif isinstance(e, ValueError):
                logger.warning(f'[AO-LOGIN] Innlogging avvist (reason={reason}, ip={self._client_ip()})')
                self._send_json(_innlogging_avvist(str(e)), status=401)
            else:
                logger.error('[AO-LOGIN] AO svarte HTTP %s', ao2_status)
                self._send_json({'error': 'Kunne ikke logge inn på Artsobservasjoner.'}, status=500)
        except Exception as e:
            logger.error(f'[AO-LOGIN] Uventet feil: {e}')
            self._send_json({'error': f'Server-feil: {str(e)}'}, status=500)

    def _handle_ao_refresh_post(self):
        """Håndter refresh av AO session token."""
        try:
            content_length = int(self.headers.get('Content-Length', 0))
            body = self.rfile.read(content_length).decode('utf-8')
            data = json.loads(body)

            login_token = data.get('loginToken', '').strip()
            auth_cookie = data.get('authCookie', '').strip()
            user_id = data.get('userId', '').strip()

            logger.debug(f'[AO-REFRESH] Session refresh: loginToken={mask_token(login_token)}, authCookie={mask_token(auth_cookie)}, userId={user_id}')

            if not login_token:
                self._send_json({'error': 'loginToken er påkrevd'}, status=400)
                return

            # Går via _full_relogin, så knappen deler gjenbruks-cachen med resten av
            # appen og ikke brenner et token som et parallelt kall nettopp roterte
            # (korreksjon 8 i docs/ao-token-autentisering.md).
            from src.api_handlers import _full_relogin
            refreshed_auth, refreshed_login_token = _full_relogin(
                user_id or None, login_token, client_ip=self._client_ip()
            )

            result = {}
            if refreshed_auth:
                result['refreshedAuthCookie'] = refreshed_auth
            if refreshed_login_token:
                result['refreshedLoginToken'] = refreshed_login_token

            if not result:
                # Ingen .ASPXAUTHNO fra revival = logintoken utløpt/ugyldig
                # (ble værende på /LogOn i stedet for å bli sendt videre til ReturnUrl).
                logger.info('[AO-REFRESH] Revival mislyktes - logintoken utløpt, krever ny innlogging')
                result['error'] = 'Token utløpt - krever ny innlogging'

            self._send_json(result)

        except Exception as e:
            logger.error(f'[AO-REFRESH] Feil: {e}')
            self._send_json({'error': str(e)}, status=500)

    def _tale_fra_appen(self):
        """Kommer talekallet fra en av våre egne apper?

        Nettlesere sender alltid Origin på POST, og en nettside kan ikke forfalske den, så
        andre nettsider stoppes. Et skript kan skrive hva det vil. Mot det er døgntaket
        (TALE_MAKS_PER_DOGN) vernet.
        """
        origin = self.headers.get('Origin', '').lower()
        host = self.headers.get('Host', '').lower()
        return (origin == _IOS_ORIGIN or origin in _TALE_OPPRINNELSER
                or bool(host) and origin in (f'https://{host}', f'http://{host}'))

    def _handle_tale_kommando_post(self):
        """Talekommando (POC): `{lyd: base64, mime, aktiviteter}` → `{hort, kommandoer}`.

        Serveren tolker bare. Klienten slår opp lokalitet og art og registrerer.
        Feil gir `{ok: false, error}` med 200, som ellers for eksterne API-er.
        """
        import base64
        import binascii
        from src import tale

        nokkel = os.environ.get('GEMINI_API_KEY', '').strip()
        if not nokkel:
            self._send_json({'ok': False, 'error': 'Tale er ikke satt opp på denne serveren'})
            return
        if not _rate_ok(_tale_hits, self._client_ip(), TALE_MAX_PER_WINDOW, TALE_WINDOW_SEC):
            self._send_json({'ok': False, 'error': 'For mange talekommandoer, vent litt'}, status=429)
            return
        if not self._tale_fra_appen():
            logger.warning('[TALE] Avvist kall utenfra')
            self._send_json({'ok': False, 'error': 'Tale kan bare brukes fra Enkel-AO'}, status=403)
            return
        if stats_store.antall_ai_i_dag('tale') >= TALE_MAKS_PER_DOGN:
            logger.warning('[TALE] Døgntaket er nådd')
            self._send_json({'ok': False, 'error': 'Tale er brukt opp for i dag. Prøv igjen i morgen'}, status=429)
            return
        try:
            content_length = int(self.headers.get('Content-Length', 0))
            data = json.loads(self.rfile.read(content_length).decode('utf-8'))
            mime = str(data.get('mime') or '').split(';')[0].strip().lower()
            if mime not in tale.TILLATTE_MIME:
                self._send_json({'ok': False, 'error': f'Ukjent lydformat: {mime}'}, status=400)
                return
            lyd = base64.b64decode(str(data.get('lyd') or ''), validate=True)
            if not lyd or len(lyd) > tale.MAKS_LYD_BYTES:
                self._send_json({'ok': False, 'error': 'Tomt eller for langt opptak'}, status=400)
                return
            aktiviteter = [str(a)[:60] for a in (data.get('aktiviteter') or [])][:80]
            lokaliteter = [str(n)[:80] for n in (data.get('lokaliteter') or [])][:200]
            # AO-brukernavnet fra enheten, til AI-regnskapet. Oppgitt av klienten og ikke
            # verifisert — godt nok til å se hvem som bruker hva, ikke til tilgangskontroll.
            bruker = str(data.get('bruker') or '')[:80]
        except (ValueError, binascii.Error, TypeError):
            self._send_json({'ok': False, 'error': 'Ugyldig forespørsel'}, status=400)
            return
        try:
            svar = tale.tolk(lyd, mime, aktiviteter, nokkel, lokaliteter=lokaliteter)
        except RuntimeError as e:
            logger.warning(f"Talekommando feilet: {e}")
            self._send_json({'ok': False, 'error': 'Talegjenkjenningen svarte ikke'})
            return
        svar.pop('bruk', None)
        forsok = svar.pop('forsok', None) or []
        for f in forsok:
            stats_store.log_ai(bruker, 'tale', f['modell'], f.get('inn', 0), f.get('ut', 0), f.get('ms', 0))
        # Aldri hva som ble sagt — bare størrelse, lengde, modeller og kommandotyper
        ukjent = f", {len(svar['forslag'])} ukjent art" if svar.get('forslag') else ''
        modeller = ' → '.join(f"{f['modell']} {f.get('ms', 0)} ms"
                              + (f" ({f['grunn']})" if f.get('grunn') else '') for f in forsok)
        lydsek = next((f['lydsek'] for f in forsok if f.get('lydsek') is not None), None)
        logger.info(f"Talekommando ({modeller}; lyd {len(lyd) // 1024} KB"
                    f"{f', {lydsek} s' if lydsek is not None else ''}): "
                    f"{[k.get('type') for k in svar['kommandoer']]}{ukjent}")
        self._send_json({'ok': True, **svar})

    def _handle_ao_create_site_post(self):
        """Håndter opprettelse av ny AO-lokasjon."""
        from src.ao_create_site import create_ao_site

        try:
            content_length = int(self.headers.get('Content-Length', 0))
            body = self.rfile.read(content_length).decode('utf-8')
            data = json.loads(body)

            name = data.get('name', '').strip()
            lat = data.get('lat')
            lon = data.get('lon')
            accuracy = data.get('accuracy', 50)
            login_token = (data.get('loginToken') or '').strip()
            auth_cookie = (data.get('authCookie') or '').strip()
            ao3 = data.get('mode') == 'ao3'

            if not name:
                self._send_json({'error': 'Navn er påkrevd'}, status=400)
                return

            if lat is None or lon is None:
                self._send_json({'error': 'Koordinater er påkrevd'}, status=400)
                return

            if not ao3 and (not login_token or not auth_cookie):
                self._send_json({'error': 'Mangler loginToken eller authCookie'}, status=401)
                return

            lat = float(lat)
            lon = float(lon)
            accuracy = int(accuracy)

            logger.info(f'[AO-CREATE-SITE] Oppretter "{name}" ved {lat}, {lon} (±{accuracy}m)')

            if ao3:
                if not (-90 <= lat <= 90 and -180 <= lon <= 180 and 1 <= accuracy <= 5000):
                    raise ValueError('Ugyldig posisjon eller nøyaktighet')
                result = self._oppslag_via_ao3(
                    data, lambda e, p: opprett_lokalitet_ao3(e, p, name, lat, lon, accuracy), {'success': False})
                if result.pop('needsLogin', None):
                    result['message'] = 'AO 3 godtok ikke innloggingen. Sjekk e-post og passord under Profil.'
                elif not result['success']:
                    result.setdefault('message', 'AO 3 svarer ikke akkurat nå. Prøv igjen senere.')
            else:
                result = create_ao_site(name, lat, lon, accuracy, login_token, auth_cookie)

            logger.info(f'[AO-CREATE-SITE] Resultat: {result}')
            self._send_json(result)

        except (ValueError, TypeError) as e:
            logger.error(f'[AO-CREATE-SITE] Valideringsfeil: {e}')
            self._send_json({'error': str(e)}, status=400)
        except Exception as e:
            logger.error(f'[AO-CREATE-SITE] Uventet feil: {e}')
            self._send_json({'error': f'Server-feil: {str(e)}'}, status=500)

    def log_message(self, format, *args):
        """Overstyr BaseHTTPRequestHandler sin innebygde request-logging."""
        path = getattr(self, 'path', '').split('?', 1)[0].split('#', 1)[0]
        if _er_arbeidsliste_api(path):
            if format == '"%s" %s %s':
                logger.debug('[ARBEIDSLISTE-HTTP] status=%s', args[1])
            return
        if path.startswith('/api/fellestur') and format == '"%s" %s %s':
            logger.info('[FELLESTUR-HTTP] metode=%s sti=%r status=%s ip=%r',
                        self.command, path[:160], args[1], self._client_ip()[:64])
            return
        logger.debug(f"{self.client_address[0]} - {format % args}")

    def do_GET(self):
        """Håndter GET-forespørsler."""
        self._les_api_versjon()
        parsed = urlparse(self.path)
        if _er_arbeidsliste_api(parsed.path):
            self._handle_arbeidsliste(parsed.path)
            return
        logger.debug(f"IP: {self.client_address[0]} | UA: {self.headers.get('User-Agent', '-')} | PATH: {self.path}")
        self._merk_appversjon(parsed.path)

        # Route til riktig handler
        try:
            if parsed.path == '/api/app-status':
                # iPhone-appens versjonssperre. Formen endres aldri, se ios-kontrakt.md
                from src.app_versjon import app_status
                self._send_json(app_status())
                return
            if parsed.path == '/api/lomme':
                self._send_json(lomme.hent_meny())
                return
            if parsed.path == '/api/lomme-side':
                self._send_json({'side': lomme.hent_side(parse_qs(parsed.query).get('id', [''])[0])})
                return
            if parsed.path == '/api/ao-status':
                from src.ao_status import hent_status
                self._send_json(hent_status())
                return
            if parsed.path == '/health':
                import time
                self._send_json({'status': 'ok', 'timestamp': time.time()})
                return
            if parsed.path == '/manifest.json':
                self._handle_env_manifest()
                return
            # Admin-sidene ligger bak en hemmelig sti, ikke en nøkkel i query.
            # Se src/adminsti.py for hva det faktisk beskytter mot.
            if parsed.path.startswith('/s/'):
                self._handle_admin_side(parsed)
                return
            if parsed.path.startswith('/d/'):
                self._handle_share_page(parsed)
                return
            elif parsed.path == '/api/species':
                self._handle_species_api(parsed)
            elif parsed.path == '/api/pattedyr/arter':
                self._handle_pattedyr_arter(parsed)
            elif parsed.path == '/api/pattedyr/former':
                self._handle_pattedyr_former(parsed)
            elif parsed.path == '/api/reverse':
                self._handle_reverse_api(parsed)
            elif parsed.path == '/api/stedsnavn':
                self._handle_stedsnavn_api(parsed)
            elif parsed.path == '/api/ao-sites':
                self._handle_ao_sites_api(parsed)
            elif parsed.path == '/api/ao-private-sites':
                self._handle_ao_private_sites_api()
            elif parsed.path == '/api/ao-areas':
                self._handle_ao_areas_api(parsed)
            elif parsed.path == '/api/ao-autocomplete':
                self._handle_ao_autocomplete_api(parsed)
            elif parsed.path == '/api/ao-rarity':
                self._handle_ao_rarity_api(parsed)
            elif parsed.path == '/api/fellestur':
                self._handle_fellestur_get(parsed)
            elif parsed.path == '/api/push-public-key':
                # null = push er ikke satt opp på denne serveren; siden sier fra
                self._send_json({
                    'publicKey': push_varsel.hent_offentlig_nokkel(),
                    # Beta: siden viser meldingsvarsler bare når vakten kjører her
                    'aoMeldinger': ao_meldingsvakt.AKTIV,
                })
            else:
                self._handle_static_files(parsed)
        except Exception as e:
            logger.error(f"Feil i {parsed.path}: {e}")
            self._send_error_response(str(e))
    
    def _handle_admin_side(self, parsed):
        """
        Ruter for admin-sidene bak den hemmelige stien.

        `/s/<hemmelighet>` → statistikk
        `/s/<hemmelighet>/tilbakemeldinger` → tilbakemeldinger

        Feil hemmelighet gir 404, ikke en innloggingsside: en 403 ville bekreftet
        at det finnes noe der, og det er hele poenget med en hemmelig adresse.
        """
        biter = [b for b in parsed.path.split('/') if b]   # ['s', '<hemmelighet>', ...]
        if len(biter) < 2 or not adminsti.sti_stemmer(biter[1]):
            self._send_error_response('Siden finnes ikke', status=404)
            return

        underside = biter[2] if len(biter) > 2 else ''
        if underside == 'tilbakemeldinger':
            self._handle_feedback_page(parsed, biter[1])
        elif underside:
            self._send_error_response('Siden finnes ikke', status=404)
        else:
            self._handle_stats_page(parsed)

    def _handle_stats_page(self, parsed):
        """Statistikk-siden. Tilgang er alt avgjort i _handle_admin_side."""
        # Hent data via fasaden (SQLite primær, Supabase fallback)
        stats, source = stats_store.get_stats()
        if stats:
            html = generate_stats_page(
                stats["recent_ips"],
                {},
                stats["total"],
                {},
                per_os=stats["per_os"],
                per_browser=stats["per_browser"],
                total_unique_ips=stats["total_unique_ips"],
                source=source,
                total_unique_devices=stats["total_unique_devices"],
                exports=stats["exports"],
                trend_30d=stats.get("trend_30d"),
                unique_devices_per_day=stats.get("unique_devices_per_day"),
                unique_users_per_week=stats.get("unique_users_per_week"),
                exports_per_day=stats.get("exports_per_day"),
                ai=stats_store.get_ai_regnskap(),
                devices_30d=stats.get("devices_30d"),
                exporting_devices_30d=stats.get("exporting_devices_30d", 0),
            )
        else:
            # Fallback til in-memory statistikk
            with _stats_lock:
                total = _stats['total']
                per_ip = dict(_stats['per_ip'])
                per_ua = dict(_stats['per_ua'])
                unique_devices = len(_stats['devices'])
            recent_ips = list(per_ip.items())[:10]
            html = generate_stats_page(
                recent_ips,
                per_ua,
                total,
                {},
                {},
                {},
                len(per_ip),
                source="In-memory (denne økt)",
                total_unique_devices=unique_devices,
            )
        self._send_html_response(html)

    def _handle_feedback_page(self, parsed, hemmelighet):
        """Admin-visning av innmeldte tilbakemeldinger. Tilgang alt avgjort."""
        qs = parse_qs(parsed.query)
        status_filter = qs.get('status', [''])[0]
        items = feedback_store.list_feedback(status=status_filter)
        counts = feedback_store.count_by_status()
        html = generate_feedback_admin_page(items, counts, hemmelighet, status_filter)
        self._send_html_response(html)

    def _read_ao_auth_headers(self):
        """Les AO-auth fra request-headers (sendt fra frontend).

        Kun loginToken trengs i praksis (userId ekstraheres derfra hvis
        ikke sendt separat); authCookie hentes automatisk server-side ved behov.

        `username` (X-AO-Username) brukes til logging og i nøkkelen for gjenbruk av
        fornyelser. Serveren har ingen passordfallback lenger (korreksjon 9).

        Returns:
            tuple: (login_token, auth_cookie, user_id, username) — hver None hvis ikke satt.
        """
        login_token = self.headers.get('X-AO-Login-Token', '').strip() or None
        auth_cookie = self.headers.get('X-AO-Auth-Cookie', '').strip() or None
        user_id = self.headers.get('X-AO-User-Id', '').strip() or None
        username = self.headers.get('X-AO-Username', '').strip() or None
        if login_token and not user_id and ':' in login_token:
            user_id = login_token.split(':')[0]
        return login_token, auth_cookie, user_id, username

    def _handle_species_api(self, parsed):
        """Håndter arts-søk API."""
        params = parse_qs(parsed.query)
        search = params.get('search', [''])[0].strip()
        dont_include_sub = params.get('dontIncludeSubSpecies', ['true'])[0]
        # Fra v1.59.0 søker frontend i den lokale artslista først, og kaller
        # hit bare når den ikke fant noe. SPECIES_SOURCE=local slår av også det
        # siste AO-kallet, uten at frontend må bygges på nytt - en bryter å vri
        # på om AO ligger nede eller vi må kutte trafikken dit raskt.
        # Tom liste og status 200, ikke 500: samme degraderte svar som resten
        # av de eksterne API-ene gir (se ekstern-API-konvensjonen i CLAUDE.md).
        if os.environ.get('SPECIES_SOURCE', 'auto').strip().lower() == 'local':
            self._send_json([])
            return

        ao_base = os.environ.get(
            'AO_URL', 'https://www.artsobservasjoner.no'
        )
        try:
            results = handle_species_search(search, dont_include_sub, ao_base)
            self._send_json(results)
        except Exception as e:
            self._send_json({'error': 'Feil ved henting fra Artsobservasjoner.'}, status=500)

    def _handle_pattedyr_arter(self, parsed):
        """Artssøk for pattedyrsiden (AOs artsgruppe 11). Se src/pattedyr.py.

        Ingen lokal artsliste og ingen cache, slik hovedappen har for fugl: pattedyr
        er en MVP med få brukere, så et AO-kall per søk er godt nok.
        """
        search = parse_qs(parsed.query).get('search', [''])[0].strip()
        if len(search) < 2:
            self._send_json([])
            return
        ao_base = os.environ.get('AO_URL', 'https://www.artsobservasjoner.no')
        try:
            self._send_json(handle_species_search(search, 'true', ao_base,
                                                  species_group=PATTEDYR_GRUPPE_ID))
        except Exception as e:
            logger.warning(f'[PATTEDYR] Artssøk feilet: {e}')
            self._send_json([])

    def _handle_pattedyr_former(self, parsed):
        """Polygon og radius for egne lokaliteter i kartutsnittet. Se src/pattedyr.py."""
        params = parse_qs(parsed.query)
        try:
            former = hent_pattedyr_former(
                params.get('north', [''])[0], params.get('south', [''])[0],
                params.get('east', [''])[0], params.get('west', [''])[0],
                params.get('ids', [''])[0].split(','),
                os.environ.get('AO_MOBILE_URL', 'https://mobil.artsobservasjoner.no'))
        except (ValueError, TypeError):
            self._send_json({'former': {}}, status=400)
            return
        self._send_json({'former': {str(k): v for k, v in former.items()}})

    def _pattedyr_send_via_ao3(self, epost, passord, observations):
        """Pattedyr for e-postkontoer, der AO2-innloggingen avvises. Samme sperrer som /api/ao3-import."""
        if not _rate_ok(_ao_login_hits, self._client_ip(), AO_LOGIN_MAX_PER_WINDOW, AO_LOGIN_WINDOW_SEC):
            self._send_json({'success': False, 'code': 'ao3_manual'}, status=429)
            return
        konto = epost.casefold()
        with _ao3_sending_laas:
            sender_allerede = konto in _aktive_ao3_sendinger
            if not sender_allerede:
                _aktive_ao3_sendinger.add(konto)
        if sender_allerede:
            self._send_json({'success': False, 'code': 'ao3_unconfirmed'}, status=409)
            return
        try:
            resultat = send_via_ao3(epost, passord, observations, artsgruppe=int(PATTEDYR_GRUPPE_ID))
        finally:
            with _ao3_sending_laas:
                _aktive_ao3_sendinger.remove(konto)
        logger.info('[PATTEDYR] AO3-sending: %s', 'publisert %d funn' % resultat['count']
                    if resultat.get('success') else resultat.get('code'))
        self._send_json(resultat)

    def _handle_pattedyr_send(self, lengde):
        """Send pattedyrfunn til AO (import + publisering), som /api/ao-import.

        Bare feltene pattedyrsiden faktisk har slippes gjennom til importen. Da kan
        ikke et ekstra felt (bilde, prosjekt, medobservatører) trekke inn deler av
        fugleflyten som aldri er prøvd med pattedyr.
        """
        try:
            data = json.loads(self.rfile.read(lengde))
            login_token = data.get('loginToken')
            auth_cookie = data.get('authCookie')
            observations = [pattedyr_obs(o) for o in data.get('observations') or []]
        except (ValueError, TypeError, AttributeError):
            self._send_json({'success': False, 'error': 'Ugyldig forespørsel'}, status=400)
            return
        epost = str(data.get('username') or '').strip()
        passord = data.get('password')
        via_ao3 = (not login_token or not auth_cookie) and '@' in epost and isinstance(passord, str) and passord
        if not via_ao3 and (not login_token or not auth_cookie):
            self._send_json({'success': False, 'needsLogin': True,
                             'error': 'Du må være innlogget på Artsobservasjoner'}, status=400)
            return
        if not observations or len(observations) > PATTEDYR_MAKS_PER_SENDING:
            self._send_json({'success': False,
                             'error': f'Send mellom 1 og {PATTEDYR_MAKS_PER_SENDING} funn om gangen'}, status=400)
            return
        if any(o is None for o in observations):
            self._send_json({'success': False,
                             'error': 'Alle funn må ha art, egen privat lokalitet og tidspunkt'}, status=400)
            return

        if via_ao3:
            self._pattedyr_send_via_ao3(epost, passord, observations)
            return

        logger.info(f'[PATTEDYR] Sender {len(observations)} funn til AO')
        try:
            result = post_with_curl(observations, login_token, auth_cookie,
                                    species_group_id=PATTEDYR_GRUPPE_ID)
            self._send_json(result)
        except Ao2UtilgjengeligForInnsending:
            self._send_json({'success': False,
                             'error': 'Artsobservasjoner svarer ikke akkurat nå. Prøv igjen senere.'}, status=503)
        except Ao2ImportUavklart:
            self._send_json({'success': False, 'code': 'ao2_import_unconfirmed',
                             'error': 'Vi fikk ikke bekreftet sendingen. Sjekk «Mine funn» på '
                                      'Artsobservasjoner før du sender på nytt.'}, status=502)
        except ValueError as e:
            logger.error(f'[PATTEDYR] Sending feilet: {e}')
            self._send_json({'success': False, 'error': str(e)}, status=400)
        except Exception as e:
            logger.error(f'[PATTEDYR] Uventet feil ved sending: {e}')
            self._send_json({'success': False, 'error': 'Server-feil ved sending'}, status=500)

    def _handle_reverse_api(self, parsed):
        """Håndter reverse geokoding API."""
        params = parse_qs(parsed.query)
        lat = params.get('lat', [''])[0].strip()
        lon = params.get('lon', [''])[0].strip()
        
        # Hent Nominatim URL fra miljøvariabler
        nominatim_base = os.environ.get(
            'NOMINATIM_URL', 'https://nominatim.openstreetmap.org/reverse'
        )
        
        try:
            name = handle_reverse_geocoding(lat, lon, nominatim_base)
            self._send_json({'name': name})
        except ValueError as e:
            self._send_json({'error': str(e)}, status=400)
        except Exception as e:
            self._send_json({'error': 'Feil ved henting av stedsnavn.'}, status=500)

    def _handle_stedsnavn_api(self, parsed):
        """Nærmeste stedsnavn fra Kartverket (navneforslag til ny lokalitet)."""
        params = parse_qs(parsed.query)
        lat = params.get('lat', [''])[0].strip()
        lon = params.get('lon', [''])[0].strip()
        try:
            navn = handle_stedsnavn_naer(lat, lon)
        except ValueError as e:
            self._send_json({'error': str(e)}, status=400)
            return
        except Exception as e:
            logger.error(f'Feil ved stedsnavn-oppslag: {e}')
            navn = []
        self._send_json({'navn': navn})
    
    def _handle_ao_sites_api(self, parsed):
        """Håndter AO-lokaliteter API."""
        params = parse_qs(parsed.query)
        lat_raw = params.get('lat', [''])[0].strip()
        lon_raw = params.get('lon', [''])[0].strip()
        size_raw = params.get('size', ['600'])[0].strip()
        north_raw = (params.get('north', [''])[0] or params.get('maxLat', [''])[0]).strip()
        south_raw = (params.get('south', [''])[0] or params.get('minLat', [''])[0]).strip()
        east_raw = (params.get('east', [''])[0] or params.get('maxLon', [''])[0]).strip()
        west_raw = (params.get('west', [''])[0] or params.get('minLon', [''])[0]).strip()
        kun_egne = params.get('kilde', [''])[0] == 'egne'

        # Brukerens egne hentes hos AO og sier ikke noe om basen, så de teller ikke
        if not kun_egne and not _rate_ok(_ao_sites_hits, self._client_ip(),
                                         AO_SITES_MAX_PER_WINDOW, LOKALITET_WINDOW_SEC):
            logger.warning('[LOKALITETSKVOTE] ao-sites: %s', self._client_ip())
            self._send_json({'sites': [], 'error': 'For mange oppslag, vent litt'}, status=429)
            return

        # Hent bruker-auth fra headers (sendt fra frontend)
        login_token, auth_cookie, user_id, username = self._read_ao_auth_headers()
        logger.debug(f'ao-sites mottok auth: user_id={user_id is not None}, login_token={login_token is not None}, auth_cookie={auth_cookie is not None}')

        ao_mobile_base = os.environ.get(
            'AO_MOBILE_URL', 'https://mobil.artsobservasjoner.no'
        )
        try:
            bbox_kwargs = {}
            if north_raw and south_raw and east_raw and west_raw:
                bbox_kwargs = {
                    'north': north_raw,
                    'south': south_raw,
                    'east': east_raw,
                    'west': west_raw,
                }
            sites, refreshed_auth_cookie, refreshed_login_token, auth_failed = handle_ao_sites_search(
                lat_raw, lon_raw, size_raw, ao_mobile_base, user_id, login_token, auth_cookie,
                location_db=_location_db, username=username, client_ip=self._client_ip(),
                kun_egne=kun_egne, **bbox_kwargs
            )
            response_data = {'sites': sites}
            if _location_db and os.getenv('KART_FRA_LOKAL_DB') == '1' and not kun_egne:
                response_data['lokal'] = True  # nettleseren henter egne (med polygon) i bakgrunnen
            logger.debug(f'ao-sites refresh: refreshed={refreshed_auth_cookie is not None}, auth_failed={auth_failed}')
            if refreshed_auth_cookie:
                response_data['refreshedAuthCookie'] = refreshed_auth_cookie
                logger.debug(f'Sender refreshed auth cookie til frontend: {mask_token(refreshed_auth_cookie)}')
            if refreshed_login_token:
                response_data['refreshedLoginToken'] = refreshed_login_token
                logger.debug(f'Sender rotert logintoken til frontend: {mask_token(refreshed_login_token)}')
            if auth_failed:
                response_data['authRequired'] = True
                logger.debug(f'Auth feilet - sender authRequired=true til frontend')
            self._send_json(response_data)
        except ValueError as e:
            self._send_json({'error': str(e)}, status=400)
        except Exception:
            # Ikke la dette knekke klienten – returner bare tom liste
            self._send_json({'sites': []})

    def _handle_ao_private_sites_api(self):
        """Hent alle brukerens private lokasjoner via BindUserSitesGrid."""
        from src.api_handlers import handle_ao_private_sites
        auth_cookie = self.headers.get('X-AO-Auth-Cookie', '').strip() or None
        login_token = self.headers.get('X-AO-Login-Token', '').strip() or None
        user_id = self.headers.get('X-AO-User-Id', '').strip() or None
        username = self.headers.get('X-AO-Username', '').strip() or None
        if not auth_cookie:
            self._send_json({'error': 'Ikke innlogget'}, status=401)
            return
        ao_base = os.environ.get('AO_URL', 'https://www.artsobservasjoner.no')
        try:
            sites, refreshed_auth_cookie, refreshed_login_token, auth_failed = handle_ao_private_sites(
                auth_cookie, ao_base, login_token=login_token, user_id=user_id, username=username,
                client_ip=self._client_ip())
            response_data = {'sites': sites}
            if refreshed_auth_cookie:
                response_data['refreshedAuthCookie'] = refreshed_auth_cookie
            if refreshed_login_token:
                response_data['refreshedLoginToken'] = refreshed_login_token
            # Skiller «ingen private lokaliteter» fra «sesjonen er død». Klienten
            # cacher svaret i 24 timer, og skal ALDRI cache et degradert svar.
            if auth_failed:
                response_data['needsLogin'] = True
            self._send_json(response_data)
        except Exception as e:
            logger.warning(f'[AO-PRIVATE-SITES] Feil: {e}')
            self._send_json({'sites': [], 'degradert': True})

    def _handle_ao3_private_sites_post(self, lengde):
        """Hent egne private lokaliteter via AO3 når AO2-oppslaget feiler."""
        if not _rate_ok(_ao3_private_sites_hits, self._client_ip(), AO_LOGIN_MAX_PER_WINDOW, AO_LOGIN_WINDOW_SEC):
            self._send_json({'sites': [], 'degradert': True}, status=429)
            return
        try:
            data = json.loads(self.rfile.read(lengde))
            epost, passord = data.get('username'), data.get('password')
            if not isinstance(epost, str) or '@' not in epost or not isinstance(passord, str) or not passord:
                raise ValueError
        except (ValueError, AttributeError):
            self._send_json({'sites': [], 'needsLogin': True}, status=400)
            return

        resultat = logg_inn_pa_ao3(epost.strip(), passord, med_lokaliteter=True)
        if resultat is None:
            self._send_json({'sites': [], 'needsLogin': True})
            return
        if 'sites' in resultat:
            logger.info('[AO3-RESERVE] Hentet %d private lokaliteter via AO3.', len(resultat['sites']))
        self._send_json(resultat)

    def _handle_ao_areas_api(self, parsed):
        """Proxy for AO område-søk (politiske grenser). Åpent API med access-key."""
        import httpx

        params = parse_qs(parsed.query)
        search = params.get('search', [''])[0].strip()
        if not search or len(search) < 2:
            self._send_json([])
            return

        ao_url = f'https://www.artsobservasjoner.no/Api/Areas/politicalboundary/{search}/'
        try:
            with httpx.Client() as client:
                response = client.get(
                    ao_url,
                    headers={
                        'access-key': '20a2d12937024a7391c10871d35bcc3a',
                        'X-Requested-With': 'XMLHttpRequest',
                    },
                    timeout=10
                )
                response.raise_for_status()
                data = response.json()
            self._send_json(data)
        except Exception as e:
            logger.error(f'[AO-AREAS] Feil: {e}')
            self._send_json([])

    def _handle_ao_autocomplete_api(self, parsed):
        """Proxy for AO autocomplete-søk på lokaliteter."""
        from src.api_handlers import fetch_ao_autocomplete

        params = parse_qs(parsed.query)
        term = params.get('term', [''])[0].strip()
        login_token = self.headers.get('X-AO-Login-Token', '').strip()
        auth_cookie = self.headers.get('X-AO-Auth-Cookie', '').strip()
        user_id = self.headers.get('X-AO-User-Id', '').strip()
        username = self.headers.get('X-AO-Username', '').strip()

        try:
            lat = float(params.get('lat', [None])[0]) if params.get('lat') else None
            lon = float(params.get('lon', [None])[0]) if params.get('lon') else None
        except (ValueError, TypeError):
            lat, lon = None, None

        if not term or len(term) < 2:
            self._send_json({'results': [], 'refreshed_auth_cookie': None, 'refreshed_login_token': None})
            return

        if not _rate_ok(_ao_autocomplete_hits, self._client_ip(),
                        AO_AUTOCOMPLETE_MAX_PER_WINDOW, LOKALITET_WINDOW_SEC):
            logger.warning('[LOKALITETSKVOTE] ao-autocomplete: %s', self._client_ip())
            self._send_json({'results': [], 'refreshed_auth_cookie': None, 'refreshed_login_token': None}, status=429)
            return

        logger.debug(f'[AO-AUTOCOMPLETE] Søk: term={term}, autentisert={bool(login_token and auth_cookie)}, user_id={user_id}, pos={lat},{lon}')

        try:
            # Kall autocomplete med lokal DB + AO
            data = fetch_ao_autocomplete(
                term=term,
                login_token=login_token if login_token else None,
                auth_cookie=auth_cookie if auth_cookie else None,
                user_id=user_id if user_id else None,
                location_db=_location_db,
                lat=lat,
                lon=lon,
                username=username if username else None,
                client_ip=self._client_ip(),
            )
            # data er nå {'results': [...], 'refreshed_auth_cookie': ..., 'refreshed_login_token': ...}
            self._send_json(data)
        except Exception as e:
            logger.error(f'[AO-AUTOCOMPLETE] Feil: {e}')
            self._send_json({'results': [], 'refreshed_auth_cookie': None, 'refreshed_login_token': None})

    def _handle_ao3_rarity_post(self):
        """Sjeldenhetsvarsel via AO 3. POST fordi e-post og passord følger kallet. Aldri en synlig feil."""
        try:
            data = self._read_json_body()
            takson, sted, dato = int(data['taxonId']), int(data['siteId']), str(data['date'])
            if data.get('mode') != 'ao3' or min(takson, sted) < 1:
                raise ValueError('ugyldig oppslag')
            self._send_json(self._oppslag_via_ao3(
                data, lambda e, p: hent_sjeldenhet_ao3(e, p, takson, sted, dato), {}))
        except Exception as e:
            logger.warning(f'[AO3-RARITY] Feil: {type(e).__name__}')
            self._send_json({})

    def _handle_ao_rarity_api(self, parsed):
        """Sjeldenhetsvarsel: proxy for AOs sanntidsvalidering (art x lokalitet x dato).

        Stille no-op (tomt objekt) for uinnlogget bruker eller ved AO-feil —
        aldri en feil brukeren merker mens skjemaet fylles ut.
        """
        from src.api_handlers import get_ao_rarity

        params = parse_qs(parsed.query)
        taxon_id = params.get('taxonId', [''])[0].strip()
        site_id = params.get('siteId', [''])[0].strip()
        date_str = params.get('date', [''])[0].strip()

        login_token, auth_cookie, user_id, username = self._read_ao_auth_headers()

        if not taxon_id or not site_id or not date_str:
            self._send_json({})
            return

        try:
            result, refreshed_auth_cookie, refreshed_login_token = get_ao_rarity(
                taxon_id, site_id, date_str,
                user_id=user_id, login_token=login_token, auth_cookie=auth_cookie,
                location_db=_location_db, username=username, client_ip=self._client_ip(),
            )
            response_data = result or {}
            if refreshed_auth_cookie:
                response_data['refreshedAuthCookie'] = refreshed_auth_cookie
            if refreshed_login_token:
                response_data['refreshedLoginToken'] = refreshed_login_token
            self._send_json(response_data)
        except Exception as e:
            logger.warning(f'[AO-RARITY] Feil: {e}')
            self._send_json({})

    def _handle_env_manifest(self):
        """Serve manifest.json med miljøsuffiks i navnet og nedtonet ikon.

        Det er `short_name` som blir teksten under ikonet når appen legges til
        hjemskjermen, så navnet må inn i selve manifestet — en meta-tag i HTML
        holder ikke. Kalles kun når APP_NAME_SUFFIX er satt; feiler noe her,
        faller vi tilbake til den statiske filen (staging uten merking er bedre
        enn staging uten manifest).
        """
        try:
            with open(os.path.join(PUBLIC_DIR, 'manifest.json'), encoding='utf-8') as f:
                manifest = json.load(f)
        except Exception as e:
            logger.warning(f'[MANIFEST] Kunne ikke generere miljømanifest: {e}')
            self.path = '/public/manifest.json'
            super().do_GET()
            return

        if APP_NAME_SUFFIX:
            for key in ('name', 'short_name'):
                if manifest.get(key):
                    manifest[key] = f'{manifest[key]}{APP_NAME_SUFFIX}'
            if manifest.get('description'):
                manifest['description'] = f"TESTMILJØ — {manifest['description']}"
            for icon in manifest.get('icons', []):
                icon['src'] = STAGING_ICON_MAP.get(icon.get('src'), icon.get('src'))

        payload = json.dumps(manifest, ensure_ascii=False, indent=2).encode('utf-8')
        self.send_response(200)
        self.send_header('Content-Type', 'application/manifest+json; charset=utf-8')
        self.send_header('Content-Length', str(len(payload)))
        # Cloudflare cacher ellers manifestet i en time (max-age=3600-grenen i
        # end_headers) — en endring i merkingen eller PWA-oppsettet skal slå inn med én gang.
        self.send_header('Cache-Control', 'no-cache, must-revalidate')
        self._cache_header_set = True
        self.end_headers()
        self.wfile.write(payload)

    def _send_env_index(self):
        """Serve index.html med miljømerket iOS-navn og nedtonede ikoner.

        iOS leser `apple-mobile-web-app-title` fra HTML-en, ikke manifestets
        `short_name`, så merkingen må inn begge steder. Returnerer False hvis
        noe gikk galt — da serveres filen statisk som vanlig.
        """
        try:
            with open(os.path.join(PUBLIC_DIR, 'index.html'), encoding='utf-8') as f:
                html = f.read()
        except Exception as e:
            logger.warning(f'[INDEX] Kunne ikke generere miljømerket index: {e}')
            return False

        # Match hele meta-tagen: `content="Enkel-AO"` alene treffer også
        # og:site_name lenger nede i head.
        html = html.replace(
            'name="apple-mobile-web-app-title" content="Enkel-AO"',
            f'name="apple-mobile-web-app-title" content="Enkel-AO{APP_NAME_SUFFIX}"',
        )
        for prod_icon, staging_icon in STAGING_ICON_MAP.items():
            html = html.replace(f'href="{prod_icon}"', f'href="{staging_icon}"')

        self._send_html_response(html)
        return True

    def _er_gammel_adresse(self):
        """Render-adressen er lagt ned. Fly er reserve for ao.efugl.no og skal vise appen."""
        vert = self.headers.get('Host', '').split(':', 1)[0].lower()
        return vert.endswith('.onrender.com')

    def _handle_static_files(self, parsed):
        """Håndter statiske filer."""
        if parsed.path == '/' and self._er_gammel_adresse():
            # /index.html er fortsatt appen, så usendte funn kan hentes ut. Siden sendes uten
            # X-App-Skall, ellers legger service workeren den i cachen i stedet for appen.
            self.path = '/public/flyttet.html'
            return super().do_GET()
        if parsed.path == '/':
            self.path = '/public/index.html'
        elif parsed.path.startswith('/public/'):
            # La SimpleHTTPRequestHandler håndtere dette direkte
            pass
        else:
            # Prøv å mappe til public-katalogen
            candidate = os.path.join(PUBLIC_DIR, parsed.path.lstrip('/'))
            real_candidate = os.path.realpath(candidate)
            if (real_candidate.startswith(os.path.realpath(PUBLIC_DIR) + os.sep)
                    and os.path.isfile(real_candidate)):
                self.path = '/public/' + parsed.path.lstrip('/')
            else:
                # Filaktige stier (med filendelse) som ikke finnes skal gi ekte 404.
                # Index.html-fallback her ble liggende i Cloudflare-cachen (4 t):
                # et manglende bilde ble servert som appen uten CSS.
                _, ext = os.path.splitext(parsed.path)
                if ext:
                    self.send_response(404)
                    self.send_header('Cache-Control', 'no-store')
                    self._cache_header_set = True
                    self.end_headers()
                    return
                # Pene URL-er uten filendelse faller tilbake til index.html
                self.path = '/public/index.html'

        if APP_NAME_SUFFIX and self.path == '/public/index.html':
            if self._send_env_index():
                return

        return super().do_GET()

    def translate_path(self, path):
        """Avgrens statisk filoppslag til public, også for HEAD og symlinker."""
        sti = urlparse(path).path
        if sti.startswith('/public/'):
            sti = sti[len('/public'):]
        relativ = os.path.relpath(super().translate_path(sti), self.directory)
        rot = os.path.realpath(PUBLIC_DIR)
        fil = os.path.realpath(os.path.join(rot, relativ))
        if fil != rot and not fil.startswith(rot + os.sep):
            return ''
        db = os.path.realpath(_arbeidsliste_lager.db_path)
        if fil in (db, db + '-wal', db + '-shm', db + '-journal'):
            return ''
        return fil

    def end_headers(self):
        """Legg til Cache-Control headers for å unngå aggressive mobilcache."""
        # Staging skal aldri havne i søkemotorer og konkurrere med prod
        if APP_NAME_SUFFIX:
            self.send_header('X-Robots-Tag', 'noindex, nofollow')
        # Respekter eksplisitt satt Cache-Control (f.eks. no-store på 404)
        if getattr(self, '_cache_header_set', False):
            self._cache_header_set = False
            super().end_headers()
            return
        path_no_query = self.path.split('?', 1)[0]
        # Service Worker skal aldri mellomlagres av nettleser eller proxy
        if _er_arbeidsliste_api(path_no_query):
            self.send_header('Cache-Control', 'no-store')
        elif path_no_query.endswith('/sw.js') or path_no_query == 'sw.js':
            self.send_header('Cache-Control', 'no-cache, no-store, must-revalidate')
            self.send_header('Service-Worker-Allowed', '/')
        # `private` holder Cloudflare unna. Uten den skriver Cloudflare om til max-age=14400, og
        # nettleseren kjører gammel JS i opptil 4 timer etter en utrulling (blankt kart, v1.53.15).
        elif path_no_query.endswith(('.js', '.css')):
            self.send_header('Cache-Control', 'private, no-cache, must-revalidate')
        # HTML og JSON: Alltid revalider med server slik at oppdateringer slår inn umiddelbart
        elif path_no_query.endswith(('.html', '.json')) or path_no_query == '/' or path_no_query == '/public/index.html':
            self.send_header('Cache-Control', 'no-cache, must-revalidate')
            # Service workeren bruker JS og CSS fra telefonen når siden hører til samme utgave
            if APP_SKALL and not path_no_query.endswith(('.json', '/flyttet.html')):
                self.send_header('X-App-Skall', APP_SKALL)
        # Andre filer: Standard 1-time cache
        else:
            self.send_header('Cache-Control', 'max-age=3600')

        super().end_headers()

    def _merk_appversjon(self, sti):
        """Før hvilken iPhone-app-versjon som kalte API-et (X-App). Feiler aldri."""
        app = self.headers.get('X-App')
        if not app or not sti.startswith('/api/'):
            return
        try:
            from src.app_versjon import merk
            merk(app)
        except Exception as e:
            logger.warning(f'[appversjon] {e}')

    def _send_json(self, data, status=200):
        """Send JSON-respons til klient.

        API-svar skal aldri lagres i nettleserens HTTP-cache — uten no-store
        her arver de end_headers() sin default (max-age=3600 for alt som ikke
        er .html/.js/.css), og et endepunkt som polles med identisk URL (f.eks.
        /api/fellestur?kode=X) ville da servert samme svar fra cache i en hel
        time uansett hva som faktisk skjer på serveren.
        """
        payload = json.dumps(data).encode('utf-8')
        self.send_response(status)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(payload)))
        if not _er_arbeidsliste_api(urlparse(self.path).path):
            self.send_header('Access-Control-Allow-Origin', '*')
        elif self.headers.get('Origin') == _IOS_ORIGIN:
            self.send_header('Access-Control-Allow-Origin', _IOS_ORIGIN)
            self.send_header('Vary', 'Origin')
        self.send_header('Cache-Control', 'no-store')
        self._cache_header_set = True
        self.end_headers()
        self.wfile.write(payload)
    
    def _send_html_response(self, html, status=200):
        """Send HTML-respons til klient."""
        payload = html.encode('utf-8')
        self.send_response(status)
        self.send_header('Content-Type', 'text/html; charset=utf-8')
        self.send_header('Content-Length', str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)
    
    def _send_error_response(self, error_msg, status=500):
        """Send feilrespons til klient."""
        error_data = {'error': error_msg}
        self._send_json(error_data, status=status)


def _start_arbeidsliste_rydding():
    def rydd_og_vent():
        vent = threading.Event()
        while True:
            try:
                _arbeidsliste_lager.init_db()
                _arbeidsliste_lager.rydd_utlopte()
            except (OSError, sqlite3.Error):
                logger.warning('[ARBEIDSLISTE] Kunne ikke rydde utløpte kopier.')
            vent.wait(3600)

    # Rydd eksisterende kopier også når overføring er slått av.
    if _arbeidsliste_aktiv or _arbeidsliste_lager.db_path.is_file():
        try:
            _arbeidsliste_lager.init_db()
        except (OSError, sqlite3.Error):
            logger.warning('[ARBEIDSLISTE] Kunne ikke åpne lageret ved oppstart.')
        threading.Thread(target=rydd_og_vent, daemon=True, name='arbeidsliste-rydding').start()


def run(port=3000):
    """Start HTTP-serveren."""
    os.chdir(BASE_DIR)
    server_address = ('', port)
    httpd = EnkelAOServer(server_address, Handler)
    # Generer admin-stien allerede nå, ikke første gang noen treffer den.
    # Driftssiden leser fila for å bygge lenker, og den skal ikke måtte vente
    # på at noen tilfeldigvis poker en URL etter en deploy.
    adminsti.hent_admin_sti()
    _start_arbeidsliste_rydding()
    ao_meldingsvakt.start()
    logger.info(f'Server kjører på port {port} (log_level={LOG_LEVEL}, forbindelseskø={httpd.request_queue_size})')
    httpd.serve_forever()


if __name__ == '__main__':
    # Bruk PORT fra miljøvariabel dersom den er satt
    env_port = os.environ.get('PORT')
    try:
        port = int(env_port) if env_port else 3000
    except ValueError:
        port = 3000
    run(port)
