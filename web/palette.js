import { tr } from './i18n.js';

const defaults = { green: ['#57edbc','#a591ff'], blue: ['#6ccaff','#db87ff'], amoled: ['#e1e4ff','#92bcff'], gray: ['#ffb683','#ff779d'] };
const swatches = ['#fa5966','#ff9039','#ffca49','#9fe369','#57edbc','#42d1f6','#5689ff','#a591ff','#eb86ff','#ff72a7'];
const valid = hex => /^#[0-9a-f]{6}$/i.test(hex);
const rgb = hex => hex.slice(1).match(/../g).map(v => parseInt(v, 16));
export function hsv(hex) {
  const [r,g,b] = rgb(hex).map(v => v/255);
  const v = Math.max(r,g,b), d = v - Math.min(r,g,b);
  const hue = d === 0 ? 0 : v === r ? (g-b)/d : v === g ? 2+(b-r)/d : 4+(r-g)/d;
  return [(hue * 60 + 360) % 360, v ? d/v : 0, v];
}
export function toHex([h,s,v]) {
  return '#' + [5,3,1].map(n => {
    const k = (n + h/60) % 6;
    const c = v - v*s*Math.max(0, Math.min(k, 4-k, 1));
    return Math.round(c*255).toString(16).padStart(2,'0');
  }).join('');
}

export function palette(desktop) {
  const root = document.documentElement;
  let stored = {};
  try { stored = JSON.parse(localStorage.getItem('undertone.colors')) || {}; } catch {}
  let colors, glass = desktop && stored.glass === true;
  let saved = Array.isArray(stored.saved) ? stored.saved.filter(valid).slice(0,10) : [];
  function apply(reset = false) {
    colors = !reset && Array.isArray(stored.colors) && stored.colors.length === 2 && stored.colors.every(valid)
      ? stored.colors : [...defaults[root.dataset.theme]];
    const [r,g,b] = rgb(colors[0]);
    const light = (r*.299 + g*.587 + b*.114) > 154;
    root.style.setProperty('--primary', colors[0]);
    root.style.setProperty('--second', colors[1]);
    root.style.setProperty('--accent-rgb', [r,g,b].join(','));
    root.style.setProperty('--accent', light ? colors[0] : 'color-mix(in srgb, var(--primary) 55%, white)');
    root.style.setProperty('--on-accent', light ? '#091312' : '#101017');
    root.classList.toggle('glass', glass);
  }
  apply();
  function save() {
    stored = { colors, saved, glass };
    apply();
    localStorage.setItem('undertone.colors', JSON.stringify(stored));
  }
  function mount(el) {
    let index = 0, values = hsv(colors[index]);
    el.innerHTML = `<div class="color-pair">${['Primary','Secondary'].map((title,i) =>
      `<button type="button" data-color="${i}"><i></i>${tr(title)}</button>`).join('')}</div>
      <div class="picker" hidden>
        <div class="sv" tabindex="0" role="group" aria-label="${tr('Saturation and brightness')}"><i></i></div>
        <input class="hue" type="range" min="0" max="360" aria-label="${tr('Hue')}">
        <div class="hex-row"><label>HEX <input maxlength="7" spellcheck="false" aria-label="Hex"></label>
          <button type="button" class="save-color">+ ${tr('Save color')}</button></div>
        <div class="swatches"></div>
      </div>
      ${desktop ? `<label class="glass-row">Liquid Glass<input class="switch" type="checkbox" ${glass ? 'checked' : ''}></label>` : ''}`;
    const field = el.querySelector('.sv'), picker = el.querySelector('.picker');
    const hue = el.querySelector('.hue'), hex = el.querySelector('.hex-row input');
    const clamp = n => Math.min(1,Math.max(0,n));
    function paint() {
      el.querySelectorAll('[data-color]').forEach((btn,i) => {
        btn.querySelector('i').style.background = colors[i];
        btn.setAttribute('aria-expanded', i === index && !picker.hidden);
      });
      const [h,s,v] = values;
      field.style.setProperty('--h', h);
      field.firstChild.style.left = s*100 + '%';
      field.firstChild.style.top = (1-v)*100 + '%';
      hue.value = h;
      hex.value = colors[index].toUpperCase();
    }
    function chips() {
      el.querySelector('.swatches').innerHTML = [...new Set([...saved,...swatches])].map(c =>
        `<button type="button" data-swatch="${c}" aria-label="${c}" style="background:${c}"></button>`).join('');
    }
    function edit() { colors[index] = toHex(values); paint(); save(); }
    function choose(c) { values = hsv(c); edit(); }
    function point(e) {
      const rect = field.getBoundingClientRect();
      values[1] = clamp((e.clientX-rect.left)/rect.width);
      values[2] = clamp(1-(e.clientY-rect.top)/rect.height);
      edit();
    }
    field.onpointerdown = e => { field.setPointerCapture(e.pointerId); point(e); };
    field.onpointermove = e => { if (field.hasPointerCapture(e.pointerId)) point(e); };
    field.onkeydown = e => {
      if (!e.key.startsWith('Arrow')) return;
      e.preventDefault();
      const axis = ['ArrowUp','ArrowDown'].includes(e.key) ? 2 : 1;
      values[axis] = clamp(values[axis] + (['ArrowRight','ArrowUp'].includes(e.key) ? .02 : -.02));
      edit();
    };
    hue.oninput = () => { values[0] = Number(hue.value); edit(); };
    hex.onchange = () => { const c = '#' + hex.value.replace(/^#/,''); if (valid(c)) choose(c); else paint(); };
    el.onclick = e => {
      const button = e.target.closest('button');
      if (!button) return;
      if (button.dataset.color != null) {
        const i = Number(button.dataset.color);
        picker.hidden = i === index && !picker.hidden;
        index = i; values = hsv(colors[index]); paint();
      } else if (button.dataset.swatch) choose(button.dataset.swatch);
      else {
        saved = [...new Set([colors[index], ...saved])].slice(0,10);
        chips(); save();
      }
    };
    if (desktop) el.querySelector('.switch').onchange = e => { glass = e.target.checked; save(); };
    paint(); chips();
  }
  return { mount, reset() { apply(true); save(); } };
}
