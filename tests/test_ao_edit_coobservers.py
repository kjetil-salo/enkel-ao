"""Observatørvalg testes med mocker, aldri med skriving til ekte AO-funn."""

from unittest.mock import Mock

import pytest

from src import ao_observers
from src import ao_edit
from tests.fixtures import ao_edit_form


@pytest.fixture
def setup_ao(monkeypatch):
    rad = {'SightingId': 42, 'ReporterUserAlias': 'meg', 'UniversalDate': '2026-11-18', 'SiteId': 10,
           'Observers': '<span data-useralias="meg" class="iscurrentuser">Meg</span>'
                        '<span data-useralias="annen">En annen</span>'}
    hent = Mock(return_value=rad)
    monkeypatch.setattr(ao_observers, 'fetch_raw_row', hent)
    klient = Mock()
    klient.__enter__ = Mock(return_value=klient)
    klient.__exit__ = Mock(return_value=None)
    klient.get.return_value = Mock(status_code=200, text='<a href="/LogOff">Ut</a>' + ao_edit_form.lag_skjema())
    monkeypatch.setattr(ao_edit, 'ny_klient', Mock(return_value=klient))
    return rad, hent, klient


def test_setup_leser_nytt_skjema_uten_edit_eller_skriving(setup_ao):
    _, _, klient = setup_ao
    svar = ao_observers.observer_setup('L', 'A', 42, {'date': '2026-11-18', 'siteId': 10})
    assert svar['ok'] is True
    assert svar['selfAlias'] == 'meg'
    assert svar['coobservers'] == [{'alias': 'meg', 'name': 'Meg'}, {'alias': 'annen', 'name': 'En annen'}]
    klient.get.assert_called_once_with('https://www.artsobservasjoner.no/SubmitSighting/Report',
                                     follow_redirects=True, timeout=25)
    klient.post.assert_not_called()
    assert set(svar) == {'ok', 'selfAlias', 'coobservers', 'observerFields'}


@pytest.mark.parametrize('id_verdi', [None, '', 0, -1, True, 1.2, 'abc'])
def test_setup_avviser_ugyldige_ider(setup_ao, id_verdi):
    _, hent, klient = setup_ao
    assert ao_observers.observer_setup('L', 'A', id_verdi)['ok'] is False
    hent.assert_not_called()
    klient.get.assert_not_called()


def test_setup_krever_innlogging(setup_ao):
    _, hent, _ = setup_ao
    assert ao_observers.observer_setup('', 'A', 42)['needsLogin'] is True
    hent.assert_not_called()


@pytest.mark.parametrize('rapportor', ['annen', ''])
def test_setup_krever_egen_rapportor(setup_ao, rapportor):
    rad, _, klient = setup_ao
    rad['ReporterUserAlias'] = rapportor
    assert ao_observers.observer_setup('L', 'A', 42)['ok'] is False
    klient.get.assert_not_called()


def test_setup_avviser_flyttet_funn(setup_ao):
    _, _, klient = setup_ao
    assert ao_observers.observer_setup('L', 'A', 42, {'date': '2026-11-17', 'siteId': 10})['ok'] is False
    klient.get.assert_not_called()


def test_setup_ukjent_observatorstruktur_gir_ingen_falsk_suksess(setup_ao):
    _, _, klient = setup_ao
    klient.get.return_value.text = '<a href="/LogOff">Ut</a><form id="report"><input name="annet"></form>'
    assert ao_observers.observer_setup('L', 'A', 42)['ok'] is False


def test_setup_utlopt_sesjon(setup_ao):
    _, _, klient = setup_ao
    klient.get.return_value.text = 'Logg inn'
    assert ao_observers.observer_setup('L', 'A', 42)['needsLogin'] is True


@pytest.mark.parametrize('verdi', [None, 'alias', [None], [''], ['  '], [True], ['a\nb'], ['a' * 201], ['a'] * 11])
def test_aliaser_maa_vaere_en_kort_liste_med_gyldige_strenger(verdi):
    with pytest.raises(ValueError):
        ao_observers.valider_aliaser(verdi)


def test_aliaser_dedupliseres_uten_aa_gjette_visningsnavn():
    assert ao_observers.valider_aliaser(['Anne', 'anne', ' per ']) == ['Anne', 'per']
    assert ao_observers.valider_aliaser([]) == []


def test_aliasoppslag_krever_eksakt_alias_ikke_likt_navn():
    klient = Mock()
    klient.post.return_value.status_code = 200
    klient.post.return_value.json.return_value = [
        {'Id': 1, 'UserAlias': 'riktig', 'PresentationName': 'Anne Hansen'},
        {'Id': 2, 'UserAlias': 'en-annen', 'PresentationName': 'Anne Hansen'},
    ]
    assert ao_observers.slaa_opp_alias(klient, 'RIKTIG')['id'] == 1
    with pytest.raises(ValueError):
        ao_observers.slaa_opp_alias(klient, 'Anne Hansen')


@pytest.mark.parametrize('brukere', [[], {}, [{'Id': 0, 'UserAlias': 'meg'}],
                                    [{'Id': True, 'UserAlias': 'meg'}],
                                    [{'Id': 1, 'UserAlias': 'meg'}, {'Id': 2, 'UserAlias': 'meg'}]])
def test_ukjent_eller_tvetydig_alias_avvises(brukere):
    klient = Mock()
    klient.post.return_value.status_code = 200
    klient.post.return_value.json.return_value = brukere
    with pytest.raises(ValueError):
        ao_observers.slaa_opp_alias(klient, 'meg')


# ---------------------------------------------------------------------------
# Lagring av medobservatører (bygg_save_body + bekreft), kun lokalt
# ---------------------------------------------------------------------------
V = ao_edit._V
FUNN = ao_edit.funn_fra_rad({
    'TaxonId': 4397, 'UniversalDate': '2026-11-18', 'SiteId': 123,
    'SiteName': 'Teststed', 'ActivityName': 'Stasjonær', 'Quantity': '3',
    'ReporterUserAlias': 'meg',
})
RAD0 = f'<input name="{V}Observers[0].User" type="hidden" value="15969"/>'


def _rad(n, bruker, oppdager=False):
    """Som AOs rad: IsSelected-par, IsDiscoverer (avhuket eller bare skjult false), User."""
    return ''.join([
        f'<input name="{V}Observers[{n}].IsSelected" type="checkbox" checked value="true"/>',
        f'<input name="{V}Observers[{n}].IsSelected" type="hidden" value="false"/>',
        f'<input name="{V}Observers[{n}].IsDiscoverer" type="checkbox"'
        f'{" checked" if oppdager else ""} value="true"/>',
        f'<input name="{V}Observers[{n}].IsDiscoverer" type="hidden" value="false"/>',
        f'<input name="{V}Observers[{n}].User" class="userid" type="hidden" value="{bruker}"/>',
    ])


MALRAD = ('<input name="SightingRelationTemplate[0].IsSelected" type="checkbox" checked value="true"/>'
          '<input name="SightingRelationTemplate[0].User" type="hidden" value="0"/>')


def _skjema(*rader):
    ekstra = ''.join(_rad(i + 1, b, o) for i, (b, o) in enumerate(rader))
    return ao_edit_form.lag_skjema(dato='18.11.2026 00:00:00').replace(RAD0, RAD0 + ekstra + MALRAD)


def _endring(mode, aliaser, ider):
    return {'coobservers': {'mode': mode, 'aliases': aliaser, 'ids': ider}}


def _observatorer(body):
    """[(indeks, bruker, oppdager)] fra en ferdig body."""
    ut = {}
    for navn, verdi in body:
        if navn.startswith(V + 'Observers['):
            i = int(navn.split('[')[1].split(']')[0])
            ut.setdefault(i, {'oppdager': False})
            if navn.endswith('.User'):
                ut[i]['bruker'] = int(verdi)
            if navn.endswith('.IsDiscoverer') and verdi == 'true':
                ut[i]['oppdager'] = True
    assert sorted(ut) == list(range(len(ut)))
    return [(ut[i]['bruker'], ut[i]['oppdager']) for i in sorted(ut)]


def _bygg(html, endringer):
    return ao_edit.bygg_save_body(html, FUNN, endringer)


def test_legg_til_beholder_dagens_og_nummererer_fortlopende():
    body = _bygg(_skjema((200, True)), _endring('add', ['ny'], [300]))
    assert _observatorer(body) == [(15969, False), (200, True), (300, False)]
    assert (V + 'Observers[2].IsSelected', 'true') in body
    assert (V + 'Observers[2].IsDiscoverer', 'false') in body


def test_ny_rad_har_samme_feltrekkefolge_som_aos_malrad():
    body = _bygg(_skjema(), _endring('add', ['ny'], [300]))
    rad1 = [(n.rsplit('.', 1)[1], v) for n, v in body if n.startswith(V + 'Observers[1]')]
    assert rad1 == [('IsSelected', 'true'), ('IsSelected', 'false'),
                    ('IsDiscoverer', 'false'), ('User', '300')]


def test_legg_til_en_som_allerede_er_med_gir_ingen_dublett():
    body = _bygg(_skjema((200, False)), _endring('add', ['har'], [200]))
    assert _observatorer(body) == [(15969, False), (200, False)]


def test_fjern_tar_bort_raden_og_nummererer_paa_nytt():
    body = _bygg(_skjema((200, False), (300, True)), _endring('remove', ['a'], [200]))
    assert _observatorer(body) == [(15969, False), (300, True)]


def test_rapportoren_paa_rad_0_kan_aldri_fjernes():
    for modus in ('remove', 'replace'):
        body = _bygg(_skjema((200, False)), _endring(modus, ['meg'], [15969]))
        assert _observatorer(body)[0] == (15969, False)


def test_erstatt_beholder_flagg_paa_de_som_blir_staaende():
    body = _bygg(_skjema((200, True), (300, False)), _endring('replace', ['b', 'c'], [200, 400]))
    assert _observatorer(body) == [(15969, False), (200, True), (400, False)]


def test_erstatt_med_tom_liste_fjerner_alle_utenom_rapportoren():
    body = _bygg(_skjema((200, False), (300, False)), _endring('replace', [], []))
    assert _observatorer(body) == [(15969, False)]


def test_resten_av_bodyen_er_uendret():
    html = _skjema((200, False))
    for_ = _bygg(html, {})
    etter = _bygg(html, _endring('add', ['ny'], [300]))
    uten = lambda b: [(n, v) for n, v in b if not n.startswith(V + 'Observers[')]  # noqa: E731
    assert uten(for_) == uten(etter)
    # Malraden AO selv sender med, står urørt.
    assert ('SightingRelationTemplate[0].User', '0') in etter


def test_urort_medobs_sender_observatorene_akkurat_som_for():
    html = _skjema((200, True))
    body = _bygg(html, {})
    assert _observatorer(body) == [(15969, False), (200, True)]


@pytest.mark.parametrize('ider', [None, [], ['300'], [0], [True], [300, 301]])
def test_uten_bekreftede_ider_sendes_ingenting(ider):
    """ID-ene settes av serveren etter oppslag hos AO — mangler de, avbrytes alt."""
    with pytest.raises(ao_edit.AoEditError):
        _bygg(_skjema(), {'coobservers': {'mode': 'add', 'aliases': ['ny'], 'ids': ider}})


@pytest.mark.parametrize('erstatning', [
    (RAD0, RAD0.replace('value="15969"', 'value=""')),
    (RAD0, RAD0.replace('.User"', '.Ukjent"')),
    (RAD0, RAD0 + _rad(2, 200)),  # hull i nummereringen
])
def test_ukjent_observatorstruktur_avbryter(erstatning):
    html = ao_edit_form.lag_skjema(dato='18.11.2026 00:00:00').replace(*erstatning)
    with pytest.raises(ao_edit.AoEditError):
        _bygg(html, _endring('add', ['ny'], [300]))


def _ao_rad(*aliaser):
    spans = ''.join(f'<span data-useralias="{a}">{a}</span>' for a in aliaser)
    return {'ReporterUserAlias': 'meg', 'Observers': spans, 'UniversalDate': '2026-11-18'}


@pytest.mark.parametrize('modus,aliaser,ao,ok', [
    ('add', ['Per'], ('meg', 'per'), True),
    ('add', ['per'], ('meg',), False),
    ('remove', ['per'], ('meg', 'kari'), True),
    ('remove', ['per'], ('meg', 'per'), False),
    ('replace', ['per'], ('meg', 'per'), True),
    ('replace', ['per'], ('meg', 'per', 'kari'), False),
    ('replace', [], ('meg',), True),
    ('replace', [], (), False),
])
def test_bekreftelse_leser_observatorene_fra_ao(modus, aliaser, ao, ok):
    endringer = _endring(modus, aliaser, list(range(1, len(aliaser) + 1)))
    res = ao_edit.bekreft(None, 1, FUNN, endringer, hent_rad=lambda _: _ao_rad(*ao))
    assert res['bekreftet'] is ok
