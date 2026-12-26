import { loadActivities, loggInnMedLagretLegitimasjon } from './api.js?v=v1.83.0';
import { activityOptionName, activityDisplayName, artsnavnFraAo } from './storage.js?v=v1.83.0';
import { t } from './i18n.js?v=v1.83.0';
import { initCoObserverPicker } from './coobserver-picker.js';

function medobsAntall(n) {
  return t(n === 1 ? 'sendt.medobs_en' : 'sendt.medobs_antall', { n });
}

// Ett handlingsvindu for et sted/dag eller sletting av ett eget funn.
// Utvalget fryses ved åpning, og kall sendes sekvensielt uten automatisk retry.
export function initSendtHandlinger({ hentTokens, onEndring, onFjernet, erOpptatt, merknad = () => '' }) {
  const dialog = document.createElement('dialog');
  dialog.className = 'gruppe-modal';
  dialog.tabIndex = -1;
  dialog.setAttribute('aria-labelledby', 'gm-tittel');
  dialog.innerHTML = `
    <div class="modal-topp"><h2 id="gm-tittel"></h2>
      <button type="button" class="lukk" id="gm-lukk" aria-label="${t('common.close')}">✕</button></div>
    <p id="gm-utvalg" class="modal-funn"></p>
    <p id="gm-omfang" class="seksjon-info"></p>
    <div id="gm-valg" class="em-rad">
      <label for="gm-handling">${t('gruppe.hva')}</label>
      <select id="gm-handling">
        <option value="aktivitet">${t('gruppe.valg.aktivitet')}</option>
        <option value="tid">${t('gruppe.valg.tid')}</option>
        <option value="medobs">${t('gruppe.valg.medobs')}</option>
        <option value="fjern">${t('sendt.remove_me')}</option>
        <option value="slett">${t('gruppe.valg.slett')}</option>
      </select>
    </div>
    <div id="gm-aktivitet-felt" class="em-rad">
      <label for="gm-aktivitet">${t('gruppe.ny_aktivitet')}</label><select id="gm-aktivitet"></select>
    </div>
    <div id="gm-tid-felt" class="em-rad-par" hidden>
      <div class="em-rad"><label for="gm-fra">${t('gruppe.fra')}</label><input id="gm-fra" type="time" required></div>
      <div class="em-rad"><label for="gm-til">${t('gruppe.til')}</label><input id="gm-til" type="time" required></div>
    </div>
    <div id="gm-medobs-felt" hidden>
      <div class="em-rad">
        <label for="gm-medobs-modus">${t('gruppe.hvordan')}</label>
        <select id="gm-medobs-modus">
          <option value="add">${t('gruppe.modus.add')}</option>
          <option value="remove">${t('gruppe.modus.remove')}</option>
          <option value="replace">${t('gruppe.modus.replace')}</option>
        </select>
      </div>
      <p id="gm-medobs-info" class="seksjon-info"></p>
      <div id="gm-medobs-liste" class="gruppe-medobs-liste"></div>
      <div class="em-rad">
        <label for="gm-medobs-sok">${t('sendt.em.medobs_sok')}</label>
        <div class="gruppe-medobs-sok">
          <input id="gm-medobs-sok" type="text" placeholder="${t('sendt.em.medobs_hint')}" autocomplete="off">
          <button id="gm-medobs-legg-til" type="button" class="btn-liten">${t('common.add')}</button>
        </div>
      </div>
    </div>
    <p id="gm-gjelder" class="seksjon-info"></p>
    <p id="gm-advarsel" class="gruppe-advarsel" hidden></p>
    <p id="gm-status" class="modal-status" role="status" aria-live="polite"></p>
    <ol id="gm-resultater" class="gruppe-resultater"></ol>
    <div class="modal-bunn">
      <button type="button" class="btn-liten" id="gm-avbryt">${t('common.cancel')}</button>
      <button type="button" class="btn-liten primar" id="gm-utfor">${t('gruppe.utfor')}</button>
    </div>`;
  document.body.append(dialog);
  const el = (id) => dialog.querySelector(`#gm-${id}`);
  let utvalg = [];
  let gruppe = null;
  let opptatt = false;
  let ferdig = false;
  let retur = null;
  let aktivitetLasting = null;
  let harAktiviteter = false;
  let visningsnr = 0;
  let medobsKlar = false;
  let medobsHenter = false;
  const uavklarte = new Set();
  const medobsVelger = initCoObserverPicker({
    container: el('medobs-liste'), newNameInput: el('medobs-sok'), addBtn: el('medobs-legg-til'),
  }, tegnValg);

  function maal() {
    return utvalg.filter((f) => el('handling').value === 'fjern'
      ? f.canRemoveSelf === true : f.isReporter === true);
  }

  function tegnValg() {
    const handling = el('handling').value;
    const antall = maal().length;
    el('aktivitet-felt').hidden = handling !== 'aktivitet';
    el('tid-felt').hidden = handling !== 'tid';
    el('medobs-felt').hidden = handling !== 'medobs';
    el('advarsel').hidden = !['fjern', 'slett'].includes(handling);
    el('advarsel').textContent = handling === 'slett'
      ? t('gruppe.advarsel.slett', { n: antall })
      : t('gruppe.advarsel.fjern', { n: antall });
    el('utfor').textContent = t(`gruppe.knapp.${handling}`, { n: antall });
    if (handling === 'medobs') {
      const valgte = medobsVelger.getSelected().length;
      const modus = el('medobs-modus').value;
      const personer = medobsAntall(valgte);
      el('medobs-info').textContent = `${t(`gruppe.medobs.info.${modus}`)} ${t('gruppe.medobs.du_beholdes')}`;
      el('utfor').textContent = t(`gruppe.medobs.knapp.${modus === 'replace' && !valgte ? 'tom' : modus}`, { personer, n: antall });
    }
    // Medobs-knappen skal ikke bare virke deaktivert — den skal være borte
    // helt til AO har bekreftet medobservatørvalgene, slik at ingen kan
    // trykke gjennom en masseendring som aldri ble kontrollert (testnavnet
    // «uten automatisk masseendring» beskriver nettopp dette).
    el('utfor').hidden = handling === 'medobs' && !medobsKlar;
    el('utfor').disabled = ferdig || opptatt || antall === 0
      || (handling === 'aktivitet' && !harAktiviteter)
      || (handling === 'medobs' && el('medobs-modus').value !== 'replace'
        && medobsVelger.getSelected().length === 0);
    el('utfor').classList.toggle('farlig', handling === 'slett');
    el('gjelder').textContent = handling === 'fjern'
      ? t('gruppe.gjelder.med', { n: antall })
      : t('gruppe.gjelder.egne', { n: antall }) + (handling !== 'slett' && merknad() ? ` ${merknad()}` : '');
  }

  function laas(verdi) {
    opptatt = verdi;
    dialog.setAttribute('aria-busy', String(verdi));
    for (const felt of dialog.querySelectorAll('button, select, input')) felt.disabled = verdi;
    if (verdi) dialog.focus();
    if (!verdi) tegnValg();
  }

  function lukk() {
    if (opptatt) return;
    dialog.close();
    if (retur?.isConnected) {
      const meny = retur.closest('details');
      (meny && !meny.open ? meny.querySelector('summary') : retur).focus();
    } else {
      const sted = [...document.querySelectorAll('[data-sted-handlinger]')]
        .find((knapp) => knapp.dataset.stedHandlinger === retur?.dataset.stedHandlinger);
      (sted || document.getElementById('ao-oppdater'))?.focus();
    }
  }

  async function aapne(funn, info, utloeser, enkelt = false) {
    if (opptatt || erOpptatt()) return;
    const nr = ++visningsnr;
    utvalg = funn.map((f) => ({ ...f }));
    gruppe = info.expectedGroup || null;
    ferdig = false;
    medobsKlar = false;
    medobsHenter = false;
    retur = utloeser;
    el('tittel').textContent = enkelt ? t('gruppe.slett_art', { art: artsnavnFraAo(utvalg[0].taxonName) }) : info.tittel;
    const egne = utvalg.filter((f) => f.isReporter === true).length;
    const med = utvalg.filter((f) => f.canRemoveSelf === true).length;
    // AO3 kan ikke fjerne en medobservatør, men rollen er kjent likevel.
    const medPaa = merknad() ? utvalg.length - egne : med;
    const ukjent = utvalg.length - egne - medPaa;
    el('utvalg').textContent = t('gruppe.utvalg', { n: utvalg.length, egne, med: medPaa })
      + (ukjent ? ` · ${t('gruppe.utvalg.ukjent', { n: ukjent })}` : '');
    el('omfang').textContent = enkelt ? `${info.tittel} · ${utvalg[0].quantity} ${artsnavnFraAo(utvalg[0].taxonName)}`
      : t('gruppe.omfang') + (info.avkortet ? ` ${t('gruppe.omfang.avkortet')}` : '');
    el('valg').hidden = enkelt;
    el('handling').value = enkelt ? 'slett' : (egne ? 'aktivitet' : 'fjern');
    for (const opt of el('handling').options) opt.disabled = opt.value === 'fjern' ? med === 0 : egne === 0;
    el('status').textContent = '';
    el('status').className = 'modal-status';
    el('resultater').replaceChildren();
    medobsVelger.setSelected([]);
    el('medobs-sok').value = '';
    el('medobs-modus').value = 'add';
    el('fra').value = '';
    el('til').value = '';
    el('avbryt').textContent = t('common.cancel');
    laas(false);
    if (!dialog.open) dialog.showModal();
    if (!enkelt) el('handling').focus();
    else el('avbryt').focus();
    if (!aktivitetLasting) aktivitetLasting = loadActivities().catch(() => null);
    const aktiviteter = await aktivitetLasting;
    if (nr !== visningsnr || !dialog.open) return;
    if (Array.isArray(aktiviteter) && aktiviteter.length) {
      el('aktivitet').replaceChildren();
      for (const a of aktiviteter) {
        const option = document.createElement('option');
        option.value = a.value;
        option.dataset.aoLabel = a.label;
        option.textContent = activityDisplayName(a.label);
        el('aktivitet').append(option);
      }
      harAktiviteter = true;
    } else {
      aktivitetLasting = null;
      el('status').textContent = t('gruppe.feil.aktiviteter');
    }
    if (!opptatt) tegnValg();
  }

  async function lastMedobs() {
    if (medobsKlar || medobsHenter) return;
    const f = maal()[0];
    if (!f) return;
    const nr = visningsnr;
    medobsHenter = true;
    el('status').textContent = t('gruppe.kontrollerer');
    async function hent() {
      return fetch('/api/ao-coobserver-setup', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...hentTokens(), sightingId: f.sightingId, ...(gruppe ? { expectedGroup: gruppe } : {}) }),
      }).then((r) => r.json());
    }
    let svar;
    try {
      svar = await hent();
      if (svar.needsLogin && await loggInnMedLagretLegitimasjon('needs-login')) svar = await hent();
    } catch { svar = { ok: false }; }
    if (nr !== visningsnr || !dialog.open) return;
    medobsHenter = false;
    medobsKlar = svar.ok === true;
    el('status').textContent = medobsKlar ? '' : svar.error || t('gruppe.feil.medobs');
    tegnValg();
  }

  el('medobs-modus').addEventListener('change', tegnValg);
  el('handling').addEventListener('change', () => {
    tegnValg();
    if (el('handling').value === 'medobs') lastMedobs();
  });
  el('lukk').addEventListener('click', lukk);
  el('avbryt').addEventListener('click', lukk);
  dialog.addEventListener('cancel', (e) => { e.preventDefault(); lukk(); });
  dialog.addEventListener('keydown', (e) => {
    if (opptatt && e.key === 'Tab') { e.preventDefault(); dialog.focus(); }
  });
  window.addEventListener('beforeunload', (e) => { if (opptatt) { e.preventDefault(); e.returnValue = ''; } });

  el('utfor').addEventListener('click', async () => {
    if (opptatt || ferdig) return;
    const handling = el('handling').value;
    const funn = maal();
    if (!funn.length) return;
    if (funn.some((f) => uavklarte.has(String(f.sightingId)))) {
      el('status').textContent = t('gruppe.feil.uavklart');
      return;
    }
    let endringer = {};
    if (handling === 'tid') {
      const fra = el('fra').value;
      const til = el('til').value;
      if (!/^\d{2}:\d{2}$/.test(fra) || !/^\d{2}:\d{2}$/.test(til) || til < fra) {
        el('status').textContent = t('gruppe.feil.tid');
        el('fra').focus();
        return;
      }
      endringer = { time_from: fra, time_to: til };
    } else if (handling === 'medobs') {
      if (!medobsKlar) return;
      if (el('medobs-sok').value.trim()) {
        el('status').textContent = t('gruppe.feil.velg_treff');
        el('medobs-sok').focus();
        return;
      }
      const valgte = medobsVelger.getSelected();
      if (valgte.some((person) => typeof person !== 'object' || !person.alias?.trim())) {
        el('status').textContent = t('gruppe.feil.alias');
        return;
      }
      const modus = el('medobs-modus').value;
      endringer = { coobservers: { mode: modus, aliases: valgte.map((person) => person.alias.trim()) } };
      const liste = valgte.length ? valgte.map((person) => `${person.name} (${person.alias})`).join('\n')
        : t('gruppe.sporsmal.ingen');
      const sporsmal = t(`gruppe.sporsmal.${modus}`, { n: funn.length });
      if (!confirm(`${sporsmal}\n${el('tittel').textContent}\n\n${liste}\n\n${t('gruppe.medobs.du_beholdes')}`)) return;
    } else if (handling === 'aktivitet') {
      if (!harAktiviteter) return;
      endringer = { activity_id: el('aktivitet').value,
        activity_navn: activityOptionName(el('aktivitet').selectedOptions[0]) };
    }
    if (['fjern', 'slett'].includes(handling)
        && !confirm(`${el('utfor').textContent}?\n${el('tittel').textContent}\n${el('omfang').textContent}\n\n${el('advarsel').textContent}`)) return;
    const tokens = { ...hentTokens() };
    laas(true);
    let bekreftede = 0;
    let stoppet = false;
    for (const [i, f] of funn.entries()) {
      el('status').textContent = t('gruppe.behandler', { i: i + 1, n: funn.length, art: artsnavnFraAo(f.taxonName) });
      el('status').className = 'modal-status jobber';
      let svar;
      try {
        const path = handling === 'slett' ? '/api/ao-delete-sighting'
          : handling === 'fjern' ? '/api/ao-remove-me' : '/api/ao-sighting-save';
        svar = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...tokens, sightingId: f.sightingId,
            ...(gruppe ? { expectedGroup: gruppe } : {}),
            ...(['aktivitet', 'tid', 'medobs'].includes(handling) ? { endringer } : {}) }),
        }).then((r) => r.json());
      } catch {
        svar = { ok: false, uncertain: true, error: t('gruppe.feil.kontakt') };
      }
      const bekreftet = svar.ok === true && (['slett', 'fjern'].includes(handling)
        ? svar.verified === true : svar.bekreftet === true);
      const rad = document.createElement('li');
      if (bekreftet) {
        bekreftede++;
        rad.textContent = `✓ ${f.quantity} ${artsnavnFraAo(f.taxonName)}: ${t('gruppe.bekreftet')}`;
        if (['fjern', 'slett'].includes(handling)) onFjernet(f.sightingId);
        else onEndring(f.sightingId, endringer, svar.ao);
      } else {
        stoppet = true;
        if (svar.uncertain || svar.ok === true) uavklarte.add(String(f.sightingId));
        rad.textContent = `⚠ ${f.quantity} ${artsnavnFraAo(f.taxonName)}: ${svar.error
          || (svar.avvik || []).join('; ') || t('gruppe.feil.ubekreftet')}`;
      }
      el('resultater').append(rad);
      if (stoppet) break;
    }
    ferdig = true;
    laas(false);
    el('handling').disabled = true;
    el('status').className = 'modal-status';
    el('status').textContent = stoppet
      ? t('gruppe.stoppet', { ok: bekreftede, n: funn.length })
      : t('gruppe.ferdig', { ok: bekreftede, n: funn.length });
    el('avbryt').textContent = t('common.done');
    el('avbryt').focus();
  });

  return {
    aapneGruppe: (funn, info, knapp) => aapne(funn, info, knapp),
    slettFunn: (funn, info, knapp) => aapne([funn], info, knapp, true),
    erOpptatt: () => opptatt,
  };
}
