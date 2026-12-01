/**
 * Kart for pattedyrsiden (MVP). Bevisst lite og uavhengig av map.js:
 * - viser brukerens egne private lokaliteter (de eneste pattedyr kan rapporteres på,
 *   se AOs ordliste: «Allmenne lokaliteter kan alle brukere benytte ved fuglerapportering»)
 * - trykk på en lokalitet velger den
 * - trykk i kartet setter punktet for en ny privat lokalitet
 *
 * Ingen offline-fliser, ingen AO-kall herfra, ingen felles lag med fuglekartet.
 * Leaflet lastes som global `L` fra pattedyr.html.
 */

const FLISER = 'https://cache.kartverket.no/v1/wmts/1.0.0/topo/default/webmercator/{z}/{y}/{x}.png';

export function lagKart(element, { vedVelgLokalitet, vedNyttPunkt, start = null }) {
  const L = window.L;
  if (!L) return null;
  const kart = L.map(element, { zoomControl: true }).setView([64.5, 11], 4);
  L.tileLayer(FLISER, { maxZoom: 18, attribution: '© Kartverket' }).addTo(kart);
  const lokaliteter = L.layerGroup().addTo(kart);
  let megMarkor = null;
  let nyttPunkt = null;
  let harZoomet = false;     // til GPS-posisjonen eller en valgt lokalitet
  let harTilpasset = false;  // til egne lokaliteter, én gang
  // Sist brukte lokalitet er et bedre utgangspunkt enn alle lokalitetene på en gang:
  // de kan ligge spredt over hele landet, og da blir kartet ubrukelig utzoomet.
  if (start) { kart.setView([start.lat, start.lon], 13); harTilpasset = true; }

  kart.on('click', e => {
    const { lat, lng } = e.latlng;
    if (nyttPunkt) nyttPunkt.setLatLng(e.latlng);
    else nyttPunkt = L.marker(e.latlng, { title: 'Ny lokalitet' }).addTo(kart);
    nyttPunkt.bindTooltip('Ny lokalitet her', { permanent: true, direction: 'top', offset: [-15, -12] }).openTooltip();
    vedNyttPunkt({ lat, lon: lng });
  });

  return {
    visLokaliteter(sites, valgtId) {
      lokaliteter.clearLayers();
      const medKoordinater = sites.filter(s => s.lat != null && s.lon != null);
      // Uten GPS (eller før den svarer): vis egne lokaliteter i stedet for hele Norge
      if (!harZoomet && !harTilpasset && medKoordinater.length) {
        harTilpasset = true;
        kart.fitBounds(medKoordinater.map(s => [s.lat, s.lon]), { padding: [30, 30], maxZoom: 14 });
      }
      for (const s of medKoordinater) {
        const valgt = String(s.id) === String(valgtId);
        L.circleMarker([s.lat, s.lon], {
          radius: valgt ? 10 : 7, weight: 2, color: valgt ? '#f59e0b' : '#2563eb',
          fillColor: valgt ? '#fbbf24' : '#60a5fa', fillOpacity: 0.85,
        }).bindTooltip(s.name, { direction: 'top' })
          .on('click', ev => { L.DomEvent.stopPropagation(ev); vedVelgLokalitet(s); })
          .addTo(lokaliteter);
      }
    },
    visMeg(pos) {
      if (!pos) return;
      const ll = [pos.lat, pos.lon];
      if (megMarkor) megMarkor.setLatLng(ll);
      else megMarkor = L.circleMarker(ll, { radius: 6, color: '#fff', weight: 2, fillColor: '#16a34a', fillOpacity: 1 })
        .bindTooltip('Du er her').addTo(kart);
      if (!harZoomet) { kart.setView(ll, 14); harZoomet = true; }
    },
    sentrer(lat, lon) {
      kart.setView([lat, lon], Math.max(kart.getZoom(), 14));
      harZoomet = true;
    },
    fjernNyttPunkt() {
      if (nyttPunkt) { kart.removeLayer(nyttPunkt); nyttPunkt = null; }
    },
    oppdaterStorrelse() { kart.invalidateSize(); },
  };
}
