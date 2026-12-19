// Runs in the separate Genius browser. Only plain text crosses into the player.
(() => {
  if (location.origin !== 'https://genius.com' || !location.pathname.endsWith('-lyrics')) return '';
  const blocks = document.querySelectorAll('[data-lyrics-container="true"]');
  const lines = Array.from(blocks, block => {
    const copy = block.cloneNode(true);
    copy.querySelectorAll('[data-exclude-from-selection],[aria-hidden=true],button,svg,script,style,noscript').forEach(el => el.remove());
    copy.querySelectorAll('br').forEach(el => el.replaceWith('\n'));
    return copy.textContent.trim();
  });
  const text = lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return text.length <= 48000 ? text : '';
})()
