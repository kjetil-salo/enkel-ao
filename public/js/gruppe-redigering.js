/**
 * «Rediger gruppe» (✏️ i gruppeoverskriften i ③): ny lokalitet, aktivitet og
 * fra/til-tid for alle observasjonene i ett besøk på én gang.
 *
 * Modulen eier ikke appState. main.js åpner modalen (fra `obs:rediger-gruppe`
 * eller etter et kartvalg) og gir den det den trenger: lagring, posisjon til
 * lokalitetssøket, kartknappen og hva som skal skje med aktiv plass etterpå.
 *
 * Selve endringen (`anvendGruppeEndring`) er skilt fra DOM-en, slik at
 * reglene kan testes uten modal:
 * - Allerede sendte observasjoner (`sentTs`) endres ikke. En lokal endring når
 *   aldri Artsobservasjoner, og lista ville ellers vist noe annet enn det som er
 *   publisert. Sendte funn rettes under «Tidligere sendt».
 * - Klokkeslettet settes på hver observasjons EGEN dato, og valideres mot «nå»
 *   per observasjon — en gruppe kan spenne over flere datoer.
 * - Feiler lagringen (full kvote), rulles endringen tilbake i minnet, så lista
 *   på skjermen ikke viser noe som ikke er lagret.
 */

import { activityDisplayName, activityBokmalName } from './storage.js?v=v1.76.11';
import { loadActivities } from './api.js?v=v1.76.11';
import { initAutocomplete } from './autocomplete.js?v=v1.76.11';
import { t } from './i18n.js?v=v1.76.11';
import { toLocalISOString } from './utils.js';
import { createVisitId, getObservationVisitKey, getVisitTimeSpan } from './visits.js';

const VENTENDE_KARTVALG_NOKKEL = 'pendingGroupEdit_v1';

// Opprydding for modalen som står åpen, så en ny åpning ikke etterlater
// autocomplete-lytteren på document.
let lukkAapen = null;

const klokke = (iso) => {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

/** Observasjonene i besøket, delt i de som kan endres her og de som er sendt. */
export function finnGruppe(observations, visitKey) {
  const alle = (observations || []).filter((o) => getObservationVisitKey(o) === visitKey);
  return {
    alle,
    redigerbare: alle.filter((o) => !o.sentTs),
    sendte: alle.filter((o) => o.sentTs),
  };
}

/**
 * Forhåndsutfylt fra/til i modalen: tidsspennet til observasjonene som faktisk
 * kan endres, samme regnestykke som gruppeoverskrifta og ↩ bruker.
 * @returns {{fra: string, til: string}} «HH:MM», tom streng når det mangler
 */
export function standardTider(redigerbare, visitKey) {
  const span = getVisitTimeSpan(redigerbare, visitKey);
  if (!span) return { fra: '', til: '' };
  return { fra: klokke(span.fra), til: span.til ? klokke(span.til) : '' };
}

function medKlokkeslett(baseIso, hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  const base = baseIso ? new Date(baseIso) : new Date();
  const d = isNaN(base.getTime()) ? new Date() : base;
  d.setHours(h, m, 0, 0);
  return d;
}

/**
 * Valider og utfør en gruppeendring på observasjonene i `visitKey`.
 *
 * @param {Array} observations - hele lista; observasjonene muteres på plass
 * @param {string} visitKey
 * @param {object} valg
 * @param {{navn: string, id: (string|number|null)}|null} valg.sted - null = uendret
 * @param {string} valg.aktivitet - tom = uendret
 * @param {{fra: string, til: string}|null} valg.tid - null = uendret; tom `til` = ingen til-tid
 * @param {Date} [naa]
 * @returns {{feil: ({felt: string, kode: string}|null), endret: number, hoppetOver: number,
 *   nyVisitKey: string, angre: Function}}
 */
export function anvendGruppeEndring(observations, visitKey, valg, naa = new Date()) {
  const { redigerbare, sendte } = finnGruppe(observations, visitKey);
  const resultat = { feil: null, endret: 0, hoppetOver: sendte.length, nyVisitKey: visitKey, angre: () => {} };

  // Regn ut og valider tidene for hver obs FØR noe skrives. Gruppa kan spenne
  // over flere datoer, og da sier første obs ingenting om de andre: en obs med
  // dagens dato kan få et tidspunkt frem i tid som AO underkjenner.
  let nyeTider = null;
  if (valg.tid) {
    const { fra, til } = valg.tid;
    if (!fra) return { ...resultat, feil: { felt: 'fra', kode: 'fra_mangler' } };
    if (til && til < fra) return { ...resultat, feil: { felt: 'til', kode: 'til_for_fra' } };
    nyeTider = redigerbare.map((obs) => ({
      fra: medKlokkeslett(obs.timestamp, fra),
      til: til ? medKlokkeslett(obs.timestamp, til) : null,
    }));
    if (nyeTider.some((n) => n.fra > naa)) return { ...resultat, feil: { felt: 'fra', kode: 'fra_frem' } };
    if (nyeTider.some((n) => n.til && n.til > naa)) return { ...resultat, feil: { felt: 'til', kode: 'til_frem' } };
  }

  const kopier = redigerbare.map((obs) => ({ ...obs }));
  resultat.angre = () => {
    redigerbare.forEach((obs, i) => {
      Object.keys(obs).forEach((k) => { delete obs[k]; });
      Object.assign(obs, kopier[i]);
    });
  };

  // Eget besøk når lokaliteten endres og
  // - sendte obser blir stående på den gamle: ellers ville ett besøk hatt to
  //   lokaliteter, og overskrifta bare vist den ene;
  // - gruppa er fra før besøk fantes (ingen visitId): nøkkelen er da selve
  //   lokaliteten, og gruppa ville flytt sammen med en annen eldre gruppe der.
  const nyttBesok = valg.sted && redigerbare.length > 0
    && (sendte.length > 0 || !redigerbare[0].visitId)
    ? createVisitId(valg.sted.navn, valg.sted.id, naa)
    : null;

  redigerbare.forEach((obs, i) => {
    if (valg.sted) {
      obs.placeName = valg.sted.navn;
      obs.placeId = valg.sted.id ?? null;
      // AOs sjeldenhetsvurdering gjaldt den gamle lokaliteten (som i edit-modal.js)
      delete obs.rarityWarning;
      if (nyttBesok) obs.visitId = nyttBesok;
    }
    if (valg.aktivitet) obs.activity = activityBokmalName(valg.aktivitet);
    if (nyeTider) {
      obs.timestamp = toLocalISOString(nyeTider[i].fra);
      if (nyeTider[i].til) obs.tilKlokkeslett = toLocalISOString(nyeTider[i].til);
      else delete obs.tilKlokkeslett;
    }
  });

  resultat.endret = redigerbare.length;
  if (redigerbare.length) resultat.nyVisitKey = getObservationVisitKey(redigerbare[0]);
  return resultat;
}

/**
 * Kartknappen forlater siden. Utkastet huskes i sessionStorage til map.html
 * sender brukeren tilbake med et valg. Leses og fjernes ALLTID ved neste
 * innlasting av index (`hentOgFjernVentendeKartvalg`), også når kartet ble
 * forlatt uten valg — ellers ville et senere, vanlig kartvalg blitt kapret.
 */
export function lagreVentendeKartvalg(utkast) {
  try {
    sessionStorage.setItem(VENTENDE_KARTVALG_NOKKEL, JSON.stringify(utkast));
  } catch {
    // sessionStorage utilgjengelig — kartvalget blir da et vanlig plassvalg
  }
}

export function hentOgFjernVentendeKartvalg() {
  try {
    const raw = sessionStorage.getItem(VENTENDE_KARTVALG_NOKKEL);
    sessionStorage.removeItem(VENTENDE_KARTVALG_NOKKEL);
    const utkast = raw ? JSON.parse(raw) : null;
    return utkast && typeof utkast.visitKey === 'string' ? utkast : null;
  } catch {
    return null;
  }
}

const FEILMELDING = {
  fra_mangler: () => t('observations.group_edit.from_missing'),
  til_for_fra: () => t('observations.group_edit.to_before_from'),
  fra_frem: (tid) => t('observations.group_edit.from_in_future', { tid: tid.fra }),
  til_frem: (tid) => t('observations.group_edit.to_in_future', { tid: tid.til }),
};

/**
 * Åpne «Rediger gruppe» for besøket `visitKey`.
 *
 * @param {object} opts
 * @param {Array} opts.observations - hele lista (muteres ved lagring)
 * @param {string} opts.visitKey
 * @param {() => boolean} opts.lagre - lagrer lista, svarer om det lyktes
 * @param {(res: {gammelVisitKey: string, nyVisitKey: string, sted: object|null}) => void} opts.etterLagring
 * @param {() => object|null} [opts.hentPosisjon] - til avstandssortering i lokalitetssøket
 * @param {(utkast: object) => void} [opts.velgFraKart] - 🗺️; uten den vises ikke knappen
 * @param {{sted?: object, aktivitet?: string, fra?: string, til?: string}} [opts.utkast]
 *   forhåndsutfylling, typisk etter et kartvalg
 * @param {(msg: string, opts?: object) => void} opts.varsle
 * @param {() => boolean} [opts.sendingPagar] - sant mens en AO-sending pågår
 */
export function apneGruppeRedigering({
  observations, visitKey, lagre, etterLagring, hentPosisjon = null,
  velgFraKart = null, utkast = null, varsle, sendingPagar = () => false,
}) {
  if (lukkAapen) lukkAapen();
  document.getElementById('group-edit-modal')?.remove();

  const { alle, redigerbare, sendte } = finnGruppe(observations, visitKey);
  if (!alle.length) return;
  const standard = standardTider(redigerbare, visitKey);
  const gruppeNavn = (alle[0].placeName || '').trim() || t('observations.group_edit.no_place');

  const overlay = document.createElement('div');
  overlay.id = 'group-edit-modal';
  overlay.className = 'group-edit-overlay';
  overlay.innerHTML = `
    <div class="group-edit-card" role="dialog" aria-modal="true" aria-labelledby="group-edit-heading">
      <h3 id="group-edit-heading" class="group-edit-heading"></h3>
      <p class="group-edit-sub" data-ge="undertittel"></p>
      <p class="group-edit-note" data-ge="sendt" hidden></p>
      <div class="group-edit-field">
        <label for="group-edit-place" class="group-edit-label" data-ge="sted-etikett"></label>
        <div class="group-edit-place-row">
          <div class="group-edit-place-wrap">
            <input type="text" id="group-edit-place" class="group-edit-input" autocomplete="off" />
          </div>
          <button type="button" id="group-edit-map-btn" class="group-edit-icon-btn">🗺️</button>
        </div>
      </div>
      <div class="group-edit-field">
        <label for="group-edit-activity" class="group-edit-label" data-ge="aktivitet-etikett"></label>
        <select id="group-edit-activity" class="group-edit-input">
          <option value="" data-ge="aktivitet-uendret"></option>
        </select>
      </div>
      <div class="group-edit-field">
        <span class="group-edit-label" data-ge="tid-etikett"></span>
        <div class="group-edit-time-row">
          <div>
            <label for="group-edit-fra" class="group-edit-time-label" data-ge="fra-etikett"></label>
            <input type="time" id="group-edit-fra" class="group-edit-input" />
          </div>
          <div>
            <label for="group-edit-til" class="group-edit-time-label" data-ge="til-etikett"></label>
            <input type="time" id="group-edit-til" class="group-edit-input" />
          </div>
        </div>
      </div>
      <div class="group-edit-actions">
        <button type="button" id="group-edit-cancel" class="group-edit-cancel"></button>
        <button type="button" id="group-edit-save" class="group-edit-save" disabled></button>
      </div>
    </div>`;

  const ge = (navn) => overlay.querySelector(`[data-ge="${navn}"]`);
  const obsOrd = alle.length === 1 ? t('observations.word_singular') : t('observations.word_plural');
  overlay.querySelector('#group-edit-heading').textContent = t('observations.group_edit.heading');
  ge('undertittel').textContent = `${gruppeNavn} — ${alle.length} ${obsOrd}`;
  ge('sted-etikett').textContent = t('observations.group_edit.place_label');
  ge('aktivitet-etikett').textContent = t('observations.group_edit.activity_label');
  ge('aktivitet-uendret').textContent = t('observations.group_edit.activity_unchanged');
  ge('tid-etikett').textContent = t('observations.group_edit.time_label');
  ge('fra-etikett').textContent = t('observations.group_edit.from');
  ge('til-etikett').textContent = t('observations.group_edit.to');

  const placeInput = overlay.querySelector('#group-edit-place');
  const mapBtn = overlay.querySelector('#group-edit-map-btn');
  const activitySelect = overlay.querySelector('#group-edit-activity');
  const fraInput = overlay.querySelector('#group-edit-fra');
  const tilInput = overlay.querySelector('#group-edit-til');
  const cancelBtn = overlay.querySelector('#group-edit-cancel');
  const saveBtn = overlay.querySelector('#group-edit-save');

  placeInput.placeholder = t('observations.group_edit.place_placeholder');
  mapBtn.title = t('observations.group_edit.map_title');
  mapBtn.setAttribute('aria-label', t('observations.group_edit.map_title'));
  cancelBtn.textContent = t('common.cancel');
  saveBtn.textContent = t('observations.group_edit.save');
  if (!velgFraKart) mapBtn.hidden = true;

  if (sendte.length) {
    const note = ge('sendt');
    note.hidden = false;
    note.textContent = redigerbare.length
      ? t('observations.group_edit.sent_partly', { sendt: sendte.length, total: alle.length })
      : t('observations.group_edit.sent_all');
  }

  // ID følger bare et valg fra lista eller kartet; fritekst er et navn uten ID.
  let valgtStedId = null;
  if (utkast && utkast.sted && utkast.sted.navn) {
    placeInput.value = utkast.sted.navn;
    valgtStedId = utkast.sted.id ?? null;
  }
  fraInput.value = utkast && typeof utkast.fra === 'string' ? utkast.fra : standard.fra;
  tilInput.value = utkast && typeof utkast.til === 'string' ? utkast.til : standard.til;

  const tidEndret = () => fraInput.value !== standard.fra || tilInput.value !== standard.til;

  function oppdaterLagreKnapp() {
    const harEndring = placeInput.value.trim() !== '' || activitySelect.value !== '' || tidEndret();
    saveBtn.disabled = !redigerbare.length || !harEndring;
  }

  if (!redigerbare.length) {
    [placeInput, mapBtn, activitySelect, fraInput, tilInput].forEach((el) => { el.disabled = true; });
  }

  document.body.appendChild(overlay);

  const lukkAutocomplete = initAutocomplete(
    placeInput,
    (navn, id) => {
      valgtStedId = id ?? null;
      oppdaterLagreKnapp();
    },
    () => (hentPosisjon ? hentPosisjon() : null),
  );

  placeInput.addEventListener('input', () => {
    valgtStedId = null;
    oppdaterLagreKnapp();
  });
  activitySelect.addEventListener('change', oppdaterLagreKnapp);
  [fraInput, tilInput].forEach((el) => {
    el.addEventListener('input', () => {
      el.classList.remove('is-invalid');
      oppdaterLagreKnapp();
    });
  });

  loadActivities().then((activities) => {
    (activities || []).forEach((a) => {
      const opt = document.createElement('option');
      opt.value = a.label;
      opt.textContent = activityDisplayName(a.label);
      activitySelect.appendChild(opt);
    });
    if (utkast && utkast.aktivitet) activitySelect.value = utkast.aktivitet;
    oppdaterLagreKnapp();
  }).catch(() => {});

  function lukk() {
    if (lukkAutocomplete) lukkAutocomplete();
    overlay.remove();
    if (lukkAapen === lukk) lukkAapen = null;
  }
  lukkAapen = lukk;

  function hentStedValg() {
    const navn = placeInput.value.trim();
    return navn ? { navn, id: valgtStedId } : null;
  }

  mapBtn.addEventListener('click', () => {
    velgFraKart({
      visitKey,
      aktivitet: activitySelect.value,
      fra: fraInput.value,
      til: tilInput.value,
    });
  });

  overlay.addEventListener('click', (e) => { if (e.target === overlay) lukk(); });
  cancelBtn.addEventListener('click', lukk);

  saveBtn.addEventListener('click', () => {
    // Obsene som sendes nå, stemples med sentTs etterpå. Endres de imens, viser
    // lista noe annet enn det AO fikk.
    if (sendingPagar()) {
      varsle(t('observations.group_edit.sending_in_progress'), { raw: true, borderColor: '#f59e0b', duration: 3500 });
      return;
    }
    const tid = tidEndret() ? { fra: fraInput.value, til: tilInput.value } : null;
    const sted = hentStedValg();
    const res = anvendGruppeEndring(observations, visitKey, {
      sted,
      aktivitet: activitySelect.value,
      tid,
    });

    if (res.feil) {
      const felt = res.feil.felt === 'til' ? tilInput : fraInput;
      felt.classList.add('is-invalid');
      felt.focus();
      varsle(FEILMELDING[res.feil.kode](tid || {}), { raw: true, borderColor: '#ef4444', duration: 3500 });
      return;
    }

    if (!lagre()) {
      res.angre();
      varsle(t('observations.group_edit.save_failed'), { raw: true, borderColor: '#ef4444', duration: 4000 });
      return;
    }

    lukk();
    etterLagring({ gammelVisitKey: visitKey, nyVisitKey: res.nyVisitKey, sted });
    const ord = res.endret === 1 ? t('observations.word_singular') : t('observations.word_plural');
    const melding = t('observations.group_edit.saved', { count: res.endret, ord })
      + (res.hoppetOver ? t('observations.group_edit.saved_sent_suffix', { count: res.hoppetOver }) : '');
    varsle(melding, res.hoppetOver ? { raw: true, borderColor: '#f59e0b', duration: 3500 } : { raw: true });
  });

  oppdaterLagreKnapp();
}
