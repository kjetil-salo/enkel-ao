/**
 * Fullskjermkart for pattedyrsiden. Samme mønster som fuglekartet (map.html), men lite og
 * uavhengig av map.js:
 * - lokalitetene for kartutsnittet hentes fra AO når man panorerer (via siden, se
 *   `hentLokaliteter`). AO svarer med det rapportkartet viser for pattedyr, altså egne
 *   lokaliteter og andres offentlige for andre artsgrupper, men ikke allmenne fuglelokaliteter
 * - navn vises på kartet når man er zoomet inn nok til at de ikke dekker alt
 * - trykk på en lokalitet åpner en boble med «Velg denne», slik at et bomtrykk ikke velger
 * - «+» setter en nål (på GPS-posisjonen hvis den finnes) som kan dras eller flyttes med et
 *   trykk, og et panel nederst tar navn og nøyaktighet
 *
 * Leaflet lastes som global `L` fra pattedyr.html. Ingen offline-fliser.
 */

const FLISER_TOPO = 'https://cache.kartverket.no/v1/wmts/1.0.0/topo/default/webmercator/{z}/{y}/{x}.png';
const FLISER_GRAA = 'https://cache.kartverket.no/v1/wmts/1.0.0/topograatone/default/webmercator/{z}/{y}/{x}.png';
const MIN_ZOOM_HENTING = 12;   // utenfor dette blir utsnittet for stort å be AO om
const MIN_ZOOM_NAVN = 14;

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

/** Slå sammen AO-svaret med egne lokaliteter fra cachen; AO vinner ved samme id. */
export function slåSammen(aoSites, egne) {
  const ider = new Set(aoSites.map(s => String(s.id)));
  return [...aoSites, ...egne.filter(s => !ider.has(String(s.id)))];
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function avstandTekst(m) {
  if (m == null) return '';
  return m < 1000 ? `${Math.round(m)} m unna` : `${(m / 1000).toFixed(1)} km unna`;
}

/**
 * @param {object} valg
 * @param {(bbox) => Promise<{sites: Array, feil?: string}>} valg.hentLokaliteter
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
  let hentTimer = null;
  let hentNr = 0;
  let sisteSites = [];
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
    lag = L.layerGroup().addTo(kart);
    kart.on('moveend', planleggHenting);
    kart.on('zoomend', () => tegn(sisteSites));
    kart.on('click', e => { if (pinModus) settNål(e.latlng.lat, e.latlng.lng); });
    return true;
  }

  function tegn(sites) {
    if (!kart) return;
    const L = window.L;
    lag.clearLayers();
    const visNavn = kart.getZoom() >= MIN_ZOOM_NAVN;
    const pos = valg.posisjon();
    for (const s of sites) {
      if (s.lat == null || s.lon == null) continue;
      const egen = Boolean(s.isPrivate || s.egen);
      const valgt = String(s.id) === String(valgtId);
      const farge = valgt ? '#f59e0b' : egen ? '#eab308' : '#16a34a';
      const åpne = ev => {
        L.DomEvent.stopPropagation(ev);
        if (pinModus) return;
        const avstand = pos ? avstandTekst(kart.distance([pos.lat, pos.lon], [s.lat, s.lon])) : '';
        const innhold = document.createElement('div');
        innhold.innerHTML = `<strong>${egen ? '★ ' : ''}${esc(s.name)}</strong>
          <div style="font-size:0.8rem;opacity:0.8;">${egen ? 'Din private lokalitet' : 'Offentlig lokalitet'}${avstand ? ` · ${avstand}` : ''}</div>
          <button type="button" class="pd-popup-velg">Velg denne</button>`;
        innhold.querySelector('button').addEventListener('click', () => { lukk(); valg.vedValgt(s); });
        L.popup({ offset: [0, -6] }).setLatLng([s.lat, s.lon]).setContent(innhold).openOn(kart);
      };
      // Usynlig treffområde (~44 px) rundt prikken, så det går an å treffe med hanske
      L.circleMarker([s.lat, s.lon], { radius: 22, stroke: false, fillOpacity: 0 }).on('click', åpne).addTo(lag);
      const prikk = L.circleMarker([s.lat, s.lon], {
        radius: valgt ? 10 : 8, weight: 2, color: '#fff', fillColor: farge, fillOpacity: 0.95,
      }).on('click', åpne).addTo(lag);
      if (visNavn) {
        prikk.bindTooltip(`${egen ? '★ ' : ''}${esc(s.name)}`, {
          permanent: true, direction: 'right', offset: [10, 0], className: 'pd-navn',
        });
      }
    }
  }

  function planleggHenting() {
    clearTimeout(hentTimer);
    hentTimer = setTimeout(hent, 500);
  }

  async function hent() {
    if (!kart) return;
    const nr = ++hentNr;
    const b = kart.getBounds();
    const egne = valg.egne().filter(s => s.lat != null && b.contains([s.lat, s.lon])).map(s => ({ ...s, egen: true }));
    if (kart.getZoom() < MIN_ZOOM_HENTING) {
      sisteSites = egne;
      tegn(sisteSites);
      status('Zoom inn for å se alle lokaliteter du kan bruke. Viser bare dine egne.');
      return;
    }
    status('Henter lokaliteter fra Artsobservasjoner …');
    const svar = await valg.hentLokaliteter({
      north: b.getNorth(), south: b.getSouth(), east: b.getEast(), west: b.getWest(),
    });
    if (nr !== hentNr) return;
    sisteSites = slåSammen(svar.sites || [], egne);
    tegn(sisteSites);
    if (svar.feil) status(svar.feil);
    else if (!sisteSites.length) status('Ingen lokaliteter her. Trykk + for å lage en ny.');
    else status(`${sisteSites.length} lokaliteter. Trykk på en for å velge den.`);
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
    planleggHenting();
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
