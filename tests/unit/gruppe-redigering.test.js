import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  anvendGruppeEndring,
  apneGruppeRedigering,
  finnGruppe,
  hentOgFjernVentendeKartvalg,
  lagreVentendeKartvalg,
  standardTider,
} from '../../public/js/gruppe-redigering.js';
import { saveLanguage } from '../../public/js/storage.js';

const BESOK = 'visit:id:42:1:abc';
const NAA = new Date('2026-08-26T18:00:00');

function lagObs(overstyr = {}) {
  return {
    species: { taxonName: 'Heilo' },
    placeName: 'Herdla',
    placeId: 42,
    visitId: BESOK,
    count: 1,
    activity: 'Stasjonær',
    timestamp: '2026-08-26T17:09:00',
    ...overstyr,
  };
}

describe('anvendGruppeEndring', () => {
  it('setter lokalitet med ID og fjerner sjeldenhetsvarselet for den gamle', () => {
    const obs = [lagObs({ rarityWarning: { header: 'Sjelden' } }), lagObs()];
    const res = anvendGruppeEndring(obs, BESOK, { sted: { navn: 'Lista fyr', id: 7 }, aktivitet: '', tid: null }, NAA);

    expect(res.feil).toBeNull();
    expect(res.endret).toBe(2);
    expect(obs.every((o) => o.placeName === 'Lista fyr' && o.placeId === 7)).toBe(true);
    expect(obs[0].rarityWarning).toBeUndefined();
    // Besøket er det samme — bare lokaliteten er rettet
    expect(res.nyVisitKey).toBe(BESOK);
    expect(obs[0].timestamp).toBe('2026-08-26T17:09:00');
  });

  it('fritekst-lokalitet uten valg fra lista får ingen ID', () => {
    const obs = [lagObs()];
    anvendGruppeEndring(obs, BESOK, { sted: { navn: 'Et sted', id: null }, aktivitet: '', tid: null }, NAA);
    expect(obs[0].placeId).toBeNull();
  });

  it('lagrer aktiviteten i AOs bokmålsform', () => {
    const obs = [lagObs(), lagObs({ activity: '' })];
    anvendGruppeEndring(obs, BESOK, { sted: null, aktivitet: 'Næringssøkjande', tid: null }, NAA);
    expect(obs.map((o) => o.activity)).toEqual(['Næringssøkende', 'Næringssøkende']);
    expect(obs[0].placeName).toBe('Herdla');
  });

  it('setter klokkeslett på hver observasjons egen dato', () => {
    const obs = [
      lagObs({ timestamp: '2026-08-25T09:00:00' }),
      lagObs({ timestamp: '2026-08-26T17:09:00', tilKlokkeslett: '2026-08-26T17:18:00' }),
    ];
    const res = anvendGruppeEndring(obs, BESOK, { sted: null, aktivitet: '', tid: { fra: '07:30', til: '08:15' } }, NAA);
    expect(res.feil).toBeNull();
    expect(obs[0].timestamp).toBe('2026-08-25T07:30:00');
    expect(obs[0].tilKlokkeslett).toBe('2026-08-25T08:15:00');
    expect(obs[1].timestamp).toBe('2026-08-26T07:30:00');
    expect(obs[1].tilKlokkeslett).toBe('2026-08-26T08:15:00');
  });

  it('tom til-tid fjerner til-klokkeslettet', () => {
    const obs = [lagObs({ tilKlokkeslett: '2026-08-26T17:18:00' })];
    anvendGruppeEndring(obs, BESOK, { sted: null, aktivitet: '', tid: { fra: '07:30', til: '' } }, NAA);
    expect(obs[0].timestamp).toBe('2026-08-26T07:30:00');
    expect(obs[0].tilKlokkeslett).toBeUndefined();
  });

  it('avviser fra-tid frem i tid — også når bare én av datoene er i dag — og endrer ingenting', () => {
    const obs = [lagObs({ timestamp: '2026-08-25T09:00:00' }), lagObs()];
    const for_ = JSON.stringify(obs);
    const res = anvendGruppeEndring(obs, BESOK, { sted: { navn: 'X', id: null }, aktivitet: 'Rastende', tid: { fra: '18:30', til: '' } }, NAA);
    expect(res.feil).toEqual({ felt: 'fra', kode: 'fra_frem' });
    expect(JSON.stringify(obs)).toBe(for_);
  });

  it('avviser til-tid frem i tid', () => {
    const obs = [lagObs()];
    const res = anvendGruppeEndring(obs, BESOK, { sted: null, aktivitet: '', tid: { fra: '17:00', til: '18:30' } }, NAA);
    expect(res.feil).toEqual({ felt: 'til', kode: 'til_frem' });
    expect(obs[0].timestamp).toBe('2026-08-26T17:09:00');
  });

  it('avviser til-tid før fra-tid og manglende fra-tid', () => {
    const obs = [lagObs()];
    expect(anvendGruppeEndring(obs, BESOK, { sted: null, aktivitet: '', tid: { fra: '17:00', til: '16:00' } }, NAA).feil)
      .toEqual({ felt: 'til', kode: 'til_for_fra' });
    expect(anvendGruppeEndring(obs, BESOK, { sted: null, aktivitet: '', tid: { fra: '', til: '16:00' } }, NAA).feil)
      .toEqual({ felt: 'fra', kode: 'fra_mangler' });
  });

  it('hopper over allerede sendte observasjoner og gir de endrede et eget besøk', () => {
    const sendt = lagObs({ sentTs: 1756220000000, species: { taxonName: 'Sendt' } });
    const usendt = lagObs({ visitLocked: true });
    const obs = [sendt, usendt];
    const res = anvendGruppeEndring(obs, BESOK, { sted: { navn: 'Lista fyr', id: 7 }, aktivitet: 'Rastende', tid: null }, NAA);

    expect(res.endret).toBe(1);
    expect(res.hoppetOver).toBe(1);
    expect(sendt.placeName).toBe('Herdla');
    expect(sendt.activity).toBe('Stasjonær');
    expect(sendt.visitId).toBe(BESOK);
    expect(usendt.placeName).toBe('Lista fyr');
    expect(usendt.visitId).not.toBe(BESOK);
    expect(usendt.visitId).toMatch(/^visit:id:7:/);
    expect(usendt.visitLocked).toBe(true);
    expect(res.nyVisitKey).toBe(usendt.visitId);
  });

  it('beholder besøket når sendte obser hoppes over uten at lokaliteten endres', () => {
    const obs = [lagObs({ sentTs: 1 }), lagObs()];
    const res = anvendGruppeEndring(obs, BESOK, { sted: null, aktivitet: 'Rastende', tid: null }, NAA);
    expect(obs[1].visitId).toBe(BESOK);
    expect(res.nyVisitKey).toBe(BESOK);
  });

  it('eldre obser uten visitId får eget besøk og flyter ikke sammen med en eldre gruppe på nytt sted', () => {
    const annen = lagObs({ visitId: undefined, placeName: 'Lista', placeId: 9, species: { taxonName: 'Annen' } });
    const obs = [lagObs({ visitId: undefined, placeId: null }), annen];
    const res = anvendGruppeEndring(obs, 'legacy:name:herdla', { sted: { navn: 'Lista', id: 9 }, aktivitet: '', tid: null }, NAA);
    expect(res.endret).toBe(1);
    expect(res.nyVisitKey).toMatch(/^visit:id:9:/);
    expect(obs[0].visitId).toBe(res.nyVisitKey);
    expect(annen.visitId).toBeUndefined();
  });

  it('eldre obser uten visitId beholder nøkkelen når bare aktiviteten endres', () => {
    const obs = [lagObs({ visitId: undefined, placeId: null })];
    const res = anvendGruppeEndring(obs, 'legacy:name:herdla', { sted: null, aktivitet: 'Rastende', tid: null }, NAA);
    expect(obs[0].visitId).toBeUndefined();
    expect(res.nyVisitKey).toBe('legacy:name:herdla');
  });

  it('angre() setter alt tilbake, også felt som ble fjernet', () => {
    const obs = [lagObs({ tilKlokkeslett: '2026-08-26T17:18:00', rarityWarning: { header: 'x' } })];
    const for_ = JSON.stringify(obs);
    const res = anvendGruppeEndring(obs, BESOK, { sted: { navn: 'Ny', id: 1 }, aktivitet: 'Rastende', tid: { fra: '07:00', til: '' } }, NAA);
    expect(JSON.stringify(obs)).not.toBe(for_);
    res.angre();
    expect(JSON.stringify(obs)).toBe(for_);
  });
});

describe('finnGruppe og standardTider', () => {
  it('forhåndsutfyller tidsspennet til de redigerbare observasjonene', () => {
    const obs = [
      lagObs({ timestamp: '2026-08-26T08:00:00', sentTs: 1 }),
      lagObs({ timestamp: '2026-08-26T17:09:00' }),
      lagObs({ timestamp: '2026-08-26T17:12:00', tilKlokkeslett: '2026-08-26T17:18:00' }),
      lagObs({ visitId: 'annet-besok', timestamp: '2026-08-26T06:00:00' }),
    ];
    const { alle, redigerbare, sendte } = finnGruppe(obs, BESOK);
    expect([alle.length, redigerbare.length, sendte.length]).toEqual([3, 2, 1]);
    expect(standardTider(redigerbare, BESOK)).toEqual({ fra: '17:09', til: '17:18' });
  });

  it('gir tom til-tid når besøket bare har ett tidspunkt', () => {
    expect(standardTider([lagObs()], BESOK)).toEqual({ fra: '17:09', til: '' });
    expect(standardTider([], BESOK)).toEqual({ fra: '', til: '' });
  });
});

describe('ventende kartvalg', () => {
  beforeEach(() => sessionStorage.clear());

  it('fjernes ved første lesing, så det ikke kan kapre et senere kartvalg', () => {
    lagreVentendeKartvalg({ visitKey: BESOK, aktivitet: 'Rastende', fra: '07:00', til: '' });
    expect(hentOgFjernVentendeKartvalg()).toEqual({ visitKey: BESOK, aktivitet: 'Rastende', fra: '07:00', til: '' });
    expect(hentOgFjernVentendeKartvalg()).toBeNull();
  });

  it('tåler ødelagt innhold', () => {
    sessionStorage.setItem('pendingGroupEdit_v1', '{ikke json');
    expect(hentOgFjernVentendeKartvalg()).toBeNull();
    expect(sessionStorage.getItem('pendingGroupEdit_v1')).toBeNull();
  });
});

describe('apneGruppeRedigering (modal)', () => {
  let opprinneligFetch;

  beforeEach(() => {
    document.body.innerHTML = '';
    saveLanguage('nb');
    opprinneligFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async () => ({
      json: async () => [{ value: '23', label: 'Stasjonær' }, { value: '22', label: 'Rastende' }],
    }));
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NAA);
  });

  afterEach(() => {
    vi.useRealTimers();
    globalThis.fetch = opprinneligFetch;
    document.getElementById('group-edit-modal')?.remove();
  });

  function apne(observations, ekstra = {}) {
    const opts = {
      observations,
      visitKey: BESOK,
      lagre: vi.fn(() => true),
      etterLagring: vi.fn(),
      varsle: vi.fn(),
      ...ekstra,
    };
    apneGruppeRedigering(opts);
    const modal = document.getElementById('group-edit-modal');
    return { opts, modal, $: (sel) => modal.querySelector(sel) };
  }

  const ventPaAktiviteter = () => new Promise((r) => setTimeout(r, 0));

  it('viser nynorsk tekst og forhåndsutfylt tidsspenn, lagre er av til noe endres', () => {
    saveLanguage('nn');
    const { $ } = apne([lagObs({ tilKlokkeslett: '2026-08-26T17:18:00' })]);
    expect($('h3').textContent).toBe('Rediger gruppe');
    expect($('[data-ge="fra-etikett"]').textContent).toBe('Frå');
    expect($('[data-ge="til-etikett"]').textContent).toBe('Til');
    expect($('#group-edit-save').textContent).toBe('Lagra');
    expect($('#group-edit-fra').value).toBe('17:09');
    expect($('#group-edit-til').value).toBe('17:18');
    expect($('#group-edit-save').disabled).toBe(true);
    // Uten kartvalg-callback vises ikke kartknappen
    expect($('#group-edit-map-btn').hidden).toBe(true);
  });

  it('lagrer lokalitet, aktivitet og tid, og melder fra til main.js', async () => {
    const obs = [lagObs()];
    const { opts, $ } = apne(obs);
    await ventPaAktiviteter();

    $('#group-edit-place').value = 'Lista fyr';
    $('#group-edit-place').dispatchEvent(new Event('input'));
    $('#group-edit-activity').value = 'Rastende';
    $('#group-edit-activity').dispatchEvent(new Event('change'));
    $('#group-edit-fra').value = '07:05';
    $('#group-edit-fra').dispatchEvent(new Event('input'));
    expect($('#group-edit-save').disabled).toBe(false);
    $('#group-edit-save').click();

    expect(opts.lagre).toHaveBeenCalledOnce();
    expect(document.getElementById('group-edit-modal')).toBeNull();
    expect(obs[0]).toMatchObject({ placeName: 'Lista fyr', placeId: null, activity: 'Rastende', timestamp: '2026-08-26T07:05:00' });
    expect(opts.etterLagring).toHaveBeenCalledWith({ gammelVisitKey: BESOK, nyVisitKey: BESOK, sted: { navn: 'Lista fyr', id: null } });
    expect(opts.varsle).toHaveBeenCalledWith('Oppdaterte 1 observasjon', { raw: true });
  });

  it('ruller tilbake og blir stående når lagringen feiler', () => {
    const obs = [lagObs()];
    const { opts, $ } = apne(obs, { lagre: vi.fn(() => false) });
    $('#group-edit-place').value = 'Lista fyr';
    $('#group-edit-place').dispatchEvent(new Event('input'));
    $('#group-edit-save').click();

    expect(obs[0].placeName).toBe('Herdla');
    expect(document.getElementById('group-edit-modal')).not.toBeNull();
    expect(opts.etterLagring).not.toHaveBeenCalled();
    expect(opts.varsle.mock.calls[0][0]).toMatch(/kunne ikke lagres/);
  });

  it('lagrer ikke mens en AO-sending pågår', () => {
    const obs = [lagObs()];
    const { opts, $ } = apne(obs, { sendingPagar: () => true });
    $('#group-edit-place').value = 'Lista fyr';
    $('#group-edit-place').dispatchEvent(new Event('input'));
    $('#group-edit-save').click();
    expect(opts.lagre).not.toHaveBeenCalled();
    expect(obs[0].placeName).toBe('Herdla');
    expect(opts.varsle.mock.calls[0][0]).toMatch(/sendingen/);
  });

  it('en ny åpning rydder den forrige modalen', () => {
    apne([lagObs()]);
    apne([lagObs()]);
    expect(document.querySelectorAll('#group-edit-modal')).toHaveLength(1);
  });

  it('viser feil ved fremtidstid uten å lagre', () => {
    const obs = [lagObs()];
    const { opts, $ } = apne(obs);
    $('#group-edit-fra').value = '18:30';
    $('#group-edit-fra').dispatchEvent(new Event('input'));
    $('#group-edit-save').click();

    expect(opts.lagre).not.toHaveBeenCalled();
    expect($('#group-edit-fra').classList.contains('is-invalid')).toBe(true);
    expect(opts.varsle.mock.calls[0][0]).toBe('Fra-tid 18:30 er frem i tid — AO underkjenner');
  });

  it('forklarer at sendte obser ikke endres, og sperrer alt når hele gruppa er sendt', () => {
    const { $ } = apne([lagObs({ sentTs: 1 }), lagObs({ sentTs: 2 })]);
    expect($('[data-ge="sendt"]').hidden).toBe(false);
    expect($('[data-ge="sendt"]').textContent).toMatch(/Alle observasjonene/);
    expect($('#group-edit-place').disabled).toBe(true);
    expect($('#group-edit-save').disabled).toBe(true);
  });

  it('melder i toasten hvor mange sendte som ble stående', () => {
    const obs = [lagObs({ sentTs: 1 }), lagObs()];
    const { opts, $ } = apne(obs);
    expect($('[data-ge="sendt"]').textContent).toMatch(/^1 av 2/);
    $('#group-edit-place').value = 'Ny';
    $('#group-edit-place').dispatchEvent(new Event('input'));
    $('#group-edit-save').click();
    expect(opts.varsle.mock.calls[0][0]).toBe('Oppdaterte 1 observasjon (1 allerede sendt ble ikke endret)');
  });

  it('kartknappen gir utkastet videre, og et utkast fra kartet forhåndsutfyller modalen', async () => {
    const velgFraKart = vi.fn();
    let { $ } = apne([lagObs()], { velgFraKart });
    await ventPaAktiviteter();
    $('#group-edit-activity').value = 'Rastende';
    $('#group-edit-map-btn').click();
    expect(velgFraKart).toHaveBeenCalledWith({ visitKey: BESOK, aktivitet: 'Rastende', fra: '17:09', til: '' });

    ({ $ } = apne([lagObs()], { utkast: { visitKey: BESOK, sted: { navn: 'Fra kartet', id: 99 }, aktivitet: 'Rastende', fra: '17:09', til: '' } }));
    await ventPaAktiviteter();
    expect($('#group-edit-place').value).toBe('Fra kartet');
    expect($('#group-edit-activity').value).toBe('Rastende');
    expect($('#group-edit-save').disabled).toBe(false);
  });
});
