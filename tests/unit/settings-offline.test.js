import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

describe('Offline mode protection for force-update-btn in footer', () => {
  const indexHtml = fs.readFileSync(path.resolve(__dirname, '../../public/index.html'), 'utf-8');
  const settingsHtml = fs.readFileSync(path.resolve(__dirname, '../../public/settings.html'), 'utf-8');
  const forceUpdateJs = fs.readFileSync(path.resolve(__dirname, '../../public/js/force-update.js'), 'utf-8');

  it('har force-update-btn i footer på rapporteringssiden og ikke i settings.html', () => {
    expect(indexHtml).toContain('id="force-update-btn"');
    expect(settingsHtml).not.toContain('id="force-update-btn"');
  });

  it('har modal-elementet #offline-update-modal med riktig tekst og knapper', () => {
    expect(forceUpdateJs).toContain("modal.id = 'offline-update-modal'");
    expect(forceUpdateJs).toContain("t('settings.update.offline_body')");
    expect(forceUpdateJs).toContain("closeBtn.id = 'offline-update-close-btn'");
  });

  it('deaktiverer Hent nyeste versjon i offline-modus', () => {
    expect(forceUpdateJs).toContain('function isAppOffline()');
    expect(forceUpdateJs).toContain('function updateForceUpdateBtnState()');
    expect(forceUpdateJs).toContain("forceUpdateBtn.setAttribute('aria-disabled', 'true');");
    expect(forceUpdateJs).toContain("cursor = 'not-allowed'");
  });

  it('viser modalen når knappen klikkes i offline-modus og stopper oppdatering', () => {
    expect(forceUpdateJs).toContain('if (isAppOffline())');
    expect(forceUpdateJs).toContain('openOfflineUpdateModal()');
  });
});
