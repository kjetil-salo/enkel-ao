/**
 * Brukervalgt AO-modus: AO 2 (standard) eller AO 3. Se docs/ao2-ao3-modus.md.
 *
 * Valget er gjennomgående: i AO3-modus spør appen aldri AO2, og funksjoner som
 * bare finnes mot AO2 viser `ao3Mangler()` i stedet for en innloggingsoppfordring
 * som ikke kan lykkes. Ren modul uten DOM, så den kan brukes fra alle sider.
 */

export const AO_MODUS_NOKKEL = 'aoModus_v1';

/** @returns {'ao2'|'ao3'} — alt annet enn en lagret 'ao3' gir standarden AO 2. */
export function hentAoModus() {
  try {
    return localStorage.getItem(AO_MODUS_NOKKEL) === 'ao3' ? 'ao3' : 'ao2';
  } catch {
    return 'ao2';
  }
}

export function erAo3Modus() {
  return hentAoModus() === 'ao3';
}

/**
 * Lagre modus. AO 2 lagres som fravær av nøkkelen, slik at standarden kan
 * endres senere uten å overstyre et valg brukeren aldri tok.
 * @param {'ao2'|'ao3'} modus
 */
export function settAoModus(modus) {
  try {
    if (modus === 'ao3') localStorage.setItem(AO_MODUS_NOKKEL, 'ao3');
    else localStorage.removeItem(AO_MODUS_NOKKEL);
  } catch {
    // localStorage utilgjengelig: appen faller tilbake på AO 2
  }
}

/**
 * Nøklene som tilhører en innlogget sesjon. Et modusbytte fjerner dem og
 * passordet, så brukeren må logge inn på nytt mot den valgte tjenesten
 * (samme mønster som Feltlogg). Brukernavnet beholdes som utgangspunkt.
 */
export const SESJONSNOKLER = ['ao_password', 'ao_tokens', 'ao_private_sites', 'ao_messages_cache_v1'];

/** Kort forklaring der en AO2-funksjon ikke finnes i AO3-modus. */
export function ao3Mangler(funksjon) {
  return `${funksjon} er ikke tilgjengelig med AO 3 ennå. Bytt til AO 2 under Profil for å bruke det.`;
}
