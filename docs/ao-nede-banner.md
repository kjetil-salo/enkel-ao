# Gult banner når Artsobservasjoner er nede

Innført i v1.75.2 (08.12.2026), under et AO-utfall der `www.artsobservasjoner.no` svarte
502 mens `login.` og `mobil.` svarte 200.

## Hva brukeren ser

Øverst på forsiden, profilsiden og «Tidligere sendt»:

> ⚠️ **Artsobservasjoner er nede akkurat nå.** Du kan fortsette å registrere her, men må
> vente med å sende til AO til den er oppe igjen. ✕

- ✕ lukker banneret for resten av økten (`sessionStorage.aoNedeLukket_v1`). Flagget
  nullstilles når AO er oppe igjen, så et nytt utfall vises på nytt.
- Banneret forsvinner av seg selv innen ca. 35 sekunder etter at AO virker igjen.
- I Offline-modus spørres det aldri.

Innlogging på `profil.html` mens AO er nede (`ao2_unavailable_before_import` eller
`ao3_login_unconfirmed`) sier nå at AO er nede (`settings.ao_login.ao_nede` /
`ao_nede_epost`). Før så det ut som feil brukernavn eller passord. Uten e-post som
brukernavn nevnes AO3-reserven (`ao3-reserve.md`).

## Hvordan

- **`GET /api/ao-status`** → `{nede, status, sjekket}` (`src/ao_status.py`). Én GET mot
  AOs forside (`AO_URL`). Nede = 5xx, ingen forbindelse eller `borte`
  (404/410, annet nettsted, eller AO 3 på adressen). Andre 4xx regnes som oppe. Svaret har også
  `varig` og `borte`, og teksten avhenger av innloggingen, se `ao2-ao3-modus.md`.
- **Mellomlagret for hele serveren:** 60 s når AO er oppe, 15 s når den er nede. AO får
  dermed høyst ett kall i minuttet fra oss når alt er normalt, uansett antall brukere.
- **`public/js/ao-status.js`** spør hvert 2. minutt, hvert 20. sekund mens AO er nede,
  og ved retur til fanen. Feiler kallet til vår egen server, endres ingenting — det er
  ikke AOs feil.
- Dekket av `tests/test_ao_status.py`.

## Begrensning

Sjekken ser bare på forsiden til `www.artsobservasjoner.no`. Et utfall som bare rammer
importen eller ett enkelt endepunkt, gir ikke banner.
