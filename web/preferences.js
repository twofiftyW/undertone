import { validLyricsOrder } from './lyrics.js';
import { presets, cleanPresets, validBands } from './equalizer.js';
export const iconNames = { green: 'Green', blue: 'Blue', amoled: 'Black', gray: 'Gray', violet: 'Violet', coral: 'Coral', amber: 'Amber', rose: 'Rose', aurora: 'Aurora', sunset: 'Sunset', ice: 'Ice', lime: 'Lime' };

const color = value => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);
const within = (value, min, max) => Number.isFinite(value) && value >= min && value <= max;

// Only portable, explicitly validated fields belong in account data.
export function cleanPreferences(input = {}) {
  const result = {};
  if (!input) return result;
  if (color(input.primary)) result.primary = input.primary;
  if (color(input.secondary)) result.secondary = input.secondary;
  if (typeof input.glass === 'boolean') result.glass = input.glass;
  if (Array.isArray(input.saved)) result.saved = input.saved.filter(color).slice(0, 10);
  if (Array.isArray(input.eqPresets)) result.eqPresets = cleanPresets(input.eqPresets);
  const eq = input.eq;
  if (typeof eq?.name === 'string' && (Object.hasOwn(presets, eq.name) || eq.name === 'Custom') &&
      validBands(eq.custom)) {
    result.eq = { enabled: eq.enabled === true, name: eq.name, custom: eq.custom };
    if (eq.name === 'Custom' && result.eqPresets?.some(item => item.name === eq.selected && item.bands.every((v, i) => v === eq.custom[i]))) {
      result.eq.selected = eq.selected;
    }
  }
  if (typeof input.icon === 'string' && Object.hasOwn(iconNames, input.icon)) result.icon = input.icon;
  if (['en', 'ru'].includes(input.language)) result.language = input.language;
  if (typeof input.shuffle === 'boolean') result.shuffle = input.shuffle;
  if (['off', 'one', 'all'].includes(input.repeat)) result.repeat = input.repeat;
  if (typeof input.autoplay === 'boolean') result.autoplay = input.autoplay;
  if (within(input.scale, 80, 140)) result.scale = input.scale;
  const sources = input.lyricsSources;
  if (typeof sources?.automatic === 'boolean' && validLyricsOrder(sources.order)) {
    result.lyricsSources = { automatic: sources.automatic, order: [...sources.order] };
  }
  if (within(input.lead, -2, 2)) result.lead = input.lead;
  return result;
}

function read(key) {
  try { return JSON.parse(localStorage.getItem('undertone.' + key)); } catch { return null; }
}

export function preferences() {
  const palette = read('colors');
  return cleanPreferences({
    primary: palette?.colors?.[0], secondary: palette?.colors?.[1], glass: palette?.glass,
    saved: palette?.saved, eq: read('eq'), eqPresets: read('eqPresets'), scale: read('scale'), autoplay: read('autoplay'),
    shuffle: read('shuffle'), repeat: localStorage.getItem('undertone.repeat'),
    lyricsSources: read('lyricsSources'),
    lead: read('lyricsLead'), icon: localStorage.getItem('undertone-app-icon'),
    language: localStorage.getItem('undertone-language')
  });
}

export function storePreferences(value) {
  const p = cleanPreferences(value);
  function put(key, value) {
    if (value == null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  }
  put('undertone.colors', p.primary && p.secondary ? JSON.stringify({
    colors: [p.primary, p.secondary], saved: p.saved, glass: p.glass
  }) : null);
  put('undertone.eqPresets', JSON.stringify(p.eqPresets));
  put('undertone.eq', JSON.stringify(p.eq));
  put('undertone-language', p.language);
  put('undertone.autoplay', p.autoplay);
  put('undertone.shuffle', p.shuffle);
  put('undertone.repeat', p.repeat);
  put('undertone.scale', p.scale);
  put('undertone.lyricsSources', JSON.stringify(p.lyricsSources));
  put('undertone.lyricsLead', p.lead);
  setScale(p.scale);
}

export function setScale(value = read('scale')) {
  const scale = within(value, 80, 140) ? value : 100;
  document.documentElement.style.setProperty('--ui-scale', scale / 100);
  document.documentElement.classList.toggle('large-text', scale > 110);
  return scale;
}
