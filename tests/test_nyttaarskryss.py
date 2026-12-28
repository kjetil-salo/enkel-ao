"""Tester for tellingen i nyttårskrysset (src/nyttaarskryss.py). Ingen ekte AO-kall."""
import json
import sqlite3
from datetime import date, datetime

import httpx
import pytest

from src import lomme, nyttaarskryss as nx, sqlite_log

UNDER = datetime(2026, 12, 31, 12, 20, tzinfo=nx.OSLO)


@pytest.fixture(autouse=True)
def egen_db(tmp_path, monkeypatch):
    def connect():
        conn = sqlite3.connect(tmp_path / 'nx.db')
        conn.row_factory = sqlite3.Row
        return conn
    monkeypatch.setattr(sqlite_log, '_connect', connect)
    monkeypatch.setattr(nx.time, 'sleep', lambda s: None)


def funn(latin, **kw):
    return {'taxon': {'scientificName': {'name': latin}}, **kw}


class Ao:
    """Etterligner SearchAsList: filtrerer på område og takson, og deler i sider."""
    def __init__(self, midt=(), nord=(), voss=(), sunn=(), status=200):
        omrader = [nx.MIDTHORDLAND, *nx.RESTEN.values()]
        self.funn = {tuple(o): list(f) for o, f in zip(omrader, (midt, nord, voss, sunn))}
        self.status, self.kall = status, []
        self.klient = httpx.Client(transport=httpx.MockTransport(self.svar))

    def svar(self, request):
        body = json.loads(request.content)
        self.kall.append(body)
        if self.status != 200:
            return httpx.Response(self.status)
        sok, side = body['searchParameters'], body['pagination']['pageNumber']
        treff = self.funn[tuple(sok['areaIds'])]
        if 'taxonIds' in sok:
            arter = {art for art, ider in nx._alle_arter().items() if set(ider) & set(sok['taxonIds'])}
            treff = [f for f in treff if nx._art(f['taxon']['scientificName']['name']) in arter]
        return httpx.Response(200, json={'totalCount': len(treff), 'sightings': treff[(side - 1) * 100:side * 100]})


def tell(ao):
    return len(nx.finn_arter(ao.klient, nx.MIDTHORDLAND, date(2025, 12, 31), date(2026, 1, 2)))


def test_teller_arter_ikke_funn_underarter_eller_grupper():
    ao = Ao([funn('Parus major'), funn('Parus major'), funn('Corvus corone'), funn('Corvus corone corone'),
             funn('Loxia'), funn('Ardeidae'), funn('Pica pica', unsureDetermination=True),
             funn('Sitta europaea', unspontaneous=True)])
    assert tell(ao) == 2


def test_mange_funn_gir_faa_kall_og_finner_arten_paa_siste_side():
    ao = Ao([funn('Parus major')] * 1500 + [funn('Pica pica')] * 150 + [funn('Sitta europaea')])
    assert tell(ao) == 3
    assert len(ao.kall) <= 4


def test_side_uten_nye_arter_stopper_ikke_tellingen():
    ao = Ao([funn('Parus major', unsureDetermination=True)] * 150 + [funn('Pica pica')])
    assert tell(ao) == 1


def test_datoene_er_norsk_midnatt_i_utc():
    ao = Ao()
    tell(ao)
    sok = ao.kall[0]['searchParameters']
    assert (sok['fromDate'], sok['toDate']) == ('2025-12-30T23:00:00.000Z', '2026-01-01T23:00:00.000Z')


def test_ingen_kommune_paa_begge_lag():
    assert len(set(nx.MIDTHORDLAND + sum(nx.RESTEN.values(), []))) == 25


def test_kjor_lager_tavla_som_standard():
    ut = nx.kjor(Ao([funn('Parus major')], [funn('Parus major'), funn('Pica pica')]).klient, UNDER)
    assert ut['stilling'] == (1, 2)
    meny = lomme.hent_meny(UNDER.timestamp())
    innhold = meny['tavler'][0]['innhold']
    assert meny['standard'] == nx.TAVLE
    assert (innhold['venstre']['tall'], innhold['hoyre']['tall']) == ('1', '2')
    assert '12.20' in innhold['tittel'] and '12.20' not in meny['tavler'][0]['navn']


def test_resten_er_unionen_av_delomraadene():
    ut = nx.kjor(Ao(nord=[funn('Parus major'), funn('Pica pica')], voss=[funn('Pica pica')],
                    sunn=[funn('Sitta europaea')]).klient, UNDER)
    assert ut['stilling'] == (0, 3)
    innhold = lomme.hent_meny(UNDER.timestamp())['tavler'][0]['innhold']
    # 1.3.0 viser underteksten, 1.4.0 radene. Tallene må være strenger, ellers forkaster appen alt.
    assert innhold['undertekst'] == 'Nordhordland 2 · Voss/Hardanger 1 · Sunnhordland 1'
    assert [(r['navn'], r['tall']) for r in innhold['rader']] == [
        ('Nordhordland', '2'), ('Voss/Hardanger', '1'), ('Sunnhordland', '1')]
    # De hører til «Resten» og har samme farge
    assert {r['farge'] for r in innhold['rader']} == {innhold['hoyre']['farge']}


def test_generalprove_med_andre_datoer():
    naa = datetime(2026, 12, 27, 16, 40, tzinfo=nx.OSLO)
    ao = Ao([funn('Parus major')])
    assert nx.kjor(ao.klient, naa) is None
    nx.kjor(ao.klient, naa, date(2026, 12, 25), date(2026, 12, 27), 'Test: Nyttårskryss')
    assert ao.kall[0]['searchParameters']['fromDate'] == '2026-12-24T23:00:00.000Z'
    assert lomme.hent_meny(naa.timestamp())['tavler'][0]['innhold']['tittel'].startswith('Test: ')
    # Tavla fra prøven er borte før krysset starter
    assert lomme.hent_meny(UNDER.timestamp())['tavler'] == []


@pytest.mark.parametrize('naar', [datetime(2026, 12, 30, 12), datetime(2027, 1, 1, 3), datetime(2027, 1, 3, 13)])
def test_ingen_kall_til_ao_utenom_konkurransen_og_om_natta(naar):
    ao = Ao()
    nx.kjor(ao.klient, naar.replace(tzinfo=nx.OSLO))
    assert ao.kall == []


@pytest.mark.parametrize('daarlig', [Ao(status=503), Ao()])
def test_feil_eller_tomt_svar_beholder_forrige_stilling(daarlig):
    nx.kjor(Ao([funn('Parus major')]).klient, UNDER)
    with pytest.raises((httpx.HTTPError, RuntimeError)):
        nx.kjor(daarlig.klient, UNDER)
    assert lomme.hent_meny(UNDER.timestamp())['tavler'][0]['innhold']['venstre']['tall'] == '1'


def test_siden_viser_hva_lagene_har_som_det_andre_mangler():
    nx.kjor(Ao([funn('Parus major'), funn('Pica pica')], [funn('Pica pica')], sunn=[funn('Sitta europaea')]).klient, UNDER)
    side = lomme.hent_side(nx.TAVLE)
    assert [(g['navn'], g['arter']) for g in side['grupper']] == [
        ('Bare Midthordland', ['kjøttmeis']), ('Bare resten av Hordaland', ['spettmeis']), ('Begge lag', ['skjære'])]
    assert side['innhold']['lenke'] == '/tavle.html?id=nyttaarskryss'
