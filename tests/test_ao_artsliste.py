"""Artslista bak «totalt» og «i år» (src/ao_species_stats.py, /arter.html)."""
import os
import sys

REPO_ROOT = os.path.dirname(os.path.dirname(__file__))
sys.path.insert(0, REPO_ROOT)

from src import ao_species_stats as s

FIXTUR = open(os.path.join(REPO_ROOT, 'tests', 'fixtures', 'ao_artsliste.html'), encoding='utf-8').read()
INNLOGGET = '<a href="/LogOff">Logg ut</a>'


def test_leser_ekte_ao_tabell():
    assert s.les_artsliste(FIXTUR) == [
        {'taxonId': 3684, 'navn': 'sildemåke', 'latin': 'Larus fuscus', 'dato': '2026-11-18'},
    ]


def test_tom_tabell_gir_tom_liste_og_manglende_tabell_gir_none():
    assert s.les_artsliste('<table id="specieslist"><tbody></tbody></table>') == []
    assert s.les_artsliste('<html>ingen tabell</html>') is None


class _Svar:
    def __init__(self, url, text, status=200):
        self.url, self.text, self.status_code = url, text, status


def _klient(monkeypatch, sider):
    kall = []

    class K:
        def __init__(self, **k): pass
        def __enter__(self): return self
        def __exit__(self, *a): pass
        def get(self, url, **k):
            kall.append(url)
            return sider.pop(0)

    monkeypatch.setattr(s.httpx, 'Client', K)
    return kall


def test_henter_aarsliste_med_alias_fra_mine_sider(monkeypatch):
    kall = _klient(monkeypatch, [
        _Svar('https://x/User/MyPages', INNLOGGET + '<a href="/List/Overview/AllSpecies/Totalt/ola-n">Mine lister</a>'),
        _Svar('https://x/List', INNLOGGET + FIXTUR),
    ])
    assert s.hent_mine_arter('lt', 'ac', aar=2026)['arter'][0]['taxonId'] == 3684
    assert kall[1].endswith('/List/Top/Species/Fugler/2026/AnyArea/AnyProvince/AnySite/OrderByDate/Desc/ola-n')


def test_alle_aar_og_utlopt_sesjon(monkeypatch):
    kall = _klient(monkeypatch, [
        _Svar('https://x/User/MyPages', INNLOGGET + '<a href="/List/Overview/AllSpecies/Totalt/ola">x</a>'),
        _Svar('https://x/List', INNLOGGET + FIXTUR),
    ])
    s.hent_mine_arter('lt', 'ac')
    assert '/Fugler/AllYears/' in kall[1]
    _klient(monkeypatch, [_Svar('https://x/LogOn?ReturnUrl=%2f', '')])
    assert s.hent_mine_arter('lt', 'ac') == {'needsLogin': True}


def test_uinnlogget_mine_sider_uten_redirect_gir_needslogin(monkeypatch):
    """Feltfunnet 01.12.2026: død sesjon gir 200 med den uinnloggede siden, uten alias."""
    _klient(monkeypatch, [_Svar('https://x/User/MyPages', '<html>Logg inn</html>')])
    assert s.hent_mine_arter('lt', 'ac') == {'needsLogin': True}


def test_serverruten_fornyer_en_gang_og_sender_nye_tokens(monkeypatch):
    import json
    import threading
    import urllib.request
    from http.server import HTTPServer
    import server as server_module
    from src import api_handlers

    svar = [{'needsLogin': True}, {'arter': [{'taxonId': 1, 'navn': 'x', 'latin': 'y', 'dato': '2026-01-01'}]}]
    brukte_cookies = []
    monkeypatch.setattr(server_module, 'hent_mine_arter',
                        lambda lt, ac, aar=None: brukte_cookies.append(ac) or svar.pop(0))
    monkeypatch.setattr(api_handlers, '_full_relogin', lambda uid, lt, username=None, client_ip=None: ('ny-cookie', '9:nytt'))
    srv = HTTPServer(('127.0.0.1', 0), server_module.Handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    try:
        req = urllib.request.Request(
            f'http://127.0.0.1:{srv.server_port}/api/ao-my-species-list',
            data=json.dumps({'loginToken': '9:gammel', 'authCookie': 'dod'}).encode(),
            headers={'Content-Type': 'application/json'}, method='POST')
        data = json.loads(urllib.request.urlopen(req).read())
    finally:
        srv.shutdown()
    assert brukte_cookies == ['dod', 'ny-cookie']
    assert data['arter'][0]['taxonId'] == 1
    assert data['refreshedAuthCookie'] == 'ny-cookie' and data['refreshedLoginToken'] == '9:nytt'
