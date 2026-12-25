# Engelske artsnavn

I engelsk modus vises og søkes artene med engelsk navn. Det som lagres og sendes til AO, er alltid
det norske navnet (`taxonName`).

- **Kilde:** IOC World Bird List v15.2, flerspråklig utgave, CC BY 3.0. Krediteres i `om.html`.
- **Data:** `nameEng` på hver art, underart og gruppe i `public/data/norske_arter.json`, og
  `nameEngAlt` der det britiske navnet er et annet enn IOCs (Red-throated Loon / Red-throated
  Diver). Alternativet vises ikke, men gir treff i søket.
- **Verktøy:** `tools/enrich_english.py` kobler på latinsk navn. `EGNE_NAVN` går foran og dekker
  underarter, familier, «ub.»-takson og artene der AO og IOC er uenige.
- **Kråke** er satt til Hooded Crow for hånd: AO fører kråke som *Corvus corone*, som hos IOC er
  Carrion Crow.
- **Etter `tools/sync_species_groups.py`** må verktøyet kjøres på nytt, siden gruppe-radene bygges
  fra bunnen av. `tests/test_offline_species_data.py` feiler hvis navn mangler.
- **Visning:** `speciesDisplayName()` for artsobjekter og `artsnavnFraAo()` når vi bare har navnet
  fra AO. Oppslaget ligger i `public/js/engelske-artsnavn.js`.
- **Søk:** `species-matcher.js` bruker engelsk som hovednavn når språket er `en`. Norske og latinske
  navn gir fortsatt treff.
- **AOs forekomstvarsel** kommer på norsk og oversettes for faste setninger i `public/js/ao-merknad.js`.
  Ukjente formuleringer vises på norsk. Funnet lagres med AOs egen tekst.
- **Tale:** bare norske artsnavn inntil videre, også i bekreftelsen (besluttet 24.12.2026).
