"""Når AO bare publiserer en del av sendingen: hvilke funn, og hvorfor."""
from src.ao_import_httpx import _describe_held_back, _les_holdt_rad, _publiserte_nr

# Slik AO svarte i prod 01.01.2027
RINGGAS = {
    'TemporarySightingId': 1,
    'TaxonName': ("<div class=' val_error '>m&#248;rkbuket ringg&#229;s<div class='val_messages'><ul class='val_messages_ul'>"
                  "<li class='val_error_li'>Angitt art ugyldig. Gyldige verdier for art finnes i Rapportere - "
                  "Rapporteringsskjemaet i feltet for Artsnavn.</li><li class='val_error_li'>Feltet er obligatorisk</li>"
                  "</ul></div></div>"),
    'SearchableStartDate': '01.01.2027',
    'TimePresentation': "<div class=''>12:00</div><div>-</div><div class=''>12:00</div>",
}


def _rad(art, fra, til, **ekstra):
    return {'TaxonName': art, 'SearchableStartDate': '01.01.2027',
            'TimePresentation': f"<div class=''>{fra}</div><div>-</div><div class=''>{til}</div>", **ekstra}


def _obs(art, tid='12:00', **ekstra):
    return {'species': {'taxonName': art}, 'count': 1, 'timestamp': f'2027-01-01T{tid}:00', **ekstra}


def _publisert(observasjoner, rader, held_back=None, unmatched=()):
    return _publiserte_nr(observasjoner, rader, [_les_holdt_rad(r) for r in rader],
                          len(rader) if held_back is None else held_back, unmatched)


def test_avvist_art_gir_kode_og_ren_tekst():
    rad = _les_holdt_rad(RINGGAS)
    assert (rad['art'], rad['kode'], rad['tekst'], rad['tider']) == ('mørkbuket ringgås', 'art', '', ['12:00', '12:00'])
    assert _describe_held_back([rad]) == 'mørkbuket ringgås 01.01.2027 12:00 (AO godtok ikke artsnavnet)'


def test_andre_grunner():
    assert _les_holdt_rad(_rad('havørn', '12:30', '00:00'))['kode'] == 'tid'
    assert _les_holdt_rad(_rad('sangsvane', '13:05', '13:05'))['kode'] == 'ukjent'
    rad = _les_holdt_rad(_rad('sangsvane', '13:05', '13:05',
                              Quantity="<ul><li class='val_error_li'>Ugyldig verdi: ikke et heltall</li></ul>"))
    assert (rad['kode'], rad['tekst']) == ('ao', 'Ugyldig verdi: ikke et heltall')


def test_de_andre_funnene_regnes_som_publisert():
    obs = [_obs('gråmåke'), _obs('sangsvane'), _obs('sangsvane', '12:05')]
    assert _publisert(obs, [_rad('sangsvane', '12:00', '12:00')]) == [0, 2]


def test_underart_gjenkjennes_paa_aos_navn():
    obs = [_obs('gråmåke'), _obs('mørkbuket ringgås')]
    assert _publisert(obs, [_rad('ringgås, underarten bernicla', '12:00', '12:00')]) == [0]


def test_to_like_funn_merkes_ikke_naar_ett_ble_liggende():
    obs = [_obs('gråmåke', placeId=1), _obs('gråmåke', placeId=2), _obs('ørn')]
    assert _publisert(obs, [_rad('gråmåke', '12:00', '12:00')]) == [2]


def test_markoren_skiller_like_funn():
    obs = [_obs('gråmåke', _importMarker='#imp-a'), _obs('gråmåke', _importMarker='#imp-b')]
    assert _publisert(obs, [_rad('gråmåke', '12:00', '12:00', PrivateCommentLong='#imp-b')]) == [0]


def test_usikkert_svar_merker_ingenting():
    obs = [_obs('gråmåke'), _obs('ørn')]
    assert _publisert(obs, [_rad('helt annen art', '12:00', '12:00')]) is None
    assert _publisert(obs, [], held_back=1) is None
    assert _publisert(obs, [_rad('ørn', '12:00', '12:00')], held_back=2) is None


def test_funn_som_ikke_ble_gjenfunnet_merkes_ikke():
    obs = [_obs('gråmåke'), _obs('ørn'), _obs('rype')]
    assert _publisert(obs, [_rad('ørn', '12:00', '12:00')], unmatched=['rype']) == [0]
