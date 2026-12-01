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

Første versjon viste bare cachen med egne private lokaliteter (`ao_private_sites`). Det holdt
ikke: brukeren visste om mange lokaliteter rundt seg som ikke dukket opp. Cachen kan dessuten
inneholde bare én lokalitet hvis den var tom da man opprettet en (`createAoSite()` i `api.js`
skriver da en «fersk» cache med bare den nye). Hovedappens fuglekart har samme svakhet.

Nå følger kartet mønsteret fra fuglekartet (`map.html`):

- **Fullskjerm**, åpnet med «🗺️ Kart» ved lokalitetsfeltet. Tilbake-knappen og Escape lukker.
- **Lokalitetene hentes fra AO for kartutsnittet** når man panorerer
  (`GET /api/pattedyr/lokaliteter?north&south&east&west`, auth i `X-AO-*`-headers).
  Serveren spør `/Map/GetSitesGeoJson` med `speciesGroupId=11`, samme kall som AOs eget
  rapportkart gjør for pattedyr. Svaret er derfor det AO godtar for pattedyr: egne
  lokaliteter og andres offentlige for andre artsgrupper, ikke allmenne fuglelokaliteter.
  Egne fra cachen flettes inn. Under zoom 12 hentes ingenting, og et utsnitt større enn
  0,5 grader avvises på serveren.
- Navn vises fra zoom 14. Trykk åpner en boble med «Velg denne», så et bomtrykk ikke velger.
  Egne er gule med ★, andre grønne.
- **«+»** setter en nål som kan dras, på GPS-posisjonen hvis den er i utsnittet. Panelet
  nederst tar navn og nøyaktighet (25–500 m, med sirkel i kartet).
- Lokaliteter valgt i kartet som ikke er egne, huskes i `pattedyr_brukte_lokaliteter_v1`
  (maks 20), så de kan velges igjen i lista uten kartet.

Feltnavnene i `GetSitesGeoJson`-svaret er ikke dokumentert av AO. `les_geojson_lokaliteter()`
prøver flere navn og logger egenskapene én gang (`[PATTEDYR] GetSitesGeoJson-egenskaper`).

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
