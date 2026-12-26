# Talekommandoer

Innført i v1.75.0–v1.75.4 (08.12.2026). Lokasjon i nærheten og «flytt til» i v1.75.6, samme radius som «Hent lokasjoner» i v1.76.0. Av som standard, slås på øverst i Innstillinger
(«🎙️ Talekommandoer», `localStorage.taleKommandoer_v1 = '1'`).

Erstatter ikke den gamle prototypen vurdert i `stemmestyring-vurdering.md`, som brukte
nettleserens talegjenkjenning og fuzzy artsmatching. Her går lyden til en språkmodell
som får artslista som ordliste, og appen gjetter aldri når noe er tvetydig.

## Hva brukeren kan si

| Sagt | Kommando | Hva appen gjør |
|---|---|---|
| «ny lokasjon Solheimsviken», «bytt lokasjon til …», «flytt til …», «gå til …» | `lokasjon`, `navn` | Leter blant lokalitetene innenfor «Hent lokasjoner»-radiusen først, så i `/api/ao-autocomplete` — aldri noe utenfor radiusen, se under |
| «gå til nærmeste (plass/lokalitet/lokasjon)», «sett lokasjon nærmeste» | `lokasjon`, `naermeste: true` | Ferskt GPS-punkt, `fetchAoSites` innen 1 km, deretter 3 km, kortest avstand vinner |
| «to gråmåke næringssøkende» | `art`, `antall`, `aktivitet` | Registrerer på gjeldende lokasjon via vanlig `commitObservation()` |
| «… og tre sidensvans overflygende» | flere `art` | Utføres i rekkefølge |
| «legg til to gråmåker» | `leggtil` | Øker antallet på en eksisterende rad, se under |
| «2 kjøttmeis og 3 blåmeis på Danmarksplass» | `art` + `lokasjon` | Lokasjonen utføres først, så artene på den |

**Høyst én lokasjon per opptak.** Alle artene i et opptak hører til den ene lokasjonen,
uansett om den sies før eller etter artene. `lokasjon_forst()` i `src/tale.py` flytter den
først, fordi klienten utfører i rekkefølge. Før dette havnet artene på forrige lokasjon, og
byttet kom etterpå. Gir modellen flere lokasjoner («… på Hylkje og 3 blåmeis i
Nygårdsparken»), avviser `tale.js` hele opptaket uten å registrere noe. «På …» etter en art
er aktivitet når det ligner en aktivitet («på fôring»), ellers lokasjon.

**Hvor vanlig arten er, er bare et hint.** Artslista i instruksen er delt i fire etter antall
funn i AO (`KATEGORIER` i `src/tale.py`): svært vanlige (≥ 100 000), vanlige (≥ 10 000),
uvanlige (≥ 100) og sjeldne. Modellen skal velge den vanligste bare når to navn høres nesten
like ut. Tidligere var det to kategorier med grense på plass 150, og en «sjelden» art skulle
bare velges når navnet var tydelig sagt. Da ble gråspett (nr. 163, 27 000 funn) til gråmåke. I tillegg retter
`rett_art_fra_hort()` arten når et artsnavn står ordrett i det modellen hørte, men
kommandoen har en annen art. Det skjer bare når antallet går opp (like mange avvikende
arter som ubrukte hørte arter), ellers røres ingenting.

Lokasjonsbytte gir en stor splash «📍 Byttet til …» midt på skjermen. Uten den merket
brukeren ikke at lokasjonen var byttet.

Resultatet vises i en boble under knappen: hva som ble hørt, og en linje per kommando.
Stopper på første feil; kommandoene før feilen er allerede utført.

## Lokasjon på navn: der brukeren står

Talekommandoer brukes i felt. Et rent navnesøk ga treff på et likt navn langt unna
(«Vika» finnes mange steder), så oppslaget går nå slik (`finnLokalitet()` i `tale.js`):

1. **Når opptaket starter**, hentes et ferskt GPS-punkt og lokalitetene innenfor radiusen
   (`fetchAoSites`, flettet med egne private). Det skjer mens brukeren snakker. Radiusen er
   den samme som slideren for «Hent lokasjoner» (`appState.currentAoSizeMeters`, 500 m–3 km,
   standard 1 km) — stemmen har ingen egen.
2. **Stedsnavnene sendes til Gemini** (`lokaliteter`, maks 150) som ordliste, så et talt
   navn tolkes som skrivemåten på en lokalitet i nærheten. Klienten venter maks 4 s på
   hentingen før lyden sendes; er den ikke klar, sendes lyden uten navn.
3. **Lokal matching** (`matchNaerLokalitet()`): eksakt → starter med → et ord starter med
   → inneholder → feilhørt (Levenshtein, minst 75 % likt). Best likhet vinner, ved lik
   likhet den nærmeste.
4. **Ellers navnesøket**, men bare treff innenfor samme radius. Ingen treff gir
   «Fant ingen lokasjon «X» innen 1 km» (radiusen), aldri en lokalitet langt unna.

Uten posisjon (typisk PC) brukes navnesøket fritt, som før.

## Regler

- **En art legges ALLTID på gjeldende lokasjon.** Er ingen valgt, feiler kommandoen.
  Appen gjetter aldri en lokasjon.
- **Uten antall blir det 1. Uten aktivitet blir det «Ikke oppgitt»** (se
  `ukjent-antall-og-uoppgitt-aktivitet.md`), ikke sist brukte aktivitet.
- **Arten må finnes eksakt** i den lokale artslista (`searchOfflineSpecies`, ikke grupper).
  Gemini får alle artsnavnene i instruksen og skal svare med navnet slik det står der,
  også når det sies i flertall («gråmåker» → «gråmåke»).
- **Vanlige arter går foran, men bare ved tvil.** Artsnavnene sorteres etter `antallFunn`
  og deles i fire kategorier (`KATEGORIER`), se «Hvor vanlig arten er» over. Alle arter
  står fortsatt i lista.
- **Artsnavn som begynner med et tallord** (tretåspett, trekryper, topp-artene,
  enkeltbekkasin) har egen regel og egne eksempler i instruksen. «Tretåspett en
  næringssøkende» ble ellers «tre tårnseiler» pluss «en tårnseiler næringssøkende» (13.12.2026):
  «tre» ble tatt som antall, og tretåspett (nr. 198, utenfor de 150 vanlige) tapte for tårnseiler.
- **«Legg til» øker bare når kombinasjonen art + aktivitet finnes fra før** (`finnObsAaOke()`
  i `tale.js`). Kandidater er usendte rader (`!sentTs`) på gjeldende lokasjon:
  - ingen aktivitet sagt betyr «Ikke oppgitt»: «legg til 2 gråmåker» øker bare en gråmåkerad
    uten aktivitet, aldri «gråmåke næringssøkende»
  - aktiviteten slås opp som når arten registreres (`velgAktivitet`), og må deretter stemme
    eksakt med radens — ukjent aktivitet blir «Ikke oppgitt»
  - finnes kombinasjonen → antallet økes (den nyeste raden hvis den står flere ganger)
  - finnes den ikke → det registreres en ny rad («(ny rad)» i boblen). Appen spør aldri
- **Etter tale står artsfeltet tomt og uten fokus** (v1.78.1). Et fokusert felt åpner
  skjermtastaturet over halve skjermen. Styres av `valg.stille` i `commitObservation()`.
  Vanlig registrering beholder arten og fokuset som før

## Arkitektur

- **`public/js/tale.js`** — knapp, opptak (`MediaRecorder`, maks 12 s, trykk igjen for å
  stoppe), en stor nedtelling midt på skjermen mens opptaket går (kakediagram 0–360°,
  sekunder igjen i midten, trykk på den stopper — v1.76.2; grønn til 70 %, gul til 90 %,
  rød siste 10 % via `--tale-farge` — v1.77.2), kall til serveren og utføring av kommandoene.
  All tilbakemelding («Tolker …», feil og resultatet) går i appens vanlige
  registreringsvindu (`showToast`, gitt inn som `ctx.visToast`), ikke i et eget vindu
  (v1.76.5 — før fikk man både talens boble og registreringsbekreftelsen). Artene
  registreres med `commitObservation(..., {stille: true})`, som hopper over bekreftelsen
  per art. Resultatet er «Hørte: «…»» og én linje per kommando, står 5 s + 1,5 s per linje
  (maks 20 s), og «Angre» tar tilbake alt opptaket registrerte: nye rader fjernes og
  økte antall settes tilbake (ikke et lokasjonsbytte, og aldri noe som er sendt). OK lukker
  vinduet med en gang, og en vannrett stolpe langs bunnen krymper til det forsvinner (`showToast`-valgene
  `okKnapp`/`nedtelling`, bare brukt av talen — v1.77.2). Ble det
  registrert en art, tømmes artsfeltet til slutt via `input`-hendelsen, så skjemaet
  nullstilles som når man sletter teksten selv (v1.76.4). Rene funksjoner
  (`velgLokalitet`, `velgAktivitet`, `naermesteLokalitet`, `finnObsAaOke`) er dekket av
  `tests/unit/tale.test.js`. `main.js` gir den `settLokalitet`, `registrer`, `lagre` og
  `oppdaterSkjema`, så den eier ikke `appState` selv.
- **`POST /api/tale-kommando`** — `{lyd: base64, mime, aktiviteter, lokaliteter}` → `{ok, hort,
  kommandoer, modell}`. Serveren tolker bare, den registrerer aldri noe. Kvote 60 kall per
  10 min per IP, og høyst `TALE_MAKS_PER_DOGN` (300) modellkall per døgn for hele serveren. Bare
  kall fra egne apper godtas (Origin mot `TALE_OPPRINNELSER`, iPhone-appen eller serverens egen adresse). Feil gir `{ok: false, error}`. Body-tak 5 MB, lyd maks 3 MB.
- **`src/tale.py`** — sender lyden rett til Gemini (`generateContent` med `inlineData`),
  med JSON-skjema (`responseSchema`) og eksempler i instruksen. Samme modellkjede som
  ask-ao (`GEMINI_TALEMODELLER`, standard `gemini-3.1-flash-lite,gemini-3.5-flash-lite`),
  neste modell prøves ved feil. Svarer modellen uten en eneste kommando, prøves
  reservemodellen én gang (`GEMINI_TALEMODELL_RESERVE`, standard `gemini-3.5-flash`, tom =
  av). Den billige modellen kan finne på en transkripsjon når den ikke tyder lyden — feltfunn
  09.12.2026: «gå til oslo s og legg til en bydue» kom tilbake som en undertekstfil om en
  video. Tidskoder («00:01.000 --> 00:04.000») fjernes fra `hort` før den vises (`rens_hort`).
  Det samme skjer når svaret har et artsnavn som ikke står i artslista (`ukjente_arter`):
  reserven får en merknad om hvilke navn som ikke finnes. Står navnet fortsatt ikke i lista,
  får klienten `forslag` (`artsforslag`, difflib) og viser «mente du …» — den gjetter aldri
  selv. Feltfunn 09.12.2026: «gråspov» gjentatte ganger, og hele resten av setningen gikk
  tapt fordi utføringen stoppet ved første feil. Nå stopper den bare ved lokasjonsfeil
  (`stopp: true`), der alt etterpå ville havnet på feil sted. En `enum` med alle 604
  artsnavn i `responseSchema` ble prøvd og avvist av Gemini (HTTP 400, «too much branching»).
  Bøyde artsnavn («gråspurver», «hettemåkene») rettes lokalt før kontrollen
  (`rett_boyning`, bare når en avskrelt endelse gir et eksakt navn i lista), så de koster
  ikke et reservekall. Reserven kjører med `thinkingConfig.thinkingLevel = 'low'`: med
  standard tenking brukte den ~1500 tenketokens og 10,9 s, med «low» 2,3 s og samme svar
  (målt 09.12.2026). Loggen viser hvorfor reserven ble brukt («tomt svar»/«ukjent art»).
  Hvert modellkall føres i AI-regnskapet. Dekket av `tests/test_tale.py`.
- **Aktivitetene** sendes fra klienten (tekstene i aktivitetsvalget), så Gemini svarer med
  ord som finnes i lista.
- **Personvern:** loggen får bare kommandotypene, modellene som ble brukt, lydens størrelse
  i KB og lengde i sekunder (fra Geminis lydtokens, målt til ~25 per sekund) — aldri hva som ble sagt.
  Lengden skiller et tomt eller avkuttet opptak fra en modell som hørte feil.

## Fallgruver vi gikk i

- **Gemini splittet «to gråmåke» i to art-elementer uten antall.** Rettet med eksempler
  i instruksen, setningen «én art er alltid ett element», og alle felt påkrevd i skjemaet.
- **Knappen rullet med siden på iPhone** (v1.75.3). `.card` har `backdrop-filter` i mørkt
  tema, og det gjør kortet til referanse for `position: fixed`. Knappen og boblen flyttes
  derfor til `<body>` ved oppstart. Test i mørkt tema og WebKit, ikke bare Chromium i lyst
  tema, der feilen ikke synes.
- **Plassering:** knappen står rett under topplinja når den er synlig (så den ikke dekker
  ⋯-menyen), og helt øverst til høyre når man har scrollet. `top` settes fra headerens
  `getBoundingClientRect()` ved scroll/resize, med `max(env(safe-area-inset-top) + 8px, …)`.

## Drift

- `GEMINI_API_KEY` i `.env` på serveren (prod og Pi-staging). Egen nøkkel i AI Studio-prosjektet
  `enkel-ao` (betalt) fra 2026-12-13, felles for prod og staging, så kostnaden vises per app.
  Ved bytte: `docker compose -f docker-compose.pi.yml up -d --no-build --force-recreate` (og
  tilsvarende med `docker-compose.staging.yml`), fordi en `restart` ikke leser `.env` på nytt. Uten den svarer endepunktet «Tale er ikke satt opp på denne serveren».
- Ikke offline: krever nett til både vår server og Gemini.
- **Egne private lokaliteter krever gyldig AO-innlogging.** Talen fornyer lista over dem før
  «nærmeste»/lokasjon på navn (`egnePrivateMangler()` i `tale.js`). Har brukeren innlogging
  lagret, men lista kan ikke hentes (typisk at AO avviser det lagrede passordet), legges
  `PRIVAT_ADVARSEL` til i resultatet. Uten den ble private lokaliteter stille filtrert bort som
  «andres private», og Hylkjesvingen 49 (3 m unna) tapte for Hylkjebukta (505 m), feltfunn 13.12.2026

## Ikke bygget ennå

- Fjerne/endre en registrering med tale («angre», «fjern siste»)
- Alder, kjønn og medobservatører

## «Nærmeste» avgjøres også uten modellen (13.12.2026)

«Gå til nærmeste» er den mest brukte lokasjonskommandoen, men modellen valgte av og til
et navn fra stedslista i stedet. `rett_naermeste()` i `src/tale.py` retter svaret etter
hvert modellkall: står «nærmeste» (også «nærmest», «nermeste») i lokasjonsnavnet, eller
i det som ble hørt sammen med et verb eller ord for sted («gå til nærmeste plass»), blir
lokasjonen `naermeste: true` uten navn. Mangler lokasjonskommandoen helt, legges den til
først — da trengs heller ikke reservemodellen. Er det sagt to lokasjoner, røres ingen.

