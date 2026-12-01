/**
 * Fullskjermkart for pattedyrsiden. Samme mønster som fuglekartet (map.html), men lite og
 * uavhengig av map.js:
 * - viser bare brukerens egne lokaliteter. Pattedyr rapporteres på egne lokaliteter; allmenne
 *   lokaliteter i AO gjelder bare fugl (AOs ordliste). Lista hentes på nytt av siden hver
 *   gang den åpnes, så kartet viser det som faktisk ligger på kontoen
 * - navn vises på kartet når man er zoomet inn nok til at de ikke dekker alt
 * - trykk på en lokalitet åpner en boble med «Velg denne», slik at et bomtrykk ikke velger
 * - «+» setter en nål (på GPS-posisjonen hvis den finnes) som kan dras eller flyttes med et
 *   trykk, og et panel nederst tar navn og nøyaktighet
 *
 * Leaflet lastes som global `L` fra pattedyr.html. Ingen offline-fliser.
 */

const FLISER_TOPO = 'https://cache.kartverket.no/v1/wmts/1.0.0/topo/default/webmercator/{z}/{y}/{x}.png';
const FLISER_GRAA = 'https://cache.kartverket.no/v1/wmts/1.0.0/topograatone/default/webmercator/{z}/{y}/{x}.png';
const MIN_ZOOM_NAVN = 14;
const MIN_ZOOM_FORMER = 12;   // polygonene hentes bare for et rimelig lite utsnitt

/**
 * Lokalitetene innen 100 km fra medianpunktet. Noen få lokaliteter langt unna (en tur
 * nordpå, Svalbard) ville ellers zoomet kartet ut til hele landet.
 */
export function kjerneområde(sites) {
  const median = vals => { const v = [...vals].sort((a, b) => a - b); return v[Math.floor(v.length / 2)]; };
  const lat = median(sites.map(s => s.lat));
  const lon = median(sites.map(s => s.lon));
  const naer = sites.filter(s => {
    const dLat = (s.lat - lat) * 111;
    const dLon = (s.lon - lon) * 111 * Math.cos(lat * Math.PI / 180);
    return Math.hypot(dLat, dLon) <= 100;
  });
  return naer.length ? naer : sites;
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function avstandTekst(m) {
  if (m == null) return '';
  return m < 1000 ? `${Math.round(m)} m unna` : `${(m / 1000).toFixed(1)} km unna`;
}

/**
 * Formen en lokalitet skal tegnes med: polygon hvis AO har det, ellers radius
 * (nøyaktigheten), ellers ingen. Samme prioritet som fuglekartet (renderSites i map.js).
 * @returns {{polygon: Array<[number, number]>}|{radius: number}|null}
 */
export function formFor(site, hentet) {
  if (hentet?.polygon?.length >= 3) return { polygon: hentet.polygon };
  const raw = site.raw;
  if (raw?.isPolygon && Array.isArray(raw.polygonCoordinates) && raw.polygonCoordinates.length >= 3) {
    return { polygon: raw.polygonCoordinates.map(p => [p[1], p[0]]) };
  }
  const r = Number(hentet?.radius ?? site.acc ?? raw?.accuracy);
  return r > 0 ? { radius: r } : null;
}

/**
 * @param {object} valg
 * @param {(bbox, ider) => Promise<object>} [valg.hentFormer]  {id: {polygon, radius}}
 * @param {() => Array} valg.egne  brukerens egne lokaliteter fra cachen
 * @param {() => ({lat, lon, acc}|null)} valg.posisjon
 * @param {(navn, lat, lon, noyaktighet) => Promise<{site?: object, feil?: string}>} valg.opprett
 * @param {(site) => void} valg.vedValgt
 * @param {() => void} [valg.oppdaterPosisjon]
 */
export function lagKartvisning(valg) {
  const $ = id => document.getElementById(id);
  const boks = $('pd-kartvisning');
  let kart = null;
  let lag = null;
  let megMarkor = null;
  let nål = null;
  let nøyaktighetSirkel = null;
  let pinModus = false;
  let sisteSites = [];
  let formLag = null;
  const former = new Map();   // id → {polygon, radius} fra AO, også tomme svar (hentes ikke igjen)
  let formNr = 0;
  let valgtId = null;
  let forrigeFokus = null;

  const status = tekst => { $('pd-kv-status').textContent = tekst || ''; };

  function lag_kart() {
    const L = window.L;
    if (!L) return false;
    kart = L.map('pd-kart', { zoomControl: true });
    const topo = L.tileLayer(FLISER_TOPO, { maxZoom: 18, attribution: '© Kartverket' }).addTo(kart);
    const graa = L.tileLayer(FLISER_GRAA, { maxZoom: 18, attribution: '© Kartverket' });
    L.control.layers({ 'Topografisk': topo, 'Gråtone': graa }, null, { position: 'bottomleft' }).addTo(kart);
    formLag = L.layerGroup().addTo(kart);   // under prikkene
    lag = L.layerGroup().addTo(kart);
    kart.on('moveend', oppdater);
    kart.on('zoomend', () => tegn(sisteSites));
    kart.on('click', e => { if (pinModus) settNål(e.latlng.lat, e.latlng.lng); });
    return true;
  }

  function tegn(sites) {
    if (!kart) return;
    const L = window.L;
    lag.clearLayers();
    formLag.clearLayers();
    const visNavn = kart.getZoom() >= MIN_ZOOM_NAVN;
    const pos = valg.posisjon();
    for (const s of sites) {
      if (s.lat == null || s.lon == null) continue;
      const valgt = String(s.id) === String(valgtId);
      const farge = valgt ? '#f59e0b' : '#2563eb';
      const åpne = ev => {
        L.DomEvent.stopPropagation(ev);
        if (pinModus) return;
        const avstand = pos ? avstandTekst(kart.distance([pos.lat, pos.lon], [s.lat, s.lon])) : '';
        const innhold = document.createElement('div');
        innhold.innerHTML = `<strong>${esc(s.name)}</strong>
          ${avstand ? `<div style="font-size:0.8rem;opacity:0.8;">${avstand}</div>` : ''}
          <button type="button" class="pd-popup-velg">Velg denne</button>`;
        innhold.querySelector('button').addEventListener('click', () => { lukk(); valg.vedValgt(s); });
        L.popup({ offset: [0, -6] }).setLatLng([s.lat, s.lon]).setContent(innhold).openOn(kart);
      };
      const form = formFor(s, former.get(String(s.id)));
      const stil = { color: farge, weight: 2, opacity: 0.85, fillColor: farge, fillOpacity: 0.12 };
      if (form?.polygon) L.polygon(form.polygon, stil).on('click', åpne).addTo(formLag);
      else if (form?.radius) L.circle([s.lat, s.lon], { ...stil, radius: form.radius, dashArray: '5 5' }).on('click', åpne).addTo(formLag);
      // Usynlig treffområde (~44 px) rundt prikken, så det går an å treffe med hanske
      L.circleMarker([s.lat, s.lon], { radius: 22, stroke: false, fillOpacity: 0 }).on('click', åpne).addTo(lag);
      const prikk = L.circleMarker([s.lat, s.lon], {
        radius: valgt ? 10 : 8, weight: 2, color: '#fff', fillColor: farge, fillOpacity: 0.95,
      }).on('click', åpne).addTo(lag);
      if (visNavn) {
        prikk.bindTooltip(esc(s.name), {
          permanent: true, direction: 'right', offset: [10, 0], className: 'pd-navn',
        });
      }
    }
  }

  function oppdater() {
    if (!kart) return;
    sisteSites = valg.egne();
    tegn(sisteSites);
    const b = kart.getBounds();
    const her = sisteSites.filter(s => s.lat != null && b.contains([s.lat, s.lon])).length;
    hentFormer();
    if (!sisteSites.length) status('Du har ingen egne lokaliteter ennå. Trykk + for å lage en.');
    else if (!her) status('Ingen av lokalitetene dine her. Trykk + for å lage en ny.');
    else status(`${her} av lokalitetene dine her. Trykk på en for å velge den.`);
  }

  /** Polygonene finnes ikke i lista over egne lokaliteter; hent dem for utsnittet. */
  async function hentFormer() {
    if (!valg.hentFormer || !kart || kart.getZoom() < MIN_ZOOM_FORMER) return;
    const b = kart.getBounds();
    const sites = sisteSites
      .filter(s => s.lat != null && b.contains([s.lat, s.lon]) && !former.has(String(s.id)))
      .slice(0, 200);
    if (!sites.length) return;
    const mangler = sites.map(s => String(s.id));
    const nr = ++formNr;
    // Stramt rundt lokalitetene, ikke hele utsnittet: AO3 avviser for store utsnitt
    const margin = 0.003;
    const svar = await valg.hentFormer({
      north: Math.max(...sites.map(s => s.lat)) + margin, south: Math.min(...sites.map(s => s.lat)) - margin,
      east: Math.max(...sites.map(s => s.lon)) + margin, west: Math.min(...sites.map(s => s.lon)) - margin,
    }, mangler);
    if (!svar) return;  // feil: prøv igjen ved neste panorering
    for (const id of mangler) former.set(id, svar[id] || {});
    if (nr === formNr) tegn(sisteSites);
  }

  // ---------- Ny lokalitet ----------

  function settNål(lat, lon) {
    const L = window.L;
    if (nål) nål.setLatLng([lat, lon]);
    else {
      nål = L.marker([lat, lon], { draggable: true, title: 'Ny lokalitet', autoPan: true }).addTo(kart);
      nål.on('drag', () => tegnSirkel());
    }
    $('pd-kv-hint').hidden = true;
    tegnSirkel();
  }

  function tegnSirkel() {
    if (!nål) return;
    const r = Number($('pd-ny-lok-noyaktighet').value) || 50;
    if (nøyaktighetSirkel) nøyaktighetSirkel.setLatLng(nål.getLatLng()).setRadius(r);
    else nøyaktighetSirkel = window.L.circle(nål.getLatLng(), { radius: r, color: '#ef4444', weight: 1, fillOpacity: 0.12, interactive: false }).addTo(kart);
  }

  function startPinModus() {
    pinModus = true;
    kart.closePopup();
    $('pd-kv-ny').hidden = true;
    $('pd-kv-panel').hidden = false;
    $('pd-ny-lok-info').textContent = '';
    const pos = valg.posisjon();
    // Står man der dyret var, er nålen allerede på rett sted
    if (pos && kart.getBounds().contains([pos.lat, pos.lon])) {
      settNål(pos.lat, pos.lon);
      $('pd-ny-lok-noyaktighet').value = pos.acc && pos.acc > 60 ? '100' : '50';
      tegnSirkel();
    } else {
      $('pd-kv-hint').hidden = false;
    }
    kart.getContainer().style.cursor = 'crosshair';
    $('pd-ny-lok-navn').focus({ preventScroll: true });
  }

  function stoppPinModus() {
    pinModus = false;
    $('pd-kv-ny').hidden = false;
    $('pd-kv-panel').hidden = true;
    $('pd-kv-hint').hidden = true;
    if (nål) { kart.removeLayer(nål); nål = null; }
    if (nøyaktighetSirkel) { kart.removeLayer(nøyaktighetSirkel); nøyaktighetSirkel = null; }
    kart.getContainer().style.cursor = '';
  }

  async function opprett() {
    const navnFelt = $('pd-ny-lok-navn');
    const info = $('pd-ny-lok-info');
    const navn = navnFelt.value.trim();
    info.classList.add('pd-feil');
    if (!navn) { info.textContent = 'Gi lokaliteten et navn.'; navnFelt.focus(); return; }
    if (!nål) { info.textContent = 'Trykk i kartet der lokaliteten skal ligge.'; return; }
    const knapp = $('pd-ny-lok-knapp');
    knapp.disabled = true;
    info.classList.remove('pd-feil');
    info.textContent = 'Oppretter lokaliteten på Artsobservasjoner …';
    try {
      const { lat, lng } = nål.getLatLng();
      const svar = await valg.opprett(navn, lat, lng, Number($('pd-ny-lok-noyaktighet').value) || 50);
      if (!svar.site) {
        info.classList.add('pd-feil');
        info.textContent = svar.feil || 'Kunne ikke opprette lokaliteten.';
        return;
      }
      navnFelt.value = '';
      stoppPinModus();
      lukk();
      valg.vedValgt(svar.site);
    } finally {
      knapp.disabled = false;
    }
  }

  // ---------- Åpne og lukke ----------

  function åpne(valgt) {
    forrigeFokus = document.activeElement;
    valgtId = valgt?.id ?? null;
    boks.hidden = false;
    document.body.style.overflow = 'hidden';
    // Tilbake-knappen på Android skal lukke kartet, ikke forlate siden
    history.pushState({ pattedyrKart: true }, '');
    if (!kart && !lag_kart()) {
      status('Kartet kunne ikke lastes, trolig på grunn av dårlig nett. Lukk og velg i lista.');
      return;
    }
    kart.invalidateSize();
    const pos = valg.posisjon();
    const egne = valg.egne().filter(s => s.lat != null);
    if (valgt && valgt.lat != null) kart.setView([valgt.lat, valgt.lon], 15);
    else if (pos) kart.setView([pos.lat, pos.lon], 15);
    else if (egne.length) kart.fitBounds(kjerneområde(egne).map(s => [s.lat, s.lon]), { padding: [30, 30], maxZoom: 15 });
    else kart.setView([64.5, 11], 5);
    visMeg(pos);
    oppdater();
    $('pd-kv-lukk').focus({ preventScroll: true });
  }

  function lukk({ fraHistorikk = false } = {}) {
    if (boks.hidden) return;
    if (pinModus) stoppPinModus();
    kart?.closePopup();
    boks.hidden = true;
    document.body.style.overflow = '';
    if (!fraHistorikk && history.state?.pattedyrKart) history.back();
    forrigeFokus?.focus?.({ preventScroll: true });
  }

  function visMeg(pos) {
    if (!kart || !pos) return;
    const L = window.L;
    if (megMarkor) megMarkor.setLatLng([pos.lat, pos.lon]);
    else {
      megMarkor = L.circleMarker([pos.lat, pos.lon], {
        radius: 7, color: '#fff', weight: 3, fillColor: '#2563eb', fillOpacity: 1, interactive: false,
      }).addTo(kart);
    }
  }

  $('pd-kv-lukk').addEventListener('click', () => lukk());
  $('pd-kv-ny').addEventListener('click', startPinModus);
  $('pd-ny-lok-avbryt').addEventListener('click', stoppPinModus);
  $('pd-ny-lok-knapp').addEventListener('click', opprett);
  $('pd-ny-lok-noyaktighet').addEventListener('change', tegnSirkel);
  $('pd-ny-lok-navn').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); opprett(); } });
  $('pd-kv-gps').addEventListener('click', () => {
    const pos = valg.posisjon();
    if (pos) { kart?.setView([pos.lat, pos.lon], Math.max(kart.getZoom(), 15)); visMeg(pos); }
    else { status('Fant ikke posisjonen din ennå. Sjekk at stedstjenester er på.'); valg.oppdaterPosisjon?.(); }
  });
  window.addEventListener('popstate', () => lukk({ fraHistorikk: true }));
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape' || boks.hidden) return;
    if (pinModus) stoppPinModus(); else lukk();
  });

  return { åpne, lukk, visMeg, erÅpen: () => !boks.hidden };
}
