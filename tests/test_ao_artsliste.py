"""Artslista bak «totalt» og «i år» (src/ao_species_stats.py, /arter.html)."""
import os
import sys

REPO_ROOT = os.path.dirname(os.path.dirname(__file__))
sys.path.insert(0, REPO_ROOT)

from src import ao_species_stats as s

FIXTUR = open(os.path.join(REPO_ROOT, 'tests', 'fixtures', 'ao_artsliste.html'), encoding='utf-8').read()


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
        _Svar('https://x/User/MyPages', '<a href="/List/Overview/AllSpecies/Totalt/ola-n">Mine lister</a>'),
        _Svar('https://x/List', FIXTUR),
    ])
    assert s.hent_mine_arter('lt', 'ac', aar=2026)['arter'][0]['taxonId'] == 3684
    assert kall[1].endswith('/List/Top/Species/Fugler/2026/AnyArea/AnyProvince/AnySite/OrderByDate/Desc/ola-n')


def test_alle_aar_og_utlopt_sesjon(monkeypatch):
    kall = _klient(monkeypatch, [
        _Svar('https://x/User/MyPages', '<a href="/List/Overview/AllSpecies/Totalt/ola">x</a>'),
        _Svar('https://x/List', FIXTUR),
    ])
    s.hent_mine_arter('lt', 'ac')
    assert '/Fugler/AllYears/' in kall[1]
    _klient(monkeypatch, [_Svar('https://x/LogOn?ReturnUrl=%2f', '')])
    assert s.hent_mine_arter('lt', 'ac') == {'needsLogin': True}
