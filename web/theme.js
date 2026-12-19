// Restore the base of older installations before first paint. The two
// editable accents are restored separately by palette.js.
(() => {
  let saved;
  try { saved = localStorage.getItem('undertone-theme'); } catch {}
  const root = document.documentElement;
  root.dataset.theme = ['blue', 'amoled', 'gray'].includes(saved) ? saved : 'green';
  const background = getComputedStyle(root).getPropertyValue('--bg').trim();
  if (background) document.querySelector('meta[name="theme-color"]').content = background;
})();
