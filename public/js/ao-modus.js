/**
 * AO-modus: AO 2 (standard) eller AO 3. Se docs/ao2-ao3-modus.md.
 *
 * AO 3 brukes når brukeren har valgt det (`erValgtAo3`), eller av seg selv når AO 2 er
 * nede og brukeren er logget inn med e-post (`erAo3Modus` dekker begge). Da spør appen
 * aldri AO2, og funksjoner som bare finnes mot AO2 viser `ao3Mangler()` i stedet for en
 * innloggingsoppfordring som ikke kan lykkes. Ren modul uten DOM.
 */

import { t } from './i18n.js?v=v1.82.3';

export const AO_MODUS_NOKKEL = 'aoModus_v1';

/** @returns {'ao2'|'ao3'} — alt annet enn en lagret 'ao3' gir standarden AO 2. */
export function hentAoModus() {
  try {
    return localStorage.getItem(AO_MODUS_NOKKEL) === 'ao3' ? 'ao3' : 'ao2';
  } catch {
    return 'ao2';
  }
}

/** Brukerens eget valg under Profil. Styrer radioknappene, merket i toppraden og det som slettes ved bytte. */
export function erValgtAo3() {
  return hentAoModus() === 'ao3';
}

const AO2_NEDE_NOKKEL = 'ao2Nede_v1';
// Forsiden spør ofte mens AO 2 er nede. Fristen gjelder sider som ikke spør selv.
const AO2_NEDE_GYLDIG_MS = 30 * 60 * 1000;

/** Kalles av ao-status.js. `nede` skal være en varig feil, ikke ett tregt svar. */
export function settAo2Nede(nede) {
  try {
    if (nede) localStorage.setItem(AO2_NEDE_NOKKEL, String(Date.now()));
    else localStorage.removeItem(AO2_NEDE_NOKKEL);
  } catch {
    // localStorage utilgjengelig: appen oppfører seg som om AO 2 er oppe
  }
}

export function ao2ErNede() {
  try {
    const alder = Date.now() - Number(localStorage.getItem(AO2_NEDE_NOKKEL) || 0);
    return alder >= 0 && alder < AO2_NEDE_GYLDIG_MS;
  } catch {
    return false;
  }
}

/** AO 3 godtar bare e-post ved innlogging. */
export function harEpostinnlogging() {
  try {
    return (localStorage.getItem('ao_username') || '').includes('@') && Boolean(localStorage.getItem('ao_password'));
  } catch {
    return false;
  }
}

/** Skal appen bruke AO 3 nå? Valgt av brukeren, eller fordi AO 2 er nede. */
export function erAo3Modus() {
  return erValgtAo3() || (ao2ErNede() && harEpostinnlogging());
}

/**
 * Det et kall for brukerens egen konto må ha med, eller null uten innlogging. AO 2 bruker
 * tokens. AO 3 har ingen hos klienten, så e-post og passord følger kallet.
 */
export function aoInnlogging() {
  if (erAo3Modus()) {
    return harEpostinnlogging()
      ? { mode: 'ao3', username: localStorage.getItem('ao_username'), password: localStorage.getItem('ao_password') }
      : null;
  }
  try {
    const { loginToken, authCookie } = JSON.parse(localStorage.getItem('ao_tokens') || '{}');
    return loginToken && authCookie ? { loginToken, authCookie } : null;
  } catch {
    return null;
  }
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
  return t(erValgtAo3() ? 'ao_modus.mangler' : 'ao_modus.mangler_auto', { funksjon });
}
