import { escapeHTML as h } from './core.js';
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

const maxPresets = 64;
const maxName = 40;
export const validBands = bands => Array.isArray(bands) && bands.length === frequencies.length &&
  bands.every(v => Number.isFinite(v) && Math.abs(v) <= 12);
export const presetKey = item => item.name.normalize('NFKC').toLowerCase();

export function cleanPresets(items) {
  const unique = new Map();
  if (Array.isArray(items)) for (const item of items) {
    const name = typeof item?.name === 'string' && item.name.trim();
    if (!name || name.length > maxName || !validBands(item.bands)) continue;
    unique.set(presetKey({ name }), { name, bands: [...item.bands] });
    if (unique.size === maxPresets) break;
  }
  return [...unique.values()];
}

function read(key) {
  try { return JSON.parse(localStorage.getItem('undertone.' + key)); } catch { return null; }
}

export function equalizer(apply) {
  const saved = read('eq');
  let mine = cleanPresets(read('eqPresets'));
  let selected = saved?.selected;
  let custom = validBands(saved?.custom) ? saved.custom : [...presets.Flat];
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
    root.querySelectorAll('[data-saved]').forEach(btn => {
      const item = mine[btn.dataset.saved];
      btn.setAttribute('aria-pressed', item.name === selected && name === 'Custom' && item.bands.every((v, i) => v === values[i]));
    });
    root.querySelectorAll('[data-preset]').forEach(btn => btn.setAttribute('aria-pressed', btn.dataset.preset === name && !selected));
  }
  function change(root, live = false) {
    paint(root);
    clearTimeout(timer);
    localStorage.setItem('undertone.eq', JSON.stringify({ enabled, custom, name, selected }));
    // Record the account edit before a pending sync, close or suspend can
    // replace this editor. Only the audio output needs slider debouncing.
    window.dispatchEvent(new Event('preferences-changed'));
    timer = setTimeout(() => apply(enabled ? bands() : null), live ? 42 : 0);
  }
  function mount(root) {
    root.innerHTML = `<div class="eq-head"><b>${tr('Equalizer')}</b><button type="button" class="eq-reset">${tr('Reset')}</button>
      <input type="checkbox" class="switch eq-toggle" aria-label="${tr('Equalizer')}"></div>
      <div class="eq-graph"><svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        <defs><linearGradient id="eq-color" gradientUnits="userSpaceOnUse" x1="0" x2="100"><stop stop-color="var(--primary)"/><stop offset="1" stop-color="var(--second)"/></linearGradient></defs>
        <path data-curve fill="none" stroke="url(#eq-color)" stroke-width="2.7" vector-effect="non-scaling-stroke"/></svg>
        ${['60 Hz','230 Hz','910 Hz','3.6 kHz','14 kHz'].map((freq, i) => `<label class="eq-band"><output></output>
        <input type="range" min="-12" max="12" step=".5" data-index="${i}" aria-label="${freq}"><span>${freq}</span></label>`).join('')}</div>
      <div class="eq-presets">${[...Object.keys(presets), 'Custom'].map(p => `<button type="button" data-preset="${p}">${tr(p)}</button>`).join('')}</div>
      <div class="eq-personal">
        <div class="eq-head"><strong>${tr('My presets')}</strong><button type="button" class="eq-save">+ ${tr('Save preset')}</button></div>
        <form class="eq-editor" hidden>
          <input class="dialog-input" maxlength="${maxName}" autocomplete="off" required aria-label="${tr('Preset name')}" placeholder="${tr('Preset name')}">
          <div class="dialog-buttons"><button type="button" class="secondary-btn">${tr('Cancel')}</button><button type="submit" class="primary-btn"></button></div>
        </form>
        <div class="eq-presets eq-mine"></div>
      </div>`;
    const list = root.querySelector('.eq-mine');
    const form = root.querySelector('.eq-editor');
    const input = form.querySelector('input');
    const submit = form.querySelector('[type=submit]');
    const save = root.querySelector('.eq-save');
    const active = () => mine.find(item => item.name === selected);
    if (name !== 'Custom' || !active()?.bands.every((v, i) => v === custom[i])) selected = undefined;
    function renderList() {
      list.innerHTML = mine.map(({ name }, i) => `<div class="eq-chip">
        <button type="button" data-saved="${i}" title="${h(name)}">${h(name)}</button>
        <button type="button" data-remove="${i}" aria-label="${h(tr('Delete preset {name}', { name }))}">×</button></div>`).join('');
    }
    function closeEditor() {
      form.hidden = true;
      save.hidden = false;
      input.value = '';
    }
    function duplicate() {
      return mine.find(item => presetKey(item) === presetKey({ name: input.value.trim() }));
    }
    input.oninput = () => {
      const full = mine.length >= maxPresets && !duplicate();
      submit.disabled = full || !input.value.trim();
      submit.textContent = full ? tr('Preset limit reached') : duplicate() ? tr('Replace') : tr('Save');
    };
    save.onclick = () => {
      save.hidden = true;
      form.hidden = false;
      input.oninput();
      input.focus();
    };
    form.querySelector('.secondary-btn').onclick = () => { closeEditor(); save.focus(); };
    form.onsubmit = event => {
      event.preventDefault();
      if (submit.disabled) return;
      const prior = duplicate();
      selected = input.value.trim();
      custom = [...bands()];
      name = 'Custom';
      mine = [{ name: selected, bands: [...custom] }, ...mine.filter(item => item !== prior)];
      localStorage.setItem('undertone.eqPresets', JSON.stringify(mine));
      closeEditor();
      renderList();
      change(root);
      list.querySelector('[data-saved]').focus();
    };
    renderList();
    root.oninput = ({ target }) => {
      if (target.type === 'checkbox') enabled = target.checked;
      else if (target.type === 'range') {
        selected = undefined;
        custom = [...bands()];
        custom[target.dataset.index] = Number(target.value);
        name = 'Custom';
        enabled = true;
      } else return;
      change(root, target.type === 'range');
    };
    root.onclick = ({ target }) => {
      const { preset, saved, remove } = target.dataset;
      if (remove !== undefined) {
        if (!target.classList.contains('confirm')) {
          renderList();
          const button = list.querySelector(`[data-remove="${remove}"]`);
          button.classList.add('confirm');
          button.textContent = tr('Delete?');
          button.focus();
          button.onblur = () => { button.classList.remove('confirm'); button.textContent = '×'; };
          return;
        }
        if (mine[remove].name === selected) selected = undefined;
        mine.splice(Number(remove), 1);
        localStorage.setItem('undertone.eqPresets', JSON.stringify(mine));
        renderList();
        input.oninput();
      } else if (saved !== undefined) {
        selected = mine[saved].name;
        custom = [...mine[saved].bands];
        name = 'Custom';
        enabled = true;
      } else if (preset || target.classList.contains('eq-reset')) {
        selected = undefined;
        name = preset || 'Flat';
        if (preset) enabled = true;
        else custom = [...presets.Flat];
      } else return;
      change(root);
    };
    paint(root);
  }
  return { mount, get values() { return enabled ? bands() : null; } };
}
