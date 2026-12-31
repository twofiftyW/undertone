const COMMIT_DISTANCE = 68;

export function swipeToQueue(view, add) {
  let gesture;
  let suppressClick;

  function end(event, commit = false) {
    if (gesture?.pointer !== event.pointerId) return;
    const { row, distance, horizontal } = gesture;
    gesture = null;
    row.classList.remove('swiping', 'swipe-ready');
    row.style.removeProperty('--swipe-offset');
    if (!horizontal) return;
    suppressClick = { row, until: globalThis.performance.now() + 350 };
    if (commit && distance >= COMMIT_DISTANCE && row.isConnected) add(row.dataset.trackId);
  }

  view.addEventListener('pointerdown', event => {
    if (!event.isPrimary || event.pointerType !== 'touch') return;
    const row = event.target.closest('.track-row[data-track-id]:not(.unmatched-row)');
    if (!row || event.target.closest('.row-actions, .row-source, .artist-link')) return;
    suppressClick = null;
    gesture = { row, pointer: event.pointerId, x: event.clientX, y: event.clientY, distance: 0, horizontal: false };
  });
  view.addEventListener('pointermove', event => {
    if (gesture?.pointer !== event.pointerId) return;
    const { row } = gesture;
    const dx = event.clientX - gesture.x;
    const dy = Math.abs(event.clientY - gesture.y);
    if (!gesture.horizontal) {
      if ((dy > 10 && dy >= Math.abs(dx)) || dx < -12 || !row.isConnected) { gesture = null; return; }
      if (dx < 12 || dx < dy * 1.3) return;
      gesture.horizontal = true;
      row.classList.add('swiping');
      row.setPointerCapture(event.pointerId);
    }
    gesture.distance = dx;
    row.classList.toggle('swipe-ready', dx >= COMMIT_DISTANCE);
    row.style.setProperty('--swipe-offset', `${Math.max(0, Math.min(100, dx))}px`);
  });
  view.addEventListener('pointerup', event => end(event, true));
  view.addEventListener('pointercancel', event => end(event));
  // Touch initially captures on the child button. Moving capture to the row is not cancellation.
  view.addEventListener('lostpointercapture', event => { if (event.target === gesture?.row) end(event); });
  view.addEventListener('click', event => {
    if (event.detail && suppressClick && globalThis.performance.now() < suppressClick.until && suppressClick.row.contains(event.target)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      suppressClick = null;
    }
  }, true);
}

// Both player surfaces use two-way transport, independent of the library's add gesture.
export function swipePlayer(area, canSkip, skip) {
  let touch, suppressUntil = 0;
  function finish(event, commit = false) {
    if (!touch || (event && touch.id !== event.pointerId)) return;
    const { x, y, horizontal } = touch;
    touch = null;
    area.classList.remove('scrubbing-track', 'skip-ready');
    area.style.removeProperty('--track-shift');
    area.removeAttribute('data-skip');
    if (!horizontal) return;
    suppressUntil = performance.now() + 400;
    if (!commit || !canSkip()) return;
    const dx = event.clientX - x;
    if (Math.abs(dx) >= Math.max(COMMIT_DISTANCE, Math.abs(event.clientY - y) * 1.4)) skip(Math.sign(dx));
  }
  area.addEventListener('pointerdown', event => {
    if (event.pointerType !== 'touch') return;
    if (!event.isPrimary) { finish(); return; }
    suppressUntil = 0;
    if (!canSkip() || event.target.closest('#now-like, .stage-like')) return;
    touch = { id: event.pointerId, x: event.clientX, y: event.clientY };
  });
  area.addEventListener('pointermove', event => {
    if (touch?.id !== event.pointerId) return;
    const dx = event.clientX - touch.x, dy = Math.abs(event.clientY - touch.y);
    if (!touch.horizontal) {
      if (dy > 10 && dy >= Math.abs(dx)) { finish(event); return; }
      if (Math.abs(dx) < Math.max(12, dy * 1.4)) return;
      touch.horizontal = true;
      area.setPointerCapture(event.pointerId);
      area.classList.add('scrubbing-track');
    }
    area.dataset.skip = dx < 0 ? 'previous' : 'next';
    area.classList.toggle('skip-ready', Math.abs(dx) >= COMMIT_DISTANCE);
    area.style.setProperty('--track-shift', `${Math.max(-80, Math.min(80, dx * .8))}px`);
  });
  area.addEventListener('pointerup', event => finish(event, true));
  area.addEventListener('pointercancel', event => finish(event));
  area.addEventListener('lostpointercapture', event => { if (event.target === area) finish(event); });
  area.addEventListener('click', event => {
    if (event.detail && performance.now() < suppressUntil) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  }, true);
}
