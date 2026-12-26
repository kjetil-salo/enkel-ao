/**
 * Kjerne-i18n for Enkel-AO. Erstatter den boolske isNynorsk()/
 * window.__isNynorsk()-modellen (se docs/i18n-arkitektur-analyse.md) med en
 * språkkode og en nøkkel→streng-oppslagstabell, slik at et tredje språk
 * (engelsk) er å legge til en ordbok og en linje i SUPPORTED_LANGUAGES -
 * ikke å skrive om hvert kallsted i appen.
 *
 * Ingen bygg-prosess kjører over frontend-koden (ren <script type="module">,
 * se CLAUDE.md), så ordbøkene er ES-moduler og ikke JSON - det sparer en
 * ekstra fetch og passer stilen resten av public/js/ allerede bruker.
 */
import nb from './i18n/nb.js?v=v1.83.0';
import nn from './i18n/nn.js?v=v1.83.0';
import en from './i18n/en.js?v=v1.83.0';

// Navnet er videreført fra Espens opprinnelige nynorsk-arbeid (samme nøkkel
// brukes av den tidlige, ikke-modul-baserte sjekken i theme.js før denne
// modulen er lastet - se der for hvorfor).
const LANGUAGE_KEY = 'app_language_v1';
// Bakoverkompatibel med den enda eldre, kun art-spesifikke
// nynorsk_artsnavn_v1-nøkkelen i storage.js - en bruker som allerede har
// valgt nynorsk skal ikke falle tilbake til bokmål bare fordi denne modulen
// ble innført etter at valget ble lagret.
const LEGACY_NYNORSK_KEY = 'nynorsk_artsnavn_v1';

const DICTIONARIES = { nb, nn, en };
export const DEFAULT_LANGUAGE = 'nb';
export const SUPPORTED_LANGUAGES = Object.keys(DICTIONARIES);

function normalizeLanguage(code) {
  if (typeof code !== 'string') return null;
  const norm = code.trim().toLowerCase();
  return SUPPORTED_LANGUAGES.includes(norm) ? norm : null;
}

function readStoredLanguage() {
  if (typeof window === 'undefined' || !window.localStorage) return null;

  try {
    const stored = normalizeLanguage(window.localStorage.getItem(LANGUAGE_KEY));
    if (stored) return stored;

    // Finnes ingen LANGUAGE_KEY ennå, men brukeren har tidligere slått på
    // nynorske artsnavn - behandle det som et nynorsk-valg også her.
    const legacy = window.localStorage.getItem(LEGACY_NYNORSK_KEY);
    if (legacy === '1' || legacy === 'true') return 'nn';
  } catch (e) {
    // localStorage utilgjengelig (f.eks. privat nettlesing) - bruk default.
  }

  return null;
}

/**
 * Aktivt språk. Leser localStorage på hvert kall, uten mellomlagring i minnet
 * - samme "ingen cache" som resten av storage.js sine load*()-funksjoner.
 *
 * Bevisst valg, ikke en forglemt optimalisering: denne modulen importeres
 * under flere ulike `?v=`-suffikser fra forskjellige filer (se
 * "Versjonering" i CLAUDE.md), og ES-moduler med forskjellig URL (inkl.
 * query-streng) er FORSKJELLIGE modulinstanser med hver sin modul-tilstand.
 * En cachet verdi her ville dermed kunnet gå ut av synk mellom instanser -
 * oppdaget i tests/unit/coobserver-picker.test.js, der setLanguage() fra én
 * instans ikke nådde t() sin cache i en annen. Direkte localStorage-lesing
 * deler alltid samme kilde uansett hvor mange modulinstanser som finnes.
 * @returns {string} språkkode, f.eks. 'nb' eller 'nn'
 */
export function getLanguage() {
  return readStoredLanguage() || DEFAULT_LANGUAGE;
}

/**
 * Convenience-sjekk for det smale tilfellet der bare bokmål/nynorsk er
 * relevant (artsnavn, AO-aktivitetskoder) - se activityDisplayName() i
 * storage.js. Resten av appen bør bruke t()/getLanguage(), ikke denne.
 * @returns {boolean}
 */
export function isNynorsk() {
  return getLanguage() === 'nn';
}

/**
 * Bytt aktivt språk. Lagrer valget og speiler det inn i den gamle
 * nynorsk_artsnavn_v1-nøkkelen, slik at ikke-migrert kode (speciesDisplayName
 * i storage.js m.fl.) fortsetter å virke korrekt gjennom overgangsperioden -
 * se migreringsplanen i docs/i18n-arkitektur-analyse.md.
 * @param {string} code
 * @returns {boolean} true hvis språket ble satt (gyldig kode)
 */
export function setLanguage(code) {
  const norm = normalizeLanguage(code);
  if (!norm) return false;

  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      window.localStorage.setItem(LANGUAGE_KEY, norm);
      window.localStorage.setItem(LEGACY_NYNORSK_KEY, norm === 'nn' ? '1' : '0');
    } catch (e) {
      // Lagring feilet (full kvote) - språket gjelder likevel for denne
      // sideinnlastingen, det er ikke verre enn andre innstillinger her.
    }
  }

  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.lang = norm;
  }
  if (typeof document !== 'undefined' && typeof document.dispatchEvent === 'function') {
    document.dispatchEvent(new CustomEvent('i18n:language-changed', { detail: { language: norm } }));
  }

  applyTranslations();
  return true;
}

/** Lokale for dato, klokkeslett og tall på aktivt språk. */
export function getLocale() {
  return { nn: 'nn-NO', en: 'en-GB' }[getLanguage()] || 'nb-NO';
}

/**
 * Oversett en nøkkel til et EKSPLISITT språk, uten å lese getLanguage(). For
 * rene funksjoner som selv tar språk som parameter (f.eks. kart-visning.js
 * sin knappetekst()/knappetittel()) - slik forblir de testbare uten
 * localStorage/DOM, i stedet for at hver av dem skriver sin egen lokale
 * erNynorsk(lang)-variant. t() under er bekvemmelighetsvarianten som leser
 * aktivt språk selv.
 * @param {string} lang
 * @param {string} key
 * @param {Record<string, string|number>} [vars] - enkel {navn}-interpolasjon
 * @returns {string}
 */
export function tFor(lang, key, vars) {
  const dict = DICTIONARIES[lang] || DICTIONARIES[DEFAULT_LANGUAGE];
  let text = (dict && dict[key]) ?? DICTIONARIES[DEFAULT_LANGUAGE][key];

  if (text === undefined) {
    console.warn(`i18n: mangler oversettelse for nøkkel "${key}"`);
    return key;
  }

  if (vars) {
    for (const [name, value] of Object.entries(vars)) {
      text = text.replaceAll(`{${name}}`, String(value));
    }
  }

  return text;
}

/**
 * Oversett en nøkkel til aktivt språk (getLanguage()). Mangler nøkkelen i
 * aktivt språk, brukes bokmål som fallback; mangler den der også, logges en
 * advarsel og selve nøkkelen returneres - en synlig "ukjent.key" i
 * grensesnittet er langt lettere å oppdage i test/felt enn en stille tom
 * streng.
 * @param {string} key
 * @param {Record<string, string|number>} [vars]
 * @returns {string}
 */
export function t(key, vars) {
  return tFor(getLanguage(), key, vars);
}

/**
 * Sett tekst/attributter fra data-i18n-markup under `root` til aktivt språk.
 * Kjøres automatisk av setLanguage(), og bør også kjøres én gang ved
 * sideinnlasting (f.eks. fra main.js) for at startspråket skal vises riktig.
 *
 * - `data-i18n="nøkkel"` setter textContent
 * - `data-i18n-html="nøkkel"` setter innerHTML - KUN for de få nøklene som
 *   bevisst inneholder enkel, utvikler-skrevet markup (en lenke, <strong>) -
 *   aldri for noe som inneholder brukerinnhold eller interpolerte variabler
 * - `data-i18n-attr="placeholder:nøkkel,title:annen.nøkkel"` setter
 *   attributter i stedet for textContent (kommaseparert liste av par)
 * @param {Document|Element} [root]
 */
export function applyTranslations(root) {
  const scope = root || (typeof document !== 'undefined' ? document : null);
  if (!scope || typeof scope.querySelectorAll !== 'function') return;
  if (scope.documentElement) scope.documentElement.lang = getLanguage();

  scope.querySelectorAll('[data-i18n]').forEach((el) => {
    el.textContent = t(el.getAttribute('data-i18n'));
  });

  scope.querySelectorAll('[data-i18n-html]').forEach((el) => {
    el.innerHTML = t(el.getAttribute('data-i18n-html'));
  });

  scope.querySelectorAll('[data-i18n-attr]').forEach((el) => {
    const spec = el.getAttribute('data-i18n-attr') || '';
    spec.split(',').forEach((pair) => {
      const [attr, key] = pair.split(':').map((s) => s.trim());
      if (attr && key) el.setAttribute(attr, t(key));
    });
  });
}

/**
 * Språkene appen faktisk har en ordbok for, i visningsrekkefølge - brukes av
 * settings.html til å bygge språkvelgeren fra denne ene listen i stedet for
 * å hardkode alternativene der også.
 * @returns {{code: string, label: string}[]}
 */
export function getAvailableLanguages() {
  return SUPPORTED_LANGUAGES.map((code) => ({ code, label: t(`settings.language.${code}`) }));
}
