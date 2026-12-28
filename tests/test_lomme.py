"""Tester for tallene i lommen (src/lomme.py og /api/lomme*)."""
import sqlite3
import threading
import time
from http.server import ThreadingHTTPServer

import pytest
import requests

import server
from src import lomme, sqlite_log

ENHET, ENHET2 = 'a' * 32, 'b' * 32
START, TOKEN = 'c' * 64, 'd' * 64


@pytest.fixture(autouse=True)
def egen_db(tmp_path, monkeypatch):
    def connect():
        conn = sqlite3.connect(tmp_path / 'lomme.db')
        conn.row_factory = sqlite3.Row
        return conn
    monkeypatch.setattr(sqlite_log, '_connect', connect)
    server._lomme_hits.clear()


@pytest.fixture
def base():
    httpd = ThreadingHTTPServer(('127.0.0.1', 0), server.Handler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    yield f'http://127.0.0.1:{httpd.server_port}'
    httpd.shutdown()


def tavle(**kw):
    return lomme.sett_tavle('nyttaar', 'Nyttårskryss', {'navn': 'Bergen', 'farge': '#d00000'},
                            {'navn': 'Resten'}, **kw)


class Apple:
    """Etterligner APNs: husker det som sendes, og svarer det testen bestemmer."""
    def __init__(self, svar=(True, False, '200')):
        self.sendt, self.svar = [], svar

    def __call__(self, token, payload):
        self.sendt.append((token, payload['aps']))
        return self.svar

    @property
    def hendelser(self):
        return [(t[0], p['event']) for t, p in self.sendt]


def rad(enhet=ENHET):
    with lomme._connect() as conn:
        return conn.execute('SELECT * FROM lomme_abonnent WHERE enhet = ?', (enhet,)).fetchone()


def test_meny_har_formen_appen_leser(base):
    tavle(standard=True)
    svar = requests.get(f'{base}/api/v1/lomme', headers={'X-App': 'enkel-ao-ios/1.3.0 (1)'}, timeout=5).json()
    assert svar['standard'] == 'nyttaar' and svar['forvalgt'] == 'av'
    t = svar['tavler'][0]
    assert t['id'] == 'nyttaar' and t['navn'] == 'Nyttårskryss' and t['slutterTs'] is None
    assert t['innhold']['venstre'] == {'navn': 'Bergen', 'kort': 'Ber', 'tall': '0', 'farge': '#d00000'}
    ider = {e['id'] for e in svar['egne']}
    assert set(svar['standardEgne']) <= ider
    for e in svar['egne']:
        assert {'navn', 'kort'} <= set(e) and (('hva' in e and 'periode' in e) or ('sti' in e and 'felt' in e))


def test_avsluttet_tavle_er_ikke_i_menyen():
    tavle(slutter_ts=time.time() - 1, standard=True)
    meny = lomme.hent_meny()
    assert meny['tavler'] == [] and meny['standard'] is None


def test_abonner_og_avslutt_over_http(base):
    tavle()
    url = f'{base}/api/v1/lomme-abonner'
    assert requests.post(url, json={'enhet': ENHET, 'tavle': 'nyttaar', 'startToken': START}, timeout=5).json() == {'ok': True}
    assert requests.post(url, json={'enhet': ENHET, 'tavle': 'nyttaar', 'token': TOKEN}, timeout=5).ok
    assert (rad()['start_token'], rad()['token']) == (START, TOKEN)
    assert requests.post(url, json={'enhet': ENHET, 'tavle': 'finnes-ikke'}, timeout=5).status_code == 400
    assert requests.post(f'{base}/api/v1/lomme-avslutt', json={'enhet': ENHET}, timeout=5).ok
    assert rad() is None


@pytest.mark.parametrize('data', [
    {}, {'enhet': 'x', 'tavle': 'auto'}, {'enhet': ENHET, 'tavle': '../x'},
    {'enhet': ENHET, 'tavle': 'auto', 'token': 'ikke-hex'}, {'enhet': ENHET, 'tavle': 'auto', 'startToken': 7}])
def test_ugyldig_abonnement_avvises(data):
    assert lomme.abonner(data) is False


def test_nye_tall_oppdaterer_den_som_vises():
    tavle()
    lomme.abonner({'enhet': ENHET, 'tavle': 'nyttaar', 'startToken': START, 'token': TOKEN})
    assert lomme.sett_tall('nyttaar', 41, 57, 'Oppdatert 12:10') is True
    assert lomme.sett_tall('nyttaar', 41, 57) is False
    apple = Apple()
    assert lomme.send_ut('nyttaar', post=apple)['oppdatert'] == 1
    token, aps = apple.sendt[0]
    assert token == TOKEN and aps['event'] == 'update'
    assert aps['content-state']['venstre']['tall'] == '41' and aps['content-state']['undertekst'] == 'Oppdatert 12:10'


def test_uten_aktivitet_startes_den_en_gang():
    tavle()
    lomme.abonner({'enhet': ENHET, 'tavle': 'nyttaar', 'startToken': START})
    apple = Apple()
    assert lomme.send_ut('nyttaar', post=apple)['startet'] == 1
    aps = apple.sendt[0][1]
    assert aps['attributes-type'] == 'LommeAttributes' and aps['input-push-token'] == 1 and aps['attributes']['kilde'] == 'nyttaar' and aps['alert']
    lomme.send_ut('nyttaar', post=apple)
    assert len(apple.sendt) == 1


def test_fornyes_foer_aatte_timer():
    tavle()
    lomme.abonner({'enhet': ENHET, 'tavle': 'nyttaar', 'startToken': START, 'token': TOKEN})
    apple = Apple()
    lomme.send_ut('nyttaar', post=apple, naa=time.time() + lomme.FORNY_ETTER_SEK + 60)
    assert apple.hendelser == [('d', 'end'), ('c', 'start')]
    # Den gamle skal ikke bli liggende ved siden av den nye
    assert apple.sendt[0][1]['dismissal-date'] == apple.sendt[0][1]['timestamp']


def test_sveipet_bort_kommer_ikke_tilbake_samme_dag():
    tavle()
    lomme.abonner({'enhet': ENHET, 'tavle': 'nyttaar', 'startToken': START, 'token': TOKEN})
    assert lomme.send_ut('nyttaar', post=Apple((False, True, '410 Unregistered')))['pauset'] == 1
    apple = Apple()
    assert lomme.send_ut('nyttaar', post=apple)['pauset'] == 1 and apple.sendt == []
    lomme.send_ut('nyttaar', post=apple, naa=time.time() + 86400)
    assert apple.hendelser == [('c', 'start')]


def test_forbigaaende_feil_beholder_token():
    tavle()
    lomme.abonner({'enhet': ENHET, 'tavle': 'nyttaar', 'startToken': START, 'token': TOKEN})
    assert lomme.send_ut('nyttaar', post=Apple((False, False, '503')))['feilet'] == 1
    assert rad()['token'] == TOKEN


def test_automatisk_folger_standardtavla_og_overlever_slutten():
    lomme.abonner({'enhet': ENHET, 'tavle': 'auto', 'startToken': START, 'token': TOKEN})
    tavle()
    apple = Apple()
    lomme.send_ut('nyttaar', post=apple)
    assert apple.sendt == []  # ikke standard
    tavle(standard=True)
    lomme.send_ut('nyttaar', post=apple)
    lomme.send_ut('nyttaar', slutt=True, post=apple)
    assert apple.hendelser == [('d', 'update'), ('d', 'end')]
    lomme.slett_tavle('nyttaar')
    assert rad()['start_token'] == START and rad()['token'] == ''


def test_bare_en_standardtavle():
    tavle(standard=True)
    lomme.sett_tavle('ny', 'Ny', {'navn': 'A'}, {'navn': 'B'}, standard=True)
    assert lomme.hent_meny()['standard'] == 'ny'


def test_konkurranse_som_er_over_tas_ned():
    tavle(slutter_ts=time.time() - 1)
    lomme.abonner({'enhet': ENHET, 'tavle': 'nyttaar', 'startToken': START, 'token': TOKEN})
    apple = Apple()
    lomme.send_ut('nyttaar', post=apple)
    assert apple.hendelser == [('d', 'end')] and rad() is None


def test_kommandolinja(capsys, monkeypatch):
    monkeypatch.setattr(lomme.apns, 'oppsett', lambda: None)
    assert lomme.main(['sett', 'nyttaar', '--navn', 'Nyttårskryss', '--venstre', 'Bergen', '--hoyre', 'Resten',
                       '--slutter', '2099-01-01T23:59', '--standard']) == 0
    assert lomme.main(['tall', 'nyttaar', '3', '4']) == 0
    assert lomme.main(['status']) == 0
    assert 'Bergen 3 – 4 Resten' in capsys.readouterr().out
    assert lomme.main(['tall', 'ukjent', '3', '4']) == 1
    assert lomme.main(['slett', 'nyttaar']) == 0
    assert lomme.hent_meny()['tavler'] == []


def test_siden_et_trykk_aapner(base):
    grupper = [{'navn': 'Bare Bergen', 'arter': ['kjøttmeis']}]
    tavle(grupper=grupper, slutter_ts=time.time() - 60)
    # Finnes også etter at konkurransen er over, så sluttstillingen kan ses
    side = requests.get(f'{base}/api/v1/lomme-side', params={'id': 'nyttaar'}, timeout=5).json()['side']
    assert side['grupper'] == grupper and side['innhold']['venstre']['navn'] == 'Bergen'
    lomme.slett_tavle('nyttaar')
    for ukjent in ('nyttaar', '../x', ''):
        svar = requests.get(f'{base}/api/lomme-side', params={'id': ukjent}, timeout=5)
        assert svar.status_code == 200 and svar.json() == {'side': None}
