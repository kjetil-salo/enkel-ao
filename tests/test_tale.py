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


def test_stedsnavn_i_naerheten_og_flytt_til_i_instruksen(monkeypatch):
    Klient, kall = _klient([_Svar(200, _gemini('{"hort": "", "kommandoer": []}'))])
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
    svar = tale.tolk(b'lyd', 'audio/webm', [], 'n')
    assert svar['bruk']['inn'] == 3000 and svar['bruk']['ut'] == 25 and svar['bruk']['ms'] >= 0
