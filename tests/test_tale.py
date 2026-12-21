"""Talekommandoer (POC): tolkingen av Gemini-svaret i src/tale.py."""

import json

import httpx
import pytest

from src import tale


class _Svar:
    def __init__(self, status, data):
        self.status_code = status
        self._data = data

    def json(self):
        return self._data


def _gemini(tekst):
    return {'candidates': [{'content': {'parts': [{'text': tekst}]}}]}


def _klient(svar):
    kall = []

    class Klient:
        def __init__(self, *a, **k):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

        def post(self, url, json=None, headers=None):
            kall.append((url, json))
            return svar.pop(0)

    return Klient, kall


def test_tolker_kommandoer(monkeypatch):
    innhold = {'hort': 'ny lokasjon solheimsviken to gråmåke næringssøkende', 'kommandoer': [
        {'type': 'lokasjon', 'navn': 'Solheimsviken'},
        {'type': 'art', 'art': 'gråmåke', 'antall': 2, 'aktivitet': 'Næringssøkende'},
    ]}
    Klient, kall = _klient([_Svar(200, _gemini(json.dumps(innhold)))])
    monkeypatch.setattr(httpx, 'Client', Klient)
    svar = tale.tolk(b'lyd', 'audio/webm', ['Næringssøkende'], 'nokkel')
    assert svar['kommandoer'] == innhold['kommandoer']
    instruks = kall[0][1]['systemInstruction']['parts'][0]['text']
    assert 'gråmåke' in instruks and 'Næringssøkende' in instruks


def test_neste_modell_ved_feil(monkeypatch):
    Klient, kall = _klient([_Svar(503, {}), _Svar(200, _gemini('{"hort": "", "kommandoer": []}'))])
    monkeypatch.setattr(httpx, 'Client', Klient)
    monkeypatch.setattr(tale, 'MODELLER', ['a', 'b'])
    monkeypatch.setattr(tale, 'RESERVEMODELL', '')
    assert tale.tolk(b'lyd', 'audio/webm', [], 'n')['modell'] == 'b'
    assert len(kall) == 2


def test_ingen_modell_svarer(monkeypatch):
    Klient, _ = _klient([_Svar(500, {})])
    monkeypatch.setattr(httpx, 'Client', Klient)
    monkeypatch.setattr(tale, 'MODELLER', ['a'])
    with pytest.raises(RuntimeError):
        tale.tolk(b'lyd', 'audio/webm', [], 'n')


def test_artslista_er_lastet():
    navn = tale.artsnavn()
    assert 'gråmåke' in navn and len(navn) > 300


def test_artslista_er_sortert_etter_hvor_vanlig_arten_er():
    navn = tale.artsnavn()
    # Kjøttmeis (600 000+ funn) skal stå foran mestersanger (en håndfull)
    assert navn.index('kjøttmeis') < navn.index('mestersanger')


def test_instruksen_har_fire_kategorier_etter_antall_funn(monkeypatch):
    Klient, kall = _klient([_Svar(200, _gemini('{"hort": "", "kommandoer": []}'))])
    monkeypatch.setattr(tale, 'RESERVEMODELL', '')
    monkeypatch.setattr(httpx, 'Client', Klient)
    tale.tolk(b'lyd', 'audio/webm', [], 'nokkel')
    instruks = kall[0][1]['systemInstruction']['parts'][0]['text']
    svaert, rest = instruks.split('Svært vanlige arter:')[1].split('\nVanlige arter:')
    vanlige, rest = rest.split('Uvanlige arter:')
    uvanlige, sjeldne = rest.split('Sjeldne arter:')
    assert 'kjøttmeis' in svaert and 'gråspett' in vanlige and 'gråspett' not in svaert
    assert 'mestersanger' in sjeldne and 'mestersanger' not in uvanlige


def test_stedsnavn_i_naerheten_og_flytt_til_i_instruksen(monkeypatch):
    Klient, kall = _klient([_Svar(200, _gemini('{"hort": "", "kommandoer": []}'))])
    monkeypatch.setattr(tale, 'RESERVEMODELL', '')
    monkeypatch.setattr(httpx, 'Client', Klient)
    tale.tolk(b'lyd', 'audio/webm', [], 'nokkel', lokaliteter=['Solheimsviken', 'Nordnes'])
    instruks = kall[0][1]['systemInstruction']['parts'][0]['text']
    assert 'Solheimsviken, Nordnes' in instruks
    for frase in ('bytt lokasjon til', 'flytt til', 'gå til'):
        assert frase in instruks


def test_tolk_gir_tokens_og_tid_til_regnskapet(monkeypatch):
    data = _gemini(json.dumps({'hort': 'to gråmåke', 'kommandoer': []}))
    data['usageMetadata'] = {'promptTokenCount': 3000, 'candidatesTokenCount': 25}
    Klient, _ = _klient([_Svar(200, data)])
    monkeypatch.setattr(httpx, 'Client', Klient)
    monkeypatch.setattr(tale, 'RESERVEMODELL', '')
    svar = tale.tolk(b'lyd', 'audio/webm', [], 'n')
    assert svar['bruk']['inn'] == 3000 and svar['bruk']['ut'] == 25 and svar['bruk']['ms'] >= 0


def test_tomt_svar_proves_med_reservemodellen(monkeypatch):
    """Feltfunn 09.12.2026: den billige modellen hørte en undertekstfil i stedet for kommandoen."""
    tomt = _gemini(json.dumps({'hort': '00:01.000 --> 00:04.000: og da må vi også legge til en video',
                               'kommandoer': []}))
    tomt['usageMetadata'] = {'promptTokenCount': 900, 'candidatesTokenCount': 20,
                             'promptTokensDetails': [{'modality': 'TEXT', 'tokenCount': 800},
                                                     {'modality': 'AUDIO', 'tokenCount': 112}]}
    riktig = _gemini(json.dumps({'hort': 'gå til oslo s og legg til en bydue', 'kommandoer': [
        {'type': 'lokasjon', 'navn': 'Oslo S'}, {'type': 'leggtil', 'art': 'bydue', 'antall': 1}]}))
    riktig['usageMetadata'] = {'promptTokenCount': 900, 'candidatesTokenCount': 40}
    Klient, kall = _klient([_Svar(200, tomt), _Svar(200, riktig)])
    monkeypatch.setattr(httpx, 'Client', Klient)
    monkeypatch.setattr(tale, 'MODELLER', ['billig'])
    monkeypatch.setattr(tale, 'RESERVEMODELL', 'sterk')
    svar = tale.tolk(b'lyd', 'audio/mp4', [], 'n')
    assert svar['modell'] == 'sterk'
    assert [k['type'] for k in svar['kommandoer']] == ['lokasjon', 'leggtil']
    assert '/billig:' in kall[0][0] and '/sterk:' in kall[1][0]
    # Begge kallene til regnskapet, og lengden på lyden fra det første
    assert [f['modell'] for f in svar['forsok']] == ['billig', 'sterk']
    assert svar['forsok'][0]['lydsek'] == 4.5
    assert svar['bruk']['modell'] == 'sterk' and svar['bruk']['ut'] == 40


def test_reservemodellen_brukes_ikke_naar_kommandoer_ble_funnet(monkeypatch):
    Klient, kall = _klient([_Svar(200, _gemini(json.dumps(
        {'hort': 'en kråke', 'kommandoer': [{'type': 'art', 'art': 'kråke'}]})))])
    monkeypatch.setattr(httpx, 'Client', Klient)
    monkeypatch.setattr(tale, 'MODELLER', ['billig'])
    monkeypatch.setattr(tale, 'RESERVEMODELL', 'sterk')
    assert tale.tolk(b'lyd', 'audio/mp4', [], 'n')['modell'] == 'billig'
    assert len(kall) == 1


def test_feilende_reserve_beholder_forste_svar(monkeypatch):
    Klient, _ = _klient([_Svar(200, _gemini('{"hort": "mumling", "kommandoer": []}')), _Svar(503, {})])
    monkeypatch.setattr(httpx, 'Client', Klient)
    monkeypatch.setattr(tale, 'MODELLER', ['billig'])
    monkeypatch.setattr(tale, 'RESERVEMODELL', 'sterk')
    svar = tale.tolk(b'lyd', 'audio/mp4', [], 'n')
    assert svar['modell'] == 'billig' and svar['hort'] == 'mumling'


@pytest.mark.parametrize('inn, ut', [
    ('00:01.000 --> 00:04.000: og da må vi også legge til en video', 'og da må vi også legge til en video'),
    ('00:00,500 --> 00:02,100 to gråmåke', 'to gråmåke'),
    ('1:02:03.4 hei', 'hei'),
    ('legg til 2 gråmåker', 'legg til 2 gråmåker'),
    ('klokka 12:30 så vi to kråker', 'klokka 12:30 så vi to kråker'),
    (None, ''),
])
def test_rens_hort_fjerner_tidskoder(inn, ut):
    assert tale.rens_hort(inn) == ut


def test_lydsekunder():
    assert tale.lydsekunder({'promptTokensDetails': [{'modality': 'AUDIO', 'tokenCount': 50}]}) == 2.0
    assert tale.lydsekunder({}) is None


def test_ukjent_art_proves_med_reserven_og_merknad(monkeypatch):
    """Feltfunn 09.12.2026: modellen svarte «gråspov», som ikke finnes, og resten gikk tapt."""
    feil = _gemini(json.dumps({'hort': 'en gråspov og to svartbak', 'kommandoer': [
        {'type': 'leggtil', 'art': 'gråspov', 'antall': 1}, {'type': 'art', 'art': 'svartbak', 'antall': 2}]}))
    riktig = _gemini(json.dumps({'hort': 'en storspove og to svartbak', 'kommandoer': [
        {'type': 'leggtil', 'art': 'storspove', 'antall': 1}, {'type': 'art', 'art': 'svartbak', 'antall': 2}]}))
    Klient, kall = _klient([_Svar(200, feil), _Svar(200, riktig)])
    monkeypatch.setattr(httpx, 'Client', Klient)
    monkeypatch.setattr(tale, 'MODELLER', ['billig'])
    monkeypatch.setattr(tale, 'RESERVEMODELL', 'sterk')
    svar = tale.tolk(b'lyd', 'audio/mp4', [], 'n')
    assert svar['modell'] == 'sterk'
    assert [k['art'] for k in svar['kommandoer']] == ['storspove', 'svartbak']
    assert svar['forslag'] == {}
    merknad = kall[1][1]['contents'][0]['parts'][-1]['text']
    assert '«gråspov»' in merknad
    assert len(kall[0][1]['contents'][0]['parts']) == 2  # første kall uten merknad


def test_ukjent_art_som_reserven_heller_ikke_finner_gir_forslag(monkeypatch):
    svar_ = _gemini(json.dumps({'hort': 'en gråspov', 'kommandoer': [{'type': 'art', 'art': 'gråspov', 'antall': 1}]}))
    Klient, _ = _klient([_Svar(200, svar_), _Svar(200, svar_)])
    monkeypatch.setattr(httpx, 'Client', Klient)
    monkeypatch.setattr(tale, 'MODELLER', ['billig'])
    monkeypatch.setattr(tale, 'RESERVEMODELL', 'sterk')
    svar = tale.tolk(b'lyd', 'audio/mp4', [], 'n')
    assert 'småspove' in svar['forslag']['gråspov']


def test_kjente_arter_gir_ingen_reserve_og_ingen_forslag(monkeypatch):
    Klient, kall = _klient([_Svar(200, _gemini(json.dumps(
        {'hort': 'to svartbak', 'kommandoer': [{'type': 'art', 'art': 'svartbak', 'antall': 2}]})))])
    monkeypatch.setattr(httpx, 'Client', Klient)
    monkeypatch.setattr(tale, 'MODELLER', ['billig'])
    monkeypatch.setattr(tale, 'RESERVEMODELL', 'sterk')
    svar = tale.tolk(b'lyd', 'audio/mp4', [], 'n')
    assert len(kall) == 1 and svar['forslag'] == {}


def test_ukjente_arter_og_artsforslag():
    assert tale.ukjente_arter([{'type': 'art', 'art': 'gråspov'}, {'type': 'art', 'art': 'Svartbak'},
                               {'type': 'lokasjon', 'navn': 'Gråspov'}]) == ['gråspov']
    assert tale.artsforslag('storspov')[0] == 'storspove'


@pytest.mark.parametrize('inn, ut', [
    ('gråspurver', 'gråspurv'), ('gråspurvene', 'gråspurv'), ('hettemåker', 'hettemåke'),
    ('kråkene', 'kråke'), ('kjøttmeiser', 'kjøttmeis'), ('Gråspurv', 'gråspurv'),
    ('gråspov', 'gråspov'),  # ikke en bøyning av noe i lista: urørt, til reserven
])
def test_rett_boyning(inn, ut):
    assert tale.rett_boyning(inn) == ut


def test_boyd_artsnavn_rettes_uten_reserve(monkeypatch):
    """Feltfunn 09.12.2026: «gråspurver» kostet et reservekall på 11 s."""
    Klient, kall = _klient([_Svar(200, _gemini(json.dumps({'hort': 'to gråspurver', 'kommandoer': [
        {'type': 'leggtil', 'art': 'gråspurver', 'antall': 2}]})))])
    monkeypatch.setattr(httpx, 'Client', Klient)
    monkeypatch.setattr(tale, 'MODELLER', ['billig'])
    monkeypatch.setattr(tale, 'RESERVEMODELL', 'sterk')
    svar = tale.tolk(b'lyd', 'audio/mp4', [], 'n')
    assert len(kall) == 1 and svar['kommandoer'][0]['art'] == 'gråspurv'


def test_reserven_tenker_lite_og_grunnen_logges(monkeypatch):
    tomt = _gemini('{"hort": "", "kommandoer": []}')
    Klient, kall = _klient([_Svar(200, tomt), _Svar(200, tomt)])
    monkeypatch.setattr(httpx, 'Client', Klient)
    monkeypatch.setattr(tale, 'MODELLER', ['billig'])
    monkeypatch.setattr(tale, 'RESERVEMODELL', 'sterk')
    svar = tale.tolk(b'lyd', 'audio/mp4', [], 'n')
    assert 'thinkingConfig' not in kall[0][1]['generationConfig']
    assert kall[1][1]['generationConfig']['thinkingConfig'] == {'thinkingLevel': 'low'}
    assert [f['grunn'] for f in svar['forsok']] == [None, 'tomt svar']


@pytest.mark.parametrize('hort', [
    'gå til nærmeste plass', 'gå til nærmeste lokalitet', 'gå til nærmeste lokasjon',
    'gå til nærmeste', 'sett lokasjon nærmeste', 'flytt til nærmest', 'gå til nermeste plass',
    'nærmeste lokasjon',
])
def test_naermeste_overstyrer_gjettet_stedsnavn(hort):
    """Modellen valgte et navn fra stedslista i stedet for GPS-nærmeste (feltfunn 13.12.2026)."""
    resultat = {'hort': hort, 'kommandoer': [{'type': 'lokasjon', 'navn': 'Nordnes', 'naermeste': False}]}
    tale.rett_naermeste(resultat)
    assert resultat['kommandoer'] == [{'type': 'lokasjon', 'navn': None, 'naermeste': True}]


def test_naermeste_legges_til_naar_modellen_ga_tomt_svar():
    resultat = {'hort': 'gå til nærmeste plass', 'kommandoer': []}
    tale.rett_naermeste(resultat)
    assert resultat['kommandoer'][0]['naermeste'] is True


def test_naermeste_som_navn_blir_gps():
    resultat = {'hort': '', 'kommandoer': [{'type': 'lokasjon', 'navn': 'Nærmeste plass', 'naermeste': False}]}
    tale.rett_naermeste(resultat)
    assert resultat['kommandoer'][0] == {'type': 'lokasjon', 'navn': None, 'naermeste': True}


def test_naermeste_rorer_ikke_vanlige_kommandoer():
    resultat = {'hort': 'gå til nordnes to gråmåke', 'kommandoer': [
        {'type': 'lokasjon', 'navn': 'Nordnes', 'naermeste': False},
        {'type': 'art', 'art': 'gråmåke', 'antall': 2}]}
    tale.rett_naermeste(resultat)
    assert resultat['kommandoer'][0]['navn'] == 'Nordnes'
    assert len(resultat['kommandoer']) == 2


def test_gaa_til_naermeste_gir_ingen_reserve(monkeypatch):
    innhold = {'hort': 'gå til nærmeste lokalitet', 'kommandoer': []}
    Klient, kall = _klient([_Svar(200, _gemini(json.dumps(innhold)))])
    monkeypatch.setattr(httpx, 'Client', Klient)
    monkeypatch.setattr(tale, 'MODELLER', ['a'])
    svar = tale.tolk(b'lyd', 'audio/webm', [], 'nokkel')
    assert len(kall) == 1
    assert svar['kommandoer'][0]['naermeste'] is True


def test_lokasjon_sagt_etter_artene_flyttes_forst():
    """«2 kjøttmeis og 3 blåmeis på Danmarksplass»: artene skal på Danmarksplass, ikke på forrige sted."""
    resultat = {'hort': '2 kjøttmeis og 3 blåmeis på danmarksplass', 'kommandoer': [
        {'type': 'art', 'art': 'kjøttmeis', 'antall': 2},
        {'type': 'art', 'art': 'blåmeis', 'antall': 3},
        {'type': 'lokasjon', 'navn': 'Danmarksplass', 'naermeste': False}]}
    tale.lokasjon_forst(resultat)
    assert [k.get('navn') or k.get('art') for k in resultat['kommandoer']] == \
        ['Danmarksplass', 'kjøttmeis', 'blåmeis']


def test_flere_lokasjoner_rores_ikke():
    kommandoer = [{'type': 'art', 'art': 'kjøttmeis'},
                  {'type': 'lokasjon', 'navn': 'Hylkje'},
                  {'type': 'lokasjon', 'navn': 'Nygårdsparken'}]
    resultat = {'hort': '', 'kommandoer': list(kommandoer)}
    tale.lokasjon_forst(resultat)
    assert resultat['kommandoer'] == kommandoer


def test_tolk_gir_lokasjonen_forst(monkeypatch):
    innhold = {'hort': 'to gråmåke på nordnes', 'kommandoer': [
        {'type': 'art', 'art': 'gråmåke', 'antall': 2},
        {'type': 'lokasjon', 'navn': 'Nordnes', 'naermeste': False}]}
    Klient, _ = _klient([_Svar(200, _gemini(json.dumps(innhold)))])
    monkeypatch.setattr(httpx, 'Client', Klient)
    monkeypatch.setattr(tale, 'MODELLER', ['a'])
    svar = tale.tolk(b'lyd', 'audio/webm', [], 'nokkel')
    assert svar['kommandoer'][0]['type'] == 'lokasjon'


def test_hort_artsnavn_vinner_over_vanligere_art():
    """Transkripsjonen sa gråspett, kommandoen sa gråmåke (vanligere, ligner i lyd)."""
    kommandoer = [{'type': 'art', 'art': 'gråmåke', 'antall': 2}]
    tale.rett_art_fra_hort('to gråspett', kommandoer)
    assert kommandoer[0]['art'] == 'gråspett'


def test_hort_rettes_i_rekkefolge_og_med_boyning():
    kommandoer = [{'type': 'art', 'art': 'gråmåke', 'antall': 2},
                  {'type': 'art', 'art': 'kjøttmeis', 'antall': 3}]
    tale.rett_art_fra_hort('to gråspetter og tre kjøttmeiser', kommandoer)
    assert [k['art'] for k in kommandoer] == ['gråspett', 'kjøttmeis']


@pytest.mark.parametrize('hort', ['to gråmåke', 'to gråmåker', 'to gråspett og to grønnspett', ''])
def test_hort_rorer_ikke_naar_det_ikke_gaar_opp(hort):
    kommandoer = [{'type': 'art', 'art': 'gråmåke', 'antall': 2}]
    tale.rett_art_fra_hort(hort, kommandoer)
    assert kommandoer[0]['art'] == 'gråmåke'


def test_tolk_retter_art_fra_hort(monkeypatch):
    innhold = {'hort': 'en gråspett', 'kommandoer': [{'type': 'art', 'art': 'gråmåke', 'antall': 1}]}
    Klient, kall = _klient([_Svar(200, _gemini(json.dumps(innhold)))])
    monkeypatch.setattr(httpx, 'Client', Klient)
    monkeypatch.setattr(tale, 'MODELLER', ['a'])
    svar = tale.tolk(b'lyd', 'audio/webm', [], 'nokkel')
    assert svar['kommandoer'][0]['art'] == 'gråspett'
    assert len(kall) == 1
