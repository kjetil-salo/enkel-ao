"""Gjenbruk av en nylig token-fornyelse i _full_relogin.

Feltmålt 30.11.2026: samme telefon sendte to forespørsler med samme logintoken
ett sekund fra hverandre. AO godtar et token til én fornyelse, så den andre ble
avvist og måtte reddes av lagret passord. Se `_fornyelser` i src/api_handlers.py.
"""
import os
import sys
import threading
import time

REPO_ROOT = os.path.dirname(os.path.dirname(__file__))
sys.path.insert(0, REPO_ROOT)

from src import api_handlers
from src.api_handlers import _full_relogin


def _tell_kall(monkeypatch, svar=('ny-cookie', 'nytt-token'), forsinkelse=0.0):
    kall = []

    def falsk(user_id, login_token, username, client_ip):
        kall.append(login_token)
        if forsinkelse:
            time.sleep(forsinkelse)
        return svar

    monkeypatch.setattr(api_handlers, '_full_relogin_uten_cache', falsk)
    return kall


def test_samme_token_to_ganger_gir_ett_kall_og_samme_svar(monkeypatch):
    kall = _tell_kall(monkeypatch)
    forste = _full_relogin('1', '1:gammelt', username='u')
    andre = _full_relogin('1', '1:gammelt', username='u')
    assert forste == andre == ('ny-cookie', 'nytt-token')
    assert len(kall) == 1


def test_ulike_tokens_fornyes_hver_for_seg(monkeypatch):
    kall = _tell_kall(monkeypatch)
    _full_relogin('1', '1:a', username='u')
    _full_relogin('1', '1:b', username='u')
    assert kall == ['1:a', '1:b']


def test_mislykket_fornyelse_huskes_kort_sa_ventende_ikke_sporr_ao_igjen(monkeypatch):
    kall = _tell_kall(monkeypatch, svar=(None, None))
    assert _full_relogin('1', '1:dodt', username='u') == (None, None)
    assert _full_relogin('1', '1:dodt', username='u') == (None, None)
    assert len(kall) == 1


def test_mislykket_fornyelse_glemmes_etter_feil_ttl(monkeypatch):
    kall = _tell_kall(monkeypatch, svar=(None, None))
    _full_relogin('1', '1:dodt', username='u')
    naa = time.time()
    monkeypatch.setattr(api_handlers, '_naa', lambda: naa + api_handlers._FORNYELSE_FEIL_TTL_SEK + 1)
    _full_relogin('1', '1:dodt', username='u')
    assert len(kall) == 2


def test_fornyelsen_glemmes_etter_ttl(monkeypatch):
    kall = _tell_kall(monkeypatch)
    _full_relogin('1', '1:gammelt', username='u')
    naa = time.time()
    monkeypatch.setattr(api_handlers, '_naa', lambda: naa + api_handlers._FORNYELSE_TTL_SEK + 1)
    _full_relogin('1', '1:gammelt', username='u')
    assert len(kall) == 2


def test_samme_token_fra_annen_ip_far_ikke_gjenbruk(monkeypatch):
    """Et gammelt token brukt fra en annen IP skal oppføre seg som før (gå til AO)."""
    kall = _tell_kall(monkeypatch)
    _full_relogin('1', '1:gammelt', username='u', client_ip='198.51.100.1')
    _full_relogin('1', '1:gammelt', username='u', client_ip='203.0.113.9')
    assert len(kall) == 2


def test_laasene_ryddes_etter_bruk(monkeypatch):
    _tell_kall(monkeypatch)
    _full_relogin('1', '1:a', username='u')
    _full_relogin('1', '1:b', username='u')
    assert api_handlers._fornyelse_aktive == {}


def test_uten_token_brukes_ikke_cachen(monkeypatch):
    kall = _tell_kall(monkeypatch)
    _full_relogin('1', None, username='u')
    _full_relogin('1', None, username='u')
    assert len(kall) == 2


def test_samtidige_foresporsler_med_samme_token_gir_ett_kall(monkeypatch):
    """To tråder samtidig, som to sideinnlastinger: den andre venter på den første."""
    kall = _tell_kall(monkeypatch, forsinkelse=0.2)
    resultater = []
    traader = [
        threading.Thread(target=lambda: resultater.append(_full_relogin('1', '1:gammelt', username='u')))
        for _ in range(2)
    ]
    for t in traader:
        t.start()
    for t in traader:
        t.join()
    assert len(kall) == 1
    assert resultater == [('ny-cookie', 'nytt-token')] * 2


def test_cachen_lagrer_ikke_tokenet_i_klartekst(monkeypatch):
    _tell_kall(monkeypatch)
    _full_relogin('1', '1:hemmelig-token', username='u')
    assert all('hemmelig' not in k for k in api_handlers._fornyelser)


def test_andre_kall_sporres_ikke_hos_ao_ende_til_ende(monkeypatch):
    """Gjennom den ekte stien: AO-revival skal bare kjøres én gang."""
    revivals = []

    def falsk_revival(login_token, user_id):
        revivals.append(login_token)
        return ('ny-cookie', 'rotert')

    monkeypatch.setattr(api_handlers, '_refresh_with_logintoken', falsk_revival)
    assert _full_relogin('1', '1:gammelt') == ('ny-cookie', 'rotert')
    assert _full_relogin('1', '1:gammelt') == ('ny-cookie', 'rotert')
    assert len(revivals) == 1


def test_hvert_forsok_logges_ogsa_ved_gjenbruk(monkeypatch, caplog):
    """Vellykkede og mislykkede innlogginger skal fortsatt synes i loggen."""
    import logging
    _tell_kall(monkeypatch)
    with caplog.at_level(logging.INFO, logger='fugleobs'):
        _full_relogin('1', '1:ok', username='u', client_ip='203.0.113.5')
        _full_relogin('1', '1:ok', username='u', client_ip='203.0.113.5')
    assert any('Gjenbrukte fornyelse' in r.message for r in caplog.records)

    _tell_kall(monkeypatch, svar=(None, None))
    caplog.clear()
    with caplog.at_level(logging.INFO, logger='fugleobs'):
        _full_relogin('1', '1:dodt', username='u', client_ip='203.0.113.5')
        _full_relogin('1', '1:dodt', username='u', client_ip='203.0.113.5')
    assert any('Gjenbrukte mislykket fornyelse' in r.message and 'ip=203.0.113.5' in r.message
               for r in caplog.records)


def test_forespørsel_uten_brukernavn_laaser_ikke_ute_en_med(monkeypatch):
    """Mislykket uten brukernavn (passordfallback ikke prøvd) skal ikke huskes for
    en forespørsel som HAR brukernavn."""
    kall = _tell_kall(monkeypatch, svar=(None, None))
    _full_relogin('1', '1:t', username=None, client_ip='203.0.113.5')
    _full_relogin('1', '1:t', username='u', client_ip='203.0.113.5')
    assert len(kall) == 2


def test_gjenbruk_forskyver_ikke_result_telling(monkeypatch, caplog):
    import logging
    _tell_kall(monkeypatch)
    with caplog.at_level(logging.INFO, logger='fugleobs'):
        _full_relogin('1', '1:ok', username='u')
        _full_relogin('1', '1:ok', username='u')
    assert not any('[AUTH-RELOGIN-RESULT]' in r.message for r in caplog.records)
    assert sum('[AUTH-RELOGIN-GJENBRUK]' in r.message for r in caplog.records) == 1
