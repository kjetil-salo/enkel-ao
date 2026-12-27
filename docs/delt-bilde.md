# Del et bilde fra Bilder til et funn (iPhone-appen fra 1.5.0)

I Bilder på iPhone: Del → Enkel-AO. Appen åpner «Tidligere sendt» og foreslår hvilket funn bildet hører til.

1. Delingsutvidelsen (`enkel-ao-ios/ios/App/EnkelAODel`) lager JPEG-er på maks 2048 px og leser opptakstiden fra EXIF.
   EXIF og GPS følger ikke med videre. Høyst fem bilder om gangen.
2. Skallet (`app-skall.js` punkt 7) legger køen i `sessionStorage` som `delteBilder_v1`: `[{url, tatt}]`, der `tatt` er
   lokal tid uten sone (`2026-12-27T10:45:00`) eller `null`. Så åpnes `/sendt.html`. Pågår en sending til AO, ventes det.
   Er `/sendt.html` allerede åpen, sendes hendelsen `deltebilder:nye` i stedet.
3. `public/js/delt-bilde.js` foreslår inntil seks funn fra samme dag, nærmest i tid først. Både usendte funn i
   arbeidslista og funn hos AO er med. Innenfor et besøk (fra–til) er avstanden 0. Mangler bildet tid, vises de usendte.
4. Usendt funn: beskjæring, så lagres bildet i `obs.photo` og følger med sendingen. Sendt funn: den vanlige
   bildemodalen, med bildet ferdig valgt. Trykk på kameraet ved et annet funn i lista bruker også det delte bildet.

PWA-en har ingen kø, og merker ingenting. Går klokka i kameraet feil, blir forslagene feil. Da velges funnet fra lista.

Tester: `tests/unit/delt-bilde.test.js` og de to siste i `tests/e2e_playwright/tests/sendt.spec.ts`.
