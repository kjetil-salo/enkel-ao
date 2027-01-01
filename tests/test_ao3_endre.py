"""Endring, sletting og bilde på sendte funn via AO 3. Bare mock, ingen nettverkskall."""
import copy
import json

import httpx
import pytest

import server
from src import ao3_endre, ao3_import, ao3_konto

EPOST = ('a@example.org', 'x')
GRUPPE = {'date': '2026-11-18', 'siteId': 9}
FUNN = {
    'id': 101, 'sightingStateType': 'Published', 'notEditable': False,
    'taxon': {'id': 4397}, 'site': {'id': 9, 'name': 'Teststed'}, 'reporter': {'id': 17},
    'observers': [{'id': 17, 'userAlias': 'meg', 'name': 'Meg'}, {'id': 71, 'userAlias': 'ola', 'name': 'Ola N'}],
    'discoverers': [{'id': 71}], 'projects': [{'id': 4045}], 'determiner': {'id': 5}, 'confirmator': None,
    'collector': None, 'quantity': 2, 'unitId': 3, 'stageId': 1, 'genderId': 1, 'activityId': 23,
    'determinationMethodId': 0, 'discoveryMethodId': None, 'length': None, 'weight': 12, 'minDepth': None,
    'maxDepth': None, 'minHeight': None, 'maxHeight': None, 'comment': 'Åpen', 'privateComment': 'Hemmelig',
    'notPresent': False, 'notRecovered': False, 'unsureDetermination': True,
    'hiddenByProvider': '2027-01-24T23:00:00Z', 'determinationYear': 2026, 'confirmationYear': None,
    'determinerText': None, 'confirmatorText': None, 'publicCollectionOrganizationId': None, 'collectionLabel': '',
    'startDate': '2026-11-17T23:00:00Z', 'endDate': '2026-11-17T23:00:00Z', 'startTime': '09:00', 'endTime': '09:30',
}


@pytest.fixture
def ao3(monkeypatch):
    class Ao3:
        funn, kall, bilder, feil, innlogginger, avpubliser = copy.deepcopy(FUNN), [], 0, {}, 0, False

    a = Ao3()

    def handler(request):
        sti, metode = request.url.path, request.method
        if metode != 'GET':
            a.kall.append((metode, sti))
        if (metode, sti) in a.feil:
            svar = a.feil[metode, sti]
            svar = svar.pop(0) if isinstance(svar, list) else svar
            if isinstance(svar, Exception):
                raise svar
            if svar:
                return httpx.Response(svar)
        if sti == '/bff/user':
            return httpx.Response(200, json=[{'type': 'media_license_id', 'value': '20'}])
        if sti == '/core/Sightings/Publish':
            a.funn['sightingStateType'] = 'Published'
            return httpx.Response(200)
        if sti == '/core/MediaFiles/UploadImages':
            a.bildekall = request.content
            a.bilder += 1
            return httpx.Response(200, json=[])
        if sti.startswith('/core/MediaFiles/'):
            return httpx.Response(200, json=[{'sightingId': 101}] * a.bilder)
        if a.funn is None:
            return httpx.Response(404)
        if metode == 'DELETE':
            a.funn = None
            return httpx.Response(204)
        if metode == 'PUT':
            # Som ekte AO 3: hele funnet erstattes, og det som mangler, tømmes.
            ny = a.sendt = json.loads(request.content)
            if not isinstance(ny['determinationMethodId'], int):
                return httpx.Response(400)
            for felt in ao3_endre._FELT:
                a.funn[felt] = ny.get(felt)
            a.funn.update(taxon={'id': ny['taxonId']}, site={'id': ny['siteId'], 'name': 'Teststed'},
                          projects=[{'id': i} for i in ny.get('projectIds', [])],
                          observers=[{'id': i, 'userAlias': str(i), 'name': str(i)} for i in ny['observerIds']],
                          discoverers=[{'id': i} for i in ny['discovererIds']],
                          determiner={'id': ny['determinerId']} if ny.get('determinerId') else None)
            if a.avpubliser:
                a.funn['sightingStateType'] = 'Submitted'
        return httpx.Response(200, json=a.funn)

    def logg_inn(*_):
        a.innlogginger += 1
        return {'user_id': '17'}

    klient = httpx.Client
    monkeypatch.setattr(ao3_konto, '_okter', {})
    monkeypatch.setattr(ao3_konto.httpx, 'Client', lambda **kw: klient(transport=httpx.MockTransport(handler), **kw))
    monkeypatch.setattr(ao3_konto, '_logg_inn', logg_inn)
    monkeypatch.setattr(ao3_endre, '_navnelister', lambda: (
        {22: 'Rastende', 23: 'Stasjonær'}, {1: 'Adult', 2: '1K+'}, {1: 'Hann', 2: 'Hunn'}))
    def slaa_opp(alias):
        if alias not in ('meg', 'ola', 'kari'):
            raise ao3_import._UkjentMedobservator(alias)
        return {'meg': 17, 'ola': 71, 'kari': 72}[alias]
    monkeypatch.setattr(ao3_endre, '_observator_id', slaa_opp)
    return a


def test_detaljer_har_samme_form_som_ao2_og_later_ukjente_merker_vaere_ukjent(ao3):
    svar = ao3_endre.hent_detaljer_ao3(*EPOST, 101)
    assert svar['funn'] == {
        'taxon_id': '4397', 'dato': '18.11.2026', 'iso_date': '2026-11-18', 'site_id': '9', 'site_name': 'Teststed',
        'activity_navn': 'Stasjonær', 'age_navn': 'Adult', 'gender_navn': 'Hann', 'comment': 'Åpen', 'quantity': 2,
        'flagg': {'uncertain': True, 'notSpontaneous': None, 'interesting': None}}
    assert svar['coobservers'] == [{'alias': 'ola', 'name': 'Ola N'}]
    assert ao3.kall == []


def test_endring_av_ett_felt_beholder_alt_annet(ao3):
    svar = ao3_endre.lagre_endring_ao3(*EPOST, 101, {'quantity': '5'}, GRUPPE)
    assert svar == {'ok': True, 'bekreftet': True, 'avvik': [], 'ao': {'Quantity': '5', 'ActivityName': 'Stasjonær'}}
    ventet = {**FUNN, 'quantity': 5}
    assert {k: ao3.funn[k] for k in ao3_endre._FELT} == {k: ventet[k] for k in ao3_endre._FELT}
    assert ao3.sendt['projectIds'] == [4045] and ao3.sendt['determinerId'] == 5
    assert ao3.sendt['observerIds'] == [17, 71] and ao3.sendt['discovererIds'] == [71]
    assert ao3.kall == [('PUT', '/core/Sightings/101/')]


def test_alle_endringene_fra_dialogen(ao3):
    svar = ao3_endre.lagre_endring_ao3(*EPOST, 101, {
        'taxon_id': '4372', 'activity_id': '999', 'activity_navn': 'rastende', 'age_navn': '', 'gender_navn': 'Hunn',
        'comment': 'Ny', 'time_from': '10:00', 'time_to': '11:00', 'flagg': {'uncertain': False}})
    assert svar['bekreftet'] is True
    s = ao3.sendt
    assert (s['taxonId'], s['activityId'], s['stageId'], s['genderId'], s['comment'], s['startTime'], s['endTime'],
            s['unsureDetermination'], s['privateComment']) == (4372, 22, None, 2, 'Ny', '10:00', '11:00', False, 'Hemmelig')


@pytest.mark.parametrize('modus,aliaser,ventet', [
    ('add', ['kari', 'ola'], [17, 71, 72]), ('remove', ['ola'], [17]),
    ('replace', ['kari'], [17, 72]), ('replace', [], [17]), ('remove', ['meg', 'ola'], [17])])
def test_medobservatorer_og_rapportoren_staar_alltid_igjen(ao3, modus, aliaser, ventet):
    assert ao3_endre.lagre_endring_ao3(*EPOST, 101, {'coobservers': {'mode': modus, 'aliases': aliaser}})['bekreftet']
    assert ao3.sendt['observerIds'] == ventet


@pytest.mark.parametrize('modus,aliaser,ventet', [
    ('add', ['kari'], [71, 72]), ('remove', ['ola'], []), ('replace', ['kari'], [72])])
def test_rapportoren_settes_ikke_inn_paa_andrehaandsopplysning(ao3, modus, aliaser, ventet):
    ao3.funn['observerIds'] = [71]
    ao3.funn['observers'] = [o for o in ao3.funn['observers'] if o['id'] == 71]
    assert ao3_endre.lagre_endring_ao3(*EPOST, 101, {'coobservers': {'mode': modus, 'aliases': aliaser}})['bekreftet']
    assert ao3.sendt['observerIds'] == ventet


@pytest.mark.parametrize('endringer,tekst', [
    ({'coobservers': {'mode': 'add', 'aliases': ['fremmed']}}, 'fremmed'),
    ({'activity_navn': 'Finnes ikke'}, 'Finnes ikke'), ({'quantity': '0'}, 'minst 1'), ({'quantity': 'to'}, 'Ugyldig'),
    ({'flagg': {'interesting': True}}, 'merket'), ({'time_from': '12:00', 'time_to': '11:00'}, 'Til-tid')])
def test_ugyldig_endring_stopper_for_noe_er_sendt(ao3, endringer, tekst):
    svar = ao3_endre.lagre_endring_ao3(*EPOST, 101, endringer)
    assert svar['ok'] is False and tekst in svar['error'] and ao3.kall == []


def test_andres_flyttet_og_laast_funn_roeres_ikke(ao3):
    flyttet = {'date': '2026-11-19', 'siteId': 9}
    assert 'sted og dato' in ao3_endre.lagre_endring_ao3(*EPOST, 101, {'quantity': '3'}, flyttet)['error']
    assert 'sted og dato' in ao3_endre.slett_funn_ao3(*EPOST, 101, flyttet)['error']
    ao3.funn['notEditable'] = True
    assert 'tillater ikke' in ao3_endre.lagre_endring_ao3(*EPOST, 101, {'quantity': '3'})['error']
    ao3.funn['reporter'] = {'id': 71}
    for kall in (lambda: ao3_endre.lagre_endring_ao3(*EPOST, 101, {'quantity': '3'}),
                 lambda: ao3_endre.slett_funn_ao3(*EPOST, 101), lambda: ao3_endre.hent_detaljer_ao3(*EPOST, 101),
                 lambda: ao3_endre.medobservatorer_klar_ao3(*EPOST, 101)):
        assert 'rapportøren' in kall()['error']
    assert ao3.kall == []


def test_manglende_felt_i_svaret_stopper_for_noe_er_sendt(ao3):
    """Sendte vi funnet uten feltet, ville AO 3 tømt det."""
    del ao3.funn['privateComment']
    assert ao3_endre.lagre_endring_ao3(*EPOST, 101, {'quantity': '3'})['ok'] is False
    assert ao3.kall == []


def test_funn_som_avpubliseres_av_endringen_publiseres_igjen(ao3):
    ao3.avpubliser = True
    assert ao3_endre.lagre_endring_ao3(*EPOST, 101, {'quantity': '3'})['bekreftet'] is True
    assert ao3.kall[-1] == ('PUT', '/core/Sightings/Publish') and ao3.funn['sightingStateType'] == 'Published'
    ao3.feil = {('PUT', '/core/Sightings/Publish'): 500}
    svar = ao3_endre.lagre_endring_ao3(*EPOST, 101, {'quantity': '4'})
    assert svar['uncertain'] and 'upubliserte funn' in svar['error']


@pytest.mark.parametrize('feil,usikker', [(400, False), (500, True), (httpx.ReadTimeout('x'), True)])
def test_avvist_og_uavklart_skilles(ao3, feil, usikker):
    ao3.feil = {('PUT', '/core/Sightings/101/'): feil, ('DELETE', '/core/Sightings/101'): feil,
                ('POST', '/core/MediaFiles/UploadImages'): feil}
    svar = ao3_endre.lagre_endring_ao3(*EPOST, 101, {'quantity': '3'})
    assert svar['ok'] is False and bool(svar.get('uncertain')) is usikker
    svar = ao3_endre.slett_funn_ao3(*EPOST, 101)
    assert svar['ok'] is False and bool(svar.get('uncertain')) is usikker
    assert ao3_endre.legg_til_bilde_ao3(*EPOST, 101, 'data:image/jpeg;base64,YWJj')['ok'] is False
    assert len(ao3.kall) == 3, 'et avvist eller uavklart kall skal aldri gjentas'


def test_dod_okt_gir_ny_innlogging_og_ett_nytt_forsok(ao3):
    ao3_endre.hent_detaljer_ao3(*EPOST, 101)
    ao3.feil = {('PUT', '/core/Sightings/101/'): [403, None]}
    assert ao3_endre.lagre_endring_ao3(*EPOST, 101, {'quantity': '3'})['bekreftet'] is True
    assert ao3.innlogginger == 2


def test_sletting_bekreftes_med_404(ao3):
    assert ao3_endre.slett_funn_ao3(*EPOST, 101, GRUPPE) == {'ok': True, 'verified': True}
    assert ao3_endre.slett_funn_ao3(*EPOST, 101)['alreadyDeleted'] is True
    assert ao3.kall == [('DELETE', '/core/Sightings/101')]


def test_bilde_kan_legges_paa_av_medobservator_med_egen_lisens(ao3):
    ao3.funn['reporter'] = {'id': 71}
    svar = ao3_endre.legg_til_bilde_ao3(*EPOST, 101, 'data:image/jpeg;base64,YWJj')
    assert svar == {'ok': True, 'verified': True, 'imageCount': 1} and b'CC_BY_SA_4' in ao3.bildekall
    ao3.bilder = 10
    assert '10 bilder' in ao3_endre.legg_til_bilde_ao3(*EPOST, 101, 'data:image/jpeg;base64,YWJj')['error']
    ao3.bilder, ao3.funn['observers'] = 0, []
    assert 'med på funnet' in ao3_endre.legg_til_bilde_ao3(*EPOST, 101, 'data:image/jpeg;base64,YWJj')['error']
    assert len(ao3.kall) == 1


@pytest.mark.parametrize('ident', [None, True, 0, '1/../2', 'x'])
def test_ugyldig_funn_id_naar_aldri_ao3(ao3, ident):
    assert ao3_endre.slett_funn_ao3(*EPOST, ident) == {'ok': False, 'error': 'Ugyldig funn-ID.'}
    assert ao3.innlogginger == 0


def test_serveren_velger_ao3_og_beholder_ao2_som_standard(monkeypatch):
    svar, brukt = [], []
    h = server.Handler.__new__(server.Handler)
    h._send_json = lambda data, status=200: svar.append(data)
    h._client_ip = lambda: '192.0.2.9'
    monkeypatch.setattr(server, '_ao3_endre_hits', {})
    for navn in ('hent_detaljer_ao3', 'lagre_endring_ao3', 'slett_funn_ao3', 'medobservatorer_klar_ao3', 'legg_til_bilde_ao3'):
        monkeypatch.setattr(server, navn, lambda *a, _n=navn: brukt.append((_n, *a)) or {'ok': False, 'error': _n})
    grunn = {'mode': 'ao3', 'username': ' a@example.org ', 'password': 'x', 'sightingId': 101}
    handlere = (h._handle_ao_sighting_details_post, h._handle_ao_sighting_save_post, h._handle_ao_delete_sighting_post,
                h._handle_ao_coobserver_setup_post, h._handle_ao_upload_image_post)
    h._read_json_body = lambda: {**grunn, 'endringer': {'quantity': '3', 'comment': None}, 'expectedGroup': GRUPPE, 'photo': 'p'}
    for handler in handlere:
        handler()
    felles = ('a@example.org', 'x', 101)
    assert brukt == [('hent_detaljer_ao3', *felles), ('lagre_endring_ao3', *felles, {'quantity': '3'}, GRUPPE),
                     ('slett_funn_ao3', *felles, GRUPPE), ('medobservatorer_klar_ao3', *felles, GRUPPE),
                     ('legg_til_bilde_ao3', *felles, 'p')]
    h._read_json_body = lambda: {**grunn, 'username': 'alias', 'photo': 'p'}
    for handler in handlere:
        handler()
        assert svar[-1]['needsLogin'] is True
    assert len(brukt) == 5
    monkeypatch.setattr(server, 'AO3_ENDRE_MAX_PER_WINDOW', 0)
    h._read_json_body = lambda: grunn
    h._handle_ao_delete_sighting_post()
    assert 'For mange' in svar[-1]['error'] and len(brukt) == 5
