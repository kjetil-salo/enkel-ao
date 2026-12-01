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


# --- lokaliteter for pattedyrkartet ---------------------------------------------

from src.pattedyr import hent_lokaliteter, les_geojson_lokaliteter


def test_geojson_leses_fra_mercator_punkter_og_polygoner_uten_dubletter():
    # Hylkje ved Bergen i Web Mercator
    x, y = 595543.0, 8529586.0
    data = {
        'points': {'features': [
            {'geometry': {'type': 'Point', 'coordinates': [x, y]},
             'properties': {'siteId': 11, 'name': 'Myra', 'isPrivate': True}},
        ]},
        'polygons': {'features': [
            {'geometry': {'type': 'Polygon', 'coordinates': [[[x, y], [x + 100, y], [x + 100, y + 100], [x, y]]]},
             'properties': {'siteId': 11, 'name': 'Myra (polygon)'}},
            {'geometry': {'type': 'Polygon', 'coordinates': [[[x, y], [x + 200, y], [x, y + 200], [x, y]]]},
             'properties': {'siteId': 12, 'siteName': 'Skogen'}},
        ]},
    }
    sites = {s['id']: s for s in les_geojson_lokaliteter(data)}
    assert set(sites) == {11, 12}
    assert sites[11]['name'] == 'Myra' and sites[11]['isPrivate'] is True
    assert sites[12]['name'] == 'Skogen' and sites[12]['isPrivate'] is False
    assert 60.4 < sites[11]['lat'] < 60.6 and 5.2 < sites[11]['lon'] < 5.5


def test_geojson_tåler_søppel():
    assert les_geojson_lokaliteter(None) == []
    assert les_geojson_lokaliteter({'points': {'features': [{'properties': {'siteId': 'x'}}]}}) == []


def test_hent_lokaliteter_ber_ao_om_artsgruppe_11(monkeypatch):
    monkeypatch.setenv('PATTEDYR_DIAGNOSE', '0')
    monkeypatch.setattr('src.api_handlers._ensure_auth', lambda *a, **k: ('AUTH', None, None))
    monkeypatch.setattr('src.ao_import_httpx.fetch_csrf_tokens', lambda lt, ac: ('F', 'C', None))
    resp = Mock(status_code=200, text='{"points": {"features": []}}')
    resp.json.return_value = {'points': {'features': []}}
    klient = Mock()
    klient.__enter__ = Mock(return_value=klient)
    klient.__exit__ = Mock(return_value=None)
    klient.post = Mock(return_value=resp)
    monkeypatch.setattr('httpx.Client', lambda **kw: klient)
    svar = hent_lokaliteter(60.52, 60.50, 5.36, 5.32, '123:abc', 'A', user_id='123')
    assert svar['sites'] == [] and svar['needsLogin'] is False
    body = klient.post.call_args.kwargs['json']
    assert body['speciesGroupId'] == '11' and body['userId'] == 123


def test_hent_lokaliteter_avviser_for_stort_utsnitt_uten_ao_kall(monkeypatch):
    kalt = Mock()
    monkeypatch.setattr('httpx.Client', kalt)
    assert hent_lokaliteter(62, 58, 10, 4, '123:abc', 'A')['sites'] == []
    kalt.assert_not_called()


def test_hent_lokaliteter_uten_innlogging_sier_needslogin():
    assert hent_lokaliteter(60.52, 60.50, 5.36, 5.32, None, None)['needsLogin'] is True
