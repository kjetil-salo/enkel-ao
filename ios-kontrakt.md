# iOS-kontrakt

iPhone-appen (`../enkel-ao-ios`) har web-koden fra `public/` **frosset inne i seg** fra den dagen den ble sluppet. Versjoner som ligger ute hos brukerne kaller API-et slik det så ut da. Backenden er felles for web og app, så API-et må forbli bakoverkompatibelt.

`tests/test_ios_kontrakt.py` sjekker det som står her. Den kjøres med resten av pytest, også av `deploy-staging-pi.sh`.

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
| `GET /api/app-status` | `minVersjon` (streng, `x.y.z`), `oppdaterUrl` (streng, kan være tom). **Må aldri endre form.** |
| CORS | Appen kjører fra `capacitor://localhost`. Preflight må tillate `X-App`, og JSON-svar har `Access-Control-Allow-Origin: *` |

## enkel-ao-ios 1.0.0

Appen er hele web-appen, så den bruker alle `/api/`-endepunktene frontenden kaller (liste og felter i `CLAUDE.md`, «Request Routing»). Testene låser formen på svarene appen leser når AO ikke svarer eller brukeren er utlogget:

| Endepunkt | Leser |
|---|---|
| `POST /api/ao-login`, `/api/share`, `/api/feedback` | ved feil: `error` (streng) |
| `POST /api/ao-my-sightings` | `sightings[]`, `total`, `truncated`, `needsLogin` |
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
