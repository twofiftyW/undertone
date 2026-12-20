import { tr } from './i18n.js';

export const frequencies = [60, 230, 910, 3600, 14000];
export const presets = {
  Flat: [0,0,0,0,0], 'Bass boost': [6,4,0,0,1], Voice: [-3,-1,4,3,0],
  Rock: [4,2,-2,3,5], Pop: [-1,2,4,2,-1], Electronic: [5,2,-2,2,4],
  Jazz: [3,0,1,2,3], 'Treble boost': [0,0,1,4,6], 'Less bass': [-6,-3,0,0,0]
};

export function curve(bands) {
  const y = i => 50 - bands[i] * 50 / 12;
  let path = 'M0 ' + y(0) + ' H10';
  for (let i = 1; i < bands.length; i++) {
    const x = i * 20;
    path += ' C' + x + ' ' + y(i-1) + ' ' + x + ' ' + y(i) + ' ' + (x+10) + ' ' + y(i);
  }
  return path + ' H100';
}

export function equalizer(apply) {
  let saved;
  try { saved = JSON.parse(localStorage.getItem('undertone.eq')); } catch {}
  const valid = bands => Array.isArray(bands) && bands.length === 5 && bands.every(v => Number.isFinite(v) && Math.abs(v) <= 12);
  let custom = valid(saved?.custom) ? saved.custom : [...presets.Flat];
  let name = Object.hasOwn(presets, saved?.name) ? saved.name : saved?.name === 'Custom' ? 'Custom' : 'Flat';
  let enabled = saved?.enabled === true;
  const bands = () => name === 'Custom' ? custom : presets[name];
  let timer;
  function paint(root) {
    const values = bands();
    root.querySelector('.eq-toggle').checked = enabled;
    root.querySelector('.eq-graph').classList.toggle('bypass', !enabled);
    root.querySelector('path[data-curve]').setAttribute('d', curve(values));
    root.querySelectorAll('.eq-band').forEach((band, i) => {
      band.querySelector('output').textContent = (values[i] > 0 ? '+' : '') + values[i];
      const input = band.querySelector('input');
      input.value = values[i];
      input.setAttribute('aria-valuetext', values[i] + ' dB');
    });
    root.querySelectorAll('[data-preset]').forEach(btn => btn.setAttribute('aria-pressed', btn.dataset.preset === name));
  }
  function change(root, live = false) {
    paint(root);
    clearTimeout(timer);
    timer = setTimeout(() => {
      localStorage.setItem('undertone.eq', JSON.stringify({ enabled, custom, name }));
      window.dispatchEvent(new Event('preferences-changed'));
      apply(enabled ? bands() : null);
    }, live ? 42 : 0);
  }
  function mount(root) {
    root.innerHTML = `<div class="eq-head"><b>${tr('Equalizer')}</b><button type="button" class="eq-reset">${tr('Reset')}</button>
      <input type="checkbox" class="switch eq-toggle" aria-label="${tr('Equalizer')}"></div>
      <div class="eq-graph"><svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        <defs><linearGradient id="eq-color" gradientUnits="userSpaceOnUse" x1="0" x2="100"><stop stop-color="var(--primary)"/><stop offset="1" stop-color="var(--second)"/></linearGradient></defs>
        <path data-curve fill="none" stroke="url(#eq-color)" stroke-width="2.7" vector-effect="non-scaling-stroke"/></svg>
        ${['60 Hz','230 Hz','910 Hz','3.6 kHz','14 kHz'].map((freq, i) => `<label class="eq-band"><output></output>
        <input type="range" min="-12" max="12" step=".5" data-index="${i}" aria-label="${freq}"><span>${freq}</span></label>`).join('')}</div>
      <div class="eq-presets">${[...Object.keys(presets), 'Custom'].map(p => `<button type="button" data-preset="${p}">${tr(p)}</button>`).join('')}</div>`;
    root.oninput = ({ target }) => {
      if (target.type === 'checkbox') enabled = target.checked;
      else {
        custom = [...bands()];
        custom[target.dataset.index] = Number(target.value);
        name = 'Custom';
        enabled = true;
      }
      change(root, target.type === 'range');
    };
    root.onclick = ({ target }) => {
      if (target.dataset.preset) { name = target.dataset.preset; enabled = true; }
      else if (target.classList.contains('eq-reset')) { name = 'Flat'; custom = [...presets.Flat]; }
      else return;
      change(root);
    };
    paint(root);
  }
  return { mount, get values() { return enabled ? bands() : null; } };
}
