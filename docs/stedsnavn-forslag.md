# Navneforslag fra Kartverkets stedsnavn (TODO 48)

Status 04.12.2026: **nett-delen er i prod fra v1.72.1.** Offline-delen er analysert, ikke
bygget.

## Behov

På tur der det ikke finnes AO-lokaliteter i nærheten (feltmelding fra Vossafjellene) vil
man ha et hint om hva en ny privat lokalitet kan hete. Andres private lokaliteter er feil
kilde (personopplysninger, navn som «Hytta»). Riktig kilde er Kartverkets sentrale
stedsnavnregister: åpne data, CC BY 4.0, med alle offisielle navn på vann, topper, myrer
og støler.

## Kilden: Geonorges stedsnavn-API

`https://ws.geonorge.no/stedsnavn/v1/punkt`, uten nøkkel. Målt 04.12.2026:

- **Bare punktsøk** med `radius` (maks 5000 m) og `treffPerSide` (maks 500). Ingen bbox.
- **Treffene er ikke sortert på avstand.** `meterFraPunkt` er avstand til selve geometrien
  (f.eks. strandlinja på et vann), ikke til midtpunktet. Vi sorterer selv.
- Over 500 treff er siden et tilfeldig utvalg. I tette strøk spør vi derfor på nytt med
  750 m radius.
- Filterparameteren `filtrer` inneholder «å» og må URL-kodes (et rått kall svarte ikke JSON).

## Hva PoC-en gjør

- `GET /api/stedsnavn?lat=&lon=` (`handle_stedsnavn_naer` i `src/api_handlers.py`): proxy
  mot Kartverket, de ti nærmeste unike navnene. Ugyldige koordinater gir 400. Feil hos
  Kartverket gir tom liste og 200, ikke 500 (ekstern-API-konvensjonen).
- `public/js/stedsnavn.js`: velger de tre nærmeste innenfor 5 km og tegner dem som knapper
  under navnefeltet: «Flatafjellet · fjell · 280 m SØ». **Et trykk fyller feltet. Feltet
  fylles aldri av seg selv.** Kilden vises («Stedsnavn © Kartverket», krav i CC BY).
- Koblet inn i begge stedene man oppretter lokalitet:
  - ➕ i hovedskjemaet (`initCreateSite` i `location.js`), med GPS-posisjonen. Det er denne
    man bruker i felt.
  - Nål på kartet (`map.js`), oppdatert når nålen dras.
- `stedsnavn.js` ligger i `STATIC_ASSETS` i `sw.js`. Den er importert av `location.js`, og
  manglet den offline, ville hele hovedskjemaet stoppet.

### Målt mot ekte data

| Sted | Tre første forslag |
|---|---|
| Vossafjellene (60,73, 6,55) | Flatafjellet (fjell, 280 m), Skorsetvatnet (vann, 750 m), Merkesgroi (bekk, 750 m) |
| Bergen sentrum (Nygårdsparken) | St. Jacobs kirke, Grieghallen, Nygårdsparken |
| Jæren (59,0, 5,6) | Viste, Langerind, Dalheim (gårdsbruk) |

**Filter lagt til i PoC-en:** i byen kom «Bergen kommune» (181 m), «Vestland fylke» og
tunneler øverst. Kartverket gir administrative navn avstand til nærmeste grense, så de ligger
«nær» alle punkt. `Kommune`, `Fylke`, `Land`, `Annen administrativ inndeling` og `Tunnel`
filtreres nå bort sammen med `Adressenavn`.

### Retning bare når den peker riktig (v1.72.1)

Kartverkets avstand gjelder nærmeste del av geometrien, mens retningen bare kan regnes mot
representasjonspunktet (`/punkt` gir ikke geometrien). Bukkafjellet i Samnanger er to
punkter og ble vist som «440 m NV», der NV pekte mot det andre punktet. Spriker avstanden
til punktet mer enn 100 m eller 25 % fra Kartverkets avstand, vises bare avstanden
(`retningErTroverdig()` i `stedsnavn.js`).

Kartet er OpenStreetMap som standard, og der kan en topp hete noe annet enn hos Kartverket
(samme topp: «Bukkafjellet 1129» i OSM, «Småbrekkebukken» hos Kartverket).

## Offline: plan for steg 2

Ferdig skissert (og skrevet, men aldri testet) på den gamle grenen `feature/stedsnavn-forslag`
(`~/git/enkel-ao-stedsnavn`, basert på v1.65.0):

- `GET /api/stedsnavn-omrade?north=&south=&east=&west=`: dekker et offline-område med et
  rutenett av sirkler (5 km radius, ~7 km mellom sentrene). 250 km², som er taket for et
  offline-område, gir 9–12 kall mot Kartverket med 0,2 s pause. Tak på 40 kall og 300 km².
- Lagres i IndexedDB sammen med området, i et nytt lager `stedsnavn`. Det krever
  **`OFFLINE_DB_VERSION` 1 → 2**.
- «Synk offline-områder» henter navnene også for områder lastet ned før funksjonen fantes.

**Risiko som må håndteres før steg 2:**

1. **Oppgraderingen av IndexedDB** kan blokkeres av en annen åpen fane med gammel kode.
   Den gamle grenen lukker databasen ved `onversionchange`. Det må testes med to faner og på
   iOS, der offline-kartet er viktigst.
2. **Mengden data er liten** (noen hundre til et par tusen navn per område), men nedlastingen
   blir 9–12 kall lengre. Feiler den, skal kartnedlastingen fullføre uten navn, slik
   skissen gjør.
3. **Sletting av område** må også slette navnene. Det er med i skissen.

## Personvern

Posisjonen sendes til Kartverket gjennom vår server. Kartverket ser serverens IP, ikke
brukerens, og kallet inneholder ingen identitet. Bare når brukeren åpner «Opprett ny
lokasjon».

## Åpne spørsmål til Kjetil

1. Tre forslag, eller flere?
2. Skal forslaget kunne få retning i navnet («Flatafjellet SØ»)? AO godtar to private
   lokaliteter med samme navn, men de er vanskelige å skille i lista etterpå.
3. Skal ➕ vise forslag også når det finnes AO-lokaliteter i nærheten? PoC-en gjør det alltid.
4. Offline (steg 2) nå, eller først etter at nett-delen har vært i bruk en stund?
