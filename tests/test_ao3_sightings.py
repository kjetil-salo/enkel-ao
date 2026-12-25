"""«Tidligere sendt» via AO 3. Svarene er formet som ekte AO3-svar lest 25.12.2026."""
import json
import os
import sys

import httpx
import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(__file__)))

import server  # noqa: E402
from src import ao3_import, ao3_sightings  # noqa: E402
from src.ao_sightings import normalize_row  # noqa: E402

MEG = 17


def rad(nr, rapportor=MEG, **ekstra):
    return {
        'sightingId': nr, 'startDate': '2026-11-17T23:00:00Z', 'endDate': '2026-11-17T23:00:00Z',
        'startTime': '14:03', 'endTime': '14:03',
        'taxon': {'id': 3684, 'scientificName': {'name': 'Larus fuscus'},
                  'vernacularName': {'name': 'sildemåke'}, 'speciesGroupId': 8},
        'reporter': {'id': rapportor, 'name': 'Ola Test', 'reporterIsOrganization': False},
        'observers': [{'id': MEG, 'name': 'Test'}], 'validationStatusId': 30, 'hasImages': True,
        'site': {'id': 366249, 'name': 'Bispevika', 'presentationName': 'Bispevika, Oslo, Os'},
        **ekstra,
    }


@pytest.fixture
def ao3(monkeypatch):
    """Falsk AO 3. Bare innlogging, søk og enkeltfunn er lov; alt annet feiler testen."""
    tilstand = {'rader': [], 'sok': [], 'avvis': False, 'sokfeil': 0, 'detaljfeil': set(), 'nede': False}

    def svar(request):
        url = request.url.path
        if tilstand['nede']:
            return httpx.Response(503)
        if url == '/bff/login':
            return httpx.Response(200, text='<form method="post" action="https://login.artsobservasjoner.no/l">'
                                            '<input name="u" type="email"><input name="p" type="password"></form>')
        if request.url.host == 'login.artsobservasjoner.no':
            return httpx.Response(200) if tilstand['avvis'] else httpx.Response(302, headers={'Location': ao3_import.AO3 + '/x'})
        if url == '/x':
            return httpx.Response(200)
        if url == '/bff/user':
            return httpx.Response(200, json=[{'type': 'user_account_id', 'value': '4'},
                                             {'type': 'user_id', 'value': str(MEG)}])
        if url == '/core/SightingSearch/SearchAsList' and request.method == 'POST':
            krav = json.loads(request.content)
            tilstand['sok'].append(krav)
            side = krav['pagination']['pageNumber']
            if tilstand['sokfeil'] and side >= tilstand['sokfeil']:
                return httpx.Response(500)
            fra = (side - 1) * krav['pagination']['pageSize']
            return httpx.Response(200, json={'totalCount': len(tilstand['rader']),
                                             'sightings': tilstand['rader'][fra:fra + krav['pagination']['pageSize']]})
        assert request.method == 'GET' and url.startswith('/core/Sightings/'), f'uventet kall {request.method} {url}'
        nr = int(url.rsplit('/', 1)[-1])
        if nr in tilstand['detaljfeil']:
            return httpx.Response(500)
        return httpx.Response(200, json={'quantity': 3, 'activityId': 23, 'comment': 'På brygga',
                                         'privateComment': 'hemmelig'})

    ekte = httpx.Client
    monkeypatch.setattr(httpx, 'Client', lambda **kw: ekte(transport=httpx.MockTransport(svar), **kw))
    monkeypatch.setattr(ao3_sightings, '_aktivitetsnavn', lambda: {0: '', 23: 'Stasjonær'})
    return tilstand


def hent(**kw):
    return ao3_sightings.fetch_my_sightings_ao3('test@example.org', 'pw', **kw)


def test_samme_felter_som_ao2(ao3):
    ao3['rader'] = [rad(5)]
    svar = hent(days=7)
    funn = svar['sightings'][0]
    assert set(funn) == set(normalize_row({'SightingId': 5}))
    assert funn['date'] == '2026-11-18'  # UTC-midnatt er norsk dato dagen etter
    assert (funn['time'], funn['quantity'], funn['activity']) == ('14:03', '3', 'Stasjonær')
    assert (funn['taxonName'], funn['siteName'], funn['siteId']) == ('sildemåke', 'Bispevika', 366249)
    assert funn['url'] == 'https://mobil.artsobservasjoner.no/sighting/5'
    assert funn['isReporter'] is True and funn['hasImage'] is True and funn['canRemoveSelf'] is False
    assert 'hemmelig' not in json.dumps(svar)
    assert (svar['total'], svar['truncated'], svar['utenDetaljer']) == (1, False, 0)


def test_sok_er_avgrenset_til_egne_fugler_og_dager(ao3):
    hent(days=999)
    assert ao3['sok'][0]['searchParameters'] == {
        'speciesGroupId': 8, 'lastNumberOfDays': 60, 'myReports': True, 'myObservations': True}


def test_andres_funn_pattedyr_og_tidsrom(ao3):
    pattedyr = rad(2)
    pattedyr['taxon'] = {**pattedyr['taxon'], 'speciesGroupId': 11}
    ao3['rader'] = [rad(1, rapportor=99, startTime='09:00', endTime='10:30'), pattedyr,
                    rad(3, startTime=None, endTime=None), rad(4)]
    funn = hent()['sightings']
    assert [f['sightingId'] for f in funn] == [4, 1, 3]  # nyeste først
    assert (funn[1]['isReporter'], funn[1]['time'], funn[2]['time']) == (False, '09:00-10:30', '')


def test_blar_og_melder_fra_om_avkortet(ao3):
    ao3['rader'] = [rad(n) for n in range(1, 121)]
    svar = hent()
    assert len(svar['sightings']) == 120 and svar['truncated'] is False
    svar = hent(limit=60)
    assert len(svar['sightings']) == 60 and svar['truncated'] is True


def test_feil_pa_senere_side_beholder_det_som_kom(ao3):
    ao3['rader'] = [rad(n) for n in range(1, 81)]
    ao3['sokfeil'] = 2
    svar = hent()
    assert len(svar['sightings']) == 50 and svar['truncated'] is True and 'degradert' not in svar


def test_manglende_detaljer_velter_ikke_lista(ao3, monkeypatch):
    ao3['rader'] = [rad(1), rad(2), rad(3)]
    ao3['detaljfeil'] = {2}
    monkeypatch.setattr(ao3_sightings, '_MAKS_DETALJER', 2)
    svar = hent()
    assert [f['quantity'] for f in svar['sightings']] == ['3', '', '']
    assert svar['utenDetaljer'] == 2


def test_skiller_avvist_nede_og_tomt(ao3):
    assert hent() == {'sightings': [], 'total': 0, 'truncated': False, 'utenDetaljer': 0, 'via': 'ao3'}
    ao3['sokfeil'] = 1
    assert hent()['degradert'] is True
    ao3['nede'] = True
    svar = hent()
    assert svar['degradert'] is True and 'needsLogin' not in svar
    ao3['nede'] = False
    ao3['avvis'] = True
    svar = hent()
    assert svar['needsLogin'] is True and 'degradert' not in svar


class _Handler:
    _egne_funn_via_ao3 = server.Handler._egne_funn_via_ao3

    def _client_ip(self):
        return '192.0.2.77'


def test_endepunktet_krever_epost_og_har_kvote(monkeypatch):
    kall = []
    monkeypatch.setattr(server, 'fetch_my_sightings_ao3',
                        lambda e, p, days: kall.append((e, p, days)) or {'sightings': [], 'total': 0, 'truncated': False})
    monkeypatch.setattr(server, '_ao3_funn_hits', {})
    h = _Handler()
    for daarlig in ({}, {'username': 'alias', 'password': 'x'}, {'username': 'a@b.no'}, {'username': 1, 'password': 2}):
        assert h._egne_funn_via_ao3(daarlig)['needsLogin'] is True
    assert kall == []
    ok = {'username': ' a@b.no ', 'password': 'x', 'days': 'tull'}
    for _ in range(server.AO3_FUNN_MAX_PER_WINDOW):
        assert 'degradert' not in h._egne_funn_via_ao3(ok)
    assert kall[0] == ('a@b.no', 'x', 14)
    assert h._egne_funn_via_ao3(ok)['degradert'] is True
    assert len(kall) == server.AO3_FUNN_MAX_PER_WINDOW
