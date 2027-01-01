/**
 * Eksport-modul for CSV-eksport, kopiering og sletting av observasjoner
 */

import { aoInnlogging, erAo3Modus, erValgtAo3 } from './ao-modus.js';
import { toCsv } from './observations.js';
import { flashButton, showToast } from './ui.js';
import { appendSentBatch, loadAoDirectAutoClear, loadBekreftSending, artsnavnFraAo } from './storage.js';
import { t, getLocale } from './i18n.js';
import { enhetsId } from './utils.js';
import { isOfflineMode } from './offline-db.js';
import { hentAktivFellestur } from './fellestur-client.js';
import { aktivInnhentetListe } from './arbeidsliste-lokal.js';
import { kontoKontekst, sammeKontoKontekst } from './arbeidsliste-sesjon.js';

let senderTilAo = false;
const UAVKLARTE_AO_FUNN = 'ao_uavklarte_funn_v1';
let uavklarteFunnUtenLagring = null;

function aoFunnNøkkel(funn) {
  return JSON.stringify([funn.species?.taxonName, funn.placeId || funn.placeName, funn.timestamp]);
}

function lesUavklarteFunn() {
  if (uavklarteFunnUtenLagring) return uavklarteFunnUtenLagring;
  try {
    return new Set(JSON.parse(localStorage.getItem(UAVKLARTE_AO_FUNN) || '[]'));
  } catch {
    return new Set();
  }
}

function oppdaterUavklarteFunn(funn, uavklart) {
  const nøkler = lesUavklarteFunn();
  for (const observasjon of funn) {
    const nøkkel = aoFunnNøkkel(observasjon);
    if (uavklart) nøkler.add(nøkkel);
    else nøkler.delete(nøkkel);
  }
  try {
    localStorage.setItem(UAVKLARTE_AO_FUNN, JSON.stringify([...nøkler]));
    uavklarteFunnUtenLagring = null;
  } catch {
    uavklarteFunnUtenLagring = nøkler;
  }
}

export function aoSendingPagar() {
  return senderTilAo;
}

function _statusColor(type) {
  const light = document.body.classList.contains('theme-light');
  const colors = {
    info:    light ? '#2563eb' : '#93c5fd',
    success: light ? '#16a34a' : '#86efac',
    error:   light ? '#dc2626' : '#fca5a5',
  };
  return colors[type];
}

// Viser stegvis progresjon med animert linje under «Publiser til AO».
// Gir brukeren trygghet om at noe faktisk skjer under sending.
function _renderProgress(dom, step, totalSteps, text, pct = null) {
  dom.aoDirectStatus.style.display = 'block';
  dom.aoDirectStatus.style.cssText = `display:block;margin-top:8px;padding:10px;border-radius:8px;font-size:0.9rem;background:rgba(59,130,246,0.1);border:1px solid rgba(59,130,246,0.3);color:${_statusColor('info')};`;
  // pct === null → indeterminert animert linje; ellers determinat bredde
  const bar = pct == null
    ? '<div class="ao-progress-bar"></div>'
    : `<div class="ao-progress-bar ao-progress-bar-det" style="width:${Math.max(4, Math.min(100, pct))}%"></div>`;
  dom.aoDirectStatus.innerHTML = `
    <div class="ao-progress-head">
      <span class="ao-progress-step">${step}/${totalSteps}</span>
      <span>${text}</span>
    </div>
    <div class="ao-progress-track">${bar}</div>`;
}

// Hvor lenge et hentet kø-antall regnes som ferskt nok å vise. Køen endrer seg bare
// ved at brukeren selv gjør noe hos AO, så et par minutter er rikelig — og sparer et
// AO-kall per gang lista endres (renderObservations kaller inn hit ofte).
const _KO_CACHE_MS = 120000;
let _koCache = { ts: 0, count: null, ao3: false };
let _koHenter = null;

/**
 * Vis en nøytral opplysning over «Publiser til AO» hvis det ALLEREDE ligger funn til
 * gjennomgang («Kontroller funn») hos AO.
 *
 * Hensikten er at scoped publisering ikke skal være usynlig: ligger det noe der fra før,
 * publiserer appen kun din egen sending og lar resten stå — det bør man få vite FØR man
 * trykker send, ikke oppdage etterpå. Se docs/ao-publish-selective-capture.md.
 *
 * Rent opplysende og best-effort: feiler kallet, eller svarer AO «vet ikke» (null), vises
 * ingenting. En tom kø (0) er normaltilfellet og skal heller ikke si noe.
 */
export async function oppdaterAoKoHint(dom) {
  const hint = dom.aoKoHint || document.getElementById('ao-queue-hint');
  if (!hint) return;

  const ao3 = erAo3Modus();
  const vis = (count) => {
    if (!count) { hint.style.display = 'none'; return; }
    hint.style.display = 'block';
    hint.innerHTML = t('export.queue_hint', {
      count,
      url: ao3 ? 'https://mobil.artsobservasjoner.no/contribute/unpublished-sightings'
        : 'https://www.artsobservasjoner.no/ReviewSighting',
    });
  };

  // I streng Offline-modus skal det ikke gjøres bakgrunnskall mot nettverket.
  if (isOfflineMode()) return;

  // Fersk nok fra sist? Vis den uten å spørre AO på nytt.
  if (_koCache.ao3 === ao3 && Date.now() - _koCache.ts < _KO_CACHE_MS) { vis(_koCache.count); return; }
  // Et kall er allerede underveis — ikke start et parallelt.
  if (_koHenter) return;

  const innlogging = aoInnlogging();
  if (!innlogging) return;

  _koHenter = (async () => {
    try {
      const res = await fetch('/api/ao-queue-count', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(innlogging)
      });
      const data = await res.json();
      // null = «kunne ikke spørre AO», ikke «tom» — da cacher vi ingenting og viser ingenting.
      if (typeof data.count === 'number') {
        _koCache = { ts: Date.now(), count: data.count, ao3 };
        vis(data.count);
      }
    } catch (_) {
      // Stille: et hint som ikke kan hentes skal aldri stå i veien for å sende.
    } finally {
      _koHenter = null;
    }
  })();
}

export function handleExport(observations, dom) {
  const csv = toCsv(observations);
  if (!csv) return;

  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'fugleobservasjoner.csv';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
  flashButton(dom.exportBtn, t('export.lastet_ned'));
}

async function copyToClipboard(csv) {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    await navigator.clipboard.writeText(csv);
  } else {
    const ta = document.createElement('textarea');
    ta.value = csv;
    ta.style.position = 'fixed';
    ta.style.top = '-1000px';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    try {
      if (!document.execCommand('copy')) throw new Error(t('export.kopier_feilet'));
    } finally {
      document.body.removeChild(ta);
    }
  }
}

export async function handleCopy(observations, dom) {
  const csv = toCsv(observations);
  if (!csv) return;

  try {
    await copyToClipboard(csv);
    flashButton(dom.copyBtn, t('export.copied'));
  } catch (e) {
    console.warn('Kunne ikke kopiere CSV til utklippstavlen', e);
  }
}

export async function handleCopyAndOpen(observations, dom) {
  const csv = toCsv(observations);
  if (!csv) return;

  try {
    await copyToClipboard(csv);
    window.open('https://www.artsobservasjoner.no/ImportSighting', '_blank');
    flashButton(dom.copyOpenBtn, t('export.opened'));
    fetch('/api/log-export', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'copy_open', deviceId: enhetsId() }) }).catch(() => {});
  } catch (e) {
    console.warn('Kunne ikke kopiere CSV til utklippstavlen', e);
  }
}

function observasjonsord(count) {
  return t(count === 1 ? 'observations.word_singular' : 'observations.word_plural');
}

function feilVedAoSending(svar, standardmelding) {
  const feil = new Error(svar.error || standardmelding);
  feil.code = svar.code;
  return feil;
}

function visAo3Valg(dom, tekst, handling) {
  const status = dom.aoDirectStatus;
  status.style.cssText = `display:block;margin-top:8px;padding:10px;border-radius:8px;font-size:0.9rem;background:rgba(234,179,8,0.1);border:1px solid rgba(234,179,8,0.4);color:${_statusColor('error')};`;
  const melding = document.createElement('p');
  melding.setAttribute('role', 'status');
  melding.textContent = tekst;
  status.replaceChildren(melding, handling);
  return melding;
}

function visAo3Reserve(dom, utvalg, gyldig, ukjentMedobservator) {
  let tekst = t(erValgtAo3() ? 'export.ao3_manual' : 'export.ao3_manual_fallback') + ' ' + t('export.ao3_manual_check');
  if (utvalg.some((obs) => obs.photo || obs.interesting)) {
    tekst += ' ' + t('export.ao3_manual_images');
  }
  if (ukjentMedobservator) {
    tekst = t('export.ao3_unknown_coobserver', { name: ukjentMedobservator }) + ' ' + t('export.ao3_manual_check');
  }
  // Er AO 2 bare midlertidig nede, kan brukeren vente. Ingenting er sendt.
  if (!erValgtAo3()) tekst += ' ' + t('export.ao3_manual_wait');
  const kopier = document.createElement('button');
  kopier.type = 'button';
  kopier.className = 'btn btn-secondary-action';
  kopier.textContent = t('export.copy_ao3');
  const melding = visAo3Valg(dom, tekst, kopier);

  kopier.addEventListener('click', async () => {
    if (senderTilAo) return;
    if (!gyldig()) {
      melding.textContent = t('export.list_changed');
      return;
    }
    kopier.disabled = true;
    let fane;
    try {
      const kopiering = copyToClipboard(toCsv(utvalg, { ao3: true }));
      // Åpne fanen mens nettleseren fortsatt regner det som et brukerklikk.
      fane = window.open('about:blank', '_blank');
      if (fane) fane.opener = null;
      await kopiering;
      oppdaterUavklarteFunn(utvalg, true);
      fetch('/api/log-export', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'copy_ao3' }), keepalive: true,
      }).catch(() => {});
    } catch {
      fane?.close();
      melding.textContent = t('export.cannot_copy');
      kopier.disabled = false;
      return;
    }
    const adresse = 'https://mobil.artsobservasjoner.no/contribute/import';
    melding.textContent = t('export.copied_ao3');
    if (fane && !fane.closed) {
      fane.location.replace(adresse);
      kopier.disabled = false;
    } else {
      const åpne = document.createElement('a');
      åpne.href = adresse;
      åpne.target = '_blank';
      åpne.rel = 'noopener';
      åpne.className = kopier.className;
      åpne.textContent = t('export.open_ao3');
      kopier.replaceWith(åpne);
    }
  });
}

// AO underkjenner observasjoner med tidspunkt frem i tid («Angi et tidspunkt som ikke
// er passert») — de importeres, men publiseres aldri. Fang dem her, ikke i AOs
// gjennomgangskø. Observasjoner kan ha fått fremtidig tid via redigering (edit.html),
// feil dato ved etterregistrering, eller feilstilt klokke.
function _findFutureObservation(observations) {
  const now = new Date();
  return observations.find((o) => {
    const from = o.timestamp ? new Date(o.timestamp) : null;
    const to = o.tilKlokkeslett ? new Date(o.tilKlokkeslett) : null;
    return (from && !isNaN(from) && from > now) || (to && !isNaN(to) && to > now);
  });
}

// Lista tømmes ikke automatisk etter sending. Svarer brukeren nei på «tøm lista?» og
// registrerer nye funn senere, ville et nytt trykk sendt de gamle på nytt — og de blir
// liggende dobbelt i AO uten at noe sa fra. Dialogen er stille når alt er nytt.
function _visDublettAdvarsel(antallSendt, antallTotalt, sendtTs) {
  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    Object.assign(overlay.style, {
      position: 'fixed', inset: '0', zIndex: '1000', background: 'rgba(0,0,0,0.5)',
      display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '16px',
    });

    const box = document.createElement('div');
    Object.assign(box.style, {
      background: 'var(--card-bg, #1e293b)', borderRadius: '12px', padding: '20px',
      maxWidth: '380px', width: '100%', boxShadow: '0 8px 32px rgba(0,0,0,0.3)',
    });

    const nye = antallTotalt - antallSendt;
    const naar = sendtTs ? new Date(sendtTs) : null;
    const naarTekst = naar && !isNaN(naar)
      ? t(naar.toDateString() === new Date().toDateString() ? 'export.duplicate_today' : 'export.duplicate_before', {
        time: `${String(naar.getHours()).padStart(2, '0')}:${String(naar.getMinutes()).padStart(2, '0')}`,
      })
      : '';

    const knapp = 'padding:9px 14px;border-radius:8px;font-size:0.9em;cursor:pointer;width:100%;margin-top:8px;';
    box.innerHTML = `
      <h3 style="margin:0 0 10px 0;font-size:1.05em;">${t('export.duplicate_title')}</h3>
      <p style="margin:0 0 16px 0;font-size:0.9em;line-height:1.45;">
        ${t('export.duplicate_body', { sent: antallSendt, total: antallTotalt, time: naarTekst })}
      </p>
      <button id="dub-nye" style="${knapp}border:none;background:var(--accent,#3b82f6);color:#fff;font-weight:500;">
        ${t(nye === 1 ? 'export.duplicate_new_single' : 'export.duplicate_new_many', { count: nye })}
      </button>
      <button id="dub-alt" style="${knapp}border:1px solid var(--border,rgba(148,163,184,0.25));background:transparent;color:var(--text);">
        ${t('export.duplicate_all')}
      </button>
      <button id="dub-avbryt" style="${knapp}border:none;background:transparent;color:var(--muted);">
        ${t('common.cancel')}
      </button>`;

    overlay.appendChild(box);
    document.body.appendChild(overlay);

    const svar = (verdi) => { overlay.remove(); resolve(verdi); };
    box.querySelector('#dub-nye').addEventListener('click', () => svar('kun-nye'));
    box.querySelector('#dub-alt').addEventListener('click', () => svar('alt'));
    box.querySelector('#dub-avbryt').addEventListener('click', () => svar('avbryt'));
    overlay.addEventListener('click', (e) => { if (e.target === overlay) svar('avbryt'); });
  });
}

/**
 * Vis bekreftelsesdialog når brukeren forsøker å sende inn observasjoner til AO
 * mens streng Offline-modus er aktiv. Varsler om nettverksbruk og at mobildatakostnader kan påløpe.
 * @param {number} antall
 * @returns {Promise<boolean>} true hvis brukeren tillater nettverksbruk for innsendingen
 */
export function _visOfflineInnsendingBekreftelse(antall) {
  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.id = 'offline-send-confirm-modal';
    Object.assign(overlay.style, {
      position: 'fixed', inset: '0', zIndex: '1000', background: 'rgba(0,0,0,0.55)',
      display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '16px',
    });

    const box = document.createElement('div');
    Object.assign(box.style, {
      background: 'var(--card-bg, #1e293b)', borderRadius: '14px', padding: '20px',
      maxWidth: '390px', width: '100%', boxShadow: '0 8px 32px rgba(0,0,0,0.35)',
      border: '1px solid var(--border, rgba(148,163,184,0.25))',
    });

    const knapp = 'padding:10px 14px;border-radius:8px;font-size:0.92em;cursor:pointer;width:100%;margin-top:8px;';
    const obsTekst = `${antall} ${observasjonsord(antall)}`;
    box.innerHTML = `
      <h3 style="margin:0 0 10px 0;font-size:1.05em;">${t('export.offline_title')}</h3>
      <p style="margin:0 0 16px 0;font-size:0.9em;line-height:1.45;">
        ${t('export.offline_body', { observasjoner: obsTekst })}
      </p>
      <button type="button" id="offline-send-tillat" style="${knapp}border:none;background:var(--accent,#3b82f6);color:#fff;font-weight:600;">
        ${t('export.offline_allow')}
      </button>
      <button type="button" id="offline-send-avbryt" style="${knapp}border:1px solid var(--border,rgba(148,163,184,0.25));background:transparent;color:var(--muted);">
        ${t('common.cancel')}
      </button>`;

    overlay.appendChild(box);
    document.body.appendChild(overlay);

    const svar = (tillat) => {
      overlay.remove();
      resolve(tillat);
    };
    box.querySelector('#offline-send-tillat').addEventListener('click', () => svar(true));
    box.querySelector('#offline-send-avbryt').addEventListener('click', () => svar(false));
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) svar(false);
    });
  });
}

/**
 * Frivillig ekstra trinn før sending (Innstillinger), mot utilsiktede trykk på Send.
 * Avbryt har fokus, og alt annet enn «Bekreft» avbryter.
 * @param {Array} utvalg funnene som sendes
 * @returns {Promise<boolean>}
 */
export function _visSendBekreftelse(utvalg) {
  return new Promise((resolve) => {
    const arter = new Set(utvalg.map((o) => o.species?.taxonName)).size;
    const overlay = document.createElement('div');
    overlay.id = 'send-bekreft-modal';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-labelledby', 'send-bekreft-tittel');
    Object.assign(overlay.style, {
      position: 'fixed', inset: '0', zIndex: '10000', background: 'rgba(0,0,0,0.55)',
      display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '16px',
    });

    const box = document.createElement('div');
    Object.assign(box.style, {
      background: 'var(--card-bg, #1e293b)', borderRadius: '14px', padding: '20px',
      maxWidth: '390px', width: '100%', boxShadow: '0 8px 32px rgba(0,0,0,0.35)',
      border: '1px solid var(--border, rgba(148,163,184,0.25))',
    });

    const knapp = 'padding:12px 14px;border-radius:8px;font-size:1em;cursor:pointer;width:100%;margin-top:8px;';
    box.innerHTML = `
      <h3 id="send-bekreft-tittel" style="margin:0 0 10px 0;font-size:1.1em;">${t('export.send_confirm_title')}</h3>
      <p style="margin:0 0 16px 0;font-size:1em;line-height:1.45;">
        ${t(arter === 1 ? 'export.send_confirm_body_single' : 'export.send_confirm_body', {
          arter, observasjoner: `${utvalg.length} ${observasjonsord(utvalg.length)}`,
        })}
      </p>
      <button type="button" id="send-bekreft-ja" style="${knapp}border:none;background:var(--accent,#3b82f6);color:#fff;font-weight:600;">
        ${t('export.send_confirm_yes')}
      </button>
      <button type="button" id="send-bekreft-avbryt" style="${knapp}border:1px solid var(--border,rgba(148,163,184,0.25));background:transparent;color:var(--text);">
        ${t('common.cancel')}
      </button>`;

    overlay.appendChild(box);
    document.body.appendChild(overlay);

    const svar = (send) => {
      document.removeEventListener('keydown', vedTast);
      overlay.remove();
      resolve(send);
    };
    const vedTast = (e) => { if (e.key === 'Escape') svar(false); };
    document.addEventListener('keydown', vedTast);
    box.querySelector('#send-bekreft-ja').addEventListener('click', () => svar(true));
    box.querySelector('#send-bekreft-avbryt').addEventListener('click', () => svar(false));
    overlay.addEventListener('click', (e) => { if (e.target === overlay) svar(false); });
    box.querySelector('#send-bekreft-avbryt').focus();
  });
}

/**
 * Trygg parsing av SSE-hendelser fra rå tekst eller ufullstendig buffer.
 * Håndterer både standard «data: {...}\n\n», delvis overførte buffere og ren JSON.
 * @param {string} text
 * @returns {Array<object>}
 */
export function _parseSseEvents(text) {
  const events = [];
  if (!text || typeof text !== 'string') return events;

  // 1. Let etter vanlige data:-linjer
  const lines = text.split('\n');
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith('data:')) {
      const payload = trimmed.slice(5).trim();
      if (payload) {
        try {
          const parsed = JSON.parse(payload);
          if (parsed && typeof parsed === 'object') {
            events.push(parsed);
          }
        } catch (_) {}
      }
    }
  }

  // 2. Fallback: hvis ingen data:-linjer matchet (f.eks. ved rå JSON-respons eller kuttet format)
  if (!events.length) {
    try {
      const parsed = JSON.parse(text.trim());
      if (parsed && typeof parsed === 'object') {
        events.push(parsed);
      }
    } catch (_) {
      const matches = text.match(/\{[^{}]*"phase"\s*:\s*"[^"]+"[^{}]*\}/g);
      if (matches) {
        for (const m of matches) {
          try {
            const parsed = JSON.parse(m);
            if (parsed && typeof parsed === 'object') {
              events.push(parsed);
            }
          } catch (_) {}
        }
      }
    }
  }

  return events;
}

/** Noe ble ikke publisert: si hvilket funn, hvorfor, og hva brukeren skal gjøre. */
function visDelvisSending(dom, resultat, antallMerket) {
  const uklare = resultat.notPublished || [];
  const holdt = resultat.holdt || [];
  const ikkePublisert = (resultat.heldBack || 0) + uklare.length;
  const publisert = Math.max(0, (resultat.count || 0) - (resultat.heldBack || 0));
  const boks = dom.aoDirectStatus;
  boks.style.cssText = 'display:block;margin-top:8px;padding:12px;border-radius:8px;font-size:1rem;line-height:1.45;background:rgba(234,179,8,0.14);border:2px solid #eab308;color:inherit;';
  boks.setAttribute('role', 'alert');

  const linje = (tekst, stil = 'margin:6px 0 0') => {
    const p = document.createElement('p');
    p.style.cssText = stil;
    p.textContent = tekst;
    return p;
  };
  const punkter = document.createElement('ul');
  punkter.style.cssText = 'margin:6px 0 0;padding-left:20px;';
  const punkt = (tekst) => punkter.appendChild(document.createElement('li')).append(tekst);
  for (const h of holdt) {
    const navn = [artsnavnFraAo(h.art), h.tider?.[0]].filter(Boolean).join(' ');
    punkt(`${navn}: ${h.kode === 'ao' ? h.tekst : t(`export.partial_grunn_${h.kode}`)}`);
  }
  uklare.forEach((art) => punkt(`${artsnavnFraAo(art)}: ${t('export.partial_grunn_uklar')}`));

  const lenke = document.createElement('a');
  lenke.href = 'https://www.artsobservasjoner.no/ReviewSighting';
  lenke.target = '_blank';
  lenke.rel = 'noopener';
  lenke.className = 'btn btn-secondary-action';
  lenke.style.cssText = 'display:inline-block;margin-top:10px;text-decoration:none;';
  lenke.textContent = t('export.partial_open');

  const deler = [linje(t('export.partial_title', { count: ikkePublisert, ord: observasjonsord(ikkePublisert) }),
    'margin:0;font-weight:700;')];
  if (punkter.children.length) deler.push(punkter);
  if (publisert) {
    deler.push(linje(t(antallMerket === publisert ? 'export.partial_ok_marked' : 'export.partial_ok_unmarked',
      { count: publisert, ord: observasjonsord(publisert) })));
  }
  deler.push(linje(t('export.partial_action')), lenke);
  boks.replaceChildren(...deler);
  boks.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
}

export async function handleDirectSend(observations, dom, callbacks) {
  if (!observations.length || senderTilAo) return;

  const username = localStorage.getItem('ao_username');
  const password = localStorage.getItem('ao_password');
  if (!username || !password) return;

  const innhentet = aktivInnhentetListe();
  const sammeListe = () => !hentAktivFellestur() && aktivInnhentetListe()?.kopiId === innhentet?.kopiId;
  const konto = kontoKontekst();

  const future = _findFutureObservation(observations);
  if (future) {
    const navn = artsnavnFraAo(future.species && future.species.taxonName) || t('export.single_observation');
    dom.aoDirectStatus.style.cssText = `display:block;margin-top:8px;padding:10px;border-radius:8px;font-size:0.9rem;background:rgba(239,68,68,0.1);border:1px solid rgba(239,68,68,0.3);color:${_statusColor('error')};`;
    dom.aoDirectStatus.textContent = t('export.future', { name: navn });
    return;
  }

  if (innhentet) {
    const kopitid = new Date(innhentet.lagretTs * 1000).toLocaleString(getLocale());
    if (!confirm(t('export.confirm_imported', { time: kopitid }))) return;
  }

  // Allerede publiserte funn i lista → la brukeren velge før noe sendes
  let utvalg = [...observations];
  const alleredeSendt = observations.filter((o) => o.sentTs);
  if (alleredeSendt.length) {
    const valg = await _visDublettAdvarsel(alleredeSendt.length, observations.length,
                                           alleredeSendt[0].sentTs);
    if (valg === 'avbryt') return;
    if (valg === 'kun-nye') {
      utvalg = observations.filter((o) => !o.sentTs);
      if (!utvalg.length) return;
    }
  }

  const uavklarte = lesUavklarteFunn();
  if (utvalg.some((o) => uavklarte.has(aoFunnNøkkel(o)))
      && !confirm(t('export.uncertain_retry'))) return;

  const total = utvalg.length;

  // I streng Offline-modus spørres brukeren alltid før nettverket tas i bruk til innsending
  let allowOfflineBypass = false;
  if (isOfflineMode()) {
    const tillatNettverk = await _visOfflineInnsendingBekreftelse(total);
    if (!tillatNettverk) return;
    allowOfflineBypass = true;
  } else if (loadBekreftSending() && !await _visSendBekreftelse(utvalg)) {
    return;
  }

  dom.aoDirectBtn.disabled = true;
  _renderProgress(dom, 1, 3, t('export.signed_in_progress'));

  const extraHeaders = allowOfflineBypass ? { 'X-Allow-Offline-Network': '1' } : {};
  const listeVedStart = JSON.stringify(observations);
  let awaitingImportReceipt = false;
  let importKallStartet = false;
  let importAvvistFørInnsending = false;
  senderTilAo = true;

  // Tøm listen automatisk ved vellykket sending dersom innstillingen er aktivert
  const doClearList = (forventetListe) => {
    if (!sammeListe() || JSON.stringify(observations) !== forventetListe) return;
    try {
      if (callbacks.lesLagretListe && JSON.stringify(callbacks.lesLagretListe()) !== forventetListe) return;
    } catch {
      return;
    }
    observations.splice(0, observations.length);
    callbacks.doRenderObservations();
    callbacks.saveState();
    if (dom.aoDirectStatus) {
      dom.aoDirectStatus.style.display = 'none';
    }
  };

  const scheduleClearList = () => {
    const forventetListe = JSON.stringify(observations);
    const shouldAutoClear = Boolean(
      (dom.aoDirectAutoClear && dom.aoDirectAutoClear.checked) ||
      loadAoDirectAutoClear()
    );
    if (shouldAutoClear) {
      setTimeout(() => {
        doClearList(forventetListe);
      }, 800);
    } else {
      setTimeout(() => {
        try {
          if (confirm(t('export.confirm_clear'))) {
            doClearList(forventetListe);
          }
        } catch (_) {}
      }, 500);
    }
  };

  const merkSomSendt = (funn) => {
    oppdaterUavklarteFunn(funn, false);
    const sendtTidspunkt = new Date().toISOString();
    funn.forEach((o) => { o.sentTs = sendtTidspunkt; });
    appendSentBatch(funn.map((o) => {
      const { photo, _photoMarker, ...rest } = o;
      return photo ? { ...rest, hadPhoto: true } : rest;
    }));
    if (sammeListe() && observations.length) {
      callbacks.doRenderObservations();
      callbacks.saveState();
    }
  };

  const completeSuccessfulSend = (res) => {
    const count = (res && res.count) || total;
    dom.aoDirectStatus.style.cssText = `display:block;margin-top:8px;padding:10px;border-radius:8px;font-size:0.9rem;background:rgba(34,197,94,0.1);border:1px solid rgba(34,197,94,0.3);color:${_statusColor('success')};`;
    const mottaker = res?.via === 'ao3' ? 'AO3' : 'AO';
    let statusText = t('export.success', { count, ord: observasjonsord(count), service: mottaker });
    if (res && res.imagesFailed && res.imagesFailed.length) {
      statusText += ` ${t('export.photo_failed', { species: res.imagesFailed.join(', ') })}`;
    }
    if (res?.merkeUtelatt?.length) {
      statusText += ` ${t('export.ao3_merke_utelatt', { species: res.merkeUtelatt.join(', ') })}`;
    }
    dom.aoDirectStatus.textContent = statusText;
    dom.aoDirectBtn.disabled = false;
    fetch('/api/log-export', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'direct', deviceId: enhetsId() }) }).catch(() => {});

    const tomKandidat = sammeListe() && sammeKontoKontekst(konto) && JSON.stringify(observations) === listeVedStart;
    merkSomSendt(utvalg);
    if (tomKandidat && observations.length) scheduleClearList();
  };

  const reserveGyldig = () => sammeListe() && sammeKontoKontekst(konto) && localStorage.getItem('ao_password') === password
    && JSON.stringify(observations) === listeVedStart;

  const sendTilAo3 = async () => {
    if (senderTilAo) return;
    const sisteUavklarte = lesUavklarteFunn();
    if (!reserveGyldig() || utvalg.some((o) => {
      const nøkkel = aoFunnNøkkel(o);
      return sisteUavklarte.has(nøkkel) && !uavklarte.has(nøkkel);
    })) {
      dom.aoDirectStatus.textContent = t('export.list_changed');
      return;
    }
    senderTilAo = true;
    dom.aoDirectBtn.disabled = true;
    _renderProgress(dom, 2, 3, t('export.ao3_progress'));
    oppdaterUavklarteFunn(utvalg, true);
    let resultat;
    try {
      const svar = await fetch('/api/ao3-import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...extraHeaders },
        body: JSON.stringify({ username, password, observations: utvalg,
          // Serveren stopper før noe er sendt hvis lista tilhører en annen konto.
          ...(innhentet && { arbeidslisteEier: innhentet.eier }) }),
      });
      resultat = await svar.json();
      if (svar.status === 429) resultat = { code: 'ao3_kvote' };
    } catch {
      // En avbrutt forespørsel kan ha opprettet utkast eller publisert funn.
    } finally {
      senderTilAo = false;
      dom.aoDirectBtn.disabled = false;
    }
    if (resultat?.via === 'ao3' && resultat.published === true && resultat.count === total) {
      completeSuccessfulSend(resultat);
    } else if (resultat?.code === 'ao3_kvote') {
      oppdaterUavklarteFunn(utvalg.filter((o) => !uavklarte.has(aoFunnNøkkel(o))), false);
      dom.aoDirectStatus.textContent = t('export.ao3_rate_limit');
    } else if (resultat?.code === 'ao3_feil_eier') {
      oppdaterUavklarteFunn(utvalg.filter((o) => !uavklarte.has(aoFunnNøkkel(o))), false);
      dom.aoDirectStatus.textContent = t('export.ao3_wrong_owner');
    } else if (resultat?.code === 'ao3_manual') {
      oppdaterUavklarteFunn(utvalg.filter((o) => !uavklarte.has(aoFunnNøkkel(o))), false);
      if (reserveGyldig()) visAo3Reserve(dom, utvalg, reserveGyldig, resultat.ukjentMedobservator);
    } else {
      dom.aoDirectStatus.textContent = t('export.ao3_unconfirmed');
    }
  };

  const harUavklarte = () => utvalg.some((o) => uavklarte.has(aoFunnNøkkel(o)));
  // Funnene kan ligge i det andre systemet, så brukeren må velge AO3 selv (dublettfare).
  const visPubliserViaAo3 = (grunn) => {
    const fortsett = document.createElement('button');
    fortsett.type = 'button';
    fortsett.className = 'btn btn-primary-action';
    fortsett.textContent = t('export.ao3_publish');
    fortsett.addEventListener('click', sendTilAo3);
    visAo3Valg(dom, `${grunn} ${t('export.ao3_switch_prompt')}`, fortsett);
  };

  // AO3-modus (docs/ao2-ao3-modus.md): rett til AO3, uten AO2-innlogging først.
  if (erAo3Modus()) {
    senderTilAo = false;
    if (!username.includes('@')) {
      dom.aoDirectStatus.style.cssText = `display:block;margin-top:8px;padding:10px;border-radius:8px;font-size:0.9rem;background:rgba(239,68,68,0.1);border:1px solid rgba(239,68,68,0.3);color:${_statusColor('error')};`;
      dom.aoDirectStatus.textContent = `❌ ${t('ao_modus.ao3_requires_email')} ${t('export.nothing_sent')}`;
    } else if (!erValgtAo3() && harUavklarte()) {
      visPubliserViaAo3(t('export.ao2_unavailable'));
    } else {
      await sendTilAo3();
    }
    // sendTilAo3 kan returnere tidlig uten å slippe knappen (lista eller kontoen endret).
    if (!senderTilAo) dom.aoDirectBtn.disabled = false;
    return;
  }

  try {
    const loginResp = await fetch('/api/ao-login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...extraHeaders },
      body: JSON.stringify({
        username, password,
        ...(innhentet ? { arbeidslisteEier: innhentet.eier } : { allowAo3: username.includes('@') }),
      }),
    });
    const loginResult = await loginResp.json();
    if (!loginResp.ok || !loginResult.success) {
      throw feilVedAoSending(loginResult, t('export.innlogging_feilet'));
    }
    if (loginResult.via === 'ao3') {
      throw feilVedAoSending({ code: 'ao2_login_via_ao3' }, t('export.ao2_login_failed'));
    }
    if (!sammeListe() || !sammeKontoKontekst(konto)) {
      throw new Error(t('export.liste_endret'));
    }

    const tokens = JSON.parse(localStorage.getItem('ao_tokens') || '{}');
    tokens.loginToken = loginResult.loginToken;
    tokens.authCookie = loginResult.authCookie;
    tokens.userId = tokens.mapUserId || loginResult.userId;
    if (!innhentet) {
      localStorage.setItem('ao_tokens', JSON.stringify(tokens));
      // Fersk sesjon: en cache med private lokaliteter hentet under den forrige,
      // eventuelt døde, sesjonen skal ikke overleve (se api.js, 09.11.2026).
      localStorage.removeItem('ao_private_sites');
    }

    _renderProgress(dom, 2, 3, t('export.sending_progress', { count: total, ord: observasjonsord(total) }), 0);

    // Serveren fullfører sendingen selv om siden lukkes mens strømmen pågår.
    oppdaterUavklarteFunn(utvalg, true);
    importKallStartet = awaitingImportReceipt = true;
    const importResp = await fetch('/api/ao-import-stream', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...extraHeaders },
      body: JSON.stringify({
        observations: utvalg,
        loginToken: tokens.loginToken,
        authCookie: tokens.authCookie,
        areaId: localStorage.getItem('ao_area') ? JSON.parse(localStorage.getItem('ao_area')).id : '',
      }),
    });

    // Feil før strømmen starter (f.eks. 400-validering) kommer som vanlig JSON
    if (!importResp.ok) {
      let msg = t('export.import_failed');
      try {
        const j = await importResp.json();
        msg = j.error || msg;
      } catch (_) {
        try {
          const t = await importResp.text();
          if (t && t.trim()) msg = t.trim();
        } catch (__) { /* ignorer */ }
      }
      // En gatewayfeil fra appens proxy sier ikke om AO2 mottok importen.
      awaitingImportReceipt = importResp.status >= 500;
      importAvvistFørInnsending = importResp.status >= 400 && importResp.status < 500;
      throw new Error(msg);
    }

    let buffer = '';
    let importResult = null;

    // Et tomt svar bekrefter aldri at AO tok imot observasjonene.
    if (importResp.status === 204 || !importResp.body) {
      throw new Error(t('export.unconfirmed'));
    } else if (typeof importResp.body.getReader !== 'function') {
      // Fallback for miljøer der getReader ikke er tilgjengelig: les hele kroppen som tekst
      const fullText = await importResp.text();
      const events = _parseSseEvents(fullText);
      const doneEvt = [...events].reverse().find((e) => e.phase === 'done');
      if (doneEvt) {
        importResult = doneEvt;
      } else {
        const errorEvt = [...events].reverse().find((e) => e.phase === 'error');
        if (errorEvt) {
          awaitingImportReceipt = false;
          throw feilVedAoSending(errorEvt, t('export.import_failed'));
        }
        throw new Error(t('export.import_failed'));
      }
    } else {
      // Les SSE-strømmen og oppdater fremdrift i sanntid
      const reader = importResp.body.getReader();
      const decoder = new TextDecoder();
      let streamDone = false;

      while (!streamDone) {
        let readResult;
        try {
          readResult = await reader.read();
        } catch (streamErr) {
          // Firefox, Safari og visse proxyer/nettverkslag kaster feil
          // som "TypeError: Error in input stream" eller "The operation was aborted"
          // når socketen lukkes fra serversiden ved strømslutt.
          try {
            buffer += decoder.decode();
          } catch (_) {}

          const bufferedEvents = _parseSseEvents(buffer);
          const doneEvt = [...bufferedEvents].reverse().find((e) => e.phase === 'done');
          if (doneEvt) {
            importResult = doneEvt;
            streamDone = true;
            break;
          }

          const errorEvt = [...bufferedEvents].reverse().find((e) => e.phase === 'error');
          if (errorEvt) {
            awaitingImportReceipt = false;
            throw feilVedAoSending(errorEvt, t('export.import_failed'));
          }

          throw streamErr;
        }

        const { done, value } = readResult;
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        let sep;
        while ((sep = buffer.indexOf('\n\n')) >= 0) {
          const rawEvent = buffer.slice(0, sep);
          buffer = buffer.slice(sep + 2);
          const dataLine = rawEvent.split('\n').find((l) => l.startsWith('data:'));
          if (!dataLine) continue;
          let evt;
          try { evt = JSON.parse(dataLine.slice(5).trim()); } catch (_) { continue; }

          if (evt.phase === 'importing') {
            const totalt = evt.total || total;
            const behandlet = Math.max(0, totalt - (evt.remaining || 0));
            const pct = totalt ? Math.round((behandlet / totalt) * 100) : null;
            _renderProgress(dom, 2, 3, t('export.processing_progress', { done: behandlet, total: totalt }), pct);
          } else if (evt.phase === 'uploading-images') {
            const totalt = evt.total || 0;
            const d = evt.done || 0;
            const pct = totalt ? Math.round((d / totalt) * 100) : null;
            _renderProgress(dom, 2, 3, t('export.uploading_progress', { done: d, total: totalt }), pct);
          } else if (evt.phase === 'publishing') {
            const totalt = evt.total || total;
            _renderProgress(dom, 3, 3, t('export.publishing_progress', { count: totalt, ord: observasjonsord(totalt) }), null);
          } else if (evt.phase === 'done') {
            importResult = evt;
            streamDone = true;
            break;
          } else if (evt.phase === 'error') {
            awaitingImportReceipt = false;
            throw feilVedAoSending(evt, t('export.import_failed'));
          }
        }
      }

      if (streamDone) {
        try { await reader.cancel(); } catch (_) { /* ignorer */ }
      }
    }

    // Hvis strømmen ble brutt før siste \n\n ble nådd, sjekk om ferdig-event ligger i bufferen
    if (!importResult && buffer.trim()) {
      const bufferedEvents = _parseSseEvents(buffer);
      const doneEvt = [...bufferedEvents].reverse().find((e) => e.phase === 'done');
      if (doneEvt) {
        importResult = doneEvt;
      } else {
        const errorEvt = [...bufferedEvents].reverse().find((e) => e.phase === 'error');
        if (errorEvt) {
          awaitingImportReceipt = false;
          throw feilVedAoSending(errorEvt, t('export.import_failed'));
        }

      }
    }

    if (importResult && typeof importResult.success === 'boolean') {
      awaitingImportReceipt = false;
    }
    if (!importResult || importResult.success !== true) {
      throw new Error((importResult && importResult.error) || t('export.import_failed'));
    }

    if (importResult.refreshedAuthCookie && !innhentet) {
      const t = JSON.parse(localStorage.getItem('ao_tokens') || '{}');
      t.authCookie = importResult.refreshedAuthCookie;
      localStorage.setItem('ao_tokens', JSON.stringify(t));
    }

    const notPublished = importResult.notPublished || [];
    if (notPublished.length || importResult.heldBack) {
      // Bare funn serveren er sikker på, merkes som sendt. Resten beholder dublettvernet.
      const publiserte = (importResult.publisertNr || []).map((i) => utvalg[i]).filter(Boolean);
      if (publiserte.length) merkSomSendt(publiserte);
      visDelvisSending(dom, importResult, publiserte.length);
      dom.aoDirectBtn.disabled = false;
      return;
    }

    completeSuccessfulSend(importResult);
  } catch (error) {
    const innloggetViaAo3 = error.code === 'ao2_login_via_ao3';
    const kanBrukeReserve = innloggetViaAo3 || error.code === 'ao2_unavailable_before_import';
    if (importKallStartet && (kanBrukeReserve || importAvvistFørInnsending)) {
      oppdaterUavklarteFunn(utvalg.filter((o) => !uavklarte.has(aoFunnNøkkel(o))), false);
    }
    if (kanBrukeReserve && reserveGyldig()) {
      if (!username.includes('@')) {
        const loggInn = document.createElement('a');
        loggInn.href = '/profil.html#ao-username';
        loggInn.className = 'btn btn-secondary-action';
        loggInn.textContent = t('export.ao3_open_login');
        visAo3Valg(dom, t('export.ao3_manual_email'), loggInn);
      } else if (!importKallStartet && !harUavklarte()) {
        // Innloggingen stoppet, så AO 2 har aldri fått funnene: send rett til AO 3.
        // Er importen startet, eller er noe uavklart fra før, bestemmer brukeren (under).
        senderTilAo = false;
        await sendTilAo3();
        return;
      } else {
        visPubliserViaAo3(t(innloggetViaAo3 ? 'export.ao2_login_failed' : 'export.ao2_unavailable'));
      }
      dom.aoDirectBtn.disabled = false;
      return;
    }
    // Brudd uten fullstendig done-kvittering er usikkert, aldri grunnlag for å tømme listen.
    const uavklart = awaitingImportReceipt || error.code === 'ao2_import_unconfirmed';
    const message = uavklart
      ? t('export.unconfirmed')
      : error.message;
    dom.aoDirectStatus.style.cssText = `display:block;margin-top:8px;padding:10px;border-radius:8px;font-size:0.9rem;background:rgba(239,68,68,0.1);border:1px solid rgba(239,68,68,0.3);color:${_statusColor('error')};`;
    dom.aoDirectStatus.textContent = `❌ ${message}`;
    dom.aoDirectBtn.disabled = false;
  } finally {
    senderTilAo = false;
  }
}

export function handleClear(observations, dom, callbacks) {
  if (!observations.length) return;
  const ok = window.confirm(t('export.clear.confirm'));
  if (!ok) return;
  observations.splice(0, observations.length);
  callbacks.doRenderObservations();
  callbacks.saveState();
  showToast(t('export.clear.toast'));
}
