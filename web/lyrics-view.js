import { activeLyricIndex, lyricLead, lyricPosition } from './lyrics.js';
import { formatTime } from './core.js';
import { tr } from './i18n.js';
import { lyricsLayout, showLyricsTrack } from './lyrics-layout.js';

const notices = {
  loading: 'Loading lyrics…',
  error: 'Couldn’t load lyrics. Check your connection and try again.',
};

export function createLyricsView({ dialog, openDialog, closeDialog, seekPlayback, mediaTime }) {
  const isOpen = () => dialog.open && dialog.dataset.kind === 'lyrics';
  const find = selector => dialog.querySelector(selector);
  let scroller, follow, seek, elapsed, durationLabel, play, resize;
  let rows = [], active = -1, tabStop, following = true;
  let length = 0, loading = false, scrubbing = false;

  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)');
  let lines = [], segments = [], anchor = 0, sampled = 0, frame = 0, running = false;
  let lead = 0, visible = true;

  function paintWords(now) {
    frame = 0;
    if (!isOpen() || !lines.length || document.hidden || !visible) return;
    const age = now - sampled;
    const advancing = running && !scrubbing && !reduce.matches;
    const live = advancing && mediaTime ? mediaTime() : NaN;
    const position = Number.isFinite(live) ? live + lead : lyricPosition(anchor, age, advancing, lead);
    selectLine(activeLyricIndex(lines, position));
    if (advancing && age < 550) frame = requestAnimationFrame(paintWords);
    for (const { span, start, end } of segments[active] || []) {
      const percent = Math.round(Math.max(0, Math.min(1, (position - start) / (end - start))) * 1000) / 10;
      if (span.fill === percent) continue;
      span.fill = percent;
      span.style.setProperty('--sung', percent + '%');
    }
  }

  function center(row, animate) {
    if (!row || !scroller.clientHeight) return;
    const viewport = scroller.getBoundingClientRect();
    const line = row.getBoundingClientRect();
    const distance = line.top - viewport.top - Math.max(0, (viewport.height - line.height) / 2);
    if (Math.abs(distance) < 1) return;
    const smooth = animate && Math.abs(distance) < viewport.height * 1.5 && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    scroller.scrollTo({ top: scroller.scrollTop + distance, behavior: smooth ? 'smooth' : 'auto' });
  }

  function setTabStop(row) {
    if (!row || row === tabStop) return;
    if (tabStop) tabStop.tabIndex = -1;
    tabStop = row;
    row.tabIndex = 0;
  }

  function readManually() {
    if (!following || !rows.length) return;
    following = false;
    scroller.classList.add('reading-manually');
    follow.hidden = false;
    scroller.scrollTo({ top: scroller.scrollTop, behavior: 'auto' });
  }

  function resumeFollowing() {
    following = true;
    scroller.classList.remove('reading-manually');
    follow.hidden = true;
    const row = rows[active] || tabStop;
    setTabStop(row);
    center(row, true);
    (row || scroller).focus({ preventScroll: true });
  }

  function bindScroller() {
    scroller.addEventListener('wheel', readManually, { passive: true });
    scroller.addEventListener('touchmove', readManually, { passive: true });
    scroller.addEventListener('pointerdown', event => {
      if (event.target === scroller && event.pointerType === 'mouse') readManually();
    });
    scroller.addEventListener('keydown', event => {
      const row = event.target.closest('.lyrics-line');
      if (!row) return;
      let next;
      switch (event.key) {
        case 'ArrowUp': next = row.previousElementSibling; break;
        case 'ArrowDown': next = row.nextElementSibling; break;
        case 'Home': next = scroller.firstElementChild; break;
        case 'End': next = scroller.lastElementChild; break;
        case 'PageDown': case 'PageUp': readManually(); return;
        default: return;
      }
      event.preventDefault();
      if (!next) return;
      readManually();
      setTabStop(next);
      next.focus({ preventScroll: true });
      center(next, false);
    });
    scroller.addEventListener('click', event => {
      const row = event.target.closest('.lyrics-line');
      if (!row || !seekPlayback(Math.max(0, Number(row.dataset.time) - lead))) return;
      // A tap can target the current line after manual scrolling, too.
      following = true;
      scroller.classList.remove('reading-manually');
      follow.hidden = true;
      setTabStop(row);
      center(row, true);
    });
    follow.addEventListener('click', resumeFollowing);
  }

  function rangePosition() { return Number(seek.value) / Number(seek.max) * length; }
  function paintRange() {
    seek.style.setProperty('--fill', (Number(seek.value) / Number(seek.max) * 100) + '%');
    seek.setAttribute('aria-valuetext', formatTime(rangePosition()) + ' / ' + formatTime(length));
  }

  function show(track) {
    if (!isOpen()) {
      openDialog(lyricsLayout(), 'lyrics');
      scroller = find('.lyrics-scroll');
      follow = find('.lyrics-follow');
      follow.textContent = tr('Back to current line');
      seek = find('.lyrics-seek');
      elapsed = find('.lyrics-elapsed');
      durationLabel = find('.lyrics-duration');
      play = find('.lyrics-play');
      visible = true;
      bindScroller();
      seek.addEventListener('input', () => {
        scrubbing = true;
        elapsed.textContent = formatTime(rangePosition());
        paintRange();
      });
      seek.addEventListener('change', () => {
        scrubbing = false;
        seekPlayback(rangePosition());
      });
      seek.addEventListener('pointerup', () => { scrubbing = false; });
      seek.addEventListener('pointercancel', () => { scrubbing = false; });
      seek.addEventListener('blur', () => { scrubbing = false; });
      if (window.ResizeObserver) {
        resize?.disconnect();
        resize = new ResizeObserver(([entry]) => {
          visible = entry.contentRect.height > 0;
          if (!isOpen() || !visible) return;
          if (!frame) paintWords(performance.now());
          if (following) center(rows[active], false);
        });
        resize.observe(scroller);
      }
    }
    scrubbing = false;
    showLyricsTrack(dialog, track);
    render({ kind: 'loading' });
  }

  function availability(enabled) {
    document.querySelector('#lyrics-toggle').disabled = !enabled;
    if (!isOpen()) return;
    const button = find('.reader-toggle');
    button.disabled = !enabled;
    find('.lyrics-stage').classList.toggle('no-lyrics', !enabled);
    if (!enabled) {
      dialog.classList.remove('reading');
      button.querySelector('span').textContent = tr('Lyrics');
    }
  }

  function render({ kind, lines: timeline, text, storageFailed, provider, copyright, geniusURL, matched, reason }) {
    if (!isOpen()) return;
    const status = find('.lyrics-status');
    const load = find('.lyrics-load');
    const note = find('.lyrics-note');
    const hasLyrics = kind === 'timed' || kind === 'plain';
    cancelAnimationFrame(frame);
    frame = 0;
    lines = timeline || [];
    lead = lyricLead(provider);
    segments = [];
    rows = [];
    active = -1;
    tabStop = null;
    following = true;
    scroller.classList.remove('reading-manually');
    follow.hidden = true;
    status.textContent = notices[kind] ? tr(notices[kind]) : '';
    status.hidden = !status.textContent;
    load.hidden = kind !== 'error';
    if (!load.hidden) load.textContent = tr('Retry');
    note.textContent = storageFailed ? tr('Couldn’t save lyrics for offline use.') : '';
    note.hidden = !storageFailed;
    scroller.replaceChildren();
    scroller.dataset.kind = kind;
    scroller.hidden = !hasLyrics;
    scroller.tabIndex = kind === 'timed' ? -1 : 0;
    find('.lyrics-footer').hidden = !hasLyrics;
    find('.lyrics-credit').textContent = [provider, copyright].filter(Boolean).join(' · ');
    const genius = find('.genius-link');
    genius.hidden = !geniusURL || !matched;
    find('.lyrics-config').hidden = kind !== 'error';
    if (!genius.hidden) {
      status.hidden = false;
      if (reason === 'page') status.textContent = tr('Continue on Genius to load the lyrics here.');
      genius.dataset.url = geniusURL;
      genius.textContent = tr(matched ? 'Continue with Genius' : 'Search Genius');
    }

    if (kind === 'timed') {
      const fragment = document.createDocumentFragment();
      rows = lines.map((line, index) => {
        if (!line.text) return null;
        const row = document.createElement('button');
        row.type = 'button';
        row.className = 'lyrics-line';
        row.dir = 'auto';
        row.tabIndex = -1;
        row.dataset.lineIndex = String(index);
        row.dataset.time = String(line.time);
        if (line.words?.length) {
          segments[index] = line.words.map(([start, end, text]) => {
            const span = document.createElement('span');
            span.className = 'lyric-word';
            span.textContent = text;
            row.append(span);
            return { span, start, end };
          });
        } else row.textContent = line.text;
        row.setAttribute('aria-label', formatTime(line.time) + ' · ' + line.text);
        fragment.append(row);
        return row;
      });
      setTabStop(fragment.firstElementChild);
      scroller.append(fragment);
    } else if (kind === 'plain') {
      const plain = document.createElement('p');
      plain.className = 'lyrics-plain';
      plain.dir = 'auto';
      plain.textContent = text;
      scroller.append(plain);
    }
    scroller.scrollTop = 0;
  }

  function highlight(_index, position, sampleTime) {
    if (!isOpen()) return;
    anchor = position;
    sampled = sampleTime;
    if (!frame) paintWords(performance.now());
  }

  function selectLine(index) {
    if (active === index) return;
    const old = active;
    rows[old]?.removeAttribute('aria-current');
    active = index;
    const row = rows[index];
    if (!row) return;
    row.setAttribute('aria-current', 'true');
    if (following) {
      if (!scroller.contains(document.activeElement)) setTabStop(row);
      center(row, old !== -1);
    }
  }

  function playback(playing, busy) {
    if (!isOpen()) return;
    loading = busy;
    const wasRunning = running;
    running = playing && !busy;
    if (wasRunning && !running) {
      anchor = mediaTime ? mediaTime() : lyricPosition(anchor, performance.now() - sampled, true, 0);
      sampled = performance.now();
    }
    if (!frame && lines.length) paintWords(performance.now());
    play.querySelector('use').setAttribute('href', playing ? '#i-pause' : '#i-play');
    play.setAttribute('aria-label', tr(playing ? 'Pause' : 'Play'));
    play.setAttribute('aria-busy', String(busy));
    seek.disabled = loading || !length;
  }

  function progress(position, duration) {
    if (!isOpen()) return;
    const durationChanged = duration !== length;
    length = duration;
    if (seek.disabled !== (loading || !length)) seek.disabled = loading || !length;
    const total = formatTime(duration);
    if (durationLabel.textContent !== total) durationLabel.textContent = total;
    if (scrubbing) return;
    const time = formatTime(position);
    if (elapsed.textContent !== time) elapsed.textContent = time;
    const value = String(length ? Math.round(Math.min(1, Math.max(0, position / length)) * Number(seek.max)) : 0);
    if (seek.value !== value || durationChanged || !seek.hasAttribute('aria-valuetext')) {
      seek.value = value;
      paintRange();
    }
  }

  return { show, render, availability, highlight, playback, progress, isOpen, close() { if (isOpen()) closeDialog(); } };
}
