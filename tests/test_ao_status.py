"""AO-status (gult banner): nede = 5xx eller ingen forbindelse, mellomlagret per server."""

import httpx

from src import ao_status


class _R:
    def __init__(self, status, url='https://www.artsobservasjoner.no/', text=''):
        self.status_code, self.url, self.text = status, url, text


def _nullstill():
    ao_status._cache.update({'ts': 0.0, 'svar': None})


def test_502_er_nede(monkeypatch):
    _nullstill()
    monkeypatch.setattr(httpx, 'get', lambda *a, **k: _R(502))
    assert ao_status.hent_status(1000)['nede'] is True


def test_200_og_403_er_oppe(monkeypatch):
    for kode in (200, 403):
        _nullstill()
        monkeypatch.setattr(httpx, 'get', lambda *a, kode=kode, **k: _R(kode))
        assert ao_status.hent_status(1000)['nede'] is False


def test_timeout_er_nede(monkeypatch):
    _nullstill()

    def feil(*a, **k):
        raise httpx.ConnectTimeout('treg')
    monkeypatch.setattr(httpx, 'get', feil)
    assert ao_status.hent_status(1000)['nede'] is True


def test_mellomlagres_kortere_naar_nede(monkeypatch):
    _nullstill()
    kall = []
    monkeypatch.setattr(httpx, 'get', lambda *a, **k: kall.append(1) or _R(502))
    ao_status.hent_status(1000)
    ao_status.hent_status(1010)
    assert len(kall) == 1
    ao_status.hent_status(1000 + ao_status.STATUS_TTL_NEDE + 1)
    assert len(kall) == 2


def test_mellomlagres_lenge_naar_oppe(monkeypatch):
    _nullstill()
    kall = []
    monkeypatch.setattr(httpx, 'get', lambda *a, **k: kall.append(1) or _R(200))
    ao_status.hent_status(1000)
    ao_status.hent_status(1030)
    assert len(kall) == 1
    ao_status.hent_status(1000 + ao_status.STATUS_TTL + 1)
    assert len(kall) == 2


def test_borte_naar_adressen_ikke_lenger_er_ao2(monkeypatch):
    """AO 2 kan forsvinne uten en 5xx: 404, omdirigering, eller AO 3 på den gamle adressen."""
    for svar in (_R(404), _R(410), _R(200, url='https://mobil.artsobservasjoner.no/'),
                 _R(200, text='<title>Artsobservasjoner Mobil</title>')):
        _nullstill()
        monkeypatch.setattr(httpx, 'get', lambda *a, svar=svar, **k: svar)
        status = ao_status.hent_status(1000)
        assert status['nede'] is True and status['borte'] is True


def test_varig_krever_to_feil_paa_rad(monkeypatch):
    _nullstill()
    monkeypatch.setattr(httpx, 'get', lambda *a, **k: _R(502))
    assert ao_status.hent_status(1000)['varig'] is False
    assert ao_status.hent_status(1020)['varig'] is True
    monkeypatch.setattr(httpx, 'get', lambda *a, **k: _R(200))
    assert ao_status.hent_status(1040)['varig'] is False


def test_kjent_nede_spor_aldri_ao(monkeypatch):
    _nullstill()
    kall = []
    monkeypatch.setattr(httpx, 'get', lambda *a, **k: kall.append(1) or _R(502))
    assert ao_status.kjent_nede() is False
    assert kall == []
    naa = ao_status.time.time()
    ao_status.hent_status(naa - 20)
    assert ao_status.kjent_nede() is False
    ao_status.hent_status(naa)
    assert ao_status.kjent_nede() is True
    _nullstill()
