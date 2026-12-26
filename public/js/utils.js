/**
 * Felles hjelpefunksjoner for frontend-moduler.
 */

/**
 * Opphavet til lenker som deles med andre (delinger, fellestur-invitasjoner).
 *
 * I nettleseren er det sidens eget opphav. I iPhone-appen kjører siden fra
 * capacitor://localhost, og en lenke bygd på det er død for den som får den.
 * Da brukes serveradressen app-skallet setter i window.__ENKEL_AO_API_BASE
 * (se ios-kontrakt.md), som også peker riktig i et staging-bygg av appen.
 */
export function offentligOpphav(loc = location, apiBase = globalThis.__ENKEL_AO_API_BASE) {
  if (/^https?:$/.test(loc.protocol)) return loc.origin;
  if (typeof apiBase === 'string' && /^https:\/\/[^/]+/.test(apiBase)) return apiBase.replace(/\/+$/, '');
  return 'https://ao.efugl.no';
}

/** Full, delbar adresse til en sti på serveren, f.eks. offentligUrl('/d/abc'). */
export function offentligUrl(sti) {
  return offentligOpphav() + sti;
}

/**
 * Formater Date til lokal ISO-lignende streng (YYYY-MM-DDTHH:MM:SS)
 * som bevarer lokal tid ved parsing.
 */
export function toLocalISOString(date) {
  const yyyy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  const hh = String(date.getHours()).padStart(2, '0');
  const mi = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}T${hh}:${mi}:${ss}`;
}

/**
 * Beregn avstand mellom to punkter (haversine-formel).
 * @param {number} lat1 - Latitude punkt 1
 * @param {number} lon1 - Longitude punkt 1
 * @param {number} lat2 - Latitude punkt 2
 * @param {number} lon2 - Longitude punkt 2
 * @returns {number|null} - Avstand i meter, eller null hvis ugyldig
 */
export function haversine(lat1, lon1, lat2, lon2) {
  if (lat1 == null || lon1 == null || lat2 == null || lon2 == null) return null;
  const R = 6371e3;
  const φ1 = (lat1 * Math.PI) / 180;
  const φ2 = (lat2 * Math.PI) / 180;
  const Δφ = ((lat2 - lat1) * Math.PI) / 180;
  const Δλ = ((lon2 - lon1) * Math.PI) / 180;

  const a = Math.sin(Δφ / 2) * Math.sin(Δφ / 2) +
    Math.cos(φ1) * Math.cos(φ2) * Math.sin(Δλ / 2) * Math.sin(Δλ / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));

  return R * c;
}

/**
 * Tilfeldig ID for enheten, til bruksstatistikken. Lages én gang og ligger i localStorage.
 * iPhone-appen trenger den: cookien fra serveren følger ikke med fra capacitor://localhost.
 * @returns {string} - 32 heksadesimale tegn, '' når localStorage ikke virker
 */
export function enhetsId() {
  try {
    let id = localStorage.getItem('enhets_id_v1');
    if (!id) {
      id = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
      localStorage.setItem('enhets_id_v1', id);
    }
    return id;
  } catch {
    return '';
  }
}
