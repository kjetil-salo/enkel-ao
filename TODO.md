# TODO

## 51. HØYESTE PRIORITET: vis at aktivitetspillene kan dras sidelengs (Kjetil, 2026-12-04) — utført i v1.71.2

Brukeren må kunne SE at det finnes flere aktivitetsknapper utenfor skjermen, og at
raden kan dras horisontalt. I dag er eneste hint en tynn rullestripe
(`scrollbar-width: thin` på `.activity-pills`, `css/4-components.css` og
`css/7-page-specific.css`), og den skjuler iOS når man ikke ruller. Prioriteres foran
punkt 48 og 52.

**Løst i v1.71.2** med uttoning i kanten (`public/js/pill-rullehint.js`, maske i
`css/4-components.css`, `tests/unit/pill-rullehint.test.js`). Gjenstår: sjekk på ekte
telefon at uttoningen er tydelig nok, særlig mens pillene er grå før art er valgt.
Hvis ikke: legg til halvt synlig siste pill eller ›-pil.

- [x] Velg virkemiddel. Kandidater, enkleste først: uttoning i kanten der det finnes mer
      (fade-maske, styrt av `scrollLeft`/`scrollWidth`, forsvinner i enden); en halvt
      synlig siste pill som «stikker ut»; en liten ›-pil i kanten; en kort engangs-
      «nudge»-animasjon første gang. Ikke ekstra trykk, ikke mer tekst
- [x] Hintet vises bare når raden faktisk flyter over. Med få pills eller bred skjerm
      (breddelogikken fra PR #19) skal ingenting vises
- [x] Må virke i lyst og mørkt tema, og respektere `prefers-reduced-motion` (maske, ingen animasjon)
- [ ] Testes på ekte iPhone og Android via staging (320/360/390 px). Dekket av vitest
      (beregning og attributter); E2E ikke laget

## 52. UX-vurdering av restforslagene etter v1.71.0 (Claude, 2026-12-04)

Vurdert mot koden, ikke testet på enhet. Tas stegvis, ikke som én stor omlegging.
Premiss: felt, kulde, færrest mulig trykk; nykommere skal få veiledning uten at
den raske flyten blir tregere; alder/kjønn synlige; behold breddelogikken.

**Rekkefølge:** 1) stedsvalg → 2) hengelås-toast (kan følge med 1) → 3) usendt-teller.
Tema 3 og 5 legges bort inntil videre.

- [ ] **Stedsvalg (først).** Problemet er statustekstene, ikke knappenavnene:
  - Før valg står «Trykk «Hent lokasjoner» før registrering.» (`location.idle_hint`) —
    misvisende, man kan også søke på navn eller velge på kart. Forslag: «Finn steder
    nær deg, søk på navn eller velg på kart.»
  - Etter henting står bare «Lokaliteter innenfor 1 km» (`main.sites_within_radius`) —
    sier ikke at man må velge. Forslag: «Velg lokalitet i lista (innenfor 1 km)»
  - Etiketten «Stedsnavn» → «Søk etter sted» (`index.loc.place_label`, egen linje, trygt)
  - Knappen eventuelt «📍 Nær meg», som er KORTERE enn i dag. «Finn steder nær meg» og
    «Velg på kart» får trolig ikke plass: `#gps-controls-row` er `nowrap` under 420 px
    og krymper alt teksten. «Kart» beholdes (etterregistrering har alt «Velg fra kart»)
  - Ordbruken spriker: lokasjon/lokalitet/sted/plass. Rydd når tekstene uansett endres
  - Husk nynorsk (`js/i18n/nn.js`). Sjekk på 320/360/390 px på staging
- [ ] **Hengelåsen i besøksoverskriften** (jf. punkt 23). ↩/🔒/✏️ forklares bare i
      `title`, som aldri vises på mobil. ↩ forklarer seg i etterkant (festet linje viser
      «↩ 17:09–17:18»), hengelåsen gjør ikke. Minste endring: toasten
      (`observations.visit.lock_toast_locked`, i dag «Besøk avsluttet») får konsekvensen
      fra tittelen: «Besøk avsluttet – nye funn her starter et nytt besøk». Ingen ekstra
      trykk. Engangsveiledning først hvis dette ikke holder
- [ ] **Usendt-teller (senere).** «③ Lista di (4)» teller også funn med `sentTs`
      (`oppdaterListeTeller()` i `main.js`). Vis bare usendte, f.eks. «(3 usendt)».
      IKKE en lang statuslinje om «lagret på denne enheten»: feil på fellestur (felles
      liste, sending fra Fellestur-siden). Et antall på sendeknappen må stemme med det
      som faktisk sendes etter dublettspørsmålet (`_visDublettAdvarsel`) — ikke gjør det
      før det er løst
- Lagt bort: **prioritering i sendeseksjonen** — finnes stort sett alt («📡 Publiser til
  AO» som hovedknapp, «Publiser med ett trykk – logg inn» for uinnloggede, kopier/del som
  sekundære). Ekstra forklaringstekst gir bare mer å lese
- Lagt bort: **ordvalg for modus/nettverk** — Felt/Etterreg. er forståelig, «Hybrid» er
  fagspråk men en standard de fleste aldri endrer. Mange tekster (aria, title, nn,
  offline-toasts) for liten gevinst. Tas opp igjen hvis noen faktisk spør

## 53. VENTER: ➕ «legg til glemt art» på et besøk i «Tidligere sendt» (Kjetil, 2026-12-06)

Utgangspunkt: en glemt art på Floni dagen etter. Lista var sendt og tømt, så ↩
«tilbake til besøket» finnes ikke lenger. I dag må man inn i etterregistrering og
bygge besøket opp igjen for hånd (dato, lokalitet, tidsrom).

**Besluttet å vente:** gevinsten er noen få trykk, og glemte arter er sjeldne.
Estimert ca. en halv dag uten medobservatører og ca. en dag med.

**Tas opp igjen hvis** ett av disse slår til:
- Det skjer ofte, for Kjetil eller andre som melder om det
- Den glemte arten hører til besøk med medobservatører som må legges inn på nytt
- Folk velger feil lokalitet eller dato når de etterregistrerer

**Skisse hvis den bygges** (minor-versjon):
- ➕ på lokalitetsoverskriften i gruppa (dato → lokalitet) på `sendt.html`, ikke per funn
- Sender til hovedsiden i etterregistrering med dato, lokalitet (`siteId`) og besøkets
  tidsrom (første–siste funn) ferdig satt. Gjenbruk ↩-mekanismen, ingen ny
  registreringsflyt og ingen ny AO-skrivevei. Det som settes skal synes
  (`#loc-pinned-visit`)
- Medobservatører krever et ekstra kall til `ao-sighting-details`. Aktivitet og prosjekt
  arves ikke

## 50. SNART: nyhet om push-varsler, med lenke til varselsiden (Kjetil, 2026-11-26)

Push er en kanal til å «prikke folk på skulderen» når de har glemt appen. Det
forutsetter at de slår det på, så det trengs en nyhetssplash (`nyhet-enkel-ao`) med
lenke rett til siden der man velger varsler.

- [ ] Én varselside der man velger **nyheter** og/eller **meldinger fra
      Artsobservasjoner**. `/varsler.html` finnes alt med valg per type
      (`VARSELTYPER` i `public/js/push-varsel.js`), men bare «Nyheter» ennå
- [x] Meldingspush bygget som beta 2026-11-26 (`src/ao_meldingsvakt.py`), skjult bak
      `/varsler.html?beta=1` og `AO_MELDINGSVAKT=1`. Ikke i nyheter før Kjetil har testet
      noen dager
- [ ] Før bredere utrulling: punkt 9 (logge ut vaktens sesjon hos AO ved avslag?) og 12
      (informere AO?) i `docs/push-ao-meldinger-design.md`
- [ ] Nyhetssplash med lenke til `/varsler.html`. Appen ber aldri om tillatelse selv,
      brukeren slår på fra siden

## 49. Lokalitetsbasen: det som gjenstår etter uttrekket (Kjetil, 2026-11-25)

Kartet svarer fra en egen fuglebase siden v1.65.1 (prod: `/data/locations-fugl.db`,
`KART_FRA_LOKAL_DB=1`), vasket hver natt fra Dagens Funn (`tools/vask_lokaliteter.py`,
cron 02:45 prod; staging kopieres fra prod 06:15). Hele prosessen: Obsidian
`02-projects/enkel-ao/lokalitetsuttrekk-prosess.md` og `docs/lokalitetsuttrekk-2026-11.md`.

**Regler (Kjetil):** private lokaliteter fra AO3-kartet (designfeilen i `Sites/ByBoundingBox`)
vises aldri. Private som Dagens Funn har sett i åpne funn, kan vises bak «andres private».
Den gamle `/shared/locations.db` skal aldri slettes — den er referanse og brukes av Dagens Funn.
Changelog og nyheter nevner bare fart, aldri at skjulte/private lokaliteter er borte.

- [ ] Steder vasken gjør offentlige (`bird`) mangler polygon — `GetSite` gir det ikke.
      Hent AO3-rådata for akkurat det stedet (liten `ByBoundingBox` rundt punktet)
- [ ] Svalbard ble utsatt i uttrekket (`state='skipped'`) — egen runde med mindre
      startbokser mot nord
- [ ] Slett de skadde uttrekkskopiene når du er trygg: den gamle arbeidsmappa på Pi-ens
      SD-kort og `data/uttrekk/` på Mac. Den hele basen (på SSD-en) BEHOLDES
- [ ] Dagens Funn lagrer steder fra observasjoner med `is_private=0` uten å vite status
      (`pi/location-db.js`). Ufarlig for enkel-ao nå (egen base), men feil i den delte basen
- [ ] Neste fulle uttrekk sjelden (≈ årlig) — vasken tar resten
- [ ] Kartfilteret uten `KART_FRA_LOKAL_DB` (AO3-svar filtrert mot basen) brukes ikke lenger
      i prod; vurder å fjerne det når lokal base har vist seg stabil

## 48. HØYESTE PRIORITET: navneforslag fra Kartverkets stedsnavn ved ny privat lokalitet, også offline (Kjetil, 2026-11-23) — nett-delen utført i v1.72.1

Behov: på tur i ødemarka (feltmelding: Vossafjellene) uten AO-lokaliteter i nærheten
vil man i det minste ha et hint om hva en ny privat lokalitet kan hete. AO-lokaliteter
gir ikke det der ute, og andres private lokaliteter er feil kilde (personopplysninger,
navn som «Hytta»). Riktig kilde er Kartverkets sentrale stedsnavnregister (åpne data,
CC BY 4.0), med alle offisielle navn som vann, topper, myrer og støler.

- Online: nærmeste stedsnavn rundt pin/GPS-punkt via Kartverkets stedsnavn-API (via
  backend-proxy, samme mønster som `/api/reverse`), vist som forslag i navnefeltet for
  ny lokasjon (`#new-site-name` i `map.js`)
- Offline: nedlasting av offline-område tar også med stedsnavnene i området (IndexedDB),
  så forslaget virker uten nett
- Forslaget skal aldri fylles inn stille. Brukeren velger det selv
- Påbegynt 2026-11-23 av subagent (gren `feature/stedsnavn-forslag`, `~/git/enkel-ao-stedsnavn`,
  basert på v1.65.0, aldri committet eller testet). **Status 04.12.2026:** nett-delen er i prod i v1.72.1 (forslag i ➕-dialogen og ved nål på
  kartet). Analyse, målinger og offline-plan: `docs/stedsnavn-forslag.md`. Offline (steg 2)
  gjenstår, og krever IndexedDB-versjon 2. Den gamle grenen er nå bare kilde for offline-delen

## ~~47. Felt/Etterreg-pillen, nettverkspillen og KJ-sirkelen tar for mye vertikal plass i toppraden (Kjetil, 2026-11-20)~~ ✅

~~Alle tre (`.mode-pill`, `#offline-mode-toggle`, `#ao-status-dot`) ble tvunget
til `min-height: 44px` (og `min-width: 44px` for `ao-status-dot`) i
mobil-media i `public/css/3-layout.css`, bevisst satt som touch-target for
feltbruk — men effekten var at de også ble *tegnet* 44px høye, ikke bare fikk
44px klikkflate.~~

Vurderte løsningen med usynlig utvidet trykkflate (samme `::after`-mønster som
`.activity-submit-btn`, se TODO #28), men brukeren valgte selv den enkle
veien: senket `min-height`/`min-width` fra 44px til 38px på alle tre, rett og
slett. Mindre trykkflate enn Apples anbefalte 44px, men en bevisst,
brukervalgt avveining — ikke noe som bør "rettes opp" til 44px igjen uten at
han ber om det.

## 46. «Sendingen kunne ikke bekreftes» selv om funnet lå klart på AO (Espen, 2026-11-19) — utført 2026-11-19

- **Rotårsak**: commit `15843bfb` (15.11.2026, "Bruk AO3 som reserve") endret
  `_poll_importing_done()` i `src/ao_import_httpx.py` til å kaste
  `Ao2ImportUavklart` ("Sendingen kunne ikke bekreftes...") på et rent
  poll-timeout — FØR publisering i det hele tatt ble forsøkt. Før denne
  commiten logget timeout bare en advarsel og fortsatte til publisering.
- Pi-loggen viste feilen presist kl. 10:00/10:02 i dag: `submitted` (AOs
  gjennomgangskø — det som faktisk beviser at funnet kom fram) nådde target
  begge ganger, mens `importing` (en KONTOBRED teller, ikke skopet til vår
  batch) sto fastlåst på identisk `10` 90 sekunder fra hverandre — en
  urelatert, sittende jobb hos AO, ikke et tegn på at VÅR import feilet.
  Koden krevde begge signaler samtidig og ga opp, selv om funnet alt lå klart
  til publisering hos AO — nøyaktig det Espen observerte.
- **Fiks**: i det vanlige (ikke-scopede) tilfellet avgjør `submitted` alene
  (fortsatt to avlesninger på rad) at importen er bekreftet — uten å kreve at
  den upålitelige `importing`-telleren også når 0. Scoped publisering er
  uendret. Ny test:
  `test_poll_importing_done_ignorerer_fastlast_importing_teller_nar_submitted_nar_target`
  i `tests/test_ao_import.py`.
- **I samme runde**: fylte 13 manglende nøkler i `public/js/i18n/nn.js` (alle
  `sendt.*`, fra «Tidligere sendt»-redesignet) + rettet 3 nøkler som hadde
  driftet fra gammel tekst (`sendt.ingress`, `sendt.ao_info`, `sendt.footer`).
  La til en vitest-test (`tests/unit/i18n.test.js`) som håndhever at `nb.js`
  og `nn.js` har identiske nøkler — ingen automatisk varsling fanget
  avviket før nå, kun en konsoll-advarsel ved runtime som ingen så. Begge
  `agent-software-developer`-skillene (`.claude/skills/` og `.agents/skills/`)
  har nå en eksplisitt regel om å legge inn nynorsk-nøkkel i samme fase som
  ny/endret UI-tekst.

## 45. Bedre kamera-ikon (Codex, 2026-11-18) — utført 2026-11-19

- `sendt.html` sine to bilde-ikoner i «Tidligere sendt» (bilde-indikator
  `.har-bilde` og «legg til bilde»-knappen) er byttet fra 📷-emoji til
  stroke-baserte inline SVG-er (Lucide/Feather-stil, `currentColor`).
  Pluss-badgen på legg-til-knappen er nå tegnet inn i selve SVG-en i stedet
  for et separat `.pluss-merke`-element med absolute positioning.
- Designforslaget Codex skrev ligger i `docs/forslag-bilde-ikoner.md`.
- **Gotcha:** `codex exec` hang i 18 minutter med 0 % CPU før dette ble
  forstått — den venter på stdin som aldri lukkes når Bash-verktøyet kjører
  kommandoen i bakgrunnen uten en tilkoblet terminal. Fiks: legg alltid på
  `< /dev/null` på `codex exec`-kall som startes slik.

## 44. Sjekk hvor ofte appen leverer bruker/pass på nytt fordi tokenet er utgått (2026-11-17)

Henger direkte sammen med [#38](#38-klartekst-passord-på-serveren--bør-det-lagres-der-i-det-hele-tatt-2026-11-09):
før vi bestemmer om serveren skal fortsette å lagre AO-passordet i klartekst
(`/data/credentials.json`), må vi vite hvor dyr «retning 2» (ikke lagre det der)
faktisk er i praksis — altså hvor ofte en bruker ender opp med å sende
brukernavn+passord til `/api/ao-login` fordi et token ble avvist som utløpt,
versus fordi det aldri fantes et token i utgangspunktet.

v1.60.27 la på `reason`-tagging i loggen for nettopp dette (kun til logging,
aldri sensitivt) — se `loggInnMedLagretLegitimasjon(reason)` i
`public/js/api.js` og `[AO-LOGIN] ... (reason=...)` i `server.py`.

- `reason=token-avvist` — serveren hadde et token, avviste det som utløpt. **Dette
  er det reelle tallet for #38**
- `reason=mangler-token` — ingen token å prøve (første bruk / tokens fjernet)
- `reason=needs-login` — `sendt.html` sin egen needsLogin-sjekk
- `reason=manuell` — ekte innloggingsskjema (`ao-direct.html`, `profil.html`) eller
  sending til AO (relogger alltid, uavhengig av tokenets tilstand)

**Gjør etter noen dagers drift i prod:**
```
grep '\[AO-LOGIN\] Vellykket' /data/logs/fugleobs.log | grep -c 'reason=token-avvist'
grep '\[AO-LOGIN\] Vellykket' /data/logs/fugleobs.log | wc -l
```
Lavt tall → «ikke lagre passord server-side» (retning 2 i #38) er billig å
innføre. Høyt/jevnt tall → brukerne ville merket flere stille gjeninnlogginger,
og en kryptert-på-disk-løsning (retning 1) kan være et bedre mellomsteg.

## 43. Øk maks antall medobservatører fra 10 til 20 (2026-11-13)

**Status 25.11.2026:** ikke gjort. `MEDOBS_MAX = 10` står fortsatt i `public/js/coobserver-picker.js` på alle brancher og i både prod og staging.
Ikke et rent tall å bumpe: AOs CSV-importmal har nøyaktig 10 `Medobservatør`-kolonner (`observations.js`, `storage.js` fyller alltid 10 plasser). Først: test med ett funn på testkontoen om AO godtar flere kolonner (slett fra køen før publisering, jf. #37). Godtar AO det ikke: send 10 med CSV og legg på 11–20 etterpå via `ao_edit.py`.

`MEDOBS_MAX = 10` i `public/js/coobserver-picker.js` setter grensen for hvor
mange medobservatører som kan velges på én observasjon. Trolig et enkelt
tall å bumpe til 20 — verifiser at ingenting annet (AO sin egen grense,
lagringsformat) er avhengig av 10 før det gjøres.

## ~~42. Overfør arbeidslista fra mobil til Mac (2026-11-11)~~ ✅

**Utført:** i prod siden v1.60.15 (12.11.2026) og annonsert i nyheten 13.11. Engangskode uten innlogging (trinn 2) er ikke laget, og trengs bare om noen etterspør det.

**Høyeste prioritet.** La en observatør lagre arbeidslista fra mobilen som en
privat kopi, finne den igjen på Mac med samme AO-konto og gå gjennom funnene
før publisering. Første leveranse bruker manuell lagring og henting av siste
kopi. Engangskode uten innlogging er foreslått som trinn 2.

Første versjon ligger på [staging](https://aos.efugl.no/) fra 2026-11-11.
Overføring med ekte AO-innlogging, bilde og privat kommentar er verifisert.
Test av den installerte PWA-en på fysisk mobil gjenstår.

OpenSpec-piloten er startet med [forslag](openspec/changes/overfor-arbeidsliste/proposal.md),
[krav](openspec/changes/overfor-arbeidsliste/specs/arbeidsliste-overforing/spec.md),
[design](openspec/changes/overfor-arbeidsliste/design.md) og
[oppgaver](openspec/changes/overfor-arbeidsliste/tasks.md).

## 40. Kjør full pen-test av enkel-ao (2026-11-09)

Sikkerhetsrunden 09.11.2026 (Vegards funn + oppfølgingene) var reaktiv — en
ekstern leste koden og fant hull vi ikke lette etter. Vi bør kjøre en bevisst,
systematisk gjennomgang selv, og gjøre det til en vane: appen er public og ble
nevnt som open source på Facebook, så den leses nå av flere enn før.

Minst dette, siden det alt er kjent terreng:
- alle endepunkter som tar klientstyrte headere (X-AO-*, X-Forwarded-For,
  CF-Connecting-IP) — kan noe av det nå utnyttes et annet sted?
- alt som rendres som HTML fra klientdata (admin-sidene, delingssiden, kartet)
- alle skrive-endepunkter uten innlogging (feedback, share, fellestur) — kvoter,
  størrelsesgrenser, injeksjon
- AO-sesjonshåndteringen på nytt, nå som bindingen er på plass

Dette punktet ligger ØVERST med vilje: det er det som fanger neste runde FØR en
ekstern gjør det.

## 39. Rydd koden etter KISS, YAGNI og DRY (2026-11-09)

Ikke en funksjonsendring — en opprydding. Etter en intens sikkerhetsrunde med
mange raske tillegg er det verdt å gå gjennom med tre spørsmål:

- **KISS:** er noe gjort mer innviklet enn oppgaven krevde? (f.eks. relogin-/
  cache-logikken har vokst i lag — kan den leses rett igjennom nå?)
- **YAGNI:** finnes det kode eller konfigurasjon for noe vi ikke faktisk bruker?
  (f.eks. `_MAX_TOKENS_PER_USER` = 25 — er taket i det hele tatt nødvendig, eller
  er det spekulativt?)
- **DRY:** samme logikk på flere steder? (f.eks. `X-AO-*`-headerlesingen og
  «tøm private-cache ved innlogging» er gjentatt i flere filer)

Kjør gjerne via kode-review-skillen (Codex) for en uavhengig andre-mening, og
hold diffen liten — rydding skal ikke dra med seg atferdsendringer.

## 38. Klartekst-passord på serveren — bør det lagres der i det hele tatt? (2026-11-09)

Dette kom fram i sikkerhetsrunden 09.11.2026 og er en STANDALONE svakhet, atskilt
fra hullet som ble rettet samme dag (det bandt passordet til et logintoken, men
fjernet det ikke fra disk).

**Faktum:** AO-passordet lagres i klartekst to steder:
- klienten: `localStorage.ao_password` — brukerens egen enhet, akseptabelt
- **serveren: `/data/credentials.json` i klartekst via `json.dump`**. Mange
  gjenbruker passord, så et AO-passord i klartekst er en risiko også for andre tjenester

**Hvorfor det havnet der:** en brukervennlighets-avveining som gikk for langt.
Passord-fallbacket ble bygget for at brukeren aldri skulle møte «du er logget ut»
i felt (AOs logintoken-revival var upålitelig), og for at det skulle overleve en
restart ble passordet skrevet til disk. Se docs/ao-token-autentisering.md.

**Nøkkelobservasjon:** klienten HAR passordet selv og sender det alt ved behov
(`loggInnMedLagretLegitimasjon`). Serverkopien finnes i praksis bare for ett
tilfelle — en forespørsel med token men uten passord (f.eks. kartpanorering) der
sesjonen er død. Spørsmålet er om den bekvemmeligheten rettferdiggjør en
klartekst-passordbase.

Retninger, i økende grad av «riktig»:
1. **Krypter på disk.** Hjelper mot lekket backup/disk, men nøkkelen bor på samme
   maskin — begrenset reell gevinst
2. **Ikke lagre på server i det hele tatt.** La klienten sende passordet når
   relogin faktisk trengs (den gjør det alt for de store flytene). Prisen er at
   token-only-forespørsler med død sesjon ikke kan reddes stille — brukeren må
   da logge inn på nytt litt oftere. Gitt alvoret: trolig verdt det
3. **Mellomting:** behold fallbacket, men bare i minnet (ikke på disk), så det
   iallfall ikke overlever restart eller havner i backup

Dette henger sammen med meldeplikt-vurderingen (se note under / norsk-jus): om
passordene var i klartekst er en del av alvorsgraden.

## 37. Verifiser at sletting i AO faktisk virker (før testkontoen brukes, 2026-11-09)

Regelsettet for testkontoen (se CLAUDE.md, «Testkonto på Artsobservasjoner»)
hviler helt på at vi kan fjerne det vi legger inn. Det er ikke målt. Rekkefølgen
er derfor: opprett kontoen, mål dette på ETT funn, og først da bruk den til noe.

To ting som må bevises, hver for seg:

1. **Kan en rad slettes fra gjennomgangskøen?** Vi vet at rader kan LIGGE der
   upublisert (hele den scopede publiseringen i `/api/ao-import` finnes for å
   unngå å dra med andres ventende funn), men sletting har vi aldri sett.
   Mål med `/api/ao-queue-count` før og etter: samme tall = borte
   **✅ Bevist 23.11.2026 på `kjetil-test`:** ett importert funn (kjøttmeis på den
   private testlokaliteten) ble fjernet med «Fjern» på `/ReviewSighting`. AO viser
   sin egen ja/nei-dialog (ikke en nettleser-`confirm`). Køen gikk 0 → 1 → 0, og
   `BindReviewSightingsGrid` var tom etterpå. Se docs/ao-prosjekt.md
2. **Kan et publisert funn slettes helt — ikke bare skjules?** AO har `hideUntil`,
   som er noe annet: funnet finnes fortsatt. Bekreft med `/api/ao-my-sightings`
   at raden er vekk, ikke bare usynlig

Virker ikke sletting, må regel 2 i CLAUDE.md («publiser aldri») leses som
absolutt, uten unntaket i regel 3 — og da kan publiseringsveien bare testes mot
et ekte testmiljø, om AO har et.

**Avklar parallelt:** har Artsdatabanken/AO-driften et testmiljø, eller kan de
merke en konto som testkonto? Det er den rene veien, og den gjør hele
diskusjonen over unødvendig. Kjetil har kanalene inn dit.

## 36. Admin-sidene: hemmelig sti er ikke innlogging (fra sikkerhetsrunden 2026-11-09)

**Konfigurerbar URL er allerede på plass** — det var det opprinnelige ønsket her,
og det ble gjort da `STATS_KEY` (standardverdi `'salo'` i klartekst i et offentlig
repo) ble fjernet. I dag:

- stien kommer fra `ADMIN_STI` i miljøet, ellers genereres den og lagres i
  `ADMIN_STI_FIL` (`/data/admin_sti.txt`, docker-volum) — se `src/adminsti.py`
- hemmeligheten finnes IKKE i repoet, og det er ingen standardverdi å gjette
- feil sti gir **404**, ikke 403: en 403 ville bekreftet at det er noe der
- sammenligningen bruker `secrets.compare_digest`

Så den som leser GitHub, kommer ikke inn. Det som gjenstår er svakheten i selve
modellen, og den bør skrives ned som en beslutning heller enn bli stående som en
antakelse:

- **En hemmelig sti er ikke autentisering.** Den som har lenka, er inne — for
  alltid, og uten mulighet for å trekke tilgangen tilbake uten å bytte sti for
  alle. Stien havner dessuten i nettleserhistorikk, i Cloudflares logger og i
  enhver `Referer` en lenke fra siden sender videre
- Alternativer, i økende rekkefølge etter innsats: (a) la det stå, og si det
  eksplisitt i CLAUDE.md som et bevisst valg; (b) kun Tailscale-tilgang til
  admin-rutene; (c) ekte innlogging
- Omfang: `/s/<hemmelighet>` (statistikk) og
  `/s/<hemmelighet>/tilbakemeldinger`. Sistnevnte viser brukernes e-postadresser
  og fritekst, altså personopplysninger — det er den som veier tyngst her

## ~~35. Nyhet i appen: bilder på sendte funn (fra v1.54.0–v1.54.4, 2026-10-25)~~ ✅

**Utført:** nyhetssplash 26.10.2026 (v1.55.1), se `tidligere-nyheter.md`.

Dette er den mest nyttige funksjonen på lenge, og den er usynlig for den som
ikke går inn i «Tidligere sendt». Den fortjener en nyhetssplash
(`news-splash.js`, samme mønster som fellestur-nyheten i v1.53.37).

Hva som er verdt å si, i den rekkefølgen brukeren bryr seg om det:
- Registrer med mobilen i felt, legg på de gode bildene fra kameraet når du
  kommer hjem
- Lista er lik på alle enhetene dine — den bor hos Artsobservasjoner, ikke på
  telefonen. Overlever også bytte av telefon
- Bilder på **alt du er med på**, også funn andre har rapportert fra fellesturer
- Beskjær og juster eksponering før du sender
- Inntil 10 bilder per funn

Vis den kun til innloggede brukere — funksjonen krever AO-innlogging, og for
andre blir den en reklame for noe de ikke kan bruke.

## ~~34. Nyhet: enkel-ao er åpen kildekode~~ ✅

**Utført:** sagt i nyheten 13.11.2026 (Espen-punktet: «Enkel-AO er åpen kildekode …»).

Repoet er offentlig (se punkt 33), men det står ingen steder i appen eller mot
brukerne. Lag en nyhet om det.

Verdt å tenke gjennom før den skrives:
- Hva er poenget for en vanlig bruker? Trolig tillit — at man kan se hva appen
  gjør med innloggingen sin mot Artsobservasjoner — mer enn at noen skal bidra
- Punkt 33 (deploy-config ut av sporede skript) bør være gjort først. En nyhet
  som sender folk til repoet er en god grunn til å rydde ferdig der
- Avklar hva som skal stå om lisens

## 33. Flytt deploy-config ut av sporede skript — utført 2026-11-10

- Begge Pi-skriptene leser SSH-mål og målmapper fra gitignorert `deploy.env`.
  `deploy.env.example` viser oppsettet uten private verdier; `deploy.env` er
  ekskludert fra rsync i begge skriptene.
- Produksjonsskriptets kildekatalog avledes fra skriptets egen plassering.
- Absolutte lokale bildestier og konkrete driftsopplysninger i dokumentasjonen
  er generalisert. Herdla brukes som anonymisert eksempelsted.
- De to historiske AO-logintokenene i dokumentasjonen ble avvist ved lesetest
  2026-11-10 og er merket som utdaterte eksempler.
- Utrulling til staging og produksjon gjøres av eieren.

## 32. Pilotere OpenSpec på neste feature (vurdert 2026-10-12)

OpenSpec er et spec-drevet arbeidsflyt-verktøy for AI-assistert utvikling:
et `openspec/`-tre med `project.md` (konvensjoner), `specs/` (gjeldende
sannhet per capability) og `changes/<navn>/` (forslag + oppgaveliste som
godkjennes før koding, og arkiveres inn i `specs/` når den er implementert).

**Vurdering:** ikke innfør det på hele appen. Appen har allerede de samme
leddene — `CLAUDE.md`/`AGENTS.md` som konvensjonsfil, `docs/*-plan.md` med
Mål/Nøkkelbeslutninger/Faseinndeling/Risiko/Teststrategi som forslag,
`TODO.md` som backlog, skills (`agent-produkteier` →
`agent-solution-architect` → `agent-feature-lifecycle`) som godkjenningsport,
og `docs/archive/`. Et `openspec/specs/`-tre blir en konkurrerende
autoritativ kilde ved siden av `docs/`, formatet og kommandoene er engelske
(prosjektregelen er norsk bokmål), og tempoet i repoet (~38 commits/30 dager,
mange mikroversjoner) er feil granularitet for en forslagssyklus per endring.

**Beslutning:** test det likevel på ÉN feature — neste feature av en viss
størrelse, uansett hvilken. Ikke konverter eksisterende dokumentasjon.

**Status 2026-11-11.** Piloten er startet med [overføring av arbeidslista](openspec/changes/overfor-arbeidsliste/proposal.md).
Kravteksten er på bokmål. OpenSpec-valideringen bruker engelske formatnøkler
som `Requirement`, `Scenario`, `SHALL`, `WHEN` og `THEN`.

- `openspec init` i repoet, men kun én `changes/`-mappe for den ene featuren
- `docs/` og `CLAUDE.md` forblir autoritative i piloten; OpenSpec-treet er
  kun arbeidsflyt for denne ene endringen
- Skriv innholdet på norsk selv om malene er engelske, og noter hvor
  valideringen (Requirement/Scenario/SHALL) krangler med det
- Avgjør etterpå: ga forslags- og arkiveringsstegene noe `docs/*-plan.md` +
  TODO ikke alt gir? Hvis nei — fjern `openspec/` igjen

**Status 06.11.2026:** piloten er fortsatt ikke startet — `openspec/` finnes ikke i
repoet. Spørsmålet kom opp igjen etter en runde med fire endringer (kompakt topprad,
kartvarsel, artssøk-rangering, gruppe-takson), med spørsmål om å fylle inn specs
retroaktivt for dem. Konklusjonen ble å holde på beslutningen over, men av en litt
annen grunn enn den opprinnelige: verdien i OpenSpec ligger i REKKEFØLGEN — spec før
kode, godkjenning, så implementering. For kode som alt står i prod gir det
dokumentasjon, ikke arbeidsflyt, og da er det en andre kopi ved siden av `docs/`.

Å fylle `specs/` retroaktivt er riktignok en normal måte å adoptere OpenSpec på et
eksisterende repo, så motargumentet er reelt. Det som avgjør er om neste feature er
stor nok til å være verdt en forslagssyklus — er den det, startes piloten DER, med
ferskt materiale og riktig rekkefølge. Da trengs ikke retroaktive specs for å komme i
gang; bare for de capabilities den endringen faktisk berører.

**Relatert sidefunn fra samme vurdering:** ingen av de fire
`docs/*-plan.md` er endret etter at de ble skrevet, så de sier ikke om de er
gjennomført, delvis bygget eller døde (deling ER bygget, server-lagring er
ikke). Det er nettopp gapet OpenSpecs arkiveringssteg skal lukke. Billig
alternativ uavhengig av piloten: en statuslinje øverst i hvert plandokument
(`Status: planlagt | under arbeid (vNN) | implementert vNN | forkastet`) og
flytting til `docs/archive/` når punktet lukkes.

## ~~31. Offline kart med lokasjoner (planlagt 2026-09-29, ikke startet)~~ ✅

**Utført:** levert i v1.60.0 (4.11.2026), annonsert 6.11.

Bruker skal kunne velge et geografisk område (a la Google Maps' «last ned
område for offline bruk») og laste ned det — karttiler OG AO-lokasjoner
innenfor området — for bruk uten nett, både i kartvisningen og i
lokalitetsliste/autocomplete andre steder i appen. Naturlig neste steg
oppå panorer-og-cache-arbeidet i v1.53.19–22 (se punkt 21.3 over).

**Full plan ligger i Obsidian** (ikke duplisert her):
`02-projects/enkel-ao/offline-kart-med-lokasjoner-plan.md` — faseplan
(F1 MVP → F2 administrasjon av nedlastede områder → F3
autocomplete-integrasjon), konkrete kodepunkter i `map.js`/`api.js`/
`sw.js`/`api_handlers.py`, og kritiske arkitekturfunn:
- Offline-tiler må i EGEN Cache API-cache, ikke i `sw.js` sin `CACHE_NAME`
  (den slettes ved hver versjonsbump)
- Lokasjonsdata for nedlastede områder trenger egen, TTL-fri lagring —
  ikke gjenbruk av `ao_bbox_cache_v1` (7 dagers TTL, maks 5 innslag)
- Default tile-kilde = Kartverket, ikke OSM (OSMs brukspolicy forbyr
  bulk-nedlasting)

**Vurdert effekt/risiko (2026-10-01):** mer arbeid enn vanlige
enkel-ao-funksjoner — F1 alene realistisk 3–5 dager, mest pga.
rektangel-velger-UI (ingen draw-plugin i dag) og nedlastingsflytens
hjørnetilfeller (fremdrift, avbryt, kvote). Største reelle risiko: Safari/
iOS sin Cache API kaster ut lagrede cacher mer aggressivt enn desktop under
lagringspress — kan undergrave hele poenget for en app som brukes primært
på mobil i felt. **Forslag:** start enda trangere enn planen sier — dropp
det justerbare rektangelet først, tilby bare «last ned synlig utsnitt», for
å teste selve lagringsmekanikken billig før UI-investeringen.

## 22. UX-review 2026-09-26 (Claude + Codex som uavhengig andre reviewer)

Full UX-gjennomgang av appen (onboarding, feltregistrering, etterregistrering,
lokalitetsvalg, fellestur, deling, innstillinger, tilgjengelighet). v1.53.13
implementerte fem av funnene:

- ✅ **Innloggingsindikator i header** (`index.html`, `main.js`, `4-components.css`):
  rød prikk uten synlig tekst erstattet med «logg inn»-tekst (ikke innlogget)
  eller grønne initialer (innlogget). Rødt leses som feil, men «ikke innlogget»
  er appens normale starttilstand for alle nye brukere.
- ✅ **Nyhetssplash kan kapre førsteinntrykket** (`main.js`, `first-run-hint.js`):
  en helt ny bruker (0 observasjoner) ser nå «👋 Start her»-hintet før en
  eventuell ulest nyhetsmelding, ikke omvendt.
- ✅ **Innstillinger åpnet med det tyngste/mest sensitive** (`settings.html`):
  AO-innlogging flyttet fra toppen til rett før «Oppdatering» — siden åpner nå
  med Tema.
- ✅ **Terminologi**: «Bytt plass»-knappen hadde et tredje, urelatert ord for
  samme konsept som «① Lokasjon» rett over — omdøpt til «Bytt lokasjon».
  Resten av lokasjon/lokalitet-bruken i appen er bevisst latt urørt — det er
  et koherent to-nivås begrepssystem (lokasjon = steget/det generelle,
  lokalitet = det spesifikke AO-stedet), ikke reell forvirring.
- ✅ **Skriftstørrelser** i `7-page-specific.css`: feltlabels, statustekst,
  latinske artsnavn i søk, tabellinnhold m.fl. hevet fra 0.7–0.78rem til
  0.8rem (samme minstestørrelse som juli-fiksen i `index.html`). Bevisst
  IKKE rørt: `.pill`/`.badge`/tekniske chip-elementer — de er et eget,
  konsekvent design-mønster, ikke leseinnhold.

**Gjenstår fra reviewen (ikke del av denne runden) — se punkt 23–29 under
(og punkt 30 for et vedlikeholdsforslag fra kodegjennomgangen), pluss
LocationDB-verifisering i prod (stedsnavnsøk uten innlogging), som allerede
er tracket som punkt #18 lenger ned i denne fila.**

## 30. Minimum-skriftstørrelse som egen CSS-variabel (fra kodegjennomgang 2026-09-26)

Skriftstørrelse-fiksen i punkt 22 (0.7–0.78rem → 0.8rem) ble gjort som
~16 separate literal-erstatninger i `7-page-specific.css`, ikke via en delt
CSS-variabel — selv om dette er andre gang samme minstestørrelse innføres
manuelt (første gang var juli-fiksen i `index.html`).

**Hvorfor:** neste gang minstestørrelsen endres (f.eks. til 0.85rem for en
fremtidig tilgjengelighets-runde) må samme manuelle søk-og-erstatt gjentas,
med risiko for å bomme på ett av stedene i stedet for å endre én variabel.

**Forslag:** innfør en `--font-size-min` (eller lignende) i
`public/css/1-tokens.css`, og la de aktuelle selectorene bruke `var(...)` i
stedet for literalen `0.8rem`. Lav prioritet — rent vedlikeholdsforslag,
ingen synlig effekt for brukeren.

## 29. Hjelpesiden dekker etter hvert mye (fra UX-review 2026-09-26)

Hjelpen er god, men vokser: «Kom i gang» kan drukne i etter hvert avanserte
konsepter som bilder, private kommentarer, sjeldenhetsvarsel og fellestur.

**Forslag:** behold dagens side som den er (den er ikke feil, bare stor),
men legg til en ultrakort «første gang»-ankerseksjon øverst med kun tre valg:
registrer i felt, etterregistrer, publiser. Lenke videre til resten derfra.

## 28. Touch-targets under 44px uten usynlig utvidelse (fra UX-review 2026-09-26)

✓-registrerknappen er visuelt kun 32×32px, men har et bevisst usynlig
utvidet trykkfelt via `::after` (`7-page-specific.css`, klassen
`.activity-submit-btn`, kommentert «Større touch-target uten å endre visuell
størrelse») — dette er allerede løst godt. ↩/🔒/klokke-knappene i besøkslinja
(`.obs-group-place-btn`/`.obs-group-lock-btn`/`.obs-group-time-btn`, 34×34px)
og et par andre småknapper mangler samme triks.

**Hvorfor:** for kulde, hansker og eldre brukere er 44px et bedre praktisk
minimum enn 34px, men å gjøre knappene visuelt større ville forstyrre
layouten i besøkslinja.

**Forslag:** bruk samme `::after`-mønster (usynlig utvidet trykkflate) på de
resterende småknappene i stedet for å gjøre dem visuelt større.

## 27. Modaler mangler dialog-semantikk for skjermleser/tastatur (fra UX-review 2026-09-26)

«Flere felt»-modalen, rediger-modalen (edit-modal.js), delingsdialogen
(share.js) og tidsmodalen (observations.js) er `div`-overlays uten
`role="dialog"`/`aria-modal`, uten fokusfelle og uten Escape-håndtering.

**Hvorfor:** rammer ikke bare skjermlesere, men også eldre brukere som
navigerer med tastatur eller annen presisjonsbegrenset input.

**Forslag:** en felles, enkel modal-hjelper (kan gjenbrukes av alle fire)
med `role="dialog"`, `aria-labelledby`, Escape-håndtering, fokusfelle og
retur av fokus til knappen som åpnet modalen når den lukkes.

## 26. Kartklikk oppfører seg ulikt med/uten stedsnavn synlig (fra UX-review 2026-09-26)

Med stedsnavn synlig på kartet velger et klikk lokaliteten direkte; med
navn skjult (se punkt #1 i Espen-lista over, `🏷️`-knappen) åpnes i stedet
en popup med en eksplisitt «Velg denne lokaliteten»-knapp
(`map.js`, `selectLocation()`/`bindPopup()`).

**Dette er et bevisst, dokumentert designvalg** (2026-09-09, se punkt #1
i Espen-lista over) — laget nettopp for å unngå feiltrykk når man ikke ser
hva man trykker på. Ikke en glipp, men verdt å revurdere: appen oppfører seg
ulikt avhengig av en innstilling brukeren kan ha glemt at de skrudde av.

**Forslag:** vurder om samme (tryggere) popup-modell bør gjelde uansett
label-synlighet, eventuelt med en egen «hurtigvalg på kart»-innstilling for
erfarne brukere som vil ha direktevalg tilbake.

## 25. «CA»-avkrysning: liten, utydelig, og skrivefeil i kommentar (fra UX-review 2026-09-26)

Estimert antall-avkrysningen («CA», ved siden av Antall-feltet) er en liten
checkbox med forklaring kun i `title` (usynlig på touch). Den legger
automatisk til kommentaren **«Estimert antal»** i `observation-commit.js`
(linje ~176) — mangler siste «l», skal være «Estimert antall» på bokmål.

**Hvorfor:** på mobil, med hansker/sol, er avkrysningen lett å overse eller
misforstå. Skrivefeilen går rett inn i AO-kommentarfeltet på hver berørte
observasjon.

**Forslag:** rett skrivefeilen (triviell, lav risiko). Vurder i tillegg en
tydeligere chip-utforming («ca.») med synlig «estimert»-tekst i valgt
tilstand, i stedet for en ren checkbox.

## 24. Etterregistrering uten tid kan vises som midnatt (fra UX-review 2026-09-26)

Velger man ikke klokkeslett i etterregistrering, lagres tom tid som `00:00`
internt i `timestamp`. CSV-eksporten tolker riktignok `00:00` som «tid ikke
satt» (`observations.js`), men observasjonslista og delingsvisningen kan
fortsatt vise `00:00` som om det var et reelt, valgt klokkeslett.

**Hvorfor:** brukeren valgte bevisst «ingen tid», men ser midnatt — skaper
usikkerhet om hva som egentlig ble registrert.

**Forslag:** skill datamodellen mellom «dato uten tid» og «faktisk 00:00».
Vis «tid ikke satt» (eller bare dato) i UI/delingsvisning når tid mangler.

## 23. Besøk-modellen (↩/🔒/klokke) er kraftig, men ikonbasert (fra UX-review 2026-09-26)

↩, 🔒 og klokke-ikonet i gruppeoverskriften i ③ styrer tid og gruppering av
observasjoner (se `docs/besok-og-tilbake-til-besok.md`). De har alle
`aria-label` (skjermlesere er OK), men den viktige nyansen — at nye arter
arver *besøkets* tidsspenn, ikke nåtid, og at et låst besøk kan låses opp
igjen — ligger kun i `title`, usynlig på touch (`observations.js`).

**Hvorfor:** «nye arter får kl. 17:09–17:18» er riktig oppførsel, men uvanlig
nok til at brukeren kan legge inn observasjoner i et gammelt, låst besøk
uten å forstå konsekvensen.

**Forslag:** når ↩ er aktivt, vis en mer eksplisitt, klikkbar statuslinje i
selve skjemaet (ikke bare ikon+tooltip), f.eks. «Registrerer i tidligere
besøk 17:09–17:18 · Avslutt». Vurder en kort bekreftelse første gang ↩
brukes mot et låst besøk.

## 21. Ønskeliste fra Espen (testar), 2026-09-09

Samla tilbakemelding frå Espen, som testar appen aktivt i felt. «FL» viser til
ei anna fugle-app han samanliknar med (ukjend akronym, spurt ikkje avklart).
Ikkje prioritert/implementert enno — sjå plan under kvar gruppe.

**Kart-visning:**
1. ~~Fjern namn på lokalitetane i kartvisninga (som i FL) – dei forkludrar
   heile GUI. Ev. ein knapp for å skru av/på lokalitetsnamn. Innstillinga bør
   hugsast (localStorage) til neste gong kartet opnast.~~ ✅ Implementert
   2026-09-09: `🏷️`-knapp øverst til høgre på kartsida. Default PÅ (viderefører
   dagens oppførsel for dei fleste — Kjetil sitt val, framfor å endre default
   for alle basert på éin testar sin tilbakemelding), hugsa i
   `localStorage['mapShowLabels_v1']`.
   **Oppfølging same dag:** med namn skrudd av var det ingen måte å sjå kva
   ein trykte på FØR ein blei send tilbake til hovudsida med lokaliteten
   valt — eit klikk på markør/polygon kalla `selectLocation()` direkte og
   navigerte vekk momentant. Fiksa ved å fjerne den direkte klikk-handleren
   og la Leaflets innebygde popup (namn + avstand + eksplisitt «Velg denne
   lokaliteten»-knapp, fanst frå før men blei aldri synleg pga. momentan
   navigasjon) vere einaste vegen til å velje. Polygon og markør deler no
   same popup-innhald.
2. ~~Alltid ha kartknappen tilgjengeleg, i tillegg til GPS-knappen (som i
   FL).~~ ✅ Implementert 2026-09-09: kartknappen (🗺️) er no alltid synleg.
   Har du ikkje GPS-fix enno, hentar han posisjonen først (som «Bruk
   GPS»-knappen) og opnar kartet automatisk når han er klar.
3. ~~Last nye lokalitetar etter kvart som ein panorerer i kartet (som i FL) –
   i dag hentast lokalitetar berre rundt eitt fast punkt/radius.~~ ✅
   Implementert 2026-09-28/29 (v1.53.19–22): `moveend`-lytting på Leaflet-
   kartet hentar nye lokalitetar for kartets nye senter, med ein fast trygg
   maksradius (uavhengig av zoom) og lokal 7-dagars cache for bbox-kall. Se
   `docs/kart-viewport-radius-og-cache.md`.
4. ~~Gjer det mogleg å velja polygon-lokalitetar ved å trykkja kor som helst
   inne i polygonet, ikkje berre på «pinnen» (som i FL).~~ ✅ Implementert
   2026-09-09: polygon-laget i `map.js` har no ein eigen klikk-handler som
   vel lokaliteten, i tillegg til senter-markøren.

**Redigering av observasjonar:**
5. Ved redigering av enkeltobs: gjer det enkelt å endra til annan lokalitet.
   Treng ein kartknapp i edit.html. Lokalitetssøk med prioritet på nærleik
   til aktuell GPS-posisjon kan vurderast i tillegg til kartsøk.
6. Gjer redigering av *alle* obsar på éin lokalitet mogleg (som i FL) –
   nyttig når mange fuglar er registrert på feil lokalitet ved eit uhell.

**Småting:**
7. ~~Avkryssingsboks for at antalet er estimert – legg automatisk til ein
   kommentar, t.d. «Estimert antal».~~ ✅ Implementert 2026-09-09: boks ved
   sida av «Vis underarter» i ② Observasjon. Legg til kommentaren «Estimert
   antal» ved registrering, hukast av ned igjen etter kvar registrering (eit
   val per observasjon, ikkje ei sesjonsinnstilling).
8. Knapp for å aktivera kommentarfelt direkte i observasjonsvindauget
   (② Observasjon), slik at ein slepp å opna redigering på nytt for å
   leggja inn kommentar. (FL har eit tannhjul for dette.)
9. Symbol/åtvaring for sparsame og sjeldne artar – fangar t.d. at fiskeørn
   er lagt inn ved eit uhell i staden for fiskemåse.

**Større, meir spekulative ønske:**
- Kunne registrera andre artsgrupper enn fugl.
- ~~Nynorske artsnamn.~~ ✅ Implementert 2026-09-30 (v1.53.23–26) som ei eiga
  innstilling, bygd trinnvis gjennom éin dag: hint → full erstatning → virkar
  i vanleg (ikkje-offline) søk òg. Gjeld foreløpig kun den lokale
  offline-artslista – sjølve registreringa til Artsobservasjoner er framleis
  alltid bokmål.
- Nynorsk språk i resten av grensesnittet (knappar, etiketter, hjelpetekst)
  – framleis ikkje starta, større omsetjingsarbeid enn artsnamn-biten.

**Status:** dei fire «kjappe vinn» (#1, #2, #4, #7) er implementert og
verifisert 2026-09-09 (sjå ✅-merka punkt over). Testdekning: nye unit-testar
i `tests/unit/observation-commit.test.js` (checkbox → kommentar), samt
manuell Playwright-verifisering av kartknapp-synlighet, polygonklikk og
label-toggle (localStorage-persistens bekrefta med reload).

**Oppdatering 2026-10-01:** også #3 (pan-basert lasting av lokalitetar) og
nynorske artsnamn (under «Større, meir spekulative ønske») er no
implementert og deployet til produksjon (v1.53.19–26). Alt punkt 21 sitt
innhald er dermed enten ✅ ferdig eller ført opp i grovplanen under som
framleis ikkje starta.

**Grovplan for resten (kode faktisk sjekka, ikkje starta):**
- *Middels*: #8 (kommentar-knapp i obs-vindauget – ny UI-tilstand i
  observations.js).
- *Større*: #5 (kartvel-knapp + nærleikssøk i edit.html), #6 (bulk-rediger
  alle obsar på ein lokalitet), #9 (treng ei datakjelde for
  sjeldenheit/rarity per art – uavklart om AO eller Artsdatabanken har dette
  tilgjengeleg via API).
- *Eigne prosjekt* (ikkje del av vanleg feature-arbeid): nynorsk UI-språk
  (stort omsetjingsarbeid, sjå status over – artsnamn-delen er allerede
  gjort) og andre artsgrupper (grunnleggande arkitekturendring –
  artssøk/lokal artsliste er i dag fugle-spesifikk).

Neste steg: avklar med Kjetil kva for punkt som skal inn i neste
feature-runde, og kva «FL» faktisk er (for å sjå konkret korleis dei har
løyst #1–4/#6/#8).

## ~~20. Sett opp staging på Pi-en også~~ ✅

~~I dag kjører staging (`enkel-ao-staging.fly.dev`) kun på Fly.io. Produksjon
(`ao.efugl.no`) kjører derimot på Raspberry Pi-en (se #7) — miljøene er
altså ulike, og det har allerede bitt oss: staging manglet `LOCATION_DB_PATH`
(stedssøk uten AO-innlogging virker derfor ikke der, men fungerer på Pi-en),
og staging kjørte en periode på 2 maskiner uten delt lagring (SQLite-data
ble usynlig avhengig av hvilken maskin som svarte).~~

→ Opprettet 2026-08-31: **`https://ao-staging.efugl.no`**, port 3015 på Pi-en.
(2026-09-15: domenet er erstattet med **`https://aos.efugl.no`**, samme port/oppsett.)
Egen mappe (`~/enkel-ao-staging`), egen database (bind-mounted `./data`,
atskilt fra produksjonens navngitte volum), deler kun den skrivebeskyttede
`shared-locations`-volumet med produksjon (så `LOCATION_DB_PATH` faktisk
virker — bekreftet med treff på "Herdla" uten AO-innlogging). Deploy:
`./deploy-staging-pi.sh` (kjører tester, rsync, `docker compose -f
docker-compose.staging.yml up -d --build`). Trafikken kommer inn via en
Cloudflare Tunnel på Pi-en; driftsdetaljene står i eierens egne driftsnotater.
Fly-staging (`enkel-ao-staging.fly.dev`) beholdes som i dag — ingen endring der.

## 15. Fjern kråke-unntak i toCsv (~juli 2026)

AO slo sammen kråke og svartkråke – begge fikk norsk navn "kråke" i navnebasen, noe som gir feil ved Excel-import.
Midlertidig workaround i `observations.js` `toCsv()`: når taxonName er "kråke" brukes latinsk navn (scientificNameHtml) i stedet.

Fjern unntaket når AO har fikset navnekonflikten. Se kommentar i kode (`TODO: Fjern dette unntaket...`).
Melding fra AO-support (2026-06-01, sak #11532): *"Det vil nok bli fikset snart."*

## ~~1. Oppdater dokumentasjon for v1.18.5 og v1.18.6~~ ✅
- ~~Changelog/docs mangler for de to siste patchene~~ → Oppdatert
- ~~Legg til instruksjon i CLAUDE.md~~ → Lagt til versjoneringsrutine

## 12. Utvid Playwright-tester til å dekke Galaxy-viewports

Playwright kan **ikke** se om en knapp er utenfor skjermen via `toBeVisible()` alene —
det sjekker bare CSS-synlighet (display/opacity/visibility), ikke viewport-plassering.
Det vi må gjøre er `boundingBox()` + sammenligne med `viewportSize().width`.

Det gjør vi allerede i `mobile-layout.spec.ts`, men kun for iphone-15-prosjektet.

**Hva som mangler:**
- Legg til `samsung-galaxy-412` i `playwright.config.ts` (412px, dpr 3.5, Android UA) — dette er S21/S24 Ultra-klassen
- Kjør de eksisterende boundingBox-testene mot dette prosjektet også
- Vurder: beholder vi 360px-prosjektet, eller bytter vi til 412px som er mer representativt for flaggskip?

**Merk:** 360px (nåværende) og 412px gir ulike feil — behold begge for å fange regresjoner på tvers.

## 10. Oppdater hjelpesiden (help.html)

- Layout-endringer siden sist: alder/kjønn flyttet inn i obs-seksjonen, section-optional fjernet, knapper omstrukturert i Send inn
- Gjennomgå help.html og oppdater skjermbilder/beskrivelser som ikke lenger stemmer
- Sjekk spesielt: beskrivelse av registreringsflyt og eksport-seksjonen

## 2. Medobservatører – nullstilling og avkryssing

**Auto-nullstilling ved ny dag:**
- Medobservatører skal automatisk fjernes/nullstilles hvis forrige observasjon ble registrert en annen dag enn i dag
- Hensikt: det er lett å glemme å ta bort medobservatør – en medobservatør satt i går skal ikke følge med videre
- Implementering: ved oppstart / first interaction, sjekk dato på siste lagrede observasjon. Hvis dato ≠ i dag → nullstill medobservatørfeltet

**Avkryssing:**
- Ved registrering av observasjon med medobservatører: legg til mulighet for å avkrysse disse
- Enten ved eksport (CSV) eller ved visning neste dag
- Gjelder enkel-ao / fugleobservasjoner-appen

## ~~6. Alder og kjønn – tilbake i obs-seksjonen~~ ✅

Implementert: alder og kjønn ligger nå som to kompakte dropdowns side om side under aktivitets-raden, inne i obs-seksjonen. Den separate "Tilleggsinfo"-seksjonen er fjernet.

## ~~11. Logging på Pi – loggvisning og rotasjon~~ ✅

~~- Når appen flyttes til Pi mister vi Fly.io sin innebygde logg-visning~~
~~- **Vurder loggvisning:** [Dozzle](https://dozzle.dev/)~~ → Loggvisning med Dozzle er satt opp i driftsmiljøet
~~- **Loggrotasjon er obligatorisk**~~ → `json-file` med `max-size: 10m`, `max-file: 3` er satt i `docker-compose.pi.yml`
- Gjenstår: avklar om Supabase-logging (logview) erstattes, suppleres eller droppes

## 7. Flytte enkel-ao til Raspberry Pi

Teknisk migrering er ferdig: appen kjører på Pi (`ao.efugl.no`, samme mønster som dagens-funn/efugl.no), Docker Compose + Cloudflare Tunnel er satt opp, deploy-script (`update-ao-pi.sh`) finnes, loggrotasjon er på plass (se #11).

**Avklart:** Fly.io (`enkel-ao.fly.dev`) beholdes som reserve/backup — slettes IKKE. `ao.efugl.no` er ny hovedadresse.

**Gjenstår:**
- Varselbanner på Fly-instansen som forteller brukere at `ao.efugl.no` er raskere/ny hovedadresse (implementert i `public/js/migration-banner.js`, viser kun på `*.fly.dev`)
- Avklar om Supabase-logging skal beholdes eller droppes

## 8. Settings-siden – responsivt design for desktop

- Settings-siden ser ut til å ha fast bredde og ser ikke bra ut på desktop
- Bør ha samme responsive layout som index.html (maks-bredde, sentrert, skalerer pent)
- Gjennomgå CSS og HTML-struktur for settings.html og juster

## 3. "Skjul funn til dato" (AO-felt)
- AO har et felt for å skjule observasjoner frem til en dato
- Brukes sjelden, bør IKKE ligge på index.html
- Plassering: Settings-siden
- Alternativer å vurdere:
  - **Alt A:** Enkel checkboks "Skjul funn i 1 uke" (hardkodet 7 dager fra registrering)
  - **Alt B:** Checkboks + datofelt for egendefinert dato
- Verdien lagres i localStorage og brukes automatisk i CSV-eksport (kolonne 16: "Skjul funn til dato")

## 9. Gjennomgang av testdekning (etter layout-endringer)

- Flere layout-endringer nylig: alder/kjønn flyttet inn i obs-seksjonen, section-optional fjernet, knapp-HTML omstrukturert
- Sjekk om eksisterende tester fortsatt dekker disse elementene korrekt
- Vurder om nye tester trengs for de endrede komponentene

## 4. Gjennomgang av testdekning
- Sjekk om eksisterende tester dekker alle scenarier etter nyere endringer
- Vurder om nye tester trengs for: AO-import, aktivitetspills, visuell layout, curl-baserte API-kall
- Identifiser eventuelle hull i test-coverage

## ~~6. Private lokasjoner – hente alle på én gang (ikke bare bbox)~~ ✅

Implementert i v1.23.0. `BindUserSitesGrid` henter alle private lokasjoner, cachet i `localStorage['ao_private_sites']` (24t TTL). Sammenslåing med bbox-sites skjer i `location.js`.

**Kjent begrensning:** Race condition ved kald start — hvis bruker åpner dropdown før bakgrunnshenting er ferdig, vises ikke fjerne private lokasjoner. Vurdert som uproblematisk i praksis (skjer bare aller første gang etter innlogging).

**Neste:** Sortering innen privat-bolken — egne private (⭐ `isMine`) skal sorteres før andre private (👤) innen privat-gruppen, men fortsatt på avstand innen hver undergruppe. Altså: super → public → mine private (avstand) → andre private (avstand).

---

## 13. Gjennomgang av fargebruk og visuelt theme

En bruker ga tilbakemelding om at appen har for mange forskjellige farger. Vi er ikke nødvendigvis enig, men det er verdt å vurdere:
- Kartlegg alle farger som brukes i appen (knapper, badges, statusfarger, header, bakgrunner)
- Vurder om fargepaletten er konsistent og om alle farger har en tydelig semantisk rolle
- Sjekk spesielt: er det farger som brukes i lignende kontekster men ser ulike ut?
- Bestem om noe skal harmoniseres, eller om vi aktivt forsvarer variasjonen

## 14. Verifiser auth-relogin-logging i prod

- Sjekk logger (Dozzle/Fly.io) for `AUTH-RELOGIN-REQUIRED` og `AUTH-RELOGIN-RESULT` etter noen dagers drift
- Verifiser at sliding expiration fungerer (få eller ingen relogin-events)
- Verifiser at credentials overlever restart (ingen "ingen lagrede credentials"-meldinger)
- Deployet 2026-03-22 med error-logging i `_full_relogin`

## 12. Jevnlig logg-gjennomgang

- Se gjennom Fly.io-loggene (eller Pi-logger etter migrering) jevnlig
- Se etter: feilmeldinger, warnings, timeout-mønstre, uventede statuskoder
- Bruk loggen aktivt som kilde til forbedringer (slik som med dagens-funn 2026-03-12 der logganalyse avdekket parallellitets-timeout, HTML-i-stedet-for-JSON og ugyldig push-subscription)

---

## 15. Eksport feiler for observasjoner på private lokasjoner som ikke er mine

- Observasjoner gjort på andres private lokasjoner forsvinner/mistes ved eksport
- Skjedde i felt 2026-03-22 – har skjedd flere ganger
- Undersøk: er det CSV-genereringen, AO-import, eller lagringen som mister disse?
- Sjekk om locationId/stedsnavn mangler eller blir filtrert bort for ikke-egne private steder
- Kritisk bug – tap av data i felt er uakseptabelt

---

## ~~16. ksalo.no — landingsside for mine apper~~ ✅

~~Kjøpt domenet ksalo.no. Skal være en enkel statisk landingsside med tiles/kort som lenker til appene som allerede kjører på Pi-en.~~

ksalo.no er live (HTTP 200) med tiles for Keycloak, Quarkus-app, .NET-app, Dagens fugl, Enkel AO (→ `ao.efugl.no`) og Drivstoffprisene. Simple-auth mangler som egen tile — vurder om den fortsatt er aktuell.

---

## 17. Stemmestyring i enkel-ao

- Vurder stemmestyring for rask registrering i felt, spesielt på mobil når hendene er opptatt
- Utforsk hvilke felter som egner seg best for taleinput først: art, antall, aktivitet og kommentar
- Avklar om dette skal bygge på nettleserens innebygde tale-API eller en enklere trykk-for-a-snakke-løsning
- Vurder robusthet i felt: vindstøy, dialekt, offline-begrensninger og behov for tydelig bekreftelse før lagring
- Prototypebranch `codex/stemmestyring` er vurdert: ikke merge direkte, men bruk som idebank. Se `docs/stemmestyring-vurdering.md`

---

## 5. Omfattende analyse av brukervennlighet
- Fokus på reell brukervennlighet for målgruppen: fuglekikkere i felt med mobil
- WCAG er IKKE relevant – dette er en privat app for folk med normalt syn (fuglekikking krever godt syn)
- Vurder:
  - Er flyten fra lokasjon → art → antall → registrer rask og intuitiv?
  - Fungerer det godt med kalde/våte fingre og hansker?
  - Er knapper og touch-targets store nok i felt?
  - Er informasjonshierarkiet tydelig – ser man det viktigste først?
  - Er det unødvendige steg eller klikk som kan fjernes?
  - Fungerer appen godt i sterkt sollys (kontrast)?
  - Er feilmeldinger og feedback tydelige nok i stressede situasjoner (fuglen flyr snart!)?

---

## 18. Stedsnavn-søk må virke for både innlogget og ikke-innlogget bruker

- Søk på stedsnavn (lokalitet-autocomplete) må fungere uavhengig av innlogging – spesielt i etterregistrering
- I dag: `/api/ao-autocomplete` søker lokal DB først (ingen innlogging nødvendig), deretter AO hvis innlogget
- Krav: en bruker som ikke er innlogget skal fortsatt kunne finne og velge et sted via navnesøk (lokal LocationDB)
- Verifiser at flyten faktisk gir treff uten innlogging – både i Felt- og Etterregistreringsmodus
- Sjekk at LocationDB (`LOCATION_DB_PATH`) er aktiv i prod (Pi) slik at ikke-innlogget søk har data å søke i

## 19. Vurder å slette ao-direct.html

`ao-direct.html` stammer fra da AO-innlogging ikke skulle vises for vanlige brukere.
Nå ligger innlogging synlig i innstillingene, og long-press-snarveien til siden er fjernet (v1.38.2).

- Fortsatt referert fra `autocomplete.js` som «Logg inn»-lenke for flere lokaliteter (linje ~112 og ~122)
- Vurder om den funksjonaliteten kan erstattes av / lenke til innlogging i innstillinger
- Hvis ja: fjern `ao-direct.html` og oppdater `autocomplete.js`-lenkene
- Sjekk også `api.js`/`autocomplete.js` for `CustomEvent`-dispatch som notifiserer ao-direct.html i samme tab
