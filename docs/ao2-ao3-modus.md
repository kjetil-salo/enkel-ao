# AO 2 eller AO 3: brukervalgt modus

Fra v1.78.0 velger brukeren selv hvilken Artsobservasjoner appen skal bruke, under
**Profil → AO-innlogging**. AO 2 er standard og merket «anbefalt». Valget gjelder hele
appen. Mønsteret er hentet fra Feltlogg, som har det samme valget som radioknapper på
innloggingssiden.

Bakgrunn: Artsdatabanken skrev 07.12.2026 at AO 2 skal fases ut og gradvis erstattes av
AO 3, uten dato. Kartleggingen av hver AO2-avhengighet mot AO3s `/core/`-API ligger i
eierens notater (`ao3-overgang.md`). Denne modusen er grunnmuren: funksjoner flyttes over
til AO 3 én for én, og hver flytting fjerner en «ikke tilgjengelig»-melding.

## Slik virker valget

- Lagret i `localStorage` som `aoModus_v1`. AO 3 lagres som `'ao3'`, AO 2 som fravær av
  nøkkelen. Alt annet tolkes som AO 2. Kode: `public/js/ao-modus.js`.
- **Et bytte krever ny innlogging.** Passord, AO2-tokens, egne lokaliteter, meldingscache
  og arbeidsliste-sesjonen fjernes (`SESJONSNOKLER` + `fjernOverforingssesjon()`).
  Brukernavnet står igjen som utgangspunkt. Som Feltlogg: man logges ut av tjenesten man
  forlater.
- **AO3-modus krever e-post.** AO 3 godtar ikke brukeralias ved innlogging. Sjekkes både i
  klienten og på serveren (`ao3_requires_email`).
- Kontomerket i toppraden viser «KS · AO3» i AO3-modus, så avviket synes uten å åpne Profil.

## Hva skjer i AO3-modus

| Funksjon | AO3-modus |
|---|---|
| Innlogging | `/api/ao-login` med `mode: 'ao3'` går bare til AO 3. AO 2 spørres aldri |
| Sende funn | Rett til `/api/ao3-import` (`src/ao3_import.py`), uten AO2-innlogging først |
| Funn AO3-veien ikke tar direkte | «Kopier og åpne AO3» (manuell import). Gjelder medobservatører, bilde, «interessant», andrehånds, ikke spontan, skjult til, og både offentlig og privat merknad |
| Egne private lokaliteter | Hentes fra AO 3 (`/api/ao-private-sites` POST) |
| Kart og lokalitetssøk | Som før. Offentlige lokaliteter kommer fra AO3s `ByBoundingBox` og lokal database |
| Pattedyr | Sendes via AO 3, som for e-postkontoer fra før |
| Opprette lokalitet | Ikke tilgjengelig |
| Sjeldenhetsvarsel, køteller | Vises ikke (krever AO2-tokens) |
| Tidligere sendt (liste, redigering, sletting, bilde etterpå) | Melding med lenke til «Mine sider» på AO 3 |
| Prosjekter | Melding i prosjektvelgeren |
| Arts-tall og meldinger | Melding på `/artsobservasjoner.html`. Lista over egne lokaliteter virker |
| Meldingsvakt (push) | Skjult på `/varsler.html` |
| Overføring av arbeidslista | Avvist. Eierbeviset leses fra AO2s profilside. En innhentet liste kan heller ikke sendes i AO3-modus (409 `ao3_arbeidsliste` på serveren) |
| Medobservatørsøk | Gir ingen treff (krever AO2-tokens). Fritekst virker, men funnet går da til manuell import |

Den sentrale sperren er i `public/js/api.js`: `loggInnMedLagretLegitimasjon()` svarer
`false` uten nettverkskall, og `ensureAoTokens()` henter bare egne lokaliteter via AO 3 og
svarer `false`. Funksjonene som krever AO2-tokens, blir dermed stille i stedet for å logge
inn på AO 2 i bakgrunnen.

## AO2-modus

Uendret, inkludert AO3-reserven når AO 2 er nede (`docs/ao3-reserve.md`).

## Kjent begrensning

En meldingsvakt som var slått på før byttet til AO 3, fortsetter på serveren med sin
egen AO2-innlogging til den slås av. Bryteren skjules i AO3-modus, så den må slås av før
byttet om man ikke vil ha varslene.

## Tester

- `tests/test_ao_import.py::test_ao_login_ao3_modus_spor_aldri_ao2`: AO 2 kalles aldri,
  alias og innhentet arbeidsliste avvises.
- `tests/unit/ao-modus.test.js`: standardverdi, lagring, og at api.js ikke spør AO 2.
- `tests/unit/direct-send-stream.test.js`: sending i AO3-modus går rett til `/api/ao3-import`.
