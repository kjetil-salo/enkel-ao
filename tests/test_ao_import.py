"""
Tester for AO-import funksjonalitet (CSV-generering og httpx-basert import).
"""

import json
import os
import sys
import threading
import time
from http.server import HTTPServer
from unittest.mock import MagicMock, Mock

import pytest
import requests
import httpx

# Ensure repo root is importable
REPO_ROOT = os.path.dirname(os.path.dirname(__file__))
sys.path.insert(0, REPO_ROOT)

from src.ao_import import observations_to_csv, AO_BOOL_TRUE
from src.ao_import_httpx import (
    _decode_data_url,
    _find_row_for_marker,
    _poll_importing_done,
    _resolve_temp_ids_for_publish,
    _upload_pending_images,
    fetch_ao_conversation_latest_message,
    fetch_ao_inbox_preview,
    fetch_ao_notifications_preview,
    fetch_csrf_tokens,
    fetch_new_notifications,
    number_of_sightings_importing,
    number_of_sightings_submitted,
    post_with_curl,
    publish_all,
    upload_image,
)
from server import Handler


def start_server(port):
    """Start test server på gitt port."""
    server = HTTPServer(('', port), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server


@pytest.mark.parametrize('fase', ['innlogging', 'henting av importskjema',
                                  'oppslag i gjennomgangskøen', 'påbegynt import', 'ufullstendig import'])
def test_ao3_reserve_krever_at_ao2_import_ikke_har_startet(monkeypatch, fase, caplog):
    """En 503 på selve importkallet kan bety at AO2 allerede mottok funnene."""
    klient = MagicMock()
    klient.__enter__.return_value = klient
    ao_svar = httpx.Response(503, request=httpx.Request('GET', 'https://www.artsobservasjoner.no/'))
    klient.get.return_value = ao_svar
    klient.post.return_value = ao_svar
    monkeypatch.setattr('httpx.Client', lambda **kwargs: klient)

    if fase in ('oppslag i gjennomgangskøen', 'påbegynt import', 'ufullstendig import'):
        monkeypatch.setattr('src.ao_import_httpx.fetch_csrf_tokens', lambda *_: ('form', 'cookie', None))
    if fase in ('påbegynt import', 'ufullstendig import'):
        monkeypatch.setattr('src.ao_import_httpx.number_of_sightings_submitted', lambda *_, **__: 0)
    if fase == 'ufullstendig import':
        klient.post.return_value = httpx.Response(200, request=ao_svar.request)
        monkeypatch.setattr('src.ao_import_httpx._poll_importing_done', lambda *_, **__: False)

    srv = start_server(0)
    url = f'http://127.0.0.1:{srv.server_port}'
    try:
        if fase == 'innlogging':
            svar = requests.post(url + '/api/ao-login',
                                 json={'username': 'alias', 'password': 'test'}, timeout=5)
            assert svar.status_code == 503
            feil = svar.json()
        else:
            svar = requests.post(url + '/api/ao-import-stream', json={
                'observations': [{'species': {'taxonName': 'Kjøttmeis'}}],
                'loginToken': 'token',
                'authCookie': 'cookie',
            }, timeout=5)
            assert svar.status_code == 200
            siste_hendelse = svar.text.strip().split('\n\n')[-1]
            feil = json.loads(siste_hendelse.removeprefix('data: '))
        if fase in ('påbegynt import', 'ufullstendig import'):
            klient.post.assert_called_once()
            assert feil['code'] == 'ao2_import_unconfirmed'
            assert 'Sendingen kunne ikke bekreftes' in feil['error']
            assert '[AO3-RESERVE]' not in caplog.text
        else:
            if fase == 'oppslag i gjennomgangskøen':
                klient.post.assert_called_once()
                assert klient.post.call_args.args[0].endswith('/ReviewSighting/NumberOfSightingsSubmitted')
            else:
                klient.post.assert_not_called()
            assert feil['code'] == 'ao2_unavailable_before_import'
            assert f'HTTP 503 under {fase}' in caplog.text
    finally:
        srv.shutdown()
        srv.server_close()


def test_poll_importing_done_ignorerer_fastlast_importing_teller_nar_submitted_nar_target(monkeypatch):
    """
    Feltbevis 19.11.2026: `NumberOfSightingsImporting` sto fastlåst på 10 på to
    avlesninger 90 sekunder fra hverandre, mens `NumberOfSightingsSubmitted` nådde
    target begge ganger. Brukeren fikk «Sendingen kunne ikke bekreftes» selv om funnet
    alt lå klart i AOs gjennomgangskø. Siden `importing`-telleren er kontobred og ikke
    skopet til vår batch, skal den ikke lenger kunne blokkere `expect_markers=None`
    (det vanlige, ikke-scopede tilfellet) når `submitted` beviser at radene er der.
    """
    monkeypatch.setattr('src.ao_import_httpx.number_of_sightings_importing', lambda *_, **__: 10)
    monkeypatch.setattr('src.ao_import_httpx.number_of_sightings_submitted', lambda *_, **__: 1)

    resultat = _poll_importing_done('token', 'cookie', total=1, timeout=2, interval=0.1)

    assert resultat is True


class MockSubprocessResult:
    """Mock for subprocess.run returnverdi."""
    def __init__(self, stdout='', stderr='', returncode=0):
        self.stdout = stdout
        self.stderr = stderr
        self.returncode = returncode


# ============================================================================
# Del 1: CSV-generering tester
# ============================================================================

def test_observations_to_csv_basic():
    """Test enkel observasjon → CSV med norske tegn (æøå)."""
    observations = [{
        'species': {'taxonName': 'Gråspurv'},
        'timestamp': '2024-01-15T14:30:00Z',
        'placeName': 'Østensjøvannet',
        'count': '2',
        'activity': 'Stasjonær'
    }]

    csv = observations_to_csv(observations)

    # Verifiser grunnleggende format
    assert '\t' in csv  # Tab-separert
    assert '\r\n' in csv  # Windows line endings
    assert 'Gråspurv' in csv
    assert 'Østensjøvannet' in csv
    assert '15.01.2024' in csv  # Dato-format DD.MM.YYYY
    assert '14:30' in csv  # Tid-format HH:MM
    assert 'Stasjonær' in csv

    # Verifiser header
    lines = csv.split('\r\n')
    assert lines[0].startswith('Artsnavn\tLokalitetsnavn')
    assert 'Medobservatør' in lines[0]


def test_observations_to_csv_count_none_gir_tom_kolonne_ikke_strengen_none():
    # Regresjonsvern: obs.get('count', '') traff ALDRI fallbacken siden nøkkelen
    # er TIL STEDE (ukjent antall er None, ikke fjernet) — str(None) == 'None' ble
    # sendt til AO som Antall-verdien, og AO avviste raden («ikke et heltall»,
    # feltverifisert 16.11.2026). Se docs/ukjent-antall-og-uoppgitt-aktivitet.md.
    observations = [{
        'species': {'taxonName': 'Gråspurv'},
        'timestamp': '2026-11-16T20:10:00Z',
        'placeName': 'Testlokalitet',
        'count': None,
        'activity': '',
    }]

    csv = observations_to_csv(observations)

    assert 'None' not in csv
    cols = csv.split('\r\n')[1].split('\t')
    assert cols[10] == ''  # Antall-kolonnen (indeks 10, se header_cols)


def test_observations_to_csv_with_coobservers():
    """Test med 1-10 medobservatører."""
    observations = [{
        'species': {'taxonName': 'Skjære'},
        'timestamp': '2024-02-20T09:15:00Z',
        'placeName': 'Sognsvann',
        'count': '1',
        'activity': 'Rastende',
        'coObservers': ['Per Hansen', 'Kari Nordmann', 'Ole Olsen']
    }]

    csv = observations_to_csv(observations)
    lines = csv.split('\r\n')
    data_row = lines[1]  # Første data-rad (etter header)
    fields = data_row.split('\t')

    # Finn medobservatør-kolonner (kolonne 17-26)
    # Header: Artsnavn, Lokalitet, ..., Kommentar, Privat, Skjul (17 kolonner)
    # Så 10 medobservatør-kolonner
    medobs_start = 17
    medobs_fields = fields[medobs_start:medobs_start + 10]

    assert medobs_fields[0] == 'Per Hansen'
    assert medobs_fields[1] == 'Kari Nordmann'
    assert medobs_fields[2] == 'Ole Olsen'
    # Resten skal være tomme
    for i in range(3, 10):
        assert medobs_fields[i] == ''


def test_observations_to_csv_with_many_coobservers():
    """Test overskridelse: > 10 medobs → kun første 10 brukes."""
    # Lag 12 medobservatører
    many_coobs = [f'Person {i}' for i in range(1, 13)]

    observations = [{
        'species': {'taxonName': 'Svale'},
        'timestamp': '2024-03-10T12:00:00Z',
        'placeName': 'Bygdøy',
        'count': '5',
        'coObservers': many_coobs
    }]

    csv = observations_to_csv(observations)
    lines = csv.split('\r\n')
    data_row = lines[1]
    fields = data_row.split('\t')

    medobs_start = 17
    medobs_fields = fields[medobs_start:medobs_start + 10]

    # Kun de 10 første skal være med
    for i in range(10):
        assert medobs_fields[i] == f'Person {i + 1}'

    # Person 11 og 12 skal IKKE være med
    assert 'Person 11' not in data_row
    assert 'Person 12' not in data_row


def test_observations_to_csv_uses_place_id_over_name():
    """Verifiser at placeId brukes i stedet for placeName når tilgjengelig."""
    observations = [{
        'species': {'taxonName': 'Gråspurv'},
        'timestamp': '2024-01-15T14:00:00Z',
        'placeName': 'Litleholmen',
        'placeId': 12345,
        'count': '1'
    }]
    csv = observations_to_csv(observations)
    lines = csv.split('\r\n')
    fields = lines[1].split('\t')
    assert fields[1] == '12345'
    assert 'Litleholmen' not in csv


def test_observations_to_csv_falls_back_to_name_when_no_id():
    """Verifiser at placeName brukes når placeId mangler."""
    observations = [{
        'species': {'taxonName': 'Gråspurv'},
        'timestamp': '2024-01-15T14:00:00Z',
        'placeName': 'Litleholmen',
        'count': '1'
    }]
    csv = observations_to_csv(observations)
    lines = csv.split('\r\n')
    fields = lines[1].split('\t')
    assert fields[1] == 'Litleholmen'


def test_observations_to_csv_hide_until():
    """Verifiser at hideUntil konverteres riktig til DD.MM.YYYY i kolonne 16."""
    observations = [{
        'species': {'taxonName': 'Hønsehauk'},
        'timestamp': '2024-06-01T10:00:00Z',
        'placeName': 'Oslomarka',
        'count': '1',
        'hideUntil': '2024-08-20',
    }]
    csv = observations_to_csv(observations)
    lines = csv.split('\r\n')
    fields = lines[1].split('\t')
    assert fields[16] == '20.08.2024'


def test_observations_to_csv_hide_until_empty_when_not_set():
    """Verifiser at kolonne 16 er tom når hideUntil ikke er satt."""
    observations = [{
        'species': {'taxonName': 'Spurvehauk'},
        'timestamp': '2024-06-01T10:00:00Z',
        'placeName': 'Oslomarka',
        'count': '1',
    }]
    csv = observations_to_csv(observations)
    lines = csv.split('\r\n')
    fields = lines[1].split('\t')
    assert fields[16] == ''


def test_observations_to_csv_time_omitted_when_midnight():
    """Verifiser at tid utelates hvis 00:00."""
    observations = [{
        'species': {'taxonName': 'Rørhøne'},
        'timestamp': '2024-05-01T00:00:00Z',
        'placeName': 'Maridalsvannet',
        'count': '1'
    }]

    csv = observations_to_csv(observations)
    lines = csv.split('\r\n')
    data_row = lines[1]

    # Dato skal være med
    assert '01.05.2024' in data_row

    # Tid skal IKKE være med (kolonne 8 og 9 skal være tomme)
    fields = data_row.split('\t')
    # Fra klokkeslett (kolonne 8), Til klokkeslett (kolonne 9)
    assert fields[8] == ''
    assert fields[9] == ''


def test_observations_to_csv_photo_marker_in_private_comment():
    """_importMarker skal havne i «Privat kommentar»-kolonnen, ikke den offentlige."""
    observations = [{
        'species': {'taxonName': 'Låvesvale'},
        'timestamp': '2024-06-01T08:00:00Z',
        'placeName': 'Nes',
        'count': '1',
        'comment': 'Offentlig kommentar',
        '_importMarker': '#imp-abc12345',
    }]

    csv = observations_to_csv(observations)
    fields = csv.split('\r\n')[1].split('\t')

    assert fields[14] == 'Offentlig kommentar'  # Kommentar (synlig for alle)
    assert fields[15] == '#imp-abc12345'  # Privat kommentar


def test_observations_to_csv_no_marker_when_no_photo():
    """Uten _importMarker skal privat kommentar fortsatt være tom (uendret oppførsel)."""
    observations = [{
        'species': {'taxonName': 'Låvesvale'},
        'timestamp': '2024-06-01T08:00:00Z',
        'placeName': 'Nes',
        'count': '1',
    }]

    csv = observations_to_csv(observations)
    fields = csv.split('\r\n')[1].split('\t')
    assert fields[15] == ''


def test_observations_to_csv_private_comment_without_photo():
    """Uten bilde skal privateComment havne alene i «Privat kommentar»-kolonnen."""
    observations = [{
        'species': {'taxonName': 'Låvesvale'},
        'timestamp': '2024-06-01T08:00:00Z',
        'placeName': 'Nes',
        'count': '1',
        'privateComment': 'Sett sammen med Kari',
    }]

    csv = observations_to_csv(observations)
    fields = csv.split('\r\n')[1].split('\t')
    assert fields[15] == 'Sett sammen med Kari'


def test_observations_to_csv_private_comment_coexists_with_photo_marker():
    """Med markør MÅ den fortsatt finnes igjen som substreng i kolonnen, ellers
    mislykkes matching i _upload_pending_images/_resolve_temp_ids_for_publish —
    se ao_import_httpx.py."""
    observations = [{
        'species': {'taxonName': 'Låvesvale'},
        'timestamp': '2024-06-01T08:00:00Z',
        'placeName': 'Nes',
        'count': '1',
        'privateComment': 'Sett sammen med Kari',
        '_importMarker': '#imp-abc12345',
    }]

    csv = observations_to_csv(observations)
    fields = csv.split('\r\n')[1].split('\t')
    assert 'Sett sammen med Kari' in fields[15]
    assert '#imp-abc12345' in fields[15]


def test_observations_to_csv_flere_felt_kolonner():
    """De seks nye avkrysningsfeltene skal havne i riktig kolonne (38-43, 0-indeksert)."""
    observations = [{
        'species': {'taxonName': 'Fiskemåke'},
        'timestamp': '2024-06-01T08:00:00Z',
        'placeName': 'Nes',
        'count': '1',
        'secondhand': True,
        'uncertain': True,
        'notSpontaneous': True,
        'interesting': True,
        'notRefound': True,
        'notFound': True,
    }]

    csv = observations_to_csv(observations)
    fields = csv.split('\r\n')[1].split('\t')
    assert fields[38] == AO_BOOL_TRUE
    assert fields[39] == AO_BOOL_TRUE
    assert fields[40] == AO_BOOL_TRUE
    assert fields[41] == AO_BOOL_TRUE
    assert fields[42] == AO_BOOL_TRUE
    assert fields[43] == AO_BOOL_TRUE


def test_observations_to_csv_flere_felt_kolonner_tomme_som_default():
    """Uten noen av de nye feltene satt skal kolonnene fortsatt være tomme."""
    observations = [{
        'species': {'taxonName': 'Fiskemåke'},
        'timestamp': '2024-06-01T08:00:00Z',
        'placeName': 'Nes',
        'count': '1',
    }]

    csv = observations_to_csv(observations)
    fields = csv.split('\r\n')[1].split('\t')
    assert fields[38] == ''
    assert fields[39] == ''
    assert fields[40] == ''
    assert fields[41] == ''
    assert fields[42] == ''
    assert fields[43] == ''


# ============================================================================
# Del 2: CSRF Token Parsing
# ============================================================================

def test_fetch_csrf_tokens_success(monkeypatch):
    """Test vellykket CSRF token-henting."""
    # Mock httpx response
    mock_response = Mock()
    mock_response.text = '<input name="__RequestVerificationToken" value="FORM789" />'
    mock_response.status_code = 200
    mock_response.cookies = httpx.Cookies()
    mock_response.cookies.set('__RequestVerificationToken', 'COOKIE123')
    mock_response.cookies.set('.ASPXAUTHNO', 'REFRESHED456')

    def mock_raise_for_status():
        pass
    mock_response.raise_for_status = mock_raise_for_status

    # Mock httpx.Client - client.cookies akkumulerer alle cookies fra redirect-kjeden
    client_cookies = httpx.Cookies()
    client_cookies.set('__RequestVerificationToken', 'COOKIE123')
    client_cookies.set('.ASPXAUTHNO', 'REFRESHED456')

    mock_client = Mock()
    mock_client.__enter__ = Mock(return_value=mock_client)
    mock_client.__exit__ = Mock(return_value=None)
    mock_client.get = Mock(return_value=mock_response)
    mock_client.cookies = client_cookies

    monkeypatch.setattr('httpx.Client', lambda **kwargs: mock_client)

    # Test
    form_token, cookie_token, refreshed_auth = fetch_csrf_tokens('LOGIN123', 'AUTH456')

    assert form_token == 'FORM789'
    assert cookie_token == 'COOKIE123'
    assert refreshed_auth == 'REFRESHED456'


def test_fetch_csrf_tokens_httponly_cookie(monkeypatch):
    """Test parsing av HttpOnly cookies (httpx håndterer dette automatisk)."""
    # Mock httpx response med HttpOnly cookie
    mock_response = Mock()
    mock_response.text = '<input name="__RequestVerificationToken" value="FORMTOKEN" />'
    mock_response.status_code = 200
    mock_response.cookies = httpx.Cookies()
    mock_response.cookies.set('__RequestVerificationToken', 'HTTPONLY789')  # httpx håndterer HttpOnly automatisk

    def mock_raise_for_status():
        pass
    mock_response.raise_for_status = mock_raise_for_status

    # Mock httpx.Client - client.cookies akkumulerer alle cookies fra redirect-kjeden
    client_cookies = httpx.Cookies()
    client_cookies.set('__RequestVerificationToken', 'HTTPONLY789')

    mock_client = Mock()
    mock_client.__enter__ = Mock(return_value=mock_client)
    mock_client.__exit__ = Mock(return_value=None)
    mock_client.get = Mock(return_value=mock_response)
    mock_client.cookies = client_cookies

    monkeypatch.setattr('httpx.Client', lambda **kwargs: mock_client)

    form_token, cookie_token, refreshed_auth = fetch_csrf_tokens('LOGIN', 'AUTH')

    assert cookie_token == 'HTTPONLY789'
    assert form_token == 'FORMTOKEN'


# ============================================================================
# Del 3: post_with_curl Integration
# ============================================================================

def test_post_with_curl_success(monkeypatch):
    """Test vellykket post til AO med httpx."""
    # Mock fetch_csrf_tokens
    def fake_fetch_csrf(login_token, auth_cookie):
        return ('FORM123', 'COOKIE456', 'REFRESHED789')

    monkeypatch.setattr('src.ao_import_httpx.fetch_csrf_tokens', fake_fetch_csrf)

    # Mock httpx.Client for POST
    mock_response = Mock()
    mock_response.text = '<html><body>Import vellykket</body></html>'
    mock_response.status_code = 200

    mock_client = Mock()
    mock_client.__enter__ = Mock(return_value=mock_client)
    mock_client.__exit__ = Mock(return_value=None)
    mock_client.post = Mock(return_value=mock_response)

    monkeypatch.setattr('httpx.Client', lambda: mock_client)

    # Mock time.sleep
    monkeypatch.setattr('time.sleep', lambda x: None)

    # Første kall er pre_existing_count-sjekken FØR import (tom kø — ikke-scoped
    # publisering, vanlig tilfelle). Deretter "fylles" køen opp til total (1) for
    # pollingen, og er tom igjen ved held-back-sjekken etter publisering.
    submitted_calls = {'n': 0}

    def fake_submitted(lt, ac, **_):
        submitted_calls['n'] += 1
        if submitted_calls['n'] == 1:
            return 0
        return 1 if submitted_calls['n'] <= 3 else 0

    monkeypatch.setattr('src.ao_import_httpx.number_of_sightings_submitted', fake_submitted)

    # Mock publish_all
    def fake_publish(login_token, auth_cookie, temp_sighting_ids=None):
        return {'status': 200}

    monkeypatch.setattr('src.ao_import_httpx.publish_all', fake_publish)

    # Mock file writes
    write_calls = []

    original_open = open

    def fake_open(path, *args, **kwargs):
        if '/tmp/' in str(path) and 'w' in args:
            # Mock write
            class FakeFile:
                def write(self, content):
                    write_calls.append((path, content))

                def __enter__(self):
                    return self

                def __exit__(self, *args):
                    pass

            return FakeFile()
        return original_open(path, *args, **kwargs)

    monkeypatch.setattr('builtins.open', fake_open)

    # Test
    observations = [
        {'species': {'taxonName': 'Gråspurv'}, 'count': '1', 'timestamp': '2024-01-15T14:00:00Z', 'placeName': 'Oslo'}
    ]
    result = post_with_curl(observations, 'LOGIN123', 'AUTH456')

    assert result['success'] is True
    assert result['count'] == 1
    assert result['published'] is True
    assert result['refreshedAuthCookie'] == 'REFRESHED789'
    assert mock_client.post.called


def test_post_with_curl_reports_held_back(monkeypatch):
    """Rader AO underkjenner blir liggende i gjennomgangskøen — det skal meldes fra om."""
    monkeypatch.setattr('src.ao_import_httpx.fetch_csrf_tokens',
                        lambda lt, ac: ('FORM123', 'COOKIE456', None))

    mock_response = Mock()
    mock_response.text = '<html><body>Import vellykket</body></html>'
    mock_response.status_code = 200

    mock_client = Mock()
    mock_client.__enter__ = Mock(return_value=mock_client)
    mock_client.__exit__ = Mock(return_value=None)
    mock_client.post = Mock(return_value=mock_response)

    monkeypatch.setattr('httpx.Client', lambda: mock_client)
    monkeypatch.setattr('time.sleep', lambda x: None)
    monkeypatch.setattr('src.ao_import_httpx.publish_all', lambda lt, ac, temp_sighting_ids=None: {'status': 200})
    # Første kall er pre_existing_count-sjekken FØR import (tom kø). Deretter svarer AO
    # at én observasjon fortsatt ligger til gjennomgang etter publisering.
    submitted_calls = {'n': 0}

    def fake_submitted_held_back(lt, ac, **_):
        submitted_calls['n'] += 1
        return 0 if submitted_calls['n'] == 1 else 1

    monkeypatch.setattr('src.ao_import_httpx.number_of_sightings_submitted', fake_submitted_held_back)

    observations = [
        {'species': {'taxonName': 'Tårnseiler'}, 'count': '6', 'timestamp': '2024-01-15T14:00:00Z', 'placeName': 'Hylkje'}
    ]
    result = post_with_curl(observations, 'LOGIN123', 'AUTH456')

    assert result['success'] is True
    assert result['heldBack'] == 1
    assert 'ikke publisert' in result['message']


def test_post_with_curl_waits_for_queue_before_publishing(monkeypatch):
    """
    Regresjonstest for racet der AOs "importing"-teller når 0 lenge før alle radene
    faktisk er skrevet til gjennomgangskøen (produksjonslogg 2026-09-27: 6 obs sendt,
    kun 1 rukket inn i køen på halvannet sekund). publish_all() skal IKKE kalles før
    NumberOfSightingsSubmitted faktisk har nådd `total`.
    """
    monkeypatch.setattr('src.ao_import_httpx.fetch_csrf_tokens',
                        lambda lt, ac: ('FORM123', 'COOKIE456', None))

    mock_response = Mock()
    mock_response.text = '<html><body>Import vellykket</body></html>'
    mock_response.status_code = 200

    mock_client = Mock()
    mock_client.__enter__ = Mock(return_value=mock_client)
    mock_client.__exit__ = Mock(return_value=None)
    mock_client.post = Mock(return_value=mock_response)

    monkeypatch.setattr('httpx.Client', lambda: mock_client)
    monkeypatch.setattr('time.sleep', lambda x: None)

    # AOs "importing"-teller melder ferdig med det samme (racet i praksis)
    monkeypatch.setattr('src.ao_import_httpx.number_of_sightings_importing', lambda lt, ac: 0)

    # Første kall er pre_existing_count-sjekken FØR import (tom kø — vanlig tilfelle,
    # se post_with_curl). Deretter fylles gjennomgangskøen opp gradvis: 1, 3, 6 (=total)
    # — så tom igjen etter selve publiseringen (siste verdi brukes av
    # _remaining_after_publish).
    submitted_sequence = iter([0, 1, 3, 6, 6, 0])
    submitted_seen = []

    def fake_submitted(lt, ac, **_):
        value = next(submitted_sequence, 0)
        submitted_seen.append(value)
        return value

    monkeypatch.setattr('src.ao_import_httpx.number_of_sightings_submitted', fake_submitted)

    publish_calls = []

    def fake_publish(lt, ac, temp_sighting_ids=None):
        publish_calls.append(len(submitted_seen))
        return {'status': 200}

    monkeypatch.setattr('src.ao_import_httpx.publish_all', fake_publish)

    observations = [
        {'species': {'taxonName': 'Tårnseiler'}, 'count': '1', 'timestamp': '2024-01-15T14:00:00Z', 'placeName': 'Hylkje'}
        for _ in range(6)
    ]
    result = post_with_curl(observations, 'LOGIN123', 'AUTH456')

    assert publish_calls, 'publish_all ble aldri kalt'
    checks_before_publish = submitted_seen[:publish_calls[0]]
    assert checks_before_publish[0] < 6, 'testen sier ingenting hvis køen var full allerede første avlesning'
    assert checks_before_publish[-1] >= 6, 'publish_all ble trigget før køen faktisk var full'
    assert result['success'] is True
    assert 'heldBack' not in result


def test_post_with_curl_no_held_back_when_queue_empty(monkeypatch):
    """Tom gjennomgangskø etter publisering → ingen heldBack, ren suksess."""
    monkeypatch.setattr('src.ao_import_httpx.fetch_csrf_tokens',
                        lambda lt, ac: ('FORM123', 'COOKIE456', None))

    mock_response = Mock()
    mock_response.text = '<html><body>OK</body></html>'
    mock_response.status_code = 200

    mock_client = Mock()
    mock_client.__enter__ = Mock(return_value=mock_client)
    mock_client.__exit__ = Mock(return_value=None)
    mock_client.post = Mock(return_value=mock_response)

    monkeypatch.setattr('httpx.Client', lambda: mock_client)
    monkeypatch.setattr('time.sleep', lambda x: None)
    monkeypatch.setattr('src.ao_import_httpx.publish_all', lambda lt, ac, temp_sighting_ids=None: {'status': 200})
    # Første kall er pre_existing_count-sjekken FØR import (tom kø). Deretter er det
    # pre-publish-gaten (venter på at køen fylles opp til total før publisering
    # trigges) — og til slutt er køen tom igjen etter selve publiseringen.
    submitted_calls = {'n': 0}

    def fake_submitted(lt, ac, **_):
        submitted_calls['n'] += 1
        if submitted_calls['n'] == 1:
            return 0
        return 1 if submitted_calls['n'] <= 3 else 0

    monkeypatch.setattr('src.ao_import_httpx.number_of_sightings_submitted', fake_submitted)

    observations = [
        {'species': {'taxonName': 'Gråspurv'}, 'count': '1', 'timestamp': '2024-01-15T14:00:00Z', 'placeName': 'Oslo'}
    ]
    result = post_with_curl(observations, 'LOGIN123', 'AUTH456')

    assert result['success'] is True
    assert 'heldBack' not in result


def test_post_with_curl_scoped_publish_when_queue_not_empty(monkeypatch):
    """
    Når AOs gjennomgangskø IKKE er tom før import, skal publiseringen begrenses til
    nøyaktig vår batch (scoped publisering mot /PublishSighting/Publish med
    TemporarySightingId) — ikke dra med fremmede, ventende funn i køen.
    Se docs/ao-publish-selective-capture.md og brukerhenvendelsen (Espen, 02.10.2026)
    som avdekket at dette manglet.
    """
    monkeypatch.setattr('src.ao_import_httpx.fetch_csrf_tokens',
                        lambda lt, ac: ('FORM123', 'COOKIE456', None))

    mock_response = Mock()
    mock_response.text = '<html>OK</html>'
    mock_response.status_code = 200
    mock_client = Mock()
    mock_client.__enter__ = Mock(return_value=mock_client)
    mock_client.__exit__ = Mock(return_value=None)
    mock_client.post = Mock(return_value=mock_response)
    monkeypatch.setattr('httpx.Client', lambda: mock_client)
    monkeypatch.setattr('time.sleep', lambda x: None)

    # Køen har 3 fremmede funn fra før denne importen (ikke fra denne sendingen).
    submitted_calls = {'n': 0}

    def fake_submitted(lt, ac, **_):
        submitted_calls['n'] += 1
        return 3 if submitted_calls['n'] == 1 else 5  # 3 fremmede + 2 våre = 5

    monkeypatch.setattr('src.ao_import_httpx.number_of_sightings_submitted', fake_submitted)

    observations = [
        {'species': {'taxonName': 'Gråspurv'}, 'count': '1', 'timestamp': '2024-01-15T14:00:00Z', 'placeName': 'Oslo', 'photo': 'data:image/jpeg;base64,QUJD'},
        {'species': {'taxonName': 'Skjære'}, 'count': '1', 'timestamp': '2024-01-15T14:00:00Z', 'placeName': 'Oslo', 'photo': 'data:image/jpeg;base64,QUJD'},
    ]

    # Tilstandsbasert (ikke kall-telling): køen inneholder våre rader helt til
    # publiseringen faktisk har skjedd. Både poll-gaten, ID-oppslaget og
    # held-back-sjekken leser denne, så antall kall er et implementasjonsdetalj.
    _FREMMED = {'TemporarySightingId': 900, 'PrivateCommentLong': 'fremmed funn, ikke vårt'}
    state = {'published': False}

    def fake_review_rows(lt, ac, size=200):
        if state['published']:
            # Etter publisering: våre to er borte, fremmed ligger fortsatt igjen.
            return [_FREMMED]
        return [
            _FREMMED,
            {'TemporarySightingId': 111, 'PrivateCommentLong': observations[0].get('_importMarker', '')},
            {'TemporarySightingId': 222, 'PrivateCommentLong': observations[1].get('_importMarker', '')},
        ]

    monkeypatch.setattr('src.ao_import_httpx.review_queue_rows', fake_review_rows)

    published_with = {}

    def fake_publish_all(lt, ac, temp_sighting_ids=None):
        published_with['ids'] = temp_sighting_ids
        state['published'] = True
        return {'status': 200}

    monkeypatch.setattr('src.ao_import_httpx.publish_all', fake_publish_all)

    result = post_with_curl(observations, 'LOGIN123', 'AUTH456')

    assert result['success'] is True
    assert result['count'] == 2
    assert 'notPublished' not in result
    assert 'heldBack' not in result
    assert sorted(published_with['ids']) == ['111', '222']


def test_post_with_curl_scoped_publish_without_photos(monkeypatch):
    """
    Når observasjonene IKKE har bilder, men det ligger funn til gjennomgang fra før,
    skal ALLE observasjonene likevel få markør og publiseres selektivt med
    TemporarySightingId — aldri falle tilbake til PublishAll.
    """
    monkeypatch.setattr('src.ao_import_httpx.fetch_csrf_tokens',
                        lambda lt, ac: ('FORM123', 'COOKIE456', None))

    mock_response = Mock()
    mock_response.text = '<html>OK</html>'
    mock_response.status_code = 200
    mock_client = Mock()
    mock_client.__enter__ = Mock(return_value=mock_client)
    mock_client.__exit__ = Mock(return_value=None)
    mock_client.post = Mock(return_value=mock_response)
    monkeypatch.setattr('httpx.Client', lambda: mock_client)
    monkeypatch.setattr('time.sleep', lambda x: None)

    # 1 pre-eksisterende funn til gjennomgang hos AO
    submitted_calls = {'n': 0}
    def fake_submitted(lt, ac, **_):
        submitted_calls['n'] += 1
        return 1 if submitted_calls['n'] == 1 else 3

    monkeypatch.setattr('src.ao_import_httpx.number_of_sightings_submitted', fake_submitted)

    # Observasjoner UTEN bilder
    observations = [
        {'species': {'taxonName': 'Gråtrost'}, 'count': '1', 'timestamp': '2024-01-15T14:00:00Z', 'placeName': 'Oslo'},
        {'species': {'taxonName': 'Kjøttmeis'}, 'count': '2', 'timestamp': '2024-01-15T14:00:00Z', 'placeName': 'Oslo'},
    ]

    _FREMMED = {'TemporarySightingId': 999, 'PrivateCommentLong': 'ligger til gjennomgang fra før'}
    state = {'published': False}

    def fake_review_rows(lt, ac, size=200):
        if state['published']:
            return [_FREMMED]
        return [
            _FREMMED,
            {'TemporarySightingId': 111, 'PrivateCommentLong': observations[0].get('_importMarker', '')},
            {'TemporarySightingId': 222, 'PrivateCommentLong': observations[1].get('_importMarker', '')},
        ]

    monkeypatch.setattr('src.ao_import_httpx.review_queue_rows', fake_review_rows)

    published_with = {}
    def fake_publish_all(lt, ac, temp_sighting_ids=None):
        published_with['ids'] = temp_sighting_ids
        state['published'] = True
        return {'status': 200}

    monkeypatch.setattr('src.ao_import_httpx.publish_all', fake_publish_all)

    result = post_with_curl(observations, 'LOGIN123', 'AUTH456')

    assert result['success'] is True
    assert result['count'] == 2
    # Begge observasjonene skal ha fått _importMarker selv om de ikke har foto
    assert observations[0].get('_importMarker', '').startswith('#imp-')
    assert observations[1].get('_importMarker', '').startswith('#imp-')
    # Kun våre to temp-ID-er ble publisert — fremmed funn ble aldri publisert
    assert sorted(published_with['ids']) == ['111', '222']


def test_post_with_curl_scoped_publish_aborts_when_nothing_matches(monkeypatch):
    """
    Hvis INGEN av observasjonene finnes igjen i gjennomgangskøen etter import, skal
    publisering avbrytes HELT — aldri falle tilbake til å publisere alt (ville dratt med
    fremmede, ventende funn i køen). Fail-safe fremfor å gjette.
    """
    monkeypatch.setattr('src.ao_import_httpx.fetch_csrf_tokens',
                        lambda lt, ac: ('FORM123', 'COOKIE456', None))

    mock_response = Mock()
    mock_response.text = '<html>OK</html>'
    mock_response.status_code = 200
    mock_client = Mock()
    mock_client.__enter__ = Mock(return_value=mock_client)
    mock_client.__exit__ = Mock(return_value=None)
    mock_client.post = Mock(return_value=mock_response)
    monkeypatch.setattr('httpx.Client', lambda: mock_client)
    monkeypatch.setattr('time.sleep', lambda x: None)

    submitted_calls = {'n': 0}

    def fake_submitted(lt, ac, **_):
        submitted_calls['n'] += 1
        return 3 if submitted_calls['n'] == 1 else 10

    monkeypatch.setattr('src.ao_import_httpx.number_of_sightings_submitted', fake_submitted)
    monkeypatch.setattr('src.ao_import_httpx.review_queue_rows', lambda lt, ac, size=200: [])
    # Markørene dukker aldri opp i køen, så poll-gaten ville her brukt hele sin reelle
    # tidsgrense på å vente forgjeves. Det er riktig oppførsel i produksjon, men testen
    # handler om hva som skjer ETTER at ventingen gir opp — så vi hopper over selve
    # ventingen.
    monkeypatch.setattr('src.ao_import_httpx._poll_importing_done',
                        lambda *a, **kw: None)

    publish_calls = []

    def fake_publish_all(lt, ac, temp_sighting_ids=None):
        publish_calls.append(temp_sighting_ids)
        return {'status': 200}

    monkeypatch.setattr('src.ao_import_httpx.publish_all', fake_publish_all)

    observations = [
        {'species': {'taxonName': 'Gråspurv'}, 'count': '1', 'timestamp': '2024-01-15T14:00:00Z', 'placeName': 'Oslo', 'photo': 'data:image/jpeg;base64,QUJD'}
    ]
    result = post_with_curl(observations, 'LOGIN123', 'AUTH456')

    assert result['success'] is False
    assert result['published'] is False
    assert publish_calls == []  # publish_all ble ALDRI kalt


def test_post_with_curl_retry_treats_vanished_rows_as_published(monkeypatch):
    """
    `publish_all` kaster unntak på forsøk 1, men AO har FAKTISK publisert radene
    server-side (unntaket traff på vei hjem — f.eks. timeout på responsen). Ved forsøk 2
    er radene dermed borte fra gjennomgangskøen.

    Det skal tolkes som vellykket publisering, ikke som feil. Rapporterte vi «feilet»
    her, ville brukeren sendt på nytt og duplisert funnet hos AO.
    """
    monkeypatch.setattr('src.ao_import_httpx.fetch_csrf_tokens',
                        lambda lt, ac: ('FORM123', 'COOKIE456', None))

    mock_response = Mock()
    mock_response.text = '<html>OK</html>'
    mock_response.status_code = 200
    mock_client = Mock()
    mock_client.__enter__ = Mock(return_value=mock_client)
    mock_client.__exit__ = Mock(return_value=None)
    mock_client.post = Mock(return_value=mock_response)
    monkeypatch.setattr('httpx.Client', lambda: mock_client)
    monkeypatch.setattr('time.sleep', lambda x: None)

    # Ikke-tom kø før import → scoped publisering
    monkeypatch.setattr('src.ao_import_httpx.number_of_sightings_submitted', lambda lt, ac, **_: 2)

    observations = [
        {'species': {'taxonName': 'Gråspurv'}, 'count': '1', 'timestamp': '2024-01-15T14:00:00Z', 'placeName': 'Oslo', 'photo': 'data:image/jpeg;base64,QUJD'}
    ]

    _FREMMED = {'TemporarySightingId': 900, 'PrivateCommentLong': 'fremmed funn'}
    state = {'published': False}

    def fake_review_rows(lt, ac, size=200):
        if state['published']:
            return [_FREMMED]
        return [
            _FREMMED,
            {'TemporarySightingId': 111, 'PrivateCommentLong': observations[0].get('_importMarker', '')},
        ]

    monkeypatch.setattr('src.ao_import_httpx.review_queue_rows', fake_review_rows)

    attempts = []

    def fake_publish_all(lt, ac, temp_sighting_ids=None):
        attempts.append(temp_sighting_ids)
        state['published'] = True          # AO publiserte faktisk ...
        raise httpx.ReadTimeout('timeout på vei hjem')   # ... men vi fikk aldri svaret

    monkeypatch.setattr('src.ao_import_httpx.publish_all', fake_publish_all)

    result = post_with_curl(observations, 'LOGIN123', 'AUTH456')

    assert result['success'] is True, 'allerede publiserte funn ble feilrapportert som feilet'
    assert result['published'] is True
    assert len(attempts) == 1, 'skal ikke prøve å publisere på nytt når radene alt er borte'
    assert 'heldBack' not in result


def test_post_with_curl_unknown_queue_count_waits_for_markers(monkeypatch):
    """
    Svarer ikke tellerendepunktet FØR import (None), vet vi ikke hvor mange fremmede funn
    som lå i køen fra før. Da må poll-gaten vente på at VÅRE markører faktisk dukker opp
    i køen — ikke på at et absolutt tall passerer en terskel regnet ut fra baseline 0.

    Uten dette ville `submitted >= total` vært sann umiddelbart (køen inneholdt allerede
    5 fremmede rader), og publiseringen gått FØR AO rakk å skrive inn våre egne rader.
    """
    monkeypatch.setattr('src.ao_import_httpx.fetch_csrf_tokens',
                        lambda lt, ac: ('FORM123', 'COOKIE456', None))

    mock_response = Mock()
    mock_response.text = '<html>OK</html>'
    mock_response.status_code = 200
    mock_client = Mock()
    mock_client.__enter__ = Mock(return_value=mock_client)
    mock_client.__exit__ = Mock(return_value=None)
    mock_client.post = Mock(return_value=mock_response)
    monkeypatch.setattr('httpx.Client', lambda: mock_client)
    monkeypatch.setattr('time.sleep', lambda x: None)

    # Tellerendepunktet er nede hele veien → køstørrelsen er ukjent
    monkeypatch.setattr('src.ao_import_httpx.number_of_sightings_submitted', lambda lt, ac, **_: None)
    # AOs "importing"-teller melder ferdig med det samme (racet i praksis)
    monkeypatch.setattr('src.ao_import_httpx.number_of_sightings_importing', lambda lt, ac: 0)

    observations = [
        {'species': {'taxonName': 'Gråspurv'}, 'count': '1', 'timestamp': '2024-01-15T14:00:00Z', 'placeName': 'Oslo', 'photo': 'data:image/jpeg;base64,QUJD'}
    ]

    fremmede = [{'TemporarySightingId': 900 + i, 'PrivateCommentLong': f'fremmed {i}'} for i in range(5)]
    rows_state = {'calls': 0, 'published': False, 'sizes': []}

    def fake_review_rows(lt, ac, size=200):
        rows_state['calls'] += 1
        rows_state['sizes'].append(size)
        if rows_state['published']:
            return list(fremmede)
        if rows_state['calls'] < 3:
            return list(fremmede)      # AO har ennå ikke skrevet inn vår rad
        return fremmede + [
            {'TemporarySightingId': 111, 'PrivateCommentLong': observations[0].get('_importMarker', '')},
        ]

    monkeypatch.setattr('src.ao_import_httpx.review_queue_rows', fake_review_rows)

    publish_at = {}

    def fake_publish_all(lt, ac, temp_sighting_ids=None):
        publish_at['calls'] = rows_state['calls']
        publish_at['ids'] = temp_sighting_ids
        rows_state['published'] = True
        return {'status': 200}

    monkeypatch.setattr('src.ao_import_httpx.publish_all', fake_publish_all)

    result = post_with_curl(observations, 'LOGIN123', 'AUTH456')

    assert result['success'] is True
    assert publish_at['ids'] == ['111']
    assert publish_at['calls'] >= 3, 'publiserte før vår egen rad var skrevet inn i køen'
    # Ukjent køstørrelse → romslig vindu, ikke standard 200 (ellers kan egne rader falle utenfor)
    assert rows_state['sizes'][0] == 500


def test_post_with_curl_uploads_photo_via_marker_matching(monkeypatch):
    """Observasjon med bilde skal matches mot riktig SightingId via markøren i privat
    kommentar (review_queue_rows) og lastes opp før publisering."""
    monkeypatch.setattr('src.ao_import_httpx.fetch_csrf_tokens',
                        lambda lt, ac: ('FORM123', 'COOKIE456', None))

    mock_response = Mock()
    mock_response.text = '<html></html>'
    mock_response.status_code = 200
    mock_client = Mock()
    mock_client.__enter__ = Mock(return_value=mock_client)
    mock_client.__exit__ = Mock(return_value=None)
    mock_client.post = Mock(return_value=mock_response)
    monkeypatch.setattr('httpx.Client', lambda: mock_client)
    monkeypatch.setattr('time.sleep', lambda x: None)
    monkeypatch.setattr('src.ao_import_httpx.publish_all', lambda lt, ac, temp_sighting_ids=None: {'status': 200})
    # Første kall er pre_existing_count-sjekken FØR import (tom kø — ikke-scoped
    # publisering, testen gjelder bildematching). Deretter "fylles" køen opp til total
    # (1) for pollingen, og er tom igjen ved held-back-sjekken etter publisering.
    submitted_calls = {'n': 0}

    def fake_submitted(lt, ac, **_):
        submitted_calls['n'] += 1
        if submitted_calls['n'] == 1:
            return 0
        return 1 if submitted_calls['n'] <= 3 else 0

    monkeypatch.setattr('src.ao_import_httpx.number_of_sightings_submitted', fake_submitted)

    observations = [{
        'species': {'taxonName': 'Fiskemåke'}, 'count': '1',
        'timestamp': '2024-01-15T14:00:00Z', 'placeName': 'Oslo',
        'photo': 'data:image/jpeg;base64,QUJD',  # b'ABC'
    }]

    # review_queue_rows leser _importMarker fra observasjonen direkte — den settes av
    # post_with_curl selv (secrets.token_hex), så vi kan ikke forhåndskjenne verdien.
    def fake_review_rows(login_token, auth_cookie, size=200):
        return [{'SightingId': 999888, 'TemporarySightingId': 555777,
                 'PrivateCommentLong': observations[0].get('_importMarker', '')}]

    upload_calls = []

    def fake_upload_image(sighting_id, image_bytes, filename, login_token, auth_cookie, media_license='10'):
        upload_calls.append((sighting_id, image_bytes))
        return {'id': 123}

    monkeypatch.setattr('src.ao_import_httpx.review_queue_rows', fake_review_rows)
    monkeypatch.setattr('src.ao_import_httpx.upload_image', fake_upload_image)

    result = post_with_curl(observations, 'LOGIN123', 'AUTH456')

    assert result['success'] is True
    assert 'imagesFailed' not in result
    assert len(upload_calls) == 1
    assert upload_calls[0][0] == 999888
    assert upload_calls[0][1] == b'ABC'
    assert observations[0]['_importMarker'].startswith('#imp-')


def test_post_with_curl_uploads_photo_when_marker_shares_column_with_private_comment(monkeypatch):
    """Markøren deler kolonne med en ekte privat kommentar (se ao_import.py) — matching
    må fortsatt finne raden selv om PrivateCommentLong ikke er markøren alene."""
    monkeypatch.setattr('src.ao_import_httpx.fetch_csrf_tokens',
                        lambda lt, ac: ('FORM123', 'COOKIE456', None))

    mock_response = Mock()
    mock_response.text = '<html></html>'
    mock_response.status_code = 200
    mock_client = Mock()
    mock_client.__enter__ = Mock(return_value=mock_client)
    mock_client.__exit__ = Mock(return_value=None)
    mock_client.post = Mock(return_value=mock_response)
    monkeypatch.setattr('httpx.Client', lambda: mock_client)
    monkeypatch.setattr('time.sleep', lambda x: None)
    monkeypatch.setattr('src.ao_import_httpx.publish_all', lambda lt, ac, temp_sighting_ids=None: {'status': 200})
    # Første kall er pre_existing_count-sjekken FØR import (tom kø — ikke-scoped
    # publisering, testen gjelder bildematching). Deretter "fylles" køen opp til total
    # (1) for pollingen, og er tom igjen ved held-back-sjekken etter publisering.
    submitted_calls = {'n': 0}

    def fake_submitted(lt, ac, **_):
        submitted_calls['n'] += 1
        if submitted_calls['n'] == 1:
            return 0
        return 1 if submitted_calls['n'] <= 3 else 0

    monkeypatch.setattr('src.ao_import_httpx.number_of_sightings_submitted', fake_submitted)

    observations = [{
        'species': {'taxonName': 'Fiskemåke'}, 'count': '1',
        'timestamp': '2024-01-15T14:00:00Z', 'placeName': 'Oslo',
        'photo': 'data:image/jpeg;base64,QUJD',  # b'ABC'
        'privateComment': 'Sett sammen med Kari',
    }]

    def fake_review_rows(login_token, auth_cookie, size=200):
        marker = observations[0].get('_importMarker', '')
        return [{'SightingId': 999888, 'PrivateCommentLong': f'Sett sammen med Kari {marker}'}]

    upload_calls = []

    def fake_upload_image(sighting_id, image_bytes, filename, login_token, auth_cookie, media_license='10'):
        upload_calls.append((sighting_id, image_bytes))
        return {'id': 123}

    monkeypatch.setattr('src.ao_import_httpx.review_queue_rows', fake_review_rows)
    monkeypatch.setattr('src.ao_import_httpx.upload_image', fake_upload_image)

    result = post_with_curl(observations, 'LOGIN123', 'AUTH456')

    assert result['success'] is True
    assert 'imagesFailed' not in result
    assert len(upload_calls) == 1
    assert upload_calls[0][0] == 999888


def test_post_with_curl_no_photo_never_gets_import_marker_or_private_comment(monkeypatch):
    """Observasjoner uten foto skal aldri få importMarker eller privat kommentar i CSV-payload."""
    monkeypatch.setattr('src.ao_import_httpx.fetch_csrf_tokens',
                        lambda lt, ac: ('FORM123', 'COOKIE456', None))

    posted_csv = []
    mock_response = Mock()
    mock_response.text = '<html>OK</html>'
    mock_response.status_code = 200
    mock_client = Mock()
    mock_client.__enter__ = Mock(return_value=mock_client)
    mock_client.__exit__ = Mock(return_value=None)

    def fake_post(url, **kwargs):
        content = kwargs.get('content', '')
        import urllib.parse
        parsed = urllib.parse.parse_qs(content)
        obs_csv = parsed.get('ImportSightingViewModel.Observations', [''])[0]
        posted_csv.append(obs_csv)
        return mock_response

    mock_client.post = fake_post
    monkeypatch.setattr('httpx.Client', lambda: mock_client)
    monkeypatch.setattr('time.sleep', lambda x: None)
    monkeypatch.setattr('src.ao_import_httpx._poll_importing_done', lambda *a, **kw: True)
    monkeypatch.setattr('src.ao_import_httpx.publish_all', lambda lt, ac, temp_sighting_ids=None: {'status': 200})
    monkeypatch.setattr('src.ao_import_httpx.number_of_sightings_submitted', lambda lt, ac, **_: 0)

    observations = [
        {'species': {'taxonName': 'Gråspurv'}, 'count': '1', 'timestamp': '2024-01-15T14:00:00Z', 'placeName': 'Oslo'},
        {'species': {'taxonName': 'Kjøttmeis'}, 'count': '2', 'timestamp': '2024-01-15T14:00:00Z', 'placeName': 'Oslo'}
    ]

    result = post_with_curl(observations, 'LOGIN123', 'AUTH456')

    assert result['success'] is True
    # Ingen av observasjonene skal ha fått _importMarker
    assert '_importMarker' not in observations[0]
    assert '_importMarker' not in observations[1]

    # I CSV-dataene skal privat kommentar (kolonne 15) være helt tom
    assert len(posted_csv) == 1
    rows = posted_csv[0].split('\r\n')
    assert len(rows) >= 3
    col_gråspurv = rows[1].split('\t')[15]
    col_kjøttmeis = rows[2].split('\t')[15]
    assert col_gråspurv == ''
    assert col_kjøttmeis == ''


def test_post_with_curl_only_photo_observation_gets_import_marker_and_private_comment(monkeypatch):
    """Kun observasjon med bilde skal få markør/privat kommentar i CSV-payload."""
    monkeypatch.setattr('src.ao_import_httpx.fetch_csrf_tokens',
                        lambda lt, ac: ('FORM123', 'COOKIE456', None))

    posted_csv = []
    mock_response = Mock()
    mock_response.text = '<html>OK</html>'
    mock_response.status_code = 200
    mock_client = Mock()
    mock_client.__enter__ = Mock(return_value=mock_client)
    mock_client.__exit__ = Mock(return_value=None)

    def fake_post(url, **kwargs):
        content = kwargs.get('content', '')
        import urllib.parse
        parsed = urllib.parse.parse_qs(content)
        obs_csv = parsed.get('ImportSightingViewModel.Observations', [''])[0]
        posted_csv.append(obs_csv)
        return mock_response

    mock_client.post = fake_post
    monkeypatch.setattr('httpx.Client', lambda: mock_client)
    monkeypatch.setattr('time.sleep', lambda x: None)
    monkeypatch.setattr('src.ao_import_httpx._poll_importing_done', lambda *a, **kw: True)
    monkeypatch.setattr('src.ao_import_httpx.publish_all', lambda lt, ac, temp_sighting_ids=None: {'status': 200})
    monkeypatch.setattr('src.ao_import_httpx.number_of_sightings_submitted', lambda lt, ac, **_: 0)

    observations = [
        {'species': {'taxonName': 'Gråspurv'}, 'count': '1', 'timestamp': '2024-01-15T14:00:00Z', 'placeName': 'Oslo'},
        {'species': {'taxonName': 'Kjøttmeis'}, 'count': '2', 'timestamp': '2024-01-15T14:00:00Z', 'placeName': 'Oslo', 'photo': 'data:image/jpeg;base64,QUJD'}
    ]

    def fake_review_rows(lt, ac, size=200):
        # Svar med en rad som matcher kjøttmeis-markøren
        marker = observations[1].get('_importMarker', '')
        return [{'SightingId': 777, 'TemporarySightingId': 888, 'PrivateCommentLong': marker}]

    monkeypatch.setattr('src.ao_import_httpx.review_queue_rows', fake_review_rows)
    monkeypatch.setattr('src.ao_import_httpx.upload_image', lambda *a, **kw: {'id': 1})

    result = post_with_curl(observations, 'LOGIN123', 'AUTH456')

    assert result['success'] is True
    # Gråspurv (uten foto) skal IKKE ha _importMarker
    assert '_importMarker' not in observations[0]
    # Kjøttmeis (med foto) SKAL ha _importMarker
    assert '_importMarker' in observations[1]
    assert observations[1]['_importMarker'].startswith('#imp-')

    # Sjekk CSV-innhold
    assert len(posted_csv) == 1
    rows = posted_csv[0].split('\r\n')
    col_gråspurv = rows[1].split('\t')[15]
    col_kjøttmeis = rows[2].split('\t')[15]
    assert col_gråspurv == ''
    assert col_kjøttmeis == observations[1]['_importMarker']


def test_post_with_curl_reports_failed_image_without_blocking_publish(monkeypatch):
    """Et bilde som ikke lar seg matche skal aldri hindre selve publiseringen."""
    monkeypatch.setattr('src.ao_import_httpx.fetch_csrf_tokens',
                        lambda lt, ac: ('FORM123', 'COOKIE456', None))

    mock_response = Mock()
    mock_response.text = '<html></html>'
    mock_response.status_code = 200
    mock_client = Mock()
    mock_client.__enter__ = Mock(return_value=mock_client)
    mock_client.__exit__ = Mock(return_value=None)
    mock_client.post = Mock(return_value=mock_response)
    monkeypatch.setattr('httpx.Client', lambda: mock_client)
    monkeypatch.setattr('time.sleep', lambda x: None)
    monkeypatch.setattr('src.ao_import_httpx.publish_all', lambda lt, ac, temp_sighting_ids=None: {'status': 200})
    # Første kall er pre_existing_count-sjekken FØR import (tom kø — ikke-scoped
    # publisering). Deretter er køen "fylt" med vår ene obs for pollingen, så tom igjen
    # ved held-back-sjekken. Selve gjennomgangskøen (review_queue_rows) er tom gjennom
    # hele testen → ingen rad matcher bildemarkøren.
    submitted_calls = {'n': 0}

    def fake_submitted(lt, ac, **_):
        submitted_calls['n'] += 1
        if submitted_calls['n'] == 1:
            return 0
        return 1 if submitted_calls['n'] <= 3 else 0

    monkeypatch.setattr('src.ao_import_httpx.number_of_sightings_submitted', fake_submitted)
    monkeypatch.setattr('src.ao_import_httpx.review_queue_rows', lambda lt, ac, size=200: [])

    observations = [{
        'species': {'taxonName': 'Tårnseiler'}, 'count': '1',
        'timestamp': '2024-01-15T14:00:00Z', 'placeName': 'Oslo',
        'photo': 'data:image/jpeg;base64,QUJD',
    }]

    result = post_with_curl(observations, 'LOGIN123', 'AUTH456')

    assert result['success'] is True
    assert result['imagesFailed'] == ['Tårnseiler']


def test_upload_pending_images_no_photos_is_noop(monkeypatch):
    """Uten vedlagte bilder skal ingen nettverkskall til review_queue_rows/upload_image gjøres."""
    called = []
    monkeypatch.setattr('src.ao_import_httpx.review_queue_rows',
                        lambda *a, **kw: called.append('review') or [])
    observations = [{'species': {'taxonName': 'Gråspurv'}, 'count': '1'}]
    failed = _upload_pending_images(observations, 'LOGIN', 'AUTH')
    assert failed == []
    assert called == []


# ============================================================================
# Del 3b: _resolve_temp_ids_for_publish (scoped publisering — ID-oppslag)
# ============================================================================

def test_resolve_temp_ids_for_publish_matches_via_marker():
    observations = [
        {'species': {'taxonName': 'Gråspurv'}, '_importMarker': '#imp-aaa1'},
        {'species': {'taxonName': 'Skjære'}, '_importMarker': '#imp-bbb2'},
    ]
    rows = [
        {'TemporarySightingId': 111, 'PrivateCommentLong': 'Sett sammen med Kari #imp-aaa1'},
        {'TemporarySightingId': 222, 'PrivateCommentLong': '#imp-bbb2'},
    ]
    temp_ids, unmatched = _resolve_temp_ids_for_publish(observations, rows)
    assert temp_ids == ['111', '222']
    assert unmatched == []


def test_resolve_temp_ids_for_publish_unmatched_is_fail_safe():
    """En observasjon vi ikke finner igjen i køen skal IKKE publiseres — rapporteres
    som umatchet i stedet for å gjette feil ID eller droppe den stille."""
    observations = [
        {'species': {'taxonName': 'Gråspurv'}, '_importMarker': '#imp-aaa1'},
        {'species': {'taxonName': 'Tårnseiler'}, '_importMarker': '#imp-missing'},
    ]
    rows = [
        {'TemporarySightingId': 111, 'PrivateCommentLong': '#imp-aaa1'},
    ]
    temp_ids, unmatched = _resolve_temp_ids_for_publish(observations, rows)
    assert temp_ids == ['111']
    assert unmatched == ['Tårnseiler']


def test_resolve_temp_ids_for_publish_no_marker_is_unmatched():
    """En observasjon uten markør i det hele tatt (skulle ikke skje i scoped modus, men
    skal fortsatt håndteres trygt) regnes som umatchet, ikke som en krasj."""
    observations = [{'species': {'taxonName': 'Linerle'}}]
    temp_ids, unmatched = _resolve_temp_ids_for_publish(observations, [])
    assert temp_ids == []
    assert unmatched == ['Linerle']


def test_find_row_for_marker_substring_match():
    rows = [{'PrivateCommentLong': 'Noe tekst #imp-xyz mer tekst', 'TemporarySightingId': 1}]
    assert _find_row_for_marker(rows, '#imp-xyz') == rows[0]
    assert _find_row_for_marker(rows, '#imp-annen') is None


def test_decode_data_url():
    assert _decode_data_url('data:image/jpeg;base64,QUJD') == b'ABC'
    with pytest.raises(ValueError):
        _decode_data_url('ikke-en-data-url')


def test_upload_image_handles_non_json_response(monkeypatch):
    """
    Bekreftet i praksis 03.08.2026: AOs opplastingsrespons er ikke alltid ren JSON — den
    kom pakket inn i HTML selv om bildet ble korrekt lastet opp (HTTP 200). `response.json()`
    feilet da med "Expecting value: line 1 column 1 (char 0)" og fikk et vellykket opplastet
    bilde til å rapporteres som mislykket. Skal nå hverken krasje eller feilrapportere.
    """
    get_response = Mock()
    get_response.text = '<html><input name="__RequestVerificationToken" value="FORMTOK"/></html>'
    get_response.status_code = 200
    get_response.raise_for_status = Mock()
    get_response.cookies = {'__RequestVerificationToken': 'COOKIETOK'}

    post_response = Mock()
    post_response.status_code = 200
    post_response.text = '<textarea>{"id": 42, "SightingId": 999}</textarea>'
    post_response.json = Mock(side_effect=ValueError('Expecting value: line 1 column 1 (char 0)'))

    mock_client = Mock()
    mock_client.__enter__ = Mock(return_value=mock_client)
    mock_client.__exit__ = Mock(return_value=None)
    mock_client.get = Mock(return_value=get_response)
    mock_client.post = Mock(return_value=post_response)
    monkeypatch.setattr('httpx.Client', lambda: mock_client)

    result = upload_image(999, b'ABC', 'bilde.jpg', 'LOGIN', 'AUTH')

    assert result == {'id': 42, 'SightingId': 999}


def test_upload_image_non_json_without_embedded_json_returns_empty_dict(monkeypatch):
    """Ingen JSON å finne i det hele tatt → tomt resultat, ikke unntak (status < 400 holder)."""
    get_response = Mock()
    get_response.text = '<html><input name="__RequestVerificationToken" value="FORMTOK"/></html>'
    get_response.status_code = 200
    get_response.raise_for_status = Mock()
    get_response.cookies = {'__RequestVerificationToken': 'COOKIETOK'}

    post_response = Mock()
    post_response.status_code = 200
    post_response.text = '<html>OK</html>'
    post_response.json = Mock(side_effect=ValueError('Expecting value'))

    mock_client = Mock()
    mock_client.__enter__ = Mock(return_value=mock_client)
    mock_client.__exit__ = Mock(return_value=None)
    mock_client.get = Mock(return_value=get_response)
    mock_client.post = Mock(return_value=post_response)
    monkeypatch.setattr('httpx.Client', lambda: mock_client)

    result = upload_image(999, b'ABC', 'bilde.jpg', 'LOGIN', 'AUTH')

    assert result == {}


# ============================================================================
# Del 4: publish_all Flow
# ============================================================================

def test_publish_all_success(monkeypatch):
    """Test vellykket publisering."""
    call_count = [0]

    def mock_client_factory():
        call_count[0] += 1

        mock_client = Mock()
        mock_client.__enter__ = Mock(return_value=mock_client)
        mock_client.__exit__ = Mock(return_value=None)

        # Første kall: GET ReviewSighting
        if call_count[0] == 1:
            mock_get_response = Mock()
            mock_get_response.text = '<input name="__RequestVerificationToken" value="REVIEWFORM" />'
            mock_get_response.status_code = 200
            mock_get_response.cookies = httpx.Cookies()
            mock_get_response.cookies.set('__RequestVerificationToken', 'REVIEWCOOKIE')

            def mock_raise_for_status():
                pass
            mock_get_response.raise_for_status = mock_raise_for_status

            mock_client.get = Mock(return_value=mock_get_response)
            return mock_client

        # Andre kall: POST PublishAll
        else:
            mock_post_response = Mock()
            mock_post_response.text = '<html>Success</html>'
            mock_post_response.status_code = 200

            mock_client.post = Mock(return_value=mock_post_response)
            return mock_client

    monkeypatch.setattr('httpx.Client', mock_client_factory)

    # Mock file open
    original_open = open

    def fake_open(path, *args, **kwargs):
        if '/tmp/' in str(path) and 'w' in args:
            # Mock write
            class FakeFile:
                def write(self, content):
                    pass

                def __enter__(self):
                    return self

                def __exit__(self, *args):
                    pass

            return FakeFile()
        return original_open(path, *args, **kwargs)

    monkeypatch.setattr('builtins.open', fake_open)

    # Test
    result = publish_all('LOGIN123', 'AUTH456')

    assert result['status'] == 200  # int, ikke string
    assert call_count[0] == 2  # GET + POST


def test_publish_all_scoped_posts_to_publish_endpoint_with_temp_ids(monkeypatch):
    """
    Med temp_sighting_ids skal /PublishSighting/Publish brukes (ikke /PublishAll), med
    SelectedTempSightings(ToPublishIds)=<kommaseparerte TemporarySightingId> satt — det
    bekreftede feltformatet, se docs/ao-publish-selective-capture.md.
    """
    call_count = [0]
    captured = {}

    def mock_client_factory():
        call_count[0] += 1
        mock_client = Mock()
        mock_client.__enter__ = Mock(return_value=mock_client)
        mock_client.__exit__ = Mock(return_value=None)

        if call_count[0] == 1:
            mock_get_response = Mock()
            mock_get_response.text = '<input name="__RequestVerificationToken" value="REVIEWFORM" />'
            mock_get_response.status_code = 200
            mock_get_response.cookies = httpx.Cookies()
            mock_get_response.cookies.set('__RequestVerificationToken', 'REVIEWCOOKIE')
            mock_get_response.raise_for_status = Mock()
            mock_client.get = Mock(return_value=mock_get_response)
            return mock_client

        def fake_post(url, content=None, **kwargs):
            captured['url'] = url
            captured['content'] = content
            mock_post_response = Mock()
            mock_post_response.status_code = 200
            mock_post_response.text = '<html>Success</html>'
            return mock_post_response

        mock_client.post = Mock(side_effect=fake_post)
        return mock_client

    monkeypatch.setattr('httpx.Client', mock_client_factory)

    result = publish_all('LOGIN123', 'AUTH456', temp_sighting_ids=['30655382', '30655383'])

    assert result['status'] == 200
    assert captured['url'] == 'https://www.artsobservasjoner.no/PublishSighting/Publish'
    assert 'ReviewSightingViewModel.SightingsToPublishIds=30655382%2C30655383' in captured['content']
    # #PublishForm har kun fire felt — ingen SelectedTempSightings (ga HTTP 500 fra AO)
    assert 'SelectedTempSightings' not in captured['content']


def test_publish_all_without_temp_ids_uses_publish_all_endpoint(monkeypatch):
    """temp_sighting_ids=None (standard) skal fortsatt bruke /PublishAll, uendret."""
    call_count = [0]
    captured = {}

    def mock_client_factory():
        call_count[0] += 1
        mock_client = Mock()
        mock_client.__enter__ = Mock(return_value=mock_client)
        mock_client.__exit__ = Mock(return_value=None)

        if call_count[0] == 1:
            mock_get_response = Mock()
            mock_get_response.text = '<input name="__RequestVerificationToken" value="REVIEWFORM" />'
            mock_get_response.status_code = 200
            mock_get_response.cookies = httpx.Cookies()
            mock_get_response.cookies.set('__RequestVerificationToken', 'REVIEWCOOKIE')
            mock_get_response.raise_for_status = Mock()
            mock_client.get = Mock(return_value=mock_get_response)
            return mock_client

        def fake_post(url, content=None, **kwargs):
            captured['url'] = url
            captured['content'] = content
            mock_post_response = Mock()
            mock_post_response.status_code = 200
            mock_post_response.text = '<html>Success</html>'
            return mock_post_response

        mock_client.post = Mock(side_effect=fake_post)
        return mock_client

    monkeypatch.setattr('httpx.Client', mock_client_factory)

    result = publish_all('LOGIN123', 'AUTH456')

    assert result['status'] == 200
    assert captured['url'] == 'https://www.artsobservasjoner.no/PublishSighting/PublishAll'
    assert captured['content'].endswith('ReviewSightingViewModel.SightingsToPublishIds=')


# ============================================================================
# Del 5: API Endpoint Integration
# ============================================================================

def test_ao_import_endpoint(monkeypatch):
    """Test /api/ao-import endpoint."""
    # Mock post_with_curl - må mocke der den brukes (i server.py)
    def fake_post(observations, login_token, auth_cookie, area_id=''):
        return {
            'success': True,
            'message': f'{len(observations)} observasjoner importert',
            'count': len(observations),
            'published': True,
            'refreshedAuthCookie': None
        }

    # Import server module først for å mocke i riktig kontekst
    import server
    monkeypatch.setattr('server.post_with_curl', fake_post)

    # Start server
    port = 38010
    srv = start_server(port)
    time.sleep(0.05)

    try:
        # Test request
        r = requests.post(
            f'http://127.0.0.1:{port}/api/ao-import',
            json={
                'observations': [
                    {'species': {'taxonName': 'Gråspurv'}, 'count': '1'},
                    {'species': {'taxonName': 'Skjære'}, 'count': '2'}
                ],
                'loginToken': 'LOGIN123',
                'authCookie': 'AUTH456'
            }
        )

        assert r.status_code == 200
        data = r.json()
        assert data['success'] is True
        assert data['count'] == 2
        assert data['published'] is True

    finally:
        srv.shutdown()


def test_ao_import_endpoint_missing_params():
    """Test /api/ao-import uten påkrevde parametere."""
    port = 38011
    srv = start_server(port)
    time.sleep(0.05)

    try:
        # Mangler loginToken
        r = requests.post(
            f'http://127.0.0.1:{port}/api/ao-import',
            json={
                'observations': [{'species': 'Gråspurv'}],
                'authCookie': 'AUTH456'
            }
        )
        assert r.status_code == 400

        # Mangler authCookie
        r = requests.post(
            f'http://127.0.0.1:{port}/api/ao-import',
            json={
                'observations': [{'species': 'Gråspurv'}],
                'loginToken': 'LOGIN123'
            }
        )
        assert r.status_code == 400

    finally:
        srv.shutdown()


# ============================================================================
# Del 6: Login Endpoint
# ============================================================================

def test_ao_login_endpoint(monkeypatch):
    """Test /api/ao-login endpoint."""
    # Mock login_to_ao - må mocke der den brukes (i server.py)
    def fake_login(username, password):
        if username == 'testuser' and password == 'testpass':
            return {
                'authCookie': 'TESTAUTHCOOKIE123',
                'loginToken': '12345:abcdef',
                'userId': '12345'
            }
        raise ValueError('Feil brukernavn eller passord')

    import server
    monkeypatch.setattr('server.login_to_ao', fake_login)

    # Start server
    port = 38012
    srv = start_server(port)
    time.sleep(0.05)

    try:
        # Test vellykket login
        r = requests.post(
            f'http://127.0.0.1:{port}/api/ao-login',
            json={
                'username': 'testuser',
                'password': 'testpass'
            }
        )

        assert r.status_code == 200
        data = r.json()
        assert data['success'] is True
        assert data['authCookie'] == 'TESTAUTHCOOKIE123'
        assert data['loginToken'] == '12345:abcdef'
        assert data['userId'] == '12345'

        # Test feil credentials
        r = requests.post(
            f'http://127.0.0.1:{port}/api/ao-login',
            json={
                'username': 'wronguser',
                'password': 'wrongpass'
            }
        )

        assert r.status_code == 401

    finally:
        srv.shutdown()


@pytest.mark.parametrize(
    'data, ao2_status, ao3_ok, forventet_status, forventet_kode, forventet_ao3',
    [
        ({'allowAo3': True}, 502, True, 200, None, True),
        ({'allowAo3': True}, 503, False, 503, 'ao3_login_unconfirmed', True),
        ({'allowAo3': True, 'username': 'testalias'}, 504, True, 503, 'ao2_unavailable_before_import', False),
        ({}, 503, True, 503, 'ao2_unavailable_before_import', False),
        ({'allowAo3': True, 'arbeidslisteEier': 'eier'}, 503, True, 503, 'ao2_unavailable_before_import', False),
        ({'allowAo3': True, 'includePrivateSites': True}, 401, True, 200, None, True),
        ({'allowAo3': True}, 401, False, 401, 'ao_innlogging_avvist', True),
    ],
)
def test_ao_login_reserve(monkeypatch, data, ao2_status, ao3_ok, forventet_status, forventet_kode, forventet_ao3):
    def ao2_innlogging(*args, **kwargs):
        if ao2_status == 401:
            raise ValueError('Feil brukernavn eller passord')
        svar = httpx.Response(ao2_status, request=httpx.Request('GET', 'https://www.artsobservasjoner.no/LogOn'))
        svar.raise_for_status()

    resultat = {'success': True, 'via': 'ao3'}
    if data.get('includePrivateSites'):
        resultat['sites'] = [{'id': 53, 'name': 'Privat lokalitet'}]
    bekreft = Mock(return_value=resultat if ao3_ok else None)
    monkeypatch.setattr('server._ao_login_hits', {})
    monkeypatch.setattr('server.login_to_ao', ao2_innlogging)
    monkeypatch.setattr('server.logg_inn_pa_ao3', bekreft)
    srv = start_server(0)
    try:
        svar = requests.post(
            f'http://127.0.0.1:{srv.server_port}/api/ao-login',
            json={'username': 'test@example.org', 'password': 'testpass', **data},
            timeout=5,
        )
        assert svar.status_code == forventet_status
        assert svar.json().get('code') == forventet_kode
        if forventet_ao3:
            bekreft.assert_called_once_with('test@example.org', 'testpass',
                                            med_lokaliteter=data.get('includePrivateSites') is True)
        else:
            bekreft.assert_not_called()
        if forventet_status == 200:
            assert svar.json() == resultat
    finally:
        srv.shutdown()
        srv.server_close()


@pytest.mark.parametrize('fra_ao, kode', [
    ('Feil epost, brukernavn eller passord.', 'ao_innlogging_avvist'),  # AOs egen tekst, målt 29.12.2026
    ('Innlogging feilet - kontroller brukernavn og passord', 'ao_innlogging_avvist'),
    ('Kontoen er sperret.', None),
])
def test_avvist_innlogging_forklarer_hva_brukeren_kan_gjore(fra_ao, kode):
    from server import _innlogging_avvist
    svar = _innlogging_avvist(fra_ao)
    assert svar.get('code') == kode
    if kode:
        assert 'Glemt passord' in svar['error'] and 'Har du ikke konto' in svar['error']
    else:
        assert svar['error'] == fra_ao


def test_henter_private_lokaliteter_med_ao3(monkeypatch):
    resultat = {'success': True, 'via': 'ao3', 'sites': [{'id': 12, 'name': 'Min plass'}]}
    innlogging = Mock(return_value=resultat)
    monkeypatch.setattr('server._ao3_private_sites_hits', {})
    monkeypatch.setattr('server.logg_inn_pa_ao3', innlogging)
    srv = start_server(0)
    try:
        url = f'http://127.0.0.1:{srv.server_port}/api/ao-private-sites'
        alias = requests.post(url, json={'username': 'alias', 'password': 'testpass'}, timeout=5)
        assert alias.status_code == 400
        innlogging.assert_not_called()
        svar = requests.post(url, json={'username': 'test@example.org', 'password': 'testpass'}, timeout=5)
        assert svar.json() == resultat
        assert svar.headers['Cache-Control'] == 'no-store'
        innlogging.assert_called_once_with('test@example.org', 'testpass', med_lokaliteter=True)
    finally:
        srv.shutdown()
        srv.server_close()


def test_ao_login_endpoint_missing_params():
    """Test /api/ao-login uten påkrevde parametere."""
    port = 38013
    srv = start_server(port)
    time.sleep(0.05)

    try:
        # Mangler password
        r = requests.post(
            f'http://127.0.0.1:{port}/api/ao-login',
            json={'username': 'testuser'}
        )
        assert r.status_code == 400

        # Mangler username
        r = requests.post(
            f'http://127.0.0.1:{port}/api/ao-login',
            json={'password': 'testpass'}
        )
        assert r.status_code == 400

    finally:
        srv.shutdown()


# ============================================================================
# Del 5: Import-fremdrift (poll-endepunkter + progress_cb)
# ============================================================================

def _mock_count_client(monkeypatch, count_value, status=200, raise_exc=False):
    """Mock httpx.Client så .post().json() gir {'Count': count_value}."""
    resp = Mock()
    resp.status_code = status
    resp.json = Mock(return_value={'Count': count_value})

    client = Mock()
    client.__enter__ = Mock(return_value=client)
    client.__exit__ = Mock(return_value=None)
    if raise_exc:
        client.post = Mock(side_effect=Exception('nettverksfeil'))
    else:
        client.post = Mock(return_value=resp)

    monkeypatch.setattr('httpx.Client', lambda: client)
    return client


def test_number_of_sightings_importing_parses_count(monkeypatch):
    _mock_count_client(monkeypatch, 7)
    assert number_of_sightings_importing('LOGIN', 'AUTH') == 7


def test_number_of_sightings_submitted_parses_count(monkeypatch):
    _mock_count_client(monkeypatch, 15)
    assert number_of_sightings_submitted('LOGIN', 'AUTH') == 15


def test_number_of_sightings_returns_none_on_error(monkeypatch):
    _mock_count_client(monkeypatch, 0, raise_exc=True)
    assert number_of_sightings_importing('LOGIN', 'AUTH') is None


def test_number_of_sightings_returns_none_on_non_200(monkeypatch):
    _mock_count_client(monkeypatch, 3, status=500)
    assert number_of_sightings_importing('LOGIN', 'AUTH') is None


def test_post_with_curl_emits_progress(monkeypatch):
    """post_with_curl skal kalle progress_cb med importing- og publishing-faser."""
    monkeypatch.setattr(
        'src.ao_import_httpx.fetch_csrf_tokens',
        lambda lt, ac: ('FORM', 'COOKIE', None),
    )

    # ParseObservations-POST mockes til 200
    resp = Mock()
    resp.status_code = 200
    resp.text = '<html>ok</html>'
    client = Mock()
    client.__enter__ = Mock(return_value=client)
    client.__exit__ = Mock(return_value=None)
    client.post = Mock(return_value=resp)
    monkeypatch.setattr('httpx.Client', lambda: client)

    monkeypatch.setattr('time.sleep', lambda x: None)
    monkeypatch.setattr('src.ao_import_httpx.publish_all', lambda lt, ac, temp_sighting_ids=None: {'status': 200})

    # Simuler nedtelling: 2 igjen → 0 ferdig
    counts = iter([2, 0])
    monkeypatch.setattr(
        'src.ao_import_httpx.number_of_sightings_importing',
        lambda lt, ac: next(counts, 0),
    )
    # Første kall er pre_existing_count-sjekken FØR import (tom kø — ikke-scoped
    # publisering). Deretter "fylles" køen opp til total (2) og holdes der til
    # "importing"-nedtellingen over faktisk har nådd 0 (2 poll-iterasjoner, ikke 1) —
    # for romslig margin holdes den klar i flere kall enn strengt nødvendig. Til slutt
    # er køen tom igjen ved held-back-sjekken etter publisering.
    submitted_calls = {'n': 0}

    def fake_submitted(lt, ac, **_):
        submitted_calls['n'] += 1
        if submitted_calls['n'] == 1:
            return 0
        return 2 if submitted_calls['n'] <= 6 else 0

    monkeypatch.setattr('src.ao_import_httpx.number_of_sightings_submitted', fake_submitted)

    events = []
    observations = [
        {'species': {'taxonName': 'Gråspurv'}, 'count': '1', 'timestamp': '2024-01-15T14:00:00Z', 'placeName': 'Oslo'},
        {'species': {'taxonName': 'Kjøttmeis'}, 'count': '2', 'timestamp': '2024-01-15T14:00:00Z', 'placeName': 'Oslo'},
    ]
    result = post_with_curl(observations, 'LOGIN', 'AUTH', progress_cb=events.append)

    assert result['success'] is True
    phases = [e['phase'] for e in events]
    assert 'importing' in phases
    assert 'publishing' in phases
    # Minst én importing-event skal ha korrekt total
    importing = [e for e in events if e['phase'] == 'importing']
    assert all(e['total'] == 2 for e in importing)


def test_ao_import_stream_emits_sse(monkeypatch):
    """SSE-endepunktet skal streame progress_cb-events som data:-linjer + done."""
    import server as server_module

    def fake_post(observations, login_token, auth_cookie, area_id='', progress_cb=None):
        if progress_cb:
            progress_cb({'phase': 'importing', 'remaining': 2, 'total': 2})
            progress_cb({'phase': 'importing', 'remaining': 0, 'total': 2})
            progress_cb({'phase': 'publishing', 'total': 2})
        return {'success': True, 'count': 2, 'published': True, 'refreshedAuthCookie': None}

    monkeypatch.setattr(server_module, 'post_with_curl', fake_post)

    port = 8199
    srv = start_server(port)
    time.sleep(0.05)
    try:
        r = requests.post(
            f'http://127.0.0.1:{port}/api/ao-import-stream',
            json={'observations': [{'x': 1}, {'x': 2}], 'loginToken': 'L', 'authCookie': 'A'},
            stream=True,
            timeout=5,
        )
        assert r.status_code == 200
        assert 'text/event-stream' in r.headers.get('Content-Type', '')
        events = []
        for line in r.iter_lines():
            if line and line.startswith(b'data:'):
                events.append(json.loads(line[5:].strip()))
        phases = [e['phase'] for e in events]
        assert 'importing' in phases
        assert 'publishing' in phases
        assert phases[-1] == 'done'
        assert events[-1]['count'] == 2
    finally:
        srv.shutdown()


def test_ao_import_stream_validates_before_streaming(monkeypatch):
    """Manglende observasjoner → vanlig 400 JSON, ikke event-stream."""
    port = 8198
    srv = start_server(port)
    time.sleep(0.05)
    try:
        r = requests.post(
            f'http://127.0.0.1:{port}/api/ao-import-stream',
            json={'observations': [], 'loginToken': 'L', 'authCookie': 'A'},
            timeout=5,
        )
        assert r.status_code == 400
        assert 'error' in r.json()
    finally:
        srv.shutdown()


# ---------------------------------------------------------------------------
# /api/ao-queue-count — varsler brukeren FØR sending om at AOs gjennomgangskø
# ikke er tom (scoped publisering skal ikke være usynlig)
# ---------------------------------------------------------------------------

def test_ao_queue_count_returns_count(monkeypatch):
    """Endepunktet skal returnere antallet fra AO uendret."""
    import server as server_module

    monkeypatch.setattr(server_module, 'number_of_sightings_submitted', lambda lt, ac: 3)

    port = 8197
    srv = start_server(port)
    time.sleep(0.05)
    try:
        r = requests.post(
            f'http://127.0.0.1:{port}/api/ao-queue-count',
            json={'loginToken': 'L', 'authCookie': 'A'},
            timeout=5,
        )
        assert r.status_code == 200
        assert r.json() == {'count': 3}
    finally:
        srv.shutdown()


def test_ao_queue_count_none_when_ao_unavailable(monkeypatch):
    """
    AO svarer ikke → `{'count': None}` med status 200, aldri 500.

    `None` betyr «vet ikke», ikke «tom» — frontend viser da ingenting i stedet for å
    påstå at køen er tom (jf. ekstern-API-konvensjonen i CLAUDE.md).
    """
    import server as server_module

    monkeypatch.setattr(server_module, 'number_of_sightings_submitted', lambda lt, ac: None)

    port = 8196
    srv = start_server(port)
    time.sleep(0.05)
    try:
        r = requests.post(
            f'http://127.0.0.1:{port}/api/ao-queue-count',
            json={'loginToken': 'L', 'authCookie': 'A'},
            timeout=5,
        )
        assert r.status_code == 200
        assert r.json() == {'count': None}
    finally:
        srv.shutdown()


def test_ao_queue_count_exception_degrades_to_none(monkeypatch):
    """Et unntak i AO-kallet skal degraderes til count=None/200, ikke bli en 500."""
    import server as server_module

    def boom(lt, ac):
        raise RuntimeError('AO nede')

    monkeypatch.setattr(server_module, 'number_of_sightings_submitted', boom)

    port = 8195
    srv = start_server(port)
    time.sleep(0.05)
    try:
        r = requests.post(
            f'http://127.0.0.1:{port}/api/ao-queue-count',
            json={'loginToken': 'L', 'authCookie': 'A'},
            timeout=5,
        )
        assert r.status_code == 200
        assert r.json() == {'count': None}
    finally:
        srv.shutdown()


def test_ao_queue_count_without_tokens_is_none(monkeypatch):
    """Uinnlogget bruker skal ikke føre til et AO-kall i det hele tatt."""
    import server as server_module

    kalt = []
    monkeypatch.setattr(server_module, 'number_of_sightings_submitted',
                        lambda lt, ac: kalt.append(1))

    port = 8194
    srv = start_server(port)
    time.sleep(0.05)
    try:
        r = requests.post(
            f'http://127.0.0.1:{port}/api/ao-queue-count',
            json={},
            timeout=5,
        )
        assert r.status_code == 200
        assert r.json() == {'count': None}
        assert kalt == []
    finally:
        srv.shutdown()


# ---------------------------------------------------------------------------
# /api/ao-messages — hvor mange uleste meldinger/driftsvarsler brukeren har
# hos AO (vist bak profilsiden, se docs/ao-meldinger.md)
# ---------------------------------------------------------------------------

@pytest.mark.parametrize('meldinger,varsler', [(0, 0), (2, 3)])
def test_fetch_new_notifications_sender_aos_ajax_headere(monkeypatch, meldinger, varsler):
    """AO krever JSON Content-Type også på GET; uten den svarer tjenesten 400."""
    foresporsler = []

    def ao(request):
        foresporsler.append(request)
        assert request.method == 'GET'
        assert str(request.url) == 'https://www.artsobservasjoner.no/Notification/NewNotifications'
        assert request.headers['Content-Type'] == 'application/json; charset=UTF-8'
        assert request.headers['X-Requested-With'] == 'XMLHttpRequest'
        assert request.headers['User-Agent']
        cookies = dict(par.split('=', 1) for par in request.headers['Cookie'].split('; '))
        # Aldri logintoken: med utløpt cookie ville AO brent tokenets fornyelse (korreksjon 5)
        assert cookies == {'.ASPXAUTHNO': 'A', 'AcceptCookies': '1', 'logintoken_ssl': '1'}
        return httpx.Response(200, json={'stringNotifications': [],
                                       'numberOfNewMessages': meldinger,
                                       'numberOfUnreadNotifications': varsler})

    klient = httpx.Client(transport=httpx.MockTransport(ao))
    monkeypatch.setattr('src.ao_import_httpx.httpx.Client', lambda: klient)
    assert fetch_new_notifications('L', 'A') == {'nyeMeldinger': meldinger, 'nyeVarsler': varsler}
    assert len(foresporsler) == 1


@pytest.mark.parametrize('feil', ['http', 'html', 'timeout'])
def test_fetch_new_notifications_degraderer_ao_feil(monkeypatch, feil):
    """Et avvist kall, en innloggingsside eller nettverksfeil betyr ukjent antall."""
    def ao(request):
        if feil == 'timeout':
            raise httpx.ReadTimeout('AO svarte ikke', request=request)
        if feil == 'http':
            return httpx.Response(400, text='Bad Request')
        return httpx.Response(200, text='<!DOCTYPE html><html>Logg inn</html>')

    klient = httpx.Client(transport=httpx.MockTransport(ao))
    monkeypatch.setattr('src.ao_import_httpx.httpx.Client', lambda: klient)
    assert fetch_new_notifications('L', 'A') is None


def test_ao_messages_returns_counts(monkeypatch):
    """Endepunktet skal returnere tallene fra AO uendret."""
    import server as server_module

    monkeypatch.setattr(server_module, 'fetch_new_notifications',
                        lambda lt, ac: {'nyeMeldinger': 2, 'nyeVarsler': 1})

    port = 8193
    srv = start_server(port)
    time.sleep(0.05)
    try:
        r = requests.post(
            f'http://127.0.0.1:{port}/api/ao-messages',
            json={'loginToken': 'L', 'authCookie': 'A'},
            timeout=5,
        )
        assert r.status_code == 200
        assert r.json() == {'nyeMeldinger': 2, 'nyeVarsler': 1}
    finally:
        srv.shutdown()


def test_ao_messages_none_when_ao_unavailable(monkeypatch):
    """AO svarer ikke → begge tall None med status 200, aldri 500."""
    import server as server_module

    monkeypatch.setattr(server_module, 'fetch_new_notifications', lambda lt, ac: None)

    port = 8192
    srv = start_server(port)
    time.sleep(0.05)
    try:
        r = requests.post(
            f'http://127.0.0.1:{port}/api/ao-messages',
            json={'loginToken': 'L', 'authCookie': 'A'},
            timeout=5,
        )
        assert r.status_code == 200
        assert r.json() == {'nyeMeldinger': None, 'nyeVarsler': None}
    finally:
        srv.shutdown()


def test_ao_messages_exception_degrades_to_none(monkeypatch):
    """Et unntak i AO-kallet skal degraderes til None/200, ikke bli en 500."""
    import server as server_module

    def boom(lt, ac):
        raise RuntimeError('AO nede')

    monkeypatch.setattr(server_module, 'fetch_new_notifications', boom)

    port = 8191
    srv = start_server(port)
    time.sleep(0.05)
    try:
        r = requests.post(
            f'http://127.0.0.1:{port}/api/ao-messages',
            json={'loginToken': 'L', 'authCookie': 'A'},
            timeout=5,
        )
        assert r.status_code == 200
        assert r.json() == {'nyeMeldinger': None, 'nyeVarsler': None}
    finally:
        srv.shutdown()


def test_ao_messages_without_tokens_is_none(monkeypatch):
    """Uinnlogget bruker skal ikke føre til et AO-kall i det hele tatt."""
    import server as server_module

    kalt = []
    monkeypatch.setattr(server_module, 'fetch_new_notifications',
                        lambda lt, ac: kalt.append(1))

    port = 8190
    srv = start_server(port)
    time.sleep(0.05)
    try:
        r = requests.post(
            f'http://127.0.0.1:{port}/api/ao-messages',
            json={},
            timeout=5,
        )
        assert r.status_code == 200
        assert r.json() == {'nyeMeldinger': None, 'nyeVarsler': None}
        assert kalt == []
    finally:
        srv.shutdown()


# ---------------------------------------------------------------------------
# /api/ao-messages-preview — kort forhåndsvisning av Innboks (emne, avsender,
# dato, ulest), for nysgjerrige brukere som vil se NOE uten å gå til AO.
# Radoppsett verifisert 20.11.2026 mot en ekte, innlogget konto, se
# docs/ao-meldinger.md.
# ---------------------------------------------------------------------------

_INNBOKS_HTML = '''<!DOCTYPE html><html><body>
<table id="conversationTable" class="conversation conversationInbox">
  <thead><tr><th></th><th>Meldinger</th><th>Mottatt</th><th>Bruker</th></tr></thead>
  <tbody>
    <tr>
      <td><input type="checkbox" class="selectedConversations"></td>
      <td class="comment fullwidth">
        <a class="messagelink ap2-popuptooltip" href="/Communication/Conversation/999">Admin ber deg rette et funn</a>
        <div class="subjectsighting"><b>heipiplerke</b> <span>1 Adult</span></div>
      </td>
      <td class="commentdate-read">fre. 20.11.2026 09:00</td>
      <td class="commentedby"><a class="ap2-ui-link-viewprofile" href="/Profile/1">En Admin</a> (Bergen)</td>
    </tr>
    <tr>
      <td><input type="checkbox" class="selectedConversations"></td>
      <td class="comment fullwidth">
        <a class="messagelink read ap2-popuptooltip" href="/Communication/Conversation/998">Valideringsstatus for ditt funn er endret: snadderand (02.11.2025 Tveitevannet, Storetveit, Bergen, Ve)</a>
        <div class="subjectsighting"><b>snadderand</b> <span>1 Adult</span></div>
      </td>
      <td class="commentdate-read">tor. 15.10.2026 16:27</td>
      <td class="commentedby"><a class="ap2-ui-link-viewprofile" href="/Profile/2">Frode Falkenberg</a> (Bergen)</td>
    </tr>
  </tbody>
</table>
</body></html>'''


def test_fetch_ao_inbox_preview_parser_radoppsett():
    """Parseren skal hente emne/avsender/dato/href/ulest-status riktig per rad."""
    klient = httpx.Client(transport=httpx.MockTransport(
        lambda request: httpx.Response(200, text=_INNBOKS_HTML)))
    import src.ao_import_httpx as ao_import_httpx
    orig = ao_import_httpx.httpx.Client
    ao_import_httpx.httpx.Client = lambda: klient
    try:
        rader = fetch_ao_inbox_preview('L', 'A')
    finally:
        ao_import_httpx.httpx.Client = orig

    assert rader is not None
    assert len(rader) == 2
    assert rader[0]['ulest'] is True
    assert rader[0]['tittel'] == 'Admin ber deg rette et funn'
    assert rader[0]['avsender'] == 'En Admin'
    assert rader[0]['dato'] == 'fre. 20.11.2026 09:00'
    assert rader[0]['href'] == 'https://www.artsobservasjoner.no/Communication/Conversation/999'
    assert rader[0]['samtaleId'] == 999
    assert rader[1]['ulest'] is False
    assert rader[1]['samtaleId'] == 998
    assert 'snadderand' in rader[1]['tittel']


def test_fetch_ao_inbox_preview_respekterer_limit(monkeypatch):
    """Kun de `limit` første radene parses - resten av en lang innboks er bortkastet arbeid."""
    klient = httpx.Client(transport=httpx.MockTransport(
        lambda request: httpx.Response(200, text=_INNBOKS_HTML)))
    monkeypatch.setattr('src.ao_import_httpx.httpx.Client', lambda: klient)

    rader = fetch_ao_inbox_preview('L', 'A', limit=1)
    assert len(rader) == 1
    assert rader[0]['tittel'] == 'Admin ber deg rette et funn'


def test_fetch_ao_inbox_preview_tom_innboks_er_gyldig(monkeypatch):
    """Tabellen finnes, men uten rader - en ekte, tom innboks, ikke 'vet ikke'."""
    html = '''<table id="conversationTable"><tbody></tbody></table>'''
    klient = httpx.Client(transport=httpx.MockTransport(
        lambda request: httpx.Response(200, text=html)))
    monkeypatch.setattr('src.ao_import_httpx.httpx.Client', lambda: klient)

    assert fetch_ao_inbox_preview('L', 'A') == []


@pytest.mark.parametrize('feil', ['http', 'markup_endret', 'timeout'])
def test_fetch_ao_inbox_preview_degraderer_ao_feil(monkeypatch, feil):
    """Et avvist kall, endret markup eller nettverksfeil betyr 'vet ikke' (None),
    aldri en tom liste tolket som 'ingen meldinger'."""
    def ao(request):
        if feil == 'timeout':
            raise httpx.ReadTimeout('AO svarte ikke', request=request)
        if feil == 'http':
            return httpx.Response(400, text='Bad Request')
        return httpx.Response(200, text='<html><body>Helt annerledes side nå</body></html>')

    klient = httpx.Client(transport=httpx.MockTransport(ao))
    monkeypatch.setattr('src.ao_import_httpx.httpx.Client', lambda: klient)
    assert fetch_ao_inbox_preview('L', 'A') is None


def test_ao_messages_preview_returns_rows(monkeypatch):
    """Endepunktet skal returnere radene fra fetch_ao_inbox_preview uendret."""
    import server as server_module

    rader = [{'ulest': True, 'tittel': 'X', 'avsender': 'Y', 'dato': 'Z', 'href': 'https://x'}]
    monkeypatch.setattr(server_module, 'fetch_ao_inbox_preview', lambda lt, ac: rader)

    port = 8189
    srv = start_server(port)
    time.sleep(0.05)
    try:
        r = requests.post(
            f'http://127.0.0.1:{port}/api/ao-messages-preview',
            json={'loginToken': 'L', 'authCookie': 'A'},
            timeout=5,
        )
        assert r.status_code == 200
        assert r.json() == {'meldinger': rader}
    finally:
        srv.shutdown()


def test_ao_messages_preview_none_when_ao_unavailable(monkeypatch):
    """AO svarer ikke / markup forstås ikke → None med status 200, aldri 500."""
    import server as server_module

    monkeypatch.setattr(server_module, 'fetch_ao_inbox_preview', lambda lt, ac: None)

    port = 8188
    srv = start_server(port)
    time.sleep(0.05)
    try:
        r = requests.post(
            f'http://127.0.0.1:{port}/api/ao-messages-preview',
            json={'loginToken': 'L', 'authCookie': 'A'},
            timeout=5,
        )
        assert r.status_code == 200
        assert r.json() == {'meldinger': None}
    finally:
        srv.shutdown()


def test_ao_messages_preview_exception_degrades_to_none(monkeypatch):
    """Et unntak i AO-kallet skal degraderes til None/200, ikke bli en 500."""
    import server as server_module

    def boom(lt, ac):
        raise RuntimeError('AO nede')

    monkeypatch.setattr(server_module, 'fetch_ao_inbox_preview', boom)

    port = 8187
    srv = start_server(port)
    time.sleep(0.05)
    try:
        r = requests.post(
            f'http://127.0.0.1:{port}/api/ao-messages-preview',
            json={'loginToken': 'L', 'authCookie': 'A'},
            timeout=5,
        )
        assert r.status_code == 200
        assert r.json() == {'meldinger': None}
    finally:
        srv.shutdown()


def test_ao_messages_preview_without_tokens_is_none(monkeypatch):
    """Uinnlogget bruker skal ikke føre til et AO-kall i det hele tatt."""
    import server as server_module

    kalt = []
    monkeypatch.setattr(server_module, 'fetch_ao_inbox_preview',
                        lambda lt, ac: kalt.append(1))

    port = 8186
    srv = start_server(port)
    time.sleep(0.05)
    try:
        r = requests.post(
            f'http://127.0.0.1:{port}/api/ao-messages-preview',
            json={},
            timeout=5,
        )
        assert r.status_code == 200
        assert r.json() == {'meldinger': None}
        assert kalt == []
    finally:
        srv.shutdown()


# ---------------------------------------------------------------------------
# /api/ao-conversation-latest — siste innlegg (menneskeskrevet eller
# automatisk) i én AO-samtaletråd. Radoppsett verifisert 20.11.2026 mot en
# ekte tråd, se docs/ao-meldinger.md.
# ---------------------------------------------------------------------------

_SAMTALE_HTML = '''<!DOCTYPE html><html><body>
<table class="conversation conversationInbox"><tbody><tr><td></td></tr></tbody></table>
<div id="messageScrollDiv">
  <table class="conversation conversationInbox">
    <tr>
      <td class="messageCol1 commentedby"><a class="ap2-ui-link-viewprofile" href="/Profile/1">Frode Falkenberg</a><br></td>
      <td class="messageCol2 comment"><div class="commentcontainer">Hei. Husk alltid å føre på kjønn.<br><br>FF</div></td>
      <td class="messageCol3"><abbr class="timeago" title="2025-11-02T23:12:29">for ca. et år siden</abbr></td>
    </tr>
    <tr>
      <td class="messageCol1 commentedby"><a class="ap2-ui-link-viewprofile" href="/Profile/2">Kjetil Salomonsen</a><br></td>
      <td class="messageCol2 comment"><div class="commentcontainer">Beklager, skal huske det fremover.</div></td>
      <td class="messageCol3"><abbr class="timeago" title="2026-10-15T16:27:24">for 1 måned siden</abbr></td>
    </tr>
  </table>
</div>
<table class="conversation conversationInbox"><tbody><tr><td></td></tr></tbody></table>
</body></html>'''


def test_fetch_ao_conversation_latest_message_henter_siste_rad(monkeypatch):
    """Tråden er kronologisk eldst først - siste rad, ikke første, skal hentes."""
    foresporsler = []

    def ao(request):
        foresporsler.append(request)
        assert str(request.url) == 'https://www.artsobservasjoner.no/Communication/Conversation/74752'
        return httpx.Response(200, text=_SAMTALE_HTML)

    klient = httpx.Client(transport=httpx.MockTransport(ao))
    monkeypatch.setattr('src.ao_import_httpx.httpx.Client', lambda: klient)

    melding = fetch_ao_conversation_latest_message('L', 'A', 74752)

    assert len(foresporsler) == 1
    assert melding == {
        'avsender': 'Kjetil Salomonsen',
        'tekst': 'Beklager, skal huske det fremover.',
        'tidIso': '2026-10-15T16:27:24',
        'tidTekst': 'for 1 måned siden',
    }


def test_fetch_ao_conversation_latest_message_avviser_ugyldig_id(monkeypatch):
    """samtale_id MÅ være et rent, positivt heltall - aldri noe som kan tolkes
    som en URL eller brukes til SSRF."""
    kalt = []
    monkeypatch.setattr('src.ao_import_httpx.httpx.Client',
                        lambda: kalt.append(1))

    for ugyldig in [0, -1, 'https://evil.example', '74752', 1.5, True, None]:
        assert fetch_ao_conversation_latest_message('L', 'A', ugyldig) is None
    assert kalt == []


@pytest.mark.parametrize('feil', ['http', 'markup_endret', 'timeout'])
def test_fetch_ao_conversation_latest_message_degraderer_ao_feil(monkeypatch, feil):
    def ao(request):
        if feil == 'timeout':
            raise httpx.ReadTimeout('AO svarte ikke', request=request)
        if feil == 'http':
            return httpx.Response(400, text='Bad Request')
        return httpx.Response(200, text='<html><body>Helt annerledes side nå</body></html>')

    klient = httpx.Client(transport=httpx.MockTransport(ao))
    monkeypatch.setattr('src.ao_import_httpx.httpx.Client', lambda: klient)
    assert fetch_ao_conversation_latest_message('L', 'A', 1) is None


def test_ao_conversation_latest_returns_message(monkeypatch):
    import server as server_module

    melding = {'avsender': 'X', 'tekst': 'Y', 'tidIso': 'Z', 'tidTekst': 'W'}
    kalt = []
    monkeypatch.setattr(server_module, 'fetch_ao_conversation_latest_message',
                        lambda lt, ac, sid: kalt.append(sid) or melding)

    port = 8185
    srv = start_server(port)
    time.sleep(0.05)
    try:
        r = requests.post(
            f'http://127.0.0.1:{port}/api/ao-conversation-latest',
            json={'loginToken': 'L', 'authCookie': 'A', 'samtaleId': 74752},
            timeout=5,
        )
        assert r.status_code == 200
        assert r.json() == {'melding': melding}
        assert kalt == [74752]
    finally:
        srv.shutdown()


def test_ao_conversation_latest_none_when_ao_unavailable(monkeypatch):
    import server as server_module

    monkeypatch.setattr(server_module, 'fetch_ao_conversation_latest_message',
                        lambda lt, ac, sid: None)

    port = 8184
    srv = start_server(port)
    time.sleep(0.05)
    try:
        r = requests.post(
            f'http://127.0.0.1:{port}/api/ao-conversation-latest',
            json={'loginToken': 'L', 'authCookie': 'A', 'samtaleId': 1},
            timeout=5,
        )
        assert r.status_code == 200
        assert r.json() == {'melding': None}
    finally:
        srv.shutdown()


def test_ao_conversation_latest_exception_degrades_to_none(monkeypatch):
    import server as server_module

    def boom(lt, ac, sid):
        raise RuntimeError('AO nede')

    monkeypatch.setattr(server_module, 'fetch_ao_conversation_latest_message', boom)

    port = 8183
    srv = start_server(port)
    time.sleep(0.05)
    try:
        r = requests.post(
            f'http://127.0.0.1:{port}/api/ao-conversation-latest',
            json={'loginToken': 'L', 'authCookie': 'A', 'samtaleId': 1},
            timeout=5,
        )
        assert r.status_code == 200
        assert r.json() == {'melding': None}
    finally:
        srv.shutdown()


def test_ao_conversation_latest_without_tokens_is_none(monkeypatch):
    import server as server_module

    kalt = []
    monkeypatch.setattr(server_module, 'fetch_ao_conversation_latest_message',
                        lambda lt, ac, sid: kalt.append(1))

    port = 8182
    srv = start_server(port)
    time.sleep(0.05)
    try:
        r = requests.post(
            f'http://127.0.0.1:{port}/api/ao-conversation-latest',
            json={'samtaleId': 1},
            timeout=5,
        )
        assert r.status_code == 200
        assert r.json() == {'melding': None}
        assert kalt == []
    finally:
        srv.shutdown()


@pytest.mark.parametrize('ugyldig', [0, -1, 'abc', 1.5, True, None, '74752'])
def test_ao_conversation_latest_avviser_ugyldig_samtale_id(monkeypatch, ugyldig):
    """Serveren skal validere samtaleId FØR fetch-funksjonen i det hele tatt
    kalles - et ekstra sikkerhetslag mot SSRF, ikke bare stol på funksjonens
    egen validering."""
    import server as server_module

    kalt = []
    monkeypatch.setattr(server_module, 'fetch_ao_conversation_latest_message',
                        lambda lt, ac, sid: kalt.append(sid))

    port = 8181
    srv = start_server(port)
    time.sleep(0.05)
    try:
        r = requests.post(
            f'http://127.0.0.1:{port}/api/ao-conversation-latest',
            json={'loginToken': 'L', 'authCookie': 'A', 'samtaleId': ugyldig},
            timeout=5,
        )
        assert r.status_code == 200
        assert r.json() == {'melding': None}
        assert kalt == []
    finally:
        srv.shutdown()


# ---------------------------------------------------------------------------
# /api/ao-notifications-preview — kort forhåndsvisning av Driftsmeldinger
# (avsender, FULL tekst, tidspunkt, ulest). Radoppsett verifisert 20.11.2026
# mot en ekte, ulest driftsmelding, se docs/ao-meldinger.md.
# ---------------------------------------------------------------------------

_DRIFTSMELDINGER_HTML = '''<!DOCTYPE html><html><body>
<ul class="notifications">
<li class="clearfix  unread messagetype7">
  <abbr class="timeago" title="20.11.2026 12:33:13">for ca. 2 timer siden</abbr>
  <span class="UI-Icon-16 UI-Icon-16-ImageComment"></span>
  <strong class="notification-header">
  <a href="/UserProfile/kjetil-test" class="ap2-ui-link-viewprofile">Kjetil Salomonsen</a>
   har lastet opp et bilde til ditt funn.
  </strong>
      (sildemåke 18.11.2026, Bispevika, Oslo, Os)
  <div class="notification-message clearfix">
      <div class="thumbnailwrapper"><a href="/Media/Image/3713154"><img src="x.jpg"></a></div>
  </div>
  <div class="clearfix">
      <a class="ap2-ui-actionbutton ap2-ui-actionbutton removebutton" href="/Notification/Delete/287500"><span class="icon icon-delete"></span>Fjern</a>
  </div>
</li>
<li class="clearfix  messagetype7">
  <abbr class="timeago" title="19.11.2026 18:01:00">for 18 timer siden</abbr>
  <span class="UI-Icon-16 UI-Icon-16-ImageComment"></span>
  <strong class="notification-header">
  <a href="/UserProfile/kjetil-test" class="ap2-ui-link-viewprofile">Stein Rune Risa</a>
   har lastet opp et bilde til ditt funn.
  </strong>
      (svarthalespove 14.09.2026, Herdla, Askøy, Ve)
  <div class="notification-message clearfix">
      <div class="thumbnailwrapper"><a href="/Media/Image/3713100"><img src="y.jpg"></a></div>
  </div>
  <div class="clearfix">
      <a class="removebutton" href="/Notification/Delete/287400">Fjern</a>
  </div>
</li>
</ul>
</body></html>'''


def test_fetch_ao_notifications_preview_parser_radoppsett():
    """Parseren skal hente avsender/full tekst/tid/ulest riktig per rad, uten
    'Fjern'-knappens tekst eller avsenderlenkens tekst i meldingen."""
    klient = httpx.Client(transport=httpx.MockTransport(
        lambda request: httpx.Response(200, text=_DRIFTSMELDINGER_HTML)))
    import src.ao_import_httpx as ao_import_httpx
    orig = ao_import_httpx.httpx.Client
    ao_import_httpx.httpx.Client = lambda: klient
    try:
        rader = fetch_ao_notifications_preview('L', 'A')
    finally:
        ao_import_httpx.httpx.Client = orig

    assert rader is not None
    assert len(rader) == 2
    assert rader[0]['ulest'] is True
    assert rader[0]['avsender'] == 'Kjetil Salomonsen'
    assert rader[0]['tekst'] == 'har lastet opp et bilde til ditt funn. (sildemåke 18.11.2026, Bispevika, Oslo, Os)'
    assert 'Fjern' not in rader[0]['tekst']
    assert rader[1]['ulest'] is False
    assert rader[1]['avsender'] == 'Stein Rune Risa'


def test_fetch_ao_notifications_preview_respekterer_limit(monkeypatch):
    klient = httpx.Client(transport=httpx.MockTransport(
        lambda request: httpx.Response(200, text=_DRIFTSMELDINGER_HTML)))
    monkeypatch.setattr('src.ao_import_httpx.httpx.Client', lambda: klient)

    rader = fetch_ao_notifications_preview('L', 'A', limit=1)
    assert len(rader) == 1
    assert rader[0]['avsender'] == 'Kjetil Salomonsen'


def test_fetch_ao_notifications_preview_tomme_driftsmeldinger_er_gyldig(monkeypatch):
    """Lista finnes, men uten rader - ekte, tomme driftsmeldinger, ikke 'vet ikke'."""
    html = '<ul class="notifications"></ul>'
    klient = httpx.Client(transport=httpx.MockTransport(
        lambda request: httpx.Response(200, text=html)))
    monkeypatch.setattr('src.ao_import_httpx.httpx.Client', lambda: klient)

    assert fetch_ao_notifications_preview('L', 'A') == []


@pytest.mark.parametrize('feil', ['http', 'markup_endret', 'timeout'])
def test_fetch_ao_notifications_preview_degraderer_ao_feil(monkeypatch, feil):
    def ao(request):
        if feil == 'timeout':
            raise httpx.ReadTimeout('AO svarte ikke', request=request)
        if feil == 'http':
            return httpx.Response(400, text='Bad Request')
        return httpx.Response(200, text='<html><body>Helt annerledes side nå</body></html>')

    klient = httpx.Client(transport=httpx.MockTransport(ao))
    monkeypatch.setattr('src.ao_import_httpx.httpx.Client', lambda: klient)
    assert fetch_ao_notifications_preview('L', 'A') is None


def test_ao_notifications_preview_returns_rows(monkeypatch):
    import server as server_module

    rader = [{'ulest': True, 'avsender': 'Y', 'tekst': 'Z', 'tidIso': None, 'tidTekst': 'W'}]
    monkeypatch.setattr(server_module, 'fetch_ao_notifications_preview', lambda lt, ac: rader)

    port = 8180
    srv = start_server(port)
    time.sleep(0.05)
    try:
        r = requests.post(
            f'http://127.0.0.1:{port}/api/ao-notifications-preview',
            json={'loginToken': 'L', 'authCookie': 'A'},
            timeout=5,
        )
        assert r.status_code == 200
        assert r.json() == {'meldinger': rader}
    finally:
        srv.shutdown()


def test_ao_notifications_preview_none_when_ao_unavailable(monkeypatch):
    import server as server_module

    monkeypatch.setattr(server_module, 'fetch_ao_notifications_preview', lambda lt, ac: None)

    port = 8179
    srv = start_server(port)
    time.sleep(0.05)
    try:
        r = requests.post(
            f'http://127.0.0.1:{port}/api/ao-notifications-preview',
            json={'loginToken': 'L', 'authCookie': 'A'},
            timeout=5,
        )
        assert r.status_code == 200
        assert r.json() == {'meldinger': None}
    finally:
        srv.shutdown()


def test_ao_notifications_preview_exception_degrades_to_none(monkeypatch):
    import server as server_module

    def boom(lt, ac):
        raise RuntimeError('AO nede')

    monkeypatch.setattr(server_module, 'fetch_ao_notifications_preview', boom)

    port = 8178
    srv = start_server(port)
    time.sleep(0.05)
    try:
        r = requests.post(
            f'http://127.0.0.1:{port}/api/ao-notifications-preview',
            json={'loginToken': 'L', 'authCookie': 'A'},
            timeout=5,
        )
        assert r.status_code == 200
        assert r.json() == {'meldinger': None}
    finally:
        srv.shutdown()


def test_ao_notifications_preview_without_tokens_is_none(monkeypatch):
    import server as server_module

    kalt = []
    monkeypatch.setattr(server_module, 'fetch_ao_notifications_preview',
                        lambda lt, ac: kalt.append(1))

    port = 8177
    srv = start_server(port)
    time.sleep(0.05)
    try:
        r = requests.post(
            f'http://127.0.0.1:{port}/api/ao-notifications-preview',
            json={},
            timeout=5,
        )
        assert r.status_code == 200
        assert r.json() == {'meldinger': None}
        assert kalt == []
    finally:
        srv.shutdown()


def test_fetch_new_notifications_dod_sesjon_gir_needslogin(monkeypatch):
    klienter = [httpx.Client(transport=httpx.MockTransport(lambda r, s=svar: s))
                for svar in (httpx.Response(302, headers={'location': '/LogOn?ReturnUrl=%2f'}),
                             httpx.Response(401))]
    for klient in klienter:
        monkeypatch.setattr('src.ao_import_httpx.httpx.Client', lambda k=klient: k)
        assert fetch_new_notifications('L', 'A') == {'needsLogin': True}


@pytest.mark.parametrize(
    'brukernavn, ao3_resultat, forventet_status, forventet_kode',
    [
        ('test@example.org', {'success': True, 'via': 'ao3'}, 200, None),
        ('test@example.org', None, 401, 'ao3_login_failed'),
        ('testalias', {'success': True, 'via': 'ao3'}, 400, 'ao3_requires_email'),
        ('eier@example.org', {'success': True, 'via': 'ao3'}, 409, 'ao3_arbeidsliste'),
        ('test@example.org', {'success': False, 'code': 'ao3_unavailable'}, 503, 'ao3_unavailable'),
    ],
)
def test_ao_login_ao3_modus_spor_aldri_ao2(monkeypatch, brukernavn, ao3_resultat, forventet_status, forventet_kode):
    """AO3-modus (docs/ao2-ao3-modus.md): AO2 kalles aldri, og alias avvises før AO3 spørres."""
    ao2 = Mock(side_effect=AssertionError('AO2 skal ikke kalles i AO3-modus'))
    ao3 = Mock(return_value=ao3_resultat)
    monkeypatch.setattr('server._ao_login_hits', {})
    monkeypatch.setattr('server.login_to_ao', ao2)
    monkeypatch.setattr('server.logg_inn_pa_ao3', ao3)
    srv = start_server(0)
    try:
        svar = requests.post(
            f'http://127.0.0.1:{srv.server_port}/api/ao-login',
            json={'username': brukernavn, 'password': 'testpass', 'mode': 'ao3', 'includePrivateSites': True,
                  **({'arbeidslisteEier': 'eier'} if brukernavn.startswith('eier') else {})},
            timeout=5,
        )
        assert svar.status_code == forventet_status
        assert svar.json().get('code') == forventet_kode
        ao2.assert_not_called()
        if '@' in brukernavn and forventet_status != 409:
            ao3.assert_called_once_with(brukernavn, 'testpass', med_lokaliteter=True, skill_nede=True)
            if forventet_status == 200:
                assert svar.json() == ao3_resultat
        else:
            ao3.assert_not_called()
    finally:
        srv.shutdown()
        srv.server_close()


@pytest.mark.parametrize('feil, nede', [
    (httpx.ConnectTimeout('tidsavbrudd'), True),
    (httpx.HTTPStatusError('502', request=httpx.Request('GET', 'https://mobil.artsobservasjoner.no'),
                           response=httpx.Response(502)), True),
    (httpx.HTTPStatusError('401', request=httpx.Request('GET', 'https://mobil.artsobservasjoner.no'),
                           response=httpx.Response(401)), False),
    (ValueError('AO3 godtok ikke direkte innlogging.'), False),
])
def test_logg_inn_pa_ao3_skiller_nede_fra_avvist(monkeypatch, feil, nede):
    import src.ao3_import as ao3
    def kast(*_a, **_k):
        raise feil
    monkeypatch.setattr(ao3, '_logg_inn', kast)
    assert ao3.logg_inn_pa_ao3('a@b.no', 'x') is None
    forventet = {'success': False, 'code': 'ao3_unavailable'} if nede else None
    assert ao3.logg_inn_pa_ao3('a@b.no', 'x', skill_nede=True) == forventet


@pytest.mark.parametrize('felt', ['comment', 'privateComment'])
def test_skilletegn_i_fritekst_gir_fortsatt_en_rad_med_riktige_kolonner(felt):
    """Et Enter i kommentaren delte funnet i to rader, og en tabulator forskjøv kolonnene."""
    obs = {'species': {'taxonName': 'skjære'}, 'count': 1, 'placeId': 1,
           'timestamp': '2026-12-26T10:00:00', 'activity': 'Stasjonær', felt: 'fra land\r\nved\tkai'}
    rader = observations_to_csv([obs]).split('\r\n')
    assert len(rader) == 2
    topp, rad = (r.split('\t') for r in rader)
    assert len(rad) == len(topp)
    assert rad[14 if felt == 'comment' else 15] == 'fra land ved kai'
