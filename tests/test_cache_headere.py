"""Nettleseren skal aldri kjøre gammel JS etter en utrulling, og sidene skal si hvilken utgave de er."""

from http.server import HTTPServer
import threading
import urllib.request

import pytest

import server


@pytest.fixture(scope='module')
def base():
    srv = HTTPServer(('127.0.0.1', 0), server.Handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    yield f'http://127.0.0.1:{srv.server_port}'
    srv.shutdown()
    srv.server_close()


def hoder(url):
    with urllib.request.urlopen(url, timeout=10) as r:
        return r.headers


@pytest.mark.parametrize('sti', ['/js/main.js', '/js/i18n/nb.js', '/css/2-base.css', '/style.css'])
def test_cloudflare_faar_ikke_mellomlagre_js_og_css(base, sti):
    # Uten `private` skriver Cloudflare om headeren til max-age=14400
    assert hoder(base + sti)['Cache-Control'] == 'private, no-cache, must-revalidate'


@pytest.mark.parametrize('sti', ['/', '/index.html', '/map.html', '/map.html?a=1'])
def test_sidene_er_merket_med_utgaven(base, sti):
    assert server.APP_SKALL and server.APP_SKALL.startswith('enkel-ao-v')
    assert hoder(base + sti)['X-App-Skall'] == server.APP_SKALL


def test_staging_forsiden_er_ogsaa_merket(base, monkeypatch):
    monkeypatch.setattr(server, 'APP_NAME_SUFFIX', '-S')
    assert hoder(base + '/')['X-App-Skall'] == server.APP_SKALL
