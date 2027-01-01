import { escapeHTML as h } from './core.js';
import { tr } from './i18n.js';
import { changelog, releaseNotes } from './changelog.js';

const skipPromptKey = 'undertone.update.skipPrompt';
const declinedKey = 'undertone.update.declinedVersion';
const checkInterval = 4 * 60 * 60 * 1000;

export function appUpdates({ platform, native, dialog, openDialog, closeDialog, dialogTop, settingsHeader, toast, flush }) {
  const badge = document.querySelector('#update-available');
  const invoke = (operation, value) => native.invoke('app_update', { operation, value });
  const displayVersion = value => value?.replace(/^(\d+\.\d+\.\d+)-beta(?:\.(\d+))?$/, (_, version, patch) =>
    version + (patch ? '.' + patch : '') + ' Beta');
  const label = (text, vars) => h(tr(text, vars));
  const errorMessage = error => tr(String(error?.message || error));
  const skipPrompt = () => localStorage.getItem(skipPromptKey) === 'true';
  const notes = changelog(localStorage);
  let showChanges = false;
  let installed = {};
  let offer = null;
  let lastCheck = 0;
  let checking = null;
  let installing = false;
  let prompted = '';

  function renderOffer() {
    badge.classList.toggle('hidden', !offer);
    badge.disabled = installing;
  }

  function updatePrompt() {
    if (!offer || installing) return;
    prompted = offer.version;
    openDialog(`${dialogTop(tr("Update available"))}<p class="dialog-description">${label(platform === 'ios' ? "Undertone {version} is available. Sign the iPhone build before installing it." : "Undertone {version} is ready to install.", { version: offer.version })}</p>
      <label class="update-choice"><input type="checkbox" id="update-skip" ${skipPrompt() ? 'checked disabled' : ''}> ${label("Do not show again")}</label>
      <div class="dialog-buttons"><button class="secondary-btn" data-action="update-later">${label("Later")}</button>${platform === 'ios' ? `<a class="primary-btn" href="https://github.com/twofiftyW/undertone/releases/tag/v${encodeURIComponent(offer.version)}">${label("Open iOS release")}</a>` : `<button class="primary-btn" data-action="update-install">${label("Install update")}</button>`}</div>`, 'update-offer');
  }

  function showChangelog() {
    const version = installed.version;
    const changes = releaseNotes[version];
    if (!changes) return;
    openDialog(`${dialogTop(tr('What’s new in {version}', { version: displayVersion(version) }))}
      <ul class="release-changes">${changes.map(({ title, text }) => `<li><strong>${label(title)}</strong>${label(text)}</li>`).join('')}</ul>
      <div class="dialog-buttons">
        <button class="secondary-btn" data-action="changelog-hide">${label('Do not show again')}</button>
        <button class="primary-btn" data-action="close-dialog">${label('Got it')}</button>
      </div>`, 'changelog');
    if (dialog.open && dialog.dataset.kind === 'changelog') {
      showChanges = false;
      notes.markSeen(version);
    }
  }

  function maybePrompt() {
    if (dialog.open || document.hidden || installing) return;
    if (showChanges) return showChangelog();
    if (offer && !skipPrompt()
        && prompted !== offer.version && localStorage.getItem(declinedKey) !== offer.version) updatePrompt();
  }

  function settings(message = '') {
    openDialog(`${settingsHeader()}
      <p class="dialog-description">${installed.version ? label("Installed version {version}", { version: displayVersion(installed.version) }) : ''}</p>
      <label class="update-choice"><input type="checkbox" id="update-skip-settings" ${skipPrompt() ? 'checked' : ''}> ${label("Do not show update prompts")}</label>
      <label class="update-choice"><input type="checkbox" id="changelog-enabled" ${notes.hidden ? '' : 'checked'}> ${label('Show what’s new after updates')}</label>
      ${releaseNotes[installed.version] ? `<button class="secondary-btn" data-action="changelog-open">${label('View changelog')}</button>` : ''}
      <p class="dialog-description" id="update-settings-status" role="status">${h(message)}</p>
      <div class="dialog-buttons"><button class="secondary-btn" data-action="update-check-now">${label("Check for updates")}</button>
      ${offer ? `<button class="primary-btn" data-action="update-open">${label("Update available")}</button>` : ''}</div>`, 'update-settings');
  }

  async function check(manual = false) {
    if (checking || installing || (!manual && Date.now() - lastCheck < checkInterval)) return;
    lastCheck = Date.now();
    if (manual && dialog.dataset.kind === 'update-settings') {
      document.querySelector('#update-settings-status').textContent = tr("Checking for updates…");
    }
    try {
      checking = invoke('check');
      ({ update: offer } = await checking);
      renderOffer();
      if (dialog.open && dialog.dataset.kind === 'update-settings') {
        if (manual) settings(offer ? tr("Update available") : tr("You’re up to date."));
      } else maybePrompt();
    } catch (error) {
      lastCheck = 0;
      if (manual && dialog.open && dialog.dataset.kind === 'update-settings') settings(errorMessage(error));
    } finally {
      checking = null;
    }
  }

  function rememberPromptChoice() {
    localStorage.setItem(skipPromptKey, String(document.querySelector('#update-skip').checked));
  }

  return {
    async start(existingLibrary) {
      dialog.addEventListener('close', maybePrompt);
      dialog.addEventListener('change', event => {
        if (event.target.id === 'changelog-enabled') notes.hidden = !event.target.checked;
        if (event.target.id !== 'update-skip-settings') return;
        localStorage.setItem(skipPromptKey, String(event.target.checked));
        if (!event.target.checked) {
          localStorage.removeItem(declinedKey);
          prompted = '';
        }
      });
      try {
        installed = await invoke('status');
        if (installed.result === 'failed') toast(tr("Undertone couldn’t install the update. Try again."), 7000);
        if (installed.result === 'restore') toast(tr("The update was interrupted. Its backup is in the Undertone install folder."), 8500);
        if (!['failed', 'restore'].includes(installed.result)) {
          showChanges = notes.pending(installed.version, existingLibrary);
          maybePrompt();
        }
      } catch {}
      await check();
      window.addEventListener('focus', () => { check(); maybePrompt(); });
      document.addEventListener('visibilitychange', () => { if (!document.hidden) { check(); maybePrompt(); } });
      setInterval(() => { if (!document.hidden) check(); }, checkInterval);
    },
    get version() { return displayVersion(installed.version); },
    settings,
    actions: {
      'changelog-open': showChangelog,
      'changelog-hide': () => {
        notes.hidden = true;
        closeDialog();
      },
      'update-check-now': () => check(true),
      'update-open': updatePrompt,
      'update-later': () => {
        rememberPromptChoice();
        localStorage.setItem(declinedKey, offer.version);
        closeDialog();
      },
      'update-install': async () => {
        if (installing || !offer) return;
        rememberPromptChoice();
        installing = true;
        renderOffer();
        openDialog(`${dialogTop(tr("Installing update"))}<p class="dialog-description" role="status">${label("Downloading and installing Undertone {version}…", { version: offer.version })}</p>`, 'update-installing');
        let timer;
        const status = dialog.querySelector('[role=status]');
        if (platform === 'android' && offer.size) {
          timer = setInterval(async () => {
            if (!status.isConnected) return;
            try {
              const { bytes, confirm } = await invoke('progress');
              const percent = Math.floor(bytes / offer.size * 100);
              if (confirm) status.textContent = tr('Confirm the update in Android.');
              else if (percent >= 100) status.textContent = tr('Verifying update…');
              else if (bytes) status.textContent = tr('Downloading update · {percent}%', { percent });
            } catch { /* The install request reports errors. */ }
          }, 600);
        }
        try {
          await flush();
          await invoke('install', offer.version);
        } catch (error) {
          toast(errorMessage(error), 7500);
          if (dialog.dataset.kind === 'update-installing') closeDialog();
        } finally {
          clearInterval(timer);
          installing = false;
          renderOffer();
        }
      },
    },
  };
}
