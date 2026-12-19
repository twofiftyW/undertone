// Group coloured pixels by hue so black borders and white lettering don't
// drown out an album's colours. Two shades also work for monochrome covers.
export function sampleCover(image) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 24;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) return null;
  context.drawImage(image, 0, 0, 24, 24);
  const { data } = context.getImageData(0, 0, 24, 24);
  return coverColors(data);
}

export function coverColors(data) {
  // Quantize once at 24x24. Keep the two most prominent distinct hues,
  // falling back to contrasting lightness on a monochromatic sleeve.
  const bins = new Map();
  for (let i = 0; i < data.length; i += 4) {
    if (data[i+3] < 128) continue;
    const r = data[i], g = data[i+1], b = data[i+2];
    const max = Math.max(r,g,b), min = Math.min(r,g,b), d = max - min;
    const hue = !d ? 0 : max === r ? (g-b)/d : max === g ? 2+(b-r)/d : 4+(r-g)/d;
    const h = Math.round((hue + 6) * 2) % 12 * 30;
    const l = (min + max) / 510;
    const sat = d ? d / (255 - Math.abs(max + min - 255)) : 0;
    const key = d < 18 ? 'gray' + Math.floor(l*4) : h;
    const bin = bins.get(key) || { h, s:0, l:0, score:0, n:0 };
    bin.n++;
    bin.s += d < 18 ? 0 : sat;
    bin.l += l;
    bin.score += d + (l < .08 || l > .92 ? .3 : 7);
    bins.set(key, bin);
  }
  const ranked = [...bins.values()].sort((a,b) => b.score - a.score);
  if (!ranked.length) return null;
  const first = ranked[0];
  const next = ranked.slice(1).find(bin => !bin.s || !first.s ||
    Math.min(Math.abs(bin.h-first.h),360-Math.abs(bin.h-first.h)) >= 60) || ranked[1] || first;
  const tone = bin => [bin.h, Math.round(100*bin.s/bin.n), Math.round(24 + 14*bin.l/bin.n)];
  return [...tone(first), ...tone(next)];
}

const storageKey = 'undertone.lyricsCoverColors.v2';
let palettes;

export function savedCoverColors(artwork) {
  if (!palettes) {
    try { palettes = new Map(JSON.parse(localStorage.getItem(storageKey) || '[]')); }
    catch { palettes = new Map(); }
  }
  const colors = palettes.get(artwork);
  return Array.isArray(colors) && colors.length === 6 && colors.every(Number.isFinite) ? colors : null;
}

export function rememberCoverColors(artwork, colors) {
  if (!/^https?:\/\//i.test(artwork) || artwork.length > 2048) return;
  palettes.set(artwork, colors);
  if (palettes.size > 64) palettes.delete(palettes.keys().next().value);
  try { localStorage.setItem(storageKey, JSON.stringify([...palettes])); } catch { /* Use the palette for this session. */ }
}
