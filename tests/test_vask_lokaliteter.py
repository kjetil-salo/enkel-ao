import sqlite3

from tools import vask_lokaliteter as vask

SKJEMA = """CREATE TABLE locations (ao_id INTEGER PRIMARY KEY, name TEXT NOT NULL, lat REAL, lon REAL,
    is_private INTEGER DEFAULT 0, is_super INTEGER DEFAULT 0, parent_id INTEGER, municipality TEXT,
    county TEXT, source TEXT NOT NULL, created_at TEXT, updated_at TEXT)"""


def detalj(sid, *, privat=False, fugl=True):
    return {'SiteId': sid, 'SiteIsPrivate': privat, 'IsNotBirdSite': not fugl,
            'SiteSpeciesGroupId': 8 if fugl else 0}


class FalskAO:
    def __init__(self, svar):
        self.svar, self.kalt = svar, []

    def site_detail(self, sid):
        self.kalt.append(sid)
        return self.svar[sid]


def baser(tmp_path):
    shared = sqlite3.connect(tmp_path / 'shared.db')
    shared.row_factory = sqlite3.Row
    target = sqlite3.connect(tmp_path / 'target.db')
    for db in (shared, target):
        db.execute(SKJEMA)
    shared.executemany(
        "INSERT INTO locations VALUES (?,?,59.9,10.7,0,0,NULL,'Oslo','Oslo',?,'2026-11-01',?)",
        [(1, 'Ny fugl', 'dagens-funn', '2026-11-26 01:00:00'),
         (2, 'Ny privat', 'dagens-funn', '2026-11-26 02:00:00'),
         (3, 'Ny annen gruppe', 'dagens-funn', '2026-11-26 03:00:00'),
         (4, 'Kjent fugl', 'dagens-funn', '2026-11-26 04:00:00'),
         (5, 'Gammel', 'dagens-funn', '2026-11-20 00:00:00'),
         (6, 'Fra import', 'bulk-import', '2026-11-26 05:00:00')])
    target.executemany(
        "INSERT INTO locations VALUES (?,?,59.9,10.7,?,0,NULL,'Oslo','Oslo',?,'2026-11-01','2026-11-01')",
        [(4, 'Kjent fugl', 0, 'ao-public-extract'),
         (7, 'Blir offentlig', 1, 'dagens-funn'),
         (8, 'Fortsatt privat', 1, 'dagens-funn')])
    target.commit()
    return shared, target


def test_nye_fra_dagens_funn_sjekkes_og_private_vaskes_i_rotasjon(tmp_path):
    shared, target = baser(tmp_path)
    state = vask.tilstand(tmp_path / 'state.db')
    vask.x.set_meta(state, 'df_cursor', '2026-11-25 07:40:15')
    ao = FalskAO({1: detalj(1), 2: detalj(2, privat=True, fugl=False), 3: detalj(3, fugl=False),
                  7: detalj(7), 8: detalj(8, privat=True, fugl=False)})

    teller = vask.vask(shared, target, state, ao, maks_nye=100, rotasjon=100)

    status = dict(target.execute('SELECT ao_id, is_private FROM locations'))
    assert status == {1: 0, 2: 1, 4: 0, 7: 0, 8: 1}  # 3 er annen artsgruppe og fjernet
    assert 4 not in ao.kalt and 5 not in ao.kalt and 6 not in ao.kalt  # kjent, gammel, ikke DF
    assert teller['ble_offentlig'] == 1
    assert vask.x.get_meta(state, 'df_cursor') == '2026-11-26 04:00:00'
    assert vask.x.get_meta(state, 'rotasjon_cursor') == 0  # runden er ferdig, starter på nytt

    # Neste natt: Dagens Funn har sett et kjent sted igjen (sjekkes ikke, det tar rotasjonen),
    # og ett sted gir et ugyldig svar fra AO (hoppes over, vasken fortsetter).
    shared.execute("UPDATE locations SET updated_at='2026-11-27 00:00:00' WHERE ao_id=2")
    ao.kalt.clear()
    ao.svar[2] = None  # rotasjonen tar 2 og 8; 2 feiler
    def detalj_eller_feil(sid):
        ao.kalt.append(sid)
        if ao.svar[sid] is None:
            raise vask.x.ExtractError('Ugyldig JSON i detaljoppslaget.')
        return ao.svar[sid]
    ao.site_detail = detalj_eller_feil
    teller = vask.vask(shared, target, state, ao, maks_nye=100, rotasjon=100)
    assert ao.kalt == [2, 8] and teller['hoppet_over'] == 1


def _rotasjonsbaser(tmp_path, antall):
    shared, target = baser(tmp_path)
    target.execute('DELETE FROM locations')
    target.executemany(
        "INSERT INTO locations VALUES (?,'Privat',59.9,10.7,1,0,NULL,'Oslo','Oslo','dagens-funn','2026-11-01','2026-11-01')",
        [(sid,) for sid in range(100, 100 + antall)])
    target.commit()
    state = vask.tilstand(tmp_path / 'state.db')
    vask.x.set_meta(state, 'df_cursor', '2030-01-01 00:00:00')  # ingen nye fra Dagens Funn
    return shared, target, state


class TomAO(FalskAO):
    def site_detail(self, sid):
        self.kalt.append(sid)
        if self.svar.get(sid) is None:
            raise vask.x.TomtSvar('Tomt svar i detaljoppslaget.')
        return self.svar[sid]


def test_klynge_av_tomme_svar_stopper_ikke_vasken(tmp_path):
    # Feltfunn des. 2026: AO svarer 200 uten innhold for slettede lokaliteter, og de ligger i
    # klynger. Fem på rad stoppet hele natta, og rotasjonen kom aldri forbi.
    shared, target, state = _rotasjonsbaser(tmp_path, 12)
    ao = TomAO({110: detalj(110), 111: detalj(111, privat=True)})

    teller = vask.vask(shared, target, state, ao, maks_nye=100, rotasjon=100)

    assert teller['tomt_svar'] == 10 and teller['hoppet_over'] == 0
    assert teller['ble_offentlig'] == 1
    assert target.execute('SELECT is_private FROM locations WHERE ao_id=110').fetchone()[0] == 0
    # Tomt svar endrer ingenting: radene står som før og prøves igjen i neste runde
    assert target.execute('SELECT count(*) FROM locations WHERE is_private=1').fetchone()[0] == 11


def test_mange_tomme_svar_paa_rad_stopper_vasken(tmp_path):
    # En sesjon som har sluttet å svare, skal fortsatt stoppe vasken i stedet for å svi av kvoten.
    shared, target, state = _rotasjonsbaser(tmp_path, vask.MAKS_TOMME_PAA_RAD + 5)
    ao = TomAO({})
    try:
        vask.vask(shared, target, state, ao, maks_nye=100, rotasjon=1000)
    except vask.x.TomtSvar:
        pass
    else:
        raise AssertionError('vasken skulle stoppet')
    assert len(ao.kalt) == vask.MAKS_TOMME_PAA_RAD


class LukkbarAO:
    def __init__(self):
        self.lukket = False

    def close(self):
        self.lukket = True


def test_ao_feil_gir_nytt_forsok_etter_pause(tmp_path):
    # Feltfunn nov.–des. 2026: AO svarer HTTP 500 om natta, og vasken ga opp ved første feil.
    state = vask.tilstand(tmp_path / 'state.db')
    sesjoner, ventet = [], []

    def lag_api():
        sesjoner.append(LukkbarAO())
        return sesjoner[-1]

    def kjor(api):
        if len(sesjoner) < 3:
            raise vask.x.ExtractError('AO svarte HTTP 500.')
        return {'nye_sjekket': 1}

    teller = vask.med_nye_forsok(lag_api, kjor, state, forsok=3, pause=900, vent=ventet.append)

    assert teller == {'nye_sjekket': 1, 'forsøk': 3}
    assert ventet == [900, 900] and all(s.lukket for s in sesjoner)


def test_gir_opp_etter_siste_forsok(tmp_path):
    state = vask.tilstand(tmp_path / 'state.db')
    ventet = []

    def kjor(api):
        raise vask.x.ExtractError('AO svarte HTTP 500.')

    try:
        vask.med_nye_forsok(LukkbarAO, kjor, state, forsok=2, pause=900, vent=ventet.append)
    except vask.x.ExtractError:
        pass
    else:
        raise AssertionError('skulle gitt opp')
    assert ventet == [900]  # ingen pause etter siste forsøk


def test_hver_kjoring_starter_paa_utgangstempoet(tmp_path):
    # Feltfunn des. 2026: lagret tempo sto fast på 30 s mellom kall, og vasken tok et døgn.
    state = vask.tilstand(tmp_path / 'state.db')
    with state:
        vask.x.set_meta(state, 'adaptive_delay', vask.x.ADAPTIVE_CEILING)
    api = vask.ao_klient(state, max_requests=10)
    try:
        assert api.delay == vask.x.ADAPTIVE_START and api.adaptive
    finally:
        api.close()


def test_vasken_stopper_rolig_ved_frist_og_fortsetter_neste_natt(tmp_path):
    # Kjetil, des. 2026: vasken skal gå om natta og ikke forstyrre AO på dagtid.
    shared, target = baser(tmp_path)
    state = vask.tilstand(tmp_path / 'state.db')
    vask.x.set_meta(state, 'df_cursor', '2026-11-25 07:40:15')
    ao = FalskAO({1: detalj(1), 2: detalj(2, privat=True), 3: detalj(3, fugl=False),
                  7: detalj(7), 8: detalj(8, privat=True)})
    klokke = iter([0, 100, 100, 100, 100])  # fristen nås før andre kall

    teller = vask.vask(shared, target, state, ao, maks_nye=100, rotasjon=100, frist=50,
                       naa=lambda: next(klokke))

    assert teller['stoppet_ved_frist'] and ao.kalt == [1]
    assert vask.x.get_meta(state, 'rotasjon_cursor', 0) == 0
    ao.kalt.clear()
    teller = vask.vask(shared, target, state, ao, maks_nye=100, rotasjon=100)
    assert ao.kalt[:2] == [2, 3] and 'stoppet_ved_frist' not in teller


def test_ingen_nye_forsok_som_gaar_over_i_dagen(tmp_path):
    state = vask.tilstand(tmp_path / 'state.db')
    ventet = []

    def kjor(api):
        raise vask.x.ExtractError('AO svarte HTTP 500.')

    try:
        vask.med_nye_forsok(LukkbarAO, kjor, state, forsok=3, pause=900, vent=ventet.append,
                            frist=1000, naa=lambda: 500)
    except vask.x.ExtractError:
        pass
    else:
        raise AssertionError('skulle gitt opp')
    assert ventet == []


def test_neste_frist_er_samme_morgen_naar_vasken_starter_om_natta():
    import datetime
    natt = datetime.datetime(2026, 12, 22, 2, 30)
    assert vask.neste_frist('06:00', natt) == datetime.datetime(2026, 12, 22, 6, 0).timestamp()
    dag = datetime.datetime(2026, 12, 22, 14, 0)
    assert vask.neste_frist('06:00', dag) == datetime.datetime(2026, 12, 23, 6, 0).timestamp()


def test_rotasjonen_tar_bare_steder_dagens_funn_har_sett_nylig(tmp_path):
    # Des. 2026: 32 700 private i rotasjonen, men bare ≈5 000 brukt i funn siste måned.
    shared, target, state = _rotasjonsbaser(tmp_path, 5)
    shared.executemany(
        "INSERT INTO locations VALUES (?,'Privat',59.9,10.7,0,0,NULL,'Oslo','Oslo','dagens-funn','2026-11-01',?)",
        [(101, '2026-12-20 10:00:00'), (102, '2026-10-01 10:00:00'), (104, '2026-12-21 10:00:00')])
    ao = FalskAO({sid: detalj(sid, privat=True) for sid in range(100, 105)})

    teller = vask.vask(shared, target, state, ao, maks_nye=100, rotasjon=100, aktiv_fra='2026-11-22 00:00:00')

    assert ao.kalt == [101, 104] and teller['rotasjon_sjekket'] == 2
    assert vask.x.get_meta(state, 'rotasjon_cursor') == 0  # runden er ferdig
