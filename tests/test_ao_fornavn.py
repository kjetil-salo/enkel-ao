"""Fornavnet i kontomerket. Bare mock, ingen kall til AO."""
import httpx
import pytest

import server
from src import ao3_konto, ao_fornavn

PROFIL = '<a>LogOff</a><input value="Kari  Anne" name="EditUser.Person.FirstName"><input name="EditUser.Person.LastName" value="Nordmann">'


def _mock(monkeypatch, modul, svar):
    klient = httpx.Client
    monkeypatch.setattr(modul.httpx, 'Client', lambda **kw: klient(transport=httpx.MockTransport(svar), **kw))


@pytest.mark.parametrize('status,html,forventet', [
    (200, PROFIL, {'fornavn': 'Kari Anne'}),
    (200, '<a>LogOff</a>', {'fornavn': None}),
    (200, '<form action="/LogOn">', {'needsLogin': True}),
    (503, 'nede', None),
])
def test_ao2_leser_fornavnet_fra_profilsiden(monkeypatch, status, html, forventet):
    monkeypatch.setattr(ao_fornavn, 'kjent_nede', lambda: False)
    _mock(monkeypatch, ao_fornavn, lambda _r: httpx.Response(status, text=html))
    assert ao_fornavn.hent_fornavn('L', 'A') == forventet


def test_ao2_sporres_ikke_nar_den_er_nede(monkeypatch):
    monkeypatch.setattr(ao_fornavn, 'kjent_nede', lambda: True)
    _mock(monkeypatch, ao_fornavn, lambda _r: pytest.fail('AO 2 ble spurt'))
    assert ao_fornavn.hent_fornavn('L', 'A') is None


@pytest.mark.parametrize('bruker,forventet', [(17, 'Kari'), (18, None)])
def test_ao3_krever_at_kontoen_er_brukerens_egen(monkeypatch, bruker, forventet):
    def svar(request):
        if request.url.path == '/bff/user':
            return httpx.Response(200, json=[{'type': 'user_account_id', 'value': '4'}])
        assert request.url.path == '/core/Users/Account/4'
        return httpx.Response(200, json={'userId': bruker, 'firstName': 'Kari', 'lastName': 'Nordmann'})

    monkeypatch.setattr(ao3_konto, '_okter', {})
    monkeypatch.setattr(ao3_konto, '_logg_inn', lambda *_: {'user_id': '17'})
    _mock(monkeypatch, ao3_konto, svar)
    assert ao_fornavn.hent_fornavn_ao3('a@example.org', 'x') == {'fornavn': forventet}


@pytest.mark.parametrize('body', [{}, {'loginToken': 'L', 'authCookie': 'A'}])
def test_endepunktet_svarer_vet_ikke_ved_feil(monkeypatch, body):
    def feil(*_):
        raise RuntimeError('AO nede')
    monkeypatch.setattr(server, 'hent_fornavn', feil)
    h = server.Handler.__new__(server.Handler)
    svar = []
    monkeypatch.setattr(h, '_read_json_body', lambda: body, raising=False)
    monkeypatch.setattr(h, '_send_json', lambda data, status=200: svar.append((status, data)), raising=False)
    h._handle_ao_fornavn_post()
    assert svar == [(200, {'fornavn': None})]
