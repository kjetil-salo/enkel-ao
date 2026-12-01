"""
Pattedyr (MVP): det lille som skiller en pattedyrimport fra en fugleimport hos AO.

Pattedyr er bevisst holdt utenfor hovedappen. De har sin egen side
(`public/pattedyr.html`) og egne ruter (`/api/pattedyr/...`). Hovedappen vet ikke
at de finnes. Utgangspunktet var Espens PR #15, se docs/pattedyr-mvp.md.

AOs importmal for pattedyr (artsgruppe 11) har ikke kolonnen «Superlokalitet»,
men har «Enhet» etter Antall og «Metode» etter Aktivitet. Alt annet er likt
fugleformatet. CSV-en bygges derfor fra `observations_to_csv` og flyttes om på
etterpå, i stedet for å kopiere formateringen av dato, tid, kommentarer og
importmarkør. Fuglekoden røres ikke.
"""

import logging
import os

from src.ao_import import observations_to_csv

logger = logging.getLogger('fugleobs')

PATTEDYR_GRUPPE_ID = '11'

_SUPERLOKALITET = 2   # indeks i fuglemalen
_ANTALL = 10          # indeks i fuglemalen, før Superlokalitet fjernes
_AKTIVITET = 13       # indeks i fuglemalen, før Superlokalitet fjernes


def pattedyr_csv(observations):
    """Bygg AO-import-CSV i pattedyrformatet (artsgruppe 11)."""
    fugl = observations_to_csv(observations).split('\r\n')
    linjer = []
    for nr, linje in enumerate(fugl):
        kolonner = linje.split('\t')
        if nr == 0:
            enhet, metode = 'Enhet', 'Metode'
        else:
            obs = observations[nr - 1]
            enhet, metode = obs.get('unit') or '', obs.get('discoveryMethod') or ''
        # Sett inn bakfra, så indeksene foran ikke forskyves underveis
        kolonner.insert(_AKTIVITET + 1, metode)
        kolonner.insert(_ANTALL + 1, enhet)
        del kolonner[_SUPERLOKALITET]
        linjer.append('\t'.join(kolonner))
    return '\r\n'.join(linjer)


PATTEDYR_MAKS_PER_SENDING = 100

_TEKSTFELT = ('unit', 'activity', 'discoveryMethod', 'comment', 'privateComment')


def pattedyr_obs(obs):
    """Plukk ut feltene pattedyrsiden har, eller None hvis funnet ikke kan sendes.

    Lokaliteten må være en ID (brukerens egen private lokalitet). Et navn alene
    ville latt AO gjette, og AO tillater uansett ikke pattedyr på felles lokaliteter.
    """
    if not isinstance(obs, dict):
        raise TypeError('Funn må være et objekt')
    art = obs.get('species')
    navn = (art.get('taxonName') or '').strip() if isinstance(art, dict) else ''
    sted = str(obs.get('placeId') or '').strip()
    tid = obs.get('timestamp')
    if not navn or not sted.isdigit() or not isinstance(tid, str) or not tid:
        return None
    antall = obs.get('count')
    if antall is not None:
        antall = int(antall)
        if antall < 1:
            return None
    renset = {
        'species': {'taxonName': navn, 'taxonId': art.get('taxonId')},
        'placeId': int(sted),
        'timestamp': tid,
        'count': antall,
    }
    if isinstance(obs.get('tilKlokkeslett'), str) and obs['tilKlokkeslett']:
        renset['tilKlokkeslett'] = obs['tilKlokkeslett']
    for felt in _TEKSTFELT:
        verdi = obs.get(felt)
        if isinstance(verdi, str) and verdi.strip():
            renset[felt] = verdi.strip()[:1000]
    return renset


# --- Lokaliteter for pattedyrkartet ------------------------------------------------
#
# Pattedyr kan ikke rapporteres på allmenne fuglelokaliteter. Hvilke lokaliteter som er
# gyldige, avgjør AO selv: rapportkartet på artsobservasjoner.no henter dem fra
# `/Map/GetSitesGeoJson` med brukerens artsgruppe. Samme kall med `speciesGroupId=11`
# gir derfor nøyaktig de lokalitetene AO viser når man rapporterer pattedyr der, både
# brukerens egne og andres offentlige for andre artsgrupper. Fuglekartet bruker samme
# endepunkt med gruppe 0, bare for å finne brukerens private (se _fetch_private_site_ids).

_AO = 'https://www.artsobservasjoner.no'
_MAKS_BOKS_GRADER = 0.5   # vern mot å be AO om halve landet i ett kall
_logget_egenskaper = False


def _mercator_til_wgs84(x, y):
    import math
    lon = x * 180 / 20037508.34
    lat = math.degrees(math.atan(math.exp(y * math.pi / 20037508.34)) * 2 - math.pi / 2)
    return lat, lon


def _punkt(koordinater):
    """[x, y] i Web Mercator eller lon/lat → (lat, lon)."""
    x, y = float(koordinater[0]), float(koordinater[1])
    if abs(x) > 180 or abs(y) > 90:
        return _mercator_til_wgs84(x, y)
    return y, x


def _midtpunkt(geometri):
    """Et representativt punkt for et Point eller et (Multi)Polygon."""
    if not isinstance(geometri, dict):
        return None
    k = geometri.get('coordinates')
    try:
        if geometri.get('type') == 'Point':
            return _punkt(k)
        ring = k[0] if geometri.get('type') == 'Polygon' else k[0][0]
        punkter = [_punkt(p) for p in ring]
        return (sum(p[0] for p in punkter) / len(punkter), sum(p[1] for p in punkter) / len(punkter))
    except (TypeError, ValueError, IndexError, ZeroDivisionError):
        return None


def les_geojson_lokaliteter(data):
    """GetSitesGeoJson-svar → [{id, name, lat, lon, isPrivate}], uten dubletter."""
    global _logget_egenskaper
    funnet = {}
    if not isinstance(data, dict):
        return []
    for lag in ('points', 'polygons'):
        for feature in (data.get(lag) or {}).get('features', []) or []:
            if not isinstance(feature, dict):
                continue
            egenskaper = feature.get('properties') or {}
            if not _logget_egenskaper and egenskaper:
                # Feltnavnene er ikke dokumentert av AO; logges én gang for verifisering
                logger.info(f'[PATTEDYR] GetSitesGeoJson-egenskaper: {sorted(egenskaper)}')
                _logget_egenskaper = True
            sid = egenskaper.get('siteId') or egenskaper.get('id') or feature.get('id')
            try:
                sid = int(sid)
            except (TypeError, ValueError):
                continue
            if sid in funnet and lag == 'polygons':
                continue
            punkt = _midtpunkt(feature.get('geometry'))
            if not punkt:
                continue
            navn = (egenskaper.get('name') or egenskaper.get('siteName') or egenskaper.get('Name')
                    or egenskaper.get('title') or egenskaper.get('label') or '')
            funnet[sid] = {
                'id': sid, 'name': str(navn).strip() or f'Lokalitet {sid}',
                'lat': round(punkt[0], 6), 'lon': round(punkt[1], 6),
                'isPrivate': bool(egenskaper.get('isPrivate')),
            }
    return list(funnet.values())


def _struktur(data):
    if isinstance(data, dict):
        return {k: (len(v.get('features') or []) if isinstance(v, dict) and 'features' in v
                    else type(v).__name__) for k, v in data.items()}
    return type(data).__name__


def _diagnose(klient, cookies, x1, y1, x2, y2, user_id, data):
    """MIDLERTIDIG: forstå hvorfor AO svarer tomt for artsgruppe 11. Fjernes når kjent."""
    logger.info(f'[PATTEDYR-DIAGNOSE] struktur gruppe 11: {_struktur(data)}')
    logger.info(f'[PATTEDYR-DIAGNOSE] userId={user_id!r} bbox={int(x1)},{int(y1)},{int(x2)},{int(y2)} '
                f'cookies={sorted(cookies)}')
    for gruppe, zoom in (('0', 16), ('11', 14), ('8', 16)):
        try:
            r = klient.post(f'{_AO}/Map/GetSitesGeoJson', cookies=cookies, timeout=15,
                            headers={'X-Requested-With': 'XMLHttpRequest', 'Origin': _AO,
                                     'Referer': f'{_AO}/SubmitSighting/Report'},
                            json={'zoomLevel': zoom, 'bbox': f'{int(x1)},{int(y1)},{int(x2)},{int(y2)}',
                                  'userId': int(user_id), 'coordSyst': 0,
                                  'speciesGroupId': gruppe, 'taxonId': None})
            logger.info(f'[PATTEDYR-DIAGNOSE] gruppe {gruppe}: HTTP {r.status_code} '
                        f'type={r.headers.get("content-type")} lengde={len(r.content)} '
                        f'enc={r.headers.get("content-encoding")} start={r.text[:120]!r}')
            d = r.json() if r.text.strip().startswith('{') else None
            eksempel = None
            for lag in ('points', 'polygons'):
                f = ((d or {}).get(lag) or {}).get('features') or []
                if f:
                    eksempel = sorted((f[0].get('properties') or {}).keys())
                    break
            logger.info(f'[PATTEDYR-DIAGNOSE] gruppe {gruppe} zoom {zoom}: {_struktur(d)} egenskaper={eksempel}')
        except Exception as e:
            logger.info(f'[PATTEDYR-DIAGNOSE] gruppe {gruppe} feilet: {e}')


def hent_lokaliteter(nord, sor, ost, vest, login_token, auth_cookie, user_id=None,
                     username=None, client_ip=None):
    """Lokaliteter AO godtar for pattedyr i kartutsnittet.

    Svarer alltid et dict: {sites, refreshedAuthCookie, refreshedLoginToken, needsLogin}.
    AO-feil gir tom liste (ekstern-API-konvensjonen), aldri unntak.
    """
    import httpx
    from src.api_handlers import _ensure_auth, _wgs84_to_mercator
    from src.ao_import_httpx import fetch_csrf_tokens

    svar = {'sites': [], 'refreshedAuthCookie': None, 'refreshedLoginToken': None, 'needsLogin': False}
    nord, sor, ost, vest = (float(v) for v in (nord, sor, ost, vest))
    if nord - sor > _MAKS_BOKS_GRADER or ost - vest > _MAKS_BOKS_GRADER * 2 or nord <= sor or ost <= vest:
        return svar
    user_id = user_id or (login_token.split(':')[0] if login_token and ':' in login_token else None)
    if not (login_token and auth_cookie and user_id):
        svar['needsLogin'] = True
        return svar

    try:
        auth, ny_auth, ny_login = _ensure_auth(auth_cookie, user_id, login_token,
                                               username=username, client_ip=client_ip)
        svar['refreshedAuthCookie'], svar['refreshedLoginToken'] = ny_auth, ny_login
        login_token = ny_login or login_token
        if not auth:
            svar['needsLogin'] = True
            return svar
        if auth.startswith('.ASPXAUTHNO='):
            auth = auth.split('=', 1)[1]

        cookies = {'AcceptCookies': '1', '.ASPXAUTHNO': auth, 'logintoken': login_token}
        try:
            _, csrf, fornyet = fetch_csrf_tokens(login_token, auth)
            if csrf:
                cookies['__RequestVerificationToken'] = csrf
            if fornyet:
                cookies['.ASPXAUTHNO'] = fornyet
                svar['refreshedAuthCookie'] = fornyet
        except Exception as e:
            logger.debug(f'[PATTEDYR] CSRF-token til kartet feilet: {e}')

        x1, y1 = _wgs84_to_mercator(sor, vest)
        x2, y2 = _wgs84_to_mercator(nord, ost)
        with httpx.Client() as klient:
            resp = klient.post(
                f'{_AO}/Map/GetSitesGeoJson',
                headers={
                    'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:147.0) Gecko/20100101 Firefox/147.0',
                    'Accept': '*/*', 'X-Requested-With': 'XMLHttpRequest',
                    'Origin': _AO, 'Referer': f'{_AO}/SubmitSighting/Report',
                },
                cookies=cookies,
                json={'zoomLevel': 16, 'bbox': f'{int(x1)},{int(y1)},{int(x2)},{int(y2)}',
                      'userId': int(user_id), 'coordSyst': 0,
                      'speciesGroupId': PATTEDYR_GRUPPE_ID, 'taxonId': None},
                timeout=15, follow_redirects=True,
            )
            resp.raise_for_status()
            tekst = resp.text.strip()
            if tekst.startswith('<'):
                logger.warning('[PATTEDYR] GetSitesGeoJson svarte HTML — sesjonen er utløpt')
                svar['needsLogin'] = True
                return svar
            data = resp.json() if tekst else None
            svar['sites'] = les_geojson_lokaliteter(data)
            logger.info(f'[PATTEDYR] {len(svar["sites"])} lokaliteter i kartutsnittet')
            if not svar['sites'] and os.getenv('PATTEDYR_DIAGNOSE', '1') == '1':
                _diagnose(klient, cookies, x1, y1, x2, y2, user_id, data)
    except Exception as e:
        logger.warning(f'[PATTEDYR] Henting av lokaliteter feilet: {e}')
    return svar
