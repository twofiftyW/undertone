import { manifestType, pullBlocks, pushBlocks } from './library-sync.js';
import { preferences } from './preferences.js';
import {
  accountSnapshot, activateAccountLibrary, applyAccountSnapshot, decodeSnapshot, encodeSnapshot,
  mergeAccountSnapshots, sameSnapshot
} from './account-library.js';
import { accountOrigin } from './account-config.js';
import { escapeHTML as h } from './core.js';
import { tr } from './i18n.js';

const KEY = 'undertone.account.session';
const TOKEN = /^[a-f0-9]{64}$/;
const GITHUB_URL = 'https://github.com/login/device';
const POLL_INTERVAL = 30000;
const EDIT_DELAY = 900;
const MAX_EDIT_WAIT = 5000;
export const retryDelay = failures => Math.min(300000, 5000 * 2 ** Math.min(failures, 6));

// Compression at the edge can turn the Worker's quoted UUID into a weak
// ETag. The library protocol compares the revision itself on GET and PUT.
export function libraryRevision(value) {
  const match = /^(?:W\/)?("(?:0|[a-f0-9-]{36})")$/.exec(value || '');
  if (!match) throw new Error('unavailable');
  return match[1];
}

const messages = {
  invalid_credentials: 'Incorrect username or password.',
  username_taken: 'That username is taken.',
  invalid_request: 'Use 3–32 letters, numbers or underscores and at least 10 password characters.',
  sign_in_expired: 'The sign-in code expired or was declined. Start again.',
  try_later: 'Too many sign-in attempts. Try again in a minute.',
  too_large: 'This library is too large to sync. It is still saved on this device.',
  invalid_library: 'The account returned a library that this version couldn’t read.',
  signed_out: 'Your session expired. Sign in again to resume sync.',
  unavailable: 'Couldn’t reach the account service. Try again.',
  offline: 'Sync will retry when Undertone can connect.'
};

function validAccount(value) {
  return /^(?:[1-9]\d{0,19}|local:[a-f0-9-]{36})$/.test(value?.id || '') && typeof value?.login === 'string';
}

async function request(path, { token, method = 'GET', body, etag, type } = {}) {
  const headers = new Headers();
  if (token) headers.set('Authorization', 'Bearer ' + token);
  if (path === 'library' && method === 'GET' && globalThis.crypto?.subtle) headers.set('Accept', manifestType);
  if (etag) headers.set(method === 'PUT' || path.startsWith('library/') ? 'If-Match' : 'If-None-Match', etag);
  if (body !== undefined) headers.set('Content-Type', type || (path.startsWith('library') || path === 'genius' ? 'text/plain' : 'application/json'));
  if (!type && path === 'library' && method === 'PUT' && body.length >= 32768 && globalThis.CompressionStream) {
    // Older WebViews can always send the original version-1 JSON.
    try {
      const stream = new Blob([body]).stream().pipeThrough(new CompressionStream('gzip'));
      body = await new Response(stream).arrayBuffer();
      headers.set('Content-Type', 'application/gzip');
    } catch { /* Send plain JSON if compression is unavailable. */ }
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), path.startsWith('library') ? 30000 : 20000);
  try {
    const reply = await fetch(accountOrigin + '/v1/' + path, {
      method, headers, body, credentials: 'omit', cache: 'no-store', redirect: 'error',
      referrerPolicy: 'no-referrer', signal: controller.signal
    });
    // A block can start with U+FEFF inside a song title. Response.text()
    // would drop that code point as a byte order mark.
    const text = path.startsWith('library/')
      ? new TextDecoder('utf-8', { ignoreBOM: true }).decode(await reply.arrayBuffer()) : await reply.text();
    return { ok: reply.ok, status: reply.status, headers: reply.headers, text };
  } finally {
    clearTimeout(timeout);
  }
}

function readAccountReply(reply) {
  let data;
  try { data = JSON.parse(reply.text); }
  catch { data = {}; }
  if (!reply.ok) throw new Error(data.error || 'unavailable');
  return data;
}

export function accountSettings({ dialog, dialogTop, openDialog, readLibrary, persist, onLibraryChange, onLock, onAccountPlayback, native, platform, toast }) {
  let session = null;
  let flow = null;
  let busy = false;
  let storageReady = false;
  let signedInOnLoad = false;
  let signInTimer;
  let syncTimer;
  let inSync = false;
  let syncQueued = false;
  let remoteCheck = false;
  let fullPull = false;
  let problem = '';
  let register = false;
  let username = '';
  let lastSync = 0;
  let dirty = true;
  let retries = 0;
  let retryAt = 0;
  let editStarted = 0;
  let useBlocks = false;

  function refreshPlayback() {
    if (platform !== 'android') return;
    onAccountPlayback?.(session?.user.navidrome === true ? session.token : '');
  }

  function gate() {
    refreshPlayback();
    document.documentElement.classList.toggle('auth-required', !session);
    if (!session) {
      onLock();
      open();
    } else if (dialog.dataset.kind === 'login') dialog.close();
  }

  dialog.addEventListener('cancel', event => { if (!session) event.preventDefault(); });
  dialog.addEventListener('close', () => { if (!session && storageReady && !dialog.open) open(); });

  function redisplay() {
    if (dialog.open && ['account', 'login'].includes(dialog.dataset.kind)) open();
  }

  function status(text) {
    return text ? `<p class="dialog-description" role="status">${h(tr(text))}</p>` : '';
  }

  function action(id, label, style = 'secondary-btn', disabled = false) {
    return `<button type="button" class="${style}" data-action="${id}"${disabled ? ' disabled' : ''}>${h(tr(label))}</button>`;
  }

  function codeField(id, label, code) {
    return `<label for="${id}">${h(tr(label))}</label><input id="${id}" class="dialog-input" value="${h(code)}" readonly \
spellcheck="false" autocomplete="off" data-account-code>`;
  }

  function syncMessage() {
    if (!navigator.onLine && !lastSync) return messages.offline;
    return messages[problem] || (inSync ? 'Syncing library…' : lastSync ? 'Library synced' : 'Waiting to sync library…');
  }

  function updateSyncStatus() {
    if (!session || !dialog.open || dialog.dataset.kind !== 'account') return;
    const slot = dialog.querySelector('[role="status"]');
    if (slot) slot.textContent = tr(syncMessage());
    const button = dialog.querySelector('[data-action="account-sync"]');
    if (button) button.disabled = inSync || busy;
  }

  function open() {
    const header = !session ? `<div class="login-brand"><img src="./icons/green.svg" width="56" alt=""><b>undertone.</b></div>
      <h2 id="dialog-title">${h(tr(register ? 'Create a free account' : 'Sign in'))}</h2>` : `${dialogTop()}<h3 class="appearance-heading">${h(tr('Undertone account'))}</h3>`;
    let body;
    if (!accountOrigin) {
      body = status('Account service is unavailable in this build.');
    } else if (!storageReady) {
      body = status('Open your library before signing in.');
    } else if (session) {
      body = `<p class="dialog-description">${h(tr('Signed in as {name}', { name: session.user.login }))}</p>
        <p class="dialog-description">${h(tr('Your library, colors and audio settings sync across devices. Audio files stay on this device.'))}</p>
        ${status(syncMessage())}
        <div class="dialog-buttons">${action('account-sync', 'Sync now', 'secondary-btn', inSync || busy)}${action('account-out', 'Sign out', 'secondary-btn', busy)}</div>`;
    } else if (flow) {
      body = `<p class="dialog-description">${h(tr('Enter this code on GitHub, authorize Undertone, then return here.'))}</p>
        <div class="account-code">${codeField('account-device-code', 'GitHub sign-in code', flow.code)}${action('account-copy', 'Copy sign-in code')}</div>
        <div class="dialog-buttons">${native && platform !== 'ios' ? action('account-github', 'Open GitHub', 'primary-btn') :
          `<a class="primary-btn" href="${GITHUB_URL}"${platform === 'ios' ? '' : ' target="_blank" rel="noopener noreferrer"'}>${h(tr('Open GitHub'))}</a>`}
          ${action('account-cancel', 'Cancel')}</div>${status(messages[problem] || 'Waiting for GitHub authorization…')}`;
    } else {
      body = `<form id="account-sign-in">
        <label>${h(tr('Username'))}<input class="dialog-input" name="username" value="${h(username)}" autocomplete="username" autocapitalize="none" spellcheck="false" maxlength="32" required></label>
        <label>${h(tr('Password'))}<input type="password" class="dialog-input" name="password" autocomplete="${register ? 'new-password' : 'current-password'}" maxlength="256" required></label>
        ${status(messages[problem] || (register ? messages.invalid_request : ''))}
        <button class="primary-btn" type="submit"${busy ? ' disabled' : ''}>${h(tr(busy ? 'Starting sign-in…' : register ? 'Create a free account' : 'Sign in'))}</button>
        ${action('account-toggle', register ? 'I already have an account' : 'Create a free account', 'secondary-btn', busy)}
        ${action('account-start-github', 'Sign in with GitHub', 'secondary-btn', busy)}</form>`;
    }
    openDialog(header + body, session ? 'account' : 'login');
  }

  async function store(value) {
    if (platform === 'ios') await native.invoke('save_account_session', { session: value });
    else if (value) localStorage.setItem(KEY, JSON.stringify(value));
    else localStorage.removeItem(KEY);
  }

  async function activate(id) {
    if (!activateAccountLibrary(readLibrary(), id)) return;
    onLibraryChange();
    await persist();
  }

  async function finish(user, token) {
    if (!validAccount(user) || !TOKEN.test(token)) throw new Error('unavailable');
    const value = { origin: accountOrigin, user, token };
    await activate(user.id);
    await store(value);
    session = value;
    signedInOnLoad = false;
    flow = null;
    username = problem = '';
    register = false;
    dirty = true;
    lastSync = 0;
    gate();
    schedule(true);
  }

  async function beginSignIn(form) {
    if (session || flow || busy || !storageReady || !accountOrigin) return;
    const password = form?.elements.password.value;
    if (form) username = form.elements.username.value.trim().toLowerCase();
    problem = '';
    busy = true;
    redisplay();
    try {
      if (form) {
        if (!/^[a-z0-9_]{3,32}$/.test(username) || password.length < 10) throw new Error('invalid_request');
        const bytes = value => new TextEncoder().encode(value);
        const key = await crypto.subtle.importKey('raw', bytes(password), 'PBKDF2', false, ['deriveBits']);
        const bits = await crypto.subtle.deriveBits({
          name: 'PBKDF2', salt: bytes('Undertone v1:' + username), hash: 'SHA-256', iterations: 600000
        }, key, 256);
        const proof = Array.from(new Uint8Array(bits), b => b.toString(16).padStart(2, '0')).join('');
        const result = readAccountReply(await request(register ? 'register' : 'login', {
          method: 'POST', body: JSON.stringify({ username, proof })
        }));
        await finish(result.user, result.token);
        return;
      }
      const reply = await request('sign-in', { method: 'POST', body: '{}' });
      const data = readAccountReply(reply);
      if (!TOKEN.test(data.token || '') || !data.code || !data.expiresAt) throw new Error('unavailable');
      flow = data;
      signInTimer = setTimeout(pollSignIn, data.interval * 1000);
    } catch (error) {
      problem = Object.hasOwn(messages, error.message) ? error.message : 'unavailable';
    } finally {
      busy = false;
      redisplay();
    }
  }

  async function pollSignIn() {
    const current = flow;
    if (!current) return;
    let redraw = true;
    if (Date.now() >= current.expiresAt * 1000) {
      cancelSignIn();
      problem = 'sign_in_expired';
      redisplay();
      return;
    }
    try {
      const reply = await request('sign-in/poll', { token: current.token, method: 'POST' });
      const data = readAccountReply(reply);
      if (flow !== current) return;
      if (reply.status === 202) {
        redraw = Boolean(problem);
        problem = '';
        signInTimer = setTimeout(pollSignIn, Math.max(1, data.interval || current.interval) * 1000);
        return;
      }
      busy = true;
      try { await finish(data, current.token); }
      finally { busy = false; }
    } catch (error) {
      if (flow !== current && session?.token !== current.token) return;
      problem = Object.hasOwn(messages, error.message) ? error.message : 'unavailable';
      if (problem === 'sign_in_expired') flow = null;
      else if (flow) signInTimer = setTimeout(pollSignIn, Math.max(10, current.interval) * 1000);
    } finally {
      if (redraw) redisplay();
    }
  }

  function cancelSignIn() {
    if (busy) return;
    flow = null;
    problem = '';
    clearTimeout(signInTimer);
    redisplay();
  }

  async function clearSession(message = '') {
    clearTimeout(syncTimer);
    session = null;
    retryAt = retries = editStarted = 0;
    useBlocks = false;
    gate();
    lastSync = 0;
    problem = message;
    try { await store(null); }
    finally {
      await activate('');
      redisplay();
    }
  }

  function schedule(pull = false, delay = 0) {
    if (!session || !storageReady) return;
    remoteCheck ||= pull;
    clearTimeout(syncTimer);
    syncTimer = setTimeout(sync, Math.max(delay, retryAt - Date.now()));
  }

  async function sync() {
    const current = session;
    if (!current) return;
    if (Date.now() < retryAt) { schedule(true); return; }
    if (inSync) { syncQueued = true; return; }
    const id = current.user.id;
    const library = readLibrary();
    if (library.cloud?.active !== id) return;
    const saved = library.cloud.accounts[id];
    let initial = saved.base || accountSnapshot();
    let known;
    if (saved.base && saved.etag) {
      try { known = libraryRevision(saved.etag); } catch { /* Recover with a full pull. */ }
    }
    if (!remoteCheck && !fullPull && known && sameSnapshot(accountSnapshot(library), initial)) {
      dirty = false;
      editStarted = 0;
      return;
    }
    let pull = remoteCheck || !known || fullPull;
    remoteCheck = false;
    inSync = true;
    editStarted = 0;
    problem = '';
    // Timer-driven sync leaves the dialog controls and keyboard focus intact.
    updateSyncStatus();
    try {
      if (signedInOnLoad) {
        const identity = readAccountReply(await request('session', { token: current.token }));
        if (current !== session) return;
        if (identity.id !== id) throw new Error('signed_out');
        const profileChanged = current.user.owner !== identity.owner || current.user.navidrome !== identity.navidrome;
        current.user = identity;
        signedInOnLoad = false;
        if (profileChanged) {
          refreshPlayback();
          await store(current);
          if (current !== session) return;
          redisplay();
        }
      }
      // Persist an incoming revision independently of any outgoing write.
      // If the phone goes offline mid-upload, the local edits remain a diff
      // against this exact remote base on the next launch.
      async function checkpoint(base, etag, next) {
        const previousTag = saved.etag;
        const previousBase = saved.base;
        saved.etag = etag;
        saved.base = base;
        if (next) applyAccountSnapshot(readLibrary(), next);
        try {
          await persist();
        } catch (error) {
          saved.etag = previousTag;
          saved.base = previousBase;
          dirty = true;
          throw error;
        }
        initial = base;
        known = etag;
        if (next && current === session) onLibraryChange();
      }

      const send = etag => async (path, options) => {
        if (session !== current) throw new Error('signed_out');
        return request(path, { ...options, token: current.token, etag });
      };
      for (let attempt = 0; attempt < 2; attempt++) {
        if (pull) {
          const etagHint = fullPull ? undefined : known;
          fullPull = false;
          const reply = await request('library', { token: current.token, etag: etagHint });
          if (current !== session) return;
          if (reply.status === 412) continue;
          if (!reply.ok && reply.status !== 304) readAccountReply(reply);
          useBlocks = reply.headers.get('X-Library-Protocol') === 'blocks-v1' && !!globalThis.crypto?.subtle;
          if (reply.status !== 304) {
            const etag = libraryRevision(reply.headers.get('X-Library-Revision') || reply.headers.get('ETag'));
            if (!reply.text && etag !== '"0"') throw new Error('offline');
            const text = reply.headers.get('Content-Type')?.split(';')[0] === manifestType
              ? await pullBlocks(reply.text, initial, send(etag)) : reply.text;
            if (current !== session) return;
            const remote = decodeSnapshot(text);
            const local = accountSnapshot(readLibrary());
            const merged = mergeAccountSnapshots(initial, local, remote);
            dirty = !sameSnapshot(merged, remote);
            await checkpoint(remote, etag, sameSnapshot(local, merged) ? null : merged);
            if (current !== session) return;
          }
        }
        if (dirty) {
          const outgoing = accountSnapshot(readLibrary());
          if (!sameSnapshot(outgoing, initial)) {
            const reply = useBlocks ? await pushBlocks(outgoing, send(known)) :
              await send(known)('library', { method: 'PUT', body: encodeSnapshot(outgoing) });
            if (current !== session) return;
            if (reply.status === 412) { pull = true; continue; }
            if (!reply.ok) readAccountReply(reply);
            const etag = libraryRevision(reply.headers.get('X-Library-Revision') || reply.headers.get('ETag'));
            await checkpoint(outgoing, etag);
            if (current !== session) return;
          }
          // Re-read after the network and disk waits. A newer edit must never
          // be overwritten by the response for an earlier one.
          dirty = !sameSnapshot(accountSnapshot(readLibrary()), initial);
          if (dirty) schedule(false, EDIT_DELAY);
        }
        retryAt = retries = 0;
        lastSync = Date.now();
        return;
      }
      throw new Error('conflict');
    } catch (error) {
      if (current !== session) return;
      if (error.message === 'signed_out') await clearSession('signed_out');
      else {
        problem = Object.hasOwn(messages, error.message) && error.message !== 'unavailable' ? error.message : 'offline';
        // Focus, the poll timer and edits during a failed upload must not
        // defeat backoff. Pull before retrying in case the last commit landed.
        retryAt = Date.now() + (problem === 'offline' ? retryDelay(retries++) : 300000);
        remoteCheck = true;
        if (!document.hidden) schedule(true);
      }
    } finally {
      inSync = false;
      if (syncQueued) {
        syncQueued = false;
        schedule(remoteCheck, 400);
      }
      updateSyncStatus();
    }
  }

  async function start() {
    if (!accountOrigin) { open(); return; }
    let value;
    try {
      value = platform === 'ios' ? await native.invoke('load_account_session') : JSON.parse(localStorage.getItem(KEY));
    } catch {}
    if (value?.origin === accountOrigin && TOKEN.test(value.token || '') && validAccount(value.user)) {
      session = value;
      signedInOnLoad = true;
    }
    const library = readLibrary();
    const device = preferences();
    const owner = session?.user.id;
    // WebView storage may be missing even though this account has a saved
    // library. Absence isn't a delete: only an explicit [] clears the curves.
    const restore = owner && owner === library.cloud?.active && device.eqPresets === undefined
      ? library.preferences?.eqPresets ?? library.cloud.accounts[owner]?.base?.preferences?.eqPresets : undefined;
    if (restore) {
      device.eqPresets = restore;
      device.eq ??= library.preferences?.eq ?? library.cloud.accounts[owner]?.base?.preferences?.eq;
    }
    library.preferences = device;
    await activate(owner || '');
    if (restore) onLibraryChange();
    storageReady = true;
    gate();
    const check = () => {
      if (!document.hidden) schedule(true);
    };
    setInterval(check, POLL_INTERVAL);
    window.addEventListener('online', check);
    window.addEventListener('offline', updateSyncStatus);
    window.addEventListener('focus', check);
    window.addEventListener('pageshow', check);
    window.addEventListener('undertone-resume', check);
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) check();
      else if (dirty) { clearTimeout(syncTimer); void sync(); }
    });
    schedule(true);
  }

  return {
    open, start, refreshPlayback, submit: beginSignIn,
    get locked() { return !session; },
    async geniusHits({ artist, title }) {
      if (!session) return [];
      const reply = await request('genius', {
        method: 'POST', token: session.token, body: artist.slice(0, 350) + ' ' + title.slice(0, 350)
      });
      return readAccountReply(reply).hits;
    },
    changed: () => {
      dirty = true;
      editStarted ||= Date.now();
      schedule(false, Math.min(EDIT_DELAY, editStarted + MAX_EDIT_WAIT - Date.now()));
    },
    actions: {
      'account-github': () => native.invoke('github_sign_in'),
      'account-cancel': cancelSignIn,
      'account-sync': () => { retryAt = 0; fullPull = true; schedule(true); },
      'account-out': async () => {
        if (!session || busy) return;
        const current = session;
        busy = true;
        try {
          await clearSession();
          if (navigator.onLine) void request('session', { token: current.token, method: 'DELETE' }).catch(() => {});
        } finally {
          busy = false;
          redisplay();
        }
      },
      'account-toggle': () => { if (!busy) { register = !register; problem = ''; redisplay(); } },
      'account-start-github': () => beginSignIn(),
      'account-copy': async () => {
        const input = dialog.querySelector('[data-account-code]');
        if (!input) return;
        input.focus();
        input.select();
        try {
          await navigator.clipboard.writeText(input.value);
          toast('Code copied');
        } catch {
          if (document.execCommand('copy')) toast('Code copied');
        }
      }
    }
  };
}
