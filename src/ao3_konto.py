"""
Arts-tall, artsliste, meldinger og varsler fra AO 3, i samme svarformat som AO2-veien
(`ao_species_stats.py` og meldingsfunksjonene i `ao_import_httpx.py`), pluss sjeldenhetsvarsel, prosjekter, køteller og ny
privat lokalitet. Bare `opprett_lokalitet_ao3` skriver noe hos AO 3, og den publiserer aldri.

Målt 26.12.2026 (docs/ao2-ao3-modus.md):

    GET /statistics/TopList/SpeciesList?userId=&speciesGroupId=8[&year=]  → åpent, `totalCount` + artene
    GET /core/Inbox/UnreadCount                                           → krever innlogging
    GET /core/Inbox/Conversations[/{id}]                                  → markerer ikke som lest selv
                                                                            (AO 3 har et eget Read-kall)
    GET /core/Inbox/Notifications                                         → kan markere som lest
    POST /core/ValidationRules/ValidateSighting                           → krever innlogging, bare lesing
    GET /core/Projects?onlyUserProjects=true | ?reporting=true            → egne | alle man kan rapportere til
    GET /core/Sightings/ByUser/Unpublished                                → krever innlogging, `totalCount`

Innloggingen trengs også for arts-tallene: den gir brukerens AO3-ID, som klienten ikke har.
"""

from datetime import datetime, timedelta
import hashlib
import hmac
import logging
import os
import threading
import time

import httpx

from src.ao3_import import _AO3_HEADERS, _dato, _logg_inn, _lokal_tid, _OSLO, AO3, ao3_utilgjengelig
from src.ao_projects import MAKS_SOKELENGDE, MAKS_TREFF

logger = logging.getLogger('fugleobs')

_FUGLER = 8
# Hele lista i ett kall: 339 arter tok 0,6 s. AO 3 svarer 400 på mer enn 1000 per side,
# som er langt over antall fuglearter funnet i Norge.
_MAKS_ARTER = 1000


# Innloggingen tar rundt 2 sekunder, og sjeldenhetsvarselet spør for hver art. Økta gjenbrukes
# derfor en kort stund, bare i minnet. Nøkkelen er en HMAC med en tilfeldig nøkkel per prosess,
# så passordet lagres ikke. `None` som økt = nylig avvist, så feil passord ikke prøves igjen og
# igjen mot AO 3.
_OKT_TTL_SEK = 10 * 60
_AVVIST_TTL_SEK = 2 * 60
_MAKS_OKTER = 500
_okt_hemmelighet = os.urandom(32)
_okter = {}
_okt_laas = threading.Lock()


def _okt_nokkel(epost, passord):
    return hmac.new(_okt_hemmelighet, f'{epost}\0{passord}'.encode(), hashlib.sha256).digest()


def _husk_okt(nokkel, okt, ttl):
    naa = time.monotonic()
    with _okt_laas:
        for gammel in [n for n, (utloper, _) in _okter.items() if utloper <= naa]:
            del _okter[gammel]
        if len(_okter) >= _MAKS_OKTER:
            del _okter[next(iter(_okter))]
        _okter[nokkel] = (naa + ttl, okt)


def _med_innlogging(epost, passord, hent):
    """Kjør `hent(klient, bruker_id)`. None = vet ikke, {'needsLogin': True} = avvist innlogging."""
    nokkel = _okt_nokkel(epost, passord)
    try:
        with _okt_laas:
            utloper, okt = _okter.get(nokkel, (0, None))
        if utloper > time.monotonic():
            if okt is None:
                return {'needsLogin': True}
            try:
                with httpx.Client(timeout=12, headers={'User-Agent': 'Enkel-AO (rapportering)'},
                                  cookies=okt[0]) as klient:
                    return hent(klient, okt[1])
            except httpx.HTTPStatusError as feil:
                if feil.response.status_code not in (401, 403):
                    raise
                # Økta er død hos AO 3. Kallet ble avvist, så det er trygt å gjøre på nytt.
        with httpx.Client(timeout=12, headers={'User-Agent': 'Enkel-AO (rapportering)'}) as klient:
            try:
                bruker_id = int(_logg_inn(klient, epost, passord)['user_id'])
            except (httpx.HTTPError, ValueError, KeyError, TypeError, AttributeError) as feil:
                if ao3_utilgjengelig(feil):
                    return None
                _husk_okt(nokkel, None, _AVVIST_TTL_SEK)
                return {'needsLogin': True}
            _husk_okt(nokkel, (httpx.Cookies(klient.cookies), bruker_id), _OKT_TTL_SEK)
            return hent(klient, bruker_id)
    except Exception as feil:
        logger.warning('[AO3-KONTO] Kunne ikke hente fra AO 3: %s', type(feil).__name__)
        return None


def _artsliste(klient, bruker_id, aar, antall):
    parametre = {'userId': bruker_id, 'speciesGroupId': _FUGLER, 'PageNumber': 1, 'PageSize': antall}
    if aar:
        parametre['year'] = aar
    return klient.get(AO3 + '/statistics/TopList/SpeciesList', params=parametre,
                      headers=_AO3_HEADERS, timeout=20).raise_for_status().json()


def hent_artstall_ao3(epost, passord):
    return _med_innlogging(epost, passord, lambda klient, bruker: {
        'fuglerTotalt': int(_artsliste(klient, bruker, None, 1)['totalCount']),
        'fuglerIAr': int(_artsliste(klient, bruker, datetime.now(_OSLO).year, 1)['totalCount']),
    })


def hent_arter_ao3(epost, passord, aar=None):
    # Datoen er norsk kalenderdag uten tidssone. AO 3 mangler den for noen få arter.
    return _med_innlogging(epost, passord, lambda klient, bruker: {'arter': [
        {'taxonId': art['taxonId'], 'navn': art.get('vernacularName') or art['scientificName'],
         'latin': art['scientificName'], 'dato': (art.get('startDate') or '')[:10]}
        for art in _artsliste(klient, bruker, aar, _MAKS_ARTER)['result']
    ]})


def hent_uleste_ao3(epost, passord):
    def hent(klient, _bruker):
        # Bare tellerne. Selve varsellista kan markere varslene som lest.
        uleste = klient.get(AO3 + '/core/Inbox/UnreadCount', headers=_AO3_HEADERS).raise_for_status().json()
        return {'nyeMeldinger': int(uleste['unreadConversationCount']),
                'nyeVarsler': int(uleste['unreadNotificationCount'])}
    return _med_innlogging(epost, passord, hent)


# AO 3 sender bare typenummeret. Navnene er fra AO 3s nettside, setningene er våre.
_VARSELTEKST = {
    0: 'Kontoen er konvertert', 1: 'endret et funn som er vurdert', 2: 'kommenterte et bilde',
    3: 'meldte fra om en kommentar', 4: 'sendte en melding', 5: 'slettet et funn som er vurdert',
    6: 'kommenterte et bilde', 7: 'la til bilde på et funn du er med på', 8: 'vurderte en sjeldenhetsrapport',
    9: 'Feil i en jobb hos Artsobservasjoner', 10: 'kommenterte et funn', 11: 'kommenterte et funn',
}


def _tid(verdi):
    return _lokal_tid(verdi).strftime('%d.%m.%Y %H:%M') if verdi else ''


def hent_innboks_ao3(epost, passord, antall=5):
    """De nyeste samtalene, i samme form som `fetch_ao_inbox_preview`."""
    def hent(klient, bruker):
        rader = klient.get(AO3 + '/core/Inbox/Conversations', headers=_AO3_HEADERS, params={
            'pageNumber': 1, 'pageSize': antall, 'onlyUnread': 'false', 'isArchived': 'false',
        }).raise_for_status().json()['data']
        return {'meldinger': [{
            'ulest': rad['isRead'] is False,
            'tittel': rad.get('subject') or '',
            'avsender': ', '.join(b['name'] for b in rad.get('users') or [] if b['id'] != bruker),
            'dato': _tid(rad.get('updatedTime')),
            'href': f"{AO3}/conversations/{int(rad['conversationId'])}",
            'samtaleId': int(rad['conversationId']),
        } for rad in rader]}
    return _med_innlogging(epost, passord, hent)


def hent_siste_melding_ao3(epost, passord, samtale_id):
    """Siste innlegg i samtalen. `samtale_id` er kontrollert som positivt heltall av kalleren."""
    def hent(klient, _bruker):
        innlegg = klient.get(f'{AO3}/core/Inbox/Conversations/{samtale_id}',
                             headers=_AO3_HEADERS).raise_for_status().json()['messages']
        siste = max(innlegg, key=lambda m: _lokal_tid(m['creationTime']))
        return {'melding': {'avsender': (siste.get('userFrom') or {}).get('name') or '',
                            'tekst': siste.get('message') or '', 'tidIso': siste['creationTime'],
                            'tidTekst': _tid(siste['creationTime'])}}
    return _med_innlogging(epost, passord, hent)


def hent_varsler_ao3(epost, passord, antall=5):
    """De nyeste varslene. Kan markere dem som lest hos AO 3, så bare etter et trykk fra brukeren."""
    def tekst(rad):
        art = rad.get('taxon') or {}
        navn = (art.get('vernacularName') or art.get('scientificName') or {}).get('name')
        ut = _VARSELTEKST.get(rad['notificationTypeId'], 'Nytt varsel')
        if navn:
            ut += f' ({navn})'
        return f'{ut}: «{rad["comment"]}»' if rad.get('comment') else ut

    def hent(klient, _bruker):
        rader = klient.get(AO3 + '/core/Inbox/Notifications', headers=_AO3_HEADERS,
                           params={'pageNumber': 1, 'pageSize': antall}).raise_for_status().json()['data']
        return {'meldinger': [{'ulest': rad['isRead'] is False, 'avsender': rad.get('userFromPresentationName') or '',
                               'tekst': tekst(rad), 'tidIso': rad['creationTime'], 'tidTekst': _tid(rad['creationTime'])}
                              for rad in rader or []]}
    return _med_innlogging(epost, passord, hent)


def hent_sjeldenhet_ao3(epost, passord, takson_id, lokalitet_id, dato):
    """AO 3s vurdering av art, sted og dato, i samme form som `check_taxon_rarity`.

    AO 3 vurderer ut fra koordinater, så lokaliteten slås opp først. `Interesting` finnes ikke
    i AO 2 og regnes som `Information`, som ikke vises.
    """
    dag = _dato(datetime.strptime(dato, '%Y-%m-%d'))

    def hent(klient, _bruker):
        sted = klient.get(f'{AO3}/core/Sites/{lokalitet_id}', headers=_AO3_HEADERS).raise_for_status().json()
        meldinger = klient.post(AO3 + '/core/ValidationRules/ValidateSighting', headers=_AO3_HEADERS, json={
            'taxonId': takson_id, 'latitude': sted['latitude'], 'longitude': sted['longitude'],
            'sightingStart': dag, 'sightingEnd': dag,
        }).raise_for_status().json()['messages']

        def forste(nivaaer):
            return next(({'Header': m.get('header') or '', 'Body': m.get('body') or ''} for m in meldinger
                         # «=Shared…» er AO 3s interne tekstnøkler, ikke noe å vise
                         if m['warningLevel'] in nivaaer and '=Shared' not in f"{m.get('header')}{m.get('body')}"), None)
        return {'warning': forste(('Warning',)), 'information': forste(('Information', 'Interesting'))}
    return _med_innlogging(epost, passord, hent)


def hent_prosjekter_ao3(epost, passord, sok=''):
    """Som `ao_projects.hent_prosjekter`: tomt søk gir egne prosjekter, ellers egne treff først."""
    sok = (sok or '').strip()[:MAKS_SOKELENGDE].casefold()

    def hent(klient, _bruker):
        def liste(**parametre):
            grupper = klient.get(AO3 + '/core/Projects', params=parametre,
                                 headers=_AO3_HEADERS).raise_for_status().json()
            return [{'id': str(p['id']), 'name': p['projectName']}
                    for g in grupper for p in g.get('projects') or [] if sok in p['projectName'].casefold()]
        egne = liste(onlyUserProjects='true')
        ider = {p['id'] for p in egne}
        andre = [p for p in liste(reporting='true') if p['id'] not in ider] if sok else []
        return {'projects': [{**p, 'mine': p['id'] in ider} for p in egne + andre][:MAKS_TREFF]}
    return _med_innlogging(epost, passord, hent)


def hent_koantall_ao3(epost, passord):
    return _med_innlogging(epost, passord, lambda klient, _bruker: {'count': int(klient.get(
        AO3 + '/core/Sightings/ByUser/Unpublished', params={'pageNumber': 1, 'pageSize': 1},
        headers=_AO3_HEADERS).raise_for_status().json()['totalCount'])})


_GRASPURV = 4397


def opprett_lokalitet_ao3(epost, passord, navn, lat, lon, noyaktighet):
    """Opprett en privat lokalitet, i samme svarform som `create_ao_site`.

    AO 3 har ikke noe eget kall for dette: en ny lokalitet følger med et funn. Vi lager derfor
    et utkast og sletter det med en gang. Lokaliteten blir stående (målt 26.12.2026). Utkastet
    publiseres aldri. AO 3 kan ikke slette lokaliteter, så et uavklart svar prøves ikke på nytt.
    """
    uavklart = {'success': False, 'message': 'AO 3 bekreftet ikke lokaliteten. Se etter den i lista over dine '
                                             'lokaliteter før du prøver igjen.'}

    def slett(klient, utkast):
        for _ in range(3):
            try:
                if klient.delete(f'{AO3}/core/Sightings/{utkast}', headers=_AO3_HEADERS).status_code in (204, 404):
                    return True
            except httpx.HTTPError:
                pass
        return False

    def hent(klient, bruker):
        try:
            svar = klient.post(AO3 + '/core/Sightings', headers=_AO3_HEADERS, json={
                'taxonId': _GRASPURV, 'siteId': 0, 'quantity': 1, 'discovererIds': [], 'observerIds': [bruker],
                'startDate': _dato(datetime.now(_OSLO) - timedelta(days=1)),
                'startTime': '09:00', 'endTime': '09:00', 'fromOrakel': False, 'comment': '',
                'privateComment': 'Midlertidig utkast fra Enkel-AO for å opprette lokaliteten. Kan slettes.',
                'newSiteInfo': {'siteName': navn, 'longitude': lon, 'latitude': lat, 'isPolygon': False,
                                'polygonCoordinates': None, 'accuracy': noyaktighet},
            })
        except httpx.HTTPError:
            return uavklart
        if svar.status_code in (401, 403):
            svar.raise_for_status()
        if 400 <= svar.status_code < 500:
            return {'success': False, 'message': 'AO 3 godtok ikke lokaliteten. Sjekk navnet og posisjonen.'}
        utkast = sted = None
        try:
            utkast = int(svar.raise_for_status().json()['id'])
            sted = klient.get(f'{AO3}/core/Sightings/{utkast}',
                              headers=_AO3_HEADERS).raise_for_status().json()['site']
        except (httpx.HTTPError, KeyError, TypeError, ValueError):
            pass
        ryddet = utkast is None or slett(klient, utkast)
        rest = '' if ryddet else (' Et upublisert utkast med gråspurv ble liggende hos AO 3. '
                                  'Slett det der, ikke publiser det.')
        if not sted or not sted.get('id'):
            return {**uavklart, 'message': uavklart['message'] + rest}
        return {'success': True, 'siteId': sted['id'], 'siteName': sted['name'],
                'message': f'Lokasjon "{sted["name"]}" opprettet (ID: {sted["id"]}).{rest}'}
    return _med_innlogging(epost, passord, hent)
