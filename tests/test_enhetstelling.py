"""Enhetstallene på /stats: iPhone-appen og roboter skal ikke blåse dem opp."""
import sqlite3
import threading
import urllib.request
import json
from http.server import HTTPServer

import pytest

from src import sqlite_log

APP_ID = 'ab' * 16
UUID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'
SAFARI = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.2 Mobile/15E148 Safari/604.1'
APP_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148'
IOS = {'Origin': 'capacitor://localhost', 'X-App': 'enkel-ao-ios/1.2.1 (1)'}


@pytest.fixture
def db(monkeypatch, tmp_path):
    monkeypatch.setattr(sqlite_log, 'DB_PATH', str(tmp_path / 'stats.db'))
    sqlite_log.init_db()


@pytest.fixture
def post(db):
    import server
    server._logview_hits.clear()
    server._log_export_hits.clear()
    srv = HTTPServer(('127.0.0.1', 0), server.Handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()

    def kall(sti, body=None, **hoder):
        data = body if isinstance(body, bytes) else json.dumps(body).encode() if body is not None else b''
        req = urllib.request.Request(f'http://127.0.0.1:{srv.server_port}{sti}', data=data,
                                     headers={k.replace('_', '-'): v for k, v in hoder.items()}, method='POST')
        with urllib.request.urlopen(req, timeout=5) as r:
            assert json.loads(r.read()) == {'ok': True}
            return r.headers
    yield kall
    srv.shutdown()
    srv.server_close()


def ider(tabell):
    with sqlite_log._connect() as conn:
        return [r[0] for r in conn.execute(f'SELECT device_id FROM {tabell} ORDER BY id')]


def test_gammel_iphone_app_faar_ikke_ny_id_ved_hver_start(post):
    hoder = post('/api/v1/logview', **IOS)
    assert 'Set-Cookie' not in hoder
    assert ider('stats') == ['']


def test_id_fra_appen_brukes_for_visning_og_eksport(post):
    post('/api/v1/logview', {'deviceId': APP_ID}, **IOS)
    post('/api/v1/log-export', {'type': 'direct', 'deviceId': APP_ID}, **IOS)
    assert ider('stats') == ider('exports') == [APP_ID]
    s = sqlite_log.get_stats()
    assert (s['devices_30d'], s['exporting_devices_30d']) == (1, 1)


def test_cookien_gaar_foran_id_i_bodyen(post):
    post('/api/logview', {'deviceId': APP_ID}, Cookie=f'device_id={UUID}')
    post('/api/log-export', {'type': 'direct', 'deviceId': APP_ID}, Cookie=f'device_id={UUID}')
    assert ider('stats') == ider('exports') == [UUID]


@pytest.mark.parametrize('body', [b'ikke json', b'\xff', b'[]', {'deviceId': '<script>'}, {'deviceId': 5}])
def test_ugyldig_body_gir_vanlig_cookie(post, body):
    assert 'device_id=' in post('/api/logview', body)['Set-Cookie']


def test_eksport_uten_id_logges_fortsatt(post):
    post('/api/v1/log-export', {'type': 'direct'}, **IOS)
    assert ider('exports') == ['']
    assert sqlite_log.get_stats()['exports'] == {'direct': 1}


def test_roboter_og_appens_gamle_engangs_ider_holdes_utenfor(db):
    def uuid(n):
        return f'{n:08d}-bbbb-cccc-dddd-eeeeeeeeeeee'
    # Appen før rettingen: ny UUID hver gang, samme IP
    for n in range(5):
        sqlite_log.log_view('10.0.0.1', APP_UA, uuid(n))
    for n, ua in enumerate(('Mozilla/5.0 (compatible; bingbot/2.0)', 'x HeadlessChrome/156', 'Googlebot/2.1'), 10):
        sqlite_log.log_view('10.0.0.2', ua, uuid(n))
    # Ekte: Safari én gang, PWA med appens signatur to ganger, ny app én gang, Cubot-telefon
    sqlite_log.log_view('10.0.0.3', SAFARI, uuid(20))
    sqlite_log.log_view('10.0.0.4', APP_UA, uuid(21))
    sqlite_log.log_view('10.0.0.4', APP_UA, uuid(21))
    sqlite_log.log_view('10.0.0.5', APP_UA, APP_ID)
    sqlite_log.log_view('10.0.0.6', 'Mozilla/5.0 (Linux; Android 9; CUBOT X19) Chrome/100', uuid(22))

    s = sqlite_log.get_stats()
    assert s['total_unique_devices'] == s['devices_30d'] == s['unique_devices_per_day'][-1][1] == 4
    assert s['unique_users_per_week'][-1][1] == 5  # pluss én IP for den gamle appen
    assert s['total'] == 13


def test_gammel_eksporttabell_faar_kolonnen_uten_datatap(monkeypatch, tmp_path):
    sti = tmp_path / 'stats.db'
    with sqlite3.connect(sti) as conn:
        conn.execute("CREATE TABLE exports (id INTEGER PRIMARY KEY AUTOINCREMENT, type TEXT, ts DATETIME DEFAULT (datetime('now')))")
        conn.execute("INSERT INTO exports (type) VALUES ('direct')")
    monkeypatch.setattr(sqlite_log, 'DB_PATH', str(sti))
    sqlite_log.init_db()
    sqlite_log.init_db()
    assert ider('exports') == ['']
