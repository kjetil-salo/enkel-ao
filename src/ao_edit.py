"""
Bygg en Save-body for AOs redigeringsskjema, bit-identisk med nettleserens.

Dette er grunnmuren under en endringsside i appen, og den eneste delen som
faktisk er farlig: et felt vi reproduserer feil blir tomt i den nasjonale
artsdatabasen, uten feilmelding.

## Hvorfor dette ikke er et vanlig skjema-round-trip

`ao_sightings.parse_search_form()` kan sende søkeskjemaet tilbake nesten slik det
kom. Det går ikke her, av tre grunner som alle er målt (26.10.2026, se
`docs/ao-rediger-maling-2026-10-26.md`):

1. **AOs JavaScript deaktiverer 23 felt** etter at siden er lastet. `disabled`
   finnes IKKE i rå HTML — der er alle 211 feltene aktive. Sender vi dem, sender vi
   verdier nettleseren utelater, blant dem `Unit` og `DiscoveryMethod`.
2. **Rå HTML inneholder ubrukelige verdier som JS retter opp.** `Taxon` har en rå
   .NET-typestreng (`Artportalen.ObjectModel...Taxon`) i sin andre forekomst, datoene
   har `00:00:00`-suffiks, `selectedSiteName` er `"false"`, og `SelectedSite.Id` er tom.
3. **`<select>` rendres uten `selected`.** Nettleseren ville ellers valgt den FØRSTE
   opsjonen, og for `Activity` er det `value="0"` (tom) — altså ville en naiv
   round-trip SLETTET aktiviteten fra funnet.

Punkt 3 er grunnen til at `ao_sightings._FormParser` ikke kan gjenbrukes: dens
«ingen selected? send første» er riktig for søk og ødeleggende her.

## Beviset

`bygg_save_body()` er verifisert ved å rekonstruere bodyen fra rå HTML og
sammenligne den, felt for felt og verdi for verdi, mot nettleserens egen
`FormData` på det samme åpne skjemaet: **149 av 149 entries identiske, null avvik**
(alt bortsett fra `__RequestVerificationToken` og `SelectedTempSightings`, som er
nye per økt). Sammenligningen ble gjort uten å sende noe til AO.
"""

import logging
import re
import time
from html import unescape
from html.parser import HTMLParser

logger = logging.getLogger('fugleobs')

AO_BASE = 'https://www.artsobservasjoner.no'

EDIT_FORM_ID = 'report'

_S = 'SightingViewModel.TemporarySighting.Sighting.'
_V = 'SightingViewModel.'

# Artsgruppe: 8 = fugler. Appen rapporterer bare fugler, så dette er konstant her.
FUGLER_GRUPPE_ID = '8'


class AoEditError(Exception):
    """Skjemaet fra AO er ikke det vi forventet — avbryt framfor å gjette."""


# ---------------------------------------------------------------------------
# De 23 feltene AOs JavaScript deaktiverer
# ---------------------------------------------------------------------------
# Målt i den rendrede DOM-en; `disabled` finnes ikke i rå HTML. To grupper:
#
#   a) artsgruppe-spesifikke felt AO skjuler for fugler
#   b) hele «opprett ny lokalitet»-widgetens koordinatdel — funnet bruker en
#      eksisterende lokalitet, så den er irrelevant
#
# Dette er en MÅLT liste, ikke en utledet regel. Det finnes ingen strukturell regel
# i rå HTML som skiller dem ut: 15 av dem har til og med en verdi (`CoordEast=0`,
# `CoordinateSystem=13`). Hypotesen «select uten selected, eller input uten value»
# ble testet og motbevist på 26 av 32 felt.
UTELAT_FELT = frozenset({
    # a) artsgruppe-spesifikt
    _S + 'Unit',
    _S + 'DiscoveryMethod',
    _S + 'Length',
    _S + 'Weight',
    _S + 'QuantityOfSubstrate',
    _S + 'SightingSpeciesCollectionItem.SpeciesCollector',
    # b) ny-lokalitet-widgeten
    _V + 'ProjectForNewSite',
    _V + 'ProjectForNewSite_Name',
    _V + 'ExternalId',
    _V + 'NewSite.Site.AccuracyDisplay',
    _V + 'NewSite.Site.Parent',
    _V + 'NewSite.NewSiteCoordinate.CoordinateSystem',
    _V + 'NewSite.NewSiteCoordinate.CoordinateSystem_csgroup',
    _V + 'NewSite.NewSiteCoordinate.CoordinateSystem_cszone',
    _V + 'NewSite.NewSiteCoordinate.CoordinateSystem_csnotation',
    _V + 'NewSite.NewSiteCoordinate.CoordinateSystem_selectedNotation',
    _V + 'NewSite.NewSiteCoordinate.CoordEast',
    _V + 'NewSite.NewSiteCoordinate.CoordNorth',
    _V + 'NewSite.NewSiteCoordinate.Longitude',
    _V + 'NewSite.NewSiteCoordinate.Latitude',
    _V + 'NewSite.NewSiteCoordinate.MgrsNotation',
    # sendes aldri av nettleseren
    'Shared_SaveChanges',
})

# `SiteViewModel.*` er en DUBLETT av ny-lokalitet-widgeten. Nettleseren sender ingen
# av dem — alle er deaktivert av JS.
UTELAT_PREFIKS = ('SiteViewModel.',)

# ---------------------------------------------------------------------------
# De 7 nedtrekkslistene uten `selected` som JS likevel fyller ut
# ---------------------------------------------------------------------------
# `0` betyr «ikke angitt» hos AO. `Activity` står IKKE her — den må komme fra
# funnets egne data, ellers ville vi nullet ut aktiviteten.
SELECT_DEFAULTS = {
    _S + 'Stage': '0',
    _S + 'Gender': '0',
    _S + 'DeterminationMethod': '0',
    _S + 'SightingSpeciesCollectionItem.SpeciesCollection': '-1',
    _V + 'FavoriteSite': '',
    _V + 'UserMapExtent': '-1',
}

# Finnes IKKE i rå HTML. JS lager sju radioknapper for kartlagsvelgeren, og den
# første er avhuket. Rent kosmetisk for kartet, men nettleseren sender den.
EKSTRA_FELT = (('base', 'on'),)

_DATO_RE = re.compile(r'^(\d{2}\.\d{2}\.\d{4})')
_TID_RE = re.compile(r'^(?:[01]\d|2[0-3]):[0-5]\d$')


def valider_endringer(endringer):
    """Avvis ugyldige nye felt før åpning gjør funnet upublisert hos AO."""
    if 'time_from' in endringer or 'time_to' in endringer:
        fra, til = endringer.get('time_from'), endringer.get('time_to')
        if (not isinstance(fra, str) or not isinstance(til, str)
                or not _TID_RE.fullmatch(fra) or not _TID_RE.fullmatch(til)):
            raise AoEditError('Oppgi både fra- og til-tid som HH:MM.')
        if til < fra:
            raise AoEditError('Til-tid kan ikke være før fra-tid på samme dato.')
    if 'coobserver_aliases' in endringer:
        # Det gamle formatet fra før medobservatører kunne lagres. En bufret,
        # gammel side sender det fortsatt i noen timer etter deploy — den skal
        # få en feilmelding, ikke en «bekreftet» lagring der ingenting endret seg.
        raise AoEditError('Siden er utdatert. Last den inn på nytt og prøv igjen.')
    if 'coobservers' in endringer:
        valider_medobs_endring(endringer['coobservers'])
    if 'flagg' in endringer:
        flagg = endringer['flagg']
        if (not isinstance(flagg, dict) or not flagg
                or any(k not in FLAGG or not isinstance(v, bool) for k, v in flagg.items())):
            raise AoEditError('Ugyldige avkrysningsfelt.')


# ---------------------------------------------------------------------------
# Medobservatører
# ---------------------------------------------------------------------------
# Hver observatør er én rad `SightingViewModel.Observers[N]` med feltene
# `IsSelected` (checkbox-par), `IsDiscoverer` (checkbox-par, bare `false` når
# den ikke er avhuket) og `User` (AO-bruker-ID). Radene er nummerert
# fortløpende fra 0, og rad 0 er rapportøren. AOs eget skjema legger til en
# person ved å klone en malrad og nummerere alle radene på nytt (`setIndexes()`
# i rapportskjemaets inline-JS, kartlagt 03.12.2026). Vi gjør det samme.
MEDOBS_MODI = ('add', 'remove', 'replace')
_OBS_RE = re.compile(r'^' + re.escape(_V) + r'Observers\[(\d+)\]\.(\w+)$')
_OBS_SUBFELT = ('IsSelected', 'IsDiscoverer', 'User')


def valider_medobs_endring(endring, krev_ider=False):
    """
    `{'mode': 'add'|'remove'|'replace', 'aliases': [...], 'ids': [...]}`.

    `ids` er AO-bruker-ID-ene for `aliases`, slått opp av serveren FØR funnet
    åpnes (`bygg_save_body()` gjør ingen nettverkskall). Klienten kan ikke
    sende dem: serveren bygger denne dicten på nytt etter oppslaget.
    """
    from src.ao_observers import valider_aliaser
    if not isinstance(endring, dict) or endring.get('mode') not in MEDOBS_MODI:
        raise AoEditError('Ugyldig endring av medobservatører.')
    try:
        aliaser = valider_aliaser(endring.get('aliases'))
    except ValueError as exc:
        raise AoEditError(str(exc)) from exc
    if endring['mode'] != 'replace' and not aliaser:
        raise AoEditError('Velg minst én medobservatør.')
    if krev_ider:
        ider = endring.get('ids')
        if (not isinstance(ider, list) or len(ider) != len(aliaser)
                or not all(isinstance(i, int) and not isinstance(i, bool) and i > 0
                           for i in ider)):
            raise AoEditError('Medobservatørene er ikke bekreftet hos AO.')


def _medobs_rader(felt):
    """Les observatørradene i skjemarekkefølge. Kaster ved ukjent struktur."""
    rader = {}
    for navn, verdi, _ in felt:
        if not navn.startswith(_V + 'Observers['):
            continue
        m = _OBS_RE.match(navn)
        if not m or m.group(2) not in _OBS_SUBFELT:
            raise AoEditError(f'Ukjent observatørfelt i skjemaet fra AO: {navn}')
        rader.setdefault(int(m.group(1)), []).append((m.group(2), verdi))
    if sorted(rader) != list(range(len(rader))) or not rader:
        raise AoEditError('Observatørradene i skjemaet fra AO er ikke slik vi forventet.')
    ut = []
    for i in range(len(rader)):
        brukere = [v for s, v in rader[i] if s == 'User']
        if len(brukere) != 1 or not str(brukere[0]).isdigit() or int(brukere[0]) < 1:
            raise AoEditError('En observatørrad i skjemaet fra AO mangler bruker-ID.')
        ut.append({'user': int(brukere[0]), 'felt': rader[i]})
    return ut


def _nye_medobs_rader(rader, endring):
    """Bruk endringen på radene. Rad 0 (rapportøren) beholdes alltid."""
    ider = [i for i in endring['ids'] if i != rader[0]['user']]
    modus = endring['mode']
    if modus == 'remove':
        return [rader[0]] + [r for r in rader[1:] if r['user'] not in ider]
    beholdt = rader[1:] if modus == 'add' else [r for r in rader[1:] if r['user'] in ider]
    finnes = {r['user'] for r in rader}
    nye = [{'user': i, 'felt': [('IsSelected', 'true'), ('IsSelected', 'false'),
                                ('IsDiscoverer', 'false'), ('User', str(i))]}
           for i in dict.fromkeys(ider) if i not in finnes]
    return [rader[0]] + beholdt + nye


def _medobs_felt(rader):
    return [(f'{_V}Observers[{n}].{sub}', verdi)
            for n, rad in enumerate(rader) for sub, verdi in rad['felt']]


def _tidsrom_fra_rad(rad):
    verdi = re.sub(r'<[^>]*>', '', unescape(str(rad.get('FormattedTime') or '')))
    verdi = re.sub(r'^\s*kl\.\s*', '', verdi).strip().replace('–', '-').replace('—', '-')
    deler = re.split(r'\s*-\s*', verdi)
    if len(deler) == 1 and _TID_RE.fullmatch(deler[0]):
        return deler[0], deler[0]
    if len(deler) == 2 and all(_TID_RE.fullmatch(d) for d in deler):
        return tuple(deler)
    return None


# ---------------------------------------------------------------------------
# Avkrysningsflagg (usikker artsbestemming, ikke spontan, interessant kommentar)
# ---------------------------------------------------------------------------
# Appens nøkkel (samme navn som på obs-objektet) → AOs feltnavn i skjemaet.
# Feltnavnene er målt i AOs rapportskjema 06.12.2026; redigeringsskjemaet er
# samme partial. Hvert flagg er et ASP.NET-par: `<input type=checkbox
# value=true>` fulgt av `<input type=hidden value=false>`.
#
# «Ikke gjenfunnet» (NotRecovered) og «Ikke funnet» (NotPresent) er bevisst
# utelatt: AOs funnliste sier ikke hva de står på, så dialogen ville gjettet.
FLAGG = {
    'uncertain': _S + 'UnsureDetermination',
    'notSpontaneous': _S + 'Unspontaneous',
    'interesting': _S + 'NoteOfInterest',
}
FLAGG_NAVN = {
    'uncertain': 'Usikker artsbestemming',
    'notSpontaneous': 'Ikke spontan',
    'interesting': 'Interessant kommentar',
}
# Funnlista har ikke NoteOfInterest som eget felt. AO viser det som en RØD
# info-ikon i kommentarkolonnen: klassen `UI-Icon-16-SpecialInfo`, mot den blå
# `UI-Icon-16-Info` (fargene sjekket i AOs ikonark 06.12.2026).
_INTERESSANT_IKON = 'UI-Icon-16-SpecialInfo'


def _bool_fra_ao(verdi):
    """AOs `True`/`False` (bool eller streng) → bool, ellers None («vet ikke»)."""
    if isinstance(verdi, bool):
        return verdi
    tekst = str(verdi or '').strip().casefold()
    if tekst == 'true':
        return True
    if tekst == 'false':
        return False
    return None


def flagg_fra_rad(rad):
    """Les flaggene fra en grid-rad. `None` for et flagg AO ikke oppga."""
    ikon = rad.get('CommentIconHtml')
    return {
        'uncertain': _bool_fra_ao(rad.get('UnsureDetermination')),
        'notSpontaneous': _bool_fra_ao(rad.get('Unspontaneous')),
        'interesting': (_INTERESSANT_IKON in ikon) if isinstance(ikon, str) and ikon else None,
    }

# Felt som MÅ finnes i skjemaet. Mangler ett, er skjemaet ikke det vi tror — da er
# det tryggere å kaste enn å poste en body som stille tømmer et felt hos AO.
PAAKREVDE_FELT = (
    '__RequestVerificationToken',
    _V + 'SelectedTempSightings',
    _S + 'Taxon',
    _S + 'Quantity',
    _S + 'Activity',
    _S + 'StartDate',
    _V + 'SelectedSite.Id',
    _V + 'Observers[0].User',
)


class _EditFormParser(HTMLParser):
    """
    Les redigeringsskjemaet slik det kom fra serveren, UTEN å etterligne nettleseren.

    Forskjellen fra `ao_sightings._FormParser` er bevisst: her skilles «select uten
    selected» fra «select med selected», i stedet for å falle tilbake til første
    opsjon. Fallbacken ville satt `Activity=0` og slettet aktiviteten.

    Alle options samles også opp, slik at kalleren kan slå opp et aktivitetsnavn
    og få AOs egen ID — uten en hardkodet tabell som ville råtnet.
    """

    def __init__(self, form_id=EDIT_FORM_ID):
        super().__init__(convert_charrefs=True)
        self._form_id = form_id
        self._in_form = False
        self._select_name = None
        self._select_chosen = None
        self._select_options = None
        self._option_value = None
        self._option_text = None
        self._textarea_name = None
        self._textarea_value = None
        # (navn, verdi, slag) der slag er 'felt' | 'select' | 'select-uvalgt'
        self.felt = []
        # navn -> [(verdi, tekst)]
        self.options = {}

    @staticmethod
    def _attrs(attrs):
        """
        Som nettleserens DOM: FØRSTE forekomst av et attributt vinner.

        AO rendrer hvert felt med to navn — `Name="SightingViewModel.X"` og
        `name="X"` — og Python lowercaser attributtnavn, så `dict(attrs)` lar den
        SISTE vinne. Da får man det korte navnet uten `SightingViewModel`-prefikset,
        og hele skjemaet blir postet under navn ASP.NET ikke binder.

        Nettleseren tar den første, og det er dens oppførsel vi må matche.
        Oppdaget 27.10.2026 mot ekte AO: `quantity`, `activityId` og
        `activityOptions` kom alle tomme tilbake fra `/api/ao-sighting-form`.
        """
        ut = {}
        for navn, verdi in attrs:
            if navn not in ut:
                ut[navn] = verdi
        return ut

    def handle_starttag(self, tag, attrs):
        a = self._attrs(attrs)

        if tag == 'form':
            self._in_form = a.get('id') == self._form_id
            return
        if not self._in_form:
            return

        if tag == 'input':
            name = a.get('name')
            if not name:
                return
            itype = (a.get('type') or 'text').lower()
            if itype in ('submit', 'button', 'image', 'reset', 'file'):
                return
            if itype in ('checkbox', 'radio') and 'checked' not in a:
                return
            self.felt.append((name, a.get('value', ''), 'felt'))

        elif tag == 'select':
            self._select_name = a.get('name')
            self._select_chosen = None
            self._select_options = []

        elif tag == 'option' and self._select_name is not None:
            self._option_value = a.get('value', '')
            self._option_text = []
            if 'selected' in a:
                self._select_chosen = self._option_value

        elif tag == 'textarea':
            self._textarea_name = a.get('name')
            self._textarea_value = []

    def handle_data(self, data):
        if self._option_text is not None:
            self._option_text.append(data)
        elif self._textarea_value is not None:
            self._textarea_value.append(data)

    def handle_endtag(self, tag):
        if tag == 'form':
            self._in_form = False

        elif tag == 'option' and self._option_value is not None:
            if self._select_options is not None:
                self._select_options.append(
                    (self._option_value, ''.join(self._option_text or []).strip()))
            self._option_value = None
            self._option_text = None

        elif tag == 'select' and self._select_name is not None:
            name = self._select_name
            if self._select_options:
                self.options.setdefault(name, []).extend(self._select_options)
            # Ingen fallback til første opsjon — se klassedokumentasjonen.
            if self._select_chosen is not None:
                self.felt.append((name, self._select_chosen, 'select'))
            else:
                self.felt.append((name, None, 'select-uvalgt'))
            self._select_name = None
            self._select_chosen = None
            self._select_options = None

        elif tag == 'textarea' and self._textarea_name is not None:
            # AO skriver `<textarea>\n{verdi}</textarea>`. Nettleseren dropper ETT
            # linjeskift rett etter starttaggen (HTML-standarden), HTMLParser gjør
            # det ikke. Uten dette fikk hvert tekstfelt et linjeskift foran ved
            # hver redigering: en tom åpen kommentar ble lagret som «\r\n» (tom
            # «Kommentar»-rad hos AO, polarmåken 03.12.2026), og den private
            # kommentaren vokste med ett linjeskift per lagring.
            verdi = ''.join(self._textarea_value or [])
            if verdi.startswith('\r\n'):
                verdi = verdi[2:]
            elif verdi.startswith('\n'):
                verdi = verdi[1:]
            self.felt.append((self._textarea_name, verdi, 'felt'))
            self._textarea_name = None
            self._textarea_value = None


def parse_edit_form(html):
    """Parse redigeringsskjemaet. Returnerer (felt, options)."""
    parser = _EditFormParser()
    parser.feed(html)
    if not parser.felt:
        raise AoEditError(
            'Fant ikke redigeringsskjemaet (#report) i svaret fra AO. Vanligste årsak: '
            'funnet ligger allerede i gjennomgangskøen, og da svarer AO med et kort '
            '6-felts skjema uten #report.')
    return parser.felt, parser.options


def finn_option_id(options, felt, navn):
    """
    Slå opp AOs egen ID for en opsjon ut fra visningsteksten.

    Brukes til `Activity`, som ikke har `selected` i rå HTML. Valglista kommer fra
    samme HTML vi alt parser, så oppslaget følger AO automatisk hvis de legger til
    eller endrer aktiviteter — i motsetning til en hardkodet tabell.
    """
    if not navn:
        return None
    mål = navn.strip().casefold()
    for verdi, tekst in options.get(felt, ()):
        if tekst.casefold() == mål:
            return verdi
    return None


def _normaliser_dato(verdi):
    """`25.10.2026 00:00:00` → `25.10.2026`. Nettleserens datovelger gjør det samme."""
    if not verdi:
        return verdi
    treff = _DATO_RE.match(verdi.strip())
    return treff.group(1) if treff else verdi


def bygg_save_body(html, funn, endringer=None):
    """
    Bygg feltlista for `POST /ReviewSighting/Save`, bit-identisk med nettleserens.

    `funn` er funnets egne data, i praksis fra `BindSightingsGrid`:
        taxon_id, dato (DD.MM.YYYY), site_id, site_name, activity_navn,
        age_navn, gender_navn, og eventuelt activity_id hvis den alt er kjent.

    `endringer` overstyrer felt brukeren faktisk rørte, f.eks.
        {'quantity': '4', 'activity_id': '25', 'taxon_id': '4330',
         'age_navn': 'Adult', 'gender_navn': ''}
    En tom streng for age_navn/gender_navn betyr eksplisitt «ikke oppgitt» —
    ulikt fraværende nøkkel, som betyr «urørt, behold funnets nåværende verdi».

    **Denne funksjonen gjør ingen nettverkskall, og det er en egenskap som må
    bevares.** Alt funnet trenger skal være hentet FØR `aapne_skjema()` kalles.
    Grunnen er at skjemaåpningen gjør funnet upublisert: et kall som feiler etter
    det punktet etterlater funnet usynlig for andre. Første kjøring av
    no-op-porten (27.10.2026) feilet nettopp slik, fordi et lokalitetsnavn ble
    hentet midt i den kritiske seksjonen.

    Returnerer en liste av (navn, verdi) i dokumentrekkefølge. Dubletter beholdes —
    ASP.NET-checkboxer er `true`/`false`-par, og `Taxon` sendes bevisst TO ganger.
    """
    endringer = endringer or {}
    valider_endringer(endringer)
    felt, options = parse_edit_form(html)

    finnes = {n for n, _, _ in felt}
    mangler = [n for n in PAAKREVDE_FELT if n not in finnes]
    if mangler:
        raise AoEditError(
            'Redigeringsskjemaet fra AO mangler felt: ' + ', '.join(sorted(mangler)))

    taxon_id = str(endringer.get('taxon_id') or funn['taxon_id'])
    quantity = endringer.get('quantity')
    dato = _normaliser_dato(funn['dato'])
    site_id = str(funn['site_id'])
    gruppe_id = str(funn.get('gruppe_id') or FUGLER_GRUPPE_ID)

    def _slaa_opp(felt_navn, navn, substantiv, bevarer):
        """
        Slå opp AOs egen ID for `navn` i valglista, eller kast AoEditError.

        `substantiv` er feltets navn i bestemt grunnform («aktivitet», «alder»,
        «kjønn») — brukt alene i feilmeldingen («... nåværende {substantiv}.»)
        OG som grunnlag for genitiv-sammensetninger («{substantiv}s-ID»); alle
        tre ordene bøyes regelrett med -s, så ett ord holder til begge formene.

        `bevarer` skiller to feilmeldinger som ser ut som samme feil, men ikke
        er det: en brukerinitiert endring til noe AO ikke har (sjelden, retbar —
        brukeren velger bare noe annet), mot et forsøk på å BEVARE funnets
        eksisterende, urørte verdi der navnet fra BindSightingsGrid ikke finner
        sin make i Edit-skjemaets egen valgliste (uventet — de to bør alltid
        stemme overens, og hvis ikke er det verdt å vite).
        """
        id_ = finn_option_id(options, felt_navn, navn)
        if id_:
            return id_
        if bevarer:
            raise AoEditError(
                f'Fant ikke {navn!r} i AOs {substantiv}s-valgliste for å bevare '
                f'funnets nåværende {substantiv}. Feltet ble ikke rørt, men kunne '
                'likevel ikke bekreftes — avbryter hele lagringen for å unngå å '
                'slette det ved et uhell.')
        raise AoEditError(
            f'Fant ingen {substantiv}s-ID for {navn!r} i AOs valgliste — avbryter '
            f'framfor å sende et tomt {substantiv}-felt.')

    # Aktivitet: eksplisitt endring > kjent ID > oppslag på navn i AOs egen valgliste.
    # Når vi havner i oppslaget er det alltid for å BEVARE funnets nåværende
    # aktivitet — en brukerinitiert endring har alt gitt `aktivitet` sin verdi
    # via `endringer.get('activity_id')` over, og aldri nådd hit.
    aktivitet = endringer.get('activity_id') or funn.get('activity_id')
    if not aktivitet:
        aktivitet = _slaa_opp(_S + 'Activity', funn.get('activity_navn'), 'aktivitet',
                              bevarer=True)

    # Alder (Stage) og kjønn (Gender): samme mønster som Activity over, men med
    # én forskjell — '0' («ikke oppgitt») er et GYLDIG, oppslagsfritt svar her.
    # ⚠️ Uten eksplisitt oppløsning her ville `select-uvalgt`-fallbacken i
    # `SELECT_DEFAULTS` satt begge til '0' — altså SLETTET alder/kjønn fra
    # funnet — på ENHVER redigering, selv en som bare endrer antall. Det var
    # allerede situasjonen før disse feltene ble gjort redigerbare, bare
    # usynlig: Stage/Gender har aldri `selected` i rå HTML (se modulens
    # docstring punkt 3), så uten denne oppløsningen var de alltid
    # `select-uvalgt` og alltid nullstilt.
    alder_navn = endringer.get('age_navn')
    rort_alder = alder_navn is not None
    if not rort_alder:
        alder_navn = funn.get('age_navn')
    alder = _slaa_opp(_S + 'Stage', alder_navn, 'alder', bevarer=not rort_alder) \
        if alder_navn else '0'

    kjonn_navn = endringer.get('gender_navn')
    rort_kjonn = kjonn_navn is not None
    if not rort_kjonn:
        kjonn_navn = funn.get('gender_navn')
    kjonn = _slaa_opp(_S + 'Gender', kjonn_navn, 'kjønn', bevarer=not rort_kjonn) \
        if kjonn_navn else '0'

    # Felt der rå HTML har en ubrukelig verdi. Verdien er en LISTE fordi `Taxon`
    # sendes to ganger. Rekkefølgen bevares fra skjemaet.
    overstyr = {
        # ÉN verdi, ikke to. AO rendrer to elementer med navnet `Taxon` —
        # artsvelgerens synlige felt (`class="ap2picker_value required"`, som i rå
        # HTML inneholder en .NET-typestreng) og serverens skjulte verdi. Sender vi
        # begge, binder ASP.NET «4397,4397» til én int, og svarer med
        # «Feltet er obligatorisk [Taxon]» og HTTP 200 uten å lagre noe.
        # Verifisert mot ekte AO 27.10.2026: én verdi gir 302 og lagring.
        _S + 'Taxon': [taxon_id],
        _S + 'StartDate': [dato],
        _S + 'EndDate': [dato],
        _V + 'SelectedSite.Id': [site_id],
        'selectedSite': [''],
        'selectedSiteName': [funn['site_name']],
        'selectedSiteSpeciesGroupId': [gruppe_id],
        'selectedSiteIsFavorite': ['true'],
        'currentSpeciesGroupId': [gruppe_id],
        'coordinatesystem': ['UTM(WGS 84)'],
        _V + 'NewSite.Site.Name': [''],
        _V + 'NewSite.Site.Comment': [''],
        _V + 'NewSite.Site.ParentId': [''],
        _V + 'NewSite.NewSiteCoordinate.Geometry': [''],
        _V + 'NewSite.NewSiteCoordinate.Accuracy': ['0', '0'],
        _V + 'NewSite.NewSiteCoordinate.CoordinateSystemNotation.Id': ['1'],
    }
    if quantity is not None:
        overstyr[_S + 'Quantity'] = [str(quantity)]

    kommentar = endringer.get('comment')
    if kommentar is not None:
        overstyr[_S + 'PublicComment.Comment'] = [str(kommentar)]

    if 'time_from' in endringer:
        if not {_S + 'StartTime', _S + 'EndTime', _S + 'EndDate'}.issubset(finnes):
            raise AoEditError('Redigeringsskjemaet fra AO mangler tidsfeltene.')
        for datofelt in (_S + 'StartDate', _S + 'EndDate'):
            datoer = {_normaliser_dato(v) for n, v, _ in felt if n == datofelt}
            if datoer != {dato}:
                raise AoEditError('Tidsrom kan bare settes på funn med samme start- og sluttdato.')
        overstyr[_S + 'StartTime'] = [endringer['time_from']]
        overstyr[_S + 'EndTime'] = [endringer['time_to']]

    medobs_blokk = None
    if 'coobservers' in endringer:
        valider_medobs_endring(endringer['coobservers'], krev_ider=True)
        medobs_blokk = _medobs_felt(_nye_medobs_rader(_medobs_rader(felt),
                                                      endringer['coobservers']))

    # Flagg: hvert felt må ha sitt skjulte `false`-felt, ellers er skjemaet ikke
    # det vi tror. Avkrysset = `true` FØR `false`, slik nettleseren sender paret.
    flagg_ny = {FLAGG[k]: v for k, v in (endringer.get('flagg') or {}).items()}
    for navn in flagg_ny:
        if (navn, 'false') not in {(n, v) for n, v, _ in felt}:
            raise AoEditError('Redigeringsskjemaet fra AO mangler avkrysningsfeltet '
                              + navn.rsplit('.', 1)[-1] + '.')

    select_verdier = dict(SELECT_DEFAULTS)
    select_verdier[_S + 'Activity'] = str(aktivitet)
    select_verdier[_S + 'Stage'] = str(alder)
    select_verdier[_S + 'Gender'] = str(kjonn)

    ut = []
    brukt = set()
    for navn, verdi, slag in felt:
        if navn.startswith(UTELAT_PREFIKS) or navn in UTELAT_FELT:
            continue

        if medobs_blokk is not None and navn.startswith(_V + 'Observers['):
            # Hele blokken skrives på plassen til første observatørfelt.
            if 'medobs' not in brukt:
                brukt.add('medobs')
                ut.extend(medobs_blokk)
            continue

        if navn in flagg_ny:
            if verdi == 'false':
                if flagg_ny[navn]:
                    ut.append((navn, 'true'))
                ut.append((navn, 'false'))
            # Ellers: den avkryssede `true`-en fra skjemaet — erstattes over.
            continue

        if navn in overstyr:
            # Alle forekomster erstattes av lista, én gang.
            if navn not in brukt:
                brukt.add(navn)
                ut.extend((navn, v) for v in overstyr[navn])
            continue

        if slag == 'select-uvalgt':
            if navn in select_verdier:
                ut.append((navn, select_verdier[navn]))
            # Ellers: utelat. Nettleseren sender den ikke.
            continue

        ut.append((navn, verdi))

    ut.extend(EKSTRA_FELT)
    return ut


# ---------------------------------------------------------------------------
# Nettverk: åpne skjema, lagre, publisere tilbake
# ---------------------------------------------------------------------------
# Alt under skriver til AO. Les merknaden om den upubliserte tilstanden i
# `aapne_skjema()` før du endrer noe her.

import httpx  # noqa: E402  (holdt nede her: resten av modulen er rent parsende)
from urllib.parse import urlencode  # noqa: E402

_HEADERS = {
    'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:147.0) Gecko/20100101 Firefox/147.0',
    'Accept-Language': 'nb-NO,nb;q=0.9,no;q=0.8,en;q=0.7',
}


# Samme klasse som `ao_sightings` bruker, ikke en ny med samme navn. To separate
# klasser ville sett identiske ut i koden, men `except ao_edit.AoSessionExpired`
# ville stille latt `ao_sightings`-varianten passere — og brukeren fått en tom
# feilmelding i stedet for «logg inn på nytt». Oppdaget nettopp slik, 27.10.2026.
from src.ao_sightings import AoSessionExpired  # noqa: F401,E402


def _cookies(login_token, auth_cookie, csrf_cookie=None):
    ut = {
        'AcceptCookies': '1',
        'logintoken': login_token,
        '.ASPXAUTHNO': auth_cookie,
    }
    if csrf_cookie:
        # ASP.NETs antiforgery krever at form-token og COOKIE-token er et matchende
        # par fra samme request. Skjemaet hentes i ett HTTP-kall og postes i et
        # annet, med hver sin klient — uten at cookien bæres over, svarer
        # `/ReviewSighting/Save` HTTP 500 uten nærmere forklaring.
        # Samme mekanisme som `ao_import_httpx` håndterer eksplisitt.
        ut['__RequestVerificationToken'] = csrf_cookie
    return ut


def ny_klient(login_token, auth_cookie, csrf_cookie=None):
    """
    Lag en httpx-klient med cookies på KLIENTEN, ikke per request.

    Samme felle som i `ao_sightings` og `ao_import_httpx.fetch_csrf_tokens`: AO
    svarer 302 på flere av disse kallene, og httpx bygger Cookie-headeren på nytt
    fra klientens jar ved redirect. Cookies satt per request forsvinner da, og vi
    får en uinnlogget side uten feilmelding.
    """
    return httpx.Client(cookies=_cookies(login_token, auth_cookie, csrf_cookie),
                        timeout=30)


def aapne_skjema(client, sighting_id):
    """
    Åpne redigeringsskjemaet og returner rå HTML.

    ⚠️ **Dette gjør funnet UPUBLISERT med én gang.** AO sier det selv på siden:
    funnet blir usynlig for alle andre så snart denne siden åpnes, og det må
    publiseres på nytt — også om ingenting endres. `publiser()` MÅ derfor kalles
    etterpå, også på feilstier.

    ⚠️ **Du har ett forsøk per funn.** Ligger funnet alt i gjennomgangskøen, svarer
    AO med et kort 34 KB-skjema uten `#report`, og `parse_edit_form()` kaster.
    Bekreft at køen er tom før du kaller denne.
    """
    resp = client.get(f'{AO_BASE}/Edit/{sighting_id}',
                      headers=_HEADERS, follow_redirects=True)
    if resp.status_code != 200:
        raise AoEditError(f'/Edit/{sighting_id} svarte HTTP {resp.status_code}')
    if 'LogOff' not in resp.text:
        raise AoSessionExpired()
    # Cookie-tokenet hører sammen med form-tokenet i HTML-en. Begge må følge med
    # til Save, ellers avviser ASP.NET posten med 500. Leses fra klientens jar,
    # som httpx har fylt fra Set-Cookie underveis i redirect-kjeden.
    csrf = client.cookies.get('__RequestVerificationToken')
    return resp.text, csrf


def lagre(client, body):
    """
    Post feltlista til `/ReviewSighting/Save`.

    Svarer 302 til `/ReviewSighting` ved suksess. Funnet ligger da i
    gjennomgangskøen og må publiseres.
    """
    resp = client.post(
        f'{AO_BASE}/ReviewSighting/Save',
        content=urlencode(body, encoding='utf-8'),
        headers={**_HEADERS,
                 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8'},
        follow_redirects=False,
    )

    # 302 til /ReviewSighting er den ENESTE suksessen. ASP.NET MVC svarer 200 når
    # modellbindingen eller valideringen feilet — da re-rendres skjemaet med
    # feilmeldinger, og ingenting er lagret. Å godta 200 som suksess skjuler en
    # avvist endring fullstendig: Save «går bra», men funnet er uendret.
    # Oppdaget 27.10.2026, da et antall-bytte stille uteble.
    if resp.status_code in (301, 302, 303):
        return resp

    if resp.status_code == 200:
        feil = _valideringsfeil(resp.text)
        raise AoEditError(
            'Artsobservasjoner avviste endringen: ' + (feil or
            'skjemaet kom tilbake uten at noe ble lagret, og uten en lesbar '
            'feilmelding.'))

    raise AoEditError(f'/ReviewSighting/Save svarte HTTP {resp.status_code}')


# Hele span-taggen fanges, og `data-valmsg-for` plukkes ut av den etterpå. Å ha
# attributtet som en valgfri gruppe i samme regex gjorde at den alltid matchet
# tomt, uansett rekkefølge på attributtene.
# Feltnavnet er det som gjør meldingen brukbar — «Feltet er obligatorisk» finnes
# det 149 mulige kandidater til.
_FEIL_RE = re.compile(
    r'<span([^>]*class="[^"]*field-validation-error[^"]*"[^>]*)>(.*?)</span>',
    re.DOTALL | re.IGNORECASE)
_VALMSG_FOR_RE = re.compile(r'data-valmsg-for="([^"]*)"', re.IGNORECASE)
_SAMMENDRAG_RE = re.compile(
    r'<div[^>]*class="[^"]*validation-summary-errors[^"]*"[^>]*>(.*?)</div>',
    re.DOTALL | re.IGNORECASE)


def _valideringsfeil(html):
    """
    Plukk ut AOs egne feilmeldinger fra et re-rendret skjema.

    Uten dette ville brukeren fått «noe gikk galt» på en avvisning AO faktisk har
    forklart — typisk en regel om antall, dato eller aktivitet mot lokalitet.
    """
    def rens(rå):
        return unescape(re.sub(r'\s+', ' ', re.sub(r'<[^>]*>', ' ', rå))).strip()

    meldinger = []
    for treff in _SAMMENDRAG_RE.findall(html):
        tekst = rens(treff)
        if tekst and tekst not in meldinger:
            meldinger.append(tekst)

    for attributter, treff in _FEIL_RE.findall(html):
        tekst = rens(treff)
        if not tekst:
            continue
        felt_treff = _VALMSG_FOR_RE.search(attributter)
        felt = felt_treff.group(1) if felt_treff else ''
        # Kort ned AOs lange prefiks, ellers drukner meldingen i boilerplate.
        kort = felt.replace('SightingViewModel.TemporarySighting.Sighting.', '')
        kort = kort.replace('SightingViewModel.', '')
        full = f'{tekst} [{kort}]' if kort else tekst
        if full not in meldinger:
            meldinger.append(full)

    return '; '.join(meldinger[:6])


def ko_rader(client):
    """Les gjennomgangskøen som JSON. Returnerer lista av rader."""
    resp = client.post(
        f'{AO_BASE}/ReviewSighting/BindReviewSightingsGrid',
        content='page=1&size=200',
        headers={**_HEADERS,
                 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
                 'X-Requested-With': 'XMLHttpRequest'},
    )
    # 302 her er AOs måte å si «ikke innlogget» på — den sender oss til /LogOn.
    # Uten dette skillet ville brukeren fått «Kø-grid svarte HTTP 302» i stedet for
    # «logg inn på nytt», og ingen mulighet til å forstå hva som var galt.
    if resp.status_code in (301, 302, 401, 403):
        raise AoSessionExpired()
    if resp.status_code != 200:
        raise AoEditError(f'Kø-grid svarte HTTP {resp.status_code}')
    data = resp.json().get('data')
    return data if isinstance(data, list) else []


def temp_id_for(client, sighting_id):
    """Finn funnets `TemporarySightingId` i køen, eller None hvis det ikke ligger der."""
    for rad in ko_rader(client):
        if rad.get('SightingId') == int(sighting_id):
            return rad.get('TemporarySightingId')
    return None


def publiser(client, temp_sighting_ids):
    """
    Publiser NØYAKTIG de oppgitte funnene — aldri hele køen.

    Scoped `Publish` framfor `PublishAll`, slik at en redigering ikke drar med
    andre ventende funn brukeren ikke har sett på. Samme skille som
    `ao_import_httpx` gjør, se `docs/ao-publish-selective-capture.md`.

    CSRF må hentes fra `#PublishForm` på `/ReviewSighting` — `/PublishSighting`
    finnes ikke som GET (404).
    """
    if not temp_sighting_ids:
        raise AoEditError('publiser() krever minst én TemporarySightingId')

    side = client.get(f'{AO_BASE}/ReviewSighting', headers=_HEADERS,
                      follow_redirects=True)
    treff = re.search(
        r'id="PublishForm".*?name="__RequestVerificationToken"[^>]*value="([^"]+)"',
        side.text, re.DOTALL)
    if not treff:
        treff = re.search(
            r'name="__RequestVerificationToken"[^>]*value="([^"]+)"', side.text)
    if not treff:
        raise AoEditError('Fant ikke CSRF-token for publisering på /ReviewSighting')

    ids = ','.join(str(x) for x in temp_sighting_ids)
    body = [
        ('__RequestVerificationToken', treff.group(1)),
        ('ReviewSightingViewModel.PublicationName', ''),
        ('ReviewSightingViewModel.PublicationComment', ''),
        ('ReviewSightingViewModel.SightingsToPublishIds', ids),
    ]
    resp = client.post(
        f'{AO_BASE}/PublishSighting/Publish',
        content=urlencode(body, encoding='utf-8'),
        headers={**_HEADERS,
                 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8'},
        follow_redirects=True,
    )
    if resp.status_code != 200:
        raise AoEditError(f'Publisering svarte HTTP {resp.status_code}')
    return resp


def publiser_tilbake(client, sighting_id):
    """
    Nødutgang: ligger funnet i køen, publiser det. Ellers gjør ingenting.

    Kalles på ALLE feilstier etter `aapne_skjema()`. Uten dette blir et funn
    liggende usynlig for andre, og plukkes opp av neste `PublishAll` fra appen
    som en tilfeldig bieffekt.
    """
    temp_id = temp_id_for(client, sighting_id)
    if temp_id is None:
        return False
    publiser(client, [temp_id])
    return True


# ---------------------------------------------------------------------------
# Orkestrering: de tre operasjonene endringssiden trenger
# ---------------------------------------------------------------------------

# Feltene vi leser tilbake fra AO for å bekrefte at en endring faktisk tok.
# Flere enn brukeren kan endre, med vilje: `UnitName`/`DiscoveryMethodName` er
# feltene vi UTELATER fra bodyen, og hvis en AO-endring en dag gjør at de
# likevel tømmes, er det her det vises. `StageName`/`GenderName` var i samme
# kategori før alder/kjønn ble gjort redigerbare — nå SKRIVER `bygg_save_body()`
# dem aktivt (se `_slaa_opp()`), og `bekreft()` bruker dem til å verifisere
# nettopp den endringen, ikke lenger bare som en passiv vakt mot AO.
# Hvor mange ganger vi prøver å lese funnet tilbake, og pausen mellom.
# Holdes lavt: brukeren venter på dialogen, og «vet ikke» er et ærlig svar.
BEKREFT_FORSOK = 3
BEKREFT_PAUSE_S = 1.5

BEKREFT_FELT = (
    'TaxonId', 'Quantity', 'ActivityName', 'UniversalDate', 'FormattedTime',
    'SiteId', 'StageName', 'GenderName', 'UnitName',
    'DiscoveryMethodName', 'PublicComment', 'PrivateComment',
)


def _tall(verdi):
    try:
        return int(str(verdi).strip())
    except (TypeError, ValueError):
        return None


def aapne_for_redigering(client, sighting_id, funn):
    """
    Åpne skjemaet og returner det brukeren skal få se, pluss AOs aktivitetsliste.

    ⚠️ Funnet er UPUBLISERT når denne returnerer. Kalleren MÅ enten lagre eller
    kalle `avbryt()`. Se `aapne_skjema()`.

    Kalles normalt IKKE direkte — `rediger_atomisk()` kjeder denne sammen med
    `lagre_og_publiser()` i ett kall, slik at ingen bruker venter i et
    grensesnitt med funnet i denne tilstanden.

    `funn` er funnets egne data fra `BindSightingsGrid` — hentet FØR dette kallet.
    """
    html, csrf_cookie = aapne_skjema(client, sighting_id)
    felt, options = parse_edit_form(html)

    # Samme fail-closed-sjekk som `bygg_save_body()`, men HER — ved åpning.
    # Uten den ville en parser-feil vist et tomt skjema i stedet for en feilmelding,
    # og brukeren sittet med et upublisert funn og ingen forklaring. Det skjedde
    # 27.10.2026 (dupliserte name-attributter, se `_EditFormParser._attrs`).
    finnes = {n for n, _, _ in felt}
    mangler = [n for n in PAAKREVDE_FELT if n not in finnes]
    if mangler:
        raise AoEditError(
            'Redigeringsskjemaet fra AO mangler felt: ' + ', '.join(sorted(mangler)))

    verdier = {}
    for navn, verdi, slag in felt:
        if slag != 'select-uvalgt' and navn not in verdier:
            verdier[navn] = verdi

    aktivitet_id = funn.get('activity_id') or finn_option_id(
        options, _S + 'Activity', funn.get('activity_navn'))

    return {
        'html': html,
        'csrfCookie': csrf_cookie,
        'quantity': verdier.get(_S + 'Quantity'),
        'taxonId': str(funn['taxon_id']),
        'activityId': aktivitet_id,
        'activityOptions': [
            {'id': v, 'navn': t}
            for v, t in options.get(_S + 'Activity', ())
            # value="0" er AOs «ikke angitt» og har tom tekst — ikke et reelt valg
            if v and v != '0' and t
        ],
        # Alder (Stage) og kjønn (Gender) trenger ingen options-liste herfra:
        # Enkel-AO bruker ALLEREDE det faste, navnebaserte vokabularet AO selv
        # forstår for disse to feltene (samme tekster som index.html sine
        # #age/#gender-selects for NYE observasjoner). Nåværende verdi hentes
        # fra `funn['age_navn']`/`funn['gender_navn']` (returnert i `funn`,
        # ikke herfra) — oppslag mot AOs ID skjer først ved selve lagringen,
        # i `bygg_save_body()`.
    }


def rediger_atomisk(client, sighting_id, funn, endringer, hent_rad=None):
    """
    Åpne, bygg, lagre og publiser — i ett sammenhengende kall.

    Erstatter den tidligere to-kalls-flyten der klienten selv kalte
    `aapne_for_redigering()` (via et eget HTTP-endepunkt) og satt med et
    upublisert funn mens hun bestemte seg for hva hun ville endre. Her skjer
    ALT — også selve åpningen, som er det som gjør funnet upublisert — inni
    dette ene kallet, slik at ingen bruker noensinne venter i et grensesnitt
    med et upublisert funn. Vinduet er nå millisekunder på en server, ikke
    sekunder-til-minutter i en nettleser brukeren kan lukke.

    `funn` MÅ være hentet FØR dette kalles (samme krav som `bygg_save_body()`
    og `aapne_for_redigering()` hver for seg stiller).
    """
    valider_endringer(endringer)
    try:
        åpnet = aapne_for_redigering(client, sighting_id, funn)
    except Exception:
        # `aapne_for_redigering()` unpublisher via `aapne_skjema()` FØR den selv
        # kan feile (f.eks. hvis `parse_edit_form()` ikke finner et påkrevd
        # felt) — uten dette forsøket blir funnet liggende usynlig med ingen
        # vei tilbake. Samme nødutgang som `lagre_og_publiser()` bruker lenger
        # ned i flyten, bare for ÅPNINGS-steget i stedet for lagre/publiser.
        try:
            publiser_tilbake(client, sighting_id)
        except Exception as exc:
            logger.error(
                f'[AO-EDIT] KRITISK: klarte ikke publisere funn {sighting_id} '
                f'tilbake etter en feil ved åpning: {exc}')
        raise
    return lagre_og_publiser(client, sighting_id, åpnet['html'], funn, endringer,
                             hent_rad=hent_rad)


def avbryt(client, sighting_id):
    """
    Angre en åpnet redigering: publiser funnet tilbake uendret.

    Dette er IKKE `/ReviewSighting/CancelEdit`. AOs egen «Avbryt» publiserer ikke
    funnet tilbake (observert 25.10.2026), så den ville etterlatt funnet usynlig.
    """
    return publiser_tilbake(client, sighting_id)


def lagre_og_publiser(client, sighting_id, html, funn, endringer, hent_rad=None):
    """
    Skriv endringen, publiser scoped, og les resultatet tilbake fra AO.

    Returnerer `{'ok', 'bekreftet', 'ao', 'avvik'}`. `bekreftet` er AOs eget svar
    på om endringen tok — ikke vår antakelse om at den gjorde det.

    Ved enhver feil publiseres funnet tilbake før unntaket slipper videre, slik at
    det aldri blir liggende usynlig for andre.
    """
    body = None
    try:
        body = bygg_save_body(html, funn, endringer)
        svar = lagre(client, body)

        temp_id = temp_id_for(client, sighting_id)
        if temp_id is None:
            raise AoEditError(
                'Funnet ligger ikke i gjennomgangskøen etter lagring. '
                'Endringen kan ha blitt avvist av AO.')
        publiser(client, [temp_id])
    except Exception as exc:
        if body is not None:
            _logg_diagnose(sighting_id, f'lagring feilet ({exc})', endringer, body)
        try:
            publiser_tilbake(client, sighting_id)
        except Exception as exc:
            logger.error(
                f'[AO-EDIT] KRITISK: klarte ikke publisere funn {sighting_id} '
                f'tilbake etter feil: {exc}')
        raise

    res = bekreft(client, sighting_id, funn, endringer, hent_rad=hent_rad)
    if res.get('bekreftet') is False:
        _logg_diagnose(
            sighting_id, 'AO viser noe annet enn det som ble lagret', endringer, body,
            ekstra=f'Save={getattr(svar, "status_code", None)} tempId={temp_id} '
                   f' avvik={res.get("avvik")} ao={res.get("ao")}')
    return {'ok': True, **res}


# Felt som avgjør hva AO lagrer. Bare disse logges, ikke hele kroppen (~150 felt):
# CSRF-token og observatørenes bruker-ID-er skal ikke i en loggfil.
_DIAGNOSE_FELT = ('Taxon', 'Quantity', 'Activity', 'Stage', 'Gender', 'StartDate',
                  'EndDate', 'StartTime', 'EndTime', 'SelectedSite.Id',
                  'PublicComment.Comment', 'PrivateComment.Comment',
                  'SelectedTempSightings')


def _logg_diagnose(sighting_id, hva, endringer, body, ekstra=''):
    """
    Logg hva vi faktisk sendte til `/ReviewSighting/Save` når noe gikk galt.

    Uten dette var «AO har 200, du ba om 670» umulig å etterforske i ettertid
    (04.12.2026): loggen sa bare `bekreftet=False`. `IsEditable` tas med når den
    ikke er `True`, fordi AO da kan overse feltet uten å si fra.
    """
    try:
        sendt = [(n, v) for n, v in body
                 if n.endswith(_DIAGNOSE_FELT)
                 or (n.endswith('.IsEditable') and v not in ('True', 'true'))]
        logger.warning(
            f'[AO-EDIT-DIAGNOSE] funn {sighting_id}: {hva}. '
            f'endringer={ {k: v for k, v in endringer.items() if k != "coobservers"} } '
            f'sendt={sendt} {ekstra}')
    except Exception as exc:
        logger.warning(f'[AO-EDIT-DIAGNOSE] funn {sighting_id}: kunne ikke logge ({exc})')


def bekreft(client, sighting_id, funn, endringer, hent_rad=None):
    """
    Les funnet tilbake fra AO og sjekk at endringen faktisk tok.

    `hent_rad(sighting_id)` injiseres av kalleren (server.py bruker
    `ao_sightings`-flyten). Uten den hoppes bekreftelsen over, og `bekreftet`
    blir `None` — «vet ikke», som er noe annet enn `False`.
    """
    if hent_rad is None:
        return {'bekreftet': None, 'ao': None, 'avvik': []}

    # AOs publiserte liste er ikke alltid oppdatert i samme øyeblikk som
    # publiseringen svarer. Et par korte forsøk fjerner de fleste falske
    # «fant ikke funnet». Vi venter bevisst ikke lenge: brukeren står og ser på
    # en dialog, og «vet ikke» er et ærlig svar.
    rad = None
    for forsok in range(BEKREFT_FORSOK):
        if forsok:
            time.sleep(BEKREFT_PAUSE_S)
        try:
            rad = hent_rad(sighting_id)
        except Exception as exc:
            logger.warning(
                f'[AO-EDIT] Kunne ikke lese tilbake funn {sighting_id}: {exc}')
            return {'bekreftet': None, 'ao': None, 'avvik': []}
        if rad:
            break

    if not rad:
        # «Fant ikke funnet» er IKKE bevis på at endringen feilet — det er «vet
        # ikke». AOs søkeindeks henger av og til etter en publisering, og da er
        # funnet kortvarig borte fra den publiserte lista selv om endringen er
        # lagret. Å melde `False` her sa «Artsobservasjoner viser noe annet enn
        # du ba om» på en endring som faktisk gikk gjennom (meldt fra felt
        # 27.10.2026, musvåk → stasjonær).
        logger.info(f'[AO-EDIT] Fant ikke funn {sighting_id} i lista rett etter '
                    'lagring — rapporterer «vet ikke», ikke avvik')
        return {'bekreftet': None, 'ao': None, 'avvik': []}

    ao = {f: rad.get(f) for f in BEKREFT_FELT}
    avvik = []

    if 'quantity' in endringer:
        ventet, fikk = _tall(endringer['quantity']), _tall(rad.get('Quantity'))
        if ventet != fikk:
            avvik.append(f'Antall: ba om {ventet}, AO har {fikk}')

    if 'taxon_id' in endringer:
        ventet, fikk = _tall(endringer['taxon_id']), _tall(rad.get('TaxonId'))
        if ventet != fikk:
            avvik.append(f'Art: ba om taxonId {ventet}, AO har {fikk}')

    if 'activity_navn' in endringer:
        ventet = str(endringer['activity_navn']).strip().casefold()
        fikk = str(rad.get('ActivityName') or '').strip().casefold()
        if ventet != fikk:
            avvik.append(
                f'Aktivitet: ba om {endringer["activity_navn"]!r}, '
                f'AO har {rad.get("ActivityName")!r}')

    # Membership (`in`), ikke truthy — samme stil som activity_navn over. En
    # tom streng er et GYLDIG, eksplisitt ønske («sett til ikke oppgitt»), og
    # skal bekreftes akkurat som enhver annen endring, ikke hoppes over.
    if 'age_navn' in endringer:
        ventet = str(endringer['age_navn'] or '').strip().casefold()
        fikk = str(rad.get('StageName') or '').strip().casefold()
        if ventet != fikk:
            avvik.append(
                f'Alder: ba om {endringer["age_navn"]!r}, AO har {rad.get("StageName")!r}')

    if 'gender_navn' in endringer:
        ventet = str(endringer['gender_navn'] or '').strip().casefold()
        fikk = str(rad.get('GenderName') or '').strip().casefold()
        if ventet != fikk:
            avvik.append(
                f'Kjønn: ba om {endringer["gender_navn"]!r}, AO har {rad.get("GenderName")!r}')

    # Fri tekst — ingen casefold. «Ikke oppgitt» og en bevisst tømt kommentar
    # (tom streng) er begge gyldige, eksplisitte ønsker, samme mønster som
    # age_navn/gender_navn over.
    if 'comment' in endringer:
        ventet = str(endringer['comment'] or '').strip()
        fikk = str(rad.get('PublicComment') or '').strip()
        if ventet != fikk:
            avvik.append(
                f'Kommentar: ba om {endringer["comment"]!r}, AO har {rad.get("PublicComment")!r}')

    if 'time_from' in endringer:
        ventet = (endringer['time_from'], endringer['time_to'])
        if _tidsrom_fra_rad(rad) != ventet:
            avvik.append(f'Tidsrom: ba om {ventet[0]}–{ventet[1]}, AO har {rad.get("FormattedTime")!r}')
        if str(rad.get('UniversalDate') or '')[:10] != str(funn.get('iso_date') or ''):
            avvik.append('Datoen hos AO avviker etter endring av tidsrom.')

    if 'coobservers' in endringer:
        avvik.extend(_medobs_avvik(rad, endringer['coobservers']))

    # ALLE kjente flagg sjekkes, også de brukeren ikke rørte: et flagg som
    # forsvinner ved lagring av noe annet skal ikke passere i stillhet.
    ventet_flagg = dict(funn.get('flagg') or {})
    ventet_flagg.update(endringer.get('flagg') or {})
    fikk_flagg = flagg_fra_rad(rad)
    for nokkel, ventet in ventet_flagg.items():
        fikk = fikk_flagg.get(nokkel)
        if ventet is None or fikk is None or ventet == fikk:
            continue
        avvik.append(f'{FLAGG_NAVN[nokkel]}: ba om {"på" if ventet else "av"}, '
                     f'AO har {"på" if fikk else "av"}')

    return {'bekreftet': not avvik, 'ao': ao, 'avvik': avvik}


def _medobs_avvik(rad, endring):
    """Sammenlign observatørene AO viser etter lagring med det som ble bedt om."""
    from src.ao_observers import observere_fra_rad
    har = {o['alias'].casefold() for o in observere_fra_rad(rad)}
    rapportor = str(rad.get('ReporterUserAlias') or '').casefold()
    ba_om = {a.casefold() for a in endring['aliases']} - {rapportor}
    modus = endring['mode']
    if not har:
        return ['Medobservatører: AO viser ingen observatører etter lagring.']
    if modus == 'add' and not ba_om <= har:
        return ['Medobservatører: AO mangler ' + ', '.join(sorted(ba_om - har)) + '.']
    if modus == 'remove' and ba_om & har:
        return ['Medobservatører: AO har fortsatt ' + ', '.join(sorted(ba_om & har)) + '.']
    if modus == 'replace' and har != ba_om | {rapportor}:
        return ['Medobservatører: AO viser ' + ', '.join(sorted(har - {rapportor}) or ['ingen'])
                + ', ba om ' + ', '.join(sorted(ba_om) or ['ingen']) + '.']
    return []


def funn_fra_rad(rad):
    """
    Oversett en rå grid-rad fra AO til `funn`-dicten `bygg_save_body()` vil ha.

    Én kilde til denne oversettelsen, slik at server.py og verktøyet ikke driver
    fra hverandre. Dato konverteres fra AOs ISO-felt til skjemaets DD.MM.YYYY.
    """
    iso = str(rad.get('UniversalDate') or '')[:10]
    if len(iso) == 10 and iso.count('-') == 2:
        år, md, dg = iso.split('-')
        dato = f'{dg}.{md}.{år}'
    else:
        dato = iso

    navn = str(rad.get('SiteName') or '')
    navn = re.sub(r'<[^>]*>', '', navn).strip()

    return {
        'taxon_id': str(rad.get('TaxonId') or ''),
        'dato': dato,
        'site_id': str(rad.get('SiteId') or ''),
        'site_name': navn,
        'activity_navn': rad.get('ActivityName'),
        'age_navn': rad.get('StageName'),
        'gender_navn': rad.get('GenderName'),
        'comment': rad.get('PublicComment') or '',
        'iso_date': iso,
        'flagg': flagg_fra_rad(rad),
        # Kun til VISNING i den lese-only detalje-responsen — bygg_save_body()
        # leser aldri denne, kun endringer.get('quantity').
        'quantity': rad.get('Quantity'),
    }
