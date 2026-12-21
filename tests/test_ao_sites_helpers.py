"""Tester for refaktorerte hjelpefunksjoner i api_handlers."""
import json
import math
import os
import sys
import tempfile

import pytest

REPO_ROOT = os.path.dirname(os.path.dirname(__file__))
sys.path.insert(0, REPO_ROOT)

from src.api_handlers import (
    _wgs84_to_mercator,
    _compute_bbox,
    _normalize_site,
    _resolve_super_sites,
    _mark_env_owned_sites,
    _ensure_auth,
)


# --- _wgs84_to_mercator ---

def test_wgs84_to_mercator_oslo():
    """Test konvertering av Oslo-koordinater."""
    x, y = _wgs84_to_mercator(59.9139, 10.7522)
    # Oslo i Web Mercator: x ~ 1196900, y ~ 8388600
    assert 1_190_000 < x < 1_200_000
    assert 8_380_000 < y < 8_400_000


def test_wgs84_to_mercator_equator():
    """Test at ekvator gir y=0."""
    x, y = _wgs84_to_mercator(0.0, 0.0)
    assert abs(x) < 1
    assert abs(y) < 1


def test_wgs84_to_mercator_negative():
    """Test negative koordinater (sørlig halvkule)."""
    x, y = _wgs84_to_mercator(-33.8688, 151.2093)  # Sydney
    assert x > 0
    assert y < 0


# --- _compute_bbox ---

def test_compute_bbox_symmetry():
    """Test at bbox er symmetrisk rundt senterpunktet."""
    bbox = _compute_bbox(60.0, 10.0, 1000)
    assert bbox['min_y'] < 60.0 < bbox['max_y']
    assert bbox['min_x'] < 10.0 < bbox['max_x']
    # Sjekk symmetri
    assert abs((bbox['max_y'] - 60.0) - (60.0 - bbox['min_y'])) < 1e-10
    assert abs((bbox['max_x'] - 10.0) - (10.0 - bbox['min_x'])) < 1e-10


def test_compute_bbox_size_proportional():
    """Test at større size gir større bbox."""
    small = _compute_bbox(60.0, 10.0, 100)
    large = _compute_bbox(60.0, 10.0, 10000)
    assert (large['max_y'] - large['min_y']) > (small['max_y'] - small['min_y'])
    assert (large['max_x'] - large['min_x']) > (small['max_x'] - small['min_x'])


def test_compute_bbox_minimum_size():
    """Test at bbox har minimum størrelse selv med size=0."""
    bbox = _compute_bbox(60.0, 10.0, 0)
    # size clampes til 1.0, så bbox bør være > 0
    assert bbox['max_y'] > bbox['min_y']
    assert bbox['max_x'] > bbox['min_x']


def test_compute_bbox_covers_full_radius():
    """Bbox skal dekke full søkeradius — ikke bare halvparten.

    search_nearby() bruker haversine-radius = size_m. _compute_bbox() må strekke
    seg minst size_m meter i hver kardinalretning slik at AO-resultater og lokal
    DB-treff er konsistente (ingen sites havner i lokal DB men utenfor AO-bbox).
    """
    import math
    size_m = 1000
    bbox = _compute_bbox(60.0, 10.0, size_m)
    meters_per_deg_lat = 111_320.0
    half_lat_m = (bbox['max_y'] - bbox['min_y']) / 2 * meters_per_deg_lat
    assert half_lat_m >= size_m * 0.99, (
        f'Bbox dekker bare {half_lat_m:.0f}m nord/sør, forventet minst {size_m}m'
    )


# --- _normalize_site ---

def test_normalize_site_standard():
    """Test normalisering med standard feltnavn."""
    raw = {'id': 42, 'name': 'Østensjøvannet', 'latitude': 59.91, 'longitude': 10.81}
    site = _normalize_site(raw, set())
    assert site['id'] == 42
    assert site['name'] == 'Østensjøvannet'
    assert site['lat'] == 59.91
    assert site['lon'] == 10.81


def test_normalize_site_alternate_keys():
    """Test normalisering med alternative feltnavn."""
    raw = {'Id': 5, 'Name': 'Sognsvann', 'Lat': 59.97, 'Lon': 10.73}
    site = _normalize_site(raw, set())
    assert site['id'] == 5
    assert site['name'] == 'Sognsvann'


def test_normalize_site_mine():
    """Test at site markeres som min."""
    raw = {'id': 42, 'name': 'Min lokasjon', 'lat': 60.0, 'lon': 10.0}
    site = _normalize_site(raw, {42})
    assert site.get('isMine') is True


def test_normalize_site_not_mine():
    """Test at andre sites ikke markeres som mine."""
    raw = {'id': 42, 'name': 'Andres lokasjon', 'lat': 60.0, 'lon': 10.0}
    site = _normalize_site(raw, {99, 100})
    assert 'isMine' not in site


def test_normalize_site_issuper_true():
    """Test superlokasjon-deteksjon fra eksplisitt flagg."""
    raw = {'id': 1, 'name': 'Super', 'lat': 60.0, 'lon': 10.0, 'isSuper': True}
    site = _normalize_site(raw, set())
    assert site['isSuper'] is True


def test_normalize_site_issuper_false():
    """Test at isSuper=false bevares."""
    raw = {'id': 1, 'name': 'Normal', 'lat': 60.0, 'lon': 10.0, 'isSuper': False}
    site = _normalize_site(raw, set())
    assert site['isSuper'] is False


def test_normalize_site_parent_implies_not_super():
    """Test at site med parentSiteId ikke er superlokasjon."""
    raw = {'id': 2, 'name': 'Sub', 'lat': 60.0, 'lon': 10.0, 'parentSiteId': 1}
    site = _normalize_site(raw, set())
    assert site['isSuper'] is False
    assert site['parentId'] == 1


def test_normalize_site_municipality():
    """Test at kommune og fylke fra AO tas med."""
    raw = {'id': 3, 'name': 'Storevatnet', 'lat': 60.0, 'lon': 10.0,
           'municipalityName': 'Bergen', 'countyName': 'Vestland'}
    site = _normalize_site(raw, set())
    assert site['municipality'] == 'Bergen'
    assert site['county'] == 'Vestland'


def test_normalize_site_without_municipality():
    """Test at manglende kommune ikke gir tomme felt."""
    raw = {'id': 4, 'name': 'Uten kommune', 'lat': 60.0, 'lon': 10.0}
    site = _normalize_site(raw, set())
    assert 'municipality' not in site
    assert 'county' not in site


# --- _resolve_super_sites ---

def test_resolve_super_sites():
    """Test at parent-referanser utleder superlokasjoner."""
    sites = [
        {'id': 1, 'name': 'Parent', 'raw': {'id': 1}},
        {'id': 2, 'name': 'Child', 'raw': {'id': 2, 'parentSiteId': 1}},
    ]
    _resolve_super_sites(sites)
    assert sites[0].get('isSuper') is True
    assert sites[1].get('isSuper') is False


def test_resolve_super_sites_no_parents():
    """Test at sites uten parent-referanser ikke endres."""
    sites = [
        {'id': 1, 'name': 'A', 'raw': {'id': 1}},
        {'id': 2, 'name': 'B', 'raw': {'id': 2}},
    ]
    _resolve_super_sites(sites)
    assert 'isSuper' not in sites[0]
    assert 'isSuper' not in sites[1]


def test_resolve_super_sites_orphan_parent():
    """Test at child med parent utenfor listen håndteres."""
    sites = [
        {'id': 2, 'name': 'Child', 'raw': {'id': 2, 'parentSiteId': 99}},
    ]
    _resolve_super_sites(sites)
    assert sites[0].get('isSuper') is False
    assert sites[0].get('parentId') == 99


def test_resolve_super_sites_string_vs_int_id():
    """Test at int site-ID og string parentSiteId (eller omvendt) matches korrekt."""
    # AO returnerer noen ganger id som int men parentSiteId som string
    sites = [
        {'id': 1, 'name': 'Parent', 'raw': {'id': 1}},
        {'id': 2, 'name': 'Child', 'raw': {'id': 2, 'parentSiteId': '1'}},
    ]
    _resolve_super_sites(sites)
    assert sites[0].get('isSuper') is True
    assert sites[1].get('isSuper') is False


def test_resolve_super_sites_pascal_case_parent():
    """Test at PascalCase ParentSiteId gjenkjennes."""
    sites = [
        {'id': 10, 'name': 'Parent', 'raw': {'id': 10}},
        {'id': 20, 'name': 'Child', 'raw': {'id': 20, 'ParentSiteId': 10}},
    ]
    _resolve_super_sites(sites)
    assert sites[0].get('isSuper') is True
    assert sites[1].get('isSuper') is False


# --- _mark_env_owned_sites ---

def test_mark_env_owned_sites(monkeypatch):
    """Test at sites merkes fra MY_AO_SITE_IDS."""
    monkeypatch.setenv('MY_AO_SITE_IDS', '42, 99')
    sites = [
        {'id': 42, 'name': 'Min'},
        {'id': 1, 'name': 'Andres'},
        {'id': 99, 'name': 'Min også'},
    ]
    _mark_env_owned_sites(sites)
    assert sites[0].get('isMine') is True
    assert 'isMine' not in sites[1]
    assert sites[2].get('isMine') is True


def test_mark_env_owned_sites_empty(monkeypatch):
    """Test at tom MY_AO_SITE_IDS ikke markerer noe."""
    monkeypatch.delenv('MY_AO_SITE_IDS', raising=False)
    sites = [{'id': 42, 'name': 'Test'}]
    _mark_env_owned_sites(sites)
    assert 'isMine' not in sites[0]


# --- _ensure_auth ---

def test_ensure_auth_no_credentials():
    """Test at _ensure_auth returnerer uendret uten credentials."""
    auth, refreshed, refreshed_login = _ensure_auth(None, None, None)
    assert auth is None
    assert refreshed is None
    assert refreshed_login is None


def test_ensure_auth_sliding_returns_new_cookie(monkeypatch):
    """Test at sliding expiration returnerer ny cookie. Sliding expiration rører
    aldri logintoken (se docs/ao-token-autentisering.md korreksjon 5)."""
    monkeypatch.setattr(
        'src.api_handlers._sliding_expiration',
        lambda auth, user_id, login: 'new-cookie'
    )
    auth, refreshed, refreshed_login = _ensure_auth('old-cookie', '12345', '12345:abc')
    assert auth == 'new-cookie'
    assert refreshed == 'new-cookie'
    assert refreshed_login is None


def test_ensure_auth_full_relogin_fallback(monkeypatch):
    """Test at full relogin brukes når sliding feiler og cookie er utløpt, og at
    et eventuelt rotert logintoken fra _full_relogin føres videre."""
    monkeypatch.setattr(
        'src.api_handlers._sliding_expiration',
        lambda auth, user_id, login: None
    )
    monkeypatch.setattr(
        'src.api_handlers._is_cookie_expired',
        lambda auth, user_id, login: True
    )
    monkeypatch.setattr(
        'src.api_handlers._full_relogin',
        lambda user_id, login, username=None, client_ip=None: ("relogin-cookie", "rotert-token")
    )
    auth, refreshed, refreshed_login = _ensure_auth('old-cookie', '12345', '12345:abc')
    assert auth == 'relogin-cookie'
    assert refreshed == 'relogin-cookie'
    assert refreshed_login == 'rotert-token'


def test_ensure_auth_no_refresh_needed(monkeypatch):
    """Test at auth beholdes når sliding ikke gir ny cookie og cookie er gyldig."""
    monkeypatch.setattr(
        'src.api_handlers._sliding_expiration',
        lambda auth, user_id, login: None
    )
    monkeypatch.setattr(
        'src.api_handlers._is_cookie_expired',
        lambda auth, user_id, login: False
    )
    auth, refreshed, refreshed_login = _ensure_auth('valid-cookie', '12345', '12345:abc')
    assert auth == 'valid-cookie'
    assert refreshed is None
    assert refreshed_login is None


# --- Ingen passordlagring (korreksjon 9) ---

def test_slett_gammel_passordfil_fjerner_fila(monkeypatch, caplog):
    import logging
    from src import api_handlers
    with tempfile.TemporaryDirectory() as d:
        sti = os.path.join(d, 'credentials.json')
        with open(sti, 'w') as f:
            json.dump({'a': {'password': 'x'}, 'b': {'password': 'y'}}, f)
        monkeypatch.setattr(api_handlers, '_CREDENTIALS_PATH', sti)
        with caplog.at_level(logging.INFO, logger='fugleobs'):
            api_handlers._slett_gammel_passordfil()
        assert not os.path.exists(sti)
        assert any('2 brukere' in r.message for r in caplog.records)
        assert not any("'x'" in r.message or 'password' in r.message for r in caplog.records)
        api_handlers._slett_gammel_passordfil()  # idempotent: ingen fil, ingen feil


# --- _full_relogin ---

def test_full_relogin_logintoken_first(monkeypatch):
    """Test at logintoken-refresh prøves før credentials, og at et eventuelt
    rotert logintoken fra revivalen føres videre (se korreksjon 6)."""
    from src.api_handlers import _full_relogin

    monkeypatch.setattr(
        'src.api_handlers._refresh_with_logintoken',
        lambda login_token, user_id: ('logintoken-cookie', 'rotert-logintoken')
    )
    result = _full_relogin('12345', '12345:abc')
    assert result == ('logintoken-cookie', 'rotert-logintoken')


def test_full_relogin_uten_passordfallback(monkeypatch, caplog):
    """Avviser AO tokenet, logges det som manuell innlogging, og ingen innlogging
    med passord forsøkes."""
    import logging
    from src.api_handlers import _full_relogin
    innlogginger = []
    monkeypatch.setattr('src.api_handlers._refresh_with_logintoken', lambda lt, uid: (None, None))
    monkeypatch.setattr('src.api_handlers.login_to_ao', lambda *a, **k: innlogginger.append(a))
    with caplog.at_level(logging.INFO, logger='fugleobs'):
        assert _full_relogin('12345', '12345:abc', username='testuser', client_ip='203.0.113.1') == (None, None)
    assert innlogginger == []
    assert any('[AUTH-RELOGIN-RESULT]' in r.message and 'bruker må logge inn manuelt' in r.message
               for r in caplog.records)


def test_full_relogin_sender_nytt_token_videre_ved_avvisning(monkeypatch):
    """Gir AO et nytt token selv om revival feilet, skal klienten få det."""
    from src.api_handlers import _full_relogin
    monkeypatch.setattr('src.api_handlers._refresh_with_logintoken', lambda lt, uid: (None, '9:nytt'))
    assert _full_relogin('12345', '12345:abc') == (None, '9:nytt')


def test_rarity_svarer_needslogin_naar_fornyelsen_feiler(monkeypatch):
    from src.api_handlers import get_ao_rarity
    monkeypatch.setattr('src.api_handlers._sliding_expiration', lambda *a: None)
    monkeypatch.setattr('src.api_handlers._is_cookie_expired', lambda *a: True)
    from src import api_handlers

    def avvist(lt, uid):
        api_handlers._auth_status.avvist = True  # AO ble på /LogOn
        return None, None

    monkeypatch.setattr('src.api_handlers._refresh_with_logintoken', avvist)
    resultat, _, _ = get_ao_rarity('1', '2', '2026-12-01', user_id='1', login_token='1:dodt', auth_cookie='gammel')
    assert resultat == {'needsLogin': True}


def test_rarity_svarer_ikke_needslogin_ved_tidsavbrudd(monkeypatch):
    from src.api_handlers import get_ao_rarity
    monkeypatch.setattr('src.api_handlers._sliding_expiration', lambda *a: None)
    monkeypatch.setattr('src.api_handlers._is_cookie_expired', lambda *a: True)
    monkeypatch.setattr('src.api_handlers._refresh_with_logintoken', lambda lt, uid: (None, None))
    monkeypatch.setattr('src.api_handlers.fetch_site_areas', lambda *a, **k: None)
    resultat, _, _ = get_ao_rarity('1', '2', '2026-12-01', user_id='1', login_token='1:t', auth_cookie='gammel')
    assert resultat != {'needsLogin': True}


def test_full_relogin_no_credentials(monkeypatch):
    """Uten token: ingen fornyelse."""
    from src.api_handlers import _full_relogin
    assert _full_relogin('12345', None, username='testuser') == (None, None)


def test_ensure_auth_gir_ikke_sesjon_til_fremmed_med_bare_brukernavn(monkeypatch):
    """Brukernavn alene, eller et falskt token, gir aldri en sesjon, og serveren
    logger aldri inn med passord på noens vegne."""
    from src.api_handlers import _ensure_auth
    forsok = []
    monkeypatch.setattr('src.api_handlers._refresh_with_logintoken', lambda lt, uid: (None, None))
    monkeypatch.setattr('src.api_handlers._is_cookie_expired', lambda *a: True)
    monkeypatch.setattr('src.api_handlers.login_to_ao', lambda *a, **k: forsok.append(a))
    assert _ensure_auth(None, '1', None, username='offer') == (None, None, None)
    assert _ensure_auth(None, '1', '1:falsk', username='offer') == (None, None, None)
    assert forsok == []


def test_full_relogin_logger_klient_ip(monkeypatch, caplog):
    """IP-en må med i relogin-loggen. Det tydeligste tegnet på misbruk av
    passord-fallbacket er ÉN IP som relogger mange brukernavn — uten IP i
    linja er det mønsteret usynlig (se docs/ao-token-autentisering.md
    korreksjon 4). Lovet Vegard i svaret 09.11.2026."""
    import logging
    from src.api_handlers import _full_relogin

    monkeypatch.setattr('src.api_handlers._refresh_with_logintoken', lambda lt, uid: (None, None))

    with caplog.at_level(logging.INFO, logger='fugleobs'):
        # Uten brukernavn stopper den tidlig, men IP-en skal allerede være logget
        _full_relogin('12345', '12345:abc', username=None, client_ip='203.0.113.77')

    assert any('ip=203.0.113.77' in r.message for r in caplog.records), \
        'klient-IP mangler i relogin-loggen'


def test_handle_ao_sites_search_passes_through_rotated_login_token(monkeypatch):
    """Et rotert logintoken fra _ensure_auth (korreksjon 6) må nå frontend via
    handle_ao_sites_search, parallelt med den fornyede .ASPXAUTHNO."""
    from src import api_handlers
    from src.api_handlers import handle_ao_sites_search

    monkeypatch.setattr(
        api_handlers, '_ensure_auth',
        lambda auth, user_id, login_token, username=None, client_ip=None:
            ('ny-cookie', 'ny-cookie', 'nytt-rotert-logintoken')
    )

    class FakeResponse:
        status_code = 200
        def raise_for_status(self): pass
        def json(self): return []

    class FakeClient:
        def __init__(self, **kwargs): pass
        def get(self, url, **kwargs): return FakeResponse()
        def post(self, url, **kwargs): return FakeResponse()
        def __enter__(self): return self
        def __exit__(self, *args): pass

    monkeypatch.setattr('httpx.Client', FakeClient)

    sites, refreshed_auth, refreshed_login, auth_failed = handle_ao_sites_search(
        59.9, 10.7, user_id='123', login_token='123:abc', auth_cookie='gammel-cookie')

    assert refreshed_login == 'nytt-rotert-logintoken'


def test_fetch_ao_autocomplete_passes_through_rotated_login_token(monkeypatch):
    """Samme korreksjon 6-kontrakt som de andre AO-endepunktene: et rotert
    logintoken fra _ensure_auth skal med i svaret fra fetch_ao_autocomplete."""
    from src import api_handlers
    from src.api_handlers import fetch_ao_autocomplete

    monkeypatch.setattr(
        api_handlers, '_ensure_auth',
        lambda auth, user_id, login_token, username=None, client_ip=None:
            ('ny-cookie', 'ny-cookie', 'nytt-rotert-logintoken')
    )

    class FakeResponse:
        headers = {'content-type': 'application/json'}
        url = 'https://www.artsobservasjoner.no/Map/FindSitesByNameForAutocomplete'
        def raise_for_status(self): pass
        def json(self): return []

    class FakeClient:
        def __init__(self, **kwargs): pass
        def get(self, url, **kwargs): return FakeResponse()
        def __enter__(self): return self
        def __exit__(self, *args): pass

    monkeypatch.setattr('httpx.Client', FakeClient)

    data = fetch_ao_autocomplete('Hylkje', login_token='123:abc', auth_cookie='gammel-cookie', user_id='123')

    assert data['refreshed_login_token'] == 'nytt-rotert-logintoken'


def test_kartet_viser_bare_fuglelokaliteter_og_egne(monkeypatch, tmp_path):
    """ByBoundingBox gir også andres private og offentlige steder for andre artsgrupper.
    Bare steder i fuglebasen og brukerens egne skal med (lokalitetsuttrekket 2026-11)."""
    from src import api_handlers
    from src.location_db import LocationDB

    db = LocationDB(str(tmp_path / 'fugl.db'))
    db.upsert_locations([{'id': 1, 'name': 'Fuglelokalitet', 'lat': 59.9, 'lon': 10.7}])
    monkeypatch.setattr(api_handlers, '_ensure_auth',
                        lambda auth, user_id, login_token, username=None, client_ip=None: (auth, None, None))
    monkeypatch.setattr(api_handlers, '_fetch_private_site_ids', lambda *a: ({10}, None, False))
    monkeypatch.setattr(api_handlers, '_fetch_public_sites', lambda bbox, base: [
        {'id': 1, 'name': 'Fuglelokalitet', 'latitude': 59.9, 'longitude': 10.7, 'isPrivate': False},
        {'id': 10, 'name': 'Min egen', 'latitude': 59.9, 'longitude': 10.7, 'isPrivate': True},
        {'id': 20, 'name': 'Perleuglekasse 7', 'latitude': 59.9, 'longitude': 10.7, 'isPrivate': True},
        {'id': 30, 'name': 'Sofies gate', 'latitude': 59.9, 'longitude': 10.7, 'isPrivate': False},
    ])

    sites, *_ = api_handlers.handle_ao_sites_search(59.9, 10.7, location_db=db)

    assert sorted(s['id'] for s in sites) == [1, 10]


def test_kart_fra_lokal_db_spor_ikke_ao(monkeypatch, tmp_path):
    """Med KART_FRA_LOKAL_DB=1 svarer kartet fra den lokale basen uten å kalle AO."""
    from src import api_handlers
    from src.location_db import LocationDB

    db = LocationDB(str(tmp_path / 'fugl.db'))
    db.upsert_locations([{'id': 1, 'name': 'Fuglelokalitet', 'lat': 59.9, 'lon': 10.7}])
    monkeypatch.setenv('KART_FRA_LOKAL_DB', '1')
    def ingen_ao(*a, **k):
        raise AssertionError('AO skal ikke kalles')
    monkeypatch.setattr(api_handlers, '_ensure_auth', ingen_ao)
    monkeypatch.setattr(api_handlers, '_fetch_public_sites', ingen_ao)

    with db._connect() as conn:
        conn.execute('CREATE TABLE location_metadata (ao_id INTEGER PRIMARY KEY, raw_json TEXT)')
        conn.execute('INSERT INTO location_metadata VALUES (1, ?)',
                     ('{"isPolygon": true, "polygonCoordinates": [[10.7, 59.9], [10.71, 59.9], [10.7, 59.91]]}',))

    sites, *_ = api_handlers.handle_ao_sites_search(59.9, 10.7, location_db=db)

    assert [s['id'] for s in sites] == [1]
    assert sites[0]['raw']['isPolygon'] is True  # kartet tegner polygonet fra site.raw


def test_kun_egne_gaar_via_ao_og_gir_bare_egne(monkeypatch, tmp_path):
    """kilde=egne (hentes i bakgrunnen av nettleseren) gir brukerens egne fra AO3, med polygon,
    selv når kartet ellers svarer fra lokal base."""
    from src import api_handlers
    from src.location_db import LocationDB

    db = LocationDB(str(tmp_path / 'fugl.db'))
    monkeypatch.setenv('KART_FRA_LOKAL_DB', '1')
    monkeypatch.setattr(api_handlers, '_ensure_auth',
                        lambda auth, user_id, login_token, username=None, client_ip=None: (auth, None, None))
    monkeypatch.setattr(api_handlers, '_fetch_private_site_ids', lambda *a: ({10}, None, False))
    monkeypatch.setattr(api_handlers, '_fetch_public_sites', lambda bbox, base: [
        {'id': 10, 'name': 'Min egen', 'latitude': 59.9, 'longitude': 10.7, 'isPrivate': True,
         'isPolygon': True, 'polygonCoordinates': [[10.7, 59.9], [10.71, 59.9], [10.7, 59.91]]},
        {'id': 20, 'name': 'Andres', 'latitude': 59.9, 'longitude': 10.7, 'isPrivate': True},
    ])

    sites, *_ = api_handlers.handle_ao_sites_search(59.9, 10.7, location_db=db, kun_egne=True)

    assert [s['id'] for s in sites] == [10] and sites[0]['raw']['isPolygon'] is True


def test_autocomplete_gir_treff_posisjon_fra_lokal_db(monkeypatch, tmp_path):
    """Kartsøket trenger posisjon. AOs treff har ikke det, så den hentes fra
    den lokale lokalitetsbasen; treff som ikke finnes der blir stående uten."""
    from src import api_handlers
    from src.location_db import LocationDB

    db = LocationDB(str(tmp_path / 'fugl.db'))
    db.upsert_locations([{'id': 1, 'name': 'Hylkjebotn', 'lat': 60.5, 'lon': 5.3}])
    monkeypatch.setattr(api_handlers, '_ensure_auth',
                        lambda auth, user_id, login_token, username=None, client_ip=None: (auth, None, None))

    class FakeResponse:
        status_code = 200
        headers = {'content-type': 'application/json'}
        url = 'https://www.artsobservasjoner.no/Map/FindSitesByNameForAutocomplete'
        def raise_for_status(self): pass
        def json(self): return [{'id': 1, 'value': 'Hylkjebotn'}, {'id': 2, 'value': 'Hylkje ny'}]

    class FakeClient:
        def __init__(self, **kwargs): pass
        def get(self, url, **kwargs): return FakeResponse()
        def __enter__(self): return self
        def __exit__(self, *args): pass

    monkeypatch.setattr('httpx.Client', FakeClient)

    data = api_handlers.fetch_ao_autocomplete('Hylkje', login_token='1:a', auth_cookie='c', user_id='1', location_db=db)
    per_id = {r['id']: r for r in data['results']}
    assert (per_id[1]['lat'], per_id[1]['lon']) == (60.5, 5.3)
    assert 'lat' not in per_id[2]

    uinnlogget = api_handlers.fetch_ao_autocomplete('Hylkje', location_db=db)
    assert (uinnlogget['results'][0]['lat'], uinnlogget['results'][0]['lon']) == (60.5, 5.3)
