"""Arts-tall, artsliste og uleste meldinger fra AO 3. Bare mock, ingen nettverkskall."""
from datetime import datetime

import httpx
import pytest

import server
from src import ao3_konto


@pytest.fixture
def ao3(monkeypatch):
    """AO 3 med to arter totalt og én i år. `kall` er stiene som ble spurt."""
    kall = []
    arter = [{'taxonId': 1, 'vernacularName': 'sørnattergal', 'scientificName': 'Luscinia megarhynchos',
              'startDate': '2026-10-10T00:00:00'},
             {'taxonId': 2, 'vernacularName': None, 'scientificName': 'Larus sp.', 'startDate': None}]

    def svar(request):
        kall.append(request.url.path)
        if request.url.path == '/core/Inbox/UnreadCount':
            return httpx.Response(200, json={'unreadConversationCount': 2, 'unreadNotificationCount': 3,
                                             'unreadTotalCount': 5})
        if request.url.path == '/core/Inbox/Conversations':
            return httpx.Response(200, json={'data': [{
                'conversationId': 5, 'subject': 'Funnet ditt', 'updatedTime': '2026-12-25T23:30:00.12Z', 'isRead': False,
                'users': [{'id': 17, 'name': 'Meg'}, {'id': 9, 'name': 'Ola'}]}]})
        if request.url.path == '/core/Inbox/Conversations/5':
            return httpx.Response(200, json={'messages': [
                {'message': 'Nyest', 'creationTime': '2026-07-02T10:00:00.5Z', 'userFrom': {'name': 'Ola'}},
                {'message': 'Eldst', 'creationTime': '2026-07-01T10:00:00Z', 'userFrom': {'name': 'Meg'}}]})
        if request.url.path == '/core/Inbox/Notifications':
            felles = {'creationTime': '2026-07-02T10:00:00Z', 'userFromPresentationName': 'Ola'}
            return httpx.Response(200, json={'data': [
                {**felles, 'notificationTypeId': 7, 'isRead': True, 'comment': None,
                 'taxon': {'vernacularName': {'name': 'kjøttmeis'}}},
                {**felles, 'notificationTypeId': 99, 'isRead': False, 'comment': 'Fint', 'taxon': None}]})
        assert request.url.path == '/statistics/TopList/SpeciesList'
        q = request.url.params
        assert (q['userId'], q['speciesGroupId']) == ('17', '8')
        assert q.get('year') in (None, str(datetime.now(ao3_konto._OSLO).year))
        if int(q['PageSize']) > 1000:  # AO 3s egen grense, målt 26.12.2026
            return httpx.Response(400)
        treff = arter[:1] if q.get('year') else arter
        return httpx.Response(200, json={'totalCount': len(treff), 'result': treff[:int(q['PageSize'])]})

    klient = httpx.Client
    monkeypatch.setattr(ao3_konto, '_okter', {})
    monkeypatch.setattr(ao3_konto.httpx, 'Client', lambda **kw: klient(transport=httpx.MockTransport(svar), **kw))
    monkeypatch.setattr(ao3_konto, '_logg_inn', lambda *_: {'user_id': '17', 'user_account_id': '4'})
    return kall


def test_artstall_totalt_og_i_aar(ao3):
    assert ao3_konto.hent_artstall_ao3('a@example.org', 'x') == {'fuglerTotalt': 2, 'fuglerIAr': 1}


def test_artsliste_taaler_art_uten_dato_og_norsk_navn(ao3):
    assert ao3_konto.hent_arter_ao3('a@example.org', 'x') == {'arter': [
        {'taxonId': 1, 'navn': 'sørnattergal', 'latin': 'Luscinia megarhynchos', 'dato': '2026-10-10'},
        {'taxonId': 2, 'navn': 'Larus sp.', 'latin': 'Larus sp.', 'dato': ''}]}


def test_uleste_spor_bare_telleren(ao3):
    assert ao3_konto.hent_uleste_ao3('a@example.org', 'x') == {'nyeMeldinger': 2, 'nyeVarsler': 3}
    # Varsellista kan markere varsler som lest, så den skal aldri hentes i bakgrunnen.
    assert ao3 == ['/core/Inbox/UnreadCount']


@pytest.mark.parametrize('feil,ventet', [(httpx.ConnectError('nede'), None), (ValueError('avvist'), {'needsLogin': True})])
def test_nede_er_vet_ikke_og_avvist_er_innlogging(ao3, monkeypatch, feil, ventet):
    def kast(*_):
        raise feil
    monkeypatch.setattr(ao3_konto, '_logg_inn', kast)
    assert ao3_konto.hent_artstall_ao3('a@example.org', 'x') == ventet


def test_serveren_krever_epost_og_begrenser_antall_innlogginger(monkeypatch):
    monkeypatch.setattr(server, '_ao3_konto_hits', {})
    monkeypatch.setattr(server.Handler, '_client_ip', lambda self: '10.0.0.9')
    h = server.Handler.__new__(server.Handler)
    tomt = {'nyeMeldinger': None, 'nyeVarsler': None}
    kall = []

    def hent(*a):
        kall.append(a)
        return {'nyeMeldinger': 1, 'nyeVarsler': 0}

    assert h._konto_via_ao3({'username': 'alias', 'password': 'x'}, hent, tomt) == {**tomt, 'needsLogin': True}
    assert kall == []
    data = {'username': ' a@example.org ', 'password': 'x'}
    for _ in range(server.AO3_KONTO_MAX_PER_WINDOW):
        assert h._konto_via_ao3(data, hent, tomt)['nyeMeldinger'] == 1
    assert kall[0] == ('a@example.org', 'x')
    assert h._konto_via_ao3(data, hent, tomt) == tomt


def test_innboks_viser_motparten_og_norsk_tid(ao3):
    assert ao3_konto.hent_innboks_ao3('a@example.org', 'x') == {'meldinger': [{
        'ulest': True, 'tittel': 'Funnet ditt', 'avsender': 'Ola', 'dato': '26.12.2026 00:30',
        'href': 'https://mobil.artsobservasjoner.no/conversations/5', 'samtaleId': 5}]}


def test_siste_melding_er_den_nyeste_uansett_rekkefolge(ao3):
    svar = ao3_konto.hent_siste_melding_ao3('a@example.org', 'x', 5)['melding']
    assert (svar['avsender'], svar['tekst'], svar['tidTekst']) == ('Ola', 'Nyest', '02.07.2026 12:00')
    assert not any(sti.endswith('/Read') for sti in ao3)


def test_varsler_faar_tekst_ogsaa_for_ukjent_type(ao3):
    rader = ao3_konto.hent_varsler_ao3('a@example.org', 'x')['meldinger']
    assert [(r['ulest'], r['tekst']) for r in rader] == [
        (False, 'la til bilde på et funn du er med på (kjøttmeis)'), (True, 'Nytt varsel: «Fint»')]
