"""Direkte reserveinnsending via AO3s ordinære innlogging og rapporteringsskjema."""

from datetime import datetime, time, timezone
from functools import lru_cache
import re
from html.parser import HTMLParser
from urllib.parse import urljoin
from zoneinfo import ZoneInfo

import httpx


AO3 = 'https://mobil.artsobservasjoner.no'
AO3_LOGIN = 'https://login.artsobservasjoner.no'
_AO3_HEADERS = {'X-CSRF': '1', 'Accept': 'application/json', 'Origin': AO3}
_OSLO = ZoneInfo('Europe/Oslo')


class _KanIkkeSende(ValueError):
    pass


class _Innloggingsskjema(HTMLParser):
    def __init__(self):
        super().__init__()
        self.skjemaer = []
        self._aktivt = None

    def handle_starttag(self, tag, attrs):
        felt = dict(attrs)
        if tag == 'form':
            self._aktivt = (felt.get('action') or '', [])
        elif tag in ('input', 'button') and self._aktivt and felt.get('name'):
            self._aktivt[1].append(felt)

    def handle_endtag(self, tag):
        if tag == 'form' and self._aktivt:
            self.skjemaer.append(self._aktivt)
            self._aktivt = None


def _følg_innlogging(klient, svar):
    for _ in range(10):
        if not svar.is_redirect:
            svar.raise_for_status()
            return svar
        url = httpx.URL(urljoin(str(svar.url), svar.headers['location']))
        if (url.scheme != 'https' or url.port not in (None, 443)
                or url.host not in ('mobil.artsobservasjoner.no', 'login.artsobservasjoner.no')):
            raise _KanIkkeSende('AO3 ga en ukjent innloggingsadresse.')
        svar = klient.get(url)
    raise _KanIkkeSende('AO3 ga for mange omdirigeringer.')


def _logg_inn(klient, epost, passord):
    side = _følg_innlogging(klient, klient.get(AO3 + '/bff/login?returnUrl=/contribute/submit-sightings'))
    parser = _Innloggingsskjema()
    parser.feed(side.text)
    for handling, felter in parser.skjemaer:
        passordfelt = next((f for f in felter if f.get('type') == 'password'), None)
        epostfelt = next((f for f in felter if f.get('type') == 'email' or f.get('autocomplete') == 'username'), None)
        if passordfelt and epostfelt:
            break
    else:
        raise _KanIkkeSende('AO3-innloggingen er utilgjengelig.')

    adresse = httpx.URL(urljoin(str(side.url), handling))
    if adresse.scheme != 'https' or adresse.port not in (None, 443) or adresse.host != 'login.artsobservasjoner.no':
        raise _KanIkkeSende('AO3 ga en ukjent adresse for innlogging.')
    data = {f['name']: f.get('value', '') for f in felter if f.get('type') in ('hidden', 'submit')}
    data[epostfelt['name']] = epost
    data[passordfelt['name']] = passord
    svar = klient.post(adresse, data=data, headers={'Origin': AO3_LOGIN, 'Referer': str(side.url)})
    if svar.status_code not in (302, 303):
        raise _KanIkkeSende('AO3 godtok ikke direkte innlogging. Logg inn på AO3 med e-post.')
    _følg_innlogging(klient, svar)
    krav = klient.get(AO3 + '/bff/user', headers=_AO3_HEADERS).raise_for_status().json()
    identitet = {f['type']: f.get('value') for f in krav}
    if not identitet.get('user_account_id'):
        raise _KanIkkeSende('AO3-innloggingen kunne ikke bekreftes.')
    return identitet


def _private_lokaliteter(klient):
    def hent_side(side):
        return klient.get(AO3 + '/core/Sites/ByUser', headers=_AO3_HEADERS,
                          params={'pageNumber': side, 'pageSize': 50}).raise_for_status().json()

    første = hent_side(1)
    rader = list(første['data'])
    for side in range(2, første['totalPages'] + 1):
        rader.extend(hent_side(side)['data'])
    return [
        {'id': rad['id'], 'name': rad['name'], 'lat': rad['latitude'], 'lon': rad['longitude'],
         'acc': rad.get('accuracy'), 'municipality': rad.get('municipalityName')}
        for rad in rader if rad.get('isPrivate') is True
    ]


def ao3_utilgjengelig(feil):
    """Nettverksfeil eller 5xx fra AO3: tjenesten svarer ikke, legitimasjonen er ikke prøvd."""
    if isinstance(feil, httpx.RequestError):
        return True
    return isinstance(feil, httpx.HTTPStatusError) and feil.response.status_code >= 500


def logg_inn_pa_ao3(epost, passord, *, med_lokaliteter=False, skill_nede=False):
    """Bekreft legitimasjonen, og hent eventuelt egne private lokaliteter i samme sesjon.

    Gir None ved avvist eller ubekreftet innlogging. Med `skill_nede=True` gir en
    nettverksfeil eller 5xx i stedet `{'success': False, 'code': 'ao3_unavailable'}`,
    så brukeren ikke får beskjed om å sjekke passordet når AO3 er nede.
    """
    try:
        with httpx.Client(timeout=12, headers={'User-Agent': 'Enkel-AO (rapportering)'}) as klient:
            _logg_inn(klient, epost, passord)
            resultat = {'success': True, 'via': 'ao3'}
            if med_lokaliteter:
                try:
                    resultat['sites'] = _private_lokaliteter(klient)
                except (httpx.HTTPError, ValueError, KeyError, TypeError, AttributeError):
                    resultat['degradert'] = True
            return resultat
    except (httpx.HTTPError, ValueError, KeyError, TypeError, AttributeError) as feil:
        if skill_nede and ao3_utilgjengelig(feil):
            return {'success': False, 'code': 'ao3_unavailable'}
        return None


def kontonokkel(identitet):
    """Samme nøkkel som `arbeidsliste_auth.hent_ao_konto` leser hos AO 2.

    AO 3s `user_id` er samme tall som AO 2s `EditUser.User.Id` (målt 25.12.2026, se
    docs/ao2-ao3-modus.md). `user_account_id` er et annet nummer og må ikke brukes.
    """
    bruker = str(identitet.get('user_id') or '')
    return f'ao:{bruker}' if re.fullmatch(r'[1-9][0-9]{0,19}', bruker) else None


def hent_ao3_konto(epost, passord):
    """(kontonøkkel, alias) for den innloggede, eller None når det ikke kan bekreftes."""
    try:
        with httpx.Client(timeout=12, headers={'User-Agent': 'Enkel-AO (rapportering)'}) as klient:
            identitet = _logg_inn(klient, epost, passord)
            nokkel = kontonokkel(identitet)
            konto = klient.get(f"{AO3}/core/Users/Account/{int(identitet['user_account_id'])}",
                               headers=_AO3_HEADERS).raise_for_status().json()
            alias = konto['alias']
            # Kontosiden må si det samme som innloggingen før vi gir ut noens arbeidsliste.
            if nokkel and nokkel == f"ao:{konto['userId']}" and alias.strip() and len(alias) <= 80:
                return nokkel, alias
    except (httpx.HTTPError, ValueError, KeyError, TypeError, AttributeError):
        pass
    return None


@lru_cache(maxsize=1)
def _verdilister():
    svar = httpx.get(AO3 + '/lists/Lists/GetAllLists', params={'languageCode': 'nb'},
                     headers=_AO3_HEADERS, timeout=8).raise_for_status().json()
    fugl = {navn: next(r for r in svar[navn] if r['speciesGroupId'] == 8)
            for navn in ('speciesGroupActivities', 'speciesGroupStages', 'speciesGroupGenders')}
    aktiviteter = [a for kategori in fugl['speciesGroupActivities']['activityCategories'] for a in kategori['activity']]
    return tuple({r['resourceLabel'].strip().casefold(): r['id'] for r in rader}
                 for rader in (aktiviteter, fugl['speciesGroupStages']['stages'], fugl['speciesGroupGenders']['genders']))


@lru_cache(maxsize=4)
def _verdilister_gruppe(gruppe):
    """Som _verdilister(), for en annen artsgruppe enn fugl (pattedyr: 11), med enhet og metode.

    Fugleveien bruker fortsatt _verdilister() uendret. Feltnavnene er fra Espens PR #15.
    """
    svar = httpx.get(AO3 + '/lists/Lists/GetAllLists', params={'languageCode': 'nb'},
                     headers=_AO3_HEADERS, timeout=8).raise_for_status().json()
    lister = {navn: next((r for r in svar.get(navn, []) if r['speciesGroupId'] == gruppe), {})
              for navn in ('speciesGroupActivities', 'speciesGroupStages', 'speciesGroupGenders',
                           'speciesGroupUnits', 'speciesGroupDiscoveryMethods')}
    aktiviteter = [a for kategori in lister['speciesGroupActivities'].get('activityCategories', [])
                   for a in kategori.get('activity', [])]
    return tuple({r['resourceLabel'].strip().casefold(): r['id'] for r in rader}
                 for rader in (aktiviteter, lister['speciesGroupStages'].get('stages', []),
                               lister['speciesGroupGenders'].get('genders', []),
                               lister['speciesGroupUnits'].get('units', []),
                               lister['speciesGroupDiscoveryMethods'].get('discoveryMethods', [])))


@lru_cache(maxsize=2048)
def _ao3_art(takson_id):
    return httpx.get(f'{AO3}/core/Taxons/{takson_id}/Information', headers=_AO3_HEADERS,
                     timeout=8).raise_for_status().json()


def _lokal_tid(verdi):
    dato = datetime.fromisoformat(verdi.replace('Z', '+00:00'))
    return dato.astimezone(_OSLO) if dato.tzinfo else dato.replace(tzinfo=_OSLO)


def _dato(dato):
    midnatt = datetime.combine(dato.date(), time(), _OSLO)
    return midnatt.astimezone(timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z')


def _prepare(funn, artsgruppe=8):
    # Felter som krever egen flyt eller som ikke er verifisert i AO3, går til manuell import.
    if (any(funn.get('coObservers') or [])
            or any(funn.get(k) for k in ('photo', 'secondhand', 'interesting', 'notSpontaneous', 'hideUntil'))):
        raise _KanIkkeSende('Bruk AO3-importen for å kontrollere alle feltene i lista.')
    if funn.get('project'):
        # AO3-veien knytter ikke prosjekt. Uten denne sperren ble prosjektet borte i stillhet.
        raise _KanIkkeSende('Bruk AO3-importen for funn som skal knyttes til et prosjekt.')
    if funn.get('comment') and funn.get('privateComment'):
        raise _KanIkkeSende('Bruk AO3-importen for å ta med både offentlig og privat merknad.')
    art = funn['species']
    takson = int(art['taxonId'])
    sted = int(funn['placeId'])
    # Ukjent antall (se docs/ukjent-antall-og-uoppgitt-aktivitet.md) gir count=None —
    # 0 er aldri et ekte antall, så den eksisterende min(...)<1-sjekken under fanger
    # det uttrykt og sender funnet til manuell AO3-import i stedet for å kaste.
    antall = int(funn['count']) if funn.get('count') is not None else 0
    if min(takson, sted, antall) < 1:
        raise _KanIkkeSende('Bruk AO3-importen for funn uten entydig art, lokalitet eller antall.')
    ao3_art = _ao3_art(takson)
    navn = ((ao3_art.get('vernacularName') or {}).get('name') or '').strip().casefold()
    if ao3_art['speciesGroupId'] != artsgruppe or navn != art['taxonName'].strip().casefold():
        raise _KanIkkeSende('Artens navn og ID kunne ikke verifiseres i AO3.')

    if artsgruppe == 8:
        aktiviteter, alder, kjønn = _verdilister()
        enheter = metoder = {}
    else:
        aktiviteter, alder, kjønn, enheter, metoder = _verdilister_gruppe(artsgruppe)
    fra = _lokal_tid(funn['timestamp'])
    til = _lokal_tid(funn['tilKlokkeslett']) if funn.get('tilKlokkeslett') else fra
    felter = {
        'taxonId': takson, 'siteId': sted, 'quantity': antall,
        'discovererIds': [],
        'startDate': _dato(fra),
        'startTime': None if fra.time() == time() else fra.strftime('%H:%M'),
        'endTime': None if til.time() == time() else til.strftime('%H:%M'),
        'fromOrakel': False,
        # AO3s skjema sender også en standardverdi her ved en eksisterende lokalitet.
        'newSiteInfo': {'siteName': '', 'longitude': 0, 'latitude': 0,
                        'isPolygon': False, 'polygonCoordinates': None, 'accuracy': 200},
    }
    if til.date() != fra.date():
        felter['endDate'] = _dato(til)
    for appfelt, ao3felt, verdier in (
        ('activity', 'activityId', aktiviteter), ('age', 'stageId', alder), ('gender', 'genderId', kjønn),
        ('unit', 'unitId', enheter), ('discoveryMethod', 'discoveryMethodId', metoder),
    ):
        if verdi := (funn.get(appfelt) or '').strip().casefold():
            felter[ao3felt] = verdier[verdi]
    for merknad in ('comment', 'privateComment'):
        if funn.get(merknad):
            felter[merknad] = funn[merknad]
    for appfelt, ao3felt in (('uncertain', 'unsureDetermination'), ('notRefound', 'notRecovered'), ('notFound', 'notPresent')):
        if funn.get(appfelt):
            felter[ao3felt] = True
    return felter


def send_via_ao3(epost, passord, observasjoner, artsgruppe=8, eier=None):
    """Opprett og verifiser bare denne sendingens utkast før ID-ene publiseres samlet.

    `artsgruppe` er AOs artsgruppe-ID. Fugl (8) er standard; pattedyrsiden sender 11.
    `eier` er kontonøkkelen en innhentet arbeidsliste tilhører. Stemmer den ikke med
    innloggingen, stopper sendingen før noe er opprettet.
    """
    innsending_startet = False
    try:
        klargjort = [_prepare(funn, artsgruppe) for funn in observasjoner]
        with httpx.Client(timeout=12, headers={'User-Agent': 'Enkel-AO (rapportering)'}) as klient:
            identitet = _logg_inn(klient, epost, passord)
            if eier is not None and kontonokkel(identitet) != eier:
                return {'success': False, 'code': 'ao3_feil_eier'}
            observatør = int(identitet['user_id'])
            if observatør <= 0:
                raise _KanIkkeSende('AO3 ga ikke en gyldig observatør-ID.')
            ider = []
            for funn in klargjort:
                innsending_startet = True
                svar = klient.post(AO3 + '/core/Sightings',
                                  json={**funn, 'observerIds': [observatør]}, headers=_AO3_HEADERS)
                if svar.status_code != 201:
                    raise _KanIkkeSende('AO3 bekreftet ikke opprettelsen av utkastet.')
                funn_id = svar.json()['id']
                if type(funn_id) is not int or funn_id <= 0 or funn_id in ider:
                    raise _KanIkkeSende('AO3 ga ingen entydig kvittering for utkastet.')
                detalj = klient.get(f'{AO3}/core/Sightings/{funn_id}', headers=_AO3_HEADERS).raise_for_status().json()
                if (detalj['id'] != funn_id or detalj['site']['id'] != funn['siteId']
                        or detalj['taxon']['id'] != funn['taxonId']
                        or detalj['quantity'] != funn['quantity']
                        or not any(o['id'] == observatør for o in detalj['observers'])
                        or not detalj['sightingStateType'] or detalj['sightingStateType'] == 'Published'):
                    raise _KanIkkeSende('AO3-utkastet kunne ikke verifiseres.')
                ider.append(funn_id)
            klient.put(AO3 + '/core/Sightings/Publish', json=ider, headers=_AO3_HEADERS).raise_for_status()
            for funn_id in ider:
                detalj = klient.get(f'{AO3}/core/Sightings/{funn_id}', headers=_AO3_HEADERS).raise_for_status().json()
                if detalj.get('sightingStateType') != 'Published':
                    raise _KanIkkeSende('AO3 bekreftet ikke publisering av alle funnene.')
            return {'success': True, 'published': True, 'count': len(ider), 'via': 'ao3'}
    except (httpx.HTTPError, KeyError, TypeError, ValueError, StopIteration, AttributeError):
        if innsending_startet:
            return {'success': False, 'code': 'ao3_unconfirmed'}
        return {'success': False, 'code': 'ao3_manual'}
