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
