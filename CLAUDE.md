# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

A Norwegian bird observation web app with species autocomplete and location services. Lightweight Python HTTP server serving static frontend + API proxies to external services (Artsobservasjoner.no, OpenStreetMap Nominatim).

**Core Tech:** Python 3.12 + `http.server.ThreadingHTTPServer`, vanilla HTML/CSS/JS frontend (ES6 modules), Docker, optional Supabase logging.

## Commands

### Local Development
```bash
python3 server.py          # Start server on port 3000
# or: npm run dev
```

### Running Tests
```bash
# Python unit tests
python3 -m pytest --maxfail=3

# JS unit tests (vitest, fra repo-roten — IKKE fra tests/e2e_playwright/)
npm test                   # tests/unit/*.test.js, jsdom-miljø, se vitest.config.js

# E2E tests (Playwright)
cd tests/e2e_playwright
npm test                   # Against live server at localhost:3000
npm run test:mock          # With mock server
npm run test:with-mock     # Start mock + run tests
```
**NB:** `npm test` betyr ulike ting avhengig av hvor den kjøres fra — repo-roten (vitest) vs.
`tests/e2e_playwright/` (Playwright). Ved frontend-endringer, kjør alle tre testtypene.

### Docker & Deploy
```bash
make build                 # Build Docker image
make run                   # Run container on port 3000
docker-compose up --build  # Run with mock Nominatim (safe for load testing)

# Deploy to Fly.io
./update-app.sh staging    # Deploy to staging
./update-app.sh production # Deploy to production — tester kjøres automatisk!

# Deploy to Raspberry Pi (primær produksjon)
./update-ao-pi.sh          # Rsync + docker-compose up --build på Pi

# Deploy til Pi-staging (egen mappe, database, lokalitetskopi og port)
./deploy-staging-pi.sh     # Kjører pytest+npm test (vitest) selv, deretter https://aos.efugl.no
./deploy-staging-pi.sh --uten-test  # Samme uten testene (raske runder på staging)
```

### Lokalitetsbasen
Bygges og vaskes av et eget, privat repo (`../enkel-ao-data`). Appen virker uten basen, men henter da
lokaliteter direkte fra AO. Skjemaet eies av `src/location_db.py` her, og det andre repoet leser det derfra.

### Artsdata (kjøres ved behov, ikke per bruker)
```bash
# Ferske registreringstall (antallFunn) fra AO — 3 kall. Kadens: månedlig/før release
python3 tools/sync_species.py
python3 tools/sync_species.py --dry-run        # vis hva som ville endret seg

# Gruppe-takson (familier, ordener, «ub. …») — ~31 kall med 1 sek pause
python3 tools/sync_species_groups.py --dry-run
python3 tools/sync_species_groups.py

# Engelske artsnavn (`nameEng`) fra IOC-lista. Kjør på nytt etter gruppe-synken
python3 tools/enrich_english.py "Multiling IOC 15.2.xlsx"
```
Begge skriver `public/data/norske_arter.json`, som følger med i docker-imaget og
precaches av service workeren. Data som er like for ALLE brukere hentes her én gang,
ikke ett AO-kall per bruker per tastetrykk.

**Gruppe-takson** er merket `erGruppe: true` og `gruppeType: 'ubestemt' | 'familie'`,
og har bevisst **ikke** `antallFunn`: de skal ligge nederst, ikke konkurrere med artene
i sorteringen. `tests/test_offline_species_data.py` vokter begge delene — artskravene
(ettordslatin, antallFunn) gjelder kun radene uten `erGruppe`.
Se `docs/artssok-rangering.md`.

**Engelske artsnavn** brukes bare til visning og søk i engelsk modus; AO får alltid det norske navnet.
Se `docs/engelske-artsnavn.md`.

### Load Testing
```bash
python3 tools/load_test.py --mode gentle --requests 100 --concurrency 10
# Modes: static, mixed, gentle, ramp, soak, spike, smoke
```

## Architecture

### Request Routing (server.py)
The `Handler` class routes requests:
- `/` → `public/index.html`
- `/api/species?search=X` → proxies to artsobservasjoner.no (HTML scraping + JSON extraction)
- `/api/reverse?lat=X&lon=Y` → proxies to Nominatim for reverse geocoding
- `/api/tale-kommando` (POST) → talekommandoer (v1.75.x, beta til 21.12.2026): `{lyd: base64, mime, aktiviteter, lokaliteter}`
  → `{ok, hort, kommandoer}`. Lyden går rett til Gemini (`src/tale.py`) med artslista i instruksen
  og JSON-skjema. Serveren tolker bare — `public/js/tale.js` slår opp lokalitet/art og registrerer.
  Krever `GEMINI_API_KEY`, kvote 60/10 min per IP og `TALE_MAKS_PER_DOGN` modellkall per døgn for hele
  serveren. Godtar bare kall fra egne apper (`_tale_fra_appen`). Logger bare kommandotyper, aldri hva som ble sagt.
  Se `docs/talekommandoer.md`
- `/api/app-status` (GET) → `{minVersjon, oppdaterUrl}`, versjonssperren for iPhone-appen
  (`../enkel-ao-ios`). **Appen kaller `/api/v1/x`** (skallet skriver om, serveren behandler det
  som `/api/x` via `_uten_api_versjon`), PWA-en `/api/x`; `app-status` er uten versjon.
  Appen sender `X-App` på alle API-kall, og `src/app_versjon.py` fører
  versjonene i `appversjon` (`tools/app-versjoner.sh`). **API-et er en kontrakt for appversjoner
  som ligger ute:** les `ios-kontrakt.md` før du endrer eller fjerner noe, og hold
  `tests/test_ios_kontrakt.py` grønn uten å rette testen
- `/api/ao-status` (GET) → `{nede, status, varig, borte}` for det gule «AO er nede»-banneret (`src/ao_status.py`,
  `public/js/ao-status.js`). Mellomlagret for hele serveren: 60 s oppe, 15 s nede. Se `docs/ao-nede-banner.md`
  - Ved `varig` går e-postinnloggede over til AO 3 av seg selv (`erAo3Modus()`), aldri for funn som er
    uavklart fra før. Se `docs/ao2-ao3-modus.md`
- `/api/stedsnavn?lat=X&lon=Y` → navneforslag til ny lokalitet fra Kartverkets stedsnavn (v1.72.1),
  vist som knapper under navnefeltet i ➕-dialogen og ved nål på kartet (`public/js/stedsnavn.js`).
  Fyller aldri feltet uten trykk. Administrative navn, gatenavn og tunneler filtreres bort.
  Kartverket-feil → `{navn: []}`/200. Offline ikke bygget ennå. Se `docs/stedsnavn-forslag.md`
- `/api/ao-sites?lat=X&lon=Y&size=M` → fetches nearby observation locations from Artsobservasjoner
  - **Backend returnerer både private og offentlige** (maxSites=1000)
  - **Frontend (map.js)**: Kun offentlige vises på kart (sparer CPU/minne, brukeren vet hvor egne er)
  - **Kommune/fylke**: `municipalityName`/`countyName` fra AO normaliseres til `municipality`/`county`
    og vises som undertekst i dropdown (skiller lokaliteter med samme navn)
  - **Frontend (location.js)**: Både offentlige og private i dropdown, maks 20. Sortering: 🏷️ superlokasjoner → offentlige → 👤 egne private (isMine) → andres private
  - **Vern av basen:** høyst 300 km² per kall (`_MAKS_AREAL_KM2`, ellers 400) og 300 kall/10 min per IP (429).
    `kilde=egne` teller ikke i kvoten
- `/api/ao-autocomplete?term=X[&lat=Y&lon=Z]` → tekstsøk på lokaliteter, 600 kall/10 min per IP
  - Søker lokal DB først (ingen innlogging nødvendig), deretter AO hvis innlogget
  - Med lat/lon: sorterer etter avstand, returnerer `_distance` i meters
  - Returnerer `isSuper`, `isPrivate`, `subvalue` (kommune, fylke) per resultat
  - `lat`/`lon` når lokaliteten finnes i lokal DB, også for AO-treff (v1.79.0, kartsøket)
- `/api/ao-rarity?taxonId=X&siteId=Y&date=YYYY-MM-DD` → sjeldenhetsvarsel: proxyer AOs egne
  `/SubmitSighting/GetSite` (henter Areas-ID-er for lokaliteten) + `/SubmitSighting/ValidateTaxonAndArea`
  (sanntidsvurdering art×areas×dato) — samme validering AOs eget skjema kjører FØR publisering
  - Uinnlogget bruker eller AO-feil → stille tomt `{}`/200, aldri 500 (jf. ekstern-API-konvensjonen)
  - Areas-ID-er cachet i `location_db.py` med 30 dagers TTL (`get_cached_areas`/`set_areas`) —
    administrative grenseendringer er sjeldne. Cacher kun lokaliteter som allerede finnes i DB-en
    fra før (unngår å forurense navnesøket med en fantom-rad for en helt ny AO-lokalitet)
  - Frontend (`rarity.js`) viser kun boks ved `Warning` — `Information` alene holdes tilbake i v1.
    Virker ikke med offline-artslista (mangler AOs `taxonId` helt)
  - Full analyse: `docs/sjeldenhetsvarsel.md`
- `/api/ao-login` (POST) → logger inn på AO med brukernavn/passord, returnerer `loginToken` + `authCookie`
- `/api/ao-refresh` (POST) → fornyer sesjonen fra `loginToken` (+ valgfri `userId`) via
  `_full_relogin`, så den deler gjenbruks-cachen med resten av appen. Gir
  `refreshedAuthCookie`/`refreshedLoginToken`, ellers `error`. Brukt av `ao-direct.html`.
  Se `docs/ao-token-autentisering.md` (korreksjon 8)
- **«Ny her?»** (`#ny-ao-bruker` på `profil.html`) vises når enheten ikke har lagret AO-innlogging.
  Alle registreringslenker skal gå til `https://login.artsobservasjoner.no/account/register`
  i ny fane — ikke det gamle `/UserAccount`. Vokter: `tests/unit/registreringslenker.test.js`.
  Se `docs/ny-ao-bruker.md`
- `/api/ao-create-site` (POST) → oppretter en privat AO-lokalitet fra `{name, lat, lon, accuracy}`
  (`src/ao_create_site.py`), kalt fra `createAoSite()` i `api.js`. Se `docs/opprett-lokasjon.md`
- `/api/ao-areas?search=X` (GET) → proxy for AOs åpne områdesøk (politiske grenser), brukt av
  `ao-direct.html`. Under 2 tegn eller feil → `[]`
- `/api/ao-search-observers` (POST) → proxy for AOs `/User/FindUsersByName` (AO3s `Users/Search` med `mode: 'ao3'`, medobservatørsøk,
  `ao-observer-autocomplete.js`). Minst 3 tegn, per-IP-kvote (100/10 min). Gir `alias` per treff:
  AO-aliaset er unikt, visningsnavnet er det ikke
- `/api/ao-import` (POST) → direkte publisering av observasjoner til AO (CSV-import + publish). Enkelt JSON-svar.
  - **Scoped publisering** (v1.53.32): lå det funn i AOs gjennomgangskø FØR importen, publiseres
    kun vår egen batch (`POST /PublishSighting/Publish` med `SightingsToPublishIds` utfylt med
    `TemporarySightingId`-er), ikke hele køen. Var køen bekreftet tom (teller = `0`), brukes
    `PublishAll` som før — det vanlige tilfellet, uendret oppførsel
  - Radene gjenfinnes via en unik markør (`#imp-xxxx`) lagt i privat kommentar. Markøren settes
    KUN når scoped faktisk trengs (eller ved bilde, som bruker samme mekanisme) — flertallet av
    sendinger får aldri en markør
  - **Fail-safe-retning:** svarer kø-telleren `None` (nettverksfeil), antas køen IKKE tom. Å gjette
    «tom» ville falt tilbake til buggen. Kun en BEKREFTET `0` slår av scoped publisering
  - Umatchede observasjoner publiseres IKKE (returneres som `notPublished`) — tryggere enn å gjette
    ID og risikere å dra med andres ventende funn
  - Full kartlegging av AOs feltformat, fallgruver og det som gjenstår å feltverifisere:
    `docs/ao-publish-selective-capture.md`
  - Ved 502/503/504 før første importkall kan appen bruke AO3 eller tilby manuell AO3-import.
    Se [AO3 som reserve](docs/ao3-reserve.md) for innlogging, feilhåndtering og verifisering.
- `/api/ao3-import` (POST) → direkte AO3-reserve med `{username, password, observations}`;
  krever e-postadresse som brukernavn. `src/ao3_import.py` verifiserer utkastene, publiserer
  bare ID-ene fra sendingen og kontrollerer kvitteringen. Per-IP-kvote og én aktiv sending
  per konto; uavklart sending gir `ao3_unconfirmed`. Se `docs/ao3-reserve.md`
- `/api/ao-my-sightings` (POST) → brukerens EGNE publiserte funn hos AO, nyeste først
  - `src/ao_sightings.py`: henter AOs søkeskjema, overstyrer kun søkekriteriene, poster
    tilbake, og leser resultatet som JSON fra `/ViewSighting/BindSightingsGrid`
  - Gir `sightingId`, art, antall, aktivitet, dato/tid, lokalitet, `hasImage`,
    `validationStatus`, `triggeredRules` og dyplenke `/Sighting/<id>` per funn
  - **Dette er synken mellom enheter**: lista bor hos AO, så mobilen i felt og PC-en
    hjemme ser det samme uten noe eget synk-lag. Dekker også funn registrert utenom appen
  - `MyObservedSightings=true` gir ALT brukeren er med på, også funn andre har rapportert
    med henne som observatør. Det er riktig her: AO tillater bildeopplasting på dem
    (verifisert — opplastingsskjemaet rendres og `EditableImagesForSightingId` svarer),
    men IKKE redigering (AO skjuler selv «Endre» for andre enn rapportøren). Skillet
    bæres av `isReporter` per rad, og frontend viser «Endre» kun der den er sann
  - **AOs søkeskjema er brukerens SISTE søk**, ikke et blankt skjema. Søkte hun på én
    art eller «bare funn med advarsel» på artsobservasjoner.no, arvet round-trip-posten
    det filteret og lista viste en håndfull funn der hun hadde hundre (feltfunnet
    01.11.2026). `_nullstill_arvede_kriterier()` setter alle snevrende kriterier til
    AOs egne standardverdier først — kun for felt som ALLEREDE finnes i skjemaet, og
    nøklet på siste navnesegment siden AO bruker flere prefikser for samme kriterium
  - **Cookies må settes på httpx-KLIENTEN**, ikke per request: søket svarer 302, og httpx
    bygger Cookie-headeren på nytt fra klientens jar ved redirect. Per-request-cookies gir
    en uinnlogget resultatside uten `TotalPageCount` → permanent tom liste
  - Overstyringen av søkefelt er fail-closed (`_override` kaster ved ukjent feltnavn) —
    ellers ville en AO-endring gitt feil filtrerte funn helt uten feilmelding
  - **Bare fugl** (v1.67.0): søket setter AOs artsgruppefelt (`SpeciesGroup=8`), så pattedyr
    sendt fra `/pattedyr.html` ikke dukker opp i «Tidligere sendt». `fetch_raw_row` filtrerer ikke
  - Svarer `{sightings, total, truncated}`. Uinnlogget eller AO-feil → tom liste, 200
  - **AO 3**: `{mode: 'ao3', username, password, days}` henter samme liste fra AO 3 (`src/ao3_sightings.py`),
    med `via`, `degradert` og `utenDetaljer` i tillegg. Endring, sletting og bilde tar også
    `mode: 'ao3'` (`src/ao3_endre.py`): PUT erstatter hele funnet, så alt må sendes tilbake. Se `docs/ao2-ao3-modus.md`
  - Full kartlegging: `docs/ao-mine-funn-api.md`. Oversikt over hele funksjonen,
    inkludert hva som gikk galt underveis: `docs/bilder-i-etterkant.md`
- `/api/ao-upload-image` (POST) → legg et bilde på et funn som ALLEREDE er publisert
  - «Berik hjemmefra»: funnet ble rapportert fra mobilen i felt, bildet kommer fra kamera
    flere timer senere. Egen flyt fra bildene som følger selve sendingen, som må skje mens
    funnet ligger i gjennomgangskøen
  - CSRF hentes fra `/Sighting/<id>` der skjemaet faktisk står — gjennomgangskøen kan være
    tom for en bruker uten ventende funn
  - Bildelista (`/Media/EditableImagesForSightingId/`) telles FØR og ETTER: uendret antall
    = AO tok ikke imot. Opplastingsresponsen alene er ikke til å stole på (kommer av og til
    som HTML, se `upload_image`). Stopper også på AOs grense på 10 bilder per funn
  - Svarer 200 med `{ok, imageId}` eller `{ok: false, error}`. Unntaket er en body over
    `MAX_UPLOAD_BODY_BYTES`: 413 med samme `{ok: false, error}`, se «POST-bodyens størrelse» under
  - **Redigering av antall er IKKE bygget** (status 25.10.2026). `/Edit/<id>` gir et
    GET-skjema, men de redigerbare verdiene (`Quantity`, `StartDate`, `Activity`) rendres
    av JavaScript og finnes ikke i rå HTML — en serverside-parse ville tømt dem på et
    publisert funn. Måling, risiko og rekkefølgen for å gjøre det trygt står i
    `docs/ao-mine-funn-api.md` punkt 3b. **Mål alltid fra ren tilstand**: `/Edit/<id>`
    svarer med et kort 6-felts skjema hvis funnet allerede ligger i gjennomgangskøen
- **Redigering av sendte funn** («Tidligere sendt», enkeltfunn og ✏️ for en hel gruppe)
  - `/api/ao-sighting-details` (POST) → rent lesende, åpner ALDRI AOs skjema. Svarer
    `{ok, funn, coobservers}` — `coobservers` er observatørene uten rapportøren
  - `/api/ao-sighting-save` (POST) → åpne+lagre+publiser i ÉTT kall (`ao_edit.rediger_atomisk()`):
    å åpne skjemaet gjør funnet upublisert hos AO, så det skal aldri skje mens en bruker venter.
    Krever rapportørrolle og tom gjennomgangskø. Medobservatører sendes som
    `endringer.coobservers = {mode, aliases}`; serveren slår opp AO-ID-ene selv, klienten
    kan aldri sende ID-er. `bekreftet` er `true`/`false`/`null` (vet ikke)
  - `/api/ao-delete-sighting` (POST) → slett eget funn (`src/ao_delete.py`), `verified` kun når
    funnsiden etterpå gir AOs 404. `/api/ao-remove-me` (POST) → fjern deg selv som
    medobservatør på andres funn (`src/ao_coobserver.py`). `/api/ao-coobserver-setup` (POST)
    → leser observatørene og AOs observatørfelt uten å åpne funnet, før massehandlingen vises
  - Massehandlinger sender `expectedGroup: {date, siteId}` — mutasjonen avbrytes hvis funnet
    er flyttet siden utvalget ble gjort
  - Detaljer: `docs/ao-rediger-api.md` (avsnitt 6), `docs/sendt-kompakt-design.md`,
    `docs/ao-mine-funn-api.md`
- `/api/ao-queue-count` (POST) → hvor mange funn som allerede ligger til gjennomgang
  («Kontroller funn») hos AO. Rent opplysende: brukes av `oppdaterAoKoHint()` i
  `export-operations.js` til å varsle FØR sending om at køen ikke er tom, slik at scoped
  publisering ikke er usynlig
  - Svarer `{'count': N}`, eller `{'count': null}` hvis AO ikke kunne spørres. **`null`
    betyr «vet ikke», IKKE «tom»** — frontend viser da ingenting, og cacher heller ikke
    svaret (ellers ville en forbigående AO-feil skjult et reelt kø-innhold i 2 minutter)
  - Påvirker ikke sendingen: `post_with_curl` teller køen på nytt når den faktisk kjører
- `/api/ao-my-species-stats` (POST) → brukerens egne arts-tall hos AO (kun Fugler denne
  runden, se `src/ao_species_stats.py`) — antall arter totalt og i inneværende år. Vist på
  `/artsobservasjoner.html`, nådd fra ⋯-menyen i toppen (v1.62.0)
  - Mekanismen er AOs egen lille AJAX-JSON-API (`GET /User/MyPages` for CSRF-token →
    `POST /Lists/ShortOverview`), verifisert 20.11.2026 ved å lese nettverkstrafikken i en
    ekte, innlogget nettleser — IKKE søkeskjema-rundturen `species_sync.py` bruker (den er
    dessuten uinnlogget og henter derfor hele Norges tall, ikke brukerens egne)
  - Svarer `{'fuglerTotalt': N, 'fuglerIAr': N}`, eller begge `None` ved feil/uinnlogget/
    uforståelig AO-svar. En tallverdi på 0 betyr et reelt «null funn i perioden», ikke
    «ukjent» — `_finn_fugler_antall()` skiller disse, se `src/ao_species_stats.py`
  - Samme side (`/artsobservasjoner.html`) viser også meldinger (flyttet dit fra
    `profil.html`, se `docs/ao-meldinger.md`) og en liste over brukerens egne private
    lokaliteter (fra `getCachedPrivateSites()`/`ensureAoPrivateSites()` i `api.js` —
    ingen nye AO-kall). `#ao-mail-link`-ikonet i header peker nå dit, ikke til `profil.html`
- `/api/ao-my-species-list` (POST) → brukerens fuglearter hos AO, alle år eller ett år (`aar`),
  for `/arter.html` (`hent_mine_arter` i `src/ao_species_stats.py`). `{arter: null}` = vet ikke
- **AO-meldinger** (`docs/ao-meldinger.md`), alle POST med `loginToken`/`authCookie`, aldri 500:
  - `/api/ao-messages` → `{nyeMeldinger, nyeVarsler}`, samme tall AOs sideskall viser. Trygt i bakgrunnen
  - `/api/ao-messages-preview` (innboks: emne/avsender/dato), `/api/ao-conversation-latest`
    (siste innlegg i én tråd, `samtaleId` må være et positivt heltall — serveren bygger URL-en
    selv, SSRF) og `/api/ao-notifications-preview` (driftsmeldinger) → KUN ved eksplisitt
    brukerhandling: de er ekte sidevisninger hos AO, og driftsmelding-siden markerer varslene lest
- `/api/ao-projects` (POST) → AO-prosjekter for prosjektvelgeren (`src/ao_projects.py`),
  `{loginToken, authCookie, search}` → `{projects: [{id, name, mine}], needsLogin}`. Tomt søk gir
  brukerens egne. AO svarer 200 + tom liste for utløpt sesjon, så `/Project` sjekkes når egne
  er tomme. Funn med `obs.project` importeres som én gruppe per prosjekt (`ProjectToAdd` gjelder
  hele importen, ingen CSV-kolonne) før én felles publisering. Prosjektet huskes til neste funn
  (`aoProject_v1`, `public/js/project-picker.js`). Full beskrivelse: `docs/ao-prosjekt.md`
- `/api/ao-import-stream` (POST) → som `ao-import`, men **streamer fremdrift via SSE** (`text/event-stream`)
  - Fase-events: `importing {remaining, total}` → `publishing {total}` → `done {count}` / `error`
  - Fremdriften polles fra AOs egne endepunkter (se `docs/ao-import-fremdrift.md`):
    - `POST /ImportSighting/NumberOfSightingsImporting` (body `null`) → `{"Count":N}`, teller ned til 0 = ferdig parset
    - `POST /ReviewSighting/NumberOfSightingsSubmitted` (body `null`) → `{"Count":N}` i review-kø
  - Erstatter tidligere blind `sleep(3)` i `src/ao_import_httpx.py` med reell polling
- **Bildetellere** (`stats_store.BILDE_VED_SENDING` / `BILDE_ETTERPA`) — logges
  SERVERSIDE ved faktisk vellykket opplasting til AO, ikke fra frontend. Da telles
  opplastinger, ikke knappetrykk som kanskje feilet
  - Gjenbruker `exports`-tabellen, som i praksis er en generell hendelseslogg.
    `stats_store.KJENTE_HENDELSER` er hvitelista `/api/log-export` validerer mot
  - `_tell_bilder_ved_sending()` i server.py trekker fra `imagesFailed` — et bilde
    AO ikke tok imot skal ikke se ut som ett som kom fram
  - Skilt i to fordi det er to ulike vaner: legge bildet på med én gang, eller komme
    hjem med kamera og gjøre det etterpå. Vises som egen rad på `/stats`
- `/api/push-public-key` (GET), `/api/push-subscribe` / `/api/push-unsubscribe` (POST) → web push,
  foreløpig KUN nyheter og KUN sendt for hånd (`python3 -m src.push_varsel send … --send` i
  containeren, tørrkjøring uten `--send`). Brukeren velger varseltyper på `/varsler.html`, appen ber
  aldri om tillatelse selv. VAPID-nøkler auto-genereres i `/data` (`src/push_varsel.py`), endepunkt
  kun mot kjente push-tjenester (SSRF). Ny varseltype = `KJENTE_EMNER` + `VARSELTYPER` i
  `public/js/push-varsel.js`. Full beskrivelse: `docs/push-varsler.md`
- `/api/ao-meldingsvakt-paa` / `/api/ao-meldingsvakt-av` / `/api/ao-meldingsvakt-status` (POST) → push ved nye AO-meldinger per enhet
  (`endpoint`), beta (`src/ao_meldingsvakt.py`). Påslag krever brukernavn+passord: vakten får en
  egen innlogging, passordet lagres ikke. Avslått uten `AO_MELDINGSVAKT=1`. Se `docs/push-varsler.md`
- `/api/medobs-load` / `/api/medobs-save` (POST) → backup av medobservatør-lista
  hos AO-brukernavnet (fra `localStorage.ao_username`), slik at en reinstallering
  av appen ikke mister lista brukeren har bygget opp
  - `src/medobs_store.py`: egen SQLite-tabell i samme `stats.db`. Rekkefølgen i lista
    ER prioriteringen (som `activityPills_v1`) — ingen egen sorteringskolonne
  - **Bevisst IKKE den store server-synken** skissert i
    `docs/server-lagring-innstillinger-plan.md` (ingen sesjonsverifisering, ingen
    multi-enhet-konfliktløsning) — kun nøklet på et selvvalgt brukernavn. localStorage
    er fortsatt sannheten under normal bruk; serveren leses KUN tilbake når
    `medobs_list_v1` er tom (fersk installasjon) og et AO-brukernavn finnes
  - Lagring er debounced og svelger nettverksfeil stille fra klienten — en mislykket
    backup skal aldri blokkere eller synes i UI-et
  - **Tre separate steder leser/skriver samme `medobs_list_v1`-nøkkel**, et
    pre-eksisterende forhold denne featuren måtte forholde seg til, ikke noe den
    innførte: `public/js/storage.js` sin `loadMedobs()`/`saveMedobs()` (ES-modul,
    brukt av den faktiske «👥 Medobservatører»-knappen/modalen i `index.html` OG av
    `coobserver-picker.js` i felt-registreringen), og den helt separate
    inline-implementasjonen i `public/medobs.html`. **`medobs.html` er et
    foreldreløst HTML-dokument** — ingenting i appen lenker til det lenger — men
    fikk likevel egen dra/piltast-sortering + serversynk da featuren først ble
    bygget (v1.63.0), FØR vi oppdaget at brukeren faktisk åpner modalen i
    `index.html`, der sorteringen manglet (rettet i v1.63.1). Server-synken i
    `storage.js` dekker uansett begge de reelle inngangene; `medobs.html` sin kopi
    er ufarlig, ubrukt duplisert kode — rør den gjerne, men den trengs ikke
- `/api/pattedyr/arter` (GET), `/api/pattedyr/former` (GET, polygon/radius for egne lokaliteter
  fra AO3 ByBoundingBox) og `/api/pattedyr/send` (POST) → pattedyr-MVP-en på `/pattedyr.html`
  (v1.67.0). Bevisst frakoblet hovedappen: egen side, egen liste (`pattedyr_obs_v1`), ikke i SW,
  ingen offline. Inngang: trykk på fuglelogoen oppe til venstre. Kun egne private lokaliteter
  (AO tillater allmenne lokaliteter bare for fugl). Hovedappens kode har kun fått artsgruppe som
  valgfri parameter med `'8'` som standard. Se `docs/pattedyr-mvp.md`
- `/api/logview` (POST) → logs page views to Supabase
- `/api/feedback` (POST) → tar imot brukertilbakemelding (feil/ønske/annet) uten innlogging
  - Lagrer i `src/feedback_store.py` (SQLite), genererer saksnummer `AO-XXXXX`
  - Spam-vern: honeypot-felt (`website`), per-IP throttling (5/10 min), lengdegrenser
  - Sender eier-varsel via `src/email_notify.py` i bakgrunnstråd (best effort, `Reply-To` = melder)
- `/api/feedback-status` (POST, key-protected) → oppdaterer status på en sak (ny/under_arbeid/løst/avvist)
- `/s/<hemmelighet>/tilbakemeldinger` → admin-visning av tilbakemeldinger (statusfilter + statusendring)
- `/api/share` (POST) → lager delbar lenke av valgte observasjoner, returnerer `{slug, url, deleteKey, expiresTs}`
  - Lagres i `src/share_store.py` (SQLite, samme `stats.db`). Slug: 12 tegn fra entydig alfabet
  - **Personvern:** hvitelisting av felt — koordinater lagres aldri, `hideUntil`-obser slippes ikke gjennom
  - Levetid 14 dager (`SHARE_TTL_DAYS`). Utløp uten cron: `DELETE WHERE expires_ts < now` ved hver skriving
  - Spam-vern: egen per-IP-kvote (10/10 min), maks 200 obs og ~100 KB tekst per deling
  - **Bilder:** valgfritt `photo`-felt per observasjon, kun `image/jpeg` godtas. Client-side
    trinnvis nedskalering (800px/q0.55 → 640/0.4 → 480/0.32 → 400/0.28) sikter mot ~50 KB
    («nok for en rask oppdatering til venner») — `MAX_PHOTO_BYTES` (220 KB/bilde) er kun en
    server-side bakstopper. Eget budsjett atskilt fra tekstbudsjettet: `MAX_TOTAL_PHOTO_BYTES`
    (2,5 MB/deling), `MAX_PHOTOS_PER_SHARE` (20). Et for stort/ugyldig bilde droppes stille —
    feller aldri hele delingen, men `photosDropped` i API-svaret gir klienten beskjed om det
    skjedde (vises som `⚠️`-varsel)
- `/api/share-update` (POST) → oppdaterer innholdet i en eksisterende deling (samme slug/URL),
  krever `slug` + `deleteKey`. `expires_ts` endres bevisst ikke — forlenger ikke levetiden
- `/api/share-delete` (POST) → trekker tilbake en deling; krever `slug` + `deleteKey`
- `/api/arbeidsliste-overforing` → privat arbeidslistekopi for samme AO-konto på flere enheter.
  `POST /innlogging` under denne stien verifiserer eier fra `EditUser.User.Id` på AOs egen
  profilside og utsteder en lokal 24-timers sesjon. Tokenprefikset fra AO varierer ved innlogging.
  Metadata, `/innhold`, lagring, `/slett` og `/logg-ut` bruker `Authorization: Bearer` og lokal
  SQLite i `DB_PATH`. Alle svar har `no-store`, og API-et tillater bare samme
  opprinnelse og iPhone-appens `capacitor://localhost`.
  Kopien utløper etter sju døgn og ryddes i bakgrunnen. Sett `ARBEIDSLISTE_OVERFORING=0` for å
  deaktivere tilgang. `/status` viser om funksjonen er aktiv.
- `/d/<slug>` → offentlig delingsside. Ukjent og utløpt slug gir **samme** 404-side (ingen enumerering)
- `/mine-delinger.html` → frittstående side som lister brukerens delinger fra `myShares_v1`
  (localStorage, kun lokalt — ikke et serverendepunkt), med oppdater- og trekk tilbake-knapp per rad
- `/api/fellestur` (POST) → oppretter en ny fellestur (delt, skrivbar loggbok for en gruppe i felt),
  returnerer `{kode, expiresTs}`. 5-sifret kode (`_KODE_LENGTH`/`_KODE_ALPHABET` i `fellestur_store.py`)
- `/api/fellestur?kode=X` (GET) → henter turnavn, medobservatører og alle oppføringer (polling)
- `/api/fellestur-bli-med` (POST) → bli med via `{kode}` (5 siffer), returnerer `{ok, ...tur}`.
  Ukjent eller ubekreftet ekstern tur gir 409 til brukeren uttrykkelig sender
  `godtaUbekreftet: true`; en ukjent kode oppretter da en lokal ekstern tur. Per-IP-kvote
- `/api/fellestur-oppdater` (POST) → endrer turnavn/medobservatører/`avsluttetAv` — alle med koden kan gjøre dette.
  `avsluttetAv` er et rent varselflagg (ikke en lås) satt når noen henter loggen inn i sin egen
  lokale liste og forlater — se `docs/fellestur-avslutning-og-innsending.md`
- `/api/fellestur-sync` (POST) → klienten sender en diff (`upserts`+`deletes`) mot sist bekreftede
  server-tilstand, får hele turen tilbake. Se `src/fellestur_store.py` for synk-modellen
- `/api/fellestur-peer/<kode>/events` (POST) → **kryss-app-føderasjon**: mottar en batch events fra
  en peer-server (f.eks. Feltlogg) som følger samme delte kode. Se `src/fellestur_peer.py` og
  `docs/ANALYSIS_FELLESTUR_FODERASJON.md` for full kontrakt og designvalg
- `/s/<hemmelighet>` → statistikk. Hemmeligheten genereres automatisk første gang og
  lagres i docker-volumet (`src/adminsti.py`), så den overlever rebuild. Den skal aldri
  skrives inn for hånd — lokale driftsverktøy kan lese fila og bygge ferdige lenker
  - Feil hemmelighet gir **404**, ikke en innloggingsside: en 403 ville bekreftet at det
    finnes noe der, og det er hele poenget med en hemmelig adresse
  - Dette er ikke autentisering, og er ikke ment å være det. Den som har lenka, er inne.
    En hemmelig sti er heller ikke sterkere enn en hemmelig nøkkel i en query-streng —
    begge havner i logger. Gevinsten er at det ikke finnes noen standardverdi å gjette
- `/health` → health check endpoint
- **POST-bodyens størrelse** håndheves i `do_POST` på `Content-Length` før noe leses
  (`_MAX_BODY_PER_PATH`, 1 MB som standard). Uten tak leste hvert endepunkt hele lengden
  rett inn i minnet: 300 MB mot `/api/feedback` tok prosessen fra 60 til 646 MB. Nye
  endepunkter som tar imot bilder eller mye data, må inn i tabellen med en grense satt
  etter det største en ekte klient sender. Over grensen: 413 med `{ok: false, error}`

### Backend Modules (src/)
- `api_handlers.py` — External API calls (species search, geocoding, AO sites, autocomplete)
  - `get_ao_rarity()`/`fetch_site_areas()`/`check_taxon_rarity()` — sjeldenhetsvarsel-orkestrering
    (se `/api/ao-rarity` og `docs/sjeldenhetsvarsel.md`). `_oslo_midnight_utc_iso()` konverterer
    dato til AOs forventede format (norsk lokal midnatt som UTC-ISO), verifisert mot ekte AO-respons
- `html_templates.py` — HTML generation for stats- og feedback-admin-sider
- `supabase_log.py` — Optional Supabase analytics logging
- `feedback_store.py` — SQLite-lagring av tilbakemeldinger (samme `stats.db` via `DB_PATH`)
  - Schema: `case_no, type, message, email, app_version, user_agent, device_type, os, browser, ip, status, ts`
  - Saksnummer `AO-XXXXX` fra entydig alfabet (uten 0/O/1/I/L); `create_feedback`, `list_feedback`, `set_status`, `count_by_status`
- `email_notify.py` — Eier-varsel ved ny tilbakemelding. Provider auto-detekteres, ren no-op hvis ukonfigurert
  - Prioritet: SMTP (`SMTP_HOST`+`SMTP_USER`+`SMTP_PASS` via smtplib/STARTTLS) → Resend → SMTP2GO HTTP
  - `Reply-To` settes til melderens epost → «Svar» går rett til brukeren. 1 retry ved forbigående feil
  - SMTP-tilgang og verifisert avsender konfigureres med miljøvariablene under
- `share_store.py` — SQLite-lagring av delte observasjonslister (samme `stats.db`)
  - Schema: `slug, payload, display_name, delete_key, created_ts, expires_ts, views`
  - `sanitize_observations()` hviteliste-filtrerer felt — nye obs-felt lekker ikke ut ved uhell
  - `create_share()`/`get_share()`/`update_share()`/`delete_share()`. `update_share()` overskriver
    `payload`/`display_name`/`email` på samme rad, urørt `expires_ts`
  - Bevisst **ikke** Redis: SQLite gir persistens, backup og «utløpt»-melding gratis. Se `docs/deling-av-observasjoner-plan.md`
- `fellestur_store.py` — SQLite-lagring av fellesturer (samme `stats.db`). Delt kladdebok — alle
  med koden kan legge til, rette og slette. 5-sifret kode. Full observasjonsmodell gjenbrukes
  (samme felt som arbeidslista), koordinater aldri lagret (`sanitize_observasjon()`). `apply_sync()`
  tar en valgfri `on_event(type, obs_id, obs)`-callback — brukt av `fellestur_peer.py` til å bygge
  utgående federasjons-events uten å forurense det vanlige klient-svaret
  - `avsluttet_av`/`avsluttet_ts` på selve turen (migrert inn via `ALTER TABLE`, v1.53.9) — satt av
    `update_fellestur(..., avsluttet_av=...)` når noen trykker «Send inn listen og avslutt fellestur»
    på `fellestur.html`. Rent varsel til resten av gruppa (hindrer dobbeltsending til AO), håndhever
    IKKE noen skrivesperre — `apply_sync()` bryr seg aldri om feltet. Se
    `docs/fellestur-avslutning-og-innsending.md` for hele resonnementet, inkl. hvorfor vi bevisst
    IKKE innførte en ekte lås eller direkte AO-sending fra fellestur-siden
- `fellestur_peer.py` — Kryss-app-føderasjon for Fellestur (v1: Feltlogg). Tynn oversettelsesbro,
  IKKE en egen datamodell — peer-events anvendes på samme `fellestur_obs`-tabell via
  `fellestur_store.apply_sync()`. Se `docs/ANALYSIS_FELLESTUR_FODERASJON.md` for full analyse
  - Eget inbound-secret på `FELLESTUR_PEER_SECRET_PATH` (default `/data/fellestur_peer_secret.txt`,
    docker-volum — IKKE i repo-mappen, overlever ikke en rebuild ellers), generert automatisk
    første gang, `hmac.compare_digest` mot innkommende `Authorization: Bearer`
  - Providere (den andre partens URL + DERES hemmelighet vi skal sende) i
    `FELLESTUR_PEER_PROVIDERS_PATH` (default `/data/fellestur_peer_providers.json`). Manglende fil
    = ingen peers = funksjonen er et rent no-op
  - `count`-events fra en peer anvendes som delta (`max(1, lokal+delta)`); utgående fra oss er
    alltid `add`/`update`/`delete` (aldri en ekte delta) — akseptert forenkling, se analysen
  - **Automatisk forwarding av ALLE fellesturer i v1** (ingen opt-in), bevisst besluttet av
    produkteier. Avgjørelsen sitter i `skal_forwardes(tur)` — endre KUN den funksjonen om dette
    skal bli betinget senere
  - Idempotens på mottatte peer-event-ider i egen tabell `fellestur_peer_seen`, ryddet etter 7 dager
- `location_db.py` — SQLite-cache for AO-lokasjoner (delt mellom containere via Docker-volum)
  - Aktiveres med `LOCATION_DB_PATH` env-var
  - Schema: `ao_id, name, lat, lon, is_private, is_super, parent_id, municipality, county, source`
  - `search_by_name(query, limit, lat, lon)` — tekstsøk, sorterer etter avstand hvis lat/lon gitt
  - `search_nearby(lat, lon, radius_m)` — geo-søk (haversine, radius i meter)
  - `upsert_locations(sites, source)` — idempotent insert/update
  - **Super-deteksjon**: AO ByBoundingBox returnerer `parentSiteId=null` i sanntid. Super-status utledes i merge-steget fra lokal DB sin `parent_id` — hvis en lokal site peker på en foreldreside som finnes i AO-resultatet, markeres forelderen `isSuper=True`.
  - **Viktig**: `is_private` i lokal DB kan være utdatert (site endret til privat etter import). Bbox-størrelse (`_compute_bbox`) dekker nå full `size_m`-radius slik at AO-APIet returnerer korrekt `isPrivate` for sites i ytterkanten.
  - `get_cached_areas(site_id)`/`set_areas(site_id, areas_str)` — cache for AOs Areas-ID-er
    (fylke/kommune) per lokalitet, 30 dagers TTL. `set_areas()` oppdaterer kun eksisterende rad —
    en helt ny AO-lokalitet (ikke i lokal DB fra før) hoppes stille over. Brukt av sjeldenhetsvarselet

### Frontend Modules (public/js/)
Pure ES6 modules with no framework:
- `api.js` — API communication with 1-hour species cache
  - `createAoSite()` legger den nye lokasjonen rett inn i `ao_private_sites`-cachen (localStorage,
    24t TTL) fra opprettelsessvaret — IKKE via refetch fra AO (unngår en read-after-write-avhengighet
    mot AOs API). Uten dette var nyopprettede private lokasjoner usynlige i «Velg lokasjon» i opptil
    et døgn, siden cachen ellers kun fornyes ved innlogging eller når den tilfeldigvis er tom (v1.53.0).
    Var cachen tom eller utløpt FØR opprettingen, hentes hele lista først (v1.67.1). Ellers ble en
    «fersk» liste med bare den nye lagret, og brukeren så én av sine lokaliteter i et døgn. Feiler
    hentingen, lagres lista med `ufullstendig: true`, som `hasFreshPrivateSitesCache()` aldri
    regner som fersk
  - `hasFreshPrivateSitesCache()` (v1.53.20) — brukes av `ensureAoTokens()` (og av `main.js` ved
    sideinnlasting) i stedet for `getCachedPrivateSites().length === 0` for å avgjøre om
    `fetchAndCachePrivateSites()` trengs. `.length === 0` klarte ikke å skille «aldri hentet» fra
    «hentet, brukeren har faktisk null private lokasjoner» — for sistnevnte var betingelsen sann
    FOR ALLTID, og ga et ekte, ekstra nettverkskall til `/api/ao-private-sites` ved HVER eneste
    `ensureAoTokens()`-kall (altså hver panorering på kartet). Oppdaget i felt som «kartets
    lokaliteter tar 2-4 sekunder å laste selv med cache», mens selve bbox-cachen (se `map.js`
    under) i praksis svarte på 2 ms — flaskehalsen lå i denne, urelaterte, allerede eksisterende
    koden. Se `docs/kart-viewport-radius-og-cache.md`
- `location.js` — Geolocation and AO sites integration
  - `mergeAoSitesWithPrivateCache(sites, referencePosition, searchRadiusMeters)` — slår sammen
    bbox-sites med brukerens private-cache (isMine-merking + nærmeste utenfor-bbox) og filtrerer
    andres private etter innstilling. Delt av `setAoSiteSuggestions()` (dropdown) og `map.js` sin
    panorer-og-oppdater (v1.53.15) — én kilde til isMine-/privat-logikk i stedet for to kopier
  - `openMapPage(userPosition, sites, sizeMeters)` lagrer valgt søkeradius i `mapData` (localStorage)
    slik at `map.js` kan bruke den som GULV når den henter nye lokaliteter ved panorering (v1.53.15;
    fra v1.53.19 er selve radiusen viewport-avhengig og kan bli større enn dette, se `map.js` under)
  - `initLocation(elements, onPositionUpdate, aoSizeMeters)` sitt `onPositionUpdate(position, sites, radiusUsed)`
    tar nå et TREDJE argument (v1.53.16) — radiusen FAKTISK brukt i akkurat dette GPS+AO-forsøket, ikke
    en senere lest live-verdi. Kritisk for `main.js` sin `handlePositionUpdate()`, som cacher forrige
    bbox-resultat sammen med radiusen det ble hentet med (se der for hele fallback-mekanismen)
- `rarity.js` — Sjeldenhetsvarsel: debounced, race-sikker sjekk mot `/api/ao-rarity` når både art og
  lokasjon er valgt (både felt- og etterregistrering). Se `/api/ao-rarity` over og `docs/sjeldenhetsvarsel.md`
- `celebrate.js` — `celebrateRareFind(speciesName)`: fyrverkeri (konfetti + stort banner + kort
  Web Audio-klang, ingen lydfil) over hele skjermen når en registrert observasjon har en aktiv
  sjeldenhetsvarsel-boks. Trigges fra `observation-commit.js` rett der `obs.rarityWarning` fanges
  (v1.53.1). Bevisst stort — skjer sjelden, i motsetning til den vanlige registrerings-toasten
  - Kalt i try/catch fra kalleren — en kosmetisk feil her skal aldri kunne ta med seg lagringen
    av selve observasjonen
  - Registreringsbekreftelsen med «Angre» vises også ved sjeldent funn, over
    feiringsbanneret. Feiringen starter først etter vellykket lokal lagring
  - Respekterer `prefers-reduced-motion` (banner uten bevegelse, ingen konfetti)
- `observations.js` — Main observation form logic
  - Gruppeoverskriften i ③ har tre knapper: ↩ (tilbake til besøket), 🔒 (lås besøk), ✏️ (rediger gruppe)
  - **✏️ «Rediger gruppe»** (`gruppe-redigering.js`, erstattet 🕐): lokalitet, aktivitet og fra/til-tid
    for hele besøket. Åpnes av `main.js` via `CustomEvent('obs:rediger-gruppe')`. Sendte obser
    (`sentTs`) endres ikke; aktiv plass/↩ følger med; 🗺️ går via kartet med utkast i
    `sessionStorage` som alltid ryddes ved innlasting. Se `docs/besok-og-tilbake-til-besok.md`
  - **↩ = «gå tilbake til akkurat dette besøket»**, ikke bare «bytt lokalitet». Modulen eier ikke
    `appState` og sender `CustomEvent('obs:bruk-lokalitet', {detail:{placeName, placeId, visitKey,
    visitLocked}})` på `document`. Lytteren i `main.js` setter `currentPlaceName`/`currentPlaceId`
    **og `etterregVisitKey`**, kollapser ① og fokuserer art-feltet
  - Så lenge `etterregVisitKey` er satt, hopper `observation-commit.js` over
    `resolveVisitIdForNewObservation`: obsen får det besøkets `visitId`, besøkets **tidsspenn**
    (`getVisitTimeSpan()` → `timestamp`=fra, `tilKlokkeslett`=til) og besøkets `visitLocked`.
    Man vet at arten ble sett i løpet av besøket, ikke nøyaktig når. Uten arvet lås ville et låst
    besøk stille låse seg opp igjen (gruppa regnes som låst bare når *alle* obsene i den er det)
  - **Fremtids-valideringen kjører etter overstyringen**, ikke før: det er tidene som faktisk lagres
    som skal valideres. Sto skjemaets klokke frem i tid i etterregistreringsmodus, ble ↩-registreringen
    ellers avvist for en tid som aldri kom til å bli brukt
  - `etterregVisitKey` nullstilles av `avsluttEtterregistrering()` fra alle andre måter å sette plass
    på (GPS-dropdown, autocomplete, kartvalg, manuell skriving) og fra `expandLocation()` —
    «Bytt lokasjon» er den synlige veien tilbake til «nå»-registrering
  - Merket `#loc-pinned-visit` i den festede lokasjonslinja viser tidsspennet man får («↩ 17:09–17:18»,
    «🔒 ↩ 17:09» for låst besøk / ett tidspunkt). Tida skal aldri settes i det skjulte
  - **Full beskrivelse:** `docs/besok-og-tilbake-til-besok.md` (begrepet besøk, tidsregelen,
    fallgruver, testdekning)
- `observation-commit.js` — Observation validation and activity pills rendering
  - Aktivitetspills er registreringsknapper med ett trykk. Bekreftelsen har «Angre»
    i 2500 ms: fjerner akkurat funnet, aldri en annen liste eller en rad under sending.
    Urørt utkast gjenopprettes med alder/kjønn og ekstra felt; neste påbegynte utkast
    overskrives ikke. `ui.js` deler toast-timere på DOM-elementet mellom modulinstanser
  - Fanger en synlig sjeldenhetsvarsel-boks (`dom.rarityWarning`) ved registrering inn i
    `obs.rarityWarning = {header, body}` — vist som ⚠️-merke i lista (`observations.js`)
  - `edit-modal.js` nullstiller `obs.rarityWarning` hvis art/lokasjon/dato endres ved redigering
    — det gamle AO-svaret er ellers ikke lenger til å stole på
  - **Antall og aktivitet kan begge stå tomt** (v1.60.22): antall bak en sticky avkrysning
    styrt av innstillingsbryteren «Tillat ukjent antall» (`form-state.js` gater
    aktivitet/✓-knappen på den i stedet for på et utfylt antall-felt); aktivitet har et
    alltid tilgjengelig «Ikke oppgitt»-valg (`value=""`), ALDRI kjørt gjennom
    `activityBokmalName()`. Full beskrivelse: `docs/ukjent-antall-og-uoppgitt-aktivitet.md`
- `storage.js` — Browser localStorage management (includes activity pills config)
  - `saveObservations()` returnerer `true`/`false` for om `localStorage.setItem()` faktisk
    lyktes (full kvote, f.eks. store bilder på iOS Safari, kaster ellers i stillhet).
    `lastSaveError` (live-binding export) har teknisk feilbeskrivelse til varsling.
    **Viktig:** alle sider som lagrer observasjoner må importere `saveObservations` herfra —
    en lokal, egendefinert kopi med samme navn i `edit.html` forårsaket en kritisk regresjon
    (v1.43.8→v1.43.9) der returverdien alltid var `undefined`
  - **Sendt-logg** (`sent_observations_v1`): `appendSentBatch()` / `loadSentBatches()`
  - Publiserte obser stemples med `sentTs` i arbeidslista → «✓ sendt»-merke og dublett-vern
    før neste sending. `sentTs` strippes ved «Kopier til lista» fra `sendt.html`
  - Kvittering for det som er publisert, 7 dager / maks 200 obs (`SENT_MAX_DAYS`, `SENT_MAX_OBS`)
  - Skrives i `handleDirectSend` **før** «tøm lista»-spørsmålet — ellers er kvitteringen borte
  - Opprydding skjer ved lesing og skriving; ingen cron
- `ui.js` — UI state and rendering
- `share.js` — Deling av funn: forhåndsvisning, lenke-generering, oppdatering og tilbaketrekking
  - «Dagens funn» = **nyeste observasjonsdato i lista**, ikke kalenderdagen (viktig for etterregistrering)
  - Lagrer visningsnavn i `shareDisplayName_v1` og egne delinger i `myShares_v1`
    (`{slug, deleteKey, ts, displayName, obsCount, dato, expiresTs}`) — samme `slug` oppdateres
    på plass i stedet for å dupliseres. Eksporterer `hentMineDelinger()`/`glemDeling()` for
    `mine-delinger.html`
  - `openShareDialog(observations, existing = null)` — satt `existing` ({slug, deleteKey}) åpner
    samme dialog i oppdater-modus mot `/api/share-update` i stedet for `/api/share`
  - Bilder: `nedskalerMedFallback()` prøver `downscaleForShare()` trinnvis (800px/q0.55 →
    640/0.4 → 480/0.32 → 400/0.28) til resultatet er under ~50 KB, fra `obs.photo` — atskilt
    fra den større AO-kvalitets-thumbnailen `edit.html` lager
- `offline-db.js` / `offline-area.js` — offline-kart og nettverksmodus (v1.60.0)
  - Tre modi, valgt i ⋯-menyen (v1.76.11; pillen i toppraden vises bare utenom Hybrid), standard **Hybrid**: Online (alltid nett), Hybrid (nett først,
    cache når det feiler), Offline (kun cache, **null nettverkskall** — målt 0 mot 12
    flis-forespørsler i de to andre). Valget ligger i `network_mode_v1` og deles med
    service workeren via `NETWORK_MODE_CACHE_URL`
  - Offline deaktiverer Fellestur, «Tidligere sendt» og «Mine delinger». **Sending til AO
    er ikke sperret**, men krever en bekreftelse og sendes da med `X-Allow-Offline-Network`
    — en usendt observasjon er verdt mer enn null trafikk
  - Områder: **arealbasert tak på 250 km² med fri form** (`MAX_OFFLINE_AREA_KM2`, v1.60.6),
    ikke 10 km per side som før. Nedlastingskostnaden er antall fliser, og det følger
    arealet: 10×10, 20×5 og 40×2,5 km er alle ~100 km² og koster 298/316/344 fliser. Den
    gamle per-side-clampingen forbød derfor former som koster det samme, men som felt-bruk
    trenger — en kystlinje øst-vest, en dal. Overskrides arealet, skaleres sidene ned
    PROPORSJONALT (formen beholdes), og skaleringen itereres fordi midtbreddegraden flytter
    seg når boksen krymper. `MAX_OFFLINE_AREA_SIDE_M` (50 km) står igjen som ren
    fornuftssperre mot strimler
  - **Kostnaden vises mens man drar** (`bredde × høyde · areal · ~MB`): en flis veier ~46 KB,
    så 250 km² er ~750 fliser ≈ 34 MB. Det skal ikke oppdages etterpå på mobildata i felt
  - **Ikke forveksle med `MAX_DYNAMIC_FETCH_BOX_SIDE_M`** (10 km), som gjelder henting av
    lokaliteter fra AOs API ved panorering — en helt annen grense, uendret
  - Kartfliser fra Kartverket Topo i Cache API, lokaliteter i IndexedDB. Bare zoom 12 og 15
    lastes ned, så `map.js` dekker hullene med over-/underzoom og faller tilbake på andre
    kartlag før den viser en tom flis
  - **Full funksjonell beskrivelse:** `docs/offline-kart-og-nettverksmodus.md`. Fire
    designvalg er merket uavklart der (zoom-nivåene, hva opportunistisk lagring er ment å
    være, og om noe er halvferdig) — de bør fylles ut av den som tok dem
- `tale.js` — talekommandoer (av som standard, `taleKommandoer_v1` øverst i Innstillinger):
  «ny lokasjon X», «sett lokasjon nærmeste», «to gråmåke næringssøkende», «legg til to gråmåker».
  Art legges alltid på gjeldende lokasjon, ellers feil. «Legg til» gjetter aldri: flere rader med
  arten og ingen aktivitet sagt → brukeren må si aktiviteten (`finnObsAaOke()`)
  - **Knappen og boblen flyttes til `<body>`**: `.card` har `backdrop-filter` i mørkt tema, og da
    blir kortet referanse for `position: fixed` — knappen rullet med siden på iPhone (v1.75.3).
    Test fast-posisjonerte elementer i mørkt tema og WebKit. Se `docs/talekommandoer.md`
- `ao-status.js` — gult banner øverst når AO er nede (forsiden, profil, «Tidligere sendt»),
  kan lukkes, forsvinner av seg selv når AO er oppe igjen. Se `docs/ao-nede-banner.md`
- `modal-tastatur.js` — holder feltet og Lagre synlig over skjermtastaturet i modalene
  (v1.73.1). iOS krymper ikke layout-viewporten, så `inset:0`-modaler havnet under
  tastaturet og verktøylinja i iOS 26. Fester modalen til `visualViewport` mens
  tastaturet er oppe og setter de opprinnelige inline-verdiene tilbake etterpå. Finner
  modalen generisk (heldekkende `position:fixed`-forelder). Se `docs/modal-tastatur-ios.md`
- `header-plass.js` — trinnvis komprimering av toppraden når den ikke får plass
  - CSS kan ikke svare på «får dette plass?». Container queries måler containerens bredde,
    ikke hva innholdet trenger, så et fast breakpoint må gjette — og gjettet feil: på en
    430 px skjerm med god plass ble både appnavnet og nettverksordet skjult helt unødvendig
    (feltmelding 05.11.2026). `tilpassHeader()` måler faktisk overflyt og trapper ned bare
    så langt den må
  - Trinnene (`data-komprimering` på `.app-header`, leses av `css/3-layout.css`):
    `0` alt → `1` «EAO» i stedet for «Enkel-AO» → `2` uten appnavn → `3` varselbjella (🔔/🔕)
    flytter inn i ⋯-menyen → `4` uten nettverksord
  - **Rekkefølgen er en prioritering:** nettverksmodusen (Online/Hybrid/Offline) er driftsinfo
    man må kunne lese i felt, appnavnet er bare identitet — og logoen bærer den alene. Derfor
    ofres appnavnet i to steg FØR ordet røres, og bjella flyttes før ordet. Målt (v1.74.1, med
    bjella i raden) gir det «Enkel-AO» fra ~430 px, «EAO» fra ~400 px, og nettverksordet helt
    ned til 320 px. Logoen står i alle trinn
  - Flex-barna har `flex-shrink: 0` i mobil-media. Uten det krymper de til de «passer», og
    overflyten målingen bygger på oppstår aldri
  - Første måling kjøres **synkront** i `index.html`; en debounce der lot raden stå
    ukomprimert i et synlig øyeblikk. Senere målinger går på `requestAnimationFrame` med et
    flagg mot ping-pong — `main.js` skriver kontoteksten etter første måling, så resize alene
    er ikke nok, og en MutationObserver fanger det uten å kjenne hver enkelt knapp
  - De sjeldnere valgene (Fellestur, Hjelp, Innstillinger) ligger i en `<details>`-meny bak ⋯.
    Native details gir tastaturstyring også i eldre Safari; et inline-script lukker ved trykk
    utenfor og Escape
  - Rene funksjoner (`finnTrinn`, `passer`, `tilpassHeader`) er dekket av
    `tests/unit/header-plass.test.js`; oppførselen i nettleser av
    `tests/e2e_playwright/tests/header.spec.ts`
- `species-matcher.js` — poengmodell og rangering i artssøket
  - **Et ferdigskrevet artsnavn vinner alltid. Ellers avgjør hvor vanlig arten er, FØR
    poengsummen.** Poengsummen måler hvor godt bokstavene passer; den vet ingenting om
    hvilken fugl man kan få se. Lå den øverst, ga søk på «me» mestersanger (prefiks,
    800 poeng, 2 funn i Norge) over kjøttmeis (ordgrense, 400 poeng, 646 041 funn)
  - Svakheten var skjult fordi sorteringen virket perfekt der alle treffene har samme
    poengsum — altså når søkeordet står FØRST i navnet («grå», «snø», «hav»). Den sviktet
    bare når ordet lå inne i navnet
  - Treff i et norsk navn går foran treff som bare finnes i det latinske (ellers klatret
    svarttrost opp på «me» via *Turdus merula*), og navn som SLUTTER på søkeordet går først
    — etterleddet er artsgruppa, så «ugle» gir ugler og ikke fuglekonge
  - **Full beskrivelse av alle tolv trinnene og avveiningene:** `docs/artssok-rangering.md`
- `species_offline.js` — lokal artsliste som primærkilde i søket
  - `searchOfflineSpecies()` teller arter og grupper HVER FOR SEG: 15 artstreff, så inntil
    2 «ub.»-takson og 1 familie. En rå `slice(0, 15)` kappet gruppene bort nettopp når lista
    er lang — og lang er den når søket treffer en hel artsgruppe, altså akkurat da man
    trenger dem
  - De to gruppetypene dekker hvert sitt behov og får derfor hver sin plass:
    «ub. grå-/sildemåke» er for den som vet det var en av to arter, «måkefamilien» for den
    som ikke aner. Uten delingen fylte «ub.» alle plassene på «måke»
  - `buildCandidateEntry()` må kopiere `erGruppe`/`gruppeType` videre — uten det ser
    rangeringen gruppene som helt vanlige arter
- `autocomplete.js` — Lokalitet-autocomplete med avstand og ikoner (🏷️ super, 👤 privat, ⭐ mine)
  - Aktivt i **begge** modi (Felt og Etterregistrering)
  - `initAutocomplete(placeInput, onSelect, getPosition)` — getPosition gir GPS-posisjon for sortering
  - `onSelect(navn, id, posisjon)` — posisjon `{lat, lon}` eller `null` (`posisjonForTreff()`).
    Setter `position: relative` på feltets forelder. Brukes også av kartsøket (v1.79.0):
    kartet åpner på lokalitet valgt i ①, og 🔍 på kartsiden flytter kartet.
    Se `docs/kart-lokalitetssok.md`
- `bilde-rediger-modal.js` — «Beskjær og juster»-laget over en modal man allerede
  står i. `apneBildeRedigering(dataUrl)` gir en Promise med redigert data-URL, eller
  `null` ved avbrudd
  - **Bygger sin egen DOM** (én gang, i `document.body`) i stedet for å kreve markup i
    hver side. Da slipper `index.html` og en eventuell fremtidig bruker å holde to
    HTML-blokker i synk; stilene bor likevel i `css/7-page-specific.css` der man leter
  - Escape håndteres med `stopPropagation` i capture-fasen: uten det ville ETT
    Escape-trykk lukket både dette laget OG registrerings-/redigeringsmodalen under,
    og brukeren mistet skjemaet sitt
  - Koblet på gjennom `photo-picker.js` sin valgfrie `editBtn` — da får hvert sted som
    bruker velgeren funksjonen uten egen kode, og logikken finnes bare ett sted.
    Redigeringen skjer på det ALLEREDE nedskalerte bildet, så en tur innom
    redigeringen er ikke et skjult kvalitetstap
- `bilde-editor.js` — beskjæring, eksponering og opplysning av mørke partier før
  opplasting, uten bibliotek
  - Beskjæringsrammen tegnes på SAMME lerret som bildet, ikke som DOM-elementer over.
    Det gir identisk oppførsel med mus og finger uten to sett hendelser å holde i synk
  - Eksponering er fotografisk (`2^(trinn/100)`), ikke lineær: ±100 = ett blenderstrinn.
    Forhåndsvisningen bruker samme pikselløkke som eksporten, ikke et CSS-filter — da
    lyver ikke forhåndsvisningen om hva som faktisk lastes opp
  - `hentResultat()` regner ALLTID fra originalbildet, aldri fra visningslerretet, så
    oppløsningen er uavhengig av hvor stor modalen var
  - **Zoom til utsnittet** (v1.59.7): `visOmr` er hvilken del av bildet lerretet viser.
    `zoomOmrade()` gir utsnittet pluss 12 % luft, klemt til bildet — uten luften ville
    rammen ligge klistret til kanten og bare kunne krympes, aldri dras ut igjen.
    Zoomen skjer ved `pointerup`, ALDRI underveis: endret skala midt i et dra ville
    flyttet bildet under en finger som står stille. `settZoom(false)` slår samtidig av
    `autoZoom`, så et eksplisitt «vis hele bildet» ikke blir overstyrt av neste lille
    justering. `vedVisningsendring({zoomet, kanZoome})` lar siden styre knappeteksten
    uten å føre en egen kopi av tilstanden
  - **Koordinatmappingen må kompensere for CSS-nedskalering** (`bildePerCss()`): lerretet
    har `max-width: 100%`, så på en smal telefon vises det mindre enn `canvas.width`.
    Uten omregningen glir beskjæringsrammen fra fingeren — målt til x = 328 der det
    skulle vært 600. Lerretet får derfor `height: auto` i CSS og settes ALDRI med en
    fast pikselhøyde; ellers beholder det høyden når bredden krymper, og bildet blir
    forvrengt (målt aspekt 0,82 mot bildets 1,50)
  - **«Mørke partier»** (v1.59.6) er et skyggeløft, ikke mer eksponering: en fugl
    mot lys himmel trenger at BARE det mørke løftes, ellers brenner himmelen ut
    før fuglen er synlig. Faktoren er `1 + styrke · (1 − L)³` der L er
    Rec. 601-luminans — masken er ~1 i de mørkeste partiene og 0,008 ved L = 0,8.
    Samme faktor på alle tre kanaler, så fargene vrir seg ikke. En helt svart
    piksel forblir svart (multiplikativt); det er med vilje — et løftet svartpunkt
    er nettopp det som gråvasker et bilde
  - `anvendJusteringer()` gjør eksponering OG skyggeløft i ett gjennomløp, i den
    rekkefølgen brukeren ser sliderne. Både forhåndsvisningen og eksporten kaller
    den, så det som vises er det som lastes opp
  - Rene funksjoner (`eksponeringsfaktor`, `skyggestyrke`, `skyggemaske`,
    `klemUtsnitt`, `visningsmaal`, `anvendEksponering`, `anvendJusteringer`) er
    eksportert og dekket av `tests/unit/bilde-editor.test.js`
- `api.js` sin `loggInnMedLagretLegitimasjon()` — logger inn med lagret brukernavn/passord
  OG lagrer tokenene. Skilt ut fra `ensureAoTokens()`, som bare logger inn når tokens
  MANGLER: en utløpt sesjon har fortsatt tokens i localStorage, så den hjalp ikke der.
  Sider som får `needsLogin` fra serveren kaller denne og prøver på nytt
  - Bakgrunn (v1.54.3): «Test innlogging» i `settings.html` lagret ikke tokenene — den
    var kun en tilkoblingstest. En bruker som kom fra en side som sa «sesjonen er
    utløpt», fikk «✅ Innlogging OK!» og var fortsatt utlogget. Eneste vei ut var å gå
    innom kartet, som logger inn som bieffekt. Knappen lagrer nå, og heter «Logg inn»
- `sendt.html` (ikke en modul, men hører hjemme her) — «Tidligere sendt» har to kilder:
  - **«Mine funn på Artsobservasjoner»** fra `/api/ao-my-sightings`. Dette er synken mellom
    enheter: lista bor hos AO, ikke i localStorage. Per funn: dyplenke `/Sighting/<id>`,
    ⚠️ når AO har en innvending, og 📷 «Legg til bilde» når `hasImage` er falsk
  - **«Sendt fra denne enheten»** = den lokale `sent_observations_v1` som før, uendret.
    Beholdt bevisst: den virker offline og uten innlogging, og eier «Del disse»/«Kopier til lista»
  - Lista grupperes på dato → lokalitet, med klebrig datooverskrift. Standard tidsrom
    er 2 dager: en aktiv observatør har fort hundre funn i uka, og hele poenget med
    siden er å finne de få som mangler bilde
  - «Bare uten bilde» filtrerer `funnCache` og tegner på nytt UTEN nytt AO-kall —
    en henting tar 5-12 sekunder, og er helt unødvendig for å skjule rader
  - Etter en opplasting blir raden stående selv med filteret på (at en rad forsvinner
    under hendene på deg i det du er ferdig med den, er mer forvirrende enn nyttig),
    men tellelinja oppdateres
  - «Legg til bilde» åpner en modal som gjenbruker `initPhotoPicker` (fil, utklippstavle,
    dra-og-slipp) og sender bildet videre inn i `bilde-editor.js`. Hvilket funn modalen
    gjelder står i `data-funn` på selve modalen
  - `photo-picker.js` har fått valgfri `dropZone`. Den svelger dragover/drop på HELE
    dokumentet mens velgeren er aktiv — bommer man på sonen, ville nettleseren ellers
    åpnet bildet i fanen og brukeren mistet både siden og bildet
  - Ved vellykket opplasting byttes knappen til «🖼️ Har bilde» lokalt i stedet for å hente
    hele lista på nytt — et AO-kall per bilde ville vært merkbart tregt (målt 12 sek for en
    full henting), når flere bilder legges til etter tur
- `map.js` — Kartvisning (Leaflet) med brukerposisjon, AO-lokaliteter og pin-drop for ny lokasjon
  - Kartlag: OpenStreetMap (standard), Kartverket Topo, Kartverket Gråtone — velges via `L.control.layers` nederst til venstre
  - Kartverket-tiles er gratis WMTS uten nøkkel (`cache.kartverket.no/v1/wmts/1.0.0/{topo|topograatone}/...`)
  - **Tre-trinns visningsknapp** (`toggle-labels-btn`, v1.59.10): Alt → Skjul navn →
    Skjul alt → Alt. Tilstandsmaskinen er ren og ligger i `public/js/kart-visning.js`
    (`nesteVisning`/`knappetekst`/`visNavn`/`visLokaliteter`), dekket av
    `tests/unit/kart-visning.test.js`; map.js eier bare koblingen mot Leaflet-lagene
    - Bakgrunn: på steder med svært mange lokaliteter tett i tett (Lista) dekket
      markørpinnene kartet helt, og den gamle to-tilstands-knappen hjalp ikke — den
      lukket bare tooltipene. Brukeren fikk ikke zoomet inn for å finne lokaliteten han
      skulle etterregistrere på (feltmelding 03.11.2026). Ble tre trinn på SAMME knapp
      og ikke en ny knapp ved siden av, fordi første trykk da gjør nøyaktig det samme
      som før — ingen må lære om
    - «Skjul alt» tar hele `siteLayerGroup` av kartet med ett grep. Lag som
      panorer-oppdateringen legger inn i en gruppe som ikke er på kartet, havner heller
      ikke på kartet, så en henting kan ikke smette lokaliteter inn igjen bak ryggen på
      brukeren — ingen egen bokføring nødvendig
    - **`anvendVisning()` setter tooltip-tilstanden ETTER at gruppa er lagt tilbake på
      kartet**: Leaflet åpner en permanent tooltip på nytt av seg selv når laget legges
      til. Med motsatt rekkefølge ville et hopp fra «skjul alt» tilbake til
      navn-av-tilstanden fått navnene til å dukke opp uoppfordret
    - **`'ingen'` lagres ALDRI** (`tilLagretVerdi()` svarer `null`) — den er et
      zoom-hjelpemiddel, ikke en innstilling. Åpnet kartet seg tomt neste gang, ville det
      lest som at appen var i stuss. `lesLagretVisning()` er bakoverkompatibel med den
      gamle `mapShowLabels_v1`-verdien `'0'`, så ingen mister valget sitt
    - Markører brukeren selv har laget med pin-drop i økten (`labelMarkers`) blir
      stående gjennom «skjul alt» — de er svaret på en handling han nettopp gjorde, og
      forsvant de ville en vellykket opprettelse sett ut som en feilet
    - **`anvendVisning()` eier BEGGE laggruppene** (v1.60.3): markørene ligger i
      `siteLayerGroup`, mens polygoner og radius-sirkler ble flyttet til `siteShapesGroup`
      i offline-arbeidet. Tar man bare den første, blir flatene stående og «skjul alt»
      dekker fortsatt kartet — nettopp det knappen finnes for. Zoom-logikken i
      `updateShapeVisibility()` legger og fjerner ENKELTLAG inne i gruppa, så den er
      uavhengig av om gruppa selv er på kartet
    - **Offline-markørknappen må ikke legge lagene tilbake selv.** `updateOfflineMarkersVisibility()`
      gjorde det direkte, og dro lokalitetene inn igjen når visningen sto på «skjul alt».
      Den kaller nå `anvendVisning()`, som eier avgjørelsen — ellers kjemper de to
      knappene om samme laggruppe
    - Info-boksen nede til høyre er **fjernet** i offline-arbeidet, og «(skjult)»-merkingen
      falt bort med den. Knappeteksten bærer tilstanden alene
    - **`anvendVisning()` løfter polygonene over radius-sirklene PÅ NYTT** hver gang
      gruppa legges tilbake (`sistePolygonLag`), ikke bare i `renderSites()`:
      `map.removeLayer()` river SVG-elementene ut av DOM-en, og `addTo(map)` legger dem
      tilbake i gruppas innsettingsrekkefølge — altså nøyaktig den tegnerekkefølgen
      `bringToFront()` fins for å overstyre. Uten dette falt polygonet bak sirkelen etter
      en tur innom «skjul alt», og feltrapporten 01.10.2026 var tilbake. Samme kall dekker
      at `bringToFront()` er et stille no-op på lag tegnet mens gruppa var av kartet
    - Knappens `title` settes fra `knappetittel(visning)` sammen med teksten — en fast
      tittel lovet det motsatte av trykket i «skjul alt»-tilstanden (hover på PC)
    - Akseptert: `renderSites()` bygger fortsatt alle lagene ved panorering i skjult
      tilstand, selv om ingen av dem kan vises. Bortkastet arbeid i noen sekunder, men en
      lat tegning ville krevd et eget mellomlager for siste hentede liste — ikke verdt
      risikoen for en knapp man står i kort
    - `public/js/kart-visning.js` MÅ ligge i `STATIC_ASSETS` i `sw.js` — og gjør det
      fra 09.11.2026. Begrunnelsen som sto her («`map.js` og `map.html` er ikke
      precachet der fra før, og kartsiden krever nett uansett») var **faktisk feil på
      begge punkter**: begge står i `STATIC_ASSETS`, og kartsiden er selve
      offline-funksjonen. Følgen var at ES-modul-importen feilet uten nett, og da
      evalueres ALDRI resten av `map.js` — blankt, dødt kart i offline-modus.
      `tests/unit/service-worker.test.js` vokter nå hver modul `map.js` importerer
  - **Varsel når kartet ikke får en eneste flis** (`#tomt-kart-varsel`, v1.60.1):
    i offline-modus settes manglende fliser til en gjennomsiktig 1×1-PNG
    (`BLANK_TILE_DATA_URL`). Resultatet er et helt blankt kart der lokalitetspinnene
    likevel står — de kommer fra den lokale databasen — og uten en forklaring leser det
    som at kartet er ødelagt, ikke som at området aldri ble lastet ned (feltmelding
    05.11.2026)
    - **Teller fliser i stedet for å gjette på modus:** hybrid uten dekning ender i samme
      tomme kart, og over-/underzoom-fallbacken kan redde et utsnitt selv i offline. Bare
      «null ekte fliser» er et sikkert tegn
    - **Bokfører UTFALLET, ikke intensjonen.** `settFlisKilde()` kobler seg på flisens
      `load`/`error`: i hybrid settes nettverks-URL-en først og feiler etterpå når
      dekningen mangler, så en bokføring i det `src` settes ville regnet den tomme flisen
      som en ekte — og varselet uteblitt nettopp der det trengs mest (målt)
    - To ulike tekster: offline-modus får «området er ikke lastet ned» med ett trykk
      tilbake til Online; manglende dekning får en dekningsmelding uten den knappen (man
      ER jo online). Lukkes det, kommer det ikke tilbake ved hver panorering
    - Panelet har `pointer-events: none` utenom knappene, så kartet kan fortsatt panoreres
      og zoomes under. Varselet forklarer noe — det skal ikke ta kartet fra brukeren
    - Dekket av `tests/e2e_playwright/tests/kart-tomt-varsel.spec.ts`
  - **Panorer-og-oppdater** (v1.53.15, radius+cache v1.53.19, fast radius v1.53.22):
    `map.on('moveend', ...)` henter nye lokaliteter for kartets NYE senter når brukeren panorerer.
    Radius er `AUTO_FETCH_RADIUS_M = max(3000, sizeMeters)` — en FAST verdi uansett zoom-nivå, ikke
    lenger viewport-avhengig. En tidligere versjon (v1.53.19-21) skalerte radiusen med hvor mye
    kartutsnittet faktisk dekket (beregnet fra zoom+skjermstørrelse), men det gjorde at et lite
    zoom-skifte mellom to besøk på samme sted ble en cache-miss i `fetchAoSitesCached()` (som krever
    at en tidligere cachet radius er MINST like stor som det som nå trengs) — et gjenbesøk «der man
    nettopp var» ga da likevel et nytt, ekte AO-kall (målt 1,5–2,3 sek på staging i felt 2026-09-29).
    Den faste radiusen er uansett det samme, allerede etablerte trygge taket (500 m – 3 km, matcher
    slideren i `index.html`) — aldri mer enn før, bare ikke mindre når innzoomet. Debounce 600ms +
    minimumsavstand (`MIN_REFETCH_DISTANCE_M`, fast siden radiusen nå er det) hindrer at hvert lite
    dra trigger et nytt AO-kall (samme mønster som `initKartBevegelse` i drivstoffprisene).
    `lastFetchedCenter` settes OPTIMISTISK ved forsøkets start (ikke ved suksess) og reverteres kun
    ved feil — uten dette kunne en rask panorering A→B (før As kall er ferdig) latt As forsinkede
    svar bli tegnet og markert som gjeldende for B. `fetchSeq`-telleren forkaster i tillegg svar fra
    et eldre, tregere kall som kommer tilbake etter at en nyere panorering allerede har tegnet et
    ferskere resultat. Tegning skjer via `renderSites()`, som tømmer og bygger `siteLayerGroup` på
    nytt — brukermarkør, pin-drop og manuelt opprettede lokasjoner ligger utenfor denne gruppen og
    påvirkes ikke. Henting bruker samme isMine-/privat-merging som dropdown-forslaget
    (`mergeAoSitesWithPrivateCache` i `location.js`, delt av begge for å unngå at logikken driver
    fra hverandre) — kalles bevisst med `sizeMeters` (ikke `AUTO_FETCH_RADIUS_M`) som tredje
    argument, siden det kun styrer et lite ekstra fallback-søk for egne private lokasjoner
    bbox-treffet måtte ha misset, ikke selve bbox-radiusen. Et TOMT AO-svar tømmer ALDRI selve
    visningen (`if (bboxSites.length === 0) return;` FØR `renderSites()` kalles) — umulig å skille
    fra en forbigående, degradert AO-feil i felt, og trolig (deler av) årsaken til at en betatester
    meldte at lokaliteter «forsvant» ved panorering. Bokføringen reverteres bevisst IKKE i dette
    tilfellet (i motsetning til ved en ekte feil) — det hamret et nytt AO-kall for hver ~150 m
    panorering over et genuint tomt område i et tidligere forsøk. Full beskrivelse, avveininger og
    aksepterte bieffekter: `docs/kart-viewport-radius-og-cache.md`
  - **Lokal cache for bbox-lokaliteter** (`fetchAoSitesCached()` i `api.js`, v1.53.19): 7 dagers
    localStorage-cache (`ao_bbox_cache_v1`, maks 5 innslag) for panorer-og-oppdater sine
    AO-kall — dekker at samme bruker gjerne besøker de samme få stedene igjen og igjen (helt nye
    OFFENTLIGE AO-lokaliteter er svært sjeldne i en 15 år gammel app). Partisjonert på innlogget
    AO-brukernavn (`ao_username`, `'__anon__'` hvis ingen) — uten det kunne en innlogging/utlogging
    gjenbrukt et cachet svar med feil `isMine`-merking. Tomme resultater caches ALDRI (backend
    degraderer eksterne AO-feil til en tom, men HTTP 200-liste — umulig å skille en forbigående
    feil fra et genuint tomt område, og caching av det ville låst fast en glipp i opptil 7 dager).
    Brukerens EGNE nyopprettede lokasjoner er upåvirket av denne cachen uansett (se `createAoSite()`
    i `api.js`, som skriver rett inn i den separate 24t-cachen `ao_private_sites`)

### Nyhetssplash med bilde (v1.55.1)
`news-splash.js`: et punkt i `CURRENT_NEWS_SPLASH.items` kan ha `image: {src, alt}`
i tillegg til `link: {href, text}`. Begge valgfrie.
- Bildefilen ligger i `public/img/` og **må legges i `STATIC_ASSETS` i `sw.js`** —
  ellers er nyheten uten bilde for den som åpner appen uten nett
- Velg format etter motiv: SVG for strektegninger og flater, JPEG for fotografiske
  motiv og illustrasjoner med toning. Bildet precaches og lastes ned av ALLE brukere,
  også de på mobildata i felt — hold det under ~250 KB. Nyhetsbildet i v1.55.1 var
  1132 KB som PNG og 214 KB som JPEG q82, uten synlig forskjell i 360 px visning
- Bildet får egen bakgrunn i CSS (`.news-splash-item-image`), slik at et strekbilde
  med gjennomsiktighet ikke blir usynlig i lyst tema
- En `error`-lytter fjerner `<img>` hvis fila mangler, så nyheten ikke får et tomt hull
- Panelet er 420 px bredt med 18+12 px padding — tegn for ~360 px effektiv bredde

### Konfigurerbare Aktivitetspills (v1.18.0+)
Brukere kan velge 0-6 aktiviteter som vises som hurtigknapper:
- **localStorage-nøkkel:** `activityPills_v1`
- **Format:** `{version: 1, pills: [{label: "Stasjonær", value: "23", short: "Stasj"}, ...]}` (`short` valgfritt, maks 5 tegn — kortnavn på pill; tomt = fullt navn)
- **Funksjoner:** `saveActivityPills()`, `loadActivityPills()` i `storage.js`
- **UI:** Settings-side med dynamisk liste og +/- knapper
- **Migrering:** Automatisk fra gammelt `activityPillCount` format
- **Default:** 4 pills (Stasjonær, Rastende, Overflygende, Næringssøkende)
- **Dokumentasjon:** Se `docs/aktivitetspills-konfigurasjon.md`

### Test Structure
- `tests/test_*.py` — Python unit tests (pytest)
- `tests/unit/*.test.js` — JS-enhetstester (vitest, jsdom), kjøres med `npm test` fra repo-roten
- `tests/e2e_playwright/` — Playwright E2E tests with mock server support

## Key Conventions

### Language
All code comments, docs, and UI text in **Norwegian** (`nb`). Maintain this consistency.

Claude skal alltid svare på norsk bokmål i denne samtalen/dette repoet, med mindre brukeren
eksplisitt ber om et annet språk.

### External API Error Handling
External API failures return graceful degraded responses (empty arrays, status 200) rather than 500 errors:
```python
except Exception as e:
    print('Feil ved henting fra Artsobservasjoner:', e)
    self._send_json({'sites': []}, status=200)  # NOT 500
```

### External API Ethics
- Never run aggressive load tests against public APIs (Nominatim, Artsobservasjoner)
- Use `docker-compose` mock or `--mode gentle` with low request counts
- External API calls require explicit `User-Agent` headers (already configured)

### Testkonto på Artsobservasjoner — regler (besluttet 09.11.2026)

Testing mot AO skal IKKE skje med eierens egen konto. En egen testkonto brukes,
og den eies og opprettes av Kjetil. Reglene under gjelder i ALLE samtaler.

**Grunnregelen: artsobservasjoner.no er en nasjonal naturdatabase, ikke et
testmiljø.** Rader derfra eksporteres videre (GBIF, fylkesrapporter) og leses av
forskere og frivillige validatorer. En observasjon som ikke har skjedd er feil
data uansett hvor vanlig arten er — sjeldenhet er IKKE risikodimensjonen.
Det som avgjør skaden er om raden når det publiserte datasettet, om den slettes,
om den setter en validator i arbeid, og om den ligger på en ekte lokalitet.

1. **Legitimasjon i `.env`** (gitignorert). Aldri i en commit, aldri i en
   loggfil, aldri skrevet ut i en samtale. (Serveren lagret tidligere AO-passord i
   `/data/credentials.json`; det er fjernet fra 01.12.2026, se korreksjon 9.)
   **Testkontoen heter `kjetil-test`** — en egen AO-konto Kjetil har opprettet
   utelukkende for dette formålet
2. **Standard: publiser ALDRI.** AO-importen er to steg — radene havner først i
   gjennomgangskøen («Kontroller funn»), publisering er et eget steg. Test til
   køen, verifiser, slett fra køen. `/api/ao-queue-count` skal vise samme tall
   etterpå som før. **Alle observasjoner opprettet under testing — i køen eller
   publisert — skal slettes igjen etter at testen er verifisert.** Ingen
   testdata skal bli stående på kontoen
3. **Må publiseringsveien testes ende-til-ende** (det må den av og til — det er
   kjernefunksjonen): ett funn, antall 1, **slett straks etter verifisering**, og
   bekreft at det er borte med `/api/ao-my-sightings`. Ikke «antar det ble slettet»
4. **Aldri noe som utløser sjeldenhetsvarsel.** Bruk appens egen `/api/ao-rarity`
   som port: svarer AO `Warning`, avbryt. Et varsel gir en frivillig validator
   arbeid, og det er en ekte kostnad for et ekte menneske
5. **Egen privat testlokalitet**, ikke en ekte lokalitet. Et eventuelt etterlatt
   punkt blir da lett å finne igjen
6. **Aldri lastetesting mot AO** (gjelder uendret, se «External API Ethics»)
7. **Spør eieren før hver publisering.** Ingen `publish` på eget initiativ,
   uansett hvor rutinemessig den føles

**Verifisert 23.11.2026:** rader kan slettes fra gjennomgangskøen («Fjern» på
`/ReviewSighting`, køen 0 → 1 → 0). Testkontoen har en privat testlokalitet,
«Enkel-AO testpunkt (slettes)» (ID 3654379), og et testprosjekt, «Enkel-AO test»
(ID 4045). **Ikke verifisert ennå (se TODO 37):** at et publisert funn kan
slettes helt (ikke bare skjules). Det må måles på ett enkelt funn før
publiseringsveien testes (regel 3).

### Klient-IP og lagrede AO-passord (sikkerhetsrettelser 09.11.2026)
- **`Handler._client_ip()` er den eneste riktige kilden til avsenderadressen.** Les aldri
  `X-Forwarded-For` direkte: FØRSTE ledd er det klienten selv skrev, så per-IP-kvotene
  (tilbakemelding, deling) kunne nullstilles med én header per forespørsel, og rå HTML
  havnet i IP-lista på `/stats`. `CF-Connecting-IP` brukes når den finnes, ellers SISTE
  ledd i `X-Forwarded-For`
  - **En peer-/proxy-sjekk hjelper ikke på Pi-en**, og ble derfor bevisst ikke lagt inn:
    `cloudflared` kjører på verten mot `localhost:3001`, og docker-proxy maskerer ALL
    trafikk til bridge-gatewayen. Målt 09.11.2026 — både tunneltrafikk og et direkte kall
    fra tailnettet ser ut som Docker sin bridge-gateway inne i containeren. Tillitsmodellen
    er at bare Cloudflare slipper inn fra internett; tailnet og hjemme-LAN regnes som betrodd
- **Alt som vises på admin-sidene må escapes.** IP og User-Agent er klientstyrt, og `/stats`
  åpnes av eieren — med hennes lagrede AO-passord i localStorage på samme origin. Inne i en
  `<script>`-blokk må `_js_streng()` brukes, IKKE `html.escape`: tegnreferanser dekodes ikke
  der, og `&#x27;` ga en SyntaxError som drepte hele scriptet
- **Serveren lagrer ikke AO-passord** (fra 01.12.2026, `docs/ao-token-autentisering.md`
  korreksjon 9). Utløpt sesjon fornyes kun med brukerens logintoken; avviser AO det, svarer
  serveren `needsLogin`, og klienten logger inn på nytt med passordet som evt. er lagret
  lokalt på enheten. `/data/credentials.json` slettes automatisk ved oppstart. Ikke innfør
  et serverlagret passord igjen — det var også det som gjorde korreksjon 4 mulig

### Environment Variables
- `PORT` (default: 3000)
- `APP_ENV` (default: tom = produksjon) — settes til `staging` i `docker-compose.staging.yml`.
  Da genereres `/manifest.json` og `/index.html` dynamisk med «Enkel-AO-S» som navn under
  hjemskjerm-ikonet og gråtonede ikoner (`public/*-staging*.png`), slik at testmiljøet ikke
  kan forveksles med prod på telefonen. **Navnet må settes BEGGE steder:** manifestets
  `short_name` (Android/Chrome) og `apple-mobile-web-app-title` i HTML (iOS). Uten flagget
  serveres begge filene helt statisk som før. Nytt ikon i `manifest.json` trenger en
  nedtonet variant i `STAGING_ICON_MAP` (server.py) — `tests/test_env_merking.py` vokter dette
- `AO_URL` (default: `https://www.artsobservasjoner.no`) — base-URL for artssøk
- `AO_MOBILE_URL` (default: `https://mobil.artsobservasjoner.no`) — base-URL for AO-lokaliteter
- `NOMINATIM_URL` (default: `https://nominatim.openstreetmap.org/reverse`) — reverse geokoding
- `LOCATION_DB_PATH` (optional) — sti til SQLite-DB med AO-lokasjoner
  - I Pi-containeren: `/shared/locations.db` (det eksterne `shared-locations`-volumet)
  - Aktiverer lokalt navnesøk og avstandssortering i autocomplete uten innlogging
  - Fylles fra det private repoet `../enkel-ao-data`
- `SUPABASE_URL`, `SUPABASE_KEY` (optional logging)
- `GEMINI_API_KEY` (valgfri) — talekommandoer (`src/tale.py`). Uten den svarer `/api/tale-kommando`
  at tale ikke er satt opp. Egen nøkkel i AI Studio-prosjektet `enkel-ao` (betalt), se `docs/talekommandoer.md#drift`. `GEMINI_TALEMODELLER` overstyrer modellkjeden, `GEMINI_TALEMODELL_RESERVE` (standard `gemini-3.5-flash`) prøves når svaret er uten kommandoer
- `TALE_MAKS_PER_DOGN` (default 300) — tak på modellkall per døgn (UTC). `TALE_OPPRINNELSER` (kommaseparert,
  default ao/aos.efugl.no) — nettadresser som får bruke tale, i tillegg til serverens egen og iPhone-appen
- `ADMIN_STI` (valgfri) — fast hemmelig sti til admin-sidene. Utelatt genereres den og
  lagres i `ADMIN_STI_FIL` (default `/data/admin_sti.txt`, docker-volum)
  - Erstatter `STATS_KEY`, som hadde standardverdien `'salo'` i klartekst i et offentlig
    repo — altså ingen beskyttelse for den som leste koden
- `AO_MELDINGSVAKT` (`1` = på) — starter meldingsvakten (push ved nye AO-meldinger, beta,
  `src/ao_meldingsvakt.py`). Uten den spør serveren aldri AO i bakgrunnen, og bryteren skjules
- `VAPID_KONTAKT` (default `https://ao.efugl.no`) — kontakt i VAPID-signaturen for push, gjerne
  `mailto:…` i `.env`. `VAPID_PRIVAT_FIL`/`VAPID_OFFENTLIG_FIL` (default `/data/vapid_*`) — nøkkelparet
- **Tilbakemelding-epostvarsel** (alle valgfrie — uten dem er varsling en no-op, skjema virker uansett):
  - `FEEDBACK_NOTIFY_TO` — mottaker (eier). Uten denne sendes ingenting
  - `FEEDBACK_NOTIFY_FROM` — avsender (må være verifisert hos provideren)
  - `SMTP_HOST`, `SMTP_PORT` (default 2525), `SMTP_USER`, `SMTP_PASS` — SMTP-utsending (prioriteres)
  - alternativt `RESEND_API_KEY` eller `SMTP2GO_API_KEY` for HTTP-API-utsending
  - Prod (Pi) og staging (Fly) bruker SMTP2GO SMTP; ligger som secrets/`.env` utenfor repo
- **Fellestur-føderasjon** (begge valgfrie — uten dem virker Fellestur som før, ingen forwarding):
  - `FELLESTUR_PEER_SECRET_PATH` (default `/data/fellestur_peer_secret.txt`) — vårt eget
    inbound-secret, auto-generert. Gi denne filens innhold til en peer som skal kunne kalle OSS
  - `FELLESTUR_PEER_PROVIDERS_PATH` (default `/data/fellestur_peer_providers.json`) — liste over
    `[{name, url, secret}]` der `secret` er DEN ANDRE partens inbound-secret. Manglende fil = ingen
    peers konfigurert

For å teste med mock (simulere AO-timeout):
```bash
python3 mock/nominatim_app_timeout.py &                # Start mock på port 8080
AO_URL=http://localhost:8080 AO_MOBILE_URL=http://localhost:8080 python3 server.py
```

### Mobile Considerations
- Input `font-size: 16px` minimum to prevent iOS zoom
- App is fully functional without Supabase (optional dependency)

### Geolocation Limitations
- **Mobil (anbefalt):** GPS gir nøyaktig posisjon (5-50 meter)
- **PC/Mac:** Kun IP-basert lokalisering, kan gi feil posisjon (flere km avvik)
- Appen er primært designet for bruk på mobil i felt

### Git Commits
- **Aldri bruk Co-Authored-By** - commit uten co-author linje

### Deploy
- Kopier `deploy.env.example` til gitignorert `deploy.env` og sett `PI_HOST`,
  `PI_DIR` (produksjon) og `PI_STAGING_DIR`. Begge Pi-skriptene leser denne fila;
  den ekskluderes fra rsync. SSH-tilgang og målmapper er lokal konfigurasjon.
- **«Prod» = Raspberry Pi** (`update-ao-pi.sh`), ikke Fly.io. Fly kjøres kun som sjelden brukt backup.
- **Pi-staging** (`deploy-staging-pi.sh`, `https://aos.efugl.no`) kjører pytest+vitest selv
  før deploy og er det reelle testmiljøet. Stedssøk bruker en separat SQLite-kopi i
  `data/staging-locations.db`, klargjort med SQLite backup fra produksjonens lokalitetsdatabase.
  Fly-staging mangler `LOCATION_DB_PATH`, så stedssøk uten AO-innlogging virker ikke der.
  Bruk Pi-staging før `update-ao-pi.sh` ved usikre endringer.
  Fly har fra nå av kun rolle som reserve om Pi går ned — se README.md.
- **`update-ao-pi.sh` kjører IKKE tester selv** — kjør `pytest`+`npm test` manuelt før bruk.
- **Fly production deploy**: `update-app.sh production` kjører automatisk `python3 -m pytest --maxfail=3` først. Deploy avbrytes hvis tester feiler.

### Versjonering

**Patch eller minor? Vurder det eksplisitt FØR du velger tall — ikke bare øk siste siffer.**
Historikken viser at patch (`v1.X.Y` → `v1.X.(Y+1)`) brukes for rettelser og
videre finpuss PÅ et allerede eksisterende tema (f.eks. hele offline-kart-arbeidet
holdt seg i `v1.60.x` gjennom mange delleveranser). Minor (`v1.X.0` → `v1.(X+1).0`)
brukes når noe NYTT og avgrenset starter — en egen funksjon som ikke er en
fortsettelse av det forrige temaet. Spør: «er dette en justering av det vi allerede
jobbet med, eller noe som får sin egen overskrift i changelogen?» Usikker → spør
brukeren i stedet for å anta patch.

**Bruk `tools/bump-versjon.sh vX.Y.Z`** (`--tørt` viser hva som endres). Det gjør punkt 1–4
under i én operasjon: VERSION i `version.js` og `index.html`, alle `?v=` i `public/`
(også glemte rester fra eldre bumper), `SERVICE_WORKER_URL`, `vi.mock()`-stiene i
`tests/unit/` og `CACHE_NAME`+1, og stopper hvis noe av den gamle versjonen står igjen.
Changelog og `docs/` gjør du selv. Punktene under forklarer hvorfor hvert sted finnes.

Ved ny versjon, gjør alltid følgende:
1. Oppdater `VERSION` i `public/js/version.js` (brukes av `help.html`/`feedback.html` footers via import)
2. **`public/index.html` har flere egne versjonsreferanser** — to inline `VERSION`-konstanter
   (SW-registrering og footer-tekst) pluss `?v=`-tagger på `style.css`, `main.js`,
   `header-plass.js` og `photo-picker.js`. De importerer bevisst IKKE fra `version.js`
   (unngår at en cachet gammel `version.js` forteller usant om seg selv). Kjør
   `grep -n "v[0-9]*\.[0-9]*\.[0-9]*" public/index.html` og bump ALLE treff, ikke bare
   `version.js`.
   - **`public/js/offline-db.js` har `SERVICE_WORKER_URL = '/sw.js?v=…'`** — en versjonsreferanse
     som ikke ligger i en HTML-fil og derfor er lett å gå glipp av. Står den igjen på gammel
     versjon, registreres service workeren på en URL Cloudflare allerede har cachet.
   - I praksis er det enkleste å bumpe ALLE `?v=`-referanser i `public/` i én operasjon
     (`grep -rln '?v=vX.Y.Z' public/`) framfor å plukke dem enkeltvis. Det ble gjort for
     v1.60.1–v1.60.5, ~42 referanser i 12 filer per bump.
3. **Bump `CACHE_NAME` i `public/sw.js`** (`fugleobs-vNN` → `vNN+1`). **Uten dette henter
   installerte PWA-er aldri ny JS** — sw.js må endres for at nettleseren skal trigge
   install/activate. Nye JS-moduler må også legges til i `STATIC_ASSETS`.
4. **Andre sider med egen versjonert `<script type="module" src=".../x.js?v=vX.Y.Z">`**
   (`map.html`, `fellestur.html`) — samme cache-bust-mønster som `index.html` sin
   `main.js`, se v1.53.7. Kjør `grep -rn 'type="module" src="/js/.*?v=v' public/*.html`
   for å finne dem alle og bump hver for seg. **Uten dette kan Cloudflare
   (`max-age=14400`) holde fast på gammel JS på akkurat den siden i opptil 4 timer
   etter deploy** — glemt for `fellestur.html` frem til v1.53.10, oppdaget da staging
   viste utdatert kode rett etter en deploy.
   - **Samme problem gjelder INTERNE `import ... from './x.js'`-setninger mellom
     JS-moduler** — de har normalt ingen `?v=` i det hele tatt, så en modul som
     hentes UTELUKKENDE via slike bare imports (aldri via en egen versjonert
     `<script src>`-tag) kan bli hengende cachet på Cloudflare i opptil 4 timer
     etter ENHVER endring, uavhengig av om selve siden sin versjon bumpes. Dette
     rammer typisk ikke, siden en gammel modul-versjon som regel fortsatt
     fungerer for den som importerer den — MEN hvis en endring legger til en NY
     navngitt eksport en fersk importør nå er hardt avhengig av, gir en stale
     kopi en `SyntaxError` ved modul-lasting som stopper HELE den importerende
     scriptfilen (`map.js`s import av `mergeAoSitesWithPrivateCache` fra
     `location.js` — helt blankt kart i staging, v1.53.15). Samme mønster
     dukket opp igjen i v1.53.17: `main.js` sin import av `storage.js` fikk
     en tilsvarende versjonert `?v=` da `loadAoDirectAutoClear`/
     `saveAoDirectAutoClear` ble lagt til som nye eksporter — denne gangen
     fanget FØR deploy, ikke etterpå. Kjør
     `grep -rn "from '\./.*\.js?v=" public/js/*.js` for å finne slike bevisst
     versjonerte interne imports og bump dem sammen med resten.
5. Oppdater `public/changelog.html` med kort beskrivelse av hva som er nytt.
   **Testen er: kan leseren gjøre noe annerledes etter å ha lest linja?** Er svaret
   nei, hører den ikke hjemme der. En versjon som bare inneholder en nyhetssplash,
   en ren versjonsbump eller cache-busting skal IKKE ha en egen oppføring — hopp
   over den. Changelogen har ikke noe krav om å dekke hvert versjonsnummer, men
   hver linje skal være verdt å lese. «Nyhetsvindu om offline-kartet» var en slik
   verdiløs linje (v1.60.7, fjernet): at vi har laget et nyhetsvindu er måten vi
   forteller om endringene på, ikke en endring i seg selv
   - **Vær kritisk, og skriv for brukeren, ikke for utvikleren.** Én dag med mange
     små versjoner på samme tema blir ÉN oppføring, ikke én per versjon — slå sammen
     med den forrige oppføringen samme dag i stedet for å legge til en ny. Interne ting
     (modellvalg, logging, retry, cache, refaktorering) hører ikke hjemme der; bare det
     brukeren merker. Hold hver linje kort. Den 9.12.2026 ble fem oppføringer om
     talekommandoer slått sammen til én etterpå, fordi de sa for mye om for lite
6. Oppdater relevant dokumentasjon i `docs/` hvis funksjonalitet er endret
