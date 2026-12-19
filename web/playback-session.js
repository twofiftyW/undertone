import { musicRequest, nativeRuntime } from './runtime.js';
import { tr } from './i18n.js';

function desktopCheck() {
  const box = document.createElement('dialog');
  const label = document.createElement('h3');
  label.textContent = tr('Verify playback with Monochrome');
  const frame = document.createElement('iframe');
  frame.title = label.textContent;
  frame.src = 'https://monochrome.st/challenge';
  frame.width = 300;
  frame.height = 80;
  frame.style.border = 'none';
  const cancel = document.createElement('button');
  cancel.textContent = tr('Cancel');
  cancel.className = 'secondary-btn';
  box.className = 'playback-check';
  box.append(label, frame, cancel);
  document.body.append(box);
  return new Promise((resolve, reject) => {
    const fail = () => reject(new Error(tr('Monochrome could not verify playback. Please try again.')));
    function receive(event) {
      if (event.origin !== 'https://monochrome.st' || event.source !== frame.contentWindow ||
          event.data?.type !== 'monochrome-challenge') return;
      if (event.data.state === 'error') fail();
      if (event.data.state === 'done' && event.data.token) resolve(event.data.token);
    }
    const timer = setTimeout(fail, 60000);
    window.addEventListener('message', receive);
    cancel.onclick = () => box.close();
    box.onclose = () => {
      clearTimeout(timer);
      window.removeEventListener('message', receive);
      box.remove();
      fail();
    };
    box.showModal();
  }).finally(() => box.close());
}

let active, pending;
export async function ensurePlaybackSession(force = false) {
  if (pending) return pending;
  pending = (async () => {
    if (!active && !force) active = await musicRequest('playback_session');
    if (!force && active?.expires > Date.now() / 1000 + 90) return active;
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
