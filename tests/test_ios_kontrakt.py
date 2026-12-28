"""Kontrakttester for iPhone-appen (../enkel-ao-ios). Se ios-kontrakt.md.

App-versjoner som ligger ute hos brukerne har web-koden sin frosset inne i appen.
De kaller API-et slik det så ut da de ble sluppet. Disse testene sjekker at det de
bruker fortsatt finnes og har samme form. Feiler en test her: ikke rett testen,
men gjør endringen bakoverkompatibel (se ios-kontrakt.md).

Testene går mot den ekte Handler-en, uten AO: uinnlogget gir endepunktene sitt
degraderte svar, og det er nettopp formen på det appen må tåle.
"""
import json
import re
import threading
import urllib.error
import urllib.request
from http.server import HTTPServer
from pathlib import Path

import pytest

PUBLIC = Path(__file__).resolve().parent.parent / 'public'
X_APP = 'enkel-ao-ios/1.0.0 (202612151430)'


@pytest.fixture(scope='module')
def base(tmp_path_factory):
    from src import sqlite_log
    gammel = sqlite_log.DB_PATH
    sqlite_log.DB_PATH = str(tmp_path_factory.mktemp('ios') / 'stats.db')
    import server
    srv = HTTPServer(('127.0.0.1', 0), server.Handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    yield f'http://127.0.0.1:{srv.server_port}'
    srv.shutdown()
    sqlite_log.DB_PATH = gammel


def kall(base, metode, sti, body=None, hoder=None):
    """Kaller som appen: app-skall.js skriver om /api/x til /api/v1/x."""
    if sti.startswith('/api/') and not sti.startswith('/api/v1/'):
        sti = '/api/v1/' + sti[len('/api/'):]
    h = {'Content-Type': 'application/json', 'X-App': X_APP, **(hoder or {})}
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(base + sti, data=data, headers=h, method=metode)
    try:
        with urllib.request.urlopen(req, timeout=10) as r:
            return r.status, r.headers, r.read()
    except urllib.error.HTTPError as e:
        return e.code, e.headers, e.read()


def json_kall(base, metode, sti, body=None):
    status, _, rå = kall(base, metode, sti, body)
    return status, json.loads(rå)


# ---------- Felles for alle app-versjoner ----------

def test_app_status(base):
    status, data = json_kall(base, 'GET', '/api/app-status')
    assert status == 200
    assert re.fullmatch(r'\d+\.\d+\.\d+', data['minVersjon'])
    assert isinstance(data['oppdaterUrl'], str)


def test_app_status_svarer_uten_versjon(base):
    # Det gamle apper spør for å få vite at de må oppdatere. Svarer for alltid.
    req = urllib.request.Request(base + '/api/app-status', headers={'X-App': X_APP})
    with urllib.request.urlopen(req, timeout=10) as r:
        assert 'minVersjon' in json.loads(r.read())


def test_v1_er_samme_endepunkt_som_api(base):
    import server
    assert server._uten_api_versjon('/api/v1/ao-sites?lat=1') == '/api/ao-sites?lat=1'
    assert server._uten_api_versjon('/api/ao-sites') == '/api/ao-sites'
    assert server._uten_api_versjon('/api/v10/x') == '/api/v10/x'
    assert server._uten_api_versjon('/v1/api/x') == '/v1/api/x'


def test_handler_merker_api_versjon():
    import server

    class Falsk:
        _les_api_versjon = server.Handler._les_api_versjon

    h = Falsk()
    h.path = '/api/v1/ao-sites?lat=1'
    h._les_api_versjon()
    assert (h.path, h.api_versjon) == ('/api/ao-sites?lat=1', 'v1')
    h.path = '/api/ao-sites'
    h._les_api_versjon()
    assert (h.path, h.api_versjon) == ('/api/ao-sites', None)


def test_preflight_tillater_x_app(base):
    """Appen kjører fra capacitor://localhost, så X-App utløser en CORS-preflight."""
    status, hoder, _ = kall(base, 'OPTIONS', '/api/ao-sites')
    assert status == 200
    assert hoder['Access-Control-Allow-Origin'] == '*'
    assert 'x-app' in hoder['Access-Control-Allow-Headers'].lower()


def test_json_svar_tillater_alle_opphav(base):
    _, hoder, _ = kall(base, 'GET', '/api/app-status')
    assert hoder['Access-Control-Allow-Origin'] == '*'


def test_x_app_fores_i_registeret(base):
    from src import app_versjon
    app_versjon._sist_skrevet.clear()
    kall(base, 'GET', '/api/app-status', hoder={'X-App': 'enkel-ao-ios/1.0.0 (1)'})
    apper = [r['app'] for r in app_versjon.hent_alle()]
    assert 'enkel-ao-ios/1.0.0 (1)' in apper


# ---------- enkel-ao-ios 1.0.0 ----------
# Uinnlogget/uten AO: degradert svar med samme felter som når det virker.

def test_feilsvar_har_error_streng(base):
    """Appen viser `error` til brukeren."""
    for sti, body in (('/api/ao-login', {}), ('/api/share', {}), ('/api/feedback', {})):
        status, data = json_kall(base, 'POST', sti, body)
        assert status == 400, sti
        assert isinstance(data['error'], str), sti


def test_ao_my_sightings(base):
    status, data = json_kall(base, 'POST', '/api/ao-my-sightings', {})
    assert status == 200
    assert isinstance(data['sightings'], list)
    assert isinstance(data['total'], int)
    assert isinstance(data['truncated'], bool)
    assert data['needsLogin'] is True


def test_ao_queue_count(base):
    status, data = json_kall(base, 'POST', '/api/ao-queue-count', {})
    assert status == 200 and 'count' in data  # null = vet ikke


def test_ao_messages(base):
    status, data = json_kall(base, 'POST', '/api/ao-messages', {})
    assert status == 200
    assert 'nyeMeldinger' in data and 'nyeVarsler' in data


def test_ao_private_sites(base):
    _, data = json_kall(base, 'POST', '/api/ao-private-sites', {})
    assert isinstance(data['sites'], list) and data['needsLogin'] is True


def test_ao_projects(base):
    status, data = json_kall(base, 'POST', '/api/ao-projects', {})
    assert status == 200
    assert isinstance(data['projects'], list) and data['needsLogin'] is True


def test_ao_areas(base):
    status, data = json_kall(base, 'GET', '/api/ao-areas?search=a')
    assert status == 200 and isinstance(data, list)


def test_ao3_import_uten_innhold(base):
    _, data = json_kall(base, 'POST', '/api/ao3-import', {})
    assert data['success'] is False and isinstance(data['code'], str)


def test_medobs_load(base):
    status, data = json_kall(base, 'POST', '/api/medobs-load', {'username': 'ingen-slik'})
    assert status == 200 and isinstance(data['list'], list)


def test_push_public_key(base):
    status, data = json_kall(base, 'GET', '/api/push-public-key')
    assert status == 200
    assert 'publicKey' in data and isinstance(data['aoMeldinger'], bool)


# Fra 1.3.0. Formen på tavlene og hendelsene til Apple er låst i test_lomme.py
def test_lomme(base):
    status, data = json_kall(base, 'GET', '/api/lomme')
    assert status == 200
    assert isinstance(data['tavler'], list) and isinstance(data['egne'], list)
    assert isinstance(data['standardEgne'], list) and isinstance(data['forvalgt'], str)
    assert data['standard'] is None or isinstance(data['standard'], str)
    for sti in ('/api/lomme-abonner', '/api/lomme-avslutt'):
        status, data = json_kall(base, 'POST', sti, {'enhet': 'a' * 32, 'tavle': 'auto'})
        assert status == 200 and data == {'ok': True}


# Fra 1.4.0
def test_lomme_side(base):
    status, data = json_kall(base, 'GET', '/api/lomme-side?id=finnes-ikke')
    assert status == 200 and data == {'side': None}


def test_tale_kommando_uten_noekkel(base, monkeypatch):
    monkeypatch.delenv('GEMINI_API_KEY', raising=False)
    status, data = json_kall(base, 'POST', '/api/tale-kommando', {})
    assert status == 200
    assert data['ok'] is False and isinstance(data['error'], str)


def test_log_export(base):
    status, data = json_kall(base, 'POST', '/api/log-export', {'type': 'direct'})
    assert status == 200 and data['ok'] is True


# ---------- 1.2.0: AO 3 og fornavnet. Lykkede svar, uten AO ----------

AO3_INN = {'mode': 'ao3', 'username': 'a@example.org', 'password': 'x'}


@pytest.mark.parametrize('sti, funksjon, svar, ekstra', [
    ('ao-fornavn', 'hent_fornavn_ao3', {'fornavn': 'Kari'}, {}),
    ('ao-rarity', 'hent_sjeldenhet_ao3', {'warning': {'Header': 'Sjelden', 'Body': 'b'}},
     {'taxonId': '1', 'siteId': '9', 'date': '2026-07-01'}),
    ('ao-login', 'logg_inn_pa_ao3', {'success': True, 'via': 'ao3', 'sites': [{'id': 7}]}, {'includePrivateSites': True}),
    ('ao-sighting-details', 'hent_detaljer_ao3', {'ok': True, 'funn': {}, 'coobservers': []}, {'sightingId': 101}),
    ('ao-delete-sighting', 'slett_funn_ao3', {'ok': True, 'verified': True}, {'sightingId': 101}),
])
def test_ao3_svar_kommer_fram_til_appen(base, monkeypatch, sti, funksjon, svar, ekstra):
    import server
    for grense in ('_ao_login_hits', '_ao3_oppslag_hits', '_ao3_endre_hits'):
        monkeypatch.setattr(server, grense, {})
    monkeypatch.setattr(server, funksjon, lambda *a, **k: dict(svar))
    status, data = json_kall(base, 'POST', '/api/' + sti, {**AO3_INN, **ekstra})
    assert status == 200
    assert {k: data.get(k) for k in svar} == svar


def test_fornavn_er_null_naar_det_ikke_er_kjent(base):
    assert json_kall(base, 'POST', '/api/ao-fornavn', {}) == (200, {'fornavn': None})


def test_ao_status_har_feltene_overgangen_til_ao3_bruker(base, monkeypatch):
    from src import ao_status
    monkeypatch.setattr(ao_status, '_cache', {'ts': 0.0, 'svar': None})
    monkeypatch.setattr(ao_status, '_sjekk', lambda: {'nede': True, 'status': 404, 'borte': True})
    status, data = json_kall(base, 'GET', '/api/ao-status')
    assert status == 200 and data['nede'] is True
    assert isinstance(data['varig'], bool) and isinstance(data['borte'], bool)


# ---------- Frontend-krokene skallet bruker ----------

def test_skall_kroker_finnes():
    """enkel-ao-ios/skall/app-skall.js trykker på disse knappene fra snarveiene på
    app-ikonet, og vibrerer når lista i localStorage blir lengre. Får de nytt navn,
    slutter det å virke i det stille."""
    html = (PUBLIC / 'index.html').read_text(encoding='utf-8')
    for knapp in ('loc-btn', 'loc-change-btn', 'loc-map-btn', 'loc-pinned-map-btn', 'tale-knapp'):
        assert f'id="{knapp}"' in html, knapp
    assert "STORAGE_KEY = 'fugleobservasjoner_v1'" in (PUBLIC / 'js' / 'storage.js').read_text(encoding='utf-8')
    assert (PUBLIC / 'sendt.html').exists()


def test_alle_sider_har_head():
    """hent-web.sh setter inn skallet rett etter <head> i hver side."""
    for side in PUBLIC.glob('*.html'):
        assert '<head>' in side.read_text(encoding='utf-8'), side.name


def test_push_kroker_finnes():
    """app-push.js (fra ../app-bro) bytter ut disse web-API-ene med native push."""
    js = (PUBLIC / 'js' / 'push-varsel.js').read_text(encoding='utf-8')
    for bit in ('serviceWorker.ready', 'pushManager.getSubscription', 'pushManager.subscribe',
                'Notification.requestPermission'):
        assert bit in js, bit


# ---------- Registeret selv ----------

def test_merk_avviser_ukjent_form_og_samler_kall(tmp_path, monkeypatch):
    from src import app_versjon, sqlite_log
    monkeypatch.setattr(sqlite_log, 'DB_PATH', str(tmp_path / 'stats.db'))
    app_versjon._ventende.clear()
    app_versjon._sist_skrevet.clear()
    assert not app_versjon.merk('<script>')
    assert not app_versjon.merk('enkel-ao-ios/1.0.0')
    for t in (1000, 1001, 1002):  # tre kall innen FLUSH_SEK: ett skriv
        assert app_versjon.merk('enkel-ao-ios/1.2.0 (7)', naa=t)
    assert app_versjon.hent_alle()[0]['antall'] == 1
    app_versjon.merk('enkel-ao-ios/1.2.0 (7)', naa=1000 + app_versjon.FLUSH_SEK)
    rad = app_versjon.hent_alle()[0]
    assert rad['antall'] == 4 and rad['forst'] == 1000
