import threading
import time
import os
import sys
from http.server import HTTPServer
import requests

import pytest

# Ensure repo root is importable
REPO_ROOT = os.path.dirname(os.path.dirname(__file__))
sys.path.insert(0, REPO_ROOT)

from server import Handler, _stats


def start_server(port):
    server = HTTPServer(('', port), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server


def test_gammel_stats_url_finnes_ikke_lenger():
    """
    `/stats?key=salo` er fjernet. Standardnøkkelen sto i klartekst i et offentlig
    repo, altså ingen beskyttelse for den som leste koden.
    """
    port = 38210
    srv = start_server(port)
    time.sleep(0.05)
    try:
        # Ukjente stier faller gjennom til selve appen, så statuskoden er 200.
        # Det som betyr noe er at ingen admin-data serveres.
        for url in (f'http://127.0.0.1:{port}/stats',
                    f'http://127.0.0.1:{port}/stats?key=salo'):
            r = requests.get(url)
            assert 'Brukerstatistikk' not in r.text
            assert 'sidevisninger' not in r.text
    finally:
        srv.shutdown()
        srv.server_close()


def test_feil_hemmelighet_gir_404_ikke_hint(monkeypatch):
    """
    Feil hemmelighet skal se ut som at siden ikke finnes. En 403 eller en
    innloggingsside ville bekreftet at det ER noe der — og det er hele poenget
    med en hemmelig adresse.
    """
    monkeypatch.setenv('ADMIN_STI', 'riktig-hemmelighet')
    port = 38211
    srv = start_server(port)
    time.sleep(0.05)
    try:
        r = requests.get(f'http://127.0.0.1:{port}/s/feil-hemmelighet')
        assert r.status_code == 404
        assert 'Brukerstatistikk' not in r.text
        assert 'Logg inn' not in r.text
    finally:
        srv.shutdown()
        srv.server_close()


def test_riktig_hemmelighet_viser_statistikk(monkeypatch):
    monkeypatch.setenv('ADMIN_STI', 'testhemmelighet')
    monkeypatch.delenv('SUPABASE_URL', raising=False)
    monkeypatch.delenv('SUPABASE_KEY', raising=False)

    _stats['total'] = 5
    _stats['per_ip'] = {'127.0.0.1': 3, '192.168.1.1': 2}
    _stats['per_ua'] = {'TestAgent/1.0': 4, 'OtherAgent/2.0': 1}

    port = 38212
    srv = start_server(port)
    time.sleep(0.05)
    try:
        r = requests.get(f'http://127.0.0.1:{port}/s/testhemmelighet')
        assert r.status_code == 200
        assert 'Brukerstatistikk' in r.text or 'sidevisninger' in r.text
    finally:
        srv.shutdown()
        srv.server_close()


def test_tomme_stats_gir_fortsatt_side(monkeypatch):
    monkeypatch.setenv('ADMIN_STI', 'testhemmelighet')
    _stats['total'] = 0
    _stats['per_ip'] = {}
    _stats['per_ua'] = {}

    port = 38213
    srv = start_server(port)
    time.sleep(0.05)
    try:
        r = requests.get(f'http://127.0.0.1:{port}/s/testhemmelighet')
        assert r.status_code == 200
        assert 'Brukerstatistikk' in r.text or 'sidevisninger' in r.text
    finally:
        srv.shutdown()
        srv.server_close()


def test_ukjent_underside_bak_hemmeligheten_gir_404(monkeypatch):
    monkeypatch.setenv('ADMIN_STI', 'testhemmelighet')
    port = 38214
    srv = start_server(port)
    time.sleep(0.05)
    try:
        r = requests.get(f'http://127.0.0.1:{port}/s/testhemmelighet/noe-annet')
        assert r.status_code == 404
    finally:
        srv.shutdown()
        srv.server_close()


def test_stats_increment():
    """Test at stats incrementeres ved logview."""
    from server import _stats

    # Reset stats
    _stats['total'] = 0
    _stats['per_ip'] = {}
    _stats['per_ua'] = {}

    port = 38215
    srv = start_server(port)
    time.sleep(0.05)

    headers = {'User-Agent': 'pytest-agent/1.0'}
    r = requests.post(f'http://127.0.0.1:{port}/api/logview', headers=headers)
    assert r.status_code == 200
    assert _stats['total'] == 1
    assert '127.0.0.1' in _stats['per_ip']
    assert 'pytest-agent/1.0' in _stats['per_ua']

    srv.shutdown()
    srv.server_close()


def test_unknown_api_endpoint():
    """Test at ukjente API endpoints gir feilmelding."""
    port = 38216
    srv = start_server(port)
    time.sleep(0.05)

    # Ukjent API endpoint
    r = requests.get(f'http://127.0.0.1:{port}/api/nonexistent')
    # Server vil prøve å serve fra public/, men siden den ikke finnes kan vi få 404 eller 200
    # Det viktigste er at appen ikke krasjer
    assert r.status_code in [200, 404]

    srv.shutdown()
    srv.server_close()


def test_eksporter_per_dag_telles_separat_per_type(monkeypatch, tmp_path):
    """Eksportgrafen skal skille via Excel-import (tungvint) fra direkte fra
    appen (enkelt) — hver dag skal ha begge tellerne, ikke bare en sum."""
    db_path = str(tmp_path / 'stats.db')
    monkeypatch.setenv('DB_PATH', db_path)
    import importlib
    from src import sqlite_log
    importlib.reload(sqlite_log)

    sqlite_log.log_export('copy_open')
    sqlite_log.log_export('copy_open')
    sqlite_log.log_export('direct')

    stats = sqlite_log.get_stats()
    exports_per_day = stats['exports_per_day']
    assert len(exports_per_day) == 30
    dato, kopier, direkte = exports_per_day[-1]
    assert kopier == 2
    assert direkte == 1


def test_eksportgraf_vises_kun_naar_data_finnes():
    """Uten eksportdata skal siden fortsatt rendres (ingen krasj), og uten
    chart-canvaset for eksporter."""
    from src.html_templates import generate_stats_page

    html_uten = generate_stats_page([], {}, 0)
    assert 'exportsChart' not in html_uten

    html_med = generate_stats_page([], {}, 0, exports_per_day=[('2026-11-18', 3, 5)])
    assert 'exportsChart' in html_med
    assert 'Via Excel-import' in html_med
    assert 'Direkte fra appen' in html_med


def test_statistikksiden_escaper_ip_og_user_agent():
    """IP og user agent kommer fra headere klienten skriver selv. Rått inn i HTML
    kjørte et skript i appens domene — med tilgang til lagret AO-passord i
    localStorage — når eieren åpnet statistikksiden."""
    from src.html_templates import generate_stats_page
    ondsinnet = '<img src=x onerror=alert(1)>'
    html = generate_stats_page(
        [(ondsinnet, 1)], {ondsinnet: 1}, 1,
        per_device={ondsinnet: 1}, per_os={ondsinnet: 1}, per_browser={ondsinnet: 1},
    )
    assert '<img' not in html
    assert '&lt;img src=x onerror=alert(1)&gt;' in html


def test_ai_regnskap_per_bruker_og_paa_siden(monkeypatch, tmp_path):
    """Hvert modellkall føres på AO-brukernavnet; siden viser tokens totalt og per bruker."""
    monkeypatch.setenv('DB_PATH', str(tmp_path / 'stats.db'))
    import importlib
    from src import sqlite_log
    from src.html_templates import generate_stats_page
    importlib.reload(sqlite_log)

    sqlite_log.log_ai('Kjetils', 'tale', 'gemini', 3000, 20, 1400)
    sqlite_log.log_ai('kjetils', 'tale', 'gemini', 3100, 30, 1600)
    sqlite_log.log_ai('', 'tale', 'gemini', 100, 10, 900)

    ai = sqlite_log.get_ai_regnskap()
    kjetils, ukjent = ai['brukere']
    assert kjetils['bruker'] == 'kjetils' and kjetils['tokens'] == kjetils['tokens_i_dag'] == 6150
    assert kjetils['funksjoner'] == {'tale': 2}
    assert ukjent['bruker'] == 'ukjent'
    assert ai['svartid'] == [('tale', 'gemini', 3, 1400, 1600)]

    html = generate_stats_page([], {}, 0, ai=ai)
    assert 'AI-tokens per bruker' in html and 'kjetils' in html and '6 260 AI-tokens i dag' in html


def test_ai_navn_escapes_paa_siden():
    from src.html_templates import generate_stats_page
    ai = {'brukere': [{'bruker': '<script>', 'kall_i_dag': 0, 'tokens_i_dag': 0, 'kall_30d': 1, 'tokens_30d': 5,
                       'kall': 1, 'tokens': 5, 'funksjoner': {'tale': 1}}], 'svartid': []}
    html = generate_stats_page([], {}, 0, ai=ai)
    seksjon = html.split('AI-tokens per bruker')[1].split('</table>')[0]
    assert '&lt;script&gt;' in seksjon and '<script>' not in seksjon
