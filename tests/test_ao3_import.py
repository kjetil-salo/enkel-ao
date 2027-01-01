import json
import os
import sys

import httpx
import pytest

REPO_ROOT = os.path.dirname(os.path.dirname(__file__))
sys.path.insert(0, REPO_ROOT)

from src import ao3_import


@pytest.mark.parametrize('utfall', ['publisert', 'feil_sted', 'avbrutt', 'uten_kvittering',
                                    'ugyldig_bilde', 'mangler_observatør', 'mangler_bruker_id'])
def test_ao3_publiserer_bare_verifiserte_utkast(monkeypatch, utfall):
    opprettet = []
    publisert = []

    def svar(request):
        url = request.url.path
        if url == '/bff/login':
            return httpx.Response(302, headers={'Location': ao3_import.AO3_LOGIN + '/Account/Login'})
        if url == '/Account/Login' and request.method == 'GET':
            return httpx.Response(200, text='<form method="post"><input name="username" type="email">'
                                            '<input name="password" type="password"></form>')
        if url == '/Account/Login' and request.method == 'POST':
            assert request.url.host == 'login.artsobservasjoner.no'
            return httpx.Response(303, headers={'Location': ao3_import.AO3 + '/contribute/submit-sightings'})
        if url == '/contribute/submit-sightings':
            return httpx.Response(200)
        if url == '/bff/user':
            krav = [{'type': 'user_account_id', 'value': '4'}]
            if utfall != 'mangler_bruker_id':
                krav.append({'type': 'user_id', 'value': '17'})
            return httpx.Response(200, json=krav)
        if url == '/core/Sightings':
            if opprettet and utfall == 'avbrutt':
                raise httpx.ReadTimeout('Avbrutt', request=request)
            felt = json.loads(request.content)
            assert felt['startDate'] == '2026-11-13T23:00:00.000Z'
            assert felt['activityId'] == 23
            assert felt['observerIds'] == [17]
            assert 'stageId' not in felt and 'genderId' not in felt
            opprettet.append(felt)
            return httpx.Response(201, json={'id': 100 + len(opprettet)})
        if url == '/core/Sightings/Publish':
            publisert.extend(json.loads(request.content))
            return httpx.Response(200)
        nr = int(url.rsplit('/', 1)[-1])
        return httpx.Response(200, json={
            'id': nr,
            'site': {'id': 349566 if utfall != 'feil_sted' else 2},
            'taxon': {'id': 4372},
            'quantity': 1,
            'observers': [] if utfall == 'mangler_observatør' else [{'id': 17}],
            'sightingStateType': 'Published' if nr in publisert and utfall != 'uten_kvittering' else 'Unpublished',
        })

    opprinnelig_klient = httpx.Client
    monkeypatch.setattr(ao3_import.httpx, 'Client',
                        lambda **kwargs: opprinnelig_klient(transport=httpx.MockTransport(svar), **kwargs))
    monkeypatch.setattr(ao3_import, '_ao3_art', lambda _: {'vernacularName': {'name': 'kjøttmeis'}, 'speciesGroupId': 8})
    monkeypatch.setattr(ao3_import, '_verdilister', lambda: ({'stasjonær': 23}, {'': 0}, {'': 0}))
    funn = {'species': {'taxonId': 4372, 'taxonName': 'Kjøttmeis'}, 'activity': 'Stasjonær',
            'placeId': 349566, 'count': 1, 'timestamp': '2026-11-14T08:00:00',
            'coObservers': [''] * 10}
    if utfall == 'ugyldig_bilde':
        funn['photo'] = 'https://eksempel.no/bilde.jpg'
    resultat = ao3_import.send_via_ao3('test@example.org', 'testpassord', [funn, dict(funn)])

    if utfall == 'publisert':
        assert resultat == {'success': True, 'published': True, 'count': 2, 'via': 'ao3'}
        assert publisert == [101, 102]
    elif utfall in ('ugyldig_bilde', 'mangler_bruker_id'):
        assert resultat['code'] == 'ao3_manual'
        assert opprettet == publisert == []
    else:
        assert resultat['code'] == 'ao3_unconfirmed'
        assert publisert == ([101, 102] if utfall == 'uten_kvittering' else [])


def test_prepare_avviser_ukjent_antall_i_stedet_for_a_krasje(monkeypatch):
    # count=None (ukjent antall, se docs/ukjent-antall-og-uoppgitt-aktivitet.md)
    # skal gi den uttrykte _KanIkkeSende-grenen for antall<1, ALDRI en ufanget
    # TypeError fra int(None) — regresjonsvern for ao3_import.py sin _prepare().
    monkeypatch.setattr(ao3_import, '_ao3_art', lambda _: {'vernacularName': {'name': 'kjøttmeis'}, 'speciesGroupId': 8})
    monkeypatch.setattr(ao3_import, '_verdilister', lambda: ({'stasjonær': 23}, {'': 0}, {'': 0}))
    funn = {'species': {'taxonId': 4372, 'taxonName': 'Kjøttmeis'}, 'activity': '',
            'placeId': 349566, 'count': None, 'timestamp': '2026-11-14T08:00:00'}

    with pytest.raises(ao3_import._KanIkkeSende, match='antall'):
        ao3_import._prepare(funn)


def test_prepare_tillater_tom_aktivitet(monkeypatch):
    # Et tomt aktivitetsfelt («Ikke oppgitt») skal ikke sette activityId i det
    # hele tatt — ikke kaste på et manglende oppslag i aktivitetslista.
    monkeypatch.setattr(ao3_import, '_ao3_art', lambda _: {'vernacularName': {'name': 'kjøttmeis'}, 'speciesGroupId': 8})
    monkeypatch.setattr(ao3_import, '_verdilister', lambda: ({'stasjonær': 23}, {'': 0}, {'': 0}))
    funn = {'species': {'taxonId': 4372, 'taxonName': 'Kjøttmeis'}, 'activity': '',
            'placeId': 349566, 'count': 1, 'timestamp': '2026-11-14T08:00:00'}

    felter = ao3_import._prepare(funn)
    assert 'activityId' not in felter


def test_private_ao3_lokaliteter_hentes_paginert_fra_innlogget_konto():
    def svar(request):
        assert request.url.path == '/core/Sites/ByUser'
        side = int(request.url.params['pageNumber'])
        return httpx.Response(200, json={'totalPages': 2, 'data': [
            {'id': side, 'name': f'Min lokalitet {side}', 'latitude': 60.0, 'longitude': 5.0,
             'isPrivate': True, 'accuracy': 25, 'municipalityName': 'Bergen'},
            {'id': 10, 'name': 'Offentlig lokalitet', 'isPrivate': False},
        ]})

    with httpx.Client(transport=httpx.MockTransport(svar)) as klient:
        assert ao3_import._private_lokaliteter(klient) == [
            {'id': side, 'name': f'Min lokalitet {side}', 'lat': 60.0, 'lon': 5.0,
             'acc': 25, 'municipality': 'Bergen'}
            for side in (1, 2)
        ]


def _mock_ao3(monkeypatch, prosjekter=None, bildesvar=200, krav=(), konto=None, skjuling_feiler=False):
    """AO3 med innlogging, aliasoppslag og bilder. Gir (rekkefølge av skrivekall, opprettede utkast)."""
    kall, utkast = [], {}
    brukere = {'vegard': 17, 'ola': 71, 'kari': 72}

    def svar(request):
        url = request.url.path
        if url == '/core/Users/ByUserAlias':
            alias = request.url.params['userAlias']
            if alias not in brukere:
                return httpx.Response(400, json={'title': 'Bad Request'})
            return httpx.Response(200, json={'id': brukere[alias], 'name': 'Navn', 'userAlias': alias})
        if url == '/core/Sightings':
            funn_id = 101 + len(utkast)
            utkast[funn_id] = {**json.loads(request.content), 'publisert': False}
            kall.append(('opprett', funn_id))
            return httpx.Response(201, json={'id': funn_id})
        if url == '/core/MediaFiles/UploadImages':
            kall.append(('bilde', int(request.url.params['sightingId']), request.content))
            return httpx.Response(bildesvar, json=[])
        if url.startswith('/core/MediaFiles/BySightingId/'):
            return httpx.Response(200, json=[{'sightingId': int(url.rsplit('/', 1)[-1])}])
        if url == '/core/Sightings/Publish':
            ider = json.loads(request.content)
            kall.append(('publiser', ider))
            for i in ider:
                utkast[i]['publisert'] = True
            return httpx.Response(200)
        u = utkast[int(url.rsplit('/', 1)[-1])]
        return httpx.Response(200, json={
            'id': int(url.rsplit('/', 1)[-1]), 'site': {'id': u['siteId']}, 'taxon': {'id': u['taxonId']},
            'quantity': u['quantity'], 'observers': [{'id': i} for i in (konto or u['observerIds'])],
            'projects': [{'id': i} for i in (u.get('projectIds', []) if prosjekter is None else prosjekter)],
            'hiddenByProvider': None if skjuling_feiler else u.get('hiddenByProvider'),
            'sightingStateType': 'Published' if u['publisert'] else 'Submitted'})

    klient = httpx.Client
    ao3_import._observator_id.cache_clear()
    monkeypatch.setattr(ao3_import.httpx, 'Client', lambda **kw: klient(transport=httpx.MockTransport(svar), **kw))
    monkeypatch.setattr(ao3_import.httpx, 'get', lambda url, **kw: klient(
        transport=httpx.MockTransport(svar)).get(url, params=kw.get('params')))
    monkeypatch.setattr(ao3_import, '_logg_inn', lambda *_: {'user_account_id': '4', 'user_id': '17', **dict(krav)})
    monkeypatch.setattr(ao3_import, '_ao3_art', lambda _: {'vernacularName': {'name': 'kjøttmeis'}, 'speciesGroupId': 8})
    monkeypatch.setattr(ao3_import, '_verdilister', lambda: ({}, {}, {}))
    return kall, utkast


def _funn(**felt):
    return {'species': {'taxonId': 4372, 'taxonName': 'Kjøttmeis'}, 'activity': '', 'placeId': 349566,
            'count': 1, 'timestamp': '2026-11-14T08:00:00', **felt}


def test_medobservatorer_slaas_opp_paa_alias(monkeypatch):
    kall, utkast = _mock_ao3(monkeypatch)
    # Rapportøren selv og dubletter skal ikke gi samme observatør to ganger.
    medobs = [{'name': 'Ola N', 'alias': 'ola'}, {'name': 'Meg', 'alias': 'vegard'},
              {'name': 'Kari', 'alias': 'kari'}, {'name': 'Ola N', 'alias': 'ola'}, '']
    assert ao3_import.send_via_ao3('a@example.org', 'x', [_funn(coObservers=medobs)])['success']
    assert utkast[101]['observerIds'] == [17, 71, 72]


@pytest.mark.parametrize('person,navn', [('Ola Nordmann', 'Ola Nordmann'), ({'name': 'Per', 'alias': ''}, 'Per'),
                                         ({'name': 'Per', 'alias': 'finnes-ikke'}, 'Per')])
def test_ukjent_medobservator_stopper_for_noe_er_opprettet(monkeypatch, person, navn):
    kall, _ = _mock_ao3(monkeypatch)
    resultat = ao3_import.send_via_ao3('a@example.org', 'x', [_funn(), _funn(coObservers=[person])])
    assert resultat == {'success': False, 'code': 'ao3_manual', 'ukjentMedobservator': navn}
    assert kall == []


def test_manglende_medobservator_i_utkastet_stopper_publisering(monkeypatch):
    kall, _ = _mock_ao3(monkeypatch, konto=[17])
    resultat = ao3_import.send_via_ao3('a@example.org', 'x', [_funn(coObservers=[{'name': 'Ola', 'alias': 'ola'}])])
    assert resultat['code'] == 'ao3_unconfirmed'
    assert [k[0] for k in kall] == ['opprett']


def test_bilde_lastes_opp_paa_riktig_utkast_for_publisering(monkeypatch):
    kall, _ = _mock_ao3(monkeypatch, krav={'media_license_id': '10'}.items())
    resultat = ao3_import.send_via_ao3('a@example.org', 'x',
                                      [_funn(), _funn(photo='data:image/jpeg;base64,YWJj')])
    assert resultat == {'success': True, 'published': True, 'count': 2, 'via': 'ao3'}
    assert [k[:2] for k in kall] == [('opprett', 101), ('opprett', 102), ('bilde', 102), ('publiser', [101, 102])]
    assert b'abc' in kall[2][2] and b'CC_BY_4' in kall[2][2]


def test_bilde_som_feiler_stopper_ikke_funnet(monkeypatch):
    kall, _ = _mock_ao3(monkeypatch, bildesvar=500)
    resultat = ao3_import.send_via_ao3('a@example.org', 'x', [_funn(photo='data:image/jpeg;base64,YWJj')])
    assert resultat['success'] and resultat['imagesFailed'] == ['Kjøttmeis']
    assert kall[-1] == ('publiser', [101])


def test_bildeliste_faar_plass_i_ao3_sendingen():
    import server
    assert server._max_body_bytes('/api/ao3-import') == server._max_body_bytes('/api/ao-import')


def test_prosjekt_folger_funnet(monkeypatch):
    _, utkast = _mock_ao3(monkeypatch)
    liste = [_funn(project={'id': '4045', 'name': 'Test'}), _funn()]
    assert ao3_import.send_via_ao3('a@example.org', 'x', liste)['success']
    assert utkast[101]['projectIds'] == [4045] and 'projectIds' not in utkast[102]


def test_prosjekt_som_ikke_ble_knyttet_stopper_publisering(monkeypatch):
    kall, _ = _mock_ao3(monkeypatch, prosjekter=[])
    svar = ao3_import.send_via_ao3('a@example.org', 'x', [_funn(project={'id': '4045', 'name': 'Test'})])
    assert svar['code'] == 'ao3_unconfirmed'
    assert [k[0] for k in kall] == ['opprett']


def test_skjult_til_begge_merknader_og_interessant_sendes_direkte(monkeypatch):
    kall, utkast = _mock_ao3(monkeypatch)
    svar = ao3_import.send_via_ao3('a@example.org', 'x', [
        _funn(hideUntil='2027-01-25', comment='Åpen', privateComment='Hemmelig', interesting=True), _funn()])
    assert svar['success'] is True and svar['merkeUtelatt'] == ['Kjøttmeis']
    assert utkast[101]['hiddenByProvider'] == '2027-01-24T23:00:00.000Z'  # norsk midnatt
    assert (utkast[101]['comment'], utkast[101]['privateComment']) == ('Åpen', 'Hemmelig')
    assert 'hiddenByProvider' not in utkast[102]


def test_funn_som_ikke_ble_skjult_publiseres_aldri(monkeypatch):
    kall, _ = _mock_ao3(monkeypatch, skjuling_feiler=True)
    svar = ao3_import.send_via_ao3('a@example.org', 'x', [_funn(hideUntil='2027-01-25')])
    assert svar == {'success': False, 'code': 'ao3_unconfirmed'}
    assert [k[0] for k in kall] == ['opprett']


@pytest.mark.parametrize('merke', ['notSpontaneous'])
def test_merker_som_bare_finnes_i_importen_stopper_for_noe_er_opprettet(monkeypatch, merke):
    kall, _ = _mock_ao3(monkeypatch)
    assert ao3_import.send_via_ao3('a@example.org', 'x', [_funn(**{merke: True})])['code'] == 'ao3_manual'
    assert kall == []


@pytest.mark.parametrize('medobs,ventet', [([], []), ([{'name': 'Ola N', 'alias': 'ola'}], [71])])
def test_andrehaands_sendes_uten_rapportoren_som_observator(monkeypatch, medobs, ventet):
    _, utkast = _mock_ao3(monkeypatch)
    resultat = ao3_import.send_via_ao3('a@example.org', 'x', [_funn(secondhand=True, coObservers=medobs), _funn()])
    assert resultat['success']
    assert [utkast[i]['observerIds'] for i in (101, 102)] == [ventet, [17]]


def test_andrehaands_publiseres_ikke_naar_ao3_setter_inn_rapportoren(monkeypatch):
    kall, _ = _mock_ao3(monkeypatch, konto=[17])
    resultat = ao3_import.send_via_ao3('a@example.org', 'x', [_funn(secondhand=True)])
    assert resultat['code'] == 'ao3_unconfirmed'
    assert [k[0] for k in kall] == ['opprett']
