// Replace legacy theme surfaces before the first paint, retaining custom colors.
const root = document.documentElement;
root.classList.add('auth-required');
try { localStorage.removeItem('undertone-theme'); } catch {}
const background = getComputedStyle(root).getPropertyValue('--bg').trim();
if (background) document.querySelector('meta[name="theme-color"]').content = background;
