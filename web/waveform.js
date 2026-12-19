import { tr } from './i18n.js';

export function watchWaveform(dialog, audio, native, playing, nativeLevel) {
  const panel = dialog.querySelector('.visualizer');
  if (panel.dataset.bound) return;
  panel.dataset.bound = 'true';
  const canvas = panel.querySelector('canvas'), button = panel.querySelector('button');
  const ctx = canvas.getContext('2d');
  const history = new Float32Array(native ? 64 : 84);
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let visible = false, previous = 0, stroke, sent = false;
  function paint() {
    const { width, height } = canvas;
    if (!stroke) {
      const css = getComputedStyle(dialog);
      stroke = ctx.createLinearGradient(0,0,width,0);
      stroke.addColorStop(0, css.getPropertyValue('--second').trim());
      stroke.addColorStop(1, css.getPropertyValue('--accent').trim());
    }
    ctx.clearRect(0,0,width,height);
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 3.2;
    ctx.lineCap = 'round';
    ctx.beginPath();
    for (let i=0; i<history.length; i++) {
      const x = (i+.5)*width/history.length;
      const peak = Math.min(42,history[i]*62);
      ctx.moveTo(x, height/2-peak);
      ctx.lineTo(x, height/2+peak+.5);
    }
    ctx.stroke();
  }
  const styles = new MutationObserver(() => { stroke = null; });
  styles.observe(dialog, { attributes:true, attributeFilter:['style'] });
  const visibility = new IntersectionObserver(entries => { visible = entries[0].isIntersecting; });
  visibility.observe(panel);
  const timer = setInterval(() => {
    const open = panel.isConnected && dialog.open;
    const run = open && visible && !document.hidden && playing();
    if (native && sent !== run) {
      native.command('meter', String(run));
      sent = run;
    }
    if (!open) {
      clearInterval(timer);
      styles.disconnect();
      visibility.disconnect();
      return;
    }
    if (!run) return;
    let value = native ? nativeLevel() : audio.level ? audio.level() : audio.power;
    button.hidden = !(value < 0);
    if (!button.hidden) {
      button.disabled = value === -2;
      button.textContent = tr(button.disabled ? 'Unavailable' : 'Tap to enable');
      return;
    }
    if (Array.isArray(value)) {
      for (let i=0; i<history.length; i++) history[i] += (value[i]/100-history[i])*.42;
    } else {
      previous += ((value || 0)-previous)*.48;
      history.copyWithin(0,1);
      history[history.length-1] = previous;
    }
    paint();
  }, reduce ? 400 : 67);
  paint();
}
