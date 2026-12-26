"""Sjeldenhetsvarsel, prosjekter, køteller og ny lokalitet via AO 3. Bare mock, ingen nettverkskall."""
import json
import threading
from http.server import ThreadingHTTPServer

import httpx
import pytest
import requests

import server
from src import ao3_konto

EPOST = ('a@example.org', 'x')


@pytest.fixture
def ao3(monkeypatch):
    """AO 3 som `svar`, en ordbok sti → svar (eller funksjon). `kall` er (metode, sti, innhold)."""
    class Ao3:
        kall, innlogginger, svar = [], [], {}
    Ao3.kall, Ao3.innlogginger, Ao3.svar = [], [], {}

    def handler(request):
        Ao3.kall.append((request.method, request.url.path, json.loads(request.content or 'null')))
        svar = Ao3.svar[request.method, request.url.path]
        svar = svar(request) if callable(svar) else svar
        if isinstance(svar, Exception):
            raise svar
        return svar if isinstance(svar, httpx.Response) else httpx.Response(200, json=svar)

    def logg_inn(*a):
        Ao3.innlogginger.append(a[1:])
        return {'user_id': '17'}

    klient = httpx.Client
    monkeypatch.setattr(ao3_konto, '_okter', {})
    monkeypatch.setattr(ao3_konto.httpx, 'Client', lambda **kw: klient(transport=httpx.MockTransport(handler), **kw))
    monkeypatch.setattr(ao3_konto, '_logg_inn', logg_inn)
    return Ao3


def _vurdering(*meldinger):
    return {('GET', '/core/Sites/9'): {'latitude': 60.4, 'longitude': 5.1},
            ('POST', '/core/ValidationRules/ValidateSighting'): {'messages': [
                {'warningLevel': n, 'header': h, 'body': b} for n, h, b in meldinger]}}


def test_sjeldenhet_bruker_koordinatene_og_norsk_midnatt(ao3):
    ao3.svar = _vurdering(('Information', 'Funn skjermes', 'x'),
                          ('Warning', 'Arten er ekstremt sjelden (1-10) i Hordaland', None))
    assert ao3_konto.hent_sjeldenhet_ao3(*EPOST, 4514, 9, '2026-07-01') == {
        'warning': {'Header': 'Arten er ekstremt sjelden (1-10) i Hordaland', 'Body': ''},
        'information': {'Header': 'Funn skjermes', 'Body': 'x'}}
    assert ao3.kall[-1][2] == {'taxonId': 4514, 'latitude': 60.4, 'longitude': 5.1,
                               'sightingStart': '2026-06-30T22:00:00.000Z', 'sightingEnd': '2026-06-30T22:00:00.000Z'}


def test_vanlig_art_og_interne_tekstnokler_gir_ikke_varsel(ao3):
    ao3.svar = _vurdering(('Interesting', 'Arten er sparsom(t) i Bergen', None), ('Warning', '=Shared_X', 'y'))
    svar = ao3_konto.hent_sjeldenhet_ao3(*EPOST, 1, 9, '2026-07-01')
    assert svar['warning'] is None and svar['information']


def test_okta_gjenbrukes_og_fornyes_naar_ao3_avviser_den(ao3):
    svar = iter([{'totalCount': 1}, {'totalCount': 2}, httpx.Response(401), {'totalCount': 3}])
    ao3.svar = {('GET', '/core/Sightings/ByUser/Unpublished'): lambda _: next(svar)}
    assert [ao3_konto.hent_koantall_ao3(*EPOST)['count'] for _ in range(3)] == [1, 2, 3]
    assert len(ao3.innlogginger) == 2
    # En annen bruker, eller samme bruker med et annet passord, får aldri den samme økta.
    svar = iter([{'totalCount': 4}, {'totalCount': 5}])
    ao3_konto.hent_koantall_ao3('a@example.org', 'annet')
    ao3_konto.hent_koantall_ao3('b@example.org', 'x')
    assert len(ao3.innlogginger) == 4
    assert b'x' not in ao3_konto._okter and all(isinstance(n, bytes) and len(n) == 32 for n in ao3_konto._okter)


def test_avvist_passord_prores_ikke_igjen_for_hver_art(ao3, monkeypatch):
    forsok = []

    def avvis(*a):
        forsok.append(a)
        raise ValueError('avvist')
    monkeypatch.setattr(ao3_konto, '_logg_inn', avvis)
    for _ in range(3):
        assert ao3_konto.hent_koantall_ao3(*EPOST) == {'needsLogin': True}
    assert len(forsok) == 1


def test_nede_huskes_ikke_som_avvist(ao3, monkeypatch):
    def nede(*_):
        raise httpx.ConnectError('nede')
    monkeypatch.setattr(ao3_konto, '_logg_inn', nede)
    assert ao3_konto.hent_koantall_ao3(*EPOST) is None
    assert ao3_konto._okter == {}


def test_prosjekter_egne_uten_sok_og_egne_forst_med_sok(ao3):
    egne = [{'projects': [{'id': 7, 'projectName': 'Min hage'}]}]
    alle = [{'projects': [{'id': 3, 'projectName': 'Hagefugl'}, {'id': 7, 'projectName': 'Min hage'}]},
            {'projects': None}, {'projects': [{'id': 4, 'projectName': 'Sjøfugl'}]}]
    ao3.svar = {('GET', '/core/Projects'): lambda r: egne if 'onlyUserProjects' in r.url.params else alle}
    assert ao3_konto.hent_prosjekter_ao3(*EPOST) == {'projects': [{'id': '7', 'name': 'Min hage', 'mine': True}]}
    assert ao3_konto.hent_prosjekter_ao3(*EPOST, 'HAGE') == {'projects': [
        {'id': '7', 'name': 'Min hage', 'mine': True}, {'id': '3', 'name': 'Hagefugl', 'mine': False}]}


STED = {'id': 55, 'name': 'Dammen'}
LAG = ('POST', '/core/Sightings')
UTKAST = '/core/Sightings/101'


def test_ny_lokalitet_lager_og_sletter_utkastet_og_publiserer_aldri(ao3):
    ao3.svar = {LAG: httpx.Response(201, json={'id': 101}), ('GET', UTKAST): {'site': STED},
                ('DELETE', UTKAST): httpx.Response(204)}
    svar = ao3_konto.opprett_lokalitet_ao3(*EPOST, 'Dammen', 60.4, 5.1, 50)
    assert svar == {'success': True, 'siteId': 55, 'siteName': 'Dammen',
                    'message': 'Lokasjon "Dammen" opprettet (ID: 55).'}
    assert [k[:2] for k in ao3.kall] == [LAG, ('GET', UTKAST), ('DELETE', UTKAST)]
    sendt = ao3.kall[0][2]
    assert (sendt['siteId'], sendt['observerIds']) == (0, [17])
    assert sendt['newSiteInfo'] == {'siteName': 'Dammen', 'longitude': 5.1, 'latitude': 60.4, 'isPolygon': False,
                                    'polygonCoordinates': None, 'accuracy': 50}


def test_utkast_som_ikke_lar_seg_slette_nevnes(ao3):
    ao3.svar = {LAG: httpx.Response(201, json={'id': 101}), ('GET', UTKAST): {'site': STED},
                ('DELETE', UTKAST): httpx.Response(500)}
    svar = ao3_konto.opprett_lokalitet_ao3(*EPOST, 'Dammen', 60.4, 5.1, 50)
    assert svar['success'] and 'utkast med gråspurv ble liggende' in svar['message']
    assert [k[0] for k in ao3.kall].count('DELETE') == 3


@pytest.mark.parametrize('lag,utkast,tekst', [
    (httpx.ReadTimeout('treg'), None, 'bekreftet ikke'),
    (httpx.Response(502), None, 'bekreftet ikke'),
    (httpx.Response(400), None, 'godtok ikke'),
    (httpx.Response(201, json={'id': 101}), httpx.Response(500), 'bekreftet ikke'),
])
def test_uavklart_lokalitet_lages_aldri_paa_nytt(ao3, lag, utkast, tekst):
    ao3.svar = {LAG: lag, ('GET', UTKAST): utkast, ('DELETE', UTKAST): httpx.Response(204)}
    svar = ao3_konto.opprett_lokalitet_ao3(*EPOST, 'Dammen', 60.4, 5.1, 50)
    assert svar['success'] is False and tekst in svar['message']
    metoder = [k[0] for k in ao3.kall]
    assert metoder.count('POST') == 1
    assert ('DELETE' in metoder) is (utkast is not None)


@pytest.fixture
def url(monkeypatch):
    monkeypatch.setattr(server, '_ao3_oppslag_hits', {})
    with ThreadingHTTPServer(('127.0.0.1', 0), server.Handler) as tjeneste:
        trad = threading.Thread(target=tjeneste.serve_forever, daemon=True)
        trad.start()
        yield f'http://127.0.0.1:{tjeneste.server_port}'
        tjeneste.shutdown()
        trad.join()


INN = {'mode': 'ao3', 'username': EPOST[0], 'password': EPOST[1]}


def test_endepunktene_bruker_ao3(url, ao3):
    ao3.svar = {**_vurdering(('Warning', 'Sjelden', 'y')), ('GET', '/core/Sightings/ByUser/Unpublished'): {'totalCount': 2},
                ('GET', '/core/Projects'): [], LAG: httpx.Response(201, json={'id': 101}),
                ('GET', UTKAST): {'site': STED}, ('DELETE', UTKAST): httpx.Response(204)}

    def post(sti, **data):
        return requests.post(url + sti, json={**INN, **data}, timeout=5).json()
    assert post('/api/ao-rarity', taxonId='1', siteId='9', date='2026-07-01')['warning']['Header'] == 'Sjelden'
    assert post('/api/ao-queue-count') == {'count': 2}
    assert post('/api/ao-projects', search='') == {'projects': [], 'needsLogin': False}
    assert post('/api/ao-create-site', name='Dammen', lat=60.4, lon=5.1, accuracy=50)['siteId'] == 55


@pytest.mark.parametrize('data', [{'taxonId': 'x'}, {'siteId': '../Users'}, {'date': 'i går'}, {'mode': 'ao2'}, {'username': 'alias'}])
def test_ugyldig_sjeldenhetsoppslag_naar_aldri_ao3(url, ao3, data):
    svar = requests.post(url + '/api/ao-rarity', timeout=5,
                         json={**INN, 'taxonId': '1', 'siteId': '9', 'date': '2026-07-01', **data})
    assert svar.status_code == 200 and not svar.json().get('warning')
    assert ao3.kall == []


@pytest.mark.parametrize('data', [{'lat': 91}, {'accuracy': 0}, {'name': ' '}, {'lat': None}])
def test_ugyldig_lokalitet_naar_aldri_ao3(url, ao3, data):
    svar = requests.post(url + '/api/ao-create-site', timeout=5,
                         json={**INN, 'name': 'Dammen', 'lat': 60.4, 'lon': 5.1, 'accuracy': 50, **data})
    assert svar.status_code == 400 and svar.json()['error']
    assert ao3.kall == []


def test_ny_lokalitet_sier_fra_ved_avvist_innlogging(url, ao3, monkeypatch):
    def avvis(*_):
        raise ValueError('avvist')
    monkeypatch.setattr(ao3_konto, '_logg_inn', avvis)
    svar = requests.post(url + '/api/ao-create-site', timeout=5,
                         json={**INN, 'name': 'Dammen', 'lat': 60.4, 'lon': 5.1, 'accuracy': 50}).json()
    assert svar == {'success': False, 'message': 'AO 3 godtok ikke innloggingen. Sjekk e-post og passord under Profil.'}
