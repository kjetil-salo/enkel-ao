"""Pattedyr (MVP): CSV-format, rensing av funn, artsgruppe i importen og rutene.

Se docs/pattedyr-mvp.md. Det viktigste her er at fugleflyten er uendret: alt nytt
er en valgfri parameter med fugl ('8') som standard.
"""
import io
import json
from unittest.mock import Mock
from urllib.parse import parse_qs, urlparse

from src.ao_import import observations_to_csv
from src.ao_import_httpx import post_with_curl
from src.pattedyr import pattedyr_csv, pattedyr_obs


def _funn(**ekstra):
    f = {'species': {'taxonId': 205990, 'taxonName': 'Rådyr'}, 'placeId': 3654379,
         'placeName': 'Testpunkt', 'timestamp': '2026-12-01T09:15:00', 'count': 2}
    f.update(ekstra)
    return f


# --- CSV ---------------------------------------------------------------------

def test_pattedyr_csv_har_enhet_og_metode_og_ikke_superlokalitet():
    linjer = pattedyr_csv([_funn(unit='Individer', activity='Hvilende',
                                 discoveryMethod='Viltkamera')]).split('\r\n')
    hode, rad = linjer[0].split('\t'), linjer[1].split('\t')
    assert 'Superlokalitet' not in hode
    assert hode[8:15] == ['Til klokkeslett', 'Antall', 'Enhet', 'Alder', 'Kjønn', 'Aktivitet', 'Metode']
    verdi = dict(zip(hode, rad))
    assert verdi['Antall'] == '2'
    assert verdi['Enhet'] == 'Individer'
    assert verdi['Aktivitet'] == 'Hvilende'
    assert verdi['Metode'] == 'Viltkamera'
    assert verdi['Lokalitetsnavn'] == '3654379'
    assert len(hode) == len(rad) == len(observations_to_csv([]).split('\t')) + 1


def test_pattedyr_csv_beholder_importmarkor_i_privat_kommentar():
    rad = pattedyr_csv([_funn(_importMarker='#imp-abcd')]).split('\r\n')[1].split('\t')
    assert '#imp-abcd' in rad


def test_fugle_csv_er_uendret():
    hode = observations_to_csv([]).split('\t')
    assert hode[2] == 'Superlokalitet'
    assert 'Enhet' not in hode and 'Metode' not in hode


# --- rensing av funn ----------------------------------------------------------

def test_pattedyr_obs_slipper_bare_kjente_felt_gjennom():
    renset = pattedyr_obs(_funn(photo='data:image/jpeg;base64,xx', project={'id': '1'},
                                coObservers=['x'], comment='  fint  ', id='p-1'))
    assert set(renset) == {'species', 'placeId', 'timestamp', 'count', 'comment'}
    assert renset['comment'] == 'fint'


def test_pattedyr_obs_krever_lokalitets_id_art_og_tid():
    assert pattedyr_obs(_funn(placeId=None)) is None
    assert pattedyr_obs(_funn(placeId='Myra')) is None
    assert pattedyr_obs(_funn(species={'taxonName': ''})) is None
    assert pattedyr_obs(_funn(timestamp='')) is None
    assert pattedyr_obs(_funn(count=0)) is None


def test_pattedyr_obs_tillater_ukjent_antall():
    assert pattedyr_obs(_funn(count=None))['count'] is None


# --- artsgruppe i importen -----------------------------------------------------

def _mock_ao(monkeypatch):
    monkeypatch.setattr('src.ao_import_httpx.fetch_csrf_tokens', lambda lt, ac: ('FORM', 'COOKIE', None))
    klient = Mock()
    klient.__enter__ = Mock(return_value=klient)
    klient.__exit__ = Mock(return_value=None)
    klient.post = Mock(return_value=Mock(status_code=200, text='<html>ok</html>', url='https://x/'))
    monkeypatch.setattr('httpx.Client', lambda: klient)
    monkeypatch.setattr('time.sleep', lambda x: None)
    kall = {'n': 0}

    def submitted(lt, ac, **kw):
        kall['n'] += 1
        return 0 if kall['n'] == 1 else 1
    monkeypatch.setattr('src.ao_import_httpx.number_of_sightings_submitted', submitted)
    monkeypatch.setattr('src.ao_import_httpx._remaining_after_publish', lambda lt, ac: 0)
    publish = Mock(return_value={'status': 200})
    monkeypatch.setattr('src.ao_import_httpx.publish_all', publish)
    return klient, publish


def _importkall(klient):
    return next(c for c in klient.post.call_args_list if 'ParseObservations' in c.args[0])


def test_pattedyrimport_bruker_artsgruppe_11_og_pattedyrformat(monkeypatch):
    klient, publish = _mock_ao(monkeypatch)
    res = post_with_curl([_funn()], 'L', 'A', species_group_id='11')
    assert res['success'] is True
    importkall = _importkall(klient)
    assert importkall.kwargs['cookies']['SpeciesGroup'] == '11'
    csv = parse_qs(importkall.kwargs['content'])['ImportSightingViewModel.Observations'][0]
    assert 'Enhet' in csv and 'Superlokalitet' not in csv
    assert publish.call_args.kwargs['species_group_id'] == '11'


def test_fugleimport_er_uendret_uten_artsgruppe(monkeypatch):
    klient, publish = _mock_ao(monkeypatch)
    post_with_curl([_funn()], 'L', 'A')
    importkall = _importkall(klient)
    assert importkall.kwargs['cookies']['SpeciesGroup'] == '8'
    csv = parse_qs(importkall.kwargs['content'])['ImportSightingViewModel.Observations'][0]
    assert 'Superlokalitet' in csv and 'Enhet' not in csv
    assert 'species_group_id' not in publish.call_args.kwargs


# --- rutene ---------------------------------------------------------------------

def _handler(body=None):
    from server import Handler
    h = Handler.__new__(Handler)
    h._send_json = Mock()
    if body is not None:
        raw = json.dumps(body).encode()
        h.rfile = io.BytesIO(raw)
        return h, len(raw)
    return h, 0


def test_artssok_sender_artsgruppe_11(monkeypatch):
    sok = Mock(return_value=[{'taxonName': 'Rådyr'}])
    monkeypatch.setattr('server.handle_species_search', sok)
    h, _ = _handler()
    h._handle_pattedyr_arter(urlparse('/api/pattedyr/arter?search=r%C3%A5d'))
    assert sok.call_args.kwargs['species_group'] == '11'
    h._send_json.assert_called_once_with([{'taxonName': 'Rådyr'}])


def test_artssok_degraderer_til_tom_liste(monkeypatch):
    monkeypatch.setattr('server.handle_species_search', Mock(side_effect=RuntimeError('nede')))
    h, _ = _handler()
    h._handle_pattedyr_arter(urlparse('/api/pattedyr/arter?search=elg'))
    h._send_json.assert_called_once_with([])


def test_send_renser_funn_og_bruker_artsgruppe_11(monkeypatch):
    send = Mock(return_value={'success': True, 'count': 1})
    monkeypatch.setattr('server.post_with_curl', send)
    h, n = _handler({'loginToken': 'L', 'authCookie': 'A',
                     'observations': [_funn(photo='data:x', id='p-1')]})
    h._handle_pattedyr_send(n)
    args, kwargs = send.call_args
    assert kwargs['species_group_id'] == '11'
    assert 'photo' not in args[0][0]
    h._send_json.assert_called_once_with({'success': True, 'count': 1})


def test_send_avviser_funn_uten_privat_lokalitets_id(monkeypatch):
    send = Mock()
    monkeypatch.setattr('server.post_with_curl', send)
    h, n = _handler({'loginToken': 'L', 'authCookie': 'A', 'observations': [_funn(placeId=None)]})
    h._handle_pattedyr_send(n)
    send.assert_not_called()
    assert h._send_json.call_args.kwargs['status'] == 400


def test_send_krever_innlogging(monkeypatch):
    send = Mock()
    monkeypatch.setattr('server.post_with_curl', send)
    h, n = _handler({'observations': [_funn()]})
    h._handle_pattedyr_send(n)
    send.assert_not_called()
    assert h._send_json.call_args.args[0]['needsLogin'] is True


# --- former for egne lokaliteter ---------------------------------------------------

from src.pattedyr import former_fra_rader, hent_former


def test_former_gir_polygon_som_lat_lon_og_radius():
    rader = [
        {'id': 1, 'isPolygon': True, 'accuracy': 10,
         'polygonCoordinates': [[5.35, 60.51], [5.36, 60.51], [5.36, 60.52]]},
        {'id': 2, 'isPolygon': False, 'polygonCoordinates': None, 'accuracy': 50},
        {'id': 3, 'isPolygon': False, 'accuracy': 25},  # ikke spurt etter
    ]
    former = former_fra_rader(rader, {1, 2})
    assert former[1]['polygon'][0] == [60.51, 5.35]
    assert former[2] == {'polygon': None, 'radius': 50.0}
    assert 3 not in former


def test_hent_former_krever_ider_og_lite_utsnitt(monkeypatch):
    kalt = Mock(return_value=[])
    monkeypatch.setattr('src.api_handlers._fetch_public_sites', kalt)
    assert hent_former(60.52, 60.50, 5.36, 5.32, [], 'https://x') == {}
    assert hent_former(62, 58, 10, 4, ['1'], 'https://x') == {}
    kalt.assert_not_called()
    hent_former(60.52, 60.50, 5.36, 5.32, ['1', 'x'], 'https://x')
    kalt.assert_called_once()


def test_hent_former_ao_feil_gir_tomt(monkeypatch):
    monkeypatch.setattr('src.api_handlers._fetch_public_sites', Mock(side_effect=RuntimeError('nede')))
    assert hent_former(60.52, 60.50, 5.36, 5.32, ['1'], 'https://x') == {}


def test_hent_former_deler_utsnittet_naar_ao3_svarer_400(monkeypatch):
    import httpx
    kall = []

    def ao(bbox, url):
        kall.append(bbox)
        if len(kall) == 1:
            raise httpx.HTTPStatusError('for stort', request=Mock(), response=Mock(status_code=400))
        return [{'id': 1, 'isPolygon': False, 'accuracy': 30}]
    monkeypatch.setattr('src.api_handlers._fetch_public_sites', ao)
    former = hent_former(60.56, 60.45, 5.65, 5.06, ['1'], 'https://x')
    assert len(kall) == 5
    assert former == {1: {'polygon': None, 'radius': 30.0}}


# --- AO3 for e-postkontoer ------------------------------------------------------

def test_send_uten_ao2_sesjon_men_med_epost_gaar_via_ao3_med_artsgruppe_11(monkeypatch):
    ao3 = Mock(return_value={'success': True, 'published': True, 'count': 1, 'via': 'ao3'})
    ao2 = Mock()
    monkeypatch.setattr('server.send_via_ao3', ao3)
    monkeypatch.setattr('server.post_with_curl', ao2)
    monkeypatch.setattr('server._rate_ok', lambda *a: True)
    h, n = _handler({'username': 'en@eksempel.no', 'password': 'pw', 'observations': [_funn()]})
    h._client_ip = lambda: '1.2.3.4'
    h._handle_pattedyr_send(n)
    ao2.assert_not_called()
    assert ao3.call_args.kwargs['artsgruppe'] == 11
    assert h._send_json.call_args.args[0]['via'] == 'ao3'


def test_ao3_prepare_bruker_pattedyrlister_og_sjekker_artsgruppe(monkeypatch):
    from src import ao3_import
    monkeypatch.setattr(ao3_import, '_ao3_art', lambda t: {'speciesGroupId': 11, 'vernacularName': {'name': 'Elg'}})
    monkeypatch.setattr(ao3_import, '_verdilister_gruppe',
                        lambda g: ({'hvilende': 5}, {}, {}, {'individer': 9}, {'viltkamera': 66}))
    funn = _funn(species={'taxonId': 1, 'taxonName': 'elg'}, activity='Hvilende', unit='Individer',
                 discoveryMethod='Viltkamera')
    felter = ao3_import._prepare(funn, 11)
    assert (felter['activityId'], felter['unitId'], felter['discoveryMethodId']) == (5, 9, 66)
    import pytest
    with pytest.raises(ao3_import._KanIkkeSende):
        ao3_import._prepare(funn)  # som fugl: artsgruppen stemmer ikke


def test_logoen_pa_forsiden_lenker_til_pattedyrsiden():
    # Lenken forsvant stille i en fletting (v1.69.0). Den er eneste vei inn til pattedyr.
    from pathlib import Path
    html = (Path(__file__).resolve().parent.parent / 'public' / 'index.html').read_text(encoding='utf-8')
    assert 'href="/pattedyr.html"' in html
