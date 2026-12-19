import { tr } from './i18n.js';

export function watchWaveform(dialog, audio, native, playing, nativeLevel) {
  const panel = dialog.querySelector('.visualizer');
  if (panel.dataset.bound) return;
  panel.dataset.bound = 'true';
  const canvas = panel.querySelector('canvas'), button = panel.querySelector('button');
  const ctx = canvas.getContext('2d');
  const history = new Float32Array(64);
  const weights = Float32Array.from(history, (_, i) => {
    const x = i / (history.length - 1);
    return Math.sin(Math.PI * x) ** 2 * (.38 + .62 * Math.sin(4 * Math.PI * x) ** 2);
  });
  const amplitude = new Float32Array(history.length);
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
    const mid = height / 2, step = width / (history.length - 1);
    ctx.clearRect(0,0,width,height);
    ctx.fillStyle = stroke;
    ctx.fillRect(0, mid - 1, width, 2);
    // Fold the output around the centerline. The shoulders taper to a
    // hairline at both ends, with no synthetic motion during silence.
    for (let i=0; i<history.length; i++) {
      const level = Math.max(0, history[i]);
      amplitude[i] = Math.min(1, level * 1.65 + Math.sqrt(level) * .26) * weights[i] * (mid - 3);
    }
    function ribbon(scale, opacity) {
      ctx.globalAlpha = opacity;
      ctx.beginPath();
      ctx.moveTo(0, mid);
      for (let i=1; i<history.length; i++) ctx.lineTo(i*step, mid - scale*amplitude[i]);
      for (let i=history.length-1; i>=0; i--) ctx.lineTo(i*step, mid + scale*amplitude[i]);
      ctx.closePath();
      ctx.fill();
    }
    ribbon(1.11, .26);
    ribbon(1, .95);
    ctx.globalAlpha = 1;
  }
  const styles = new MutationObserver(() => { stroke = null; });
  styles.observe(dialog, { attributes:true, attributeFilter:['style'] });
  const visibility = new IntersectionObserver(entries => { visible = entries[0].isIntersecting; });
  visibility.observe(panel);
  let frame = 0, last = 0, phase = 0;
  const levels = new Float32Array(34);
  // Scroll history in real time. Sample density stays consistent at 60–240 Hz.
  function tick(now) {
    frame = 0;
    const run = visible && !document.hidden && playing() && dialog.open && panel.isConnected;
    if (native && sent !== run) {
      native.command('meter', String(run));
      sent = run;
    }
    if (!run) { last = 0; return; }
    const dt = last ? Math.min(100, now - last) : 16;
    last = now;

    const value = native ? nativeLevel() : audio.level ? audio.level() : audio.power;
    const unavailable = typeof value === "number" && value < 0;
    if (button.hidden === unavailable) button.hidden = !unavailable;
    if (unavailable) {
      button.disabled = value === -2;
      const label = tr(button.disabled ? 'Unavailable' : 'Tap to enable');
      if (button.textContent !== label) button.textContent = label;
      return;
    }
    if (!reduce) frame = requestAnimationFrame(tick);
    if (Array.isArray(value) || ArrayBuffer.isView(value)) {
      const blend = 1 - Math.exp(-dt / 90);
      for (let i=0; i<history.length; i++) history[i] += (value[i]/100-history[i])*blend;
    } else {
      // mpv supplies one output level per sample. Interpolate the history
      // outward from the live center so motion follows time, not frame count.
      previous += ((value || 0)-previous)*(1 - Math.exp(-dt / 48));
      if (!levels[0] && previous > 0) levels.fill(previous);
      phase += dt / 35;
      if (phase >= 1) {
        const count = Math.floor(phase);
        levels.copyWithin(count, 0);
        levels.fill(previous, 0, count);
        phase %= 1;
      }
      levels[0] = previous;
      for (let i=0; i<history.length; i++) {
        const offset = Math.max(0, Math.abs(i-31.5) - phase);
        const j = Math.floor(offset);
        history[i] = .7 * (levels[j] + (levels[j+1] - levels[j]) * (offset-j)) + .3 * previous;
      }
    }
    paint();
  }
  // Check for pause, visibility changes and dialog disposal when no frame is pending.
  const timer = setInterval(() => {
    if (!panel.isConnected || !dialog.open) {
      clearInterval(timer);
      cancelAnimationFrame(frame);
      if (sent) native.command('meter', 'false');
      styles.disconnect();
      visibility.disconnect();
    } else if (!frame) tick(performance.now());
  }, reduce ? 400 : 120);
  paint();
}
