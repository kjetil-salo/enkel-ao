/**
 * «Hent nyeste versjon» i footer på rapporteringssidene (index.html og arter.html).
 *
 * Fjerner service worker + app-cacher (uten å slette nedlastede offline-kartfliser)
 * og laster siden ferskt fra serveren, med offline-beskyttelse og fremdriftsdialog.
 */

import { clearAppCachesPreservingMapTiles } from './offline-db.js?v=v1.70.0';
import { t } from './i18n.js?v=v1.70.0';

function isAppOffline() {
  try {
    const netMode = (localStorage.getItem('network_mode_v1') || '').trim().toLowerCase();
    if (netMode === 'offline') return true;
    if (localStorage.getItem('offline_mode_v1') === '1') return true;
  } catch (_) {}
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return true;
  return false;
}

function ensureOfflineModal() {
  let modal = document.getElementById('offline-update-modal');
  if (modal) return modal;

  modal = document.createElement('div');
  modal.id = 'offline-update-modal';
  modal.setAttribute('role', 'dialog');
  modal.setAttribute('aria-modal', 'true');
  modal.setAttribute('aria-labelledby', 'offline-update-title');
  modal.style.cssText = 'display:none;position:fixed;inset:0;z-index:9999;background:rgba(2,6,23,0.75);backdrop-filter:blur(4px);align-items:center;justify-content:center;padding:16px;';

  const box = document.createElement('div');
  box.style.cssText = 'background:var(--card-bg,#0f172a);color:var(--text,#e5e7eb);border:1px solid rgba(239,68,68,0.45);border-radius:14px;max-width:420px;width:100%;padding:22px 20px;box-shadow:0 20px 40px rgba(0,0,0,0.45);text-align:center;';

  const icon = document.createElement('div');
  icon.style.cssText = 'font-size:2.2em;margin-bottom:10px;';
  icon.textContent = '⚠️';

  const title = document.createElement('h3');
  title.id = 'offline-update-title';
  title.style.cssText = 'margin:0 0 10px 0;font-size:1.1em;color:#ef4444;font-weight:700;';
  title.textContent = t('settings.update.offline_title');

  const body = document.createElement('p');
  body.id = 'offline-update-text';
  body.style.cssText = 'margin:0 0 20px 0;font-size:0.95em;line-height:1.45;color:var(--text,#e5e7eb);';
  body.textContent = t('settings.update.offline_body');

  const actions = document.createElement('div');
  actions.style.cssText = 'display:flex;gap:10px;justify-content:center;';

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.id = 'offline-update-close-btn';
  closeBtn.style.cssText = 'padding:10px 24px;border-radius:8px;border:none;background:#3b82f6;color:white;font-weight:600;font-size:0.95em;cursor:pointer;';
  closeBtn.textContent = t('common.ok');
  closeBtn.addEventListener('click', () => {
    modal.style.display = 'none';
  });

  modal.addEventListener('click', (e) => {
    if (e.target === modal) modal.style.display = 'none';
  });
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && modal.style.display === 'flex') {
      modal.style.display = 'none';
    }
  });

  actions.appendChild(closeBtn);
  box.append(icon, title, body, actions);
  modal.appendChild(box);
  document.body.appendChild(modal);
  return modal;
}

function ensureProgressModal(onClose, onRetry) {
  let modal = document.getElementById('update-progress-modal');
  if (modal) return modal;

  modal = document.createElement('div');
  modal.id = 'update-progress-modal';
  modal.setAttribute('role', 'dialog');
  modal.setAttribute('aria-modal', 'true');
  modal.setAttribute('aria-labelledby', 'update-progress-title');
  modal.style.cssText = 'display:none;position:fixed;inset:0;z-index:9999;background:rgba(2,6,23,0.75);backdrop-filter:blur(4px);align-items:center;justify-content:center;padding:16px;';

  const box = document.createElement('div');
  box.style.cssText = 'background:var(--card-bg,#0f172a);color:var(--text,#e5e7eb);border:1px solid rgba(59,130,246,0.45);border-radius:14px;max-width:420px;width:100%;padding:22px 20px;box-shadow:0 20px 40px rgba(0,0,0,0.45);text-align:center;';

  const icon = document.createElement('div');
  icon.id = 'update-progress-icon';
  icon.style.cssText = 'font-size:2.2em;margin-bottom:10px;';
  icon.textContent = '🔄';

  const title = document.createElement('h3');
  title.id = 'update-progress-title';
  title.style.cssText = 'margin:0 0 10px 0;font-size:1.1em;color:#3b82f6;font-weight:700;';
  title.textContent = t('settings.update.progress_title');

  const text = document.createElement('p');
  text.id = 'update-progress-text';
  text.style.cssText = 'margin:0;font-size:0.95em;line-height:1.45;color:var(--text,#e5e7eb);';
  text.textContent = t('settings.update.checking_server');

  const actions = document.createElement('div');
  actions.id = 'update-progress-actions';
  actions.style.cssText = 'display:none;gap:10px;justify-content:center;margin-top:18px;';

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.id = 'update-progress-close-btn';
  closeBtn.style.cssText = 'padding:10px 16px;border-radius:8px;border:1px solid rgba(148,163,184,0.35);background:transparent;color:var(--text,#e5e7eb);font-size:0.95em;cursor:pointer;';
  closeBtn.textContent = t('common.close');
  closeBtn.addEventListener('click', onClose);

  const retryBtn = document.createElement('button');
  retryBtn.type = 'button';
  retryBtn.id = 'update-progress-retry-btn';
  retryBtn.style.cssText = 'padding:10px 16px;border-radius:8px;border:none;background:#3b82f6;color:white;font-weight:600;font-size:0.95em;cursor:pointer;';
  retryBtn.textContent = t('settings.update.retry_btn');
  retryBtn.addEventListener('click', onRetry);

  actions.append(closeBtn, retryBtn);
  box.append(icon, title, text, actions);
  modal.appendChild(box);
  document.body.appendChild(modal);
  return modal;
}

export function initForceUpdate(forceUpdateBtn = document.getElementById('force-update-btn')) {
  if (!forceUpdateBtn || forceUpdateBtn.dataset.forceUpdateInit === 'true') return;
  forceUpdateBtn.dataset.forceUpdateInit = 'true';

  let updateStallTimer = null;

  function updateForceUpdateBtnState() {
    const offline = isAppOffline();
    if (offline) {
      forceUpdateBtn.setAttribute('aria-disabled', 'true');
      forceUpdateBtn.title = t('settings.update.offline_body');
      forceUpdateBtn.style.opacity = '0.5';
      forceUpdateBtn.style.cursor = 'not-allowed';
    } else {
      forceUpdateBtn.removeAttribute('aria-disabled');
      forceUpdateBtn.title = '';
      forceUpdateBtn.style.opacity = '';
      forceUpdateBtn.style.cursor = 'pointer';
    }
  }

  function openOfflineUpdateModal() {
    const modal = ensureOfflineModal();
    const titleEl = document.getElementById('offline-update-title');
    const bodyEl = document.getElementById('offline-update-text');
    const closeEl = document.getElementById('offline-update-close-btn');
    if (titleEl) titleEl.textContent = t('settings.update.offline_title');
    if (bodyEl) bodyEl.textContent = t('settings.update.offline_body');
    if (closeEl) closeEl.textContent = t('common.ok');
    modal.style.display = 'flex';
  }

  function closeUpdateProgressModal() {
    if (updateStallTimer) {
      clearTimeout(updateStallTimer);
      updateStallTimer = null;
    }
    const modal = document.getElementById('update-progress-modal');
    if (modal) modal.style.display = 'none';
  }

  function openUpdateProgressModal(text) {
    if (updateStallTimer) {
      clearTimeout(updateStallTimer);
      updateStallTimer = null;
    }
    const modal = ensureProgressModal(
      () => {
        closeUpdateProgressModal();
        forceUpdateBtn.disabled = false;
        forceUpdateBtn.textContent = t('settings.update.btn');
        updateForceUpdateBtnState();
      },
      () => runForceUpdate()
    );
    const icon = document.getElementById('update-progress-icon');
    const title = document.getElementById('update-progress-title');
    const textEl = document.getElementById('update-progress-text');
    const actions = document.getElementById('update-progress-actions');
    if (icon) icon.textContent = '🔄';
    if (title) {
      title.textContent = t('settings.update.progress_title');
      title.style.color = '#3b82f6';
    }
    if (actions) actions.style.display = 'none';
    if (textEl) textEl.textContent = text;
    modal.style.display = 'flex';
  }

  function setUpdateProgressText(text) {
    const textEl = document.getElementById('update-progress-text');
    if (textEl) textEl.textContent = text;
  }

  function showUpdateStalled() {
    updateStallTimer = null;
    const icon = document.getElementById('update-progress-icon');
    const title = document.getElementById('update-progress-title');
    const actions = document.getElementById('update-progress-actions');
    if (icon) icon.textContent = '⚠️';
    if (title) {
      title.textContent = t('settings.update.stalled_title');
      title.style.color = '#f59e0b';
    }
    setUpdateProgressText(t('settings.update.stalled'));
    if (actions) actions.style.display = 'flex';
    forceUpdateBtn.disabled = false;
    forceUpdateBtn.textContent = t('settings.update.btn');
    updateForceUpdateBtnState();
  }

  async function runForceUpdate(e) {
    if (isAppOffline()) {
      if (e) e.preventDefault();
      openOfflineUpdateModal();
      return;
    }

    forceUpdateBtn.disabled = true;
    forceUpdateBtn.textContent = t('settings.update.checking_network');
    openUpdateProgressModal(t('settings.update.checking_server'));
    try {
      const ctrl = new AbortController();
      const tid = setTimeout(() => ctrl.abort(), 3500);
      const ping = await fetch('/health?_t=' + Date.now(), { cache: 'no-store', signal: ctrl.signal });
      clearTimeout(tid);
      if (!ping || !ping.ok) throw new Error('offline');
    } catch (_) {
      closeUpdateProgressModal();
      forceUpdateBtn.disabled = false;
      forceUpdateBtn.textContent = t('settings.update.btn');
      updateForceUpdateBtnState();
      openOfflineUpdateModal();
      return;
    }

    forceUpdateBtn.textContent = t('settings.update.fetching');
    setUpdateProgressText(t('settings.update.clearing_cache'));

    try {
      if ('serviceWorker' in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.map((r) => r.unregister()));
      }
      await clearAppCachesPreservingMapTiles();
    } catch (_) {
      // Fortsett uansett — cache-bustet reload henter fersk versjon selv om oppryddingen delvis feilet
    }

    setUpdateProgressText(t('settings.update.reloading'));
    await new Promise((resolve) => setTimeout(resolve, 500));

    updateStallTimer = setTimeout(showUpdateStalled, 8000);

    const url = new URL(location.href);
    url.searchParams.set('_fresh', Date.now());
    location.href = url.toString();
  }

  window.addEventListener('online', updateForceUpdateBtnState);
  window.addEventListener('offline', updateForceUpdateBtnState);
  window.addEventListener('storage', updateForceUpdateBtnState);
  window.addEventListener('network_mode_changed', updateForceUpdateBtnState);
  window.addEventListener('offline_mode_changed', updateForceUpdateBtnState);
  updateForceUpdateBtnState();

  forceUpdateBtn.addEventListener('click', runForceUpdate);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => initForceUpdate());
} else {
  initForceUpdate();
}
