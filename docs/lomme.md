# Tall i lommen (iPhone-appen fra 1.3.0)

To tall ved kameraet (Dynamic Island) og på låseskjermen, slik FotMob viser en kamp. Teknisk er det en
Live Activity. **Formålet styres fra serveren.** Appen kan bare vise «tittel, to navn, to tall, undertekst»,
og fra 1.4.0 inntil fire små tall under (`rader`). Alt av innhold kommer som data. En ny konkurranse krever derfor ingen ny versjon i App Store.

## Hva brukeren velger

Under Innstillinger i appen: **Av** (standard), **Automatisk**, en bestemt tavle, eller **Egne tall**.
Automatisk viser tavla som er satt som standard på serveren, ellers brukerens egne tall.

| Kan endres på serveren | Krever ny app-versjon |
|---|---|
| Tavler: navn, tall, farger, emoji, undertekst, sluttid | Ny utforming, f.eks. bilder |
| Hvilke egne tall som kan velges, og standardvalget (`EGNE_TALL`, `STANDARD_EGNE`, `FORVALGT`) | Ny måte å telle funn på telefonen (`hva`, `periode`) |
| Nye egne tall fra et `/api/`-endepunkt (`sti` + `felt`) | |

## Bruk

```bash
docker compose -f docker-compose.pi.yml exec enkel-ao python3 -m src.lomme \
    sett nyttaar --navn "Nyttårskryss" --venstre Bergen --hoyre Resten \
    --venstre-farge '#ff5a5a' --hoyre-farge '#7cc4ff' --slutter 2027-01-01T23:59 --standard
… python3 -m src.lomme tall nyttaar 41 57 --undertekst "Oppdatert 12:10"
… python3 -m src.lomme status
… python3 -m src.lomme slett nyttaar     # tas også ned på telefonene
```

En telle-jobb kjører `tall` hvert tiende minutt. Kjør den også når tallene er like: da fornyes aktiviteter
som nærmer seg åtte timer, og de som er over sluttiden, tas ned.

## Nyttårskryss i Hordaland

`src/nyttaarskryss.py` teller fuglearter per lag i AO 3 og oppdaterer tavla. Kjøres fra cron hvert tiende
minutt, og gjør ingenting utenom 31. desember til 3. januar kl. 12 og mellom kl. 00 og 06:

```bash
… python3 -m src.nyttaarskryss                              # tell, oppdater og send
… python3 -m src.nyttaarskryss --vis 2025-12-31 2026-01-02  # bare tell, uten å endre noe
… python3 -m src.nyttaarskryss --prov 2026-12-25 2026-12-27 # generalprøve med andre datoer og «Test» i tittelen
```

- Lagene er Midthordland (Askøy, Austevoll, Bergen, Bjørnafjorden, Samnanger, Øygarden) mot resten av
  Hordaland. Kommunen funnet er gjort i, avgjør.
- Lommen viser «Midt» og «Rest». Låseskjermen viser fulle navn, og på linja under tallene står Nordhordland,
  Voss/Hardanger og Sunnhordland hver for seg. Resten er unionen av de tre, ikke summen.
- 1.4.0 viser delområdene som egne kolonner (`rader`), 1.3.0 på linja under tallene (`undertekst`). Begge sendes.
- Underarter teller som arten. Familier, «ub.»-takson, usikre og ikke-spontane funn teller ikke.
- Svarer ikke AO, beholdes forrige stilling, og klokkeslettet i tittelen viser hvor gammel den er.
- Sesongen står øverst i fila og må endres hvert år.

## Siden et trykk åpner

Fra 1.4.0 åpner et trykk på tallene `/tavle.html?id=<tavle>`. Der står stillingen og artslistene: hva bare det ene
laget har, hva bare det andre har, og hva begge har. Eldre versjoner åpner appen der den var, og det gjør også egne tall.

- Siden er felles for alle tavler. Innholdet kommer fra `/api/lomme-side?id=…`, så en ny konkurranse krever ingen
  ny app-versjon. Artslistene er valgfrie (`grupper` i `sett_tavle`). En tavle satt fra kommandolinja viser bare tallene.
- `sett_tavle` legger stien i `innhold.lenke`. Siden må finnes i appen, så en helt ny side krever ny app-versjon.
- Når krysset er over, vises sluttstillingen til tavla slettes.
- Pågår en sending til AO, bytter ikke appen side.

## Hvorfor serveren sender tallene

En Live Activity får ikke hente noe fra nettet selv. Den oppdateres av appen mens den er åpen, eller av en
push fra serveren. En fil på R2 ville bare blitt lest når appen ble åpnet. Derfor sender `src/lomme.py`
tallene via APNs, med samme nøkkel som varslene (`APNS_*`).

- iOS stopper en Live Activity etter åtte timer. `send_ut` avslutter den etter 7 t 45 min og starter en ny
  (iOS 17.2 og nyere). På eldre iOS må appen åpnes.
- Første gang spør iPhonen på låseskjermen om live-aktiviteter er tillatt. Andre gang spør den om «Tillat
  alltid». Til brukeren har svart, får vi ikke tokenet til en aktivitet serveren har startet, og tallene står
  stille. En aktivitet startet av appen selv oppdateres også før det (sett i simulator, iOS 27.2).
- Sveiper brukeren den bort, avviser Apple tokenet. Den kommer da ikke tilbake før neste dag, eller når
  appen åpnes.
- Egne tall regnes ut på telefonen fra arbeidslista, en aktiv fellestur og sendt-loggen. De oppdateres når
  appen er åpen. Etter midnatt vises «Fra i går. Åpne appen for nye tall».

## Koden

| Hvor | Hva |
|---|---|
| `src/lomme.py` | Tavler, abonnenter, utsending, kommandolinje. Tabellene `lomme_tavle` og `lomme_abonnent` |
| `src/nyttaarskryss.py` | Teller stillingen i nyttårskrysset |
| `public/tavle.html`, `public/js/tavle.js` | Siden et trykk åpner |
| `enkel-ao-ios/skall/app-lomme.js` | Valget i Innstillinger, egne tall |
| `enkel-ao-ios/ios/App/App/LommeBro.swift` | Starter og stopper aktiviteten, melder push-tokenene til serveren |
| `enkel-ao-ios/ios/App/Lomme/` | Utseendet |

Formen på dataene er en kontrakt med appversjonene som er ute, se `ios-kontrakt.md`.

## Utprøvd

I simulator må appen signeres ad hoc (`CODE_SIGN_IDENTITY=-`). Usignert mangler den push-rettigheten, og tallene vises aldri.

- 27.12.2026: låseskjermen og Dynamic Island virker på en fysisk iPhone 17 Pro Max med 1.3.0.
- 28.12.2026: trykk åpner siden i simulator (iOS 27.2), ved kameraet med appen i bakgrunnen og på låseskjermen med appen lukket.
- Ikke bekreftet på fysisk telefon ennå: en tavle startet av serveren, oppdatering mens appen er lukket, og
  fornyelsen før åtte timer.
