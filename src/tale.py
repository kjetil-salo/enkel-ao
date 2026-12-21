"""Talekommandoer (POC, 2026-12-08): lyd fra mikrofonen → Gemini → kommandoer.

Foreløpig kun to kommandoer:
- `lokasjon` — «ny lokasjon solheimsviken», «flytt til nordnes», eller «sett lokasjon nærmeste» (GPS)
- `art`      — «to gråmåke næringssøkende»

Lyden går rett til Gemini (som i ask-ao sin `app/tale.py`), med artsnavnene og
aktivitetene som ordliste i instruksen. Gemini svarer med JSON, og klienten gjør
resten: slår opp lokaliteten, finner arten i den lokale artslista og registrerer.
Serveren registrerer aldri noe selv.
"""

from __future__ import annotations

import base64
import difflib
import json
import os
import re
import time
from pathlib import Path

import httpx

ARTSFIL = Path(__file__).resolve().parent.parent / 'public' / 'data' / 'norske_arter.json'
GEMINI_URL = 'https://generativelanguage.googleapis.com/v1beta/models/{modell}:generateContent'
MODELLER = [m.strip() for m in os.environ.get(
    'GEMINI_TALEMODELLER', 'gemini-3.1-flash-lite,gemini-3.5-flash-lite').split(',') if m.strip()]
# Svarer den vanlige modellen uten en eneste kommando, prøves denne én gang til. Den
# billige modellen kan finne på en transkripsjon når den ikke tyder lyden (feltfunn
# 09.12.2026: «gå til oslo s …» ble til en undertekstfil om en video).
RESERVEMODELL = os.environ.get('GEMINI_TALEMODELL_RESERVE', 'gemini-3.6-flash').strip()
MAKS_LYD_BYTES = 3 * 1024 * 1024
TILLATTE_MIME = ('audio/webm', 'audio/mp4', 'audio/ogg', 'audio/mpeg', 'audio/wav', 'audio/aac')

# Fire kategorier etter antall funn i AO, slik instruksen viser dem. Grensene gir
# naturlige skiller (des. 2026): 86 svært vanlige, 122 vanlige (gråspett, 27 000 funn),
# 104 uvanlige og 292 sjeldne. To kategorier med grense på plass 150 gjorde gråspett «sjelden».
KATEGORIER = [
    ('Svært vanlige arter', 100_000),
    ('Vanlige arter', 10_000),
    ('Uvanlige arter', 100),
    ('Sjeldne arter', 0),
]

_artsnavn: list[str] | None = None
_antall_funn: dict[str, int] = {}


def artsnavn() -> list[str]:
    """Artsnavnene, sortert etter antall funn i AO (vanligst først).

    Rekkefølgen er et signal til modellen: hører den noe uklart, skal den heller
    velge kjøttmeis enn en sjelden art som ligner i lyd.
    """
    global _artsnavn
    if _artsnavn is None:
        try:
            data = json.loads(ARTSFIL.read_text(encoding='utf-8'))
            arter = [a for a in data if a.get('norwegian') and not a.get('erGruppe')]
            arter.sort(key=lambda a: -(a.get('antallFunn') or 0))
            _artsnavn = [a['norwegian'] for a in arter]
            _antall_funn.update({a['norwegian']: a.get('antallFunn') or 0 for a in arter})
        except (OSError, ValueError, KeyError):
            _artsnavn = []
    return _artsnavn


def artskategorier() -> str:
    """Artslista delt i KATEGORIER etter antall funn, som tekst til instruksen."""
    navn = artsnavn()
    deler = []
    for i, (tittel, grense) in enumerate(KATEGORIER):
        tak = KATEGORIER[i - 1][1] if i else None
        arter = [n for n in navn if _antall_funn.get(n, 0) >= grense
                 and (tak is None or _antall_funn.get(n, 0) < tak)]
        deler.append(f'{tittel}:\n{", ".join(arter) or "(ingen)"}')
    return '\n\n'.join(deler)


INSTRUKS = """\
Du tolker korte, talte kommandoer på norsk bokmål til en app for å registrere
fugleobservasjoner i felt. Svar KUN med JSON etter skjemaet.

Kommandoer:
1. Lokasjon: «ny lokasjon X», «lokasjon X», «bytt lokasjon til X», «bytt til X»,
   «flytt til X», «flytt lokasjon til X», «gå til X», «jeg er på X».
   → {{"type": "lokasjon", "navn": "X"}}  (stedsnavnet slik det ble sagt, med stor forbokstav)
   NÆRMESTE: Det klart vanligste er at brukeren vil til lokaliteten med kortest avstand
   fra GPS-posisjonen. Hører du ordet «nærmeste» (eller «nærmest», «her», «der jeg står»)
   i en lokasjonskommando, er det ALLTID dette — uansett hvilket verb eller ord for sted:
   «gå til nærmeste», «gå til nærmeste plass», «gå til nærmeste lokalitet»,
   «gå til nærmeste lokasjon», «gå til nærmeste sted», «flytt til nærmeste»,
   «bytt til nærmeste», «sett lokasjon nærmeste», «nærmeste lokasjon», «nærmeste plass»,
   «lokasjon her», «jeg er her»:
   → {{"type": "lokasjon", "navn": null, "naermeste": true}}  (appen finner lokaliteten fra GPS)
   «Nærmeste» er ALDRI et stedsnavn. Ikke gjett et navn fra stedslista når «nærmeste» ble sagt.
2. Art: «to gråmåke næringssøkende», «en kjøttmeis», «tre ærfugl rastende».
   → {{"type": "art", "art": "<artsnavn>", "antall": <heltall eller null>, "aktivitet": "<aktivitet eller null>"}}
   Tallord blir heltall («en/ett/én» = 1). Uten tall: antall = null.
3. Legg til flere av en art som allerede er registrert: «legg til 2 gråmåker»,
   «2 gråmåker til», «pluss tre sidensvans», «øk gråmåke med 2».
   → {{"type": "leggtil", "art": "<artsnavn>", "antall": <heltall>, "aktivitet": "<aktivitet eller null>"}}
   Uten tall («legg til en gråmåke») er antall 1. Sies en aktivitet («legg til 2 gråmåke
   overflygende»), ta den med — den avgjør hvilken rad som skal økes.

Artsnavn sies ofte i flertall eller bøyd form («gråmåker», «sidensvanser», «kråkene»).
Gjør dem alltid om til navnet slik det står i lista («gråmåke», «sidensvans», «kråke»).

VIKTIG: "art" skal ALLTID være et navn som står ordrett i artslista under. Finn aldri på et
navn («gråspov» finnes ikke). Velg det navnet i lista som ligner mest på det som ble sagt.

TALLORD I ARTSNAVN: Noen artsnavn begynner med et tallord: tretåspett, trekryper,
trepiplerke, trelerke, toppand, toppskarv, toppdykker, toppmeis, enkeltbekkasin, enghauk.
Høres «tre», «to» eller «en» som starten på et ord som ligner et av disse, er det en del av
artsnavnet — ikke antallet. Kommer det i tillegg et tallord etter, er DET antallet.
«tretåspett en næringssøkende» er ÉN tretåspett, ikke tre av noe og én av noe annet.

VIKTIG: Én art er ALLTID ett element, uansett antall. «to gråmåke» er ETT element med
antall 2 — aldri to elementer. Aktivitet som sies etter arten hører til den arten.

HØYST ÉN LOKASJON: Én kommando har aldri mer enn én lokasjon, og alle artene i den hører
til den lokasjonen. Lokasjonen kan sies før eller etter artene. Sies den etter, skal
lokasjonen likevel stå FØRST i lista.

AKTIVITET ELLER LOKASJON: «på …», «i …» eller «ved …» etter en art er aktiviteten når det
ligner en aktivitet: «5 gråspurv på foring» / «på fôring» / «ved fôring» er aktiviteten
«Ved fôring». Er det et stedsnavn (gjerne et av stedsnavnene under), er det lokasjonen:
«2 kjøttmeis og 3 blåmeis på Danmarksplass».

Eksempler:
«ny lokasjon solheimsviken to gråmåke næringssøkende» →
  [{{"type":"lokasjon","navn":"Solheimsviken","naermeste":false,"art":null,"antall":null,"aktivitet":null}},
   {{"type":"art","navn":null,"naermeste":false,"art":"gråmåke","antall":2,"aktivitet":"Næringssøkende"}}]
«bytt lokasjon til nordnes» / «flytt til nordnes» / «gå til nordnes» →
  [{{"type":"lokasjon","navn":"Nordnes","naermeste":false,"art":null,"antall":null,"aktivitet":null}}]
«sett lokasjon nærmeste» / «gå til nærmeste plass» / «gå til nærmeste lokalitet» /
«gå til nærmeste lokasjon» →
  [{{"type":"lokasjon","navn":null,"naermeste":true,"art":null,"antall":null,"aktivitet":null}}]
«gå til nærmeste to gråmåke» →
  [{{"type":"lokasjon","navn":null,"naermeste":true,"art":null,"antall":null,"aktivitet":null}},
   {{"type":"art","navn":null,"naermeste":false,"art":"gråmåke","antall":2,"aktivitet":null}}]
«2 gråmåke næringssøkende og 3 sidensvans overflygende» →
  [{{"type":"art","navn":null,"naermeste":false,"art":"gråmåke","antall":2,"aktivitet":"Næringssøkende"}},
   {{"type":"art","navn":null,"naermeste":false,"art":"sidensvans","antall":3,"aktivitet":"Overflygende"}}]
«legg til 2 gråmåker» →
  [{{"type":"leggtil","navn":null,"naermeste":false,"art":"gråmåke","antall":2,"aktivitet":null}}]
«legg til 2 gråmåke overflygende» →
  [{{"type":"leggtil","navn":null,"naermeste":false,"art":"gråmåke","antall":2,"aktivitet":"Overflygende"}}]
«5 gråspurv på foring» →
  [{{"type":"art","navn":null,"naermeste":false,"art":"gråspurv","antall":5,"aktivitet":"Ved fôring"}}]
«2 kjøttmeis og 3 blåmeis på danmarksplass» →
  [{{"type":"lokasjon","navn":"Danmarksplass","naermeste":false,"art":null,"antall":null,"aktivitet":null}},
   {{"type":"art","navn":null,"naermeste":false,"art":"kjøttmeis","antall":2,"aktivitet":null}},
   {{"type":"art","navn":null,"naermeste":false,"art":"blåmeis","antall":3,"aktivitet":null}}]
«kjøttmeis» →
  [{{"type":"art","navn":null,"naermeste":false,"art":"kjøttmeis","antall":null,"aktivitet":null}}]
«tretåspett en næringssøkende» →
  [{{"type":"art","navn":null,"naermeste":false,"art":"tretåspett","antall":1,"aktivitet":"Næringssøkende"}}]
«tre trekryper» →
  [{{"type":"art","navn":null,"naermeste":false,"art":"trekryper","antall":3,"aktivitet":null}}]

En setning kan inneholde flere kommandoer («ny lokasjon nordnes, to gråmåke, en kråke»).
Gi da flere elementer: lokasjonen først, deretter artene i rekkefølgen de ble sagt.

Artsnavn skal skrives nøyaktig slik de står i listene under. Listene er delt i fire etter
hvor vanlig arten er i Norge, og sortert vanligst først. Velg det navnet som best ligner
det som ble sagt. Hvor vanlig arten er, avgjør bare når to navn høres nesten helt like ut
eller lyden er utydelig — velg da den vanligste. Et navn som ble sagt, vinner over et
vanligere navn som bare ligner: «gråspett» er gråspett, ikke gråmåke. En sjelden art
krever at navnet er tydelig sagt.

{arter}

Stedsnavn i nærheten av brukeren (brukeren står i felt, og mener nesten alltid ett av
disse når et stedsnavn sies). Ligner det som ble sagt på et av dem, bruk navnet nøyaktig
slik det står her. Gjelder IKKE når «nærmeste» ble sagt — da er naermeste true og navn null:
{lokaliteter}

Aktivitet skal være en av disse, eller null hvis ingen ble sagt:
{aktiviteter}

Forstår du ikke det som ble sagt, gi tom liste og legg det du hørte i "hort".
Legg alltid ordrett transkripsjon i "hort", som ren tekst uten tidskoder.
"""

SKJEMA = {
    'type': 'OBJECT',
    'properties': {
        'hort': {'type': 'STRING'},
        'kommandoer': {
            'type': 'ARRAY',
            'items': {
                'type': 'OBJECT',
                'properties': {
                    'type': {'type': 'STRING', 'enum': ['lokasjon', 'art', 'leggtil']},
                    'navn': {'type': 'STRING', 'nullable': True},
                    'naermeste': {'type': 'BOOLEAN', 'nullable': True},
                    'art': {'type': 'STRING', 'nullable': True},
                    'antall': {'type': 'INTEGER', 'nullable': True},
                    'aktivitet': {'type': 'STRING', 'nullable': True},
                },
                'required': ['type', 'navn', 'naermeste', 'art', 'antall', 'aktivitet'],
                'propertyOrdering': ['type', 'navn', 'naermeste', 'art', 'antall', 'aktivitet'],
            },
        },
    },
    'required': ['hort', 'kommandoer'],
}


def tolk(lyd: bytes, mime: str, aktiviteter: list[str], nokkel: str, timeout: float = 25.0,
         lokaliteter: list[str] | None = None) -> dict:
    """Lyd → {'hort', 'kommandoer', 'modell'}. Kaster RuntimeError når ingen modell svarer.

    `lokaliteter` er stedsnavnene rundt brukeren, slik at et talt stedsnavn tolkes
    som et av dem og ikke som et likt navn et helt annet sted i landet.
    """
    instruks = INSTRUKS.format(
        arter=artskategorier(),
        aktiviteter=', '.join(aktiviteter) or '(ingen)',
        lokaliteter=', '.join(lokaliteter or []) or '(ukjent)',
    )
    kropp = {
        'systemInstruction': {'parts': [{'text': instruks}]},
        'contents': [{'role': 'user', 'parts': [
            {'inlineData': {'mimeType': mime, 'data': base64.b64encode(lyd).decode()}},
            {'text': 'Tolk kommandoen.'},
        ]}],
        'generationConfig': {
            'temperature': 0,
            'responseMimeType': 'application/json',
            'responseSchema': SKJEMA,
        },
    }
    forsok = []

    def kall(klient, modell, merknad=None, grunn=None):
        """Ett modellkall. Svarer (resultat, None) eller (None, feiltekst)."""
        t0 = time.monotonic()
        body = kropp
        if merknad:
            body = {**kropp, 'contents': [{'role': 'user', 'parts': [
                *kropp['contents'][0]['parts'], {'text': merknad}]}]}
        if grunn:
            # Reserven skal rette opp, ikke resonnere: med standard tenking brukte
            # gemini-3.5-flash (nå 3.6) ~1500 tenketokens og 10,9 s, med «low» 0 og 2,3 s —
            # samme svar (målt 09.12.2026)
            body = {**body, 'generationConfig': {**kropp['generationConfig'],
                                                 'thinkingConfig': {'thinkingLevel': 'low'}}}
        try:
            r = klient.post(GEMINI_URL.format(modell=modell), json=body,
                            headers={'x-goog-api-key': nokkel})
        except httpx.HTTPError as e:
            return None, f'{modell}: {type(e).__name__}'
        if r.status_code != 200:
            return None, f'{modell}: HTTP {r.status_code}'
        try:
            data = r.json()
            deler = data['candidates'][0]['content'].get('parts', [])
            svar = json.loads(''.join(d.get('text', '') for d in deler))
        except (KeyError, IndexError, ValueError):
            return None, f'{modell}: uventet svar'
        bruk = data.get('usageMetadata') or {}
        # Til AI-regnskapet og loggen; tokens slik Gemini rapporterer dem. Sendes ikke
        # til klienten. lydsek gjør det mulig å se om opptaket i det hele tatt hadde lyd.
        forsok.append({'modell': modell, 'grunn': grunn,
                       'inn': bruk.get('promptTokenCount', 0),
                       'ut': bruk.get('candidatesTokenCount', 0) + bruk.get('thoughtsTokenCount', 0),
                       'ms': round((time.monotonic() - t0) * 1000),
                       'lydsek': lydsekunder(bruk)})
        kommandoer = [k for k in (svar.get('kommandoer') or []) if isinstance(k, dict)]
        for k in kommandoer:
            if k.get('type') in ('art', 'leggtil') and k.get('art'):
                k['art'] = rett_boyning(str(k['art']))
        rett_art_fra_hort(svar.get('hort'), kommandoer)
        ut = {
            'hort': rens_hort(svar.get('hort')),
            'kommandoer': kommandoer,
            'modell': modell,
        }
        # Før reserve-vurderingen: «gå til nærmeste» skal ikke koste et ekstra modellkall
        rett_naermeste(ut)
        lokasjon_forst(ut)
        return ut, None

    siste = 'ingen modeller'
    resultat = None
    with httpx.Client(timeout=timeout) as klient:
        for modell in MODELLER:
            resultat, siste = kall(klient, modell)
            if resultat:
                break
        ukjente = ukjente_arter(resultat['kommandoer']) if resultat else []
        if resultat and (not resultat['kommandoer'] or ukjente) and RESERVEMODELL \
                and RESERVEMODELL != resultat['modell']:
            merknad = None
            if ukjente:
                navn = ', '.join(f'«{n}»' for n in ukjente)
                merknad = (f'Merk: {navn} står ikke i artslista. Bruk navnet i lista som '
                           'ligner mest på det som ble sagt.')
            reserve, _ = kall(klient, RESERVEMODELL, merknad,
                              grunn='ukjent art' if ukjente else 'tomt svar')
            # Reserven er den sterkeste modellen: dens svar er det beste vi har, også når
            # den heller ikke fant noen kommando — men aldri et svar med flere ukjente arter.
            if reserve and (not resultat['kommandoer'] or reserve['kommandoer']) \
                    and len(ukjente_arter(reserve['kommandoer'])) <= len(ukjente):
                resultat = reserve
    if not resultat:
        raise RuntimeError(siste)
    # Navn som fortsatt ikke er arter: foreslå de nærmeste, klienten gjetter aldri selv
    resultat['forslag'] = {n: artsforslag(n) for n in ukjente_arter(resultat['kommandoer'])}
    resultat['bruk'] = next(f for f in reversed(forsok) if f['modell'] == resultat['modell'])
    resultat['forsok'] = forsok
    return resultat


# «nærmeste» og det modellen ofte skriver i stedet («nærmest», «nermeste», «næreste», «narmeste»)
_NAERMESTE = re.compile(r'\bn(?:æ|ae|e|a)r(?:m)?e?ste?\b', re.IGNORECASE)
# Talt lokasjonskommando: et verb eller et ord for sted rett før/etter «nærmeste»
_NAERMESTE_KOMMANDO = re.compile(
    r'\b(?:gå|ga|flytt|bytt|sett|velg|ny|til)\b[^.,!?]{0,25}?' + _NAERMESTE.pattern
    + r'|' + _NAERMESTE.pattern + r'\s+(?:plass|lokalitet|lokasjon|sted|lokaliteten|plassen|stedet)\b',
    re.IGNORECASE)


def rett_naermeste(resultat: dict) -> None:
    """Sørg for at «gå til nærmeste …» blir en GPS-lokasjon, ikke et gjettet stedsnavn.

    Nærmeste er den mest brukte lokasjonskommandoen, og modellen bommet ved å velge et
    navn fra stedslista (feltfunn 13.12.2026). Avgjøres her uten modell: står «nærmeste»
    i det som ble hørt eller i navnet, skal lokasjonen være den med kortest avstand.
    """
    kommandoer = resultat.get('kommandoer') or []
    for k in kommandoer:
        if k.get('type') == 'lokasjon' and _NAERMESTE.search(str(k.get('navn') or '')):
            k['naermeste'] = True
            k['navn'] = None
    if not _NAERMESTE_KOMMANDO.search(resultat.get('hort') or ''):
        return
    lokasjoner = [k for k in kommandoer if k.get('type') == 'lokasjon']
    if len(lokasjoner) == 1:
        lokasjoner[0]['naermeste'] = True
        lokasjoner[0]['navn'] = None
    elif not lokasjoner:
        kommandoer.insert(0, {'type': 'lokasjon', 'navn': None, 'naermeste': True,
                              'art': None, 'antall': None, 'aktivitet': None})
        resultat['kommandoer'] = kommandoer


def lokasjon_forst(resultat: dict) -> None:
    """Flytt lokasjonen foran artene: alle artene i ett opptak hører til den.

    «2 kjøttmeis og 3 blåmeis på Danmarksplass» kom tilbake med lokasjonen sist, og
    klienten utfører i rekkefølge — artene havnet på forrige lokasjon, og byttet kom
    etterpå. Ett opptak har høyst én lokasjon, så rekkefølgen trengs ikke for å vite
    hvor artene hører hjemme. Flere lokasjoner røres ikke; klienten avviser dem.
    """
    kommandoer = resultat.get('kommandoer') or []
    lokasjoner = [k for k in kommandoer if k.get('type') == 'lokasjon']
    if len(lokasjoner) != 1 or kommandoer[0] is lokasjoner[0]:
        return
    kommandoer.remove(lokasjoner[0])
    kommandoer.insert(0, lokasjoner[0])


def ukjente_arter(kommandoer: list[dict]) -> list[str]:
    """Artsnavn i kommandoene som ikke står i artslista (modellen har funnet på et navn)."""
    kjente = {n.lower() for n in artsnavn()}
    if not kjente:
        return []
    ut = []
    for k in kommandoer:
        navn = str(k.get('art') or '').strip()
        if k.get('type') in ('art', 'leggtil') and navn and navn.lower() not in kjente and navn not in ut:
            ut.append(navn)
    return ut


# Bøyningsendelser som kan skrelles av et artsnavn («gråspurver», «hettemåkene»), lengste først
_ENDELSER = ('ene', 'ane', 'er', 'ar', 'en', 'et', 'a', 'r', 'e')


def rett_boyning(navn: str) -> str:
    """Bøyd form av et artsnavn → navnet slik det står i lista, ellers uendret.

    Bare når det å skrelle av en endelse gir et EKSAKT navn i lista — det er bøyning,
    ikke gjetting. Sparer et kall til reservemodellen (målt 2+11 s mot 2 s).
    """
    kjente = {n.lower(): n for n in artsnavn()}
    n = navn.strip().lower()
    if not kjente or n in kjente:
        return kjente.get(n, navn)
    for e in _ENDELSER:
        if n.endswith(e) and n[:-len(e)] in kjente:
            return kjente[n[:-len(e)]]
        # «hettemåker» → «hettemåke»: bare endelsen uten e-en tas bort
        if n.endswith(e) and e.startswith('e') and n[:-len(e) + 1] in kjente:
            return kjente[n[:-len(e) + 1]]
    return navn


def rett_art_fra_hort(hort, kommandoer: list[dict]) -> None:
    """Står artsnavnet ordrett i det modellen hørte, er det arten — ikke en vanligere som ligner.

    Instruksen ber modellen velge den vanligste arten når den er i tvil, og «gråspett»
    ble til «gråmåke» selv om transkripsjonen sa gråspett. Rettes bare når det går opp:
    like mange arter i kommandoene mangler i det som ble hørt, som det er hørte arter
    ingen kommando bruker. Da byttes de i rekkefølge; ellers røres ingenting.
    """
    kjente = {n.lower() for n in artsnavn()}
    hort_arter = []
    for ord_ in re.findall(r'[\w-]+', str(hort or '').lower()):
        navn = rett_boyning(ord_)
        if navn.lower() in kjente:
            hort_arter.append(navn)
    if not hort_arter:
        return
    hort_lav = {n.lower() for n in hort_arter}
    brukt = {str(k.get('art') or '').lower() for k in kommandoer}
    mistenkte = [k for k in kommandoer if k.get('type') in ('art', 'leggtil') and k.get('art')
                 and str(k['art']).lower() not in hort_lav]
    ledige = [n for n in dict.fromkeys(hort_arter) if n.lower() not in brukt]
    if mistenkte and len(mistenkte) == len(ledige):
        for k, navn in zip(mistenkte, ledige):
            k['art'] = navn


def artsforslag(navn: str, antall: int = 3) -> list[str]:
    """De artsnavnene i lista som ligner mest på `navn`, til «mente du …»."""
    return difflib.get_close_matches(navn.lower(), artsnavn(), n=antall, cutoff=0.6)


_TIDSKODE = re.compile(r'\d{1,2}:\d{2}(?::\d{2})?[.,]\d{1,3}')


def rens_hort(tekst) -> str:
    """Fjern undertekst-tidskoder («00:01.000 --> 00:04.000:») fra det modellen hørte."""
    t = str(tekst or '')
    t = re.sub(rf'{_TIDSKODE.pattern}\s*-->\s*{_TIDSKODE.pattern}\s*:?', ' ', t)
    t = _TIDSKODE.sub(' ', t)
    return re.sub(r'\s+', ' ', t).strip(' :-')


def lydsekunder(bruk: dict) -> float | None:
    """Lydens lengde fra Geminis lydtokens, ellers None. Målt 09.12.2026: 2 s stillhet
    ga 51 tokens, altså ~25 per sekund (ikke 32 som eldre dokumentasjon sier)."""
    for d in bruk.get('promptTokensDetails') or []:
        if d.get('modality') == 'AUDIO':
            return round(d.get('tokenCount', 0) / 25, 1)
    return None
