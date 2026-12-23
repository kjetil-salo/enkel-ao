"""Midlertidig kalllogg for Apples gjennomgang av iPhone-appen 1.0.2 (22.12.2026)."""
import logging


def _handler(app, path, query=''):
    from server import Handler
    h = Handler.__new__(Handler)
    h.path = path + query
    h.command = 'POST'
    h.headers = {'X-App': app} if app else {}
    h.client_address = ('127.0.0.1', 12345)
    return h


def test_logger_api_kall_fra_1_0_2_uten_query(caplog):
    h = _handler('enkel-ao-ios/1.0.2 (202612211840)', '/api/ao-sites', '?lat=59.1&lon=10.2')
    with caplog.at_level(logging.INFO, logger='fugleobs'):
        h.log_message('"%s" %s %s', f'GET {h.path} HTTP/1.1', '200', '-')
    assert '[APP-REVIEW]' in caplog.text and "'/api/ao-sites'" in caplog.text and 'status=200' in caplog.text
    assert '59.1' not in caplog.text


def test_logger_ikke_andre_versjoner_eller_pwa(caplog):
    with caplog.at_level(logging.INFO, logger='fugleobs'):
        for app in ('enkel-ao-ios/1.0.1 (202612171201)', None):
            h = _handler(app, '/api/ao-login')
            h.log_message('"%s" %s %s', f'POST {h.path} HTTP/1.1', '200', '-')
    assert '[APP-REVIEW]' not in caplog.text


import httpx
import pytest
import requests
from unittest.mock import Mock

APP_102 = 'enkel-ao-ios/1.0.2 (202612211840)'


@pytest.mark.parametrize('app, data, forventet_kode', [
    (APP_102, {'allowAo3': True, 'includePrivateSites': True}, 'ao_nede_review'),       # profilsiden i 1.0.2
    (APP_102, {'includePrivateSites': True}, 'ao_nede_review'),                         # uten AO3-reserve
    (APP_102, {'allowAo3': True}, 'ao3_login_unconfirmed'),                             # sendeflyten: uendret
    ('enkel-ao-ios/1.0.1 (202612171201)', {'allowAo3': True, 'includePrivateSites': True}, 'ao3_login_unconfirmed'),
    (None, {'allowAo3': True, 'includePrivateSites': True}, 'ao3_login_unconfirmed'),  # PWA
])
def test_engelsk_melding_naar_ao_er_nede_kun_for_1_0_2_profil(monkeypatch, app, data, forventet_kode):
    from tests.test_ao_import import start_server

    def ao2_nede(*args, **kwargs):
        httpx.Response(503, request=httpx.Request('GET', 'https://www.artsobservasjoner.no/LogOn')).raise_for_status()

    monkeypatch.setattr('server._ao_login_hits', {})
    monkeypatch.setattr('server.login_to_ao', ao2_nede)
    monkeypatch.setattr('server.logg_inn_pa_ao3', Mock(return_value=None))
    srv = start_server(0)
    try:
        svar = requests.post(f'http://127.0.0.1:{srv.server_port}/api/ao-login',
                             json={'username': 'test@example.org', 'password': 'x', **data},
                             headers={'X-App': app} if app else {}, timeout=5)
        assert svar.status_code == 503
        assert svar.json().get('code') == forventet_kode
        if forventet_kode == 'ao_nede_review':
            assert 'temporarily down' in svar.json()['error']
    finally:
        srv.shutdown()
        srv.server_close()
