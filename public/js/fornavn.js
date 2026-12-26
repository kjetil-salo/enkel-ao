/**
 * Fornavnet på AO-kontoen, vist i kontomerket i toppraden (main.js).
 *
 * Hentes én gang per konto fra `/api/ao-fornavn` og huskes på enheten. Navnet ligger sammen
 * med brukernavnet det gjelder, så et kontobytte aldri viser navnet til forrige bruker.
 */
import { postAoMedFornyelse } from './api.js?v=v1.83.1';
import { aoInnlogging } from './ao-modus.js?v=v1.83.1';

export const FORNAVN_NOKKEL = 'ao_fornavn_v1';
// Ga AO ikke noe navn, spør vi ikke på nytt ved hver sidevisning.
const NYTT_FORSOK_MS = 60 * 60 * 1000;
const MAKS_TEGN = 12;

const brukernavn = () => (localStorage.getItem('ao_username') || '').trim();

function les(konto) {
  try {
    const lagret = JSON.parse(localStorage.getItem(FORNAVN_NOKKEL) || 'null');
    return lagret && lagret.konto === konto ? lagret : null;
  } catch {
    return null;
  }
}

/** Fornavnet for brukernavnet, eller '' når det ikke er kjent. */
export function lagretFornavn(konto) {
  return les(konto)?.navn || '';
}

/** Teksten i merket: fornavnet, ellers inntil to tegn av brukernavnet (aldri «K@»). */
export function merketekst(konto) {
  // Array.from (ikke .slice) deler i Unicode-tegn, så et surrogatpar aldri kuttes i to.
  const navn = Array.from(lagretFornavn(konto));
  if (navn.length) return navn.length > MAKS_TEGN ? `${navn.slice(0, MAKS_TEGN - 1).join('').trim()}…` : navn.join('');
  return Array.from(konto.split('@')[0]).slice(0, 2).join('').trim().toUpperCase();
}

/** Hent navnet hvis det mangler. Svarer true når et nytt navn ble lagret. */
export async function hentFornavn({ force = false } = {}) {
  const konto = brukernavn();
  if (!konto || !aoInnlogging()) return false;
  const lagret = les(konto);
  if (lagret?.navn || (!force && lagret && Date.now() - lagret.ts < NYTT_FORSOK_MS)) return false;

  const data = await postAoMedFornyelse('/api/ao-fornavn');
  if (konto !== brukernavn()) return false; // kontoen ble byttet mens vi ventet
  const navn = typeof data?.fornavn === 'string' ? data.fornavn : '';
  try {
    localStorage.setItem(FORNAVN_NOKKEL, JSON.stringify({ konto, navn, ts: Date.now() }));
  } catch {
    return false; // full kvote: merket viser initialene
  }
  return Boolean(navn);
}
