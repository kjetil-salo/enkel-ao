# Tydeligere feltregistrering

Dato: 2026-12-04. Godkjent retning fra eieren i samtalen: behold registrering
med ett trykk på aktivitet; behold alder og kjønn synlige; forklar snarveien;
gi angre i bekreftelsen i 2500 ms; gjør låste felt tydeligere.

## F1: Veiledning og registreringskontroller

- Utvid eksisterende startveiledning med ett-trykksregistrering, alder/kjønn,
  angre og skille mellom arbeidsliste og publisering. Ikke vis ny intro til
  eksisterende brukere som har lest den gamle.
- Kort hjelpetekst ved aktivitetene, kun frem til første registrering på enheten.
- «Registrer med aktivitet», hake foran knappenavn, native button-elementer,
  tydelige kanter og lett avrundet form. Minst 44 px trykkhøyde.
- Antall, alder og kjønn er synlige med flate, grå, deaktiverte felt før art
  er valgt. Forklar sperringen med «Velg art for å aktivere feltene».
- Aktivitetspills er disabled når art/antall/sted ikke er klare.
- Behold breddelogikken fra PR #19 og eksisterende horisontal aktivitetsrulling.

Akseptanse: ingen ekstra registreringstrykk, alder/kjønn aktiveres ved artsvalg,
ingen aktivitet kan lagre før skjemaet er klart, lesbare etiketter i alle temaer.

## F2: Angre siste registrering

- Registreringsbekreftelse med antall, art, aktivitet og Angre i 2500 ms.
  Andre toast-varigheter beholdes. Den neste registreringen erstatter meldingen.
- Avbryt gamle toast-timere: en eldre melding skal ikke skjule en nyere eller
  etterlate en usynlig klikkbar angreknapp.
- Angre finner nøyaktig observasjonen med objektreferanse, eller obsId etter
  fellesturpolling. Bruk aldri en lagret arrayindeks eller slett første rad.
- Knyt angre til aktiv privat/innhentet/fellestur-liste. Ved kontekstbytte eller
  allerede sendt/fjernet observasjon gjør handlingen ingenting.
- Gjenopprett registreringsutkastet kun hvis skjemaet og sted/tid-konteksten
  fortsatt er urørt. Ikke overskriv påbegynt neste registrering.
- Lagringsfeil må ikke gi suksessmelding eller tømme utkastet. Mislykket angre
  beholder registreringen og viser feil. Eksisterende saveState-retur brukes.
- Sjeldne funn beholder feiringen; angremuligheten må ikke forsvinne av den grunn.

Akseptanse: rask påfølgende registrering, ukjent antall, alder/kjønn, ekstra
felt/bilde, lagringsfeil, listebytte, polling og sentTs håndteres uten feil sletting.

## Verifisering og levering

- Fersk agent vurderer uutalte antakelser før kode. Eieren har godkjent
  produktvalgene; ingen ny arkitektur eller tjeneste innføres.
- Vitest for angre, toast-timere og tilstand. Pytest og eksisterende layout-E2E
  før/etter; nye E2E for den samlede flyten med mockede API-er.
- Begge faser er frontend: SW/cache-bump trengs ved release, men ingen
  versjonsbump i denne arbeidsgrenen, jf. AGENTS.md. Ingen produksjonsutrulling.
- Staging egner seg for siste manuelle kontroll før release.

## Gjennomført

- F1 og F2 er implementert og godkjent etter uavhengig kodegjennomgang.
- Timer/generasjon ligger på det delte toast-elementet, fordi versjonerte og
  uversjonerte imports gir ulike modulinstanser. Angre ligger over sjeldenhetsfeiringen.
- Vitest, pytest og mockede registrerings-/layouttester er kjørt. De fire
  layoutfeilene fra før endringen er uendret (tre touchprofiler ved 960×480,
  og formkrav til antallsknapper på desktop).
- Ingen breddelogikk, versjon eller produksjonsmiljø er endret.

## Rullehint på aktivitetspillene (v1.71.2, TODO 51)

Raden med aktivitetspills ruller sidelengs, men eneste hint var en tynn
rullestripe som iOS skjuler. Nå tones kanten ut der det finnes flere pills
(`public/js/pill-rullehint.js` setter `data-mer-venstre`/`data-mer-hoyre`,
masken ligger i `css/4-components.css`). Bare ved faktisk overflyt, med 2 px
toleranse mot subpiksel-avrunding. Maske i stedet for farget overlegg: likt i
lyst og mørkt tema, pillen under kan fortsatt trykkes, ingen bevegelse.
