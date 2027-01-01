"""
Endre, slette og legge bilde på et sendt funn hos AO 3, i samme svarformat som AO2-veien
(`ao_edit.py`, `ao_delete.py`, `upload_photo_to_published_sighting`).

Målt 26.12.2026 på upubliserte utkast (docs/ao2-ao3-modus.md):

    PUT    /core/Sightings/{id}/  → erstatter HELE funnet. Felt som ikke er med, tømmes.
    DELETE /core/Sightings/{id}   → 204, og 404 på neste lesing

Derfor bygges forespørselen alltid av funnet slik det står hos AO 3 akkurat nå, og hele
resultatet sammenlignes etterpå. Mangler et felt i svaret, stopper vi før noe er sendt.
"""

from functools import lru_cache
import logging
import threading

import httpx

from src.ao3_import import (_AO3_HEADERS, _BILDELISENSER, _bilde, _KanIkkeSende, _lokal_tid, _observator_id,
                            AO3, _UkjentMedobservator)
from src.ao3_konto import _med_innlogging
from src.ao_delete import gjelder_gruppe
from src.ao_edit import AoEditError, valider_endringer
from src.ao_observers import valider_aliaser

logger = logging.getLogger('fugleobs')

_LAASER = tuple(threading.Lock() for _ in range(32))
_MAKS_BILDER = 10
_IKKE_SVAR = 'Artsobservasjoner svarer ikke akkurat nå. Ingenting er endret. Prøv igjen senere.'

# AO 3s feltnavn → navnet i en eventuell avviksmelding. Alle leses og sendes tilbake.
_FELT = {
    'quantity': 'Antall', 'unitId': 'Enhet', 'stageId': 'Alder', 'genderId': 'Kjønn', 'activityId': 'Aktivitet',
    'determinationMethodId': 'Bestemmelsesmetode', 'discoveryMethodId': 'Funnmetode', 'length': 'Lengde',
    'weight': 'Vekt', 'minDepth': 'Dybde', 'maxDepth': 'Dybde', 'minHeight': 'Høyde', 'maxHeight': 'Høyde',
    'comment': 'Kommentar', 'privateComment': 'Privat kommentar', 'notPresent': 'Ikke funnet',
    'notRecovered': 'Ikke gjenfunnet', 'unsureDetermination': 'Usikker artsbestemming',
    'hiddenByProvider': 'Skjult til', 'determinationYear': 'Bestemmelsesår', 'confirmationYear': 'Bekreftelsesår',
    'determinerText': 'Bestemt av', 'confirmatorText': 'Bekreftet av',
    'publicCollectionOrganizationId': 'Samling', 'collectionLabel': 'Samling',
    'startDate': 'Dato', 'endDate': 'Dato', 'startTime': 'Klokkeslett', 'endTime': 'Klokkeslett',
}
_KOBLINGER = {'taxonId': 'Art', 'siteId': 'Lokalitet', 'observerIds': 'Medobservatører',
              'discovererIds': 'Finnere', 'projectIds': 'Prosjekt', 'determinerId': 'Bestemt av',
              'confirmatorId': 'Bekreftet av', 'collectorId': 'Samling'}


def _dod_okt(feil):
    """Kallet ble avvist fordi økta er død. Å lese et funn krever ikke innlogging, så det merkes først her."""
    return isinstance(feil, httpx.HTTPStatusError) and feil.response.status_code in (401, 403)


def _krev_godtatt(svar, tekst):
    """4xx er et sikkert nei. 5xx og nettverksfeil er «vet ikke»."""
    if 400 <= svar.status_code < 500 and svar.status_code not in (401, 403):
        logger.warning('[AO3-ENDRE] Avvist av AO 3 (HTTP %s)', svar.status_code)
        raise _Stopp(tekst)
    svar.raise_for_status()


class _Stopp(Exception):
    """Stopp før noe er sendt, med en tekst til brukeren."""


@lru_cache(maxsize=1)
def _navnelister():
    """({id: navn} for aktivitet, alder og kjønn) for fugl, med AOs egen skrivemåte."""
    svar = httpx.get(AO3 + '/lists/Lists/GetAllLists', params={'languageCode': 'nb'},
                     headers=_AO3_HEADERS, timeout=8).raise_for_status().json()
    fugl = [next(r for r in svar[navn] if r['speciesGroupId'] == 8)
            for navn in ('speciesGroupActivities', 'speciesGroupStages', 'speciesGroupGenders')]
    aktiviteter = [a for kategori in fugl[0]['activityCategories'] for a in kategori['activity']]
    return tuple({r['id']: r['resourceLabel'].strip() for r in rader}
                 for rader in (aktiviteter, fugl[1]['stages'], fugl[2]['genders']))


def _verdi_id(navn, liste):
    if not str(navn or '').strip():
        return None
    for ident, etikett in liste.items():
        if etikett.casefold() == str(navn).strip().casefold():
            return ident
    raise _Stopp(f'AO 3 har ikke valget «{str(navn)[:60]}». Ingenting er endret.')


def _les(klient, funn_id):
    """Funnet slik det står nå, eller None når AO 3 ikke har det."""
    svar = klient.get(f'{AO3}/core/Sightings/{funn_id}', headers=_AO3_HEADERS)
    if svar.status_code == 404:
        return None
    funn = svar.raise_for_status().json()
    if funn['id'] != funn_id:
        raise ValueError('AO 3 svarte med et annet funn')
    return funn


def _dato(funn):
    return _lokal_tid(funn['startDate']).date().isoformat()


def _eget_funn(klient, bruker_id, funn_id, gruppe=None):
    funn = _les(klient, funn_id)
    if funn is None:
        raise _Stopp('Fant ikke funnet hos Artsobservasjoner.')
    if funn['reporter']['id'] != bruker_id:
        raise _Stopp('Bare rapportøren kan endre eller slette dette funnet. Ingenting er endret.')
    if not gjelder_gruppe({'UniversalDate': _dato(funn), 'SiteId': funn['site']['id']}, gruppe):
        raise _Stopp('Funnet tilhører ikke lenger valgt sted og dato. Ingenting er endret.')
    return funn


def _som_foresporsel(funn):
    """Funnet i formatet PUT vil ha. KeyError for et manglende felt er bevisst: da sendes ingenting."""
    def ident(navn):
        return (funn[navn] or {}).get('id')

    ut = {felt: funn[felt] for felt in _FELT}  # også 0: AO 3 avviser null i determinationMethodId
    ut.update(
        taxonId=funn['taxon']['id'], siteId=funn['site']['id'],
        observerIds=[o['id'] for o in funn['observers']], discovererIds=[o['id'] for o in funn['discoverers']],
        projectIds=[p['id'] for p in funn['projects']],
        determinerId=ident('determiner'), confirmatorId=ident('confirmator'), collectorId=ident('collector'),
        fromOrakel=False,
        # AO 3s skjema sender også en standardverdi her for en eksisterende lokalitet.
        newSiteInfo={'siteName': '', 'longitude': 0, 'latitude': 0, 'isPolygon': False,
                     'polygonCoordinates': None, 'accuracy': 200},
    )
    return ut


def _med_endringer(foresporsel, endringer, rapportor_id):
    ut = dict(foresporsel)
    aktiviteter, aldre, kjonn = _navnelister()
    if 'taxon_id' in endringer:
        ut['taxonId'] = int(endringer['taxon_id'])
    if 'quantity' in endringer:
        ut['quantity'] = int(endringer['quantity'])
        if ut['quantity'] < 1:
            raise _Stopp('Antall må være minst 1.')
    # Navnet er fasit: klientens tall-ID kan komme fra AO 2s liste.
    for navn, felt, liste in (('activity_navn', 'activityId', aktiviteter), ('age_navn', 'stageId', aldre),
                              ('gender_navn', 'genderId', kjonn)):
        if navn in endringer:
            ut[felt] = _verdi_id(endringer[navn], liste)
    if 'comment' in endringer:
        ut['comment'] = str(endringer['comment'] or '')
    if 'time_from' in endringer:
        ut['startTime'], ut['endTime'] = endringer['time_from'], endringer['time_to']
    if 'flagg' in endringer:
        if set(endringer['flagg']) != {'uncertain'}:
            raise _Stopp('AO 3 kan ikke endre dette merket. Ingenting er endret.')
        ut['unsureDetermination'] = endringer['flagg']['uncertain']
    if 'coobservers' in endringer:
        modus = endringer['coobservers']['mode']
        valgte = [_observator_id(a) for a in valider_aliaser(endringer['coobservers']['aliases'])]
        valgte = [i for i in dict.fromkeys(valgte) if i != rapportor_id]
        naa = foresporsel['observerIds']
        if modus == 'remove':
            ut['observerIds'] = [i for i in naa if i not in valgte]
        else:
            # Rapportøren blir stående når medobservatørene byttes, men settes ikke inn på en
            # andrehåndsopplysning, der rapportøren ikke er observatør.
            behold = naa if modus == 'add' else [i for i in naa if i == rapportor_id]
            ut['observerIds'] = list(dict.fromkeys([*behold, *valgte]))
    return ut


def _lik(a, b):
    if isinstance(a, list):
        return set(a) == set(b)
    if isinstance(a or '', str) and isinstance(b or '', str):
        return (a or '').replace('\r\n', '\n').strip() == (b or '').replace('\r\n', '\n').strip()
    return a == b


def _avvik(ventet, funn):
    fikk = _som_foresporsel(funn)
    ulike = [navn for felt, navn in {**_KOBLINGER, **_FELT}.items() if not _lik(ventet[felt], fikk[felt])]
    return [f'{navn}: AO viser noe annet enn det som ble sendt' for navn in dict.fromkeys(ulike)]


def _utfor(epost, passord, funn_id, handling):
    """Kjør `handling(klient, bruker_id, funn_id)` med felles feilsvar. Kaster aldri."""
    try:
        if isinstance(funn_id, bool) or int(str(funn_id)) < 1:
            raise ValueError
        funn_id = int(str(funn_id))
    except (TypeError, ValueError):
        return {'ok': False, 'error': 'Ugyldig funn-ID.'}

    def hent(klient, bruker_id):
        try:
            return handling(klient, bruker_id, funn_id)
        except (_Stopp, AoEditError, _KanIkkeSende) as feil:
            return {'ok': False, 'error': str(feil)}

    with _LAASER[funn_id % len(_LAASER)]:
        svar = _med_innlogging(epost, passord, hent)
    if svar is None:
        return {'ok': False, 'error': _IKKE_SVAR}
    if svar.get('needsLogin'):
        return {'ok': False, 'needsLogin': True, 'error': 'AO 3 godtok ikke innloggingen.'}
    return svar


def hent_detaljer_ao3(epost, passord, funn_id):
    """Rent lesende. `None` på et merke betyr at AO 3 ikke oppgir det, og dialogen låser feltet."""
    def handling(klient, bruker_id, ident):
        funn = _eget_funn(klient, bruker_id, ident)
        aktiviteter, aldre, kjonn = _navnelister()
        iso = _dato(funn)
        return {'ok': True, 'funn': {
            'taxon_id': str(funn['taxon']['id']), 'dato': '.'.join(reversed(iso.split('-'))), 'iso_date': iso,
            'site_id': str(funn['site']['id']), 'site_name': funn['site'].get('name') or '',
            'activity_navn': aktiviteter.get(funn['activityId']) or '', 'age_navn': aldre.get(funn['stageId']) or '',
            'gender_navn': kjonn.get(funn['genderId']) or '', 'comment': funn['comment'] or '',
            'quantity': funn['quantity'],
            'flagg': {'uncertain': funn['unsureDetermination'] is True, 'notSpontaneous': None, 'interesting': None},
        }, 'coobservers': [{'alias': o['userAlias'], 'name': o.get('name') or o['userAlias']}
                           for o in funn['observers'] if o['id'] != bruker_id]}
    return _utfor(epost, passord, funn_id, handling)


def lagre_endring_ao3(epost, passord, funn_id, endringer, gruppe=None):
    """`bekreftet`: True, False (AO viser noe annet) eller None (sendt, men ikke lest tilbake)."""
    def handling(klient, bruker_id, ident):
        valider_endringer(endringer)
        foer = _eget_funn(klient, bruker_id, ident, gruppe)
        if foer.get('notEditable'):
            raise _Stopp('Artsobservasjoner tillater ikke at dette funnet endres. Ingenting er endret.')
        try:
            ventet = _med_endringer(_som_foresporsel(foer), endringer, bruker_id)
        except _UkjentMedobservator as feil:
            raise _Stopp(f'Fant ikke medobservatøren «{feil.navn}» hos AO. Ingenting er endret.') from None
        except (TypeError, ValueError):
            raise _Stopp('Ugyldig endring. Ingenting er sendt.') from None
        lagret = False
        try:
            svar = klient.put(f'{AO3}/core/Sightings/{ident}/', json=ventet, headers=_AO3_HEADERS, timeout=30)
            _krev_godtatt(svar, 'AO 3 godtok ikke endringen. Ingenting er endret.')
            lagret = True
            etter = _les(klient, ident)
            if etter['sightingStateType'] != foer['sightingStateType']:
                # Var funnet publisert, skal det ikke bli liggende usynlig etter en retting.
                if foer['sightingStateType'] != 'Published':
                    raise ValueError('uventet status')
                klient.put(AO3 + '/core/Sightings/Publish', json=[ident],
                           headers=_AO3_HEADERS, timeout=30).raise_for_status()
                etter = _les(klient, ident)
                if etter['sightingStateType'] != 'Published':
                    raise ValueError('ikke publisert igjen')
            avvik = _avvik(ventet, etter)
            aktiviteter = _navnelister()[0]
            return {'ok': True, 'bekreftet': not avvik, 'avvik': avvik, 'ao': {
                'Quantity': str(etter['quantity'] or ''), 'ActivityName': aktiviteter.get(etter['activityId']) or ''}}
        except (httpx.HTTPError, KeyError, TypeError, ValueError) as feil:
            if not lagret and _dod_okt(feil):
                raise
            logger.warning('[AO3-ENDRE] Funn %s er uavklart: %s', ident, type(feil).__name__)
            return {'ok': False, 'uncertain': True, 'error': (
                'Endringen er sendt, men vi fikk ikke bekreftet at funnet er publisert. Kontroller det hos '
                'Artsobservasjoner, også under upubliserte funn.' if lagret else
                'Endringen kan ha blitt lagret, men vi fikk ikke bekreftet den. '
                'Kontroller funnet hos Artsobservasjoner før du prøver igjen.')}
    return _utfor(epost, passord, funn_id, handling)


def slett_funn_ao3(epost, passord, funn_id, gruppe=None):
    def handling(klient, bruker_id, ident):
        if _les(klient, ident) is None:
            return {'ok': True, 'verified': True, 'alreadyDeleted': True}
        _eget_funn(klient, bruker_id, ident, gruppe)
        try:
            svar = klient.delete(f'{AO3}/core/Sightings/{ident}', headers=_AO3_HEADERS, timeout=30)
            if svar.status_code != 404:
                _krev_godtatt(svar, 'AO 3 godtok ikke slettingen. Funnet er ikke slettet.')
            if _les(klient, ident) is None:
                return {'ok': True, 'verified': True}
        except (httpx.HTTPError, KeyError, TypeError, ValueError) as feil:
            if _dod_okt(feil):
                raise
            logger.warning('[AO3-ENDRE] Sletting av funn %s er uavklart: %s', ident, type(feil).__name__)
        return {'ok': False, 'uncertain': True,
                'error': 'Slettingen kan ha blitt utført, men vi fikk ikke bekreftet den. '
                         'Kontroller funnet hos Artsobservasjoner før du fortsetter.'}
    return _utfor(epost, passord, funn_id, handling)


def medobservatorer_klar_ao3(epost, passord, funn_id, gruppe=None):
    """Som `observer_setup()`: bekreft at funnet er brukerens eget før massehandlingen vises."""
    def handling(klient, bruker_id, ident):
        _eget_funn(klient, bruker_id, ident, gruppe)
        return {'ok': True}
    return _utfor(epost, passord, funn_id, handling)


def legg_til_bilde_ao3(epost, passord, funn_id, data_url):
    def handling(klient, bruker_id, ident):
        bilde = _bilde({'photo': data_url})
        funn = _les(klient, ident)
        if funn is None:
            raise _Stopp('Fant ikke funnet hos Artsobservasjoner.')
        if bruker_id not in {funn['reporter']['id'], *(o['id'] for o in funn['observers'])}:
            raise _Stopp('Bare de som er med på funnet, kan legge til bilde.')

        def bilder():
            rader = klient.get(f'{AO3}/core/MediaFiles/BySightingId/{ident}',
                               headers=_AO3_HEADERS).raise_for_status().json()
            return [b for b in rader if b['sightingId'] == ident]

        foer = len(bilder())
        if foer >= _MAKS_BILDER:
            raise _Stopp(f'Funnet har allerede {_MAKS_BILDER} bilder, som er AOs grense')
        krav = klient.get(AO3 + '/bff/user', headers=_AO3_HEADERS).raise_for_status().json()
        lisens = next((k.get('value') for k in krav if k['type'] == 'media_license_id'), None)
        try:
            svar = klient.post(AO3 + '/core/MediaFiles/UploadImages', params={'sightingId': ident},
                               data={'sightingId': str(ident),
                                     'MediaFiles[0].ImageLicense': _BILDELISENSER.get(str(lisens), 'Copyright')},
                               files={'MediaFiles[0].File': bilde}, headers=_AO3_HEADERS, timeout=60)
            _krev_godtatt(svar, 'AO tok ikke imot bildet')
            etter = len(bilder())
        except (httpx.HTTPError, KeyError, TypeError, ValueError) as feil:
            if _dod_okt(feil):
                raise
            logger.warning('[AO3-ENDRE] Bilde på funn %s er uavklart: %s', ident, type(feil).__name__)
            raise _Stopp('Bildet kan ha kommet fram, men vi fikk ikke bekreftet det. '
                         'Se på funnet hos AO før du prøver igjen.') from None
        if etter <= foer:
            raise _Stopp('AO tok ikke imot bildet')
        return {'ok': True, 'verified': True, 'imageCount': etter}
    return _utfor(epost, passord, funn_id, handling)
