"""Tester for meldingsvakten (src/ao_meldingsvakt.py). Ingen ekte kall mot AO."""
import os
import sys
import tempfile
from datetime import datetime

import httpx
import pytest

REPO_ROOT = os.path.dirname(os.path.dirname(__file__))
sys.path.insert(0, REPO_ROOT)

_TMP = tempfile.mkdtemp()
_DB = os.path.join(_TMP, 'vakt_test.db')
os.environ.setdefault('DB_PATH', _DB)

from src import ao_meldingsvakt as vakt  # noqa: E402
from src import push_varsel  # noqa: E402

FCM = 'https://fcm.googleapis.com/fcm/send/abc123'
FCM2 = 'https://fcm.googleapis.com/fcm/send/def456'
NOKLER = {'p256dh': 'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM',
          'auth': 'tBHItJI5svbpez7KI4CCXg'}
DAG = datetime(2026, 11, 26, 12, 0, tzinfo=vakt.OSLO)
NATT = datetime(2026, 11, 26, 2, 0, tzinfo=vakt.OSLO)


@pytest.fixture(autouse=True)
def ren_db(monkeypatch):
    monkeypatch.setattr(push_varsel, 'DB_PATH', _DB)
    monkeypatch.setattr(vakt, 'DB_PATH', _DB)
    push_varsel.init_db()
    vakt.init_db()
    with vakt._connect() as conn:
        for tabell in ('push_abonnement', 'ao_meldingsvakt', 'ao_meldingsvakt_endepunkt'):
            conn.execute(f'DELETE FROM {tabell}')
        conn.commit()


@pytest.fixture
def sendt(monkeypatch):
    """Fanger push i stedet for å sende."""
    fanget = []

    def falsk_send(abonnementer, melding, ttl=None, urgency=None):
        fanget.append({'til': [a['endepunkt'] for a in abonnementer], 'melding': melding,
                       'ttl': ttl, 'urgency': urgency})
        return {'sendt': len(abonnementer), 'fjernet': 0, 'feilet': 0}

    monkeypatch.setattr(push_varsel, 'send_til', falsk_send)
    return fanget


@pytest.fixture
def ao(monkeypatch):
    """Falsk AO: styr svaret på telle-kallet, innlogging og revival."""
    tilstand = {
        'tell': [('ok', (0, 0), None)],
        'revival': (None, None),
        'login_kwargs': None,
        'login_feil': None,
    }

    def falsk_tell(cookie):
        svar = tilstand['tell']
        return svar.pop(0) if len(svar) > 1 else svar[0]

    def falsk_login(brukernavn, passord, bind_token=True, *, diskret=False):
        tilstand['login_kwargs'] = {'bind_token': bind_token, 'diskret': diskret}
        if tilstand['login_feil']:
            raise ValueError(tilstand['login_feil'])
        return {'authCookie': 'vakt-cookie', 'loginToken': '123:vakt-token', 'userId': '123'}

    from src import api_handlers
    monkeypatch.setattr(vakt, 'tell', falsk_tell)
    monkeypatch.setattr(api_handlers, 'login_to_ao', falsk_login)
    monkeypatch.setattr(vakt, '_gjenoppliv', lambda token, uid: tilstand['revival'])
    return tilstand


def abonner(endepunkt=FCM, emner=('nyheter', 'ao-meldinger')):
    assert push_varsel.lagre_abonnement({'endpoint': endepunkt, 'keys': dict(NOKLER)}, list(emner))


def rad(navn='kari'):
    with vakt._connect() as conn:
        r = conn.execute('SELECT * FROM ao_meldingsvakt WHERE ao_brukernavn = ?', (navn,)).fetchone()
    return dict(r) if r else None


# --- telle-kallet ---------------------------------------------------------

def _med_transport(monkeypatch, handler):
    ekte = httpx.Client
    monkeypatch.setattr(vakt.httpx, 'Client',
                        lambda **kw: ekte(transport=httpx.MockTransport(handler), **kw))


def test_tell_sender_aldri_logintoken(monkeypatch):
    sett = {}

    def handler(req):
        sett['cookie'] = req.headers.get('cookie', '')
        return httpx.Response(200, json={'numberOfNewMessages': 2, 'numberOfUnreadNotifications': 1})

    _med_transport(monkeypatch, handler)
    assert vakt.tell('abc') == ('ok', (2, 1), None)
    assert '.ASPXAUTHNO=abc' in sett['cookie']
    assert 'logintoken' not in sett['cookie']


def test_tell_fanger_fornyet_cookie(monkeypatch):
    _med_transport(monkeypatch, lambda req: httpx.Response(
        200, json={'numberOfNewMessages': 0, 'numberOfUnreadNotifications': 0},
        headers={'Set-Cookie': '.ASPXAUTHNO=ny; path=/'}))
    assert vakt.tell('gammel') == ('ok', (0, 0), 'ny')


@pytest.mark.parametrize('svar,forventet', [
    (httpx.Response(302, headers={'Location': '/LogOn?ReturnUrl=%2f'}), 'dod'),
    (httpx.Response(401), 'dod'),
    (httpx.Response(302, headers={'Location': '/et-annet-sted'}), 'ukjent'),
    (httpx.Response(503), 'ukjent'),
    (httpx.Response(200, text='<html>'), 'ukjent'),
    (httpx.Response(200, json={}), 'ukjent'),
])
def test_tell_skiller_dod_sesjon_fra_ao_som_hikker(monkeypatch, svar, forventet):
    _med_transport(monkeypatch, lambda req: svar)
    assert vakt.tell('x')[0] == forventet


def test_tell_ved_nettverksfeil_er_ukjent(monkeypatch):
    def handler(req):
        raise httpx.ConnectTimeout('tidsavbrudd')
    _med_transport(monkeypatch, handler)
    assert vakt.tell('x') == ('ukjent', None, None)


# --- påslag og avslag ------------------------------------------------------

def test_paslag_logger_inn_uten_a_binde_token(ao):
    abonner()
    vakt.slaa_paa('Kari', 'hemmelig', FCM)
    assert ao['login_kwargs'] == {'bind_token': False, 'diskret': True}
    r = rad()
    assert r['auth_cookie'] == 'vakt-cookie'
    assert r['login_token'] == '123:vakt-token'
    assert (r['sist_meldinger'], r['sist_varsler']) == (0, 0)
    assert vakt.status_for(FCM) == {'aktiv': True, 'pause': False}


def test_paslag_krever_at_enheten_har_emnet(ao):
    abonner(emner=('nyheter',))
    with pytest.raises(ValueError):
        vakt.slaa_paa('kari', 'hemmelig', FCM)
    assert rad() is None


def test_paslag_med_feil_passord_lagrer_ingenting(ao):
    abonner()
    ao['login_feil'] = 'Feil epost, brukernavn eller passord'
    with pytest.raises(ValueError):
        vakt.slaa_paa('kari', 'feil', FCM)
    assert rad() is None


def test_ny_enhet_beholder_grunnlinjen(ao):
    abonner(FCM)
    abonner(FCM2)
    vakt.slaa_paa('kari', 'pw', FCM)
    vakt._oppdater('kari', sist_meldinger=3, sist_varsler=1)
    ao['tell'] = [('ok', (5, 1), None)]
    vakt.slaa_paa('kari', 'pw', FCM2)
    assert (rad()['sist_meldinger'], rad()['sist_varsler']) == (3, 1)


def test_avslag_sletter_vakten_nar_siste_enhet_gar(ao):
    abonner(FCM)
    abonner(FCM2)
    vakt.slaa_paa('kari', 'pw', FCM)
    vakt.slaa_paa('kari', 'pw', FCM2)
    vakt.slaa_av(FCM)
    assert rad() is not None
    vakt.slaa_av(FCM2)
    assert rad() is None


def test_rydd_fjerner_vakt_nar_emnet_er_slatt_av(ao):
    abonner()
    vakt.slaa_paa('kari', 'pw', FCM)
    abonner(emner=('nyheter',))  # brukeren slo av meldinger, beholdt nyheter
    vakt.rydd()
    assert rad() is None


def test_rydd_fjerner_vakt_nar_abonnementet_er_borte(ao):
    abonner()
    vakt.slaa_paa('kari', 'pw', FCM)
    push_varsel.slett_abonnement(FCM)  # f.eks. 410 fra push-tjenesten
    vakt.rydd()
    assert rad() is None


# --- sjekk_en --------------------------------------------------------------

def _klar(ao, sist=(0, 0)):
    abonner()
    vakt.slaa_paa('kari', 'pw', FCM)
    vakt._oppdater('kari', sist_meldinger=sist[0], sist_varsler=sist[1])
    return rad()


def test_forste_runde_setter_bare_grunnlinjen(ao, sendt):
    abonner()
    ao['tell'] = [('ukjent', None, None)]
    vakt.slaa_paa('kari', 'pw', FCM)
    assert rad()['sist_meldinger'] is None
    ao['tell'] = [('ok', (4, 2), None)]
    assert vakt.sjekk_en(rad()) == 'grunnlinje'
    assert sendt == []
    assert (rad()['sist_meldinger'], rad()['sist_varsler']) == (4, 2)


def test_okning_gir_push_med_antall(ao, sendt):
    v = _klar(ao, (1, 0))
    ao['tell'] = [('ok', (2, 1), None)]
    assert vakt.sjekk_en(v) == 'varslet'
    assert len(sendt) == 1
    m = sendt[0]['melding']
    assert m['body'] == 'Du har 2 uleste meldinger og 1 ulest varsel.'
    assert m['url'] == '/artsobservasjoner.html#ao-messages-section'
    assert m['tag'] == 'ao-meldinger' and m['renotify'] is True
    assert sendt[0]['urgency'] == 'normal'
    assert sendt[0]['ttl'] == vakt.PUSH_TTL_SEK


def test_bare_kategorien_som_okte_nevnes(ao, sendt):
    v = _klar(ao, (3, 0))
    ao['tell'] = [('ok', (0, 1), None)]  # meldinger lest, ett nytt varsel
    vakt.sjekk_en(v)
    assert sendt[0]['melding']['body'] == 'Du har 1 ulest varsel.'
    assert (rad()['sist_meldinger'], rad()['sist_varsler']) == (0, 1)


def test_lest_og_nytt_mellom_to_sjekker_gir_push(ao, sendt):
    """Feltfunnet 01.12.2026: 2 uleste, brukeren leser alt, 1 nytt kommer før neste
    sjekk. Tallet går 2 → 1, men det ER nytt."""
    v = _klar(ao, (0, 2))
    ao['tell'] = [('ok', (0, 1), None)]
    assert vakt.sjekk_en(v) == 'varslet'
    assert sendt[0]['melding']['body'] == 'Du har 1 ulest varsel.'


def test_samme_tall_som_sist_gir_ikke_push(ao, sendt):
    v = _klar(ao, (1, 1))
    ao['tell'] = [('ok', (1, 1), None)]
    assert vakt.sjekk_en(v) == 'uendret'
    assert sendt == []


def test_uendret_eller_lest_gir_ikke_push(ao, sendt):
    v = _klar(ao, (2, 2))
    ao['tell'] = [('ok', (2, 0), None)]
    assert vakt.sjekk_en(v) == 'uendret'
    assert sendt == []
    assert rad()['sist_varsler'] == 0


def test_ingen_kall_mot_ao_om_natta(ao, sendt, monkeypatch):
    _klar(ao, (0, 0))
    kall = []
    monkeypatch.setattr(vakt, 'tell', lambda c: kall.append(c) or ('ok', (5, 5), None))
    for time_ in (23, 0, 3, 5):
        for minutt in (0, 10, 20):
            assert vakt.kjor_runde(NATT.replace(hour=time_, minute=minutt), vent=lambda s: None) == 0
    assert kall == [] and sendt == []


def test_morgenen_gjenoppliver_og_varsler_det_som_kom_om_natta(ao, sendt):
    v = _klar(ao, (0, 0))
    ao['tell'] = [('dod', None, None), ('ok', (1, 0), None)]
    ao['revival'] = ('morgen', '123:rotert')
    assert vakt.sjekk_en(v) == 'varslet'
    assert len(sendt) == 1
    assert rad()['login_token'] == '123:rotert'


def test_ukjent_svar_endrer_ingenting(ao, sendt):
    v = _klar(ao, (1, 1))
    ao['tell'] = [('ukjent', None, None)]
    assert vakt.sjekk_en(v) == 'ukjent'
    r = rad()
    assert (r['sist_meldinger'], r['sist_varsler'], r['pause_grunn']) == (1, 1, None)
    assert sendt == []


def test_fornyet_cookie_lagres(ao, sendt):
    v = _klar(ao)
    ao['tell'] = [('ok', (0, 0), 'fornyet')]
    vakt.sjekk_en(v)
    assert rad()['auth_cookie'] == 'fornyet'


def test_dod_sesjon_gjenopplives_med_vaktens_eget_token(ao, sendt):
    v = _klar(ao)
    ao['tell'] = [('dod', None, None), ('ok', (0, 0), None)]
    ao['revival'] = ('gjenopplivet', '123:rotert')
    assert vakt.sjekk_en(v) == 'uendret'
    r = rad()
    assert r['auth_cookie'] == 'gjenopplivet'
    assert r['login_token'] == '123:rotert'


def test_mislykket_revival_gir_pause_og_ett_varsel(ao, sendt):
    v = _klar(ao)
    ao['tell'] = [('dod', None, None)]
    ao['revival'] = (None, '123:rotert-likevel')
    assert vakt.sjekk_en(v) == 'pause'
    r = rad()
    assert r['pause_grunn'] == 'sesjon'
    assert r['login_token'] == '123:rotert-likevel'  # det gamle er brukt opp
    assert vakt.status_for(FCM) == {'aktiv': True, 'pause': True}

    # Pausevarselet sendes i runden, én gang, og bare på dagtid.
    vakt.kjor_runde(NATT, vent=lambda s: None)
    assert sendt == []
    vakt.kjor_runde(DAG, vent=lambda s: None)
    vakt.kjor_runde(DAG, vent=lambda s: None)
    assert len(sendt) == 1
    assert sendt[0]['melding']['url'] == '/varsler.html'


def test_vakt_pa_pause_sjekkes_ikke(ao, sendt):
    _klar(ao)
    vakt._oppdater('kari', pause_grunn='sesjon', pause_varslet=1)
    kall = []
    ao['tell'] = [('ok', (9, 9), None)]
    for minutt in (0, 10, 20):
        kall.append(vakt.kjor_runde(DAG.replace(minute=minutt), vent=lambda s: None))
    assert kall == [0, 0, 0]


# --- runder og spor --------------------------------------------------------

def test_hver_bruker_sjekkes_i_ett_av_tre_spor(ao):
    abonner()
    vakt.slaa_paa('kari', 'pw', FCM)
    sjekket = [vakt.kjor_runde(DAG.replace(minute=m), vent=lambda s: None) for m in (0, 10, 20, 30, 40, 50)]
    assert sjekket.count(1) == 2  # to ganger i timen
    assert vakt.spor('Kari ') == vakt.spor('kari')


def test_kan_pushe_tidsvindu():
    assert not vakt.kan_pushe(datetime(2026, 1, 1, 5, 59, tzinfo=vakt.OSLO))
    assert vakt.kan_pushe(datetime(2026, 1, 1, 6, 0, tzinfo=vakt.OSLO))
    assert vakt.kan_pushe(datetime(2026, 1, 1, 22, 59, tzinfo=vakt.OSLO))
    assert not vakt.kan_pushe(datetime(2026, 1, 1, 23, 0, tzinfo=vakt.OSLO))


# ---------------------------------------------------------------------------
# AO 3
# ---------------------------------------------------------------------------

@pytest.fixture
def ao3(monkeypatch):
    tilstand = {'uleste': 200, 'bruker': 200, 'tall': (0, 0), 'cookies': [], 'rotert': None}

    def handler(request):
        tilstand['cookies'].append(request.headers.get('cookie', ''))
        if request.url.path == '/bff/user':
            return httpx.Response(tilstand['bruker'], json=[])
        hode = {'set-cookie': f'__Host-bff={tilstand["rotert"]}; Path=/; Secure'} if tilstand['rotert'] else {}
        return httpx.Response(tilstand['uleste'], headers=hode, json={
            'unreadConversationCount': tilstand['tall'][0], 'unreadNotificationCount': tilstand['tall'][1]})

    def logg_inn(klient, epost, passord):
        if passord == 'feil':
            raise ValueError
        klient.cookies.set('__Host-bff', 'okt', domain='mobil.artsobservasjoner.no', path='/')
        klient.cookies.set('.AspNetCore.Correlation', 'engangs', domain='mobil.artsobservasjoner.no', path='/')
        klient.cookies.set('idsrv', 'idp', domain='login.artsobservasjoner.no', path='/')

    from src import ao3_import
    klient = httpx.Client
    monkeypatch.setattr(vakt.httpx, 'Client', lambda **kw: klient(transport=httpx.MockTransport(handler), **kw))
    monkeypatch.setattr(ao3_import, '_logg_inn', logg_inn)
    return tilstand


def _ao3_vakt():
    abonner()
    vakt.slaa_paa('Kari@Example.org', 'hemmelig', FCM, ao3=True)
    return vakt._hent_vakter()[0]


def test_ao3_vakt_lagrer_bare_okta_og_varsler_ved_ny_melding(ao3, sendt):
    rad = _ao3_vakt()
    assert rad['ao3_cookies'] == '{"__Host-bff": "okt"}' and 'hemmelig' not in str(rad)
    assert vakt.sjekk_en(rad) == 'uendret'
    ao3['tall'], ao3['rotert'] = (1, 0), 'ny'
    assert vakt.sjekk_en(rad) == 'varslet' and len(sendt) == 1
    assert ao3['cookies'][-1] == '__Host-bff=okt'
    assert vakt._hent_vakter()[0]['ao3_cookies'] == '{"__Host-bff": "ny"}'


def test_ao3_okt_som_er_ute_gir_pause_men_en_forbigaaende_403_gjoer_ikke(ao3, sendt):
    rad = _ao3_vakt()
    ao3['uleste'] = 403
    assert vakt.sjekk_en(rad) == 'ukjent'
    ao3['bruker'] = 401
    assert vakt.sjekk_en(rad) == 'pause'
    assert vakt.status_for(FCM) == {'aktiv': True, 'pause': True}


def test_ao3_paaslag_med_feil_passord_eller_brukernavn(ao3):
    abonner()
    with pytest.raises(ValueError, match='godtok ikke'):
        vakt.slaa_paa('kari@example.org', 'feil', FCM, ao3=True)
    with pytest.raises(ValueError, match='e-postadressen'):
        vakt.slaa_paa('kari', 'hemmelig', FCM, ao3=True)
    assert vakt._hent_vakter() == []


def test_ao2_vakt_uten_svar_paa_to_dogn_settes_paa_pause(ao, sendt):
    abonner()
    vakt.slaa_paa('kari', 'pw', FCM)
    ao['tell'] = [('ukjent', None, None)]
    rad = vakt._hent_vakter()[0]
    assert vakt.sjekk_en(rad) == 'ukjent'
    rad['sist_sjekket_ts'] -= vakt.STILLE_MAKS_SEK + 1
    assert vakt.sjekk_en(rad) == 'pause'


def test_gammel_tabell_faar_ny_kolonne_uten_aa_miste_vakter():
    with vakt._connect() as conn:
        conn.execute('ALTER TABLE ao_meldingsvakt DROP COLUMN ao3_cookies')
        conn.execute("INSERT INTO ao_meldingsvakt (ao_brukernavn, auth_cookie, login_token, opprettet_ts) "
                     "VALUES ('kari', 'c', 't', 1)")
        conn.commit()
    vakt.init_db()
    vakt.init_db()
    assert vakt._hent_vakter()[0]['ao3_cookies'] is None
