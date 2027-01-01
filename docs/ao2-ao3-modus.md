# AO 2 eller AO 3

Fra v1.78.0 velger brukeren selv hvilken Artsobservasjoner appen skal bruke, under
**Profil → Artsobservasjoner-versjon** (sammenfoldet nederst på siden fra v1.84.1). AO 2 er standard og merket «anbefalt». Valget gjelder hele
appen. Mønsteret er hentet fra Feltlogg, som har det samme valget som radioknapper på
innloggingssiden.

Bakgrunn: Artsdatabanken skrev 07.12.2026 at AO 2 skal fases ut og gradvis erstattes av
AO 3, uten dato. Kartleggingen av hver AO2-avhengighet mot AO3s `/core/`-API ligger i
eierens notater (`ao3-overgang.md`). Denne modusen er grunnmuren: funksjoner flyttes over
til AO 3 én for én, og hver flytting fjerner en «ikke tilgjengelig»-melding.

## Slik virker valget

- Lagret i `localStorage` som `aoModus_v1`. AO 3 lagres som `'ao3'`, AO 2 som fravær av
  nøkkelen. Alt annet tolkes som AO 2. Kode: `public/js/ao-modus.js`.
- **Et bytte logger rett inn på den andre tjenesten.** Kontoen er den samme, så e-post, passord og
  prosjekt blir stående. AO2-tokens, egne lokaliteter, meldingscache og arbeidsliste-sesjonen
  fjernes (`SESJONSNOKLER` + `fjernOverforingssesjon()`). Med bare brukernavn ber AO 3 om e-posten.
- **AO3-modus krever e-post.** AO 3 godtar ikke brukeralias ved innlogging. Sjekkes både i
  klienten og på serveren (`ao3_requires_email`).
- `erValgtAo3()` er brukerens valg. `erAo3Modus()` er også sann når appen har gått over av seg
  selv (under). Radioknapper, kontomerke og det som slettes ved bytte, følger valget.
- Kontomerket i toppraden viser «Kari · AO3» i AO3-modus, så avviket synes uten å åpne Profil.
  Fornavnet hentes én gang per konto (`POST /api/ao-fornavn`, `src/ao_fornavn.py`) fra AO 2s profilside
  eller AO 3s `Users/Account/{user_account_id}`, og huskes bare på enheten (`ao_fornavn_v1`). Til det er
  hentet, vises inntil to tegn av brukernavnet, aldri krøllalfa. Målt med testkontoen 26.12.2026.

## Automatisk overgang når AO 2 er borte

Brukeren skal ikke måtte forstå forskjellen. Ingen dato er kjent, så appen går bare etter hva som
faktisk svarer.

1. `GET /api/ao-status` sier `varig: true` når AO 2 har vært nede i to sjekker på rad, 10 sekunder
   til 10 minutter fra hverandre. Ett tregt svar flytter ingen. `borte: true` betyr 404/410,
   omdirigering til et annet nettsted, eller AO 3 på den gamle adressen.
2. `ao-status.js` lagrer det i `ao2Nede_v1` (gyldig i 30 minutter). `erAo3Modus()` er da sann for
   dem som er logget inn med **e-post**. Passord, tokens og innstillinger røres ikke, så veien
   tilbake er like stille når AO 2 svarer igjen.
3. Serveren bruker `kjent_nede()` for å slippe tidsavbrudd mot AO 2 når svaret er kjent.

| Innlogging | Beskjed øverst i appen |
|---|---|
| E-post | Appen bruker den nye Artsobservasjoner nå. Alt som virker, virker som før |
| Bare brukernavn, AO 2 nede | Funnene ligger trygt. Legg inn e-posten, eller vent |
| Bare brukernavn, AO 2 oppe | Oppfordring om e-post på forsiden. Lukkes den, kommer den igjen etter 14 dager |

**Sending.** Stopper AO2-innloggingen før importen er startet, har AO 2 aldri fått funnene, og en
e-postbruker sendes rett til AO 3 uten ekstra knapp. I alle andre tilfeller velger brukeren selv:
når importen var startet, eller når ett av funnene er uavklart fra før (`ao_uavklarte_funn_v1`).
Et uavklart funn kan ligge i det andre systemet, så automatikk der ville gitt dubletter.

## Hva skjer i AO3-modus

Gjelder både valgt og automatisk AO3-modus. Uten e-postinnlogging er bare det som er merket «åpent»
tilgjengelig når AO 2 er borte.

| Funksjon | AO3-modus |
|---|---|
| Innlogging | `/api/ao-login` med `mode: 'ao3'` går bare til AO 3. AO 2 spørres aldri |
| Sende funn | Rett til `/api/ao3-import` (`src/ao3_import.py`), uten AO2-innlogging først |
| Funn AO3-veien ikke tar direkte | «Kopier og åpne AO3» (manuell import). Gjelder medobservatører uten AO-alias og ikke spontan |
| Andrehåndsopplysning | Sendes direkte uten rapportøren som observatør, se «Mangler AO3-vei» |
| «Interessant» | Finnes ikke i AO 3. Funnet sendes uten, og brukeren får vite hvilke arter det gjelder (`merkeUtelatt`) |
| Skjult til dato | Sendes direkte. Utkastet publiseres aldri før AO 3 bekrefter datoen |
| Egne private lokaliteter | Hentes fra AO 3 (`/api/ao-private-sites` POST) |
| Artssøk | Åpent. Fugl søkes lokalt i appen. Serversøket (også pattedyr) går til AO3s `TaxonName/Search` når AO 2 feiler |
| Kart og lokalitetssøk | Åpent. Offentlige lokaliteter kommer fra AO3s `ByBoundingBox` og lokal database. Med bare brukernavn beholdes egne lokaliteter fra siste henting |
| Pattedyr | Sendes via AO 3, som for e-postkontoer fra før |
| Opprette lokalitet | Virker, også på kartet og pattedyrsiden. Se under |
| Sjeldenhetsvarsel | Virker. `POST /api/ao-rarity`, se under |
| Køteller | Virker. Lenker til de upubliserte funnene på AO 3 |
| Tidligere sendt: liste | Hentes fra AO 3 (`src/ao3_sightings.py`), se under |
| Tidligere sendt: redigering, sletting, bilde etterpå | Virker, også for en hel gruppe (`src/ao3_endre.py`), se under |
| Fjerne seg selv som medobservatør | Vises ikke. AO 3 har ikke noe kall for det |
| Prosjekter | Virker. Knytningen kontrolleres på utkastet før publisering |
| Arts-tall og artsliste | Hentes fra AO 3 (`src/ao3_konto.py`), se under |
| Meldinger | Antall uleste, de nyeste samtalene med siste innlegg, og de nyeste varslene. Svar skrives på AO 3 |
| Meldingsvakt (push) | Virker, med egen AO3-innlogging (`src/ao_meldingsvakt.py`), se under |
| Overføring av arbeidslista | Virker. Eieren bekreftes hos AO 3 (under). En innhentet liste sendes med `arbeidslisteEier`, og serveren stopper med `ao3_feil_eier` før noe er opprettet hvis kontoen er en annen |
| Medobservatører | Søket går til AO 3. Funnet sendes direkte når personen har alias (valgt fra søket). Et navn uten alias gjettes aldri, og går til manuell import |
| Bilde ved sending | Lastes opp på utkastet før publisering, med lisensen fra brukerens AO-profil. Et bilde som feiler, stopper ikke funnet |

Den sentrale sperren er i `public/js/api.js`: `loggInnMedLagretLegitimasjon()` svarer
`false` uten nettverkskall, og `ensureAoTokens()` henter bare egne lokaliteter via AO 3 og
svarer `false`. Funksjonene som krever AO2-tokens, blir dermed stille i stedet for å logge
inn på AO 2 i bakgrunnen.

## Samme konto i AO 2 og AO 3

Arbeidslista er låst til `ao:<EditUser.User.Id>` fra AO2s profilside. AO3s `user_id` er det samme
tallet. Målt 25.12.2026, bare lesende: testkontoen, og ID-en til én annen konto. `user_account_id`
og prefikset i `logintoken` er andre tall. `hent_ao3_konto()` krever i tillegg at
`GET /core/Users/Account/{user_account_id}` oppgir samme `userId`.

## Mangler AO3-vei

| Funksjon | Status |
|---|---|
| «Interessant» | AO 3 har ikke feltet. API-et ignorerer det, og importen avviser kolonnen |
| Andrehånds | API-et har ikke merket. Et funn sendt som andrehånds via AO 2 står hos AO 3 med `observers: []` og rapportøren bare som rapportør (lest 1.1.2027), så appen sender `observerIds` uten rapportøren. Utkastet publiseres ikke hvis AO 3 setter rapportøren inn. Målt 1.1.2027 med et utkast på testkontoen: API-et godtar en tom liste og setter ikke inn rapportøren. Publisering av et slikt funn er ikke prøvd |
| Ikke spontan | Bare i AO3s import (`POST /core/ImportSightings`), ikke i API-et. Importen finner lokaliteten på navn, ikke ID, så den brukes ikke automatisk |
| Fjerne seg selv fra andres funn | Ikke funnet i AO3s nettside |

## Endre, slette og legge bilde på et sendt funn

`mode: 'ao3'` i de samme endepunktene som AO 2 bruker, med samme svarform. Målt 26.12.2026 på upubliserte
utkast på testkontoen, alle slettet:

- **`PUT Sightings/{id}/` erstatter hele funnet.** Felt som mangler i forespørselen, tømmes: merknader, prosjekt
  og kjønn forsvant i målingen. `ao3_endre.py` bygger derfor forespørselen av funnet slik det står, stopper hvis
  et felt mangler i svaret, og sammenligner alt etterpå. `determinationMethodId` må være et tall, ikke `null`.
- **PUT fjerner «ikke spontan».** Kontrollert i AO 2. AO 3 viser verken det merket eller «interessant», så appen
  kan ikke se om de er satt. Dialogene sier fra om at de kan forsvinne.
- Funnet leses på nytt etterpå. Har endringen gjort et publisert funn upublisert, publiseres det igjen med én gang.
- Å lese et funn krever ikke innlogging. En død økt merkes derfor først når noe skrives (401/403), og da er
  kallet avvist. Det er trygt å logge inn og prøve én gang til. Andre feil gjentas aldri.
- `DELETE` gir 204, og neste lesing 404. Først da sier appen at funnet er slettet.
- Bilde: antallet telles før og etter. Medobservatører kan også legge til bilde.

**Prøvd på et publisert funn** 26.12.2026 (testkontoen, ett funn med bilde og prosjekt, slettet straks): sending,
endring, nytt bilde og sletting. PUT avpubliserte funnet, og appen publiserte det igjen. Bilde og prosjekt ble
stående. **Ikke prøvd publisert:** medobservatør og skjult til dato, bare på utkast.

## Push om nye meldinger

En vakt som slås på i AO3-modus, logger inn på AO 3 én gang og lagrer bare øktas cookier (`__Host-bff*`).
AO 3 oppga 30 dager som levetid (`bff:session_expires_in`). Om økta forlenges ved bruk, er ikke målt. Når den er
ute, settes vakten på pause med ett varsel. `UnreadCount` gir bare antallet og markerer ingenting som lest.

En AO2-vakt som ikke har fått svar på to døgn, settes på pause på samme måte. Ellers ville varslene sluttet i
det stille den dagen AO 2 skrus av.

## Sjeldenhet, prosjekt, køteller og ny lokalitet i AO 3

`src/ao3_konto.py`. Målt 26.12.2026 med testkontoen og ett upublisert utkast, som er slettet:

- **Sjeldenhet:** `POST ValidationRules/ValidateSighting` krever innlogging (403 uten) og svarte på
  0,1–0,2 sekunder. Den tar koordinater, ikke lokalitets-ID, så serveren slår opp `Sites/{id}` først.
  Svaret er meldinger med `warningLevel`. Bare `Warning` vises, som med AO 2. `Interesting` («sparsom»)
  og `Information` («funn skjermes») gjør ikke.
- **Prosjekt:** samme ID-er som i AO 2. `Projects?reporting=true` gir alle man kan rapportere til (155),
  `onlyUserProjects=true` bare egne. Søket filtreres hos oss.
- **Køteller:** `totalCount` fra `Sightings/ByUser/Unpublished`.
- **Ny lokalitet:** AO 3 har ikke noe eget kall. En ny lokalitet følger med et funn, som `newSiteInfo` med
  `siteId: 0`, og blir privat. Den **blir stående når utkastet slettes**, så `opprett_lokalitet_ao3()` lager et
  utkast (gråspurv) og sletter det med en gang. Utkastet publiseres aldri. AO 3 kan ikke slette lokaliteter
  (405), så et uavklart svar prøves ikke på nytt. Brukeren blir bedt om å se etter lokaliteten først.

**Økta gjenbrukes i 10 minutter.** Innloggingen tar rundt 2 sekunder, og sjeldenhetsvarselet spør for hver art.
Serveren holder derfor AO3-cookiene i minnet, med en HMAC av e-post og passord som nøkkel. Passordet lagres
ikke, og en omstart tømmer alt. Et avvist passord huskes i 2 minutter, så det ikke prøves på nytt for hver art.

## Medobservatører og bilder i AO 3

Målt 26.12.2026 med tre upubliserte utkast på testkontoen, alle slettet (404 etterpå, tom kø):

- `GET Users/ByUserAlias?userAlias=` gir én bruker, uavhengig av store og små bokstaver. Ukjent alias gir
  400. `GET Users/Search?searchRequest=` søker på navn, ikke alias, og gir høyst 15 treff. Begge er åpne.
  `id` er samme tall som `user_id` i innloggingen.
- `POST MediaFiles/UploadImages?sightingId=` (multipart: `sightingId`, `MediaFiles[0].File`,
  `MediaFiles[0].ImageLicense`) gir 200. `GET MediaFiles/BySightingId/{id}` bekrefter bildet. AO3s egne
  grenser er 10 bilder, 15 MB per bilde og 30 MB samlet.
- Appens egen kode (`send_via_ao3`) er kjørt mot ekte AO 3 fram til publiseringen, som var sperret i testen.

- Et utkast med en annen konto som medobservatør fikk begge observatørene, og testkontoen som rapportør.

Ikke prøvd mot AO 3: selve publiseringen, altså at bilde og medobservatør følger med når funnet publiseres.

## Arts-tall og meldinger fra AO 3

`mode: 'ao3'` med e-post og passord i `/api/ao-my-species-stats`, `/api/ao-my-species-list` og
meldingsendepunktene. Klienten legger det på med `aoInnlogging()`. Målt 26.12.2026:

- `TopList` ligger under `/statistics/`, **ikke** `/core/` (404 der). `SpeciesList` med `userId`,
  `speciesGroupId=8` og valgfri `year` er åpen. `totalCount` er arts-tallet, og hele lista (339 arter)
  kom i ett kall på 0,6 sekunder. `PageSize` over 1000 gir 400.
- `startDate` er norsk kalenderdag uten tidssone, og mangler for enkelte arter.
- `GET /core/Inbox/UnreadCount` krever innlogging og markerer ingenting som lest.
- `Inbox/Conversations` gir nyeste først, og `Conversations/{id}` innleggene. AO 3 har et eget kall for å
  markere som lest, så vi regner med at en samtale vi viser, forblir ulest der. Ikke målt med en ulest samtale.
- `Inbox/Notifications` gir bare et typenummer, ikke tekst. Setningene står i `_VARSELTEKST`. AO 3s egen side
  teller uleste på nytt etter dette kallet, så det regnes som at varslene blir lest.

## «Tidligere sendt» fra AO 3

`POST /api/ao-my-sightings` med `{mode: 'ao3', username, password, days}` gir samme svarformat
som AO2-veien, pluss tre nye felt: `via: 'ao3'`, `degradert` (AO 3 svarte ikke: «vet ikke», ikke
«ingen funn») og `utenDetaljer` (antall funn uten antall og aktivitet). Passordet følger kallet
fordi AO3-modus ikke har tokens hos klienten. Det lagres ikke på serveren. Egen kvote per IP.

De to tjenestene viser de samme funnene, uansett hvilken de ble sendt med (målt 26.12.2026: 126 av 126
over 14 dager). AO 2 sorterer på registrering, så `ao_sightings.py` sorterer på dato og tid selv.

Verifisert mot ekte AO 3 med testkontoen 25.12.2026, bare lesende kall:

- `POST /core/SightingSearch/SearchAsList` med `myReports` og `myObservations` gir unionen: alt
  brukeren har rapportert eller er med på.
- `lastNumberOfDays` må alltid være med. Et søk uten tidsrom svarte ikke innen 20 sekunder.
  60 dager tok 5–6 sekunder første gang.
- Datoen er norsk midnatt som UTC (`2026-11-17T23:00:00Z` er 18. november).
- Søket gir ikke antall, aktivitet eller kommentar. De hentes fra `GET /core/Sightings/{id}`
  (0,1–0,2 s per funn): de 200 nyeste, fire om gangen, i høyst 12 sekunder. Resten vises
  uten antall, og siden sier fra.
- `site.id` og `taxon.id` er de samme som i AO 2. `reporter.id` sammenlignes med `user_id` fra
  innloggingen for å skille egne funn fra dem man er med på.
- AO 3 gir bare en tallkode for valideringsstatus, så AOs merknad (⚠️) vises ikke.

Er AO2-modus valgt, men innloggingen gikk via AO3-reserven (e-post, ingen AO2-tokens), hentes
lista også fra AO 3, med oppfordring om å logge inn på nytt for å bruke AO 2 igjen.
Det samme skjer når AO 2 svarer med `feilet` eller `needsLogin` på selve lista. `feilet` betyr
«vet ikke». Før så en AO2-feil ut som «ingen funn».

## AO2-modus

Alt går til AO 2 så lenge den svarer. Se `docs/ao3-reserve.md` for sendinger som stopper underveis.

## Tester

- `tests/test_ao_import.py::test_ao_login_ao3_modus_spor_aldri_ao2`: AO 2 kalles aldri,
  alias og innhentet arbeidsliste avvises.
- `tests/test_ao2_borte.py`, `tests/test_ao_status.py` og
  `tests/e2e_playwright/tests/ao2-borte.spec.ts`: AO 2 helt borte, uten kall til AO.
- `tests/unit/send-innhentet-ao3.test.js`: eieren følger med, og feil konto lar lista stå urørt.
- `tests/test_ao3_sightings.py` og «AO 3» i `tests/e2e_playwright/tests/sendt.spec.ts`: «Tidligere sendt».
- `tests/test_ao3_endre.py`: endring, sletting og bilde på sendte funn.
- `tests/unit/ao-modus.test.js`: standardverdi, lagring, og at api.js ikke spør AO 2.
- `tests/unit/direct-send-stream.test.js`: sending i AO3-modus går rett til `/api/ao3-import`.
