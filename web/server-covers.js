// Private artwork stays out of track metadata, account snapshots and player queues.
// Share requests across visible rows, collages and the player. A desktop request
// launches a native helper, so limit concurrency even when scrolling quickly.
export function serverCovers(fetchCover) {
  const cache = new Map();
  const pending = new Map();
  const waiting = new Set();
  let generation = 0, active = 0;

  function pump() {
    while (active < 3 && waiting.size) {
      const node = waiting.values().next().value;
      waiting.delete(node);
      if (!node.isConnected) continue;
      const { remoteId, coverId } = node.dataset;
      const version = generation;
      load(remoteId, coverId).then(src => {
        if (!src || !node.isConnected || version !== generation) return;
        const image = new Image();
        image.alt = '';
        image.className = 'cover';
        image.onload = () => {
          if (node.isConnected && version === generation) node.replaceChildren(image);
        };
        image.src = src;
      });
    }
  }

  function load(remoteId, coverId = '') {
    const key = remoteId + ':' + coverId;
    if (cache.has(key)) return Promise.resolve(cache.get(key));
    if (pending.has(key)) return pending.get(key);
    const version = generation;
    active++;
    const request = fetchCover(remoteId, coverId).then(src => {
      if (version !== generation || !src) return;
      cache.set(key, src);
      if (cache.size > 48) cache.delete(cache.keys().next().value);
      return src;
    }).catch(() => {}).finally(() => {
      active--;
      if (version === generation) pending.delete(key);
      pump();
    });
    pending.set(key, request);
    return request;
  }

  const observer = new IntersectionObserver(entries => {
    for (const { target, isIntersecting } of entries) {
      if (isIntersecting) waiting.add(target);
      else waiting.delete(target);
    }
    pump();
  }, { rootMargin: '100px' });

  customElements.define('server-cover', class extends HTMLElement {
    connectedCallback() { observer.observe(this); }
    disconnectedCallback() { observer.unobserve(this); waiting.delete(this); }
  });

  function reset() {
    generation++;
    cache.clear();
    pending.clear();
    waiting.clear();
    observer.disconnect();
    document.querySelectorAll('server-cover').forEach(node => {
      node.textContent = '♪';
      observer.observe(node);
    });
  }
  return { load, reset };
}
