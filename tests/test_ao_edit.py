"""
Tester for `src/ao_edit.py` — rekonstruksjon av AOs Save-body.

Vekten ligger på fellene som ble målt mot ekte AO 26.10.2026, ikke på at koden
«kjører». Hver test navngir hvilken feil den fanger, fordi konsekvensen av en
regresjon her er stille datatap i den nasjonale artsdatabasen.
"""

import pytest

from src import ao_edit
from src.ao_edit import AoEditError
from tests.fixtures import ao_edit_form

S = ao_edit._S
V = ao_edit._V

FUNN = {
    'taxon_id': '4397',
    'dato': '25.10.2026',
    'site_id': '362858',
    'site_name': 'Hylkje',
    'activity_navn': 'Stasjonær',
}


def _body(html=None, funn=None, endringer=None):
    return ao_edit.bygg_save_body(
        html if html is not None else ao_edit_form.lag_skjema(),
        funn or FUNN,
        endringer,
    )


def _verdier(body, navn):
    return [v for (n, v) in body if n == navn]


def _en(body, navn):
    verdier = _verdier(body, navn)
    assert len(verdier) == 1, f'{navn} forekom {len(verdier)} ganger: {verdier}'
    return verdier[0]


# ---------------------------------------------------------------------------
# Aktivitet — den farligste enkeltfella
# ---------------------------------------------------------------------------

def test_aktivitet_slaas_opp_fra_aos_egen_valgliste():
    """«Stasjonær» → 23, hentet fra options i samme HTML. Ingen hardkodet tabell."""
    assert _en(_body(), S + 'Activity') == '23'


def test_aktivitet_blir_aldri_null_fra_forste_opsjon():
    """
    Regresjonsvakt: `_FormParser` i ao_sightings faller tilbake til FØRSTE opsjon
    når ingen er `selected`. For Activity er den `value="0"` (tom), så gjenbruk av
    den parseren ville SLETTET aktiviteten fra funnet.
    """
    assert _en(_body(), S + 'Activity') != '0'


def test_ukjent_aktivitetsnavn_kaster_framfor_aa_gjette():
    """Å gjette her ville sendt et tomt aktivitetsfelt til AO."""
    funn = {**FUNN, 'activity_navn': 'Finnes ikke i AO'}
    with pytest.raises(AoEditError, match='aktivitets'):
        _body(funn=funn)


def test_aktivitet_kan_overstyres_av_bruker():
    body = _body(endringer={'activity_id': '25'})
    assert _en(body, S + 'Activity') == '25'


def test_oppslag_er_ufolsomt_for_store_bokstaver():
    funn = {**FUNN, 'activity_navn': 'stasjonær'}
    assert _en(_body(funn=funn), S + 'Activity') == '23'


# ---------------------------------------------------------------------------
# Rå HTML lyver — verdiene som må overstyres
# ---------------------------------------------------------------------------

def test_taxon_sendes_bare_EN_gang():
    """
    AO rendrer to elementer med navnet `Taxon`: artsvelgerens synlige felt og
    serverens skjulte verdi. Sender vi begge, binder ASP.NET «4397,4397» til én
    int og svarer «Feltet er obligatorisk [Taxon]» — HTTP 200, ingenting lagret.

    Nettleserens FormData inneholder riktignok to, men AOs eget JS gjør noe mer
    ved submit. Én verdi er det som faktisk gir 302 og lagring hos AO
    (verifisert 27.10.2026).
    """
    assert _verdier(_body(), S + 'Taxon') == ['4397']


def test_dotnet_typestreng_lekker_aldri_ut():
    body = _body()
    assert not any('Artportalen.ObjectModel' in str(v) for (_, v) in body)


def test_dato_normaliseres_uten_klokkeslett():
    """Rå HTML har `25.10.2026 00:00:00`; nettleseren sender `25.10.2026`."""
    body = _body()
    assert _en(body, S + 'StartDate') == '25.10.2026'
    assert _en(body, S + 'EndDate') == '25.10.2026'


def test_dato_uten_suffiks_staar_urort():
    funn = {**FUNN, 'dato': '01.01.2026'}
    assert _en(_body(funn=funn), S + 'StartDate') == '01.01.2026'


def test_lokalitetsnavn_overstyres_ikke_false():
    """
    `selectedSiteName` har verdien `"false"` i rå HTML — ikke tom. Et round-trip
    som stoler på value-attributtet sender lokalitetsnavnet `false` til AO.
    """
    assert _en(_body(), 'selectedSiteName') == 'Hylkje'


def test_site_id_settes_selv_naar_raa_html_er_tom():
    assert _en(_body(), V + 'SelectedSite.Id') == '362858'


def test_artsgruppe_settes_paa_begge_feltene():
    body = _body()
    assert _en(body, 'selectedSiteSpeciesGroupId') == '8'
    assert _en(body, 'currentSpeciesGroupId') == '8'


def test_koordinatsystem_settes():
    assert _en(_body(), 'coordinatesystem') == 'UTM(WGS 84)'


# ---------------------------------------------------------------------------
# Feltene AOs JavaScript deaktiverer
# ---------------------------------------------------------------------------

@pytest.mark.parametrize('felt', [
    S + 'Unit',
    S + 'DiscoveryMethod',
    S + 'Length',
    S + 'Weight',
    S + 'QuantityOfSubstrate',
    V + 'ExternalId',
    V + 'NewSite.NewSiteCoordinate.CoordEast',
    V + 'NewSite.NewSiteCoordinate.CoordinateSystem',
    'Shared_SaveChanges',
])
def test_deaktiverte_felt_sendes_ikke(felt):
    """
    JS setter `disabled` på disse etter sidelast. `disabled` finnes ikke i rå HTML,
    så de må utelates fra en målt liste. `Unit` er den farligste: den ville endret
    enheten på funnet.
    """
    assert _verdier(_body(), felt) == []


def test_siteviewmodel_dublettwidget_sendes_aldri():
    body = _body()
    assert not any(n.startswith('SiteViewModel.') for (n, _) in body)


# ---------------------------------------------------------------------------
# Select-defaults
# ---------------------------------------------------------------------------

def test_stage_og_gender_settes_til_ikke_angitt():
    body = _body()
    assert _en(body, S + 'Stage') == '0'
    assert _en(body, S + 'Gender') == '0'


def test_ovrige_select_defaults():
    body = _body()
    assert _en(body, S + 'SightingSpeciesCollectionItem.SpeciesCollection') == '-1'
    assert _en(body, V + 'FavoriteSite') == ''
    assert _en(body, V + 'UserMapExtent') == '-1'


# ---------------------------------------------------------------------------
# Alder (Stage) og kjønn (Gender) — den tidligere stille-nullstill-fella
# ---------------------------------------------------------------------------
# Fixturen (ao_edit_form.lag_skjema) har Stage=[('0',''), ('1','Egg')] og
# Gender=[('0',''), ('1','Hann')] — altså ÉN ekte navngitt opsjon hver.

def test_eksisterende_alder_bevares_naar_urort():
    """Regresjonsvakt for selve bug-fiksen: urørt alder skal IKKE bli '0'."""
    funn = dict(FUNN, age_navn='Egg')
    assert _en(_body(funn=funn), S + 'Stage') == '1'


def test_eksisterende_kjonn_bevares_naar_urort():
    funn = dict(FUNN, gender_navn='Hann')
    assert _en(_body(funn=funn), S + 'Gender') == '1'


def test_alder_uten_eksisterende_verdi_blir_ikke_angitt():
    """Et funn uten alder fra før (funn.age_navn mangler) skal fortsatt gi '0'."""
    assert _en(_body(), S + 'Stage') == '0'


def test_bruker_kan_sette_alder_eksplisitt():
    body = _body(endringer={'age_navn': 'Egg'})
    assert _en(body, S + 'Stage') == '1'


def test_bruker_kan_nullstille_alder_eksplisitt():
    """Tom streng i endringer = «ikke oppgitt», ikke «urørt» — ingen oppslag trengs."""
    funn = dict(FUNN, age_navn='Egg')
    body = _body(funn=funn, endringer={'age_navn': ''})
    assert _en(body, S + 'Stage') == '0'


def test_ukjent_eksisterende_aldersnavn_kaster_framfor_aa_slette():
    """
    Finnes funnets EGEN, urørte alder ikke i AOs valgliste, skal HELE lagringen
    avbrytes (og funnet publiseres tilbake uendret av kalleren) — ikke stille
    nullstille alderen slik den gamle fallback-oppførselen gjorde.
    """
    funn = dict(FUNN, age_navn='Et navn AO ikke har')
    with pytest.raises(AoEditError):
        _body(funn=funn)


def test_ukjent_brukervalgt_aldersnavn_kaster():
    with pytest.raises(AoEditError):
        _body(endringer={'age_navn': 'Et navn AO ikke har'})


# Speil av alder-testene over, for kjønn — `_slaa_opp()` er delt kode, men en
# feil i feltnavn-strengen ('Gender' vs 'Stage') eller rekkefølgen i en
# fremtidig refaktorering ville likevel bare ramme ett av de to feltene.

def test_kjonn_uten_eksisterende_verdi_blir_ikke_angitt():
    assert _en(_body(), S + 'Gender') == '0'


def test_bruker_kan_sette_kjonn_eksplisitt():
    body = _body(endringer={'gender_navn': 'Hann'})
    assert _en(body, S + 'Gender') == '1'


def test_bruker_kan_nullstille_kjonn_eksplisitt():
    funn = dict(FUNN, gender_navn='Hann')
    body = _body(funn=funn, endringer={'gender_navn': ''})
    assert _en(body, S + 'Gender') == '0'


def test_ukjent_eksisterende_kjonnsnavn_kaster_framfor_aa_slette():
    funn = dict(FUNN, gender_navn='Et navn AO ikke har')
    with pytest.raises(AoEditError):
        _body(funn=funn)


def test_ukjent_brukervalgt_kjonnsnavn_kaster():
    with pytest.raises(AoEditError):
        _body(endringer={'gender_navn': 'Et navn AO ikke har'})


# ---------------------------------------------------------------------------
# Nettleserens FormData-semantikk
# ---------------------------------------------------------------------------

def test_checkbox_par_reproduseres():
    """ASP.NET sender avhukede checkboxer som true/false-par. Må ikke dedupliseres."""
    assert _verdier(_body(), V + 'Observers[0].IsSelected') == ['true', 'false']


def test_uavhuket_checkbox_sendes_ikke():
    assert _verdier(_body(), 'DontClearOnSave') == []


def test_knapper_sendes_ikke():
    body = _body()
    assert _verdier(body, 'enKnapp') == []
    assert _verdier(body, 'Shared_SaveChanges') == []


def test_base_legges_til_selv_om_den_mangler_i_raa_html():
    """
    `base` finnes ikke i rå HTML i det hele tatt — JS lager sju radioknapper for
    kartlagsvelgeren. Nettleseren sender den første.
    """
    assert _en(_body(), 'base') == 'on'


def test_textarea_blir_med_som_tom_streng():
    assert _en(_body(), S + 'PublicComment.Comment') == ''


@pytest.mark.parametrize('raa, ventet', [
    ('\n', ''),                         # AOs tomme felt: ingen kommentar
    ('\r\n', ''),
    ('\nAnsl&#229;tt', 'Anslått'),      # slik AO faktisk rendrer en kommentar
    ('\n\n', '\n'),                     # bare ETT linjeskift droppes, som i nettleseren
    ('Uten linjeskift', 'Uten linjeskift'),
])
def test_textarea_dropper_ett_ledende_linjeskift(raa, ventet):
    """
    AO skriver `<textarea>\\n{verdi}</textarea>`, og nettleseren dropper det første
    linjeskiftet. Gjorde ikke vi det, ble en tom kommentar lagret som «\\r\\n» og
    viste seg som en tom «Kommentar»-rad hos AO (polarmåken 03.12.2026).
    """
    felt, _ = ao_edit.parse_edit_form(
        f'<form id="report"><textarea name="{S}PublicComment.Comment">{raa}</textarea></form>')
    assert [v for n, v, _ in felt if n == S + 'PublicComment.Comment'] == [ventet]


# ---------------------------------------------------------------------------
# Brukerens endringer
# ---------------------------------------------------------------------------

def test_antall_overstyres():
    assert _en(_body(endringer={'quantity': '7'}), S + 'Quantity') == '7'


def test_antall_uendret_naar_ikke_oppgitt():
    assert _en(_body(), S + 'Quantity') == '3'


def test_art_overstyres():
    """Etterbestemmelse: gransanger → løvsanger."""
    body = _body(endringer={'taxon_id': '4330'})
    assert _verdier(body, S + 'Taxon') == ['4330']


def test_antall_null_respekteres_ikke_som_fravaerende():
    """`quantity='0'` er en verdi, ikke «ikke oppgitt» — falsy-feller."""
    assert _en(_body(endringer={'quantity': '0'}), S + 'Quantity') == '0'


def test_apen_kommentar_overstyres():
    assert _en(_body(endringer={'comment': 'Sett fra skjul'}),
               S + 'PublicComment.Comment') == 'Sett fra skjul'


def test_apen_kommentar_uendret_naar_ikke_oppgitt():
    """Samme mønster som antall: fraværende nøkkel = urørt, behold AOs verdi."""
    assert _en(_body(), S + 'PublicComment.Comment') == ''


def test_apen_kommentar_kan_tommes_eksplisitt():
    """Tom streng er et gyldig, eksplisitt ønske («fjern kommentaren»)."""
    assert _en(_body(endringer={'comment': ''}), S + 'PublicComment.Comment') == ''


# ---------------------------------------------------------------------------
# Fail-closed
# ---------------------------------------------------------------------------

def test_kort_skjema_gir_tydelig_feil():
    """
    Åpner man samme funn to ganger, svarer AO med et 34 KB-skjema uten #report.
    Det må gi en forklarende feil, ikke en tom body som tømmer funnet.
    """
    with pytest.raises(AoEditError, match='gjennomgangskøen'):
        _body(html=ao_edit_form.KORT_SKJEMA)


def _uten_felt(navn):
    """Fjern ethvert element som bærer `navn`, uavhengig av attributt-rekkefølge."""
    import re as _re
    html = ao_edit_form.lag_skjema()
    mønster = _re.compile(
        r'<(input|select|textarea)\b[^>]*["\s]' + _re.escape(navn) + r'"[^>]*'
        r'(/>|>.*?</\1>)', _re.DOTALL | _re.IGNORECASE)
    ut = mønster.sub('', html)
    assert ut != html, f'fikk ikke fjernet {navn} fra fixturen'
    return ut


def test_manglende_paakrevd_felt_kaster():
    with pytest.raises(AoEditError, match='mangler felt'):
        _body(html=_uten_felt(S + 'Quantity'))


def test_feilmelding_navngir_hvilket_felt_som_mangler():
    with pytest.raises(AoEditError, match='Observers'):
        _body(html=_uten_felt(V + 'Observers[0].User'))


# ---------------------------------------------------------------------------
# Helheten
# ---------------------------------------------------------------------------

def test_csrf_og_tempsighting_baeres_videre():
    body = _body()
    assert _en(body, '__RequestVerificationToken') == 'TESTTOKEN-ikke-ekte'
    assert _en(body, V + 'SelectedTempSightings') == '30826136'


def test_no_op_endrer_ingen_funndata():
    """
    Uten `endringer` skal de feltene som bærer funnets innhold være identiske med
    funnets faktiske verdier. Dette er no-op-round-trippets kjerne.
    """
    body = _body()
    assert _en(body, S + 'Quantity') == '3'
    assert _en(body, S + 'Activity') == '23'
    assert _verdier(body, S + 'Taxon') == ['4397']
    assert _en(body, S + 'StartDate') == '25.10.2026'
    assert _en(body, S + 'StartTime') == '15:52'
    assert _en(body, V + 'SelectedSite.Id') == '362858'
    assert _en(body, V + 'Observers[0].User') == '15969'


def test_ingen_verdi_er_none():
    """En `None` ville blitt strengen «None» i url-encoding og havnet hos AO."""
    body = _body()
    assert [n for (n, v) in body if v is None] == []


def test_options_leses_ut_med_tekst():
    _, options = ao_edit.parse_edit_form(ao_edit_form.lag_skjema())
    assert ('23', 'Stasjonær') in options[S + 'Activity']


def test_finn_option_id_paa_tomt_navn():
    _, options = ao_edit.parse_edit_form(ao_edit_form.lag_skjema())
    assert ao_edit.finn_option_id(options, S + 'Activity', None) is None
    assert ao_edit.finn_option_id(options, S + 'Activity', '') is None


def test_bygg_save_body_gjoer_ingen_nettverkskall(monkeypatch):
    """
    Vakt for en egenskap som må bevares: all funndata skal være hentet FØR
    skjemaet åpnes, fordi åpningen gjør funnet upublisert. Et nettverkskall inne
    i byggingen kan feile og etterlate funnet usynlig for andre — det skjedde i
    første kjøring av no-op-porten 27.10.2026.
    """
    def eksploder(*a, **kw):
        raise AssertionError('bygg_save_body() forsøkte et nettverkskall')

    monkeypatch.setattr(ao_edit.httpx, 'Client', eksploder)
    monkeypatch.setattr(ao_edit.httpx, 'get', eksploder, raising=False)
    monkeypatch.setattr(ao_edit.httpx, 'post', eksploder, raising=False)

    body = _body()
    assert len(body) > 0


# ---------------------------------------------------------------------------
# Bekreftelse: AOs eget svar på om endringen tok
# ---------------------------------------------------------------------------

def _rad(**over):
    rad = {
        'TaxonId': 4397, 'Quantity': '3', 'ActivityName': 'Stasjonær',
        'UniversalDate': '2026-10-25', 'FormattedTime': 'kl. 15:52',
        'SiteId': 362858, 'StageName': '', 'GenderName': '', 'UnitName': '',
        'DiscoveryMethodName': '', 'PublicComment': None, 'PrivateComment': None,
    }
    rad.update(over)
    return rad


def test_bekreft_godtar_uendret_funn_ved_no_op():
    res = ao_edit.bekreft(None, 42030658, FUNN, {}, hent_rad=lambda _: _rad())
    assert res['bekreftet'] is True
    assert res['avvik'] == []


def test_bekreft_ser_at_antall_faktisk_ble_endret():
    res = ao_edit.bekreft(None, 1, FUNN, {'quantity': '7'},
                          hent_rad=lambda _: _rad(Quantity='7'))
    assert res['bekreftet'] is True


def test_bekreft_fanger_at_antall_IKKE_ble_endret():
    """Uten dette ville brukeren fått «endringen er sendt» på en endring AO forkastet."""
    res = ao_edit.bekreft(None, 1, FUNN, {'quantity': '7'},
                          hent_rad=lambda _: _rad(Quantity='3'))
    assert res['bekreftet'] is False
    assert 'Antall' in res['avvik'][0]


def test_bekreft_sammenligner_antall_som_tall_ikke_streng():
    """AO svarer '7' og klienten kan sende 7 — ulik type, samme verdi."""
    res = ao_edit.bekreft(None, 1, FUNN, {'quantity': 7},
                          hent_rad=lambda _: _rad(Quantity='7'))
    assert res['bekreftet'] is True


def test_bekreft_fanger_feil_art():
    res = ao_edit.bekreft(None, 1, FUNN, {'taxon_id': '4330'},
                          hent_rad=lambda _: _rad(TaxonId=4397))
    assert res['bekreftet'] is False
    assert 'Art' in res['avvik'][0]


def test_bekreft_fanger_feil_aktivitet():
    res = ao_edit.bekreft(None, 1, FUNN, {'activity_navn': 'Næringssøkende'},
                          hent_rad=lambda _: _rad(ActivityName='Stasjonær'))
    assert res['bekreftet'] is False
    assert 'Aktivitet' in res['avvik'][0]


def test_bekreft_aktivitet_er_ufolsom_for_store_bokstaver():
    res = ao_edit.bekreft(None, 1, FUNN, {'activity_navn': 'stasjonær'},
                          hent_rad=lambda _: _rad(ActivityName='Stasjonær'))
    assert res['bekreftet'] is True


def test_bekreft_fanger_feil_alder():
    res = ao_edit.bekreft(None, 1, FUNN, {'age_navn': 'Adult'},
                          hent_rad=lambda _: _rad(StageName='Egg'))
    assert res['bekreftet'] is False
    assert 'Alder' in res['avvik'][0]


def test_bekreft_fanger_feil_kjonn():
    res = ao_edit.bekreft(None, 1, FUNN, {'gender_navn': 'Hunn'},
                          hent_rad=lambda _: _rad(GenderName='Hann'))
    assert res['bekreftet'] is False
    assert 'Kjønn' in res['avvik'][0]


def test_bekreft_verifiserer_eksplisitt_nullstilt_alder():
    """
    Membership (`in`), ikke truthy: en tom endringer-verdi («sett til ikke
    oppgitt») skal faktisk bekreftes mot AO, ikke stille hoppes over slik en
    tidligere versjon av denne sjekken gjorde.
    """
    res = ao_edit.bekreft(None, 1, FUNN, {'age_navn': ''},
                          hent_rad=lambda _: _rad(StageName=''))
    assert res['bekreftet'] is True


def test_bekreft_fanger_at_nullstilling_IKKE_tok():
    res = ao_edit.bekreft(None, 1, FUNN, {'age_navn': ''},
                          hent_rad=lambda _: _rad(StageName='Egg'))
    assert res['bekreftet'] is False
    assert 'Alder' in res['avvik'][0]


def test_bekreft_verifiserer_eksplisitt_nullstilt_kjonn():
    res = ao_edit.bekreft(None, 1, FUNN, {'gender_navn': ''},
                          hent_rad=lambda _: _rad(GenderName=''))
    assert res['bekreftet'] is True


def test_bekreft_fanger_at_kjonns_nullstilling_IKKE_tok():
    res = ao_edit.bekreft(None, 1, FUNN, {'gender_navn': ''},
                          hent_rad=lambda _: _rad(GenderName='Hann'))
    assert res['bekreftet'] is False
    assert 'Kjønn' in res['avvik'][0]


def test_bekreft_fanger_feil_apen_kommentar():
    res = ao_edit.bekreft(None, 1, FUNN, {'comment': 'Sett fra skjul'},
                          hent_rad=lambda _: _rad(PublicComment='Annen tekst'))
    assert res['bekreftet'] is False
    assert 'Kommentar' in res['avvik'][0]


def test_bekreft_verifiserer_eksplisitt_tommet_kommentar():
    res = ao_edit.bekreft(None, 1, FUNN, {'comment': ''},
                          hent_rad=lambda _: _rad(PublicComment=''))
    assert res['bekreftet'] is True


def test_bekreft_uten_hent_rad_gir_vet_ikke_ikke_feil():
    """`None` betyr «vet ikke». Å returnere False ville meldt feil på noe som gikk bra."""
    res = ao_edit.bekreft(None, 1, FUNN, {'quantity': '7'})
    assert res['bekreftet'] is None
    assert res['avvik'] == []


def test_bekreft_nettverksfeil_gir_vet_ikke():
    def feiler(_):
        raise RuntimeError('AO svarte ikke')
    res = ao_edit.bekreft(None, 1, FUNN, {'quantity': '7'}, hent_rad=feiler)
    assert res['bekreftet'] is None


def test_bekreft_rapporterer_feltene_vi_utelater():
    """
    `StageName`/`GenderName`/`UnitName`/`DiscoveryMethodName` er nettopp dem vi
    utelater fra bodyen. Blir de tømt av en AO-endring, må det kunne ses.
    """
    res = ao_edit.bekreft(None, 1, FUNN, {}, hent_rad=lambda _: _rad(UnitName='Individer'))
    assert res['ao']['UnitName'] == 'Individer'
    assert 'DiscoveryMethodName' in res['ao']


def test_bekreft_flere_avvik_samtidig():
    res = ao_edit.bekreft(None, 1, FUNN,
                          {'quantity': '7', 'taxon_id': '4330'},
                          hent_rad=lambda _: _rad())
    assert res['bekreftet'] is False
    assert len(res['avvik']) == 2


# ---------------------------------------------------------------------------
# Aktivitetslista til klienten
# ---------------------------------------------------------------------------

def test_aktivitetsliste_dropper_ikke_angitt():
    """
    `value="0"` med tom tekst er AOs «ikke angitt». Den må ikke bli et valgbart
    alternativ i appen — å velge den ville slettet aktiviteten.
    """
    _, options = ao_edit.parse_edit_form(ao_edit_form.lag_skjema())
    liste = [{'id': v, 'navn': t}
             for v, t in options[S + 'Activity'] if v and v != '0' and t]
    assert all(x['id'] != '0' for x in liste)
    assert {'id': '23', 'navn': 'Stasjonær'} in liste


# ---------------------------------------------------------------------------
# funn_fra_rad: oversettelsen fra AOs grid til skjemaets format
# ---------------------------------------------------------------------------

def test_funn_fra_rad_konverterer_dato_til_skjemaformat():
    """AO leverer ISO i grid-et, men skjemaet vil ha DD.MM.YYYY."""
    f = ao_edit.funn_fra_rad({'UniversalDate': '2026-10-25'})
    assert f['dato'] == '25.10.2026'


def test_funn_fra_rad_stripper_markup_fra_lokalitetsnavn():
    """`SiteName` kommer pakket i grid-markup."""
    f = ao_edit.funn_fra_rad({'SiteName': "<div class=''>Hylkje</div>"})
    assert f['site_name'] == 'Hylkje'


def test_funn_fra_rad_taaler_manglende_felt():
    f = ao_edit.funn_fra_rad({})
    assert f['dato'] == ''
    assert f['site_name'] == ''


def test_funn_fra_rad_taaler_rar_dato():
    f = ao_edit.funn_fra_rad({'UniversalDate': 'ikke en dato'})
    assert isinstance(f['dato'], str)


def test_funn_fra_rad_gir_apen_kommentar_for_forhaandsutfylling():
    """`/api/ao-sighting-details` forhåndsutfyller kommentarfeltet i modalen med denne."""
    f = ao_edit.funn_fra_rad({'PublicComment': 'Sett fra skjul'})
    assert f['comment'] == 'Sett fra skjul'


def test_funn_fra_rad_manglende_kommentar_blir_tom_streng():
    f = ao_edit.funn_fra_rad({})
    assert f['comment'] == ''


def test_funn_fra_rad_kan_mates_rett_inn_i_bygg_save_body():
    """Oversettelsen og byggingen må passe sammen — ellers er den til ingen nytte."""
    rad = {'TaxonId': 4397, 'Quantity': '3', 'ActivityName': 'Stasjonær',
           'UniversalDate': '2026-10-25', 'SiteId': 362858,
           'SiteName': "<div class=''>Hylkje</div>"}
    body = ao_edit.bygg_save_body(ao_edit_form.lag_skjema(), ao_edit.funn_fra_rad(rad))
    assert _en(body, S + 'Activity') == '23'
    assert _en(body, 'selectedSiteName') == 'Hylkje'
    assert _en(body, S + 'StartDate') == '25.10.2026'


# ---------------------------------------------------------------------------
# Sesjonsfeil
# ---------------------------------------------------------------------------

def test_ao_edit_og_ao_sightings_deler_sesjonsunntak():
    """
    Regresjonsvakt. To klasser med samme navn i hver sin modul ser identiske ut i
    koden, men `except ao_edit.AoSessionExpired` ville stille latt
    `ao_sightings`-varianten passere — og brukeren fått en tom feilmelding i
    stedet for «logg inn på nytt». Det skjedde 27.10.2026.
    """
    from src import ao_sightings
    assert ao_edit.AoSessionExpired is ao_sightings.AoSessionExpired


def test_sesjonsunntak_har_lesbar_tekst():
    """`str(exc)` havner i API-svaret. Tom streng er ubrukelig for brukeren."""
    assert 'utløpt' in str(ao_edit.AoSessionExpired()).lower()


# ---------------------------------------------------------------------------
# Dupliserte name-attributter (AOs faktiske HTML)
# ---------------------------------------------------------------------------

DOBBEL_HTML = """<html><body><form id="report">
<input Name="SightingViewModel.TemporarySighting.Sighting.Quantity"
       name="TemporarySighting.Sighting.Quantity" type="text" value="3"/>
<select Name="SightingViewModel.TemporarySighting.Sighting.Activity"
        name="TemporarySighting.Sighting.Activity">
<option value="0"></option><option value="23">Stasjonær</option></select>
</form></body></html>"""


def test_forste_name_attributt_vinner():
    """
    AO rendrer hvert felt med BÅDE `Name="SightingViewModel.X"` og `name="X"`.
    Python lowercaser attributtnavn, så `dict(attrs)` lar den siste vinne og
    mister prefikset — og hele skjemaet postes under navn ASP.NET ikke binder.
    Nettleseren tar den første. Traff i praksis 27.10.2026.
    """
    felt, options = ao_edit.parse_edit_form(DOBBEL_HTML)
    navn = [n for n, _, _ in felt]
    assert S + 'Quantity' in navn
    assert 'TemporarySighting.Sighting.Quantity' not in navn
    assert S + 'Activity' in options


def test_options_leses_ut_tross_dobbelt_navn():
    _, options = ao_edit.parse_edit_form(DOBBEL_HTML)
    assert ('23', 'Stasjonær') in options[S + 'Activity']


def test_csrf_cookie_settes_naar_den_er_oppgitt():
    """
    Antiforgery krever at form-token og cookie-token er et par fra samme request.
    Skjemaet hentes i ett HTTP-kall og postes i et annet; uten at cookien bæres
    over svarer AO HTTP 500 uten forklaring. Traff i praksis 27.10.2026.
    """
    c = ao_edit._cookies('t', 'a', 'csrf-verdi')
    assert c['__RequestVerificationToken'] == 'csrf-verdi'


def test_csrf_cookie_utelates_naar_den_mangler():
    """En tom cookie er verre enn ingen — den ville overstyrt en AO satte selv."""
    assert '__RequestVerificationToken' not in ao_edit._cookies('t', 'a')
    assert '__RequestVerificationToken' not in ao_edit._cookies('t', 'a', None)
    assert '__RequestVerificationToken' not in ao_edit._cookies('t', 'a', '')


# ---------------------------------------------------------------------------
# Save-svaret: 302 er suksess, 200 er en avvisning
# ---------------------------------------------------------------------------

class _FalskRespons:
    def __init__(self, status, text=''):
        self.status_code = status
        self.text = text


class _FalskKlient:
    def __init__(self, respons):
        self._respons = respons
        self.kalt = False

    def post(self, *a, **kw):
        self.kalt = True
        return self._respons


def test_lagre_godtar_302_som_suksess():
    k = _FalskKlient(_FalskRespons(302))
    assert ao_edit.lagre(k, [('a', 'b')]).status_code == 302


def test_lagre_avviser_200_som_valideringsfeil():
    """
    ASP.NET MVC svarer 200 når modellbinding eller validering feilet — skjemaet
    re-rendres og INGENTING er lagret. Å godta 200 skjulte en avvist endring
    fullstendig: Save «gikk bra», men funnet var uendret. 27.10.2026.
    """
    html = ('<div class="validation-summary-errors"><ul>'
            '<li>Antall må være større enn 0</li></ul></div>')
    k = _FalskKlient(_FalskRespons(200, html))
    with pytest.raises(AoEditError, match='Antall må være større enn 0'):
        ao_edit.lagre(k, [('a', 'b')])


def test_lagre_sier_fra_selv_uten_lesbar_feilmelding():
    k = _FalskKlient(_FalskRespons(200, '<html>ingen feilmelding her</html>'))
    with pytest.raises(AoEditError, match='uten at noe ble lagret'):
        ao_edit.lagre(k, [('a', 'b')])


def test_lagre_rapporterer_andre_statuskoder():
    k = _FalskKlient(_FalskRespons(500))
    with pytest.raises(AoEditError, match='HTTP 500'):
        ao_edit.lagre(k, [('a', 'b')])


def test_valideringsfeil_plukker_feltfeil():
    html = '<span class="field-validation-error">Oppgi et tall mellom 1 og 100.</span>'
    assert 'tall mellom 1 og 100' in ao_edit._valideringsfeil(html)


def test_valideringsfeil_dedupliserer():
    html = ('<span class="field-validation-error">Samme feil</span>'
            '<span class="field-validation-error">Samme feil</span>')
    assert ao_edit._valideringsfeil(html) == 'Samme feil'


def test_valideringsfeil_avkoder_entiteter():
    html = '<span class="field-validation-error">Antall m&#229; v&aelig;re satt</span>'
    assert 'må være satt' in ao_edit._valideringsfeil(html)


def test_valideringsfeil_paa_ren_html_er_tom():
    assert ao_edit._valideringsfeil('<html><body>ok</body></html>') == ''


def test_valideringsfeil_navngir_feltet():
    """
    «Feltet er obligatorisk» uten feltnavn er ubrukelig — bodyen har 149 felt.
    `data-valmsg-for` sier hvilket, og prefikset kortes ned så meldingen er lesbar.
    """
    html = ('<span class="field-validation-error" '
            'data-valmsg-for="SightingViewModel.TemporarySighting.Sighting.Unit">'
            'Feltet er obligatorisk</span>')
    assert ao_edit._valideringsfeil(html) == 'Feltet er obligatorisk [Unit]'


def test_valideringsfeil_finner_feltet_uansett_attributtrekkefolge():
    """En valgfri gruppe i samme regex matchet alltid tomt. Derfor to steg."""
    html = ('<span data-valmsg-for="SightingViewModel.SelectedSite.Id" '
            'class="field-validation-error">Feltet er obligatorisk</span>')
    assert '[SelectedSite.Id]' in ao_edit._valideringsfeil(html)


def test_funn_ikke_funnet_er_vet_ikke_ikke_avvik():
    """
    «Fant ikke funnet» er IKKE bevis på at endringen feilet. AOs publiserte liste
    henger av og til etter en publisering. Å melde False her ga «Artsobservasjoner
    viser noe annet enn du ba om» på en endring som faktisk gikk gjennom —
    rapportert fra felt 27.10.2026 (musvåk → stasjonær).
    """
    res = ao_edit.bekreft(None, 1, FUNN, {'quantity': '7'}, hent_rad=lambda _: None)
    assert res['bekreftet'] is None
    assert res['avvik'] == []


def test_bekreft_proever_flere_ganger_foer_den_gir_opp(monkeypatch):
    """AO trenger av og til et øyeblikk — ett forsøk er for lite."""
    monkeypatch.setattr(ao_edit, 'BEKREFT_PAUSE_S', 0)
    forsok = {'n': 0}

    def treg(_):
        forsok['n'] += 1
        return _rad(Quantity='7') if forsok['n'] >= 2 else None

    res = ao_edit.bekreft(None, 1, FUNN, {'quantity': '7'}, hent_rad=treg)
    assert forsok['n'] == 2
    assert res['bekreftet'] is True


def test_bekreft_gir_seg_etter_oppgitt_antall_forsok(monkeypatch):
    monkeypatch.setattr(ao_edit, 'BEKREFT_PAUSE_S', 0)
    forsok = {'n': 0}

    def alltid_tom(_):
        forsok['n'] += 1
        return None

    res = ao_edit.bekreft(None, 1, FUNN, {}, hent_rad=alltid_tom)
    assert forsok['n'] == ao_edit.BEKREFT_FORSOK
    assert res['bekreftet'] is None


def test_bekreft_treffer_paa_forste_forsok_uten_aa_vente(monkeypatch):
    """Normaltilfellet skal ikke betale for retry-logikken."""
    monkeypatch.setattr(ao_edit, 'BEKREFT_PAUSE_S', 99)   # ville hengt om den sov
    forsok = {'n': 0}

    def straks(_):
        forsok['n'] += 1
        return _rad()

    res = ao_edit.bekreft(None, 1, FUNN, {}, hent_rad=straks)
    assert forsok['n'] == 1
    assert res['bekreftet'] is True


# ---------------------------------------------------------------------------
# Artsendring (etterbestemmelse)
# ---------------------------------------------------------------------------

def test_artsendring_settes_i_bodyen():
    """Gransanger → løvsanger. `Taxon` sendes én gang, med den nye ID-en."""
    body = _body(endringer={'taxon_id': '4472'})
    assert _verdier(body, S + 'Taxon') == ['4472']


def test_artsendring_rorer_ikke_antall_og_aktivitet():
    """En etterbestemmelse skal ikke dra med seg andre felt."""
    body = _body(endringer={'taxon_id': '4472'})
    assert _en(body, S + 'Quantity') == '3'
    assert _en(body, S + 'Activity') == '23'


def test_artsgruppe_folger_ikke_med_artsendringen():
    """
    `Taxon_speciesgroupid` står fast på 8 (fugler). Frontend filtrerer søket til
    samme gruppe, så en artsendring innenfor fugler er trygg — men det er verdt
    en vakt her, siden et bytte til en annen gruppe ville blitt sendt med feil ID.
    """
    body = _body(endringer={'taxon_id': '4472'})
    assert _en(body, 'selectedSiteSpeciesGroupId') == '8'


def test_bekreft_godtar_endret_art():
    res = ao_edit.bekreft(None, 1, FUNN, {'taxon_id': '4472'},
                          hent_rad=lambda _: _rad(TaxonId=4472))
    assert res['bekreftet'] is True


def test_bekreft_fanger_at_arten_IKKE_ble_endret():
    res = ao_edit.bekreft(None, 1, FUNN, {'taxon_id': '4472'},
                          hent_rad=lambda _: _rad(TaxonId=4397))
    assert res['bekreftet'] is False
    assert 'Art' in res['avvik'][0]


def test_art_og_antall_kan_endres_samtidig():
    body = _body(endringer={'taxon_id': '4472', 'quantity': '9'})
    assert _verdier(body, S + 'Taxon') == ['4472']
    assert _en(body, S + 'Quantity') == '9'


# ---------------------------------------------------------------------------
# rediger_atomisk(): kjeder åpning og lagring i ett kall, med nødutgang
# ---------------------------------------------------------------------------

def test_rediger_atomisk_kjeder_aapning_og_lagring(monkeypatch):
    kalt = {}

    def falsk_aapning(client, sighting_id, funn):
        kalt['aapnet'] = (client, sighting_id, funn)
        return {'html': '<form>ÅPNET</form>', 'csrfCookie': 'cc'}

    def falsk_lagring(client, sighting_id, html, funn, endringer, hent_rad=None):
        kalt['lagret'] = (client, sighting_id, html, funn, endringer, hent_rad)
        return {'bekreftet': True, 'ao': {}, 'avvik': []}

    monkeypatch.setattr(ao_edit, 'aapne_for_redigering', falsk_aapning)
    monkeypatch.setattr(ao_edit, 'lagre_og_publiser', falsk_lagring)

    res = ao_edit.rediger_atomisk('klient', 1, FUNN, {'quantity': '4'}, hent_rad='hent')

    assert res == {'bekreftet': True, 'ao': {}, 'avvik': []}
    assert kalt['aapnet'] == ('klient', 1, FUNN)
    # Lagringen må bruke HTML-en fra åpningen, ikke noe kalleren selv har liggende.
    assert kalt['lagret'] == ('klient', 1, '<form>ÅPNET</form>', FUNN, {'quantity': '4'}, 'hent')


def test_rediger_atomisk_publiserer_tilbake_ved_feil_under_aapning(monkeypatch):
    """
    `aapne_for_redigering()` unpublisher funnet FØR den selv kan feile (f.eks. et
    manglende påkrevd felt i parse_edit_form()). Uten nødutgangen her ville funnet
    blitt liggende usynlig med ingen vei tilbake.
    """
    kalt = {'publisert_tilbake': False}

    def feiler(client, sighting_id, funn):
        raise AoEditError('simulert feil ved åpning')

    def falsk_publiser_tilbake(client, sighting_id):
        kalt['publisert_tilbake'] = True

    monkeypatch.setattr(ao_edit, 'aapne_for_redigering', feiler)
    monkeypatch.setattr(ao_edit, 'publiser_tilbake', falsk_publiser_tilbake)

    with pytest.raises(AoEditError, match='simulert feil ved åpning'):
        ao_edit.rediger_atomisk('klient', 1, FUNN, {})

    assert kalt['publisert_tilbake'] is True


def test_rediger_atomisk_rapporterer_original_feil_selv_om_tilbakepublisering_feiler(monkeypatch):
    """
    Går BÅDE åpningen og nødutgangen galt, skal brukeren få vite om det FØRSTE —
    det er den hun kan handle på («sjekk Kontrollér funn»). Nødutgangens egen feil
    logges (se `ao_edit.rediger_atomisk()`), men skal ikke overskygge originalen.
    """
    def feiler(client, sighting_id, funn):
        raise AoEditError('original feil')

    def feiler_ogsaa(client, sighting_id):
        raise RuntimeError('publiser_tilbake feilet også')

    monkeypatch.setattr(ao_edit, 'aapne_for_redigering', feiler)
    monkeypatch.setattr(ao_edit, 'publiser_tilbake', feiler_ogsaa)

    with pytest.raises(AoEditError, match='original feil'):
        ao_edit.rediger_atomisk('klient', 1, FUNN, {})


def test_avvik_etter_lagring_logger_hva_som_ble_sendt(monkeypatch, caplog):
    """
    «AO har 200, du ba om 670» (04.12.2026) kunne ikke etterforskes: loggen sa bare
    `bekreftet=False`. Nå logges de avgjørende feltene vi sendte, men aldri CSRF-tokenet.
    """
    monkeypatch.setattr(ao_edit, 'lagre', lambda client, body: None)
    monkeypatch.setattr(ao_edit, 'temp_id_for', lambda client, sid: 99)
    monkeypatch.setattr(ao_edit, 'publiser', lambda client, ider: None)
    monkeypatch.setattr(ao_edit, 'bekreft', lambda *a, **kw: {
        'bekreftet': False, 'ao': {'Quantity': '200'},
        'avvik': ['Antall: ba om 670, AO har 200']})

    with caplog.at_level('WARNING', logger='fugleobs'):
        res = ao_edit.lagre_og_publiser('klient', 1, ao_edit_form.lag_skjema(), FUNN,
                                        {'quantity': '670'}, hent_rad='hent')

    assert res['bekreftet'] is False
    linje = next(r.getMessage() for r in caplog.records if 'AO-EDIT-DIAGNOSE' in r.getMessage())
    assert f"('{S}Quantity', '670')" in linje
    assert 'AO har 200' in linje
    assert 'RequestVerificationToken' not in linje


# ---------------------------------------------------------------------------
# Flagg: usikker artsbestemming, ikke spontan, interessant kommentar
# ---------------------------------------------------------------------------

def test_flagg_urort_sendes_som_i_skjemaet():
    """Ingen flagg-endring: avkrysset `true`+`false`, uavkrysset bare `false`."""
    body = _body(html=ao_edit_form.lag_skjema(flagg_paa=('NoteOfInterest',)))
    assert _verdier(body, S + 'NoteOfInterest') == ['true', 'false']
    assert _verdier(body, S + 'UnsureDetermination') == ['false']


def test_flagg_kan_settes_paa():
    body = _body(endringer={'flagg': {'interesting': True, 'uncertain': True}})
    assert _verdier(body, S + 'NoteOfInterest') == ['true', 'false']
    assert _verdier(body, S + 'UnsureDetermination') == ['true', 'false']
    assert _verdier(body, S + 'Unspontaneous') == ['false']


def test_flagg_kan_slaas_av():
    body = _body(html=ao_edit_form.lag_skjema(flagg_paa=('Unspontaneous', 'NoteOfInterest')),
                 endringer={'flagg': {'notSpontaneous': False}})
    assert _verdier(body, S + 'Unspontaneous') == ['false']
    assert _verdier(body, S + 'NoteOfInterest') == ['true', 'false']


def test_ikke_gjenfunnet_roeres_ikke():
    body = _body(html=ao_edit_form.lag_skjema(flagg_paa=('NotRecovered',)),
                 endringer={'flagg': {'interesting': True}})
    assert _verdier(body, S + 'NotRecovered') == ['true', 'false']


@pytest.mark.parametrize('flagg', [{}, {'ukjent': True}, {'interesting': 'true'}, ['interesting']])
def test_ugyldige_flagg_avvises(flagg):
    with pytest.raises(AoEditError):
        _body(endringer={'flagg': flagg})


def test_manglende_flaggfelt_kaster_framfor_aa_gjette():
    html = ao_edit_form.lag_skjema().replace(
        f'<input name="{S}NoteOfInterest" type="hidden" value="false"/>', '')
    with pytest.raises(AoEditError, match='NoteOfInterest'):
        _body(html=html, endringer={'flagg': {'interesting': True}})


def test_flagg_leses_fra_rad():
    rad = _rad(UnsureDetermination=True, Unspontaneous='False',
               CommentIconHtml="<span class='UI-Icon-16 UI-Icon-16-SpecialInfo commenticon'></span>")
    assert ao_edit.flagg_fra_rad(rad) == {
        'uncertain': True, 'notSpontaneous': False, 'interesting': True}


def test_blaa_ikon_er_ikke_interessant_og_manglende_felt_er_ukjent():
    rad = _rad(CommentIconHtml="<span class='UI-Icon-16 UI-Icon-16-Info commenticon'></span>")
    assert ao_edit.flagg_fra_rad(rad) == {
        'uncertain': None, 'notSpontaneous': None, 'interesting': False}


def test_bekreft_ser_satt_flagg():
    funn = dict(FUNN, flagg={'uncertain': False, 'notSpontaneous': False, 'interesting': False})
    res = ao_edit.bekreft(None, 1, funn, {'flagg': {'interesting': True}},
                          hent_rad=lambda _: _rad(
                              UnsureDetermination=False, Unspontaneous=False,
                              CommentIconHtml="<span class='UI-Icon-16-SpecialInfo'></span>"))
    assert res['bekreftet'] is True


def test_bekreft_fanger_urort_flagg_som_forsvant():
    """Et flagg som nulles ved lagring av noe annet skal gi avvik, ikke passere."""
    funn = dict(FUNN, flagg={'uncertain': True, 'notSpontaneous': False, 'interesting': True})
    res = ao_edit.bekreft(None, 1, funn, {'quantity': '3'},
                          hent_rad=lambda _: _rad(
                              UnsureDetermination=False, Unspontaneous=False,
                              CommentIconHtml="<span class='UI-Icon-16-Info'></span>"))
    assert res['bekreftet'] is False
    assert any('Usikker' in a for a in res['avvik'])
    assert any('Interessant' in a for a in res['avvik'])
