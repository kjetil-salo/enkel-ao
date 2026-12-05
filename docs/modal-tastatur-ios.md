# Modaler og skjermtastatur på iPhone (v1.73.1)

## Problemet

Modalene i `index.html` («Rediger observasjon», «Flere felt», «Ny lokalitet»,
«Medobservatører») er bygget likt: et overlegg med `position:fixed; inset:0` og
et kort i midten med `max-height: 85–88vh` som ruller selv.

På iOS krymper ikke layout-viewporten når skjermtastaturet kommer opp. `inset:0`
og `vh` regnes derfor fortsatt mot hele skjermen, og nedre del av kortet ligger
under tastaturet. Siden iOS 26 ligger det i tillegg en flytende verktøylinje
(˄ ˅ ✓) rett over tastaturet.

Feltmålt på iPhone 05.12.2026: iOS panorerte ikke engang til feltet man skrev i.
Sted-feltet i «Rediger observasjon» lå bak verktøylinja, og Lagre kunne bare nås
ved å lukke tastaturet først (✓, så Lagre).

## Løsningen

`public/js/modal-tastatur.js`, startet fra `main.js` (`initModalTastatur()`):

- Mens tastaturet er oppe (`innerHeight − visualViewport.height > 120 px`) festes
  modalen til det **synlige** området: `top`/`height` fra `visualViewport`,
  `padding-bottom` på 64 px til verktøylinja, og kortets `max-height` settes slik
  at hele kortet får plass over den. Da kan resten av skjemaet, også Lagre, nås
  ved å rulle i kortet.
- Kortet rulles slik at feltet med markøren står synlig. For høye felt
  (textarea) holdes toppen synlig, der man skriver.
- Lyttere: `visualViewport` `resize` (tastaturet åpnes/lukkes, forslagsraden),
  `scroll` (iOS panorerer, kun reposisjonering), og `focusin` med to forsinkede
  kjøringer (50 og 400 ms) fordi flytting mellom felt ikke gir noen `resize`.
- Når tastaturet lukkes, settes de opprinnelige **inline**-verdiene tilbake
  nøyaktig. Modalene bruker `inset:0` inline, og å nullstille `top` ville revet
  ut halve den.

Modalen finnes generisk: nærmeste forelder med `position:fixed` som dekker minst
90 % av skjermen. Nye modaler av samme type får rettelsen uten egen kode. Felt
utenfor en modal (selve registreringsskjemaet, som ruller med siden) røres ikke.

Android Chrome krymper heller ikke layout-viewporten for tastaturet siden
versjon 108, så rettelsen slår inn der også, med samme resultat.

## Dato og klokkeslett i «Rediger observasjon»

iOS gir `type=date`/`type=time` en innebygd minstebredde som ignorerer
`width:100%`. Feltene stakk ut over kanten av kortet, og Fra overlappet Til.
Rettet i `css/7-page-specific.css` med samme grep som `.datetime-field` allerede
bruker (`appearance:none`, `min-width:0`, `min-height`).

## Testing

- `tests/unit/modal-tastatur.test.js` dekker terskelen, makshøyden, rullingen og
  at inline-stilen settes tilbake.
- Ingen emulator viser iOS-tastaturet. Verifisert i Playwright WebKit (390×844)
  med et falskt `visualViewport` på 508 px: feltet og Lagre lå over
  verktøylinja i alle fire modalene, og stilen ble satt tilbake når «tastaturet»
  lukket seg. Endelig bekreftelse må gjøres på en ekte iPhone.
