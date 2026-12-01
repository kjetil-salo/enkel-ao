"""
Henter brukerens egne arts-tall fra Artsobservasjoner — antall arter totalt
og i inneværende år, slik «Mine lister»-boksen på /User/MyPages viser dem.

Mekanismen er AOs egen lille AJAX-JSON-API, verifisert 20.11.2026 ved å lese
nettverkstrafikken i en ekte, innlogget nettleser (manuell inspeksjon — ingen
automatisert kall mot AO ble gjort med noen reell brukerkonto):

    GET  /User/MyPages          → __RequestVerificationToken (skjemaverdi,
                                   cookie-motparten settes automatisk på
                                   klienten av samme GET)
    POST /Lists/ShortOverview   → ren JSON:
        {"overviewListTotal": [{"SpeciesGroup": {"Id": 8, ...}, "Count": 337}, ...],
         "overviewListYear":  [samme form, kun inneværende år]}

Mye enklere enn søkeskjema-rundturen `species_sync.fetch_ao_species_counts()`
bruker (den er dessuten uinnlogget og henter DERFOR hele Norges tall, ikke
brukerens egne). Cookies MÅ settes på httpx-KLIENTEN, ikke per request — se
samme gotcha i ao_sightings.py/CLAUDE.md: AO sender antiforgery-cookien med
GET-svaret, og den må følge med på det påfølgende POST-et.

Appen er fugle-fokusert — vi plukker derfor kun ut Fugler (SpeciesGroup.Id,
samme verdi som TAXON_GROUP_BIRDS i species_sync.py). De andre taksongruppene
i JSON-svaret (Pattedyr m.fl.) ignoreres bevisst denne runden, planlagt tatt
med i en senere versjon.
"""

import logging
import re

import httpx

logger = logging.getLogger('fugleobs')

AO_BASE = 'https://www.artsobservasjoner.no'
_FUGLER_SPECIES_GROUP_ID = 8

_HEADERS = {
    'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:147.0) Gecko/20100101 Firefox/147.0',
    'Accept-Language': 'nb-NO,nb;q=0.9,no;q=0.8,en;q=0.7',
}

_TOKEN_RE = re.compile(r'name="__RequestVerificationToken"[^>]*value="([^"]+)"')


def _cookies(login_token, auth_cookie):
    # IKKE logintoken: sendt sammen med en utløpt .ASPXAUTHNO bruker AO opp tokenets
    # ene stille fornyelse på dette kallet, og vi kaster svaret (korreksjon 5 i
    # docs/ao-token-autentisering.md). En død sesjon gir i stedet needsLogin, og
    # server.py fornyer én gang via _full_relogin. `login_token` beholdes i signaturen.
    return {
        'AcceptCookies': '1',
        '.ASPXAUTHNO': auth_cookie,
    }


def _sesjon_dod(resp):
    """AO sender til /LogOn, eller svarer med den uinnloggede siden (200 uten LogOff)."""
    return '/LogOn' in str(resp.url) or 'LogOff' not in resp.text


def _finn_fugler_antall(liste):
    """
    `liste` er en av de to listene i et ALLEREDE vellykket ShortOverview-svar —
    mangler Fugler-raden der, har brukeren reelt sett 0 artsfunn i perioden,
    ikke «ukjent». Se `hent_mine_artstall()` for hvor selve «ukjent»-sjekken
    (uventet svarform) ligger.
    """
    for rad in liste:
        gruppe = rad.get('SpeciesGroup') or {}
        if gruppe.get('Id') == _FUGLER_SPECIES_GROUP_ID:
            try:
                return int(rad.get('Count') or 0)
            except (TypeError, ValueError):
                return None
    return 0


def hent_mine_artstall(login_token, auth_cookie, timeout=15):
    """
    Returnerer `{'fuglerTotalt': int, 'fuglerIAr': int}`.

    Ved feil, uinnlogget sesjon eller uforståelig AO-svar: `None` — kalleren
    (server.py) tolker dette som «vet ikke» og svarer degradert, aldri 500.
    """
    try:
        with httpx.Client(cookies=_cookies(login_token, auth_cookie), timeout=timeout) as client:
            side = client.get(f'{AO_BASE}/User/MyPages', headers=_HEADERS, follow_redirects=True)
            if _sesjon_dod(side):
                logger.debug('[ARTSTALL] Sesjon utløpt')
                return {'needsLogin': True}

            treff = _TOKEN_RE.search(side.text)
            if not treff:
                logger.warning('[ARTSTALL] Fant ikke __RequestVerificationToken på /User/MyPages')
                return None
            token = treff.group(1)

            resp = client.post(
                f'{AO_BASE}/Lists/ShortOverview',
                data={'__RequestVerificationToken': token},
                headers={
                    **_HEADERS,
                    'X-Requested-With': 'XMLHttpRequest',
                    'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
                },
            )
            if resp.status_code != 200:
                logger.warning(f'[ARTSTALL] ShortOverview svarte {resp.status_code}')
                return None
            data = resp.json()
    except Exception as e:
        logger.error(f'[ARTSTALL] Feil ved henting: {e}')
        return None

    total_liste = data.get('overviewListTotal')
    ar_liste = data.get('overviewListYear')
    if total_liste is None or ar_liste is None:
        # Nøklene mangler helt — AO har endret svarformen, ikke bare «ingen
        # Fugler i år». Et reelt svar har alltid begge, selv som tomme lister.
        logger.warning('[ARTSTALL] Uventet form på ShortOverview-svaret')
        return None

    return {
        'fuglerTotalt': _finn_fugler_antall(total_liste),
        'fuglerIAr': _finn_fugler_antall(ar_liste),
    }


# ---------------------------------------------------------------------------
# Artslista bak tallene (v1.68.0)
# ---------------------------------------------------------------------------
# Tallene «totalt» og «i år» er AOs egne lister. Selve artene ligger på
#   /List/Top/Species/Fugler/{AllYears|ÅÅÅÅ}/AnyArea/AnyProvince/AnySite/OrderByDate/Desc/<alias>
# som en ren HTML-tabell (`table#specieslist`), én rad per art med taxonId, norsk
# og latinsk navn og datoen arten kom på lista. Aliaset står i lenka «Mine lister»
# på /User/MyPages. Kartlagt 01.12.2026 med testkontoen, kun lesekall.

# Flere lenker på Mine sider bærer aliaset. «Mine lister» har et språkavhengig ord
# (Totalt/Alle år) foran, så den alene var for skjør: den fant ikke aliaset på
# eierens konto (feltfunnet 01.12.2026). Rekkefølgen er bare en prioritering.
_ALIAS_RES = [
    re.compile(r'''href=["']/List/Top/UserMonthList/([^/"']+)/'''),
    re.compile(r'''href=["']/List/UserMonthYearOverview/([^/"']+)/'''),
    re.compile(r'''href=["']/List/Top/UserAreaList/[^/"']+/([^/"']+)/'''),
    re.compile(r'''href=["']/List/Overview/AllSpecies/[^/"']+/([^/"']+)["']'''),
]


def _finn_alias(html):
    for regex in _ALIAS_RES:
        treff = regex.search(html)
        if treff:
            return treff.group(1)
    lenker = sorted(set(re.findall(r'''href=["'](/List/[^"']{0,80})''', html)))[:12]
    logger.warning(f'[ARTSLISTE] Fant ikke aliaset. Liste-lenker på siden: '
                   f'{[re.sub(r"/[^/]*$", "/…", l) for l in lenker]}')
    return None
_RAD_RE = re.compile(
    r"data-taxonid='(\d+)'.*?<strong>(.*?)</strong>.*?<i>(.*?)</i>.*?title='(\d{4}-\d{2}-\d{2})'",
    re.S,
)


def les_artsliste(html):
    """Arter fra `table#specieslist`, i AOs rekkefølge. Tom liste hvis tabellen er tom."""
    from html import unescape
    start = html.find('id="specieslist"')
    if start < 0:
        return None
    slutt = html.find('</table>', start)
    tabell = html[start:slutt if slutt > 0 else len(html)]
    return [
        {'taxonId': int(t), 'navn': unescape(n).strip(), 'latin': unescape(l).strip(), 'dato': d}
        for t, n, l, d in _RAD_RE.findall(tabell)
    ]


def hent_mine_arter(login_token, auth_cookie, aar=None, timeout=20):
    """
    Brukerens fuglearter hos AO: alle år (`aar=None`) eller ett år.

    Returnerer `{'arter': [...]}`, `{'needsLogin': True}` ved utløpt sesjon, eller
    `None` ved feil/uforståelig svar (kalleren degraderer, aldri 500).
    """
    from urllib.parse import quote
    try:
        with httpx.Client(cookies=_cookies(login_token, auth_cookie), timeout=timeout) as client:
            side = client.get(f'{AO_BASE}/User/MyPages', headers=_HEADERS, follow_redirects=True)
            if _sesjon_dod(side):
                return {'needsLogin': True}
            alias = _finn_alias(side.text)
            if not alias:
                return None
            periode = str(int(aar)) if aar else 'AllYears'
            url = (f'{AO_BASE}/List/Top/Species/Fugler/{periode}/AnyArea/AnyProvince/AnySite/'
                   f'OrderByDate/Desc/{quote(alias, safe="-._~%")}')
            resp = client.get(url, headers=_HEADERS, follow_redirects=True)
            if _sesjon_dod(resp):
                return {'needsLogin': True}
            if resp.status_code != 200:
                logger.warning(f'[ARTSLISTE] Lista svarte {resp.status_code}')
                return None
            arter = les_artsliste(resp.text)
    except Exception as e:
        logger.error(f'[ARTSLISTE] Feil ved henting: {e}')
        return None
    if arter is None:
        logger.warning('[ARTSLISTE] Fant ikke artstabellen i svaret fra AO')
        return None
    return {'arter': arter}
