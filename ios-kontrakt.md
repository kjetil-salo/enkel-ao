# iOS-kontrakt

iPhone-appen (`../enkel-ao-ios`) har web-koden fra `public/` **frosset inne i seg** fra den dagen den ble sluppet. Versjoner som ligger ute hos brukerne kaller API-et slik det så ut da. Backenden er felles for web og app, så API-et må forbli bakoverkompatibelt.

## API-versjon i stien

Appen kaller **`/api/v1/...`**, mens PWA-en kaller `/api/...`. `app-skall.js` skriver om alle `/api/x` til `/api/v1/x`, så frontenden er den samme. Serveren (`_uten_api_versjon` i `server.py`) behandler `/api/v1/x` som `/api/x`.

- **PWA-en lastes alltid fersk** og er i takt med serveren. `/api/x` kan derfor endres sammen med PWA-en.
- **`/api/v1/x` er låst** for appversjonene som er ute. Det gjelder også felles kode i `src/`: `/api/x` og `/api/v1/x` kjører samme kode, så enhver endring treffer appen. Må `/api/x` endres på en måte som bryter reglene under, beholder endepunktet den gamle oppførselen med `if self.api_versjon == 'v1':` (satt av `Handler._les_api_versjon`). Ingen kopi av endepunktet.
- **Ny API-versjon** (`v2`) er bare aktuelt når en ny appversjon trenger et API som ikke kan legges til v1. Da settes `API_VERSJON` i `app-skall.js`, og `v1` lever til `IOS_MIN_VERSJON` er hevet forbi alle v1-apper.
- **Unntak, uten versjon:** `GET /api/app-status`, som alle appversjoner må nå for å få beskjed om å oppdatere. Fram til og med 1.0.2 gikk også arbeidsliste-overføringen (`/api/arbeidsliste-overforing`) uten versjon, men den var skjult i appen.

`tests/test_ios_kontrakt.py` kaller som appen, altså `/api/v1/`, og sjekker det som står her. Den kjøres med resten av pytest, også av `deploy-staging-pi.sh`.

## Regler

1. **Legg til, ikke fjern.** Nye felter og endepunkter er greit. Gi aldri nytt navn til, fjern eller endre type på noe som står under en app-versjon nedenfor.
2. **Nye påkrevde felter i forespørsler må ha standardverdi.** Gamle apper sender dem ikke.
3. **Feilsvar beholder formen `{error: streng}`** (og `code` der det finnes), fordi appen viser teksten.
4. **Må det bli et brudd:** lag et nytt endepunkt ved siden av, og la det gamle leve til `IOS_MIN_VERSJON` (i `src/app_versjon.py`) er hevet forbi alle versjoner som bruker det.
5. **Frontend-krokene** under brukes av skallet. Får de nytt navn, må `enkel-ao-ios/skall/app-skall.js` endres samtidig.
6. Feiler en kontrakttest: **ikke rett testen**, gjør endringen bakoverkompatibel. Testene endres bare når en versjon er pensjonert.

## Hvilke versjoner er i bruk?

Appen sender `X-App: enkel-ao-ios/<versjon> (<bygg>)` på alle `/api/`-kall. Serveren fører det i tabellen `appversjon` i `stats.db` (`src/app_versjon.py`, skrevet høyst hvert 5. minutt per versjon):

```bash
tools/app-versjoner.sh            # prod
tools/app-versjoner.sh --staging
```

En versjon er død når den ikke er sett på 30 dager. Da kan `IOS_MIN_VERSJON` heves forbi den, og seksjonen dens fjernes her og i testene. Apper under minimum får skjermen «Oppdater Enkel-AO». Hev bare når en endring krever det: det tvinger brukerne til App Store.

## Felles for alle app-versjoner

| Endepunkt | Hva appen bruker |
|---|---|
| `GET /api/app-status` (uten versjon) | `minVersjon` (streng, `x.y.z`), `oppdaterUrl` (streng, kan være tom). **Må aldri endre form.** |
| CORS | Appen kjører fra `capacitor://localhost`. Preflight må tillate `X-App`, og JSON-svar har `Access-Control-Allow-Origin: *` |

## enkel-ao-ios 1.0.0, 1.0.1 (1.0.1 er bare iPhone-only, API-bruken er uendret)

Appen er hele web-appen, så den bruker alle `/api/`-endepunktene frontenden kaller, som `/api/v1/` (liste og felter i `CLAUDE.md`, «Request Routing»). Testene låser formen på svarene appen leser når AO ikke svarer eller brukeren er utlogget:

| Endepunkt | Leser |
|---|---|
| `POST /api/ao-login`, `/api/share`, `/api/feedback` | ved feil: `error` (streng) |
| `POST /api/ao-my-sightings` | `sightings[]`, `total`, `truncated`, `needsLogin` (`mode: 'ao3'` er nytt og brukes ikke av disse versjonene) |
| `POST /api/ao-queue-count` | `count` (tall eller `null` = vet ikke) |
| `POST /api/ao-messages` | `nyeMeldinger`, `nyeVarsler` |
| `POST /api/ao-private-sites` | `sites[]`, `needsLogin` |
| `POST /api/ao-projects` | `projects[]`, `needsLogin` |
| `GET /api/ao-areas` | liste |
| `POST /api/ao3-import` | `success`, `code` |
| `POST /api/medobs-load` | `list[]` |
| `GET /api/push-public-key` | `publicKey`, `aoMeldinger` |
| `POST /api/tale-kommando` | `ok`, `error` |
| `POST /api/log-export` | `ok` |

**Frontend-kroker skallet bruker:**
- Knapper i `index.html` som snarveiene på app-ikonet trykker på: `#loc-btn`, `#loc-change-btn`, `#loc-map-btn`, `#loc-pinned-map-btn`, `#tale-knapp`. Snarveien «sendt» åpner `/sendt.html`.
- `localStorage`-nøkkelen `fugleobservasjoner_v1` (`storage.js`). Skallet vibrerer når lista blir lengre.
- `push-varsel.js` bruker `navigator.serviceWorker.ready`, `pushManager.getSubscription/subscribe` og `Notification.requestPermission`. `app-push.js` (fra `../app-bro`) bytter dem ut med native push.
- Hver side i `public/*.html` har `<head>`, der `hent-web.sh` setter inn skallet.
- `window.__ENKEL_AO_API_BASE` (satt av `hent-web.sh`) leses av `offentligOpphav()` i `utils.js`, slik at delings- og fellestur-lenker peker på serveren og ikke på `capacitor://localhost`. Mangler den, brukes `https://ao.efugl.no`. Virker fra appversjonen etter 1.0.1: 1.0.0 og 1.0.1 lager døde lenker.

## enkel-ao-ios 1.0.2

Bruker API-et som 1.0.0. Ny frontend-krok: snarveien «naermeste» (Siri: «Bytt til nærmeste lokasjon») åpner `/index.html?lokasjon=naermeste`, som `velgNaermesteFraUrl` i `main.js` håndterer.

## enkel-ao-ios 1.1.0

Tar i bruk arbeidsliste-overføringen, som `/api/v1/arbeidsliste-overforing` med `X-App`. Serveren godtar den bare fra egen nettside og fra appens faste opprinnelse `capacitor://localhost` (`_IOS_ORIGIN` i `server.py`), aldri `*`.

| Endepunkt | Leser |
|---|---|
| `GET …/status` | `aktiv` |
| `POST …/innlogging` | `sesjon` (`token`, `eier`, `utloperTs`), `error` |
| `GET …`, `POST …` | `kopi` (`null` = ingen) |
| `GET …/innhold` | `kopi`, `liste` |
| `POST …/slett`, `POST …/logg-ut` | status, `error` |
| `POST /api/ao-my-sightings` med `{mode: 'ao3', username, password, days}` | som før, pluss `degradert` og `utenDetaljer` (`tests/test_ao3_sightings.py`) |

Preflight må tillate `Authorization`, `Content-Type`, `X-Arbeidsliste-Kopi` og `X-App`. Låst av `test_iphone_appen_slipper_inn_fra_sin_faste_opprinnelse`.

## enkel-ao-ios 1.2.0, 1.2.1 (1.2.1 har bare nytt nyhetsvindu, API-bruken er uendret)

Første versjon som går over til AO 3 av seg selv (`docs/ao2-ao3-modus.md`). Bruker alt fra 1.1.0, og i tillegg: `varig` og `borte` i `GET /api/ao-status`, `feilet` i `POST /api/ao-my-sightings`, `arbeidslisteEier` inn og koden `ao3_feil_eier`, `ukjentMedobservator`, `imagesFailed` og `merkeUtelatt` ut i `POST /api/ao3-import`, `mode: 'ao3'` inn i `POST /api/ao-search-observers`, `/api/ao-my-species-stats`, `/api/ao-my-species-list`, `/api/ao-messages`, `/api/ao-messages-preview`, `/api/ao-conversation-latest`, `/api/ao-notifications-preview`, `/api/ao-projects`, `/api/ao-queue-count`, `/api/ao-create-site`, `/api/ao-sighting-details`, `/api/ao-sighting-save`, `/api/ao-delete-sighting`, `/api/ao-coobserver-setup`, `/api/ao-upload-image` og `/api/ao-meldingsvakt-paa`, `POST /api/ao-fornavn` (nytt, `fornavn`, `null` = vet ikke), `POST /api/ao-rarity` (i tillegg til `GET`), og `mode: 'ao3'` inn i overføringens `/innlogging`.

| Endepunkt | Leser |
|---|---|
| `GET /api/ao-status` | `nede`, `varig`, `borte` |
| `POST /api/ao-fornavn` | `fornavn` (`null` = vet ikke), `needsLogin` |
| `POST /api/ao-rarity` | `warning` (`Header`, `Body`), tomt objekt = ingen varsel |
| `POST /api/ao-login` med `mode: 'ao3'` | `success`, `via`, `sites[]`, `code` |
| `POST /api/ao3-import` | som før, pluss `ukjentMedobservator`, `imagesFailed`, `merkeUtelatt` |
| Endring, sletting og bilde med `mode: 'ao3'` | samme form som med AO 2 |

Formen er låst i `tests/test_ios_kontrakt.py`, `test_ao3_oppslag.py`, `test_ao3_endre.py` og `test_ao3_import.py`.

## enkel-ao-ios 1.3.0 (web-kode fra v1.85.0)

To tall i Dynamic Island og på låseskjermen (`docs/lomme.md`). Skallet bruker:

| Endepunkt | Leser / sender |
|---|---|
| `GET /api/lomme` | `tavler[]` (`id`, `navn`, `innhold`, `slutterTs`), `standard` (ID eller `null`), `egne[]` (`id`, `navn`, `kort`, og enten `hva` + `periode` eller `sti` + `felt`; `navnEn`/`kortEn` valgfrie), `standardEgne[]`, `forvalgt` |
| `POST /api/lomme-abonner` | sender `enhet`, `tavle`, og `startToken` eller `token` |
| `POST /api/lomme-avslutt` | sender `enhet` |
| Push til Apple | `attributes-type: LommeAttributes`, `attributes` (`kilde`, `startet`), `content-state` = `innhold`: `tittel`, `venstre`, `hoyre` (`navn`, `kort`, `tall` som **streng**, valgfritt `farge`, `ikon`), valgfritt `undertekst`, `utlopt` |

Feltene i `content-state` kan ikke fjernes eller bytte type: da slutter tallene å oppdatere seg i det stille på alle telefoner som har versjonen. Egne tall med `sti` leses med `postAoMedFornyelse` i `api.js`, og feltet må være et tall. Skallet leser `fugleobservasjoner_v1`, `sent_observations_v1` og `fellesturMirror_v1` i `localStorage`, og setter valget inn etter lenken til `/varsler.html` på `settings.html`.

## enkel-ao-ios 1.4.0 (web-kode fra v1.86.0)

Som 1.3.0, pluss ett valgfritt felt i `innhold`/`content-state`: `rader[]` med `navn` og `tall` (**strenger**), valgfritt `farge` og `ikon`. Inntil fire vises som kolonner i stedet for `undertekst`. 1.3.0 hopper over feltet, så `undertekst` må sendes i tillegg så lenge 1.3.0 er i bruk.

Et trykk på tallene åpner stien i det valgfrie feltet `lenke` (streng) i `innhold`/`content-state`. Den må peke på en side som finnes i appen, i dag `/tavle.html?id=…`. Skallet bruker `aoSendingPagar()` i `export-operations.js` for ikke å avbryte en sending.

| Endepunkt | Leser |
|---|---|
| `GET /api/lomme-side?id=…` | `side` (`null` = ukjent tavle): `navn`, `innhold`, `slutterTs` (tall eller `null`), `oppdatertTs`, `grupper[]` (`navn`, `arter[]` med norske navn, valgfritt `navnEn`, `farge`) |

`POST /api/logview` og `POST /api/log-export` tar imot `deviceId` (32 heksadesimale tegn fra `localStorage`, `enhetsId()` i `utils.js`). Feltet er valgfritt: versjonene over sender det ikke, og føres da uten enhets-ID.

## enkel-ao-ios 1.5.0 (web-kode fra v1.90.0)

Bruker API-et som 1.4.0. To nye funksjoner i skallet:

- **Deling fra Bilder** (`docs/delt-bilde.md`). Frontend-krok: `sessionStorage`-nøkkelen `delteBilder_v1` (`[{url, tatt}]`) og hendelsen `deltebilder:nye`, som `/sendt.html` leser. Skallet bruker også `#ao-direct-btn` og `aoSendingPagar()` i `export-operations.js` for ikke å avbryte en sending.
- **Påminnelse kl. 20 om usendte funn** (`skall/app-paaminnelse.js`), av som standard. Leser `fugleobservasjoner_v1` og `sentTs`, og setter bryteren inn etter `#typer` på `varsler.html`. Varselet lages på telefonen, uten serveren.
