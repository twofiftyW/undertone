import { nativeRuntime } from './runtime.js';

import { iconNames } from './preferences.js';
export { iconNames };
const storageKey = 'undertone-app-icon';
let savedIcon = 'green';
let nativeIconKnown = false;
let writes = Promise.resolve();
let latestRequest = 0;

function validIcon(id) { return Object.hasOwn(iconNames, id) ? id : 'green'; }
export function appIconPath(id = document.documentElement.dataset.appIcon) {
  return `./icons/${validIcon(id)}.svg`;
}

function show(id) {
  document.documentElement.dataset.appIcon = id;
  const path = appIconPath(id);
  document.querySelector('link[rel="icon"]').setAttribute('href', path);
  for (const image of document.querySelectorAll('img[data-app-icon]')) image.setAttribute('src', path);
  for (const radio of document.querySelectorAll('input[name="app-icon"]')) {
    radio.checked = radio.value === id;
  }
}

function remember(id) {
  savedIcon = id;
  try { localStorage.setItem(storageKey, id); } catch {}
}

export async function restoreAppIcon() {
  const cached = localStorage.getItem(storageKey);
  show(validIcon(cached));
  if (nativeRuntime) {
    try {
      savedIcon = validIcon(await nativeRuntime.invoke('get_app_icon'));
      nativeIconKnown = true;
    } catch (error) { console.warn('Could not read the native app icon', error); }
  }
  await applyIcon(nativeIconKnown ? savedIcon : validIcon(cached));
  localStorage.removeItem('undertone-app-icon-preferences');
}

function applyIcon(id) {
  show(id);
  const request = ++latestRequest;
  const save = writes.then(async () => {
    if (request !== latestRequest) return;
    try {
      if (nativeRuntime && (!nativeIconKnown || savedIcon !== id)) {
        await nativeRuntime.invoke('set_app_icon', { id });
        nativeIconKnown = true;
      }
      remember(id);
    } catch (error) {
      if (nativeRuntime) {
        try { remember(validIcon(await nativeRuntime.invoke('get_app_icon'))); } catch {}
      }
      if (request === latestRequest) {
        show(savedIcon);
        throw error;
      }
    }
  });
  // A failed native change must not block the next radio selection.
  writes = save.catch(() => {});
  return save;
}

export function selectAppIcon(id) {
  if (!Object.hasOwn(iconNames, id)) return Promise.reject(new Error('Unknown app icon'));
  return applyIcon(id);
}
