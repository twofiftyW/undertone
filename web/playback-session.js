import { musicRequest, nativeRuntime } from './runtime.js';
import { tr } from './i18n.js';

// Let the provider recover in place before replacing a failed frame.
const RETRY_DELAYS = [10000, 20000];

function desktopCheck() {
  const box = document.createElement('dialog');
  const label = document.createElement('h3');
  label.textContent = tr('Verify playback with Monochrome');
  const status = document.createElement('p');
  status.setAttribute('role', 'status');
  const retry = document.createElement('button');
  retry.textContent = tr('Retry');
  retry.className = 'secondary-btn';
  const cancel = document.createElement('button');
  cancel.textContent = tr('Cancel');
  cancel.className = 'secondary-btn';
  box.className = 'playback-check';
  box.append(label, status, retry, cancel);
  document.body.append(box);
  return new Promise((resolve, reject) => {
    let frame, slowTimer, retryTimer;
    let retries = 0;
    let interactive = false;
    function stopTimers() {
      clearTimeout(slowTimer);
      clearTimeout(retryTimer);
      retryTimer = undefined;
    }
    function failed() {
      if (!box.open || retryTimer !== undefined) return;
      clearTimeout(slowTimer);
      const delay = RETRY_DELAYS[retries];
      if (interactive || !delay) {
        status.textContent = tr('Monochrome could not verify playback. Please try again.');
        return;
      }
      status.textContent = tr('Verification failed. Retrying in {seconds} seconds…', { seconds: delay / 1000 });
      retryTimer = setTimeout(() => {
        retries++;
        start();
      }, delay);
    }
    function start() {
      stopTimers();
      if (!box.open) return;
      interactive = false;
      status.textContent = tr('Loading verification…');
      frame?.remove();
      frame = document.createElement('iframe');
      frame.title = label.textContent;
      frame.width = 300;
      frame.height = 106;
      frame.style.border = 'none';
      frame.onerror = event => {
        if (event.currentTarget === frame) failed();
      };
      frame.src = 'https://monochrome.st/challenge';
      status.after(frame);
      slowTimer = setTimeout(() => { status.textContent = tr('Still waiting for verification. You can retry.'); }, 15000);
    }
    function receive(event) {
      if (!box.open || event.origin !== 'https://monochrome.st' || event.source !== frame.contentWindow ||
          event.data?.type !== 'monochrome-challenge') return;
      const { state, token } = event.data;
      if (state === 'error') failed();
      if (state === 'interactive') {
        interactive = true;
        stopTimers();
        status.textContent = '';
      }
      if (state === 'idle') interactive = false;
      if (state === 'done' && typeof token === 'string' && token.trim()) {
        stopTimers();
        resolve(token);
      }
    }
    window.addEventListener('message', receive);
    retry.onclick = () => {
      retries = 0;
      start();
    };
    cancel.onclick = () => box.close();
    box.onclose = () => {
      stopTimers();
      window.removeEventListener('message', receive);
      box.remove();
      reject(new Error(tr('Playback verification cancelled.')));
    };
    box.showModal();
    start();
  }).finally(() => box.close());
}

let active, pending, cached;

// Read local state while the library opens. Never start a challenge speculatively.
export function warmPlaybackSession() {
  if (!cached) cached = musicRequest('playback_session').then(value => {
    if (!active) active = value;
    if (!active && typeof document !== 'undefined') {
      const hint = document.createElement('link');
      hint.rel = 'preconnect';
      hint.href = 'https://monochrome.st';
      document.head.append(hint);
    }
  }).catch(() => { cached = null; });
  return cached;
}

export function sessionReady() {
  return active?.expires > Date.now() / 1000 + 60;
}

// A home server is optional for catalog tracks. Its search and staging must
// not hold the foreground player until a full network timeout.
export async function serverPreference(request, budget = 1200) {
  let timer;
  try {
    return await Promise.race([request(), new Promise(resolve => {
      timer = setTimeout(() => resolve(null), budget);
    })]);
  } catch { return null; }
  finally { clearTimeout(timer); }
}

export async function ensurePlaybackSession(force = false) {
  if (pending) return pending;
  pending = (async () => {
    if (!active && !force) await warmPlaybackSession();
    if (!force && sessionReady()) return active;
    const token = window.UndertoneDevice ? await nativeRuntime.invoke('playback_check') : await desktopCheck();
    active = await musicRequest('playback_session', { token });
    return active;
  })().finally(() => { pending = null; });
  return pending;
}

export async function catalogSource(operation, args) {
  if (args.source !== 'monochrome' || !/^\d{17,20}$/.test(args.id)) return musicRequest(operation, args);
  const { session } = await ensurePlaybackSession(args.force);
  const url = new URL('https://apiv2.monochrome.st/default/track/' + args.id);
  if (session) url.searchParams.set('s', session);
  return { url: url.href, format: 'flac', duration: args.track.duration };
}
