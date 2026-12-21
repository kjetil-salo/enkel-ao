# Kart: åpne på valgt lokalitet og lokalitetssøk (v1.79.0)

## Hva brukeren får

1. **Kartet åpner der lokaliteten er.** Velger man en lokalitet fra søkelista
   (autocomplete) i ①, åpner kartknappen kartet på den lokaliteten — markert med
   en oransje ring — i stedet for på GPS-posisjonen. Bakgrunn: feltmelding
   21.12.2026. Det var tungvint å etterregistrere: stedet var valgt, men kartet
   åpnet der man sto, og man måtte lete seg fram igjen.
2. **Søk på kartsiden.** En 🔍-knapp ved «Tilbake» folder seg ut til et
   søkefelt mellom «Tilbake» og ➕. Valgt treff flytter kartet dit, og feltet
   lukker seg. Escape eller tomt felt ved blur lukker også. Lukket er søket bare
   en knapp på 44 px, så det ikke tar plass fra kartet.

## Hvor posisjonen kommer fra

AOs `FindSitesByNameForAutocomplete` gir navn og ID, ikke posisjon. Derfor:

- **Server** (`fetch_ao_autocomplete` i `src/api_handlers.py`): treff fra den
  lokale lokalitetsbasen får `lat`/`lon`, og AO-treff uten posisjon slås opp i
  basen (`LocationDB.koordinater_for()`, `_legg_til_koordinater()`). Nye felt i
  svaret, ingen fjernet — trygt for iPhone-appen (`ios-kontrakt.md`).
- **Klient** (`posisjonForTreff()` i `public/js/autocomplete.js`): bruker
  treffets egen posisjon. Mangler den, slås ID-en opp blant brukerens egne
  private lokaliteter (`getCachedPrivateSites()`). Offline-treff fra IndexedDB
  har posisjonen med seg.
- Er posisjonen fortsatt ukjent (helt ny lokalitet som ikke finnes noen av
  stedene), sendes `null`. Kartknappen åpner da på GPS som før, og kartsøket
  viser «Fant ikke posisjonen til …».

`initAutocomplete()` sin `onSelect` kalles nå med `(navn, id, posisjon)`.
Eksisterende kallere som bare leser to argumenter, er upåvirket.

## Flyten fra ① til kartet

- `saveCurrentPlace(navn, id, posisjon)` lagrer `lat`/`lon` i `current_place_v1`,
  og `loadCurrentPlace()` gir `posisjon` når den finnes. Andre måter å sette
  plass på (GPS-lista, kartvalg, manuelt navn) lagrer uten posisjon og
  overskriver dermed en gammel posisjon.
- `valgtLokalitetMedPosisjon()` i `main.js` bruker posisjonen bare hvis lagret
  plass har samme navn som det som står i ① nå.
- Bare kartknappene for aktiv plass (`apneKartForAktivPlass`) sender `fokus`.
  🗺️ i «Rediger gruppe» bruker samme `handleOpenMapImmediately()` uten fokus:
  der gjelder valget en annen gruppe, ikke stedet i ①.
- `openMapPage(..., { fokus })` legger `fokus: {lat, lon}` i `mapData`.

## På kartsiden (`public/js/map.js`)

- `gaTilSted(lat, lon)` flytter kartet (minst zoom 15), tegner ringen og setter
  `stedValgtPaKartet`, `userHasMovedMap` og `initialGpsZoomDone`. Uten dette
  ville første GPS-fiks — eller oppstartsvakten på zoom — dratt kartet tilbake
  til brukeren. `updateUserPositionOnMap()` hopper over sentreringen når
  `stedValgtPaKartet` er satt.
- `setView` skjer etter at `moveend` er koblet på, så panorer-og-oppdater henter
  lokalitetene rundt stedet på vanlig måte.
- `fokus` slettes fra `mapData` etter bruk, så en reload av kartet ikke hopper
  tilbake.
- Søkefeltet skjules i pin-drop-modus (`.skjult`), der hint-banneret står
  øverst, og i funnoversikten (`?mode=funn`).
- Ringen har ingen egen navnelapp: lokalitetsmarkøren viser allerede navnet.

## Fallgruve

`initAutocomplete()` setter `position: relative` på feltets **forelder**. Feltet
ligger derfor i et eget indre `<div class="kart-sok-felt">`. Lå det rett i den
absolutt plasserte `.kart-sok`, ble `right` ignorert og feltet dekket ➕-knappen
(fanget av `map-pin-drop.spec.ts`).

## Tester

- `tests/test_ao_sites_helpers.py::test_autocomplete_gir_treff_posisjon_fra_lokal_db`
- `tests/unit/autocomplete.test.js` (`posisjonForTreff`, `onSelect` med posisjon)
- `tests/unit/storage.test.js` (posisjon i `current_place_v1`)
- Ingen egen E2E for søket ennå. Verifisert for hånd i Chrome mot lokal server.
