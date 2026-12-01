# Pattedyr (MVP, beta)

Rapportering av pattedyr (AOs artsgruppe 11) på en egen side, `/pattedyr.html`.
Lansert i v1.67.0.

## Hvorfor en egen side

Espen (aifiks) laget full pattedyrstøtte inne i hovedappen i PR #15: artsgruppeveksler,
egne aktivitetspills, filtrering av lokaliteter og deling av blandede sendinger. Den
var på 3800 linjer i 42 filer, og den grep inn i registrering og AO-sending. Pattedyr
brukes av få. Vi valgte derfor å ikke gjøre en allerede kompleks app mer kompleks,
men å lage en frakoblet MVP:

- **Egen side og egen JS** (`public/pattedyr.html`, `public/js/pattedyr.js`,
  `public/js/pattedyr-kart.js`). Hovedappen vet ikke at den finnes, bortsett fra
  inngangen (se under).
- **Egen liste** i localStorage (`pattedyr_obs_v1`). Fugl og pattedyr kan aldri
  havne i samme sending, så importen trenger ingen oppdeling per artsgruppe.
- **Egne ruter**: `GET /api/pattedyr/arter` og `POST /api/pattedyr/send`.
- **Ikke i service workeren** (`STATIC_ASSETS`) og ingen offline-støtte. Siden krever nett.
- **Delt med hovedappen**: innloggingen (`ao_tokens`), cachen med egne private
  lokaliteter (`ao_private_sites`) og `createAoSite()`, lest via `api.js` uten endringer.

Verdilistene (`public/data/pattedyr_lister.json`) og CSV-formatet er hentet fra Espens PR.

## Inngang

Et trykk på fuglelogoen oppe til venstre i hovedappen åpner pattedyrsiden. Der står en
pattedyrlogo på samme sted, og den fører tilbake. Bevisst diskret: ingen menylinje og
ingen knapp, fordi få bruker det.

## Regelen om lokaliteter

Pattedyr kan bare rapporteres på **egne** lokaliteter. AOs ordliste
(`/Home/Glossary`, sjekket 01.12.2026): «Allmenne lokaliteter kan alle brukere benytte
ved fuglerapportering», og de vises bare når man har skrevet et fuglenavn. Siden viser
derfor bare brukerens egne private lokaliteter, både i lista og i kartet. Serveren avviser
funn uten en numerisk lokalitets-ID.

### Kartet (fra 01.12.2026)

Første versjon viste lokalitetene rundt brukeren dårlig. Årsaken var at cachen med egne
private lokaliteter (`ao_private_sites`) kunne inneholde bare én: var den tom da man opprettet
en lokalitet, lagret `createAoSite()` i `api.js` en «fersk» liste med bare den nye. Det er
rettet i v1.67.1 for hele appen (hele lista hentes først, se `createAoSite()`).

Nå følger kartet mønsteret fra fuglekartet (`map.html`):

- **Fullskjerm**, åpnet med «🗺️ Kart» ved lokalitetsfeltet. Tilbake-knappen og Escape lukker.
- **Kartet viser bare brukerens egne lokaliteter.** Pattedyr rapporteres på egne lokaliteter;
  allmenne lokaliteter i AO gjelder bare fugl. Lista (`ao_private_sites`) hentes på nytt
  hver gang siden åpnes (`fetchAndCachePrivateSites()`), uansett om cachen ser fersk ut.
- To andre kilder ble prøvd og forkastet 01.12.2026: AO2 `/Map/GetSitesGeoJson` med
  `speciesGroupId=11` (slik AOs rapportkart gjør) svarte HTTP 200 med tom kropp for alle
  artsgrupper. Offentlige lokaliteter for andre artsgrupper (AO3 `ByBoundingBox` minus
  fuglebasen) ble fjernet igjen fordi det er usikkert om AO godtar pattedyr på dem.
- **Polygon og radius** som fuglekartet: polygon hvis lokaliteten har det, ellers en stiplet
  sirkel med nøyaktigheten (`formFor()` i `pattedyr-kart.js`). Lista over egne har bare
  nøyaktigheten, så polygonene hentes for egne lokaliteter i utsnittet fra zoom 12
  (`GET /api/pattedyr/former?north&south&east&west&ids=…`). Serveren slår dem opp i AO3
  `ByBoundingBox`, som har med også private lokaliteter, uten innlogging.
- Navn vises fra zoom 14. Trykk åpner en boble med «Velg denne», så et bomtrykk ikke velger.
- **«+»** setter en nål som kan dras, på GPS-posisjonen hvis den er i utsnittet. Panelet
  nederst tar navn og nøyaktighet (25–500 m, med sirkel i kartet).
- En nyopprettet lokalitet som ennå ikke er i cachen, huskes i
  `pattedyr_brukte_lokaliteter_v1` (maks 20), så den kan velges i lista med en gang.


## Hva som er med og ikke med

Med: art (AO-søk mot gruppe 11, ingen lokal artsliste), egen lokalitet og kart, dato/tid,
antall (tomt = ukjent), enhet, aktivitet, metode, kommentar, en lokal liste og sending
med publisering.

Ikke med: offline, bilder, medobservatører, prosjekt, fellestur, deling, sjeldenhetsvarsel,
redigering, nynorsk, AO3-reserve, alder og kjønn. Legges til bare hvis noen etterspør det.

`/api/pattedyr/send` slipper bare gjennom feltene siden har (`pattedyr_obs()` i
`src/pattedyr.py`). Da kan ikke et ekstra felt, som et bilde eller et prosjekt, trekke inn
deler av fugleflyten som aldri er prøvd med pattedyr.

## Pattedyr holdes ute av fugleappen

«Tidligere sendt» (`/api/ao-my-sightings`) søker med AOs artsgruppefelt satt til fugl
(`SpeciesGroup=8`, `src/ao_sightings.py`). Pattedyr man har sendt vises derfor ikke der.
Pattedyrsiden har ingen egen «tidligere sendt»; kvitteringen etter sending lenker til AO.

## Tilbakemelding ved sending

Kvitteringen står rett under sendeknappen og rulles fram (`sendeKvittering()` i
`pattedyr.js`). Den sier hvor mange og hvilke arter som ble publisert, om noe ble holdt
tilbake i AOs gjennomgangskø, og ved et uavklart svar at man skal sjekke AO før man
registrerer på nytt. Lista tømmes både ved suksess og ved uavklart svar, for å unngå dubletter.

## Backend

- `src/pattedyr.py`: `pattedyr_csv()` bygger fugle-CSV-en og flytter om på kolonnene.
  AOs pattedyrmal har ikke «Superlokalitet», men har «Enhet» etter Antall og «Metode»
  etter Aktivitet. Fuglekoden røres ikke.
- `post_with_curl(..., species_group_id='8')` og `handle_species_search(..., species_group='8')`
  har fått artsgruppe som valgfri parameter. Standard er fugl, og fuglekallene er identiske
  med før. `tests/test_pattedyr.py` vokter begge deler.

## Ikke verifisert mot AO

Selve sendingen (import + publisering med `SpeciesGroup=11`) er ikke prøvd mot AO ennå.
Den må testes med testkontoen `kjetil-test` etter reglene i CLAUDE.md: ett funn til køen,
verifiser, slett. Publisering bare etter at eieren har sagt ja. Usikre punkter:

- om AO godtar pattedyrimporten med de øvrige kallene uendret (CSRF-skjema, køtelling og
  publisering setter ikke `SpeciesGroup`)
- om artsnavnet slik `PickerSearch` gir det (små bokstaver, «elg») gjenkjennes ved import

## Cache-busting

Pattedyrsiden har sin egen teller (`?v=pN`) på `pattedyr.js` i `pattedyr.html` og på
importen av `pattedyr-kart.js`. Den økes ved hver endring i pattedyrfilene, uavhengig av
appens versjon. Da kan siden rettes uten en versjonsbump av hele appen, og Cloudflare
(`max-age=14400`) holder ikke fast på gammel JS.

## UX-gjennomgang (Codex, 01.12.2026)

Codex gjennomgikk siden og fant 15 punkter. Alle er rettet:

- **Usikker sending.** Et nettbrudd etter at forespørselen gikk ut gir «uavklart», ikke
  «ingenting er sendt». Funnene beholdes og merkes ⚠️, og bekreftelsen før neste sending
  advarer mot dubletter. Mens sendingen pågår er «Legg til» og sletting sperret, og bare
  funnene som var med i sendingen fjernes etterpå (`etterSending()`).
- **Meldinger der brukeren står.** Valideringsfeil vises ved feltet (`aria-invalid`, fokus),
  og kvitteringer ved knappen som utløste dem. Det finnes ingen meldingsboks øverst på siden.
- **Tidspunktet følger klokka** til brukeren endrer det selv, også etter at telefonen har
  ligget i lomma (`visibilitychange`).
- **Tydelige tilstander** i artssøket (skriv mer, søker, ingen treff, feil) og i
  lokalitetslista (henter, ingen ennå, kunne ikke hente + «Prøv igjen»), for GPS
  (nøyaktighet, feil + «Prøv GPS igjen») og for kart som ikke lastet.
- **Kartet** er sammenleggbart og åpent bare når ingen lokalitet er valgt. Det lages først
  når det åpnes. Et kartpunkt ryddes når en eksisterende lokalitet velges, og
  «Bruk GPS-posisjonen i stedet» fjerner det.
- **Treffflater** på 44 px: usynlig treffsirkel rundt lokalitetene i kartet, logolenkene
  (også i `index.html`, uten å endre layouten) og `summary`.
- **Tilgjengelighet og kontrast:** label på navnefeltet, Enter oppretter lokaliteten,
  statusmeldinger med `aria-live`, egne lenke-, kant- og varselfarger for lyst tema.
- **Ett dyr om gangen:** enhet, aktivitet og metode nullstilles etter hvert funn
  (lokaliteten blir stående), «Antall (tomt = ukjent)», og sletting kan angres i 10 sekunder.

Ikke rettet, men kjent: i nettverksmodus «Offline» serverer service workeren fugleappen
når man trykker på logoen, fordi pattedyrsiden bevisst ikke er cachet.

## E-postkontoer (AO3)

Noen brukere logger inn med e-post, og da avviser AO2-innloggingen (`/api/ao-login`) dem.
Hovedappen sender da via AO3. Pattedyrsiden gjør det samme (fra 01.12.2026, etter
feltmelding fra Espen):

- **Lokalitetene** hentes med `fetchAndCachePrivateSites()`, som selv går via AO3 for
  e-postkontoer. Før ble den bare kalt når AO2-innloggingen lyktes.
- **Sending:** mangler AO2-sesjonen og brukernavnet er en e-post, sender klienten e-post og
  passord til `/api/pattedyr/send`, som bruker `send_via_ao3(..., artsgruppe=11)`. Samme
  hastighetsgrense og én sending om gangen per konto som `/api/ao3-import`. AO3 krever antall
  på hvert funn; uten det sier siden fra før noe sendes.
- `ao3_import.py`: `send_via_ao3()` og `_prepare()` har fått `artsgruppe` (standard 8, fugl).
  For andre artsgrupper brukes `_verdilister_gruppe()` med enhet (`unitId`) og metode
  (`discoveryMethodId`), feltnavn fra Espens PR #15. Fugleveien bruker `_verdilister()` uendret.
- **Opprette lokalitet** krever fortsatt AO2. E-postkontoer får en forklaring.
- **Ikke verifisert mot AO3** med ekte sending. Må testes med testkontoen før bruk.
