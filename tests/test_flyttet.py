"""Den gamle Render-adressen viser hvor Enkel-AO har flyttet. Alle andre adresser viser appen."""

from http.server import HTTPServer
import threading

import pytest
import requests

import server

RENDER = 'bird-observations-made-simple.onrender.com'


@pytest.fixture(scope='module')
def base():
    srv = HTTPServer(('127.0.0.1', 0), server.Handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    yield f'http://127.0.0.1:{srv.server_port}'
    srv.shutdown()
    srv.server_close()


def hent(base, sti, vert):
    return requests.get(base + sti, headers={'Host': vert}, timeout=10)


def test_gammel_adresse_viser_flyttesiden(base):
    r = hent(base, '/', RENDER)
    assert r.status_code == 200
    assert 'Enkel-AO har flyttet' in r.text
    assert 'https://apps.apple.com/no/app/id6848593302' in r.text
    assert 'href="https://ao.efugl.no/"' in r.text
    # Med X-App-Skall ville service workeren lagret siden i stedet for appen
    assert 'X-App-Skall' not in r.headers


def test_gammel_adresse_har_fortsatt_appen_for_usendte_funn(base):
    r = hent(base, '/index.html', RENDER)
    assert 'id="app-title"' in r.text
    assert 'X-App-Skall' in r.headers


@pytest.mark.parametrize('vert', ['ao.efugl.no', 'enkel-ao.fly.dev', 'localhost'])
def test_andre_adresser_viser_appen(base, vert):
    assert 'id="app-title"' in hent(base, '/', vert).text
