# Talekommandoer (beta)

Innført i v1.75.0–v1.75.4 (08.12.2026). Av som standard, slås på øverst i Innstillinger
(«🎙️ Talekommandoer (beta)», `localStorage.taleKommandoer_v1 = '1'`).

Erstatter ikke den gamle prototypen vurdert i `stemmestyring-vurdering.md`, som brukte
nettleserens talegjenkjenning og fuzzy artsmatching. Her går lyden til en språkmodell
som får artslista som ordliste, og appen gjetter aldri når noe er tvetydig.

## Hva brukeren kan si

| Sagt | Kommando | Hva appen gjør |
|---|---|---|
| «ny lokasjon Solheimsviken» | `lokasjon`, `navn` | Slår opp i `/api/ao-autocomplete` (med GPS for avstand), velger eksakt → starter med → nærmeste treff |
| «sett lokasjon nærmeste» | `lokasjon`, `naermeste: true` | Ferskt GPS-punkt, `fetchAoSites` innen 1 km, deretter 3 km, kortest avstand vinner |
| «to gråmåke næringssøkende» | `art`, `antall`, `aktivitet` | Registrerer på gjeldende lokasjon via vanlig `commitObservation()` |
| «… og tre sidensvans overflygende» | flere `art` | Utføres i rekkefølge |
| «legg til to gråmåker» | `leggtil` | Øker antallet på en eksisterende rad, se under |

Lokasjonsbytte gir en stor splash «📍 Byttet til …» midt på skjermen. Uten den merket
brukeren ikke at lokasjonen var byttet.

Resultatet vises i en boble under knappen: hva som ble hørt, og en linje per kommando.
Stopper på første feil; kommandoene før feilen er allerede utført.

## Regler

- **En art legges ALLTID på gjeldende lokasjon.** Er ingen valgt, feiler kommandoen.
  Appen gjetter aldri en lokasjon.
- **Uten antall blir det 1. Uten aktivitet blir det «Ikke oppgitt»** (se
  `ukjent-antall-og-uoppgitt-aktivitet.md`), ikke sist brukte aktivitet.
- **Arten må finnes eksakt** i den lokale artslista (`searchOfflineSpecies`, ikke grupper).
  Gemini får alle artsnavnene i instruksen og skal svare med navnet slik det står der,
  også når det sies i flertall («gråmåker» → «gråmåke»).
- **«Legg til» gjetter aldri** (`finnObsAaOke()` i `tale.js`). Kandidater er usendte rader
  (`!sentTs`) med arten på gjeldende lokasjon:
  - sagt aktivitet → bare rader med den aktiviteten
  - nøyaktig én kandidat → antallet økes
  - ingen → det registreres en ny rad («(ny rad)» i boblen)
  - flere → ingenting skjer, boblen ber brukeren si aktiviteten

## Arkitektur

- **`public/js/tale.js`** — knapp, opptak (`MediaRecorder`, maks 12 s, trykk igjen for å
  stoppe), kall til serveren og utføring av kommandoene. Rene funksjoner
  (`velgLokalitet`, `velgAktivitet`, `naermesteLokalitet`, `finnObsAaOke`) er dekket av
  `tests/unit/tale.test.js`. `main.js` gir den `settLokalitet`, `registrer`, `lagre` og
  `oppdaterSkjema`, så den eier ikke `appState` selv.
- **`POST /api/tale-kommando`** — `{lyd: base64, mime, aktiviteter}` → `{ok, hort,
  kommandoer, modell}`. Serveren tolker bare, den registrerer aldri noe. Kvote 60 kall per
  10 min per IP. Feil gir `{ok: false, error}`. Body-tak 5 MB, lyd maks 3 MB.
- **`src/tale.py`** — sender lyden rett til Gemini (`generateContent` med `inlineData`),
  med JSON-skjema (`responseSchema`) og eksempler i instruksen. Samme modellkjede som
  ask-ao (`GEMINI_TALEMODELLER`, standard `gemini-3.1-flash-lite,gemini-3.5-flash-lite`),
  neste modell prøves ved feil. Dekket av `tests/test_tale.py`.
- **Aktivitetene** sendes fra klienten (tekstene i aktivitetsvalget), så Gemini svarer med
  ord som finnes i lista.
- **Personvern:** loggen får bare kommandotypene, ikke hva som ble sagt.

## Fallgruver vi gikk i

- **Gemini splittet «to gråmåke» i to art-elementer uten antall.** Rettet med eksempler
  i instruksen, setningen «én art er alltid ett element», og alle felt påkrevd i skjemaet.
- **Knappen rullet med siden på iPhone** (v1.75.3). `.card` har `backdrop-filter` i mørkt
  tema, og det gjør kortet til referanse for `position: fixed`. Knappen og boblen flyttes
  derfor til `<body>` ved oppstart. Test i mørkt tema og WebKit, ikke bare Chromium i lyst
  tema, der feilen ikke synes.
- **Plassering:** knappen står rett under topplinja når den er synlig (så den ikke dekker
  ⋯-menyen), og helt øverst til høyre når man har scrollet. `top` settes fra headerens
  `getBoundingClientRect()` ved scroll/resize, med `max(env(safe-area-inset-top) + 8px, …)`.

## Drift

- `GEMINI_API_KEY` i `.env` på serveren (prod og Pi-staging). Nøkkelen er foreløpig lånt
  fra ask-ao. Uten den svarer endepunktet «Tale er ikke satt opp på denne serveren».
- Ikke offline: krever nett til både vår server og Gemini.

## Ikke bygget ennå

- Fjerne/endre en registrering med tale («angre», «fjern siste»)
- Alder, kjønn og medobservatører
- Egen Gemini-nøkkel for enkel-ao og kostnadsoversikt
