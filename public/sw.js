/**
 * Service Worker for Enkel-AO (PWA app-shell og kartflis-cache).
 */

const CACHE_NAME = 'enkel-ao-v353';
const MAP_TILE_CACHE_NAME = 'enkel-ao-kartverket-tiles-v1';
const NETWORK_MODE_CACHE_URL = 'https://enkel-ao.local/__network_mode__';

const STATIC_ASSETS = [
'/',
'/index.html',
'/map.html',
'/settings.html',
'/profil.html',
'/artsobservasjoner.html',
'/arter.html',
'/help.html',
'/sendt.html',
'/fellestur.html',
'/mine-delinger.html',
'/ao-direct.html',
'/medobs.html',
'/varsler.html',
'/feedback.html',
'/changelog.html',
'/style.css',
'/manifest.json',
'/favicon.png',
'/icon-192.png',
'/img/dagens-funn-ikon.png',
'/apple-touch-icon.png',
'/css/1-tokens.css',
'/css/2-base.css',
'/css/3-layout.css',
'/css/4-components.css',
'/css/5-utilities.css',
'/css/6-animations.css',
'/css/7-page-specific.css',
'/js/theme.js',
'/js/main.js',
'/js/header-plass.js',
'/js/modal-tastatur.js',
'/js/tale.js',
'/js/ao-status.js',
'/img/nyhet-nynorsk.jpg',
'/img/nyhet-raskt-kart.jpg',
'/img/nyhet-sjeldne-arter.jpg',
'/img/nyhet-bekreft-sending.jpg',
'/img/ao-favicon.png',
'/js/api.js',
'/js/ao-modus.js',
'/js/fornavn.js',
'/js/i18n.js',
'/js/i18n/nb.js',
'/js/i18n/nn.js',
'/js/i18n/en.js',
'/js/ui.js',
'/js/storage.js',
'/js/location.js',
'/js/stedsnavn.js',
'/js/observations.js',
'/js/taksonomisk-rekkefolge.js',
'/js/engelske-artsnavn.js',
'/js/ao-merknad.js',
'/js/gruppe-redigering.js',
'/js/flytt-funn.js',
'/js/form-state.js',
'/js/species-search.js',
'/js/observation-commit.js',
'/js/pill-rullehint.js',
'/js/pill-sortering.js',
'/js/export-operations.js',
'/js/share.js',
'/js/arbeidsliste-lokal.js',
'/js/arbeidsliste-sesjon.js',
'/js/arbeidsliste-overforing.js',
'/js/visits.js',
  '/js/sett-her.js',
'/js/news-splash.js',
'/js/push-varsel.js',
'/js/first-run-hint.js',
'/js/species_offline.js',
'/js/species-matcher.js',
'/js/version.js',
'/js/photo-picker.js',
'/js/bilde-editor.js',
'/js/sendt-handlinger.js',
'/js/delt-bilde.js',
'/js/bilde-rediger-modal.js',
'/js/coobserver-picker.js',
'/js/project-picker.js',
'/js/ao-observer-autocomplete.js',
'/js/autocomplete.js',
'/js/celebrate.js',
'/js/datetime-helpers.js',
'/js/edit-modal.js',
'/js/fellestur-client.js',
'/js/fellestur-sync.js',
'/js/fellestur.js',
'/js/map.js',
'/js/migration-banner.js',
'/js/offline-area.js',
'/js/offline-db.js',
// map.js importerer denne. Står den ikke her, blir den slettet ved neste
// versjon (activate rydder alle andre cacher), og da feiler ES-modul-importen
// offline — hele map.js evalueres aldri, og kartet blir blankt.
'/js/kart-visning.js',
'/js/funn-kart.js',
'/js/rarity.js',
'/js/utils.js',
// main.js og artsobservasjoner.html importerer denne. Står den ikke her, blir
// den slettet ved neste versjon (activate rydder alle andre cacher), og
// modul-importen feiler offline — samme fallgruve som kart-visning.js over.
'/js/ao-messages.js',
'/js/ao-species-stats.js',
'/data/activities.json',
'/data/norske_arter.json',
'/data/norske_arter_hierarki.json',
'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css',
'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js',
'https://unpkg.com/leaflet.markercluster@1.5.3/dist/MarkerCluster.css',
'https://unpkg.com/leaflet.markercluster@1.5.3/dist/MarkerCluster.Default.css',
'https://unpkg.com/leaflet.markercluster@1.5.3/dist/leaflet.markercluster.js',
'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/images/marker-shadow.png',
'https://raw.githubusercontent.com/pointhi/leaflet-color-markers/master/img/marker-icon-2x-red.png',
'https://raw.githubusercontent.com/pointhi/leaflet-color-markers/master/img/marker-icon-2x-yellow.png',
'https://raw.githubusercontent.com/pointhi/leaflet-color-markers/master/img/marker-icon-2x-grey.png',
'https://raw.githubusercontent.com/pointhi/leaflet-color-markers/master/img/marker-icon-2x-orange.png',
'https://raw.githubusercontent.com/pointhi/leaflet-color-markers/master/img/marker-icon-2x-green.png'
];

let currentNetworkMode = null;

// Hører siden som sist ble åpnet, til samme utgave som denne workeren? Da er JS og CSS i
// CACHE_NAME riktige og kan brukes uten nett. Ellers (ny utgave er rullet ut, men denne
// workeren er ikke byttet ut ennå) må de hentes, så ny HTML aldri får gammel JS.
// Går workeren i dvale og mister verdien, hentes filene også. Det er tregere, men trygt.
let skalletErFerskt = false;

function normalizeSwMode(mode) {
const str = typeof mode === 'string' ? mode.trim().toLowerCase() : '';
if (str === 'online' || str === 'hybrid' || str === 'offline') {
return str;
}
return 'hybrid'; // Samme standard som DEFAULT_NETWORK_MODE i offline-db.js
}

self.addEventListener('install', (event) => {
event.waitUntil(
(async () => {
try {
// Står appen i offline-modus akkurat nå og cachen allerede er intakt, hoppes
// forhåndslastingen over. Hvis cachen er tom, må vi forhåndslaste app-skallet.
const modeCache = await caches.open(MAP_TILE_CACHE_NAME);
const appCache = await caches.open(CACHE_NAME);
const hasIndex = Boolean(await appCache.match('/index.html'));
if ((await resolveSwNetworkMode(modeCache)) === 'offline' && hasIndex) {
await self.skipWaiting();
return;
}
const cache = await caches.open(CACHE_NAME);
const results = await Promise.allSettled(
STATIC_ASSETS.map(async (asset) => {
const resp = await fetch(asset, { cache: 'no-cache' });
if (!resp || !resp.ok) throw new Error(`Kunne ikke laste ${asset}`);
await cache.put(asset, resp);
}),
);
// Behold den aktive workeren dersom appskallet ikke er komplett. Eksterne
// kartressurser er valgfrie, slik at en CDN-feil ikke stopper oppdateringen.
const missingLocalAsset = results.some((result, index) =>
result.status === 'rejected' && new URL(STATIC_ASSETS[index], self.location.origin).origin === self.location.origin);
if (missingLocalAsset) throw new Error('Oppdateringen av appskallet er ufullstendig');
} catch (error) {
await caches.delete(CACHE_NAME);
throw error;
}
await self.skipWaiting();
})(),
);
});

self.addEventListener('activate', (event) => {
event.waitUntil(
(async () => {
try {
const keys = await caches.keys();
await Promise.all(
keys
.filter((key) => key !== CACHE_NAME && key !== MAP_TILE_CACHE_NAME)
.map((key) => caches.delete(key)),
);
} catch {
// Ignorer oppryddingsfeil
}
await self.clients.claim();
})(),
);
});

self.addEventListener('message', (event) => {
const data = event && event.data;
if (data && data.type === 'SET_NETWORK_MODE') {
currentNetworkMode = normalizeSwMode(data.mode);
}
});

// Push-varsler: nyheter (sendt for hånd, src/push_varsel.py) og meldinger fra AO
// (src/ao_meldingsvakt.py, beta).
// Et push-varsel MÅ vises: Chrome og Safari straffer en worker som tar imot push
// uten å vise noe, og iOS trekker abonnementet tilbake etter noen få ganger.
self.addEventListener('push', (event) => {
let data = {};
try {
data = event.data ? event.data.json() : {};
} catch {
data = { body: event.data ? event.data.text() : '' };
}
const title = data.title || 'Enkel-AO';
event.waitUntil(
self.registration.showNotification(title, {
body: data.body || '',
icon: '/icon-192.png',
tag: data.tag || 'nyheter',
// Samme tag erstatter forrige varsel; uten renotify kommer det nye stille.
renotify: Boolean(data.renotify),
data: { url: data.url || '/' },
}),
);
});

self.addEventListener('notificationclick', (event) => {
event.notification.close();
const target = new URL((event.notification.data && event.notification.data.url) || '/', self.location.origin);
// Bare egne sider: et varsel skal aldri kunne åpne en fremmed adresse.
const url = target.origin === self.location.origin ? target.href : self.location.origin + '/';
event.waitUntil(
(async () => {
const vinduer = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
for (const vindu of vinduer) {
if (new URL(vindu.url).origin === self.location.origin && 'focus' in vindu) {
await vindu.focus();
if (vindu.url !== url) {
// Be ALLTID siden bytte selv (lytteren i offline-db.js). I appvinduet på iPhone kan
// navigate() svare som om det virket uten å bytte side, så man ble stående der man
// var (feltmeldt 01.12.2026, to ganger). navigate() prøves i tillegg for sider uten
// lytteren; begge går til samme adresse, så det gjør ingenting om begge slår til.
vindu.postMessage({ type: 'aapne-url', url });
if ('navigate' in vindu) {
try { await vindu.navigate(url); } catch { /* beskjeden over dekker dette */ }
}
}
return;
}
}
await self.clients.openWindow(url);
})(),
);
});

/**
 * Sjekk om en URL er en kartflis-forespørsel som skal håndteres av kartflis-strategien.
 * @param {string} urlString
 * @returns {boolean}
 */
function isMapTileRequest(urlString) {
try {
const url = new URL(urlString);
return (
url.hostname.includes('cache.kartverket.no') ||
url.hostname.includes('tile.openstreetmap.org')
);
} catch {
return false;
}
}

/**
 * Sjekk om en forespørsel gjelder appens egne statiske filer eller navigasjon (app-shell).
 * @param {Request} request
 * @returns {boolean}
 */
function isAppShellRequest(request) {
try {
const url = new URL(request.url);
if (url.origin !== self.location.origin) return false;
if (url.pathname.startsWith('/api/')) return false;
return true;
} catch {
return false;
}
}

/**
 * Finn gjeldende nettverksmodus ('online' | 'hybrid' | 'offline') i Service Worker.
 * Leser først fra minne, deretter fra Cache API-oppføringen dersom SW har startet på nytt.
 * @param {Cache|null} cache
 * @returns {Promise<'online'|'hybrid'|'offline'>}
 */
async function resolveSwNetworkMode(cache) {
if (currentNetworkMode) {
return currentNetworkMode;
}
if (cache && typeof cache.match === 'function') {
try {
const modeResp = await cache.match(NETWORK_MODE_CACHE_URL);
if (modeResp && typeof modeResp.text === 'function') {
const text = await modeResp.text();
currentNetworkMode = normalizeSwMode(text);
return currentNetworkMode;
}
} catch {
// Ignorer feil ved lesing av lagret modus
}
}
return 'hybrid';
}

async function handleMapTileFetch(request) {
let cache = null;
try {
cache = await caches.open(MAP_TILE_CACHE_NAME);
} catch {
cache = null;
}

const mode = await resolveSwNetworkMode(cache);

// 1. Offline-modus (Strict Cache-Only): Strengt kun fra lokalt mellomlager
if (mode === 'offline') {
if (cache) {
try {
const cachedResponse = await cache.match(request.url);
if (cachedResponse) {
return cachedResponse;
}
} catch {
// Ignorer oppslagsfeil
}
}
return new Response('', {
status: 504,
statusText: 'Offline Mode (Strict Cache Only)',
});
}

// 2. Hybrid-modus (Cache-First): Sjekk lokalt mellomlager først, nettverk som fallback
if (mode === 'hybrid') {
if (cache) {
try {
const cachedResponse = await cache.match(request.url);
if (cachedResponse) {
return cachedResponse;
}
} catch {
// Fall tilbake til nettverk
}
}
const netResponse = await fetch(request);
if (cache && netResponse && (netResponse.ok || netResponse.type === 'opaque')) {
try {
await cache.put(
request.url,
typeof netResponse.clone === 'function' ? netResponse.clone() : netResponse,
);
} catch {
// Ignorer kvote-/lagringsfeil
}
}
return netResponse;
}

// 3. Online-modus (Network-First): Hent alltid ferskeste flis fra nettverket først,
// og lagre flisen i Cache API slik at den også blir tilgjengelig offline senere.
try {
const netResponse = await fetch(request);
if (cache && netResponse && (netResponse.ok || netResponse.type === 'opaque')) {
try {
await cache.put(
request.url,
typeof netResponse.clone === 'function' ? netResponse.clone() : netResponse,
);
} catch {
// Ignorer kvote-/lagringsfeil
}
}
return netResponse;
} catch (err) {
if (cache) {
try {
const cachedResponse = await cache.match(request.url);
if (cachedResponse) {
return cachedResponse;
}
} catch {
// Ignorer
}
}
throw err;
}
}

/**
 * Slå opp en app-shell-forespørsel i mellomlageret (med fallback til forsiden ved navigasjon).
 * @returns {Promise<Response|null>}
 */
async function matchAppShell(cache, request) {
if (!cache) return null;
try {
const cached =
(await cache.match(request)) ||
(await cache.match(request, { ignoreSearch: true })) ||
(await cache.match(request.url));
if (cached) return cached;
if (request.mode === 'navigate') {
return (await cache.match('/')) || (await cache.match('/index.html')) || null;
}
} catch {
// Ignorer oppslagsfeil
}
return null;
}

async function openCacheSafe(name) {
try {
return await caches.open(name);
} catch {
return null;
}
}

async function handleAppShellFetch(request) {
const cache = await openCacheSafe(CACHE_NAME);

const url = new URL(request.url);
const erSide = request.mode === 'navigate';
if (cache && !erSide && skalletErFerskt &&
    (/^\/(js|css)\/.+\.(js|css)$/.test(url.pathname) || url.pathname === '/style.css')) {
const cached = await cache.match(request).catch(() => null);
if (cached) return cached;
}

// Offline-modus (Strict Cache-Only): ALDRI nettverk — heller ikke for å revalidere
// appfilene. Før gikk hver side-, JS-, CSS- og JSON-forespørsel til nettverket
// (cache: 'no-cache') selv i offline-modus, og brukte dermed mobildata.
const mode = await resolveSwNetworkMode(await openCacheSafe(MAP_TILE_CACHE_NAME));
if (mode === 'offline') {
const cached = await matchAppShell(cache, request);
if (cached) return cached;
// Fallback dersom cachen er tom/mangler ressursen: prøv nettverket for å unngå
// at appen låses permanent i en 504-feiltilstand.
try {
const netResponse = await fetch(request);
if (cache && netResponse && netResponse.ok) {
cache.put(request, typeof netResponse.clone === 'function' ? netResponse.clone() : netResponse).catch(() => {});
}
return netResponse;
} catch {
return new Response('', { status: 504, statusText: 'Offline Mode (Strict Cache Only)' });
}
}

try {
const netResponse = await fetch(request, { cache: 'no-cache' });
// Serveren merker sidene med CACHE_NAME fra sin egen sw.js (server.py)
if (erSide) {
const utgave = netResponse.headers.get('X-App-Skall');
skalletErFerskt = utgave === CACHE_NAME;
// Adressen /sw.js er alltid den samme, og da sjekker ikke WebKit selv om den er endret.
if (utgave && !skalletErFerskt) self.registration?.update?.().catch(() => {});
}
// Bland aldri filer fra to utgaver i samme cache: den brukes som en helhet uten nett.
const kanLagres = skalletErFerskt || (!erSide && !(await cache?.match(request).catch(() => null)));
if (cache && kanLagres && netResponse && netResponse.ok) {
try {
await cache.put(
request,
typeof netResponse.clone === 'function' ? netResponse.clone() : netResponse,
);
} catch {
// Ignorer lagringsfeil
}
}
return netResponse;
} catch (err) {
const cached = await matchAppShell(cache, request);
if (cached) {
if (erSide) skalletErFerskt = true; // siden kom fra cachen, da gjør resten det også
return cached;
}
throw err;
}
}

/**
 * Appens egne /api/-kall (alle metoder). I offline-modus går de aldri til nettverket;
 * i øvrige moduler sendes de uendret videre.
 */
async function handleApiFetch(request) {
const allowBypass = request.method === 'POST'
  && ['/api/ao-login', '/api/ao-import-stream', '/api/ao3-import'].includes(new URL(request.url).pathname)
  && request.headers.get('x-allow-offline-network') === '1';
if (allowBypass) {
return fetch(request);
}

const mode = await resolveSwNetworkMode(await openCacheSafe(MAP_TILE_CACHE_NAME));
if (mode === 'offline') {
return new Response(JSON.stringify({ error: 'Offline-modus: ingen nettverkskall' }), {
status: 503,
statusText: 'Offline Mode',
headers: { 'Content-Type': 'application/json' },
});
}
return fetch(request);
}

function isApiRequest(request) {
try {
const url = new URL(request.url);
return url.origin === self.location.origin && url.pathname.startsWith('/api/');
} catch {
return false;
}
}

/**
 * Eksterne ressurser som ikke er kartfliser (Leaflet fra unpkg, markørikoner m.m.).
 * Offline-modus: kun fra mellomlager. Ellers: nettverk, og en kopi lagres så de
 * finnes lokalt neste gang appen brukes offline.
 */
function isExternalAssetRequest(request) {
try {
const url = new URL(request.url);
if (url.origin === self.location.origin) return false;
return ['script', 'style', 'image', 'font'].includes(request.destination);
} catch {
return false;
}
}

async function handleExternalAssetFetch(request) {
const cache = await openCacheSafe(CACHE_NAME);
const mode = await resolveSwNetworkMode(await openCacheSafe(MAP_TILE_CACHE_NAME));
if (mode === 'offline') {
try {
const cached =
cache &&
((await cache.match(request)) ||
(await cache.match(request, { ignoreSearch: true })) ||
(await cache.match(request.url)));
if (cached) return cached;
} catch {
// Ignorer oppslagsfeil
}
// Fallback dersom ressursen mangler i cachen: prøv nettverket for å unngå
// at appen og kartet låses i en 504-feiltilstand (f.eks. ved nylig oppdatert eller tømt cache).
try {
const netResponse = await fetch(request);
if (cache && netResponse && (netResponse.ok || netResponse.type === 'opaque')) {
try {
await cache.put(request.url, netResponse.clone());
} catch {
// Ignorer kvote-/lagringsfeil
}
}
return netResponse;
} catch {
return new Response('', { status: 504, statusText: 'Offline Mode (Strict Cache Only)' });
}
}
try {
const netResponse = await fetch(request);
if (cache && netResponse && (netResponse.ok || netResponse.type === 'opaque')) {
try {
await cache.put(request.url, netResponse.clone());
} catch {
// Ignorer kvote-/lagringsfeil
}
}
return netResponse;
} catch (err) {
try {
const cached =
cache &&
((await cache.match(request)) ||
(await cache.match(request, { ignoreSearch: true })) ||
(await cache.match(request.url)));
if (cached) return cached;
} catch {
// Ignorer
}
throw err;
}
}

self.addEventListener('fetch', (event) => {
const { request } = event;

// /api/-kall (også POST) må sjekkes FØR GET-filteret, ellers slipper de forbi
// offline-sperren.
if (isApiRequest(request)) {
event.respondWith(handleApiFetch(request));
return;
}

if (request.method !== 'GET') return;

if (isMapTileRequest(request.url)) {
event.respondWith(handleMapTileFetch(request));
return;
}

if (isAppShellRequest(request)) {
event.respondWith(handleAppShellFetch(request));
return;
}

if (isExternalAssetRequest(request)) {
event.respondWith(handleExternalAssetFetch(request));
}
});
