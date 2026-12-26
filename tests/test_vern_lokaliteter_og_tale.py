"""Vern av lokalitetsbasen og talen: areal, kvoter, opprinnelse og døgntak."""

import base64
from http.server import HTTPServer
import json
import threading
import urllib.error
import urllib.request

import pytest

import server
from src import api_handlers, sqlite_log, tale


@pytest.fixture
def base(tmp_path, monkeypatch):
    monkeypatch.setattr(sqlite_log, 'DB_PATH', str(tmp_path / 'stats.db'))
    sqlite_log.init_db()
    for hits in (server._ao_sites_hits, server._ao_autocomplete_hits, server._tale_hits):
        hits.clear()
    srv = HTTPServer(('127.0.0.1', 0), server.Handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    yield f'http://127.0.0.1:{srv.server_port}'
    srv.shutdown()
    srv.server_close()


def kall(url, body=None, **hoder):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, headers={'Content-Type': 'application/json', **hoder})
    try:
        with urllib.request.urlopen(req, timeout=10) as r:
            return r.status, json.loads(r.read())
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read())


class FalskBase:
    def search_nearby(self, *a, **k):
        return []

    def search_in_bbox(self, *a):
        return []

    def raw_for(self, ider):
        return {}


@pytest.mark.parametrize('omraade, ok', [
    ({'size_m': 3000}, True),                                                      # største radius i appen
    ({'north': 60.0449, 'south': 60.0, 'east': 5.8978, 'west': 5.0}, True),        # 50 × 5 km offline
    ({'north': 60.1420, 'south': 60.0, 'east': 5.2845, 'west': 5.0}, True),        # 15,8 × 15,8 km offline
    ({'size_m': 500000}, False),
    ({'size_m': 'nan'}, False),
    ({'size_m': 'inf'}, False),
    ({'north': 71, 'south': 58, 'east': 31, 'west': 4}, False),
])
def test_arealtak(monkeypatch, omraade, ok):
    monkeypatch.setenv('KART_FRA_LOKAL_DB', '1')
    if ok:
        assert api_handlers.handle_ao_sites_search(60.0, 5.3, location_db=FalskBase(), **omraade)[0] == []
    else:
        with pytest.raises(ValueError, match='for stort'):
            api_handlers.handle_ao_sites_search(60.0, 5.3, location_db=FalskBase(), **omraade)


def test_kvote_paa_lokaliteter(base, monkeypatch):
    monkeypatch.setattr(server, 'AO_SITES_MAX_PER_WINDOW', 2)
    monkeypatch.setattr(server, 'handle_ao_sites_search', lambda *a, **k: ([], None, None, False))
    url = base + '/api/ao-sites?lat=60&lon=5&size=1000'
    assert [kall(url)[0] for _ in range(3)] == [200, 200, 429]
    assert kall(url)[1]['sites'] == []
    assert kall(url + '&kilde=egne')[0] == 200  # brukerens egne teller ikke


def test_kvote_paa_navnesoek(base, monkeypatch):
    monkeypatch.setattr(server, 'AO_AUTOCOMPLETE_MAX_PER_WINDOW', 1)
    monkeypatch.setattr(api_handlers, 'fetch_ao_autocomplete', lambda **k: {'results': []})
    url = base + '/api/ao-autocomplete?term=Herdla'
    assert kall(url)[0] == 200
    status, data = kall(url)
    assert status == 429 and data['results'] == []


@pytest.fixture
def tolket(monkeypatch):
    kalt = []
    monkeypatch.setenv('GEMINI_API_KEY', 'test')
    monkeypatch.setattr(tale, 'tolk', lambda *a, **k: kalt.append(1) or {
        'hort': '', 'kommandoer': [], 'forsok': [{'modell': 'm'}]})
    return kalt


LYD = {'lyd': base64.b64encode(b'lyd').decode(), 'mime': 'audio/webm'}


@pytest.mark.parametrize('origin', ['https://ao.efugl.no', 'https://aos.efugl.no', 'capacitor://localhost', 'egen'])
def test_tale_fra_egne_apper(base, tolket, origin):
    status, data = kall(base + '/api/tale-kommando', LYD, Origin=base if origin == 'egen' else origin)
    assert status == 200 and data['ok'] is True


@pytest.mark.parametrize('hoder', [{}, {'Origin': 'https://kopi.example'}, {'Origin': 'null'},
                                   {'Origin': 'https://ao.efugl.no.kopi.example'}])
def test_tale_utenfra_naar_aldri_modellen(base, tolket, hoder):
    status, data = kall(base + '/api/tale-kommando', LYD, **hoder)
    assert status == 403 and data['ok'] is False and data['error']
    assert tolket == []


def test_tale_doegntak(base, tolket, monkeypatch):
    monkeypatch.setattr(server, 'TALE_MAKS_PER_DOGN', 2)
    svar = [kall(base + '/api/tale-kommando', LYD, Origin='capacitor://localhost')[0] for _ in range(3)]
    assert svar == [200, 200, 429]
    assert len(tolket) == 2
