/**
 * Søke- og sorteringsalgoritme for artsnamn (Bokmål / Nynorsk / Vitskapleg namn).
 *
 * Implementerer poengmodell (Match Score) og frekvensbasert tie-breaker (antallFunn)
 * med alfabetisk fallback.
 */

/**
 * Datastruktur for ein art (Species) i søke- og sorteringsalgoritmen.
 * Støttar både kanoniske felt (id, nameNno, nameNob, latinName, antallFunn)
 * og eksisterande felt i appen (taxonId, nynorsk, taxonName/norwegian, scientificName/latin).
 *
 * @typedef {Object} Species
 * @property {string|number} [id] - Unik identifikator for arten (t.d. taxonId)
 * @property {string|null} [nameNno] - Artsnamn på nynorsk
 * @property {string|null} [nameNob] - Artsnamn på bokmål
 * @property {string|null} [latinName] - Vitskapleg (latinsk) namn
 * @property {number} [antallFunn] - Antall rapporterte funn i Noreg (valfritt; brukast som tie-breaker)
 * @property {string|number} [taxonId] - Eksisterande ID-felt fra AO
 * @property {string} [taxonName] - Eksisterande bokmålsfelt i appen (alias for nameNob)
 * @property {string} [norwegian] - Eksisterande bokmålsfelt i norske_arter.json (alias for nameNob)
 * @property {string|null} [nynorsk] - Eksisterande nynorskfelt i appen (alias for nameNno)
 * @property {string} [scientificName] - Eksisterande latinsk felt i appen (alias for latinName)
 * @property {string} [scientificNameHtml] - Eksisterande HTML-formatert latinsk felt fra AO
 * @property {string} [latin] - Eksisterande latinsk felt i norske_arter.json (alias for latinName)
 */

/**
 * Poengkonstantar for Match Score-hierarkiet.
 */
export const MATCH_SCORES = Object.freeze({
  EXACT_PRIMARY: 1000,
  EXACT_ALT: 900,
  PREFIX_PRIMARY: 800,
  PREFIX_ALT: 600,
  WORD_BOUNDARY_PRIMARY: 400,
  WORD_BOUNDARY_ALT: 200,
  LATIN_PREFIX: 150,
  TYPO_PREFIX_PRIMARY: 130,
  TYPO_PREFIX_ALT: 120,
  TYPO_COMPOUND_PRIMARY: 115,
  TYPO_COMPOUND_ALT: 110,
  LATIN_SUBSTRING: 100,
  NO_MATCH: 0,
});

/**
 * Nabotaster på samme rad i norsk QWERTY (høyest sannsynlighet ved tommelskriving,
 * kostnad 1.0 — f.eks. p↔å i «grp»->«grå», «krp»->«krå», l↔ø i «kjlt»->«kjøt»).
 */
const SAME_ROW_NEIGHBORS = Object.freeze({
  q: 'w',
  w: 'qe',
  e: 'wr',
  r: 'et',
  t: 'ry',
  y: 'tu',
  u: 'yi',
  i: 'uo',
  o: 'ip',
  p: 'oå',
  å: 'p',
  a: 's',
  s: 'ad',
  d: 'sf',
  f: 'dg',
  g: 'fh',
  h: 'gj',
  j: 'hk',
  k: 'jl',
  l: 'kø',
  ø: 'læ',
  æ: 'ø',
  z: 'x',
  x: 'zc',
  c: 'xv',
  v: 'cb',
  b: 'vn',
  n: 'bm',
  m: 'n',
});

/**
 * Nabotaster på tilstøtende rad + vanlige norske vokalforvekslinger (a/å, o/ø, e/æ),
 * kostnad 1.2 (rangeres rett bak direkte nabotast på samme rad).
 */
const SECONDARY_NEIGHBORS = Object.freeze({
  q: 'a',
  w: 'as',
  e: 'sdæ',
  r: 'df',
  t: 'fg',
  y: 'gh',
  u: 'hj',
  i: 'jk',
  o: 'klø',
  p: 'lø',
  å: 'øæa',
  a: 'qwzå',
  s: 'wezx',
  d: 'erxc',
  f: 'rtcv',
  g: 'tyvb',
  h: 'yubn',
  j: 'uinm',
  k: 'iom',
  l: 'op',
  ø: 'påo',
  æ: 'åe',
  z: 'as',
  x: 'sd',
  c: 'df',
  v: 'fg',
  b: 'gh',
  n: 'hj',
  m: 'jk',
});

/**
 * Samlet oppslag over alle nabotaster på norsk QWERTY-tastatur.
 */
export const KEYBOARD_NEIGHBORS = Object.freeze(
  Object.fromEntries(
    Object.keys(SAME_ROW_NEIGHBORS).map((k) => [k, `${SAME_ROW_NEIGHBORS[k]}${SECONDARY_NEIGHBORS[k] || ''}`])
  )
);

/**
 * Kostnad for tastefeil mellom to bokstaver:
 * - 0: identisk
 * - 1.0: direkte nabotast på samme rad (f.eks. p↔å, l↔ø)
 * - 1.2: nabotast på rad over/under eller norsk vokalforveksling (a↔å, o↔ø, e↔æ)
 * - Infinity: ikke nabotaster
 *
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
export function keyboardKeyDistance(a, b) {
  if (!a || !b) return Infinity;
  if (a === b) return 0;
  const same = SAME_ROW_NEIGHBORS[a];
  if (same && same.includes(b)) return 1.0;
  const sec = SECONDARY_NEIGHBORS[a];
  if (sec && sec.includes(b)) return 1.2;
  return Infinity;
}

/**
 * Sjekk om to bokstaver ligger ved siden av hverandre på norsk tastatur
 * (eller er en direkte norsk vokalforveksling som a/å, o/ø, e/æ).
 *
 * @param {string} a
 * @param {string} b
 * @returns {boolean}
 */
export function areKeyboardNeighbors(a, b) {
  return keyboardKeyDistance(a, b) !== Infinity && a !== b;
}

/**
 * Avgjør om valt språk er nynorsk.
 * Støttar 'nn', 'nno', 'nynorsk' eller boolean true.
 *
 * @param {string|boolean} [userLanguage]
 * @returns {boolean}
 */
export function isNynorskLanguage(userLanguage) {
  if (typeof userLanguage === 'boolean') return userLanguage;
  if (userLanguage === undefined || userLanguage === null || userLanguage === '') {
    if (typeof window !== 'undefined' && window.localStorage) {
      try {
        const lang = window.localStorage.getItem('app_language_v1');
        if (lang === 'nn') return true;
        if (lang === 'nb') return false;
        const stored = window.localStorage.getItem('nynorsk_artsnavn_v1');
        if (stored === '1') return true;
        if (stored === '0') return false;
      } catch {
        // Ignorer feil ved tilgang til localStorage
      }
    }
    return true;
  }
  const normalized = String(userLanguage).trim().toLowerCase();
  return normalized === 'nn' || normalized === 'nno' || normalized === 'nynorsk';
}

/**
 * Rens og normaliser ein namnestreng (fjern HTML-taggar, 'nan' og ekstra mellomrom).
 *
 * @param {unknown} value
 * @returns {string}
 */
function normalizeName(value) {
  if (!value || typeof value !== 'string') return '';
  const cleaned = value.replace(/<[^>]+>/g, '').trim();
  if (!cleaned || cleaned.toLowerCase() === 'nan') return '';
  return cleaned;
}

/**
 * Hent nynorsknamn frå eit Species-objekt.
 *
 * @param {Species} species
 * @returns {string}
 */
export function getSpeciesNameNno(species) {
  if (!species || typeof species !== 'object') return '';
  const existing = normalizeName(species.nameNno ?? species.nynorsk ?? '');
  if (existing) return existing;
  const nob = normalizeName(species.nameNob ?? species.taxonName ?? species.norwegian ?? '');
  if (nob) {
    const trans = translateDedicatedSubspeciesToNynorsk(nob);
    if (trans && trans.toLowerCase() !== nob.toLowerCase()) {
      return trans;
    }
  }
  return '';
}

/**
 * Hent bokmålsnamn frå eit Species-objekt.
 *
 * @param {Species} species
 * @returns {string}
 */
export function getSpeciesNameNob(species) {
  if (!species || typeof species !== 'object') return '';
  return normalizeName(species.nameNob ?? species.taxonName ?? species.norwegian ?? '');
}

/**
 * Hent vitskapleg (latinsk) namn frå eit Species-objekt.
 *
 * @param {Species} species
 * @returns {string}
 */
export function getSpeciesLatinName(species) {
  if (!species || typeof species !== 'object') return '';
  return normalizeName(
    species.latinName ?? species.scientificName ?? species.scientificNameHtml ?? species.latin ?? ''
  );
}

/**
 * Trekk ut underartsepitetet (siste ledd i vitskapleg namn eller etter "underarten"/"ssp.")
 * for ein underart, t.d. "iliacus" frå "Turdus iliacus iliacus", "T. i. iliacus"
 * eller "rødvingetrost, underarten iliacus".
 *
 * @param {Species|string} speciesOrText
 * @returns {string}
 */
export function extractSubspeciesEpithet(speciesOrText) {
  if (!speciesOrText) return '';

  if (typeof speciesOrText === 'string') {
    const cleaned = normalizeName(speciesOrText);
    const underartMatch = cleaned.match(/,\s*underarten\s+([a-zæøå\-/]+)/i);
    if (underartMatch) return underartMatch[1].toLowerCase();
    const sspMatch = cleaned.match(/\b(?:subsp|ssp)\.?\s+([a-z\-/]+)/i);
    if (sspMatch) return sspMatch[1].toLowerCase();
    const words = cleaned
      .replace(/\b(?:subsp|ssp)\.?\b/gi, ' ')
      .trim()
      .split(/\s+/)
      .map((w) => w.replace(/^\.+|\.+$/g, ''))
      .filter(Boolean);
    if (words.length >= 3) {
      return words[words.length - 1].toLowerCase();
    }
    return '';
  }

  const latin = getSpeciesLatinName(speciesOrText);
  if (latin) {
    const sspMatch = latin.match(/\b(?:subsp|ssp)\.?\s+([a-z\-/]+)/i);
    if (sspMatch) return sspMatch[1].toLowerCase();
    const words = latin
      .replace(/\b(?:subsp|ssp)\.?\b/gi, ' ')
      .trim()
      .split(/\s+/)
      .map((w) => w.replace(/^\.+|\.+$/g, ''))
      .filter(Boolean);
    if (words.length >= 3) {
      return words[words.length - 1].toLowerCase();
    }
  }

  const nob = getSpeciesNameNob(speciesOrText);
  if (nob) {
    const underartMatch = nob.match(/,\s*underarten\s+([a-zæøå\-/]+)/i);
    if (underartMatch) return underartMatch[1].toLowerCase();
    const sspMatch = nob.match(/\b(?:subsp|ssp)\.?\s+([a-z\-/]+)/i);
    if (sspMatch) return sspMatch[1].toLowerCase();
  }

  return '';
}

/**
 * Sjekk om eit underartsnamn er generisk (ikkje eit dedikert særnamn som "svartryggerle" eller "såerle").
 * Eit underartsnamn er generisk dersom det:
 * - manglar eller er "nan"
 * - er identisk med hovudarten sitt namn
 * - inneheld ", underarten ", "ssp.", "subsp." eller "nominat-"
 *
 * @param {string} subNob
 * @param {string} [parentNob]
 * @returns {boolean}
 */
export function isGenericSubspeciesName(subNob, parentNob = '') {
  const s = normalizeName(subNob).toLowerCase();
  if (!s) return true;
  const p = normalizeName(parentNob).toLowerCase();
  if (p && s === p) return true;
  if (
    /,\s*underarten\s+/i.test(s) ||
    /\b(?:subsp|ssp)\.?\s+/i.test(s) ||
    /\bnominat[\-\s]/i.test(s)
  ) {
    return true;
  }
  return false;
}

/**
 * Omset bokmålsord/ledd i eit dedikert underartsnamn til nynorsk (t.d. "sørlig gulerle" -> "sørleg gulerle",
 * "svartryggerle" -> "svartryggerle", "såerle" -> "såerle").
 *
 * @param {string} subNob
 * @param {string} [parentNob]
 * @param {string} [parentNno]
 * @returns {string}
 */
export function translateDedicatedSubspeciesToNynorsk(subNob, parentNob = '', parentNno = '') {
  let res = normalizeName(subNob);
  if (!res) return '';

  const pNob = normalizeName(parentNob);
  const pNno = normalizeName(parentNno);

  // Dersom underartsnamnet inneheld hovudarten sitt bokmålsnamn (og nynorsknamnet er ulikt), bytt det ut
  if (pNob && pNno && pNob.toLowerCase() !== pNno.toLowerCase()) {
    const escapedParent = pNob.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const parentRegex = new RegExp(escapedParent, 'gi');
    res = res.replace(parentRegex, (match) => {
      const isCap = match[0] === match[0].toUpperCase() && match[0] !== match[0].toLowerCase();
      return isCap ? pNno.charAt(0).toUpperCase() + pNno.slice(1) : pNno;
    });
  }

  // Eksplisitte spesialtilfelle der algoritmen feilar:
  // - østgulerle –> austgulerle
  // - østempid –> austempid
  // - ub- gul-/østgulerle –> ub- gul-/austgulerle
  // Merk: \b i standard JS regexp reknar ikkje 'ø' som ordteikn. Vi brukar difor
  // eksplisitte norske ordgrenser (^|[^\wæøåÆØÅ]).
  const specialReplacements = [
    [/(^|[^\wæøåÆØÅ])(ub-?\s*gul-\/østgulerle)(?=[^\wæøåÆØÅ]|$)/gi, 'ub- gul-/austgulerle'],
    [/(^|[^\wæøåÆØÅ])(gul-\/østgulerle)(?=[^\wæøåÆØÅ]|$)/gi, 'gul-/austgulerle'],
    [/(^|[^\wæøåÆØÅ])(østgulerle)(?=[^\wæøåÆØÅ]|$)/gi, 'austgulerle'],
    [/(^|[^\wæøåÆØÅ])(østempid)(?=[^\wæøåÆØÅ]|$)/gi, 'austempid'],
  ];

  for (const [regex, replacement] of specialReplacements) {
    res = res.replace(regex, (match, prefix, word) => {
      const isCap = word[0] === word[0].toUpperCase() && word[0] !== word[0].toLowerCase();
      const repl = isCap ? replacement.charAt(0).toUpperCase() + replacement.slice(1) : replacement;
      return prefix + repl;
    });
  }

  // Spesifikke bokmålsord/-ledd i dedikerte underartsnamn -> nynorsk
  const wordReplacements = [
    [/\bsørlig\b/gi, 'sørleg'],
    [/\bnordlig\b/gi, 'nordleg'],
    [/(^|[^\wæøåÆØÅ])(østlig)(?=[^\wæøåÆØÅ]|$)/gi, 'austleg'],
    [/\bvestlig\b/gi, 'vestleg'],
    [/\bsvarthodet\b/gi, 'svarthovuda'],
    [/\bsvartbuket\b/gi, 'svartbuka'],
    [/\bmørkbuket\b/gi, 'mørkbuka'],
    [/\blysbuket\b/gi, 'lysbuka'],
    [/\bmørkbrystet\b/gi, 'mørkbrysta'],
    [/svarthode/gi, 'svarthovud'],
    [/gråhode/gi, 'gråhovud'],
    [/brunhode/gi, 'brunhovud'],
    [/rød/gi, 'raud'],
    [/måke/gi, 'måse'],
    [/sanger/gi, 'songar'],
    [/varsler/gi, 'varslar'],
    [/trost/gi, 'trast'],
    [/spurv/gi, 'sporv'],
    [/\bbro-\//gi, 'bru-/'],
    [/gulnese-/gi, 'gulnase-'],
  ];

  for (const [regex, replacement] of wordReplacements) {
    res = res.replace(regex, (match, prefix, word) => {
      const hasGroup = typeof prefix === 'string';
      const targetWord = hasGroup && word !== undefined ? word : match;
      const isCap = targetWord[0] === targetWord[0].toUpperCase() && targetWord[0] !== targetWord[0].toLowerCase();
      const repl = isCap ? replacement.charAt(0).toUpperCase() + replacement.slice(1) : replacement;
      return hasGroup ? prefix + repl : repl;
    });
  }

  return res;
}

/**
 * Generer eller hent nynorsk visningsnamn for ein underart:
 * - Dersom underarten har eit dedikert namn (t.d. "svartryggerle", "såerle", "sørlig gulerle"),
 *   vert det dedikerte namnet teke vare på, med eventuelle bokmålsord omsette til nynorsk
 *   (t.d. "sørlig gulerle" -> "sørleg gulerle").
 * - Dersom underarten har eit generisk namn (t.d. "rødvingetrost, underarten coburni", "nan",
 *   "ssp." eller "nominat-..."), brukast alltid formatet: "[artsnamn på nynorsk], underarten [underartsnamn]".
 *
 * @param {Species} subspecies
 * @param {Species} [parentSpecies]
 * @returns {string}
 */
export function deriveSubspeciesNynorskName(subspecies, parentSpecies = null) {
  if (!subspecies || typeof subspecies !== 'object') return '';

  const parentNno = normalizeName(
    parentSpecies?.nameNno ??
      parentSpecies?.nynorsk ??
      subspecies.parentNameNno ??
      ''
  );
  const parentNob = normalizeName(
    parentSpecies?.nameNob ??
      parentSpecies?.taxonName ??
      parentSpecies?.norwegian ??
      subspecies.parentNameNob ??
      ''
  );

  // Bruk taxonName dersom tilgjengeleg (frå AO), elles norwegian/nameNob
  const primaryNob = normalizeName(
    subspecies.taxonName ?? subspecies.nameNob ?? subspecies.norwegian ?? ''
  );
  const existingNno = getSpeciesNameNno(subspecies);
  const epithet = extractSubspeciesEpithet(subspecies);

  // 1. Dersom underarten har eit dedikert særnamn (ikkje ", underarten ...", "ssp.", "nominat-..." eller "nan"):
  if (primaryNob && !isGenericSubspeciesName(primaryNob, parentNob)) {
    return translateDedicatedSubspeciesToNynorsk(primaryNob, parentNob, parentNno);
  }

  // 2. Dersom existingNno er eit dedikert særnamn (ikkje ", underarten ..." eller "nominat-...")
  //    og ikkje berre hovudarten sitt namn:
  if (
    existingNno &&
    !isGenericSubspeciesName(existingNno, parentNno || parentNob)
  ) {
    return translateDedicatedSubspeciesToNynorsk(existingNno, parentNob, parentNno);
  }

  // 3. Generisk underart -> "[artsnamn på nynorsk], underarten [underartsnamn]"
  const effectiveParentNno = parentNno || existingNno || parentNob;
  if (effectiveParentNno && epithet) {
    const baseParentNno = effectiveParentNno.split(',')[0].replace(/^nominat[\-\s]+/i, '').trim();
    return `${baseParentNno}, underarten ${epithet}`;
  }

  return existingNno || '';
}

/**
 * Generer eller hent bokmål visningsnamn for ein underart.
 *
 * @param {Species} subspecies
 * @param {Species} [parentSpecies]
 * @returns {string}
 */
export function deriveSubspeciesBokmalName(subspecies, parentSpecies = null) {
  if (!subspecies || typeof subspecies !== 'object') return '';

  const parentNob = normalizeName(
    parentSpecies?.nameNob ??
      parentSpecies?.taxonName ??
      parentSpecies?.norwegian ??
      subspecies.parentNameNob ??
      ''
  );
  const existingNob = getSpeciesNameNob(subspecies);
  const epithet = extractSubspeciesEpithet(subspecies);

  if (
    (!existingNob ||
      (parentNob && existingNob.toLowerCase() === parentNob.toLowerCase()) ||
      /\bnominat[\-\s]/i.test(existingNob)) &&
    parentNob &&
    epithet
  ) {
    return `${parentNob}, underarten ${epithet}`;
  }

  return existingNob || parentNob || '';
}

/**
 * Sjekk om eit Species-objekt representerer ein underart.
 *
 * @param {Species} species
 * @returns {boolean}
 */
export function isSubspeciesItem(species) {
  if (!species || typeof species !== 'object') return false;
  if (species.isSub === true) return true;
  if (species.parentId !== undefined && species.parentId !== null && species.parentId !== '') {
    return true;
  }
  return false;
}

/**
 * Sjekk om søkeordet treff på ei eksplisitt ordgrense (etter mellomrom, bindestrek eller skråstrek).
 *
 * @param {string} textLower
 * @param {string} queryLower
 * @returns {boolean}
 */
function hasExplicitWordBoundary(textLower, queryLower) {
  if (!textLower || !queryLower) return false;
  const parts = textLower.split(/[\s\-/(),.]+/);
  return parts.some((part) => part.startsWith(queryLower));
}

/**
 * Sjekk om søkeordet treff på ei ordgrense eller som delord i eit samansett artsnamn
 * (t.d. "stilk" i "raudstilk", "terne" i "raudnebbterne", eller "løvmeis" i "nordlig løvmeis").
 *
 * Merk: Eksakt match og prefiks-match vert sjekka før denne funksjonen.
 *
 * @param {string} nameLower
 * @param {string} queryLower
 * @returns {boolean}
 */
function matchesWordBoundaryOrCompound(nameLower, queryLower) {
  if (!nameLower || !queryLower) return false;
  if (hasExplicitWordBoundary(nameLower, queryLower)) return true;
  return nameLower.includes(queryLower);
}

/**
 * Berekn Match Score for ein enkelt art basert på søkeord og valt visningsspråk.
 *
 * Poengskala:
 * - 1000: Eksakt match på visningsspråk
 * -  900: Eksakt match på alternativt språk
 * -  800: Prefiks-match på visningsspråk (startar med query)
 * -  600: Prefiks-match på alternativt språk (startar med query)
 * -  400: Ordgrense-/delord-match på visningsspråk
 * -  200: Ordgrense-/delord-match på alternativt språk
 * -  150: Prefiks-/ordgrense-match på vitskapleg namn (latinName)
 * -  100: Delstreng-match på vitskapleg namn (latinName)
 * -    0: Ingen match (ekskluderast frå resultatlista)
 *
 * @param {string} query - Søketerm frå brukaren
 * @param {Species} species - Artsobjekt
 * @param {string|boolean} [userLanguage='nn'] - Valt visningsspråk ('nn'/'nno' eller 'nb'/'nob')
 * @returns {number} Match Score
 */
export function calculateSpeciesScore(query, species, userLanguage = 'nn') {
  const q = String(query || '').trim().toLowerCase();
  if (!q || !species || typeof species !== 'object') {
    return MATCH_SCORES.NO_MATCH;
  }

  const useNynorsk = isNynorskLanguage(userLanguage);
  const nameNno = getSpeciesNameNno(species).toLowerCase();
  const nameNob = getSpeciesNameNob(species).toLowerCase();
  const latinName = getSpeciesLatinName(species).toLowerCase();

  const primaryName = useNynorsk ? nameNno : nameNob;
  const altName = useNynorsk ? nameNob : nameNno;

  // 1. 1000 poeng – Eksakt match på visningsspråk
  if (primaryName && primaryName === q) {
    return MATCH_SCORES.EXACT_PRIMARY;
  }

  // 2. 900 poeng – Eksakt match på alternativt språk
  if (altName && altName === q) {
    return MATCH_SCORES.EXACT_ALT;
  }

  // 3. 800 poeng – Prefiks-match på visningsspråk
  if (primaryName && primaryName.startsWith(q)) {
    return MATCH_SCORES.PREFIX_PRIMARY;
  }

  // 4. 600 poeng – Prefiks-match på alternativt språk
  if (altName && altName.startsWith(q)) {
    return MATCH_SCORES.PREFIX_ALT;
  }

  // Ved søk på kun 1 bokstav (f.eks. «s», «k», «æ») gir delstreng- og latintreff
  // mye støy — vis bare arter som faktisk begynner på bokstaven.
  if (q.length === 1) {
    return MATCH_SCORES.NO_MATCH;
  }

  // 5. 400 poeng – Ordgrense-match på visningsspråk
  if (primaryName && matchesWordBoundaryOrCompound(primaryName, q)) {
    return MATCH_SCORES.WORD_BOUNDARY_PRIMARY;
  }

  // 6. 200 poeng – Ordgrense-match på alternativt språk
  if (altName && matchesWordBoundaryOrCompound(altName, q)) {
    return MATCH_SCORES.WORD_BOUNDARY_ALT;
  }

  // 7. Vitskapleg namn (latinName) med lågare prioritet enn norske artsnamn
  if (latinName) {
    if (latinName === q || latinName.startsWith(q) || hasExplicitWordBoundary(latinName, q)) {
      return MATCH_SCORES.LATIN_PREFIX;
    }
    if (latinName.includes(q)) {
      return MATCH_SCORES.LATIN_SUBSTRING;
    }
  }

  // 8. 0 poeng – Ingen ordgrense-treff
  return MATCH_SCORES.NO_MATCH;
}

/**
 * Mål kostnaden for tastefeil mellom to like lange strenger (kun nabotaster og
 * tilstøtende ombytting, f.eks. «grp» -> «grå» eller «går» -> «grå»).
 * Returnerer Infinity dersom strengene ikke matcher innenfor maxEdits.
 *
 * @param {string} q
 * @param {string} seg
 * @param {number} maxEdits
 * @returns {number}
 */
function measureSameLengthKeyboardCost(q, seg, maxEdits) {
  if (q.length !== seg.length) return Infinity;
  let edits = 0;
  let weightedCost = 0;
  let i = 0;
  while (i < q.length) {
    if (q[i] === seg[i]) {
      i += 1;
      continue;
    }
    // Tilstøtende ombytting (transponering), f.eks. «går» -> «grå», «stien» -> «stein»
    if (i + 1 < q.length && q[i] === seg[i + 1] && q[i + 1] === seg[i]) {
      edits += 1;
      weightedCost += 1.05;
      if (edits > maxEdits) return Infinity;
      i += 2;
      continue;
    }
    const keyDist = keyboardKeyDistance(q[i], seg[i]);
    if (keyDist !== Infinity) {
      edits += 1;
      weightedCost += keyDist;
      if (edits > maxEdits) return Infinity;
      i += 1;
      continue;
    }
    return Infinity;
  }
  return Math.round(weightedCost * 100) / 100;
}

/**
 * Sjekk om søkeordet matcher starten (prefikset) av et artsnavn med vanlige tastefeil:
 * - Nabotaster på norsk QWERTY (f.eks. «grp» -> «grå», «krp» -> «krå», «blp» -> «blå»)
 * - Tilstøtende ombytting av to bokstaver (f.eks. «går» -> «grå», «stien» -> «stein»)
 * - For 4+ bokstaver: også ett ekstra tastetrykk (f.eks. «svartttrast») eller én hoppet bokstav (f.eks. «svartrast»)
 *
 * @param {string} q - Normalisert søkeord (små bokstaver, lengde >= 3)
 * @param {string} target - Normalisert artsnavn (små bokstaver)
 * @returns {number} Tastefeil-kostnad (> 0) eller Infinity hvis ingen match
 */
function measureKeyboardPrefixDistance(q, target) {
  if (!q || !target || q.length < 3) return Infinity;
  const maxEdits = q.length <= 4 ? 1 : 2;
  let best = Infinity;

  // 1. Samme lengde: nabotaster og ombytting
  if (q.length <= target.length) {
    const sameCost = measureSameLengthKeyboardCost(q, target.slice(0, q.length), maxEdits);
    if (sameCost > 0 && sameCost < best) {
      best = sameCost;
    }
  }

  // 2. For 4+ tegn: ett ekstra eller ett manglende tastetrykk (liten ekstra vekt 0.5 så rene nabotaster vinner)
  if (q.length >= 4 && best > 1.2) {
    const extraSubBudget = q.length >= 6 ? 1 : 0;

    // Ekstra tast i søkeordet (f.eks. dobbelttrykk «svartttrast» -> «svarttrast»)
    if (q.length - 1 <= target.length) {
      const targetPrefix = target.slice(0, q.length - 1);
      for (let skip = 1; skip < q.length; skip += 1) {
        const reduced = q.slice(0, skip) + q.slice(skip + 1);
        const subCost = measureSameLengthKeyboardCost(reduced, targetPrefix, extraSubBudget);
        if (subCost !== Infinity) {
          const total = Math.round((1.5 + subCost) * 100) / 100;
          if (total < best) {
            best = total;
          }
        }
      }
    }

    // Manglende tast i søkeordet (f.eks. «svartrast» -> «svarttrast»)
    if (q.length + 1 <= target.length) {
      for (let skip = 1; skip <= q.length; skip += 1) {
        const targetSlice = target.slice(0, skip) + target.slice(skip + 1, q.length + 1);
        const subCost = measureSameLengthKeyboardCost(q, targetSlice, extraSubBudget);
        if (subCost !== Infinity) {
          const total = Math.round((1.5 + subCost) * 100) / 100;
          if (total < best) {
            best = total;
          }
        }
      }
    }
  }

  return best;
}

/**
 * Sjekk om søkeordet matcher et etterledd eller ordgrense inne i artsnavnet med tastefeil
 * (f.eks. «mpse» -> «gråmåse», «krpk» -> «kornkråke»).
 *
 * @param {string} q
 * @param {string} target
 * @returns {number}
 */
function measureKeyboardCompoundDistance(q, target) {
  if (!q || !target || q.length < 3) return Infinity;
  const base = target.split(',')[0].trim();
  if (!base || base.length < q.length) return Infinity;

  let best = Infinity;

  // 1. Eksplisitte ordgrenser etter mellomrom/bindestrek/skråstrek (hopp over første ord som alt er sjekket som prefiks)
  const parts = base.split(/[\s\-/().]+/);
  for (let p = 1; p < parts.length; p += 1) {
    const dist = measureKeyboardPrefixDistance(q, parts[p]);
    if (dist < best) best = dist;
  }

  // 2. Etterledd (slutten av artsnavnet, f.eks. «mpse» i «gråmåse» eller «trpst» i «svarttrast»)
  if (base.length > q.length) {
    const suffixMax = q.length <= 4 ? 1 : 2;
    const suffixDist = measureSameLengthKeyboardCost(q, base.slice(base.length - q.length), suffixMax);
    if (suffixDist > 0 && suffixDist < best) {
      best = suffixDist;
    }
  }

  // 3. For 4+ tegn: delord inne i sammensatte navn (maks 1 tastefeil for å unngå støy)
  if (q.length >= 4 && best > 1 && base.length > q.length + 1) {
    for (let pos = 1; pos < base.length - q.length; pos += 1) {
      const dist = measureSameLengthKeyboardCost(q, base.slice(pos, pos + q.length), 1);
      if (dist > 0 && dist < best) {
        best = dist;
        if (best === 1) break;
      }
    }
  }

  return best;
}

/**
 * Berekn tastefeil-treff for én art. Kalles kun når søket ikke ga direkte treff.
 *
 * @param {string} query
 * @param {Species} species
 * @param {string|boolean} [userLanguage='nn']
 * @returns {{ score: number, distance: number }}
 */
export function calculateKeyboardTypoMatch(query, species, userLanguage = 'nn') {
  const q = String(query || '').trim().toLowerCase();
  if (q.length < 3 || !species || typeof species !== 'object') {
    return { score: MATCH_SCORES.NO_MATCH, distance: Infinity };
  }

  const useNynorsk = isNynorskLanguage(userLanguage);
  const nameNno = getSpeciesNameNno(species).toLowerCase();
  const nameNob = getSpeciesNameNob(species).toLowerCase();
  const primaryName = useNynorsk ? nameNno : nameNob;
  const altName = useNynorsk ? nameNob : nameNno;

  // 1. Prefiks-treff med tastefeil (høyest prioritet)
  const primaryPrefix = primaryName ? measureKeyboardPrefixDistance(q, primaryName) : Infinity;
  const altPrefix = altName && altName !== primaryName ? measureKeyboardPrefixDistance(q, altName) : Infinity;
  if (primaryPrefix !== Infinity || altPrefix !== Infinity) {
    if (primaryPrefix <= altPrefix) {
      return { score: MATCH_SCORES.TYPO_PREFIX_PRIMARY, distance: primaryPrefix };
    }
    return { score: MATCH_SCORES.TYPO_PREFIX_ALT, distance: altPrefix };
  }

  // 2. Etterledd-/delordstreff med tastefeil
  const primaryComp = primaryName ? measureKeyboardCompoundDistance(q, primaryName) : Infinity;
  const altComp = altName && altName !== primaryName ? measureKeyboardCompoundDistance(q, altName) : Infinity;
  if (primaryComp !== Infinity || altComp !== Infinity) {
    if (primaryComp <= altComp) {
      return { score: MATCH_SCORES.TYPO_COMPOUND_PRIMARY, distance: primaryComp };
    }
    return { score: MATCH_SCORES.TYPO_COMPOUND_ALT, distance: altComp };
  }

  return { score: MATCH_SCORES.NO_MATCH, distance: Infinity };
}

/**
 * Sjekk om eit Species-objekt representerer ein hybrid (t.d. "svartryggerle x linerle").
 *
 * @param {Species} species
 * @returns {boolean}
 */
export function isHybridItem(species) {
  if (!species || typeof species !== 'object') return false;
  const nob = getSpeciesNameNob(species);
  const latin = getSpeciesLatinName(species);
  return /\s+x\s+/i.test(nob) || /\s+x\s+/i.test(latin);
}

/**
 * Terskler for sjeldenhetsgruppene under. Tallene er antall rapporterte funn
 * i hele Norge, gjennom hele Artsobservasjoners levetid.
 */
export const VANLIG_GRENSE = 1000;
export const UVANLIG_GRENSE = 100;

/**
 * Plasser en art i en grov sjeldenhetsgruppe: 0 = vanlig, 1 = uvanlig, 2 = sjelden.
 *
 * Hvorfor grupper og ikke sortering på antallFunn direkte:
 *
 * 1. Problemet som skal løses er IKKE å rangere etter sjeldenhet - det er å
 *    hindre at en art med ett eneste norsk funn ligger øverst der man lett
 *    bommer. Søk på «grå» ga gråflankefluesnapper (2 funn) og gråhodealbatross
 *    (1 funn) over gråmåke (595 150) og gråtrost (417 766), fordi siste
 *    sorteringstrinn var alfabetisk. Innenfor en gruppe spiller rekkefølgen
 *    liten rolle - gråmåke eller gråtrost først er like plausibelt.
 *
 * 2. Gruppa er en grovsortering, ikke hele rangeringen: innenfor samme gruppe
 *    sorteres det videre på antallFunn, slik at den mest sannsynlige arten
 *    ligger øverst. Gruppa sikrer bare at en streiffugl aldri kan klatre dit,
 *    uansett hvor få funn de andre treffene har.
 *
 * 3. Grupper gjør at nasjonale tall holder regionalt. En art som er
 *    hverdagsfugl et sted i Norge har alltid et høyt nasjonalt tall - lappmeis
 *    (2 836), polarsvømmesnipe (3 939) og stellerand (4 085) ligger alle trygt
 *    i «vanlig». Artene under terskelen er sjeldne overalt (snøugle 180,
 *    kornspurv 170, dvergterne 184), ikke bare utenfor sin egen landsdel.
 *    Hadde vi sortert på tallet direkte, ville en finnmarking fått lappspurv
 *    langt nede bak sørlige hagefugler.
 *
 * Tersklene følger et reelt skille i dataene: 292 arter har under 100 funn,
 * 208 har over 10 000, og dalen mellom er tynn.
 *
 * Art uten antallFunn (f.eks. et AO-treff som ikke finnes i offline-lista)
 * regnes som vanlig. Å gjette «sjelden» ville skjult en art vi bare mangler
 * tall for.
 *
 * @param {Species} species
 * @returns {0|1|2}
 */
export function funntall(species) {
  return species && typeof species.antallFunn === 'number' && !Number.isNaN(species.antallFunn)
    ? species.antallFunn
    : null;
}

export function sjeldenhetsgruppe(species) {
  const funn = funntall(species);
  if (funn === null) return 0;
  if (funn >= VANLIG_GRENSE) return 0;
  if (funn >= UVANLIG_GRENSE) return 1;
  return 2;
}

/**
 * Er dette et ferdigskrevet artsnavn, ikke bare begynnelsen på et?
 *
 * EXACT_ALT (900) teller med: skriver man artsnavnet ferdig på nynorsk eller
 * med et alternativt navn, er det like mye et ferdig navn som bokmålsformen.
 */
function erEksaktTreff(score) {
  return score >= MATCH_SCORES.EXACT_ALT;
}

/**
 * Starter artsnavnet direkte på søkeordet (prefiks-treff på primær- eller alternativt språk)?
 */
function erPrefiksTreff(score) {
  return score >= MATCH_SCORES.PREFIX_ALT;
}

/**
 * Er dette et tastefeil-treff?
 */
function erTastefeilTreff(score) {
  return score >= MATCH_SCORES.TYPO_COMPOUND_ALT && score <= MATCH_SCORES.TYPO_PREFIX_PRIMARY;
}

/**
 * Slutter et av navnene på søkeordet?
 *
 * Norske fuglenavn er sammensatte, og etterleddet er gruppa: kattugle,
 * blåmeis, gråmåke, løvsanger. Skriver man «ugle», er det ugler man leter
 * etter — ikke fuglekonge, selv om bokstavene står der (f-ugle-konge) og
 * arten er vanligere. Poengmodellen kan ikke skille dem: begge får 400
 * (WORD_BOUNDARY_PRIMARY).
 *
 * Krever minst 3 tegn slik at korte 2-bokstavs prefikssøk som «st» ikke
 * løfter «svarttrast» (slutter på -st) forbi «stokkand», «steinskvett» osv.
 */
function sluttarPaSoket(species, q, useNynorsk) {
  const term = (q || '').trim().toLowerCase();
  if (term.length < 3) return false;
  // Berre hovuddelen av namnet, ikkje underartstillegget etter komma: ein
  // underart som heiter «rødvingetrost, nominat-rødvingetrost» sluttar
  // teknisk på søket «rødvingetrost» utan at det seier noko om artsgruppe,
  // og ville då klatra forbi sysken sine heilt vilkårleg.
  const hovuddel = (navn) => (navn || '').toLowerCase().split(',')[0].trim();
  const nno = hovuddel(getSpeciesNameNno(species));
  const nob = hovuddel(getSpeciesNameNob(species));
  const primary = useNynorsk ? nno : nob;
  const alt = useNynorsk ? nob : nno;
  return primary.endsWith(term) || alt.endsWith(term);
}

/**
 * Er dette et gruppe-takson (familie, orden eller «ub.»-takson) og ikke en art?
 *
 * Flagget settes av tools/sync_species_groups.py. AOs eget `leaf`-felt duger
 * ikke: det betyr «har underliggende takson», så vanlige arter med underarter
 * er merket der også.
 */
function erGruppeTakson(species) {
  return Boolean(species && species.erGruppe);
}

/**
 * Rangering av søketreff.
 *
 * Prinsippet:
 * - Ferdigskrevet artsnavn vinner alltid.
 * - Direkte norske treff slår latin og tastefeil-forslag.
 * - Innenfor samme sjeldenhetsgruppe skal direkte prefiks-treff (arter som
 *   begynner på søkeordet, f.eks. «st» -> steinskvett, stokkand, stellerand)
 *   alltid ligge foran delstreng-/slutt-treff (svarttrast).
 * - Sjeldenhetsgruppa hindrer fortsatt at supersjeldne arter (f.eks. 2 funn)
 *   klatrer over vanlige fugler på korte søk som «me».
 */
function compareScoredEntries(a, b, useNynorsk, q) {
  const aEksakt = erEksaktTreff(a.score);
  const bEksakt = erEksaktTreff(b.score);

  // 1. Et ferdigskrevet artsnavn slår alt annet.
  if (aEksakt !== bEksakt) {
    return aEksakt ? -1 : 1;
  }

  // 2. Mellom to eksakte treff avgjør poengsummen: primærnavnet før et
  //    alternativt navn.
  if (aEksakt && b.score !== a.score) {
    return b.score - a.score;
  }

  // 3. Gruppe-takson nederst. Søker du «måke», vil du ha gråmåke og fiskemåke
  //    — ikke «måkefamilien». Men står gruppa nederst i lista, finner du den
  //    den dagen du faktisk ikke fikk artsbestemt fuglen, og lærer samtidig at
  //    valget finnes. Skriver du «måkefamilien» helt ut, er det et eksakt
  //    treff og håndtert over.
  const aGruppeTakson = erGruppeTakson(a.species);
  const bGruppeTakson = erGruppeTakson(b.species);
  if (aGruppeTakson !== bGruppeTakson) {
    return aGruppeTakson ? 1 : -1;
  }

  // 4. Reine artar/underartar skal alltid liggje føre hybridar ("... x ...")..
  const aHybrid = isHybridItem(a.species);
  const bHybrid = isHybridItem(b.species);
  if (aHybrid !== bHybrid) {
    return aHybrid ? 1 : -1;
  }

  // 5. Direkte treff i et norsk navn før latin og tastefeil-forslag.
  //    Uten dette klatrer en vanlig art opp på et latinsk delordstreff:
  //    søk på «me» ga svarttrost på andreplass, fordi Turdus merula treffer
  //    og arten er vanlig. Den som skriver norsk, leter etter et norsk navn.
  const aNorsk = a.score >= MATCH_SCORES.WORD_BOUNDARY_ALT;
  const bNorsk = b.score >= MATCH_SCORES.WORD_BOUNDARY_ALT;
  if (aNorsk !== bNorsk) {
    return aNorsk ? -1 : 1;
  }

  // 5b. Når ingen er direkte norske treff: latinsk prefiks (150) > norsk
  //     tastefeil (110–130) > latinsk delstreng (100).
  if (!aNorsk && !bNorsk) {
    const aTier =
      a.score >= MATCH_SCORES.LATIN_PREFIX
        ? 3
        : erTastefeilTreff(a.score)
          ? a.score >= MATCH_SCORES.TYPO_PREFIX_ALT
            ? 2
            : 1
          : 0;
    const bTier =
      b.score >= MATCH_SCORES.LATIN_PREFIX
        ? 3
        : erTastefeilTreff(b.score)
          ? b.score >= MATCH_SCORES.TYPO_PREFIX_ALT
            ? 2
            : 1
          : 0;
    if (aTier !== bTier) {
      return bTier - aTier;
    }

    // Færre tastefeil først (f.eks. 1 nabotast slår 2 tastefeil)
    const aDist = a.typoDistance ?? 0;
    const bDist = b.typoDistance ?? 0;
    if (aDist !== bDist) {
      return aDist - bDist;
    }
  }

  // 6. Navn som slutter på et artsgruppe-søk (3+ tegn) før tilfeldige treff
  //    inne i ord: «ugle» skal gi kattugle og snøugle før fuglekonge.
  const aSlutt = sluttarPaSoket(a.species, q, useNynorsk);
  const bSlutt = sluttarPaSoket(b.species, q, useNynorsk);
  if (aSlutt !== bSlutt) {
    return aSlutt ? -1 : 1;
  }

  // 7. Sjeldenhetsgruppe: supersjeldne arter skal aldri ligge øverst på et
  //    halvskrevet søk, uansett hvor godt bokstavene passer. Se sjeldenhetsgruppe().
  const aGruppe = sjeldenhetsgruppe(a.species);
  const bGruppe = sjeldenhetsgruppe(b.species);
  if (aGruppe !== bGruppe) {
    return aGruppe - bGruppe;
  }

  // 8. Direkte prefiks-treff før delstreng-treff innenfor samme sjeldenhetsgruppe:
  //    Søk på «st» skal gi arter som begynner på «st» (stokkand, stare,
  //    steinskvett, steinvendar, stellerand ...) øverst, ikke «svarttrast».
  const aPrefiks = erPrefiksTreff(a.score);
  const bPrefiks = erPrefiksTreff(b.score);
  if (aPrefiks !== bPrefiks) {
    return aPrefiks ? -1 : 1;
  }

  // 9. Innenfor samme gruppe og trefftype: flest funn først, altså den arten
  //    brukeren mest sannsynlig mener.
  const aFunn = funntall(a.species) ?? 0;
  const bFunn = funntall(b.species) ?? 0;
  if (bFunn !== aFunn) {
    return bFunn - aFunn;
  }

  // 10. Ved helt lik frekvens avgjør poengsummen (primærspråk før alternativt språk).
  if (b.score !== a.score) {
    return b.score - a.score;
  }

  // 11. Hovedart føre underart.
  const aSub = isSubspeciesItem(a.species);
  const bSub = isSubspeciesItem(b.species);
  if (aSub !== bSub) {
    return aSub ? 1 : -1;
  }

  // 12. Fallback: Alfabetisk sortering på visningsnamn (norsk)
  const aNno = getSpeciesNameNno(a.species);
  const aNob = getSpeciesNameNob(a.species);
  const bNno = getSpeciesNameNno(b.species);
  const bNob = getSpeciesNameNob(b.species);

  const aDisplay = (useNynorsk ? aNno || aNob : aNob || aNno) || getSpeciesLatinName(a.species);
  const bDisplay = (useNynorsk ? bNno || bNob : bNob || bNno) || getSpeciesLatinName(b.species);

  return aDisplay.toLowerCase().localeCompare(bDisplay.toLowerCase(), 'nb');
}

/**
 * Søk og ranger artar basert på poengmodellen (Match Score), relasjonskobling via parentId
 * for underartar, og tie-breaker (antallFunn -> alfabetisk).
 *
 * Når ein hovudart får treff (score > 0), vert alle underartar i speciesList som har
 * parentId lik hovudarten sin id / taxonId automatisk inkluderte og grupperte direkte
 * under hovudarten — uavhengig av om søket matcha nameNno, nameNob eller latinName.
 *
 * @param {string} query - Søketerm frå brukaren
 * @param {Array<Species>} speciesList - Liste med artar (og eventuelt underartar)
 * @param {string|boolean} [userLanguage='nn'] - Valt visningsspråk ('nn'/'nno' eller 'nb'/'nob')
 * @returns {Array<Species>} Filtrert og ferdig sortert liste med artar
 */
export function searchSpecies(query, speciesList, userLanguage = 'nn') {
  const q = String(query || '').trim().toLowerCase();
  if (!q || !Array.isArray(speciesList) || speciesList.length === 0) {
    return [];
  }

  const useNynorsk = isNynorskLanguage(userLanguage);

  // Indekser alle hovudartar på ID (id / taxonId) slik at underartar kan koblast via parentId
  const mainSpeciesById = new Map();
  const mainEntries = [];
  const subEntries = [];

  for (const item of speciesList) {
    if (!item || typeof item !== 'object') continue;
    if (isSubspeciesItem(item)) {
      subEntries.push(item);
    } else {
      mainEntries.push(item);
      const rawId = item.id ?? item.taxonId;
      if (rawId !== undefined && rawId !== null && rawId !== '') {
        mainSpeciesById.set(String(rawId), item);
      }
    }
  }

  // 1. Poengsett hovudartar
  const scoredTopLevel = [];
  const matchedParentIds = new Set();

  for (const mainSpecies of mainEntries) {
    if (!mainSpecies.nameNno && !mainSpecies.nynorsk) {
      const nob = getSpeciesNameNob(mainSpecies);
      if (nob) {
        const trans = translateDedicatedSubspeciesToNynorsk(nob);
        if (trans && trans.toLowerCase() !== nob.toLowerCase()) {
          mainSpecies.nameNno = trans;
          mainSpecies.nynorsk = trans;
        }
      }
    }

    const score = calculateSpeciesScore(q, mainSpecies, useNynorsk);
    if (score > MATCH_SCORES.NO_MATCH) {
      scoredTopLevel.push({ species: mainSpecies, score });
      const rawId = mainSpecies.id ?? mainSpecies.taxonId;
      if (rawId !== undefined && rawId !== null && rawId !== '') {
        matchedParentIds.add(String(rawId));
      }
    }
  }

  // 2. Handter underartar: koble til hovudart via parentId (eller poengsett direkte hvis hovudart ikkje traff)
  const linkedSubsByParentId = new Map();

  for (const sub of subEntries) {
    const parentKey =
      sub.parentId !== undefined && sub.parentId !== null && sub.parentId !== ''
        ? String(sub.parentId)
        : null;
    const parentObj = parentKey ? mainSpeciesById.get(parentKey) || null : null;

    // Sikre at underarten har nynorsk og bokmål visningsnamn
    const derivedNno = deriveSubspeciesNynorskName(sub, parentObj);
    const derivedNob = deriveSubspeciesBokmalName(sub, parentObj);
    if (derivedNno) {
      sub.nameNno = derivedNno;
      sub.nynorsk = derivedNno;
    }
    if (derivedNob && !sub.nameNob) {
      sub.nameNob = derivedNob;
    }

    const subScore = calculateSpeciesScore(q, sub, useNynorsk);

    if (parentKey && matchedParentIds.has(parentKey)) {
      if (!linkedSubsByParentId.has(parentKey)) {
        linkedSubsByParentId.set(parentKey, []);
      }
      linkedSubsByParentId.get(parentKey).push({ species: sub, score: subScore });
    } else if (subScore > MATCH_SCORES.NO_MATCH) {
      scoredTopLevel.push({ species: sub, score: subScore });
    }
  }

  // 2b. Tastefeil-støtte (nabotaster på norsk tastatur, ombytting m.m.) når
  //     søket (3+ tegn) ikke ga noen direkte norske treff eller latinsk prefiks.
  const hasDirectHit = scoredTopLevel.some((entry) => entry.score >= MATCH_SCORES.LATIN_PREFIX);
  if (!hasDirectHit && q.length >= 3) {
    const existingBySpecies = new Map(scoredTopLevel.map((entry) => [entry.species, entry]));
    const typoMatchedParentIds = new Set();

    for (const mainSpecies of mainEntries) {
      const typo = calculateKeyboardTypoMatch(q, mainSpecies, useNynorsk);
      if (typo.score > MATCH_SCORES.NO_MATCH) {
        const existing = existingBySpecies.get(mainSpecies);
        if (existing) {
          if (typo.score > existing.score) {
            existing.score = typo.score;
            existing.typoDistance = typo.distance;
          }
        } else {
          const entry = { species: mainSpecies, score: typo.score, typoDistance: typo.distance };
          scoredTopLevel.push(entry);
          existingBySpecies.set(mainSpecies, entry);
        }
        const rawId = mainSpecies.id ?? mainSpecies.taxonId;
        if (rawId !== undefined && rawId !== null && rawId !== '') {
          const idStr = String(rawId);
          matchedParentIds.add(idStr);
          typoMatchedParentIds.add(idStr);
        }
      }
    }

    for (const sub of subEntries) {
      const parentKey =
        sub.parentId !== undefined && sub.parentId !== null && sub.parentId !== ''
          ? String(sub.parentId)
          : null;
      if (parentKey && typoMatchedParentIds.has(parentKey)) {
        if (!linkedSubsByParentId.has(parentKey)) {
          linkedSubsByParentId.set(parentKey, []);
        }
        const alreadyLinked = linkedSubsByParentId.get(parentKey).some((e) => e.species === sub);
        if (!alreadyLinked) {
          const subTypo = calculateKeyboardTypoMatch(q, sub, useNynorsk);
          linkedSubsByParentId.get(parentKey).push({
            species: sub,
            score: subTypo.score,
            typoDistance: subTypo.distance,
          });
        }
      } else if (!existingBySpecies.has(sub)) {
        const subTypo = calculateKeyboardTypoMatch(q, sub, useNynorsk);
        if (subTypo.score > MATCH_SCORES.NO_MATCH) {
          const entry = { species: sub, score: subTypo.score, typoDistance: subTypo.distance };
          scoredTopLevel.push(entry);
          existingBySpecies.set(sub, entry);
        }
      }
    }
  }

  // 3. Sorter toppnivå (hovudartar + frittståande underartar)
  scoredTopLevel.sort((a, b) => compareScoredEntries(a, b, useNynorsk, q));

  // 4. Bygg resultatliste med tilhøyrande underartar grupperte direkte under kvar sin hovudart
  const result = [];
  for (const entry of scoredTopLevel) {
    result.push(entry.species);

    if (!isSubspeciesItem(entry.species)) {
      const rawId = entry.species.id ?? entry.species.taxonId;
      const parentKey = rawId !== undefined && rawId !== null && rawId !== '' ? String(rawId) : null;
      if (parentKey && linkedSubsByParentId.has(parentKey)) {
        const subs = linkedSubsByParentId.get(parentKey);
        subs.sort((a, b) => compareScoredEntries(a, b, useNynorsk, q));
        for (const subEntry of subs) {
          result.push(subEntry.species);
        }
      }
    }
  }

  return result;
}

