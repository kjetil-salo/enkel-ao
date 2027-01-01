# Underarter: navnet AO godtar

AO-importen godtar bare navnet fra AOs eget artsfelt. Flere underarter har et annet navn der enn
det norske navnet vi viser:

| Vi viser | AO heter det |
|---|---|
| mørkbuket ringgås | ringgås, underarten bernicla |
| sibirgransanger | gransanger, underarten tristis |
| svartkråke | svartkråke (likt) |

To feil ble funnet 01.01.2027:

1. Navn som «mørkbuket ringgås» ble avvist med «Angitt art ugyldig» og ble liggende upublisert.
2. Underarter uten eget norsk navn (`norwegian: "nan"`) arvet hovedartens navn. De ble sendt som
   hovedarten, uten beskjed.

## Slik virker det

- `aoNavn` på hver underart i `norske_arter.json` er AOs navn.
- `src/ao_artsnavn.py` setter AOs navn når CSV-en bygges, ut fra takson-ID og ellers navnet. Det skjer
  på serveren, så det gjelder også eldre appversjoner og funn som alt ligger i en liste.
- AO 3-sendingen kontrollerer art mot det samme navnet. AO 3 bruker de samme navnene som AO 2.
- CSV-en brukeren kopierer selv (`toCsv()`), bruker `aoNavn` fra funnet.
- `tilpass_til_ao()` i `src/species_sync.py` kjøres av `tools/sync_species.py`. Den fjerner arter og
  underarter AO ikke har, og legger til underarter som mangler. Svarer AO med under 1000 taksa,
  røres ingenting.
- `tests/test_ao_artsnavn.py` stopper rader uten AO-ID eller AO-navn.

Navnene er sammenlignet med AOs artsliste og artsfelt 01.01.2027. Samme dag ble «mørkbuket ringgås»
importert til gjennomgangskøen med testkontoen: AO godtok den uten feil, og raden ble slettet igjen
uten å bli publisert.
