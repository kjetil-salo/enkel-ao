# Nye brukere uten AO-konto

Enkel-AO bygger ikke eget registreringsskjema og proxyer ikke registreringen. Appen
lenker til Artsobservasjoners egen registreringsside og forklarer stegene.

## Registreringsadressen

`https://login.artsobservasjoner.no/account/register`. Den erstatter det gamle,
tunge skjemaet på `www.artsobservasjoner.no/UserAccount` (byttet 03.12.2026).

Skjemaet ber om e-post, passord, navn, bosted, land, bildelisens og et
**brukeralias**, og ikke om gateadresse. Samme konto gjelder i gamle AO (AO2) og
AO3. Brukeren må bekrefte e-postadressen før kontoen kan brukes.

## Hvor brukeren møter det

Alle innloggingsinnganger i appen (statusmerket «Logg inn» i toppraden,
«Publiser med ett trykk – logg inn», lokalitetssøket, sendt-siden osv.) går til
`/profil.html`. Der vises «Ny her?»-blokken (`#ny-ao-bruker`) rett under
innloggingsfeltene når enheten ikke har noen lagret AO-innlogging.

- Blokken vurderes ved sidelast, etter vellykket innlogging og ved «Fjern
  innlogging», ikke ved hvert tastetrykk. Feltene lagres i localStorage mens man
  skriver, og blokken ville ellers forsvunnet under fingrene på brukeren
- En mislykket innlogging (typisk: e-posten er ikke bekreftet ennå) skjuler ikke
  blokken
- Innloggede brukere ser bare den korte lenka i `settings.ao_login.desc2`

## Når innloggingen avvises

29.12.2026 prøvde en ny bruker elleve ganger uten å komme inn. Feilteksten sa bare «Feil epost,
brukernavn eller passord». Nå får brukeren hjelp to steder:

- **Serveren** (`_innlogging_avvist` i `server.py`) svarer 401 med `code: 'ao_innlogging_avvist'` og
  en tekst som sier hva man kan gjøre. iPhone-appene som er ute, viser den ordrett. Andre feil fra AO
  sendes uendret. Med brukernavn i stedet for e-post viser appen sin egen, innebygde tekst.
- **Profilsiden** viser `#ao-login-hjelp`: Glemt passord, Opprett konto og Skriv til oss. Den vises
  ikke når AO er nede. I iPhone-appen kommer den med første versjon etter 1.4.0.

## Hva teksten lover

- Kontoen opprettes hos Artsdatabanken og er gratis
- Brukeren får en e-post som må bekreftes (sjekk søppelpost)
- Kom tilbake og logg inn med e-postadressen og passordet
- Observasjonene blir liggende i appen så lenge

Teksten lover **ikke** automatisk innlogging. E-post som brukernavn virker på
profilsiden: AO2 prøves først, og avviser AO2 en e-postinnlogging, prøver appen AO3
(`allowAo3` i `/api/ao-login`, se `docs/ao3-reserve.md`). Brukeraliaset fungerer
også mot AO2. Feltet heter derfor «E-post eller brukernavn».

Kjent begrensning: en konto som bare kommer inn via AO3 kan publisere, men ikke
opprette nye lokaliteter (krever AO2, se `docs/pattedyr-mvp.md`).

## Arbeidslista

Lenken har alltid `target="_blank" rel="noopener"`. Arbeidslista ligger i
localStorage og overlever uansett, men en navigering i samme vindu ville tatt
brukeren ut av appen, og i en standalone-PWA finnes ingen tilbakeknapp.

Voktes av `tests/unit/registreringslenker.test.js` (alle registreringslenker
peker til ny adresse og åpner i ny fane, ingen `UserAccount`-lenker igjen,
nb/nn-nøkler finnes) og `tests/e2e_playwright/tests/profil-ny-bruker.spec.ts`
(blokken vises, åpner ny fane, arbeidslista er urørt).
