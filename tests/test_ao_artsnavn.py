"""Det appen lar brukeren velge, skal AO ta imot. Se docs/underarter-ao-navn.md."""
import json

from src.ao_artsnavn import ARTSFIL, ao_artsnavn
from src.ao_import import observations_to_csv
from src.species_sync import tilpass_til_ao


def _artsnavn_i_csv(species):
    return observations_to_csv([{'species': species, 'count': 1}]).splitlines()[1].split('\t')[0]


def test_underart_sendes_med_aos_navn():
    # Avvist av AO 01.01.2027, 11.11.2026 og 08.11.2026 («Angitt art ugyldig»)
    for navn, takson, ao in (('mørkbuket ringgås', 3492, 'ringgås, underarten bernicla'),
                             ('sibirgransanger', 4461, 'gransanger, underarten tristis'),
                             ('grønlandsk tundragås', 3470, 'tundragås, underarten flavirostris')):
        assert _artsnavn_i_csv({'taxonName': navn, 'taxonId': takson}) == ao
        assert _artsnavn_i_csv({'taxonName': navn}) == ao
        assert _artsnavn_i_csv(navn) == ao


def test_underart_uten_eget_navn_blir_ikke_sendt_som_hovedarten():
    # Eldre appversjoner lagret hovedartens navn sammen med underartens ID
    assert _artsnavn_i_csv({'taxonName': 'sildemåke', 'taxonId': 3687}) == 'sildemåke, underarten intermedius'


def test_vanlige_arter_og_ukjente_navn_er_uendret():
    assert _artsnavn_i_csv({'taxonName': 'gråmåke', 'taxonId': '3677'}) == 'gråmåke'
    assert _artsnavn_i_csv({'taxonName': 'svartkråke', 'taxonId': 4166}) == 'svartkråke'
    assert ao_artsnavn({'taxonName': 'rødrev', 'taxonId': 47}) == 'rødrev'
    assert ao_artsnavn(None) == ''


def test_alt_i_artslista_har_ao_id_og_underartene_ao_navn():
    arter = json.loads(ARTSFIL.read_text(encoding='utf-8'))
    for art in arter:
        assert art.get('taxonId'), f'AO kjenner ikke {art["norwegian"]}'
        for sub in art['subspecies']:
            assert sub.get('taxonId') and sub.get('aoNavn'), f'AO kjenner ikke {sub}'
            assert sub['norwegian'] not in ('nan', art['norwegian']), sub


def _ao(ekstra):
    return [{'taxonId': i, 'nameNob': f'fyll {i}', 'antallFunn': 0} for i in range(10_000, 11_100)] + ekstra


def test_synken_fjerner_det_ao_ikke_har_og_legger_til_det_som_mangler():
    arter = [
        {'norwegian': 'ringgås', 'latin': 'Branta bernicla', 'taxonId': 1, 'nameNno': 'ringgås', 'subspecies': [
            {'norwegian': 'mørkbuket ringgås', 'taxonId': 2}, {'norwegian': 'nan', 'taxonId': None}]},
        {'norwegian': 'finnes ikke', 'latin': 'A b', 'taxonId': None, 'subspecies': []},
    ]
    ao = _ao([{'taxonId': 1, 'nameNob': 'ringgås', 'antallFunn': 9},
              {'taxonId': 2, 'nameNob': 'ringgås, underarten bernicla', 'antallFunn': 5},
              {'taxonId': 3, 'nameNob': 'ringgås, underarten hrota', 'antallFunn': 4}])
    ut = tilpass_til_ao(arter, ao)
    assert [a['norwegian'] for a in ut] == ['ringgås']
    assert [(s['norwegian'], s['aoNavn']) for s in ut[0]['subspecies']] == [
        ('mørkbuket ringgås', 'ringgås, underarten bernicla'),
        ('ringgås, underarten hrota', 'ringgås, underarten hrota')]


def test_ufullstendig_svar_fra_ao_sletter_ingenting():
    arter = [{'norwegian': 'ringgås', 'taxonId': None, 'subspecies': []}]
    assert tilpass_til_ao(arter, [{'taxonId': 9, 'nameNob': 'x', 'antallFunn': 0}]) == arter


def test_ao3_godtar_underarten_under_navnet_vi_viser(monkeypatch):
    from src import ao3_import
    monkeypatch.setattr(ao3_import, '_ao3_art', lambda _: {
        'vernacularName': {'name': 'ringgås, underarten bernicla'}, 'speciesGroupId': 8})
    monkeypatch.setattr(ao3_import, '_verdilister', lambda: ({'': 0}, {'': 0}, {'': 0}))
    felter = ao3_import._prepare({'species': {'taxonName': 'mørkbuket ringgås', 'taxonId': 3492},
                                  'placeId': 1, 'count': 1, 'timestamp': '2027-01-01T12:00:00'})
    assert felter['taxonId'] == 3492
