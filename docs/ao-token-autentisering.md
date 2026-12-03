# ⚠️ KORREKSJON 9 (2026-12-01): serveren lagrer ikke lenger AO-passord

**Endring:** passordfallbacket (steg 2 i `_full_relogin`) er fjernet sammen med
`_save_credentials`, `_load_credentials` og `credentials.json`. `_slett_gammel_passordfil()`
sletter fila ved første oppstart og logger bare antall brukere.

**Grunnlag (prod 22.11–01.12, eierens egen konto holdt utenfor):** token-fornyelsen klarte
seg alene for 66 av 70 brukere som trengte ny innlogging. Passordet reddet 4 hendelser på
3 brukere; to av dem var dobbeltkallet som korreksjon 8 retter.

**Hva som skjer nå når AO avviser tokenet:** `[AUTH-RELOGIN-RESULT] Fornyelse mislyktes …
— bruker må logge inn manuelt`, og serveren svarer `needsLogin`. Klienten
(`loggInnMedLagretLegitimasjon()` i `public/js/api.js`) logger da inn på nytt med passordet
som evt. er lagret lokalt på enheten. Bare brukere uten lokalt lagret passord må skrive det.

**Uendret:** `login_to_ao(..., bind_token=..., diskret=...)` beholder signaturen (bind_token
har ingen virkning), så meldingsvakten på push-branchen ikke må endres. `/api/ao-refresh`
går nå via `_full_relogin` og deler gjenbruks-cachen fra korreksjon 8.

**Logging å måle på:** `[AUTH-RELOGIN-REQUIRED]`, `[AUTH-RELOGIN-RESULT]` (vellykket /
«bruker må logge inn manuelt»), `[AUTH-RELOGIN-GJENBRUK]`, og manuelle innlogginger
`[AO-LOGIN] Vellykket … (reason=…)` / `[AO-LOGIN] Innlogging avvist`.

---

# ⚠️ KORREKSJON 8 (2026-12-01): samme token kom inn to ganger — den andre ble avvist av AO

**Funn i prod (22.11–01.12, eierens egen konto holdt utenfor):** passordfallbacket reddet 4
hendelser på 3 brukere. To av dem var samme telefon som sendte to forespørsler med SAMME
logintoken ett sekund fra hverandre. Første fornyelse lyktes og roterte tokenet; den andre
kom med det gamle og ble avvist av AO. Innenfor én side samler `fetchAndCachePrivateSites()`
slike kall til ett, så mønsteret betyr to sideinnlastinger: den første ble forlatt mens
svaret med det nye tokenet var på vei, og telefonen fikk det aldri.

**Rettelse:** `_full_relogin()` husker utfallet kort (`_fornyelser` i `src/api_handlers.py`),
nøklet på sha256 av innkommende token + klient-IP (brukernavn er fjernet fra nøkkelen
etter at passordfallbacket ble fjernet i korreksjon 9):
- Vellykket fornyelse gjenbrukes i 60 s (`_FORNYELSE_TTL_SEK`): andre forespørsel får samme
  nye token og cookie uten et nytt AO-kall.
- Eksplisitt avvist fornyelse huskes i 15 s (`_FORNYELSE_FEIL_TTL_SEK`), så forespørsler som
  ventet ikke prøver AO hver for seg. Tidsavbrudd og nettverksfeil huskes ikke.
- Én lås per nøkkel: samtidige forespørsler med samme token venter på hverandre.
- Gjenbruk logges som `[AUTH-RELOGIN-GJENBRUK]`, ikke `[AUTH-RELOGIN-RESULT]`, så
  RESULT/REQUIRED-tellingen fra korreksjon 5–7 er sammenlignbar som før.

**Verifisert mot ekte AO 01.12.2026 (testkonto, kun lesekall):** samme token to ganger og to
parallelle kall ga ett AO-kall og samme roterte token; etter omstart (tom cache) avviste AO
de brukte tokenene, mens det nyeste fortsatt kunne fornyes. Kjeden brytes ikke.

**Avveining:** et token AO allerede har rotert bort, gir en gyldig sesjon i inntil 60 s til,
fra samme IP. IP-skillet gjelder trafikk via Cloudflare; tailnet/LAN ser likt ut.

**Dekker også `/api/ao-refresh`:** fra korreksjon 9 går ruten via `_full_relogin()` og
deler cachen med resten av appen, også når brukernavn ikke sendes med.

---

# ⚠️ KORREKSJON 7 (2026-11-20): rå aggregert revival-rate undervurderer fiksen — «dødfødte» pre-fiks-tokens må flushes først

> **Deployet 20.11.2026 (uten versjonsbump — ren backend-logging, ingen atferdsendring):**
> `src/api_handlers.py`s `_full_relogin()` logger nå `logintoken=<mask_token(...)>` på selve
> `AUTH-RELOGIN-REQUIRED`-linjen (tidligere kun synlig på DEBUG, usynlig i prod), og
> `nytt logintoken: <mask_token(...)>` på passord-fallbackets suksesslinje (tidligere kun
> logget for steg-1-revival, ikke for steg-2/fallback-stien). `mask_token()` er deterministisk,
> så «token inn» på én linje kan nå sammenlignes direkte mot «token ut» på en tidligere linje
> for samme bruker, uten å lagre selve tokenet noe sted.
>
> **Hvorfor:** produksjonsmåling av korreksjon 6 sin rotasjonsfiks (`ad683e2`/v1.60.31, live fra
> Pi-restart 19.11 kl. 19:44:10 — FØR selve git-commit-tidspunktet 20:43:19 samme kveld, siden
> `update-ao-pi.sh` synker arbeidskatalogen og ikke git-historikken) viste `user_id=308629`
> (bnygard@gmail.com) feile token-revival på ALLE ~8 registrerte sykluser fra 08.11 til og med
> 20.11 kl. 09:08 — alltid reddet av passord-fallback. Først på NESTE syklus (20.11 kl. 13:51)
> lyktes ren revival for ham, første gang i hele loggen.
>
> **Tolkning:** han satt med et token som allerede var «brukt opp» FØR rotasjonsfiksen gikk
> live, og fikk ikke noe nytt token før ÉN siste fallback-runde (09:08, etter at fiksen var
> live) ga ham et ferskt, rotert token — som fungerte på selve neste forsøk. Dette er et
> **overgangsmønster for brukere med pre-fiks-tokens, ikke en gjenværende feil**: rå aggregert
> revival-rate blander derfor en krympende «dødfødt»-kohort med en voksende fersk-kohort.
>
> **Riktig mål fremover:** revival-raten BLANT brukere som allerede har mottatt minst ett
> rotert token etter fiksen — ikke totalraten over alle brukere. Den nye loggingen gjør denne
> kohort-filtreringen mulig uten manuell logg-arkeologi per bruker. Se
> `[[project_ao_token_revival_faktisk_rate]]` i Claude sitt minne for full måleserie og
> metodikk.

# ⚠️ KORREKSJON 6 (2026-11-19): en vellykket stille revival gir et NYTT logintoken — koden kaster det

> **Mulig vei til å fjerne passordlagringen helt.** Kontrollert eksperiment mot ekte AO med
> testkontoen `kjetil-test@vikebo.com` (frittstående skript, samme kall som
> `_refresh_with_logintoken()` under — ikke en del av appen eller testsuiten), kjørt 19.11.2026:
>
> 1. Fersk innlogging → token A.
> 2. Stille revival med A → **lyktes**, og AO sendte et **helt nytt, rotert `logintoken`**
>    tilbake i responsen — ikke bare en ny `.ASPXAUTHNO`.
> 3. Samme (opprinnelige) token A på nytt → **feilet** som forventet (bekrefter engangsbeviset i
>    korreksjon 5 under), og A kom uendret tilbake — ingen ny sjanse på det tokenet.
> 4. Token B (det nye fra steg 2) → **lyktes også**, og ga et **enda et nytt** rotert token (C).
>
> Dette er altså IKKE «ett gratis forsøk per innlogging, så passord for alltid» (naturlig
> lesning av korreksjon 5) — det er en **rullerende kjede**: hver vellykket revival låser opp
> nøyaktig én til. `_refresh_with_logintoken()` leser i dag kun `.ASPXAUTHNO` fra
> cookie-jaren og kaster alt annet, inkludert dette roterte logintokenet. Fanges det opp og
> sendes til klienten (samme mønster som `refreshed_auth_cookie` allerede bruker for
> `.ASPXAUTHNO`, se `public/js/location.js`), kan kjeden i prinsippet fortsette via token alene,
> uten noe lagret passord.
>
> **Oppfølgingseksperiment (19.11.2026, ~30 min senere, samme testkonto):** fersk innlogging →
> revival umiddelbart (lyktes, ga rotert token) → **ventet 30 ekte minutter** → revival med det
> roterte tokenet (**lyktes også**, ga enda et nytt rotert token). Kjeden holder altså ikke bare
> i rask rekkefølge, men over et reelt tidsintervall.
>
> **Ikke bevist ennå:**
> - Om kjeden holder over LENGRE realistiske intervaller (timer/dager/uker mellom hver reelle
>   cookie-utløpshendelse) — kun 30 min er testet med reell tid så langt.
> - Om AO resetter kjeden uavhengig av bruk (f.eks. etter et visst antall dager, eller ved
>   flere parallelle enheter som ruller samme konto sitt token forskjellig).
> - Produksjonsraten etter at implementeringen under er deployet: samme metodikk som
>   korreksjon 5 (grep i `/data/logs/fugleobs.log` etter deploy, sammenlign suksessrate over tid).
>
> **Implementert i arbeidskopien (19.11.2026), ikke committet/deployet ennå.**
> `_refresh_with_logintoken()`, `_full_relogin()` og `_ensure_auth()` returnerer nå også det nye
> logintokenet, propagert gjennom alle fire silent-reauth-endepunktene
> (`fetch_ao_autocomplete`, `handle_ao_private_sites`, `handle_ao_sites_search`, `get_ao_rarity`)
> som `refreshedLoginToken`/`refreshed_login_token` i HTTP-responsen. Frontend
> (`api.js`, `rarity.js`, `autocomplete.js`, `ao-direct.html`) oppdaterer `ao_tokens.loginToken`
> via delt `oppdaterAoTokensFraRespons()`. 804 pytest + 542 vitest grønt. Se
> `[[project_ao_token_revival_faktisk_rate]]`
> i Claude sitt minne for måleserien dette bygger videre på.

# ⚠️ KORREKSJON 5 (2026-11-18): rotårsaken til at logintoken-revival ALDRI lyktes i prod er funnet

> **Oppdaterer korreksjon 2 under, som trodde URL-fiksen (`/LogOn?ReturnUrl=X`) løste saken.**
> Prod-måling 2 måneder etter URL-fiksen (16.09→18.11.2026) viste fortsatt 0 suksesser av
> 1161 forsøk — kun passordfallbacket holdt appen oppe. Se `[[project_ao_token_work_status]]`
> i Claude sitt minne for hele måleserien.
>
> **Rotårsak, verifisert empirisk mot ekte AO med testkontoen `kjetil-test` (standalone
> httpx-skript, isolert fra appen):** AO gir et `logintoken` **nøyaktig ÉN** vellykket stille
> revival — deretter avviser AO alle senere forsøk med samme (uendrede) tokenverdi, uansett
> headere. Dette i seg selv var ikke problemet. Det faktiske problemet: **`_ensure_auth()`
> kaller TO funksjoner FØR `_refresh_with_logintoken()` i det hele tatt får sjansen** —
> `_sliding_expiration()` og `_is_cookie_expired()` — og BEGGE sendte `logintoken`+
> `logintoken_ssl` SAMMEN MED den utløpte `.ASPXAUTHNO` til `/User/MyPages`. Det er nøyaktig
> kombinasjonen korreksjon #3 lenger ned (juli 2026) allerede hadde dokumentert som forbudt
> («Ingen `.ASPXAUTHNO` må sendes: en gammel/død cookie kortslutter auto-login») — men ingen
> koblet dette til at de to «sjekk om utløpt»-funksjonene gjorde nøyaktig det, og at AO i
> tillegg bruker opp tokenets engangs-revival ved selve forsøket, selv når forsøket feiler.
> Kjeden var altså: sliding expiration brenner tokenet (feiler, korrekt oppdaget) →
> is-cookie-expired brenner det en gang til (feiler, korrekt oppdaget) → den rene,
> url-fiksede `_refresh_with_logintoken()` møter et allerede dødt token og feiler garantert.
>
> Bevist med et isolert, kontrollert eksperiment (fersk `kjetil-test`-logintoken for hvert
> steg, se scratchpad-skript kjørt 18.11.2026):
> 1. Fersk token, RENT revival-forsøk direkte → **suksess** (bekrefter at url-fiksen i seg
>    selv er riktig).
> 2. Fersk token, samme rene forsøk gjentatt 2 ganger på rad → kun forsøk #1 lykkes, #2 og #3
>    feiler identisk — bekrefter engangs-semantikken.
> 3. Fersk token, simuler `_sliding_expiration()`s eksakte kall (død `.ASPXAUTHNO` + logintoken
>    sammen) → feiler som forventet — SÅ et rent revival-forsøk med samme token → **feiler
>    også**, selv om tokenet aldri hadde vært brukt til noe ekte før.
> 4. Samme som 3, men med `logintoken` FJERNET fra sliding-sjekken → sliding-sjekken oppdager
>    fortsatt korrekt at sesjonen er utløpt → det påfølgende rene revival-forsøket **lykkes**.
>
> **Kodefiks (2026-11-18):** `_sliding_expiration()` og `_is_cookie_expired()`
> (`src/api_handlers.py`) sender nå KUN `.ASPXAUTHNO`+`AcceptCookies` — aldri
> `logintoken`/`logintoken_ssl`. `login_token`-parameteren beholdes i signaturen (kalt fra
> `_ensure_auth()`) men brukes ikke lenger i disse to funksjonene. Verifisert end-to-end mot
> ekte `_ensure_auth()` med en død auth-cookie + fersk `kjetil-test`-logintoken: revival lykkes
> nå via logintoken, ikke passordfallback. Alle 628 pytest grønne. **Ikke deployet til Pi ennå
> ved skrivende stund** — vent på naturlige relogin-hendelser i prod-loggen etter deploy for å
> bekrefte at suksessraten faktisk endrer seg fra ~0 % til noe betydelig (se
> `[[project_ao_token_work_status]]` for måleoppskriften).

# ⚠️ KORREKSJON 4 (2026-11-09): passordfallbacket ga sesjon til hvem som helst med et brukernavn

> `_full_relogin()` slo opp det lagrede passordet på brukernavnet klienten sendte i
> `X-AO-Username`, uten å kreve noe mer. `GET /api/ao-sites?lat=59&lon=10` med
> `X-AO-User-Id: 1` og `X-AO-Username: <offer>` fikk serveren til å logge inn som offeret og
> sende den ferske `.ASPXAUTHNO` tilbake i `refreshedAuthCookie` — en AO-sesjon for en annen
> bruker, bare ved å kjenne brukernavnet.
>
> **Kodefiks (2026-11-09):** hver rad i `credentials.json` har nå `tokens`, SHA-256 av
> logintokenene klienten fikk fra innlogginger med passordet (maks 10, én per enhet).
> `_load_credentials(username, login_token)` utleverer passordet bare når klienten viser fram et
> av dem. Den som har brukerens logintoken, får ikke noe nytt: tokenet gir sesjon gjennom
> husk-meg-revival uansett. Klienten lagrer aldri et rotert logintoken (kun det fra
> `/api/ao-login`), så tokenet den sender, er det samme som ble bundet.
>
> **Ved oppstart fjernes rader uten `tokens`** (`_migrate_credentials_file()`); de kan aldri
> brukes igjen, og passordene i dem var bare en risiko. Første gang revival feiler for en slik
> bruker etter oppdateringen, må hen logge inn på nytt (klienten gjør det selv med lagret
> passord der `loggInnMedLagretLegitimasjon()` brukes). Den nye innloggingen lager en bundet rad.
>
> Se etter misbruk i `/data/logs/fugleobs.log`: «klienten sendte ingen logintoken» rett før
> «Credentials-relogin vellykket». Appen sender alltid logintoken.

# ⚠️ KORREKSJON 3 (2026-09-16): passordfallback var nesten helt ødelagt (feil nøkkel)

> **Uavhengig av korreksjon 2 rett under.** Mens vi gravde i hvorfor selve token-fornyelsen
> feiler, oppdaget vi et STØRRE, separat problem: passord-**fallbacket** (sikkerhetsnettet som
> skulle redde situasjonen når logintoken-revival feiler) fungerte i praksis nesten aldri for
> noen bruker — uavhengig av korreksjon 2 sin fiks.
>
> Årsak: `_load_credentials`/`_save_credentials` (`src/api_handlers.py`) brukte AOs "user_id"
> (prefikset i `logintoken`-cookien, `<tall>:<hash>`) som lagrings-/oppslagsnøkkel. Vi antok
> dette var en STABIL AO-kontoidentifikator. Verifisert i produksjonsdata (`/data/credentials.json`
> på Pi-en, akkumulert siden mai 2026): én og samme konto hadde **309 forskjellige
> "user_id"-nøkler**, alle med nøyaktig samme passord — AO gir et NYTT tall nesten hver gang man
> logger inn med passord, selv for samme konto. Totalt i filen: 1760 rader, kun 40 unike
> brukernavn. Siden klienten aldri overskriver en allerede satt `ao_tokens.userId`
> (`public/js/api.js`, kommentar «Behold eksisterende userId/mapUserId hvis satt»), ble hver
> klient låst til SITT første tilfeldige tall, mens serverens oppslag nesten aldri traff en av
> de stadig voksende foreldreløse radene.
>
> **Kodefiks (2026-09-16, v1.53.4):** Nøkkelen er nå **brukernavn** (case-insensitive), ikke
> `user_id`. Klienten sender nå `X-AO-Username` (fra `localStorage.ao_username`) i tillegg til
> de tre eksisterende AO-headerne. `_full_relogin`/`_ensure_auth` og alle fire kallstedene
> (`handle_ao_sites_search`, `handle_ao_private_sites`, `fetch_ao_autocomplete`, `get_ao_rarity`)
> tar nå imot og videresender `username`. En engangsmigrering (`_migrate_credentials_file()`,
> kjøres automatisk ved serveroppstart) konverterer den gamle filen til det nye formatet og
> slår sammen duplikate rader per bruker. `user_id` brukes fortsatt i logglinjer for sporing,
> men ALDRI lenger som lagrings-/oppslagsnøkkel.

# ⚠️ KORREKSJON 2 (2026-09-16): riktig URL er /LogOn?ReturnUrl=X, ikke bar «/»

> **Denne seksjonen oppdaterer korreksjonen fra 2026-07-03 rett under.** Juli-korreksjonen
> beviste at logintoken-revival virker, men konkluderte samtidig — feilaktig — at man må treffe
> bar forside «/» og unngå beskyttede sider fordi de «kortslutter» revival ved å redirecte til
> /LogOn. Produksjonsmåling (20. juli–15. sept 2026) viste at denne tilnærmingen nesten aldri
> virker i praksis: 531 relogin-forsøk, kun 1 vellykket.
>
> En kontrollert test 2026-09-15 (ekte, 18 sekunder gammelt logintoken, sendt mot bar «/» fra
> server) feilet likevel — det avkreftet en hypotese om at logintoken var «brukt opp», og pekte
> mot at selve MÅLET for kallet var feil, ikke tokenets ferskhet.
>
> Løsningen ble funnet 2026-09-16 ved å observere en ekte, innlogget Chrome-nettleser etter et
> døgns inaktivitet: en beskyttet side redirectet til nettopp `/LogOn?ReturnUrl=<original-side>`,
> og sesjonen ble gjenopprettet HELT STILLE der — ingen innloggingsskjema vist, ingen passord
> sendt. Det er altså IKKE sant at beskyttede sider «kortslutter» husk-meg-logikken — poenget er
> å FØLGE redirect-kjeden til `/LogOn?ReturnUrl=X` (med `logintoken`+`logintoken_ssl`, ingen
> `.ASPXAUTHNO`), ikke å unngå den ved å treffe en anonym side.
>
> **Kodefiks (2026-09-16):** `_refresh_with_logintoken()` (`src/api_handlers.py`) og
> `_handle_ao_refresh_post()` (`server.py`) treffer nå
> `https://www.artsobservasjoner.no/LogOn?ReturnUrl=%2fUser%2fMyPages` i stedet for bar `/`.
> Passordfallback (`_full_relogin()` → lagrede credentials) er urørt og fungerer fortsatt som
> sikkerhetsnett hvis den nye revival-mekanismen likevel skulle feile.

# ⚠️ KORREKSJON (2026-07-03): logintoken KAN gjenopprette sesjon

> **Denne seksjonen opphever den tidligere konklusjonen lenger ned om at
> «logintoken ikke kan fornye/gjenopprette .ASPXAUTHNO».** Grundig testing mot
> AO 2026-07-03 beviste det motsatte — den tidligere testingen brukte feil URI
> og sendte en ugyldig .ASPXAUTHNO med.

## Bevist «husk meg»-revival-mekanisme

`logintoken` (+`logintoken_ssl`) er AO sin «husk meg»-token med **~1 års levetid**.
Den **kan** gi en fersk `.ASPXAUTHNO` — altså langvarig sesjon uten lagret passord —
men **kun** under disse betingelsene (alle påkrevd, verifisert empirisk):

1. **Rett URI: forsiden `/`.** Den er ikke `[Authorize]`-beskyttet, så AO sin
   auto-login kjører. Beskyttede sider (`/User/MyPages`, `/SubmitSighting/Report`)
   redirecter til `/LogOn` **før** husk-meg-logikken kjører → revival umulig der.
2. **`logintoken_ssl=1` må sendes.** Uten flagget skjer ingen revival.
3. **Ingen `.ASPXAUTHNO` må sendes.** En gammel/død auth-cookie kortslutter
   auto-login (AO avviser den og hopper over husk-meg).

Verifisert: `GET /` med kun `logintoken`+`logintoken_ssl` gir fersk `.ASPXAUTHNO`
som gir ekte tilgang til `/User/MyPages`.

### Kodefiks (2026-07-03)
- `_refresh_with_logintoken()` traff tidligere `/User/MyPages` (beskyttet) → 0/19
  suksess i prod. Endret til å treffe `/` uten `.ASPXAUTHNO`. Virker nå.
- `_sliding_expiration()` returnerte `/LogOn`-logout-cookien som «fornyelse»
  (sjekket `new_auth` før `/LogOn`-redirect) → returnerte en død cookie og hoppet
  over relogin. `/LogOn`-sjekken kjøres nå først.
- `_handle_ao_refresh_post()` (server.py) bruker nå `/` uten `.ASPXAUTHNO`.

### Målt sesjons-timeout
`.ASPXAUTHNO` (SESSION-scope cookie) overlevde **>77 min urørt**, men var **død
etter ~22t** urørt. Reell timeout er altså mange timer (ikke ~30 min som antatt
tidligere). Den reelle årsaken til token-tap er natt/time-lange gap — som nå
dekkes av logintoken-revival.

---

# Oppsummering (2026-02-03, oppdatert)

## NY LØSNING: Innlogging med brukernavn/passord (2026-02-03)

Vi har nå implementert innlogging via brukernavn/passord som gir oss:
- **Automatisk token-fornyelse**: Backend logger automatisk inn på nytt når session utløper
- **Ingen manuell token-kopiering**: Brukeren trenger bare oppgi brukernavn/passord én gang
- **Langtidsvarende sesjon**: Så lenge credentials er lagret, fornyes sesjonen automatisk

### Ny flyt
1. Bruker oppgir brukernavn + passord på ao-direct.html
2. Backend (`/api/ao-login`) logger inn mot AO og returnerer:
   - `.ASPXAUTHNO` (auth cookie, session-scope)
   - `loginToken` (session-scope, kun for "husk meg")
   - `userId`
3. Tokens lagres i localStorage
4. Ved API-kall som krever auth, brukes tokens automatisk
5. Hvis auth feiler, logger backend automatisk inn på nytt (auto-relogin)

### Sikkerhet
> ⚠️ **FORELDET** — credentials lagres på disk (`/data/credentials.json`, docker-volum) og
> overlever restart. Fra 09.11.2026 er hver rad bundet til logintokenet den ble lagret med,
> se korreksjon 4 øverst i dette dokumentet.

- ~~Credentials lagres kun i minnet på backend (ikke på disk)~~
- ~~Credentials fjernes ved server-restart~~
- For produksjon med flere brukere: bør vurdere kryptering av localStorage

---

## Hvordan AO fungerer (2026-02-03, testet)

> ⚠️ **DELVIS FORELDET** — påstandene om at «logintoken kun er husk-meg / ikke
> kan gjenopprette session» er motbevist. Se korreksjonsseksjonen øverst i doc-en.

- AO bruker ASP.NET Forms Authentication med sliding expiration for autentisering.
- `.ASPXAUTHNO` er en kryptert session-cookie, ikke lesbar eller base64-dekoderbar for klienten.
- `logintoken` er kun for "Husk meg"-funksjon ved manuell innlogging, ikke for API-autentisering.
- **Sliding expiration:** AO fornyer kun `.ASPXAUTHNO` hvis den fortsatt er gyldig og nær utløp, og kun ved API-kall eller besøk på AO-sider. Hvis cookien er utløpt, hjelper det IKKE å sende logintoken – AO gir ikke ny session.
- **Utløpt/invalidert cookie kan ikke fornyes** – da kreves ny innlogging via /LogOn (enten manuelt eller med POST mot AO).
- **logintoken kan ikke konverteres til .ASPXAUTHNO programmatisk** – det finnes ingen endpoint eller API som gir ny session basert på logintoken alene. Probing med logintoken (også sammen med .ASPXAUTHNO) gir aldri ny session etter utløp.
- **Session restore i nettleser** gir illusjon av langvarig innlogging, men er ikke token-basert. Dette er kun fordi nettleseren husker session-cookies hvis den ikke lukkes helt.

## Vår løsning

### Token-flyt
1. Bruker logger inn manuelt på AO og kopierer logintoken, userId og .ASPXAUTHNO til appen (via ao-direct.html).
2. Tokens lagres i localStorage som et JSON-objekt: { userId, loginToken, authCookie }.
3. API-kall fra frontend sender tokens til backend.
4. Backend (server.py/api_handlers.py):
  - Bruker tokens til å hente private lokaliteter fra AO.
  - Prøver sliding expiration: gjør GET til AO-side for å forlenge .ASPXAUTHNO hvis det er >10 min siden sist.
  - Logger alle relevante steg, inkludert om Set-Cookie finnes i responsen.
  - Hvis AO returnerer ny .ASPXAUTHNO, sendes denne til frontend og lagres i localStorage.
  - Hvis AO ikke returnerer ny cookie, men eksisterende cookie fortsatt er gyldig, får bruker fortsatt private data.
  - Hvis AO returnerer redirect til /LogOn eller ingen private site-IDs, er cookien utløpt/invalidert.

### Debugging og logging
- Logger tydelig når sliding expiration forsøkes, og når ny cookie mottas (med ######-linje).
- Logger alle Set-Cookie-headere fra AO.
- Logger om private site-IDs faktisk hentes (viser at token er gyldig).

### Begrensninger og erfaringer
- Sliding expiration fungerer **kun** for gyldige sessions. Hvis `.ASPXAUTHNO` er utløpt, hjelper det ikke å sende logintoken + logintoken_ssl – AO gir ikke ny session.
- **logintoken kan IKKE konverteres til .ASPXAUTHNO programmatisk** – selv med logintoken_ssl=1.
- Frontend og backend håndterer oppdatering av tokens i localStorage automatisk når ny cookie mottas.
- logintoken og .ASPXAUTHNO er ikke lesbare eller base64-dekodet – de er kun "nøkler" mot AO.
- **Langvarig sesjon er NÅ mulig** via brukernavn/passord auto-relogin (implementert 2026-02-03).

## Oppsummert
- Vi har implementert **brukernavn/passord auto-relogin** som gir langvarig sesjon uten manuell token-kopiering.
- Sliding expiration fungerer kun for gyldige sessions – logintoken alene kan ikke fornye utløpt session.
- Når cookien er utløpt, logger appen automatisk inn på nytt med lagrede credentials.
- Manuell token-kopi er fortsatt tilgjengelig som backup-løsning.

# AO Token-autentisering og refresh

## Oversikt

Artsobservasjoner.no bruker ASP.NET Forms Authentication med sliding expiration tokens for autentisering.

## Token-typer

### 1. `.ASPXAUTHNO` (Auth Cookie)
- **Levetid:** ~10-15 minutter
- **Type:** Session cookie med sliding expiration
- **Funksjon:** Hovedautentisering for API-kall
- **Refresh:** AO sender ny cookie i `Set-Cookie`-header når token nærmer seg utløp

### 2. `logintoken`
- **Levetid:** Session-scope (forsvinner når nettleser lukkes helt)
- **Expires-header:** Settes til ~1 år frem i tid, MEN dette er misvisende
- **Funksjon:** Kun "Husk meg" – pre-fyller brukernavn ved neste manuelle innlogging
- **Viktig:** Kan IKKE brukes til å gjenopprette `.ASPXAUTHNO` programmatisk
- **Lagring:** localStorage som `ao_tokens.loginToken`

### 3. `userId`
- **Funksjon:** Brukeridentifikator
- **Lagring:** localStorage som `ao_tokens.userId`

## Lagring i frontend

Tokens lagres i localStorage som JSON-objekt:

```javascript
// Struktur i localStorage
ao_tokens: {
  userId: "12345",
  loginToken: "abc123...",
  authCookie: ".ASPXAUTHNO=xyz789..."
}
```

## Token-flyt

### 1. Bruker logger inn (manuelt på ao-direct.html)
```
Bruker → ao-direct.html → Logger inn på artsobservasjoner.no → Kopierer tokens → Limer inn
```

### 2. API-kall med tokens
```
Frontend → /api/ao-sites?lat=X&lon=Y 
  (med ao_tokens JSON i query param)
    ↓
Server → Dekoder tokens
    ↓
Server → GetSitesGeoJson (curl med -i for headers)
  Headers: Cookie: .ASPXAUTHNO=...; logintoken=...
    ↓
AO API → Returnerer private lokaliteter + evt. ny Set-Cookie
    ↓
Server → Parser Set-Cookie for ny .ASPXAUTHNO
    ↓
Server → Returnerer sites + refreshed_auth_cookie (hvis oppdatert)
    ↓
Frontend → Oppdaterer ao_tokens i localStorage hvis ny cookie
```

### 3. Token refresh
AO sender **kun** ny `Set-Cookie` når:
- Token nærmer seg utløp (sliding expiration)
- Token er fortsatt gyldig men snart utløper

AO sender **ikke** ny cookie når:
- Token er fersk/nylig brukt
- Token allerede er utløpt (da feiler kallet)

## Implementasjonsdetaljer

### Server-side (src/api_handlers.py)

```python
# GetSitesGeoJson bruker curl med -i for å fange headers
cmd = ['curl', '-i', '-s', '-X', 'POST', url, ...]

# Parser Set-Cookie for ny auth cookie
if '< Set-Cookie:' in line or 'Set-Cookie:' in line:
    if '.ASPXAUTHNO=' in line:
        match = re.search(r'\.ASPXAUTHNO=([^;]+)', line)
        if match:
            refreshed_auth_cookie = f'.ASPXAUTHNO={match.group(1)}'
```

### Frontend (public/js/location.js)

```javascript
// Oppdater tokens hvis ny auth cookie mottatt
if (data.refreshed_auth_cookie) {
  const tokens = JSON.parse(localStorage.getItem('ao_tokens') || '{}');
  tokens.authCookie = data.refreshed_auth_cookie;
  localStorage.setItem('ao_tokens', JSON.stringify(tokens));
}
```

## Debugging

### Debug-logging i server.py
```
[DEBUG] ao-sites mottok auth: user_id=True, login_token=True, auth_cookie=True
GetSitesGeoJson: fant 4 private site-IDs
[DEBUG] ao-sites refresh resultat: refreshed_auth_cookie=False
```

### Tolkning av logger
- `refreshed_auth_cookie=False` er **normalt** når token fortsatt er gyldig
- `refreshed_auth_cookie=True` betyr AO sendte ny cookie (token var nær utløp)
- `fant X private site-IDs` bekrefter at autentisering fungerer

## Kjente begrensninger

1. ~~**Manuell innlogging:** Bruker må logge inn på artsobservasjoner.no og kopiere tokens manuelt~~
2. ~~**Sliding expiration:** Hvis bruker er inaktiv >15 min, må de logge inn på nytt~~
3. ~~**Ingen automatisk re-login:** Appen kan ikke automatisk logge inn brukeren~~

**LØST!** Se "Langvarig sesjon" under.

## Feilsøking

### "Mine lokaliteter" viser ikke stjerne (⭐)

1. **Sjekk at tokens er satt:**
   ```javascript
   localStorage.getItem('ao_tokens')
   ```

2. **Sjekk server-logger:**
   - `user_id=True` → userId mottatt
   - `auth_cookie=True` → auth cookie mottatt
   - `fant X private site-IDs` → autentisering fungerer

3. **Sjekk bbox-størrelse:**
   - GetSitesGeoJson bruker `max(size_m / 2, 100)` meter bbox
   - Hvis lokalitet er utenfor bbox, sjekkes ikke eierskap

### Tokens utløper for raskt

- Forventet oppførsel: `.ASPXAUTHNO` utløper etter ~15-30 min inaktivitet
- **Løsning (implementert):** Auto-relogin med lagrede credentials
- Fallback: Bruker kan manuelt logge inn på nytt på ao-direct.html

## API-endepunkter

### `/api/ao-sites`
- **Metode:** GET
- **Parametere:**
  - `lat`, `lon` - Koordinater
  - `size` - Søkeradius i meter
  - `ao_tokens` - JSON-kodet token-objekt (valgfri)
- **Respons:**
  ```json
  {
    "sites": [...],
    "refreshed_auth_cookie": ".ASPXAUTHNO=..." | null
  }
  ```

### GetSitesGeoJson (intern)
- **URL:** `https://mobil.artsobservasjoner.no/api/Site/GetSitesGeoJson`
- **Headers:**
  - `Cookie: .ASPXAUTHNO=...; logintoken=...`
  - `X-CSRF: 1`
- **Body:** JSON med userId og bbox

### ByBoundingBox (intern)
- **URL:** `https://mobil.artsobservasjoner.no/api/Site/ByBoundingBox`
- **Headers:** `X-CSRF: 1`
- **Returnerer:** Offentlige lokaliteter (krever ikke auth)

## Langvarig sesjon - ✅ LØST (brukernavn/passord)

> ⚠️ **FORELDET KONKLUSJON NEDENFOR** — «logintoken kan IKKE fornye/gjenopprette
> .ASPXAUTHNO» ble motbevist 2026-07-03. logintoken-revival mot forsiden «/» virker
> (se korreksjonsseksjonen øverst). Testene under (2026-02) traff feil URI /
> sendte ugyldig .ASPXAUTHNO med, og feilet derfor. Beholdt for historikk.

### Mål (opprinnelig)
Oppnå en sesjon som varer 1 år – slik at bruker bare trenger å logge inn én gang årlig.

### ❌ Konklusjon (testet 2026-02-02 og 2026-02-03) — SE ADVARSEL OVER

**logintoken + logintoken_ssl kan IKKE brukes til å fornye eller gjenopprette .ASPXAUTHNO programmatisk.**

Etter grundig testing fant vi at:

1. **logintoken er KUN for "Remember Me"** – den pre-fyller brukernavn ved neste **manuelle** innlogging (via /LogOn)
2. **.ASPXAUTHNO er den faktiske auth-cookien** – kreves for API-tilgang
3. **Ingen automatisk utveksling** – det finnes ingen endpoint som konverterer logintoken → .ASPXAUTHNO
4. **Probing med logintoken + logintoken_ssl (også sammen med ugyldig .ASPXAUTHNO) gir aldri ny session etter utløp.** Kun eksplisitt POST til /LogOn (med brukernavn/passord) gir ny session.
5. **Sliding expiration returnerer ny .ASPXAUTHNO KUN når eksisterende cookie er gyldig** – ikke når den er utløpt eller mangler.

#### Testbevis

```bash
# Test 1: Forsiden med bare logintoken + logintoken_ssl
curl -s "https://www.artsobservasjoner.no/" \
  -H "Cookie: logintoken=290628:1b468755...; logintoken_ssl=1" \
  | grep -o "Logg inn\|Logg ut"
# Resultat: "Logg inn" (IKKE innlogget)

# Test 2: Beskyttet side med bare logintoken + logintoken_ssl
curl -i -s -L "https://www.artsobservasjoner.no/SubmitSighting/Report" \
  -H "Cookie: logintoken=290745:...; logintoken_ssl=1" \
  | grep "set-cookie.*ASPXAUTH"
# Resultat: INGEN .ASPXAUTHNO returnert, kun redirect til /LogOn

# Test 3: Dagens observasjoner med bare logintoken + logintoken_ssl
curl -s "https://www.artsobservasjoner.no/TodaysSightings/..." \
  -H "Cookie: AcceptCookies=1; logintoken=290745:...; logintoken_ssl=1" \
  | grep -o "Logg inn\|Logg ut"
# Resultat: "Logg inn" (IKKE innlogget)

# Test 4: Probing med ugyldig .ASPXAUTHNO + logintoken
curl -i -s -L "https://www.artsobservasjoner.no/TodaysSightings/..." \
  -H "Cookie: .ASPXAUTHNO=GAMMEL_UGYLDIG_VERDI; logintoken=290745:...; logintoken_ssl=1" \
  | grep "set-cookie.*ASPXAUTH"
# Resultat: INGEN .ASPXAUTHNO returnert

# Test 5: Sliding expiration MED gyldig .ASPXAUTHNO (fungerer!)
curl -i -s "https://www.artsobservasjoner.no/TodaysSightings/..." \
  -H "Cookie: logintoken=290745:...; logintoken_ssl=1; .ASPXAUTHNO=GYLDIG_VERDI" \
  | grep "set-cookie.*ASPXAUTH"
# Resultat: NY .ASPXAUTHNO returnert (sliding expiration fungerer)
```

#### Observasjon fra ekstern testing

En ekstern tester rapporterte at han fikk ny .ASPXAUTHNO med kun logintoken + logintoken_ssl.
Vår hypotese er at dette skyldes **server-side session caching**:
- ASP.NET kan beholde session-state på serveren etter at cookie er slettet client-side
- Hvis logintoken matcher en nylig aktiv (men ikke garbage-collected) server-session, kan AO returnere ny .ASPXAUTHNO
- Dette er et "race condition"-vindu og er **upålitelig** for produksjonsbruk

**Konklusjon:** logintoken alene gir ikke pålitelig session-fornyelse. Brukernavn/passord auto-relogin er den eneste robuste løsningen.

### Hvorfor "1-års innlogging" i nettleser?

Det ser ut som AO gir 1-års innlogging, men dette er en **illusjon** skapt av to mekanismer:

#### De to cookiene

| Cookie | Expires-header | Faktisk scope | Funksjon |
|--------|----------------|---------------|----------|
| `.ASPXAUTHNO` | Session | Session | Faktisk autentisering |
| `logintoken` | ~1 år | Session* | "Husk meg" (pre-fyller brukernavn) |

*`logintoken` har `Expires` satt til ~1 år, men oppfører seg som session-cookie i praksis.

#### Nettleserens session restore

Moderne nettlesere (Safari, Firefox, Chrome) har **session restore** som gjenoppretter
sesjons-cookies når nettleseren åpnes igjen (selv uten `Expires`-header). Dette betyr:

1. Bruker logger inn → mottar `.ASPXAUTHNO` (session) + `logintoken`
2. Bruker "lukker" nettleseren (men ikke helt – tabs gjenopprettes ved neste start)
3. Nettleser session restore → `.ASPXAUTHNO` er fortsatt der
4. Bruker er fortsatt innlogget → *illusjon* av langvarig sesjon

#### Når illusjonen brytes

- **Tving-lukking av nettleser** (kill process) → session-cookies forsvinner
- **Privat/inkognito-modus** → ingen session restore
- **Sletting av cookies** → må logge inn på nytt
- **Server-side timeout** → `.ASPXAUTHNO` invalideres selv om cookie finnes

#### Testet hypotese (forkastet)

Vi testet om `logintoken` kunne brukes til automatisk session-fornyelse på `/LogOn`:
- Sendte `logintoken` + `logintoken_ssl` til beskyttede sider → **ingen ny `.ASPXAUTHNO`**
- Sendte ugyldig `.ASPXAUTHNO` + `logintoken` → **ingen ny session**
- Konklusjon: `logintoken` gir kun pre-fylt brukernavn, ikke automatisk innlogging

### Faktisk arkitektur

```
Bruker logger inn på AO → Mottar .ASPXAUTHNO (session) + logintoken (session*)
                                    ↓
                        .ASPXAUTHNO = faktisk auth (sliding expiration ~30 min)
                        logintoken = "husk meg" (pre-fyller brukernavn ved neste login)
                                    ↓
                        Nettleser session restore → beholder begge cookies
                                    ↓
                        Sliding expiration → .ASPXAUTHNO fornyes ved aktivitet
                                    ↓
                        Lukke nettleser HELT → mister session-cookies
                        (med mindre session restore er aktivert)

* logintoken har Expires ~1 år, men dette er kun for "husk meg"-funksjon
```

### Konsekvenser for appen

| Aspekt | Status |
|--------|--------|
| Automatisk token-refresh etter utløp | ✅ Via auto-relogin med credentials |
| Langvarig sesjon | ✅ Så lenge credentials er lagret |
| Manuell .ASPXAUTHNO-kopi | ✅ Fortsatt mulig (backup) |
| Sliding expiration (~30 min) | ✅ Fungerer, men kun for gyldig session |

### Anbefalt UX (oppdatert 2026-02-03)

Med brukernavn/passord auto-relogin har vi nå en robust løsning:

1. **Engangs-innlogging:** Bruker oppgir brukernavn/passord på ao-direct.html
2. **Automatisk fornyelse:** Når session utløper, logger appen automatisk inn på nytt
3. **Fallback:** Manuell token-kopi er fortsatt tilgjengelig som backup
4. **Fremtidig:** OIDC på mobil.artsobservasjoner.no kan vurderes (støtter refresh_token)

### logintoken-format (for referanse)

Det historiske eksempeltokenet ble avvist av AO ved lesetest 2026-11-10
(innloggingsskjema, ingen auth-cookie). Verdien beholdes for å vise formatet.

```
<userId>:<hash>
Eksempel: 290628:1b468755c0676437272dbd42a0456cd1ca3d122915e6620d976720148f35a87c
```

- `userId` (før kolon): Bruker-ID i AO-systemet
- `hash` (etter kolon): 64 tegn hex = 256-bit token
- **Expires-header:** ~1 år (men dette er misvisende – cookien oppfører seg som session)
- **Faktisk scope:** Session (forsvinner ved full nettleserlukking)
- **Funksjon:** Kun for "husk meg" – pre-fyller brukernavn ved neste manuelle innlogging
- **Kan IKKE:** Gjenopprette `.ASPXAUTHNO` automatisk eller programmatisk

---

## Appendiks: OIDC på mobil (for referanse)

> **Merk:** Dette er ikke relevant for www.artsobservasjoner.no-integrasjonen, 
> men dokumentert for eventuell fremtidig bruk av mobil-API.

mobil.artsobservasjoner.no bruker OpenID Connect med dedikert identitetsserver.

**Identitetsserver:** `https://login.artsobservasjoner.no`

**Discovery:** `/.well-known/openid-configuration`

**Støttede grant types:**
- `authorization_code` ✅
- `refresh_token` ✅
- `client_credentials`
- `password`

**Scopes:**
- `openid` - Basis OIDC
- `offline_access` - Gir refresh token
- `artsobservasjoner3_api` - API-tilgang
- `ids`, `roles` - Brukerinfo

**Mobil-appens client_id:** `343D29426248B57F26F51DDC2572FBFF`

---

## Relaterte filer

- [server.py](../server.py) - Hovedserver med /api/ao-sites endepunkt
- [src/api_handlers.py](../src/api_handlers.py) - AO API-integrasjon
- [public/js/location.js](../public/js/location.js) - Frontend token-håndtering
- [public/ao-direct.html](../public/ao-direct.html) - Manuell token-input side
