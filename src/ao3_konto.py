"""
Arts-tall, artsliste, meldinger og varsler fra AO 3, i samme svarformat som AO2-veien
(`ao_species_stats.py` og meldingsfunksjonene i `ao_import_httpx.py`). Bare lesing.

Målt 26.12.2026 (docs/ao2-ao3-modus.md):

    GET /statistics/TopList/SpeciesList?userId=&speciesGroupId=8[&year=]  → åpent, `totalCount` + artene
    GET /core/Inbox/UnreadCount                                           → krever innlogging
    GET /core/Inbox/Conversations[/{id}]                                  → markerer ikke som lest selv
                                                                            (AO 3 har et eget Read-kall)
    GET /core/Inbox/Notifications                                         → kan markere som lest

Innloggingen trengs også for arts-tallene: den gir brukerens AO3-ID, som klienten ikke har.
"""

from datetime import datetime
import logging

import httpx

from src.ao3_import import _AO3_HEADERS, _logg_inn, _lokal_tid, _OSLO, AO3, ao3_utilgjengelig

logger = logging.getLogger('fugleobs')

_FUGLER = 8
# Hele lista i ett kall: 339 arter tok 0,6 s. AO 3 svarer 400 på mer enn 1000 per side,
# som er langt over antall fuglearter funnet i Norge.
_MAKS_ARTER = 1000


def _med_innlogging(epost, passord, hent):
    """Kjør `hent(klient, bruker_id)`. None = vet ikke, {'needsLogin': True} = avvist innlogging."""
    try:
        with httpx.Client(timeout=12, headers={'User-Agent': 'Enkel-AO (rapportering)'}) as klient:
            try:
                bruker_id = int(_logg_inn(klient, epost, passord)['user_id'])
            except (httpx.HTTPError, ValueError, KeyError, TypeError, AttributeError) as feil:
                return None if ao3_utilgjengelig(feil) else {'needsLogin': True}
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
