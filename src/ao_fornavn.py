"""
Fornavnet på AO-kontoen, til kontomerket i toppraden. Bare lesing.

Med e-post som brukernavn sier de to første tegnene ingenting («K@»). AO 2 har navnet på
profilsiden, AO 3 i kontodetaljene (målt 26.12.2026). Navnet lagres ikke på serveren.
"""

from html.parser import HTMLParser
import logging

import httpx

from src.ao3_import import _AO3_HEADERS, AO3
from src.ao3_konto import _med_innlogging
from src.ao_species_stats import _HEADERS, _cookies, _sesjon_dod, AO_BASE
from src.ao_status import kjent_nede

logger = logging.getLogger('fugleobs')

_MAKS_LENGDE = 40


def _rens(navn):
    navn = ' '.join(navn.split()) if isinstance(navn, str) else ''
    return navn[:_MAKS_LENGDE] or None


class _ProfilParser(HTMLParser):
    fornavn = None

    def handle_starttag(self, tag, attrs):
        felt = dict(attrs)
        if tag == 'input' and felt.get('name') == 'EditUser.Person.FirstName':
            self.fornavn = felt.get('value')


def hent_fornavn(login_token, auth_cookie):
    """`{'fornavn': str|None}`, `{'needsLogin': True}` ved død sesjon, None når AO ikke svarer."""
    if kjent_nede():
        return None
    try:
        with httpx.Client(cookies=_cookies(login_token, auth_cookie), timeout=10) as klient:
            side = klient.get(f'{AO_BASE}/User/EditMyProfile', headers=_HEADERS, follow_redirects=True)
        if side.status_code != 200:
            return None
        if _sesjon_dod(side):
            return {'needsLogin': True}
        parser = _ProfilParser()
        parser.feed(side.text)
        return {'fornavn': _rens(parser.fornavn)}
    except httpx.HTTPError as feil:
        logger.warning('[FORNAVN] AO 2 svarte ikke: %s', type(feil).__name__)
        return None


def hent_fornavn_ao3(epost, passord):
    def hent(klient, bruker_id):
        krav = klient.get(AO3 + '/bff/user', headers=_AO3_HEADERS).raise_for_status().json()
        konto_id = int(next(k['value'] for k in krav if k['type'] == 'user_account_id'))
        konto = klient.get(f'{AO3}/core/Users/Account/{konto_id}',
                           headers=_AO3_HEADERS).raise_for_status().json()
        return {'fornavn': _rens(konto.get('firstName')) if konto.get('userId') == bruker_id else None}
    return _med_innlogging(epost, passord, hent)
