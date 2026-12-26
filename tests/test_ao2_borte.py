"""AO 2 er borte: serveren skal bruke AO 3 der det finnes en vei, og aldri kalle det feil passord."""
import json
import threading
from http.server import ThreadingHTTPServer
from unittest.mock import Mock

import httpx
import pytest
import requests

import server
from src import ao3_import, api_handlers


@pytest.fixture
def url(monkeypatch):
    monkeypatch.setattr(server, '_ao_login_hits', {})
    with ThreadingHTTPServer(('127.0.0.1', 0), server.Handler) as tjeneste:
        trad = threading.Thread(target=tjeneste.serve_forever, daemon=True)
        trad.start()
        yield f'http://127.0.0.1:{tjeneste.server_port}'
        tjeneste.shutdown()
        trad.join()


def _ao2_svarer(monkeypatch, svar):
    ekte = httpx.Client
    sendt = []

    def handler(request):
        sendt.append(request.method)
        return svar

    monkeypatch.setattr(api_handlers.httpx, 'Client',
                        lambda **k: ekte(transport=httpx.MockTransport(handler), **k))
    return sendt


@pytest.mark.parametrize('svar', [httpx.Response(404), httpx.Response(410),
                                  httpx.Response(200, text='<title>Artsobservasjoner Mobil</title>')])
def test_borte_innloggingsside_er_ikke_feil_passord(monkeypatch, svar):
    sendt = _ao2_svarer(monkeypatch, svar)
    with pytest.raises(api_handlers.Ao2InnloggingBorte):
        api_handlers.login_to_ao('testalias', 'hemmelig')
    assert sendt == ['GET']  # passordet er aldri sendt


@pytest.mark.parametrize('ekstra', [{}, {'arbeidslisteEier': 'ao:1'}])
def test_innlogging_melder_utilgjengelig_foer_import(url, monkeypatch, ekstra):
    monkeypatch.setattr(server, 'login_to_ao', Mock(side_effect=api_handlers.Ao2InnloggingBorte('borte')))
    svar = requests.post(url + '/api/ao-login', timeout=5,
                         json={'username': 'testalias', 'password': 'x', **ekstra})
    assert (svar.status_code, svar.json()['code']) == (503, 'ao2_unavailable_before_import')


def test_kjent_nede_hopper_over_ao2_og_bruker_ao3(url, monkeypatch):
    ao2 = Mock()
    monkeypatch.setattr(server, 'kjent_nede', lambda: True)
    monkeypatch.setattr(server, 'login_to_ao', ao2)
    monkeypatch.setattr(server, 'logg_inn_pa_ao3', Mock(return_value={'success': True, 'via': 'ao3'}))
    svar = requests.post(url + '/api/ao-login', timeout=5,
                         json={'username': 'a@example.org', 'password': 'x', 'allowAo3': True})
    assert svar.json()['via'] == 'ao3'
    ao2.assert_not_called()


def test_kjent_nede_avviser_ikke_tokenet(monkeypatch):
    monkeypatch.setattr(api_handlers, 'kjent_nede', lambda: True)
    monkeypatch.setattr(api_handlers, '_sliding_expiration', Mock(side_effect=AssertionError))
    assert api_handlers._ensure_auth('cookie', '7', 'token') == ('cookie', None, None)
    assert api_handlers._auth_status.fornyelse_feilet is False


def test_artssok_bruker_ao3_naar_ao2_er_nede(monkeypatch):
    monkeypatch.setattr(api_handlers, 'kjent_nede', lambda: True)
    rader = [
        {'taxonId': 48103, 'speciesGroupId': 11, 'taxonCategoryId': 17, 'isLeaf': False, 'protectionLevelId': 1,
         'vernacularName': {'name': 'elg'}, 'scientificName': {'nameFormattedHtml': '<i>Alces alces</i>'}},
        {'taxonId': 1, 'speciesGroupId': 4, 'taxonCategoryId': 17, 'vernacularName': {'name': 'elgbille'}},
    ]
    get = Mock(return_value=httpx.Response(200, json=rader, request=httpx.Request('GET', 'https://ao3')))
    monkeypatch.setattr(api_handlers.httpx, 'get', get)
    assert api_handlers.handle_species_search('elg', 'true', species_group='11') == [{
        'taxonId': '48103', 'taxonName': 'elg', 'scientificNameHtml': '<i>Alces alces</i>',
        'speciesGroupId': 11, 'protectionLevelId': 1, 'leaf': False}]


def _ao3_klient(monkeypatch, handler):
    ekte = httpx.Client
    monkeypatch.setattr(ao3_import.httpx, 'Client', lambda **k: ekte(transport=httpx.MockTransport(handler), **k))


def test_feil_eier_stopper_foer_noe_er_opprettet(monkeypatch):
    kall = []
    monkeypatch.setattr(ao3_import, '_prepare', lambda funn, gruppe: funn)
    monkeypatch.setattr(ao3_import, '_logg_inn', lambda *a: {'user_id': '17', 'user_account_id': '4'})
    _ao3_klient(monkeypatch, lambda r: kall.append(r) or httpx.Response(500))
    svar = ao3_import.send_via_ao3('a@example.org', 'x', [{'siteId': 1}], eier='ao:4')
    assert svar == {'success': False, 'code': 'ao3_feil_eier'}
    assert kall == []


def test_ao3_import_sender_eieren_videre(url, monkeypatch):
    send = Mock(return_value={'success': False, 'code': 'ao3_feil_eier'})
    monkeypatch.setattr(server, 'send_via_ao3', send)
    data = {'username': 'a@example.org', 'password': 'x', 'observations': [{}]}
    requests.post(url + '/api/ao3-import', json={**data, 'arbeidslisteEier': 'ao:17'}, timeout=5)
    assert send.call_args.kwargs == {'eier': 'ao:17'}
    requests.post(url + '/api/ao3-import', json=data, timeout=5)
    assert send.call_args.kwargs == {}


@pytest.mark.parametrize('konto, forventet', [
    ({'userId': 17, 'alias': 'testalias'}, ('ao:17', 'testalias')),
    ({'userId': 99, 'alias': 'testalias'}, None),
    ({'userId': 17, 'alias': ' '}, None),
    ({'feil': 1}, None),
])
def test_ao3_konto_krever_at_begge_kilder_er_enige(monkeypatch, konto, forventet):
    monkeypatch.setattr(ao3_import, '_logg_inn', lambda *a: {'user_id': '17', 'user_account_id': '4'})

    def handler(request):
        assert request.url.path == '/core/Users/Account/4'
        return httpx.Response(200, content=json.dumps(konto))

    _ao3_klient(monkeypatch, handler)
    assert ao3_import.hent_ao3_konto('a@example.org', 'x') == forventet


def test_overforing_bruker_ao3_bare_for_epost(url, monkeypatch, tmp_path):
    from src.arbeidsliste_store import ArbeidslisteLager
    lager = ArbeidslisteLager(tmp_path / 'stats.db')
    lager.init_db()
    monkeypatch.setattr(server, '_arbeidsliste_lager', lager)
    monkeypatch.setattr(server, '_arbeidsliste_aktiv', True)
    ao2 = Mock(side_effect=ValueError('nede'))
    ao3 = Mock(return_value=('ao:17', 'testalias'))
    monkeypatch.setattr(server, 'login_to_ao', ao2)
    monkeypatch.setattr(server, 'hent_ao3_konto', ao3)
    sti = url + '/api/arbeidsliste-overforing/innlogging'
    assert 'sesjon' not in requests.post(sti, json={'username': 'testalias', 'password': 'x'}, timeout=5).json()
    ao3.assert_not_called()
    sesjon = requests.post(sti, json={'username': 'a@example.org', 'password': 'x'}, timeout=5).json()['sesjon']
    assert (sesjon['eier'], sesjon['alias']) == ('ao:17', 'testalias')
    ao2.reset_mock()
    requests.post(sti, json={'username': 'a@example.org', 'password': 'x', 'mode': 'ao3'}, timeout=5)
    ao2.assert_not_called()


def test_brudd_ved_henting_av_importskjema_er_foer_innsending(monkeypatch):
    from src import ao_import_httpx
    monkeypatch.setattr(ao_import_httpx, 'fetch_csrf_tokens', Mock(side_effect=httpx.ConnectError('borte')))
    with pytest.raises(ao_import_httpx.Ao2UtilgjengeligForInnsending):
        ao_import_httpx.post_with_curl([{}], 'token', 'cookie')
