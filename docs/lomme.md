# Tall i lommen (iPhone-appen fra 1.3.0)

To tall ved kameraet (Dynamic Island) og på låseskjermen, slik FotMob viser en kamp. Teknisk er det en
Live Activity. **Formålet styres fra serveren.** Appen kan bare vise «tittel, to navn, to tall, undertekst»,
og alt av innhold kommer som data. En ny konkurranse krever derfor ingen ny versjon i App Store.

## Hva brukeren velger

Under Innstillinger i appen: **Av** (standard), **Automatisk**, en bestemt tavle, eller **Egne tall**.
Automatisk viser tavla som er satt som standard på serveren, ellers brukerens egne tall.

| Kan endres på serveren | Krever ny app-versjon |
|---|---|
| Tavler: navn, tall, farger, emoji, undertekst, sluttid | Ny utforming, f.eks. tre tall eller bilder |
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

## Hvorfor serveren sender tallene

En Live Activity får ikke hente noe fra nettet selv. Den oppdateres av appen mens den er åpen, eller av en
push fra serveren. En fil på R2 ville bare blitt lest når appen ble åpnet. Derfor sender `src/lomme.py`
tallene via APNs, med samme nøkkel som varslene (`APNS_*`).

- iOS stopper en Live Activity etter åtte timer. `send_ut` avslutter den etter 7 t 45 min og starter en ny
  (iOS 17.2 og nyere). På eldre iOS må appen åpnes.
- Første gang spør iPhonen på låseskjermen om live-aktiviteter er tillatt. Andre gang
  spør den om «Tillat alltid». Til brukeren har svart, får vi ikke tokenet til en aktivitet serveren har startet, og tallene står stille. En aktivitet startet av
  appen selv oppdateres også før det (sett i simulator, iOS 27.2).
- Sveiper brukeren den bort, avviser Apple tokenet. Den kommer da ikke tilbake før neste dag, eller når
  appen åpnes.
- Egne tall regnes ut på telefonen fra arbeidslista, en aktiv fellestur og sendt-loggen. De oppdateres når
  appen er åpen. Etter midnatt vises «Fra i går. Åpne appen for nye tall».

## Koden

| Hvor | Hva |
|---|---|
| `src/lomme.py` | Tavler, abonnenter, utsending, kommandolinje. Tabellene `lomme_tavle` og `lomme_abonnent` |
| `enkel-ao-ios/skall/app-lomme.js` | Valget i Innstillinger, egne tall |
| `enkel-ao-ios/ios/App/App/LommeBro.swift` | Starter og stopper aktiviteten, melder push-tokenene til serveren |
| `enkel-ao-ios/ios/App/Lomme/` | Utseendet |

Formen på dataene er en kontrakt med appversjonene som er ute, se `ios-kontrakt.md`.
