"""Tester for stedsnavn-proxyen mot Kartverket (/api/stedsnavn).

Alt nett er mocket — testene gjør aldri kall mot ws.geonorge.no.
"""
import os
import sys
import threading
import time
from http.server import HTTPServer
from urllib.parse import urlparse, parse_qs

import pytest
import requests

REPO_ROOT = os.path.dirname(os.path.dirname(__file__))
sys.path.insert(0, REPO_ROOT)

from server import Handler  # noqa: E402
from src import api_handlers  # noqa: E402


def navn_obj(nr, navn, type_='Fjell', lat=60.75, lon=6.6, meter=100, status='aktiv', skrivemater=None):
    return {
        'meterFraPunkt': meter,
        'navneobjekttype': type_,
        'representasjonspunkt': {'nord': lat, 'øst': lon},
        'stedsnavn': skrivemater or [{'skrivemåte': navn, 'skrivemåtestatus': 'godkjent og prioritert'}],
        'stedsnummer': nr,
        'stedstatus': status,
    }


class FakeResponse:
    def __init__(self, data, status=200):
        self._data = data
        self.status_code = status

    def raise_for_status(self):
        if self.status_code >= 400:
            raise RuntimeError(f'HTTP {self.status_code}')

    def json(self):
        return self._data


def install_fake_client(monkeypatch, svar_fn):
    """svar_fn(params) -> dict (svar) eller kaster. Returnerer lista over kall."""
    kall = []

    class FakeClient:
        def __init__(self, **kwargs):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *args):
            pass

        def get(self, url, **kwargs):
            parsed = urlparse(url)
            params = {k: v[0] for k, v in parse_qs(parsed.query).items()}
            kall.append({'path': parsed.path, 'params': params, 'headers': kwargs.get('headers'), 'timeout': kwargs.get('timeout')})
            return FakeResponse(svar_fn(params))

    monkeypatch.setattr('httpx.Client', FakeClient)
    return kall


def svar(navn, total=None):
    return {'metadata': {'totaltAntallTreff': len(navn) if total is None else total}, 'navn': navn}


# --- handle_stedsnavn_naer -------------------------------------------------

def test_naer_sorterer_pa_avstand_og_filtrerer(monkeypatch):
    navn = [
        navn_obj(1, 'Langtvekk', meter=2500),
        navn_obj(2, 'Storevegen', type_='Adressenavn', meter=50),
        navn_obj(7, 'Bergen kommune', type_='Kommune', meter=20),
        navn_obj(8, 'Vestland fylke', type_='Fylke', meter=30),
        navn_obj(3, 'Kvitanosi', type_='Topp', meter=1200),
        navn_obj(4, 'Sauatjørnane', type_='Gruppe av tjern', meter=85),
        navn_obj(5, 'Gammelt', meter=10, status='relikt'),
        navn_obj(6, 'Kvitanosi', meter=1900),  # samme navn lenger unna → droppes
    ]
    kall = install_fake_client(monkeypatch, lambda p: svar(navn))

    resultat = api_handlers.handle_stedsnavn_naer('60.75', '6.6')

    assert [n['navn'] for n in resultat] == ['Sauatjørnane', 'Kvitanosi', 'Langtvekk']
    assert resultat[0] == {'id': 4, 'navn': 'Sauatjørnane', 'type': 'Gruppe av tjern', 'lat': 60.75, 'lon': 6.6, 'avstand': 85}
    assert len(kall) == 1
    assert kall[0]['path'].endswith('/punkt')
    assert kall[0]['params']['radius'] == '3000'
    assert kall[0]['params']['koordsys'] == '4258'
    assert 'User-Agent' in kall[0]['headers']
    assert kall[0]['timeout']


def test_naer_hopper_over_historisk_skrivemate(monkeypatch):
    item = navn_obj(1, 'x', skrivemater=[
        {'skrivemåte': 'Jordhaug', 'skrivemåtestatus': 'historisk'},
        {'skrivemåte': 'Ljoshaug', 'skrivemåtestatus': 'godkjent og prioritert'},
    ])
    kun_historisk = navn_obj(2, 'x', skrivemater=[{'skrivemåte': 'Gammel', 'skrivemåtestatus': 'historisk'}])
    install_fake_client(monkeypatch, lambda p: svar([item, kun_historisk]))

    resultat = api_handlers.handle_stedsnavn_naer(60.75, 6.6)
    assert [n['navn'] for n in resultat] == ['Ljoshaug']


def test_naer_tett_omrade_spor_pa_nytt_med_mindre_radius(monkeypatch):
    def fn(p):
        if p['radius'] == '3000':
            return svar([navn_obj(1, 'Tilfeldig', meter=2900)], total=777)
        return svar([navn_obj(2, 'Nærmest', meter=40)])
    kall = install_fake_client(monkeypatch, fn)

    resultat = api_handlers.handle_stedsnavn_naer(59.91, 10.75)
    assert [k['params']['radius'] for k in kall] == ['3000', '750']
    assert [n['navn'] for n in resultat] == ['Nærmest']


def test_naer_ekstern_feil_gir_tom_liste(monkeypatch):
    def fn(p):
        raise RuntimeError('tidsavbrudd')
    install_fake_client(monkeypatch, fn)
    assert api_handlers.handle_stedsnavn_naer(60.75, 6.6) == []


@pytest.mark.parametrize('lat,lon', [('abc', '6.6'), ('', ''), ('91', '6.6'), ('60', '181'), ('nan', '6.6')])
def test_naer_ugyldig_koordinat(lat, lon):
    with pytest.raises(ValueError):
        api_handlers.handle_stedsnavn_naer(lat, lon)


# --- HTTP-endepunktene -----------------------------------------------------

@pytest.fixture
def server_port():
    srv = HTTPServer(('127.0.0.1', 0), Handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    time.sleep(0.05)
    yield srv.server_address[1]
    srv.shutdown()


def test_api_stedsnavn_ok(monkeypatch, server_port):
    install_fake_client(monkeypatch, lambda p: svar([navn_obj(1, 'Kvitanosi', type_='Topp', meter=1200)]))
    r = requests.get(f'http://127.0.0.1:{server_port}/api/stedsnavn?lat=60.75&lon=6.6')
    assert r.status_code == 200
    assert r.json()['navn'][0]['navn'] == 'Kvitanosi'


def test_api_stedsnavn_ekstern_feil_gir_200(monkeypatch, server_port):
    def fn(p):
        raise RuntimeError('nede')
    install_fake_client(monkeypatch, fn)
    r = requests.get(f'http://127.0.0.1:{server_port}/api/stedsnavn?lat=60.75&lon=6.6')
    assert r.status_code == 200
    assert r.json() == {'navn': []}


def test_api_stedsnavn_ugyldig_gir_400(server_port):
    r = requests.get(f'http://127.0.0.1:{server_port}/api/stedsnavn?lat=abc&lon=6.6')
    assert r.status_code == 400
