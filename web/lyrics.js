export const lyricProviders = [
  { id: 'karaoke', name: 'Better Lyrics + QQ Music', description: 'Karaoke highlighting by word or syllable when available. Some lyrics may be censored.' },
  { id: 'lrclib', name: 'LRCLIB', description: 'Time-synced lyrics that follow the song line by line.' },
  { id: 'genius', name: 'Genius', description: 'Plain lyrics without timing. Some songs require verification.' },
];

const defaultOrder = lyricProviders.map(p => p.id);

export function validLyricsOrder(order) {
  return Array.isArray(order) && order.length === defaultOrder.length && defaultOrder.every(id => order.includes(id));
}

export function lyricsSettingsValue() {
  let value;
  try { value = JSON.parse(globalThis.localStorage?.getItem('undertone.lyricsSources') || 'null'); } catch {}
  if (typeof value?.automatic === 'boolean' && validLyricsOrder(value.order)) return value;
  return { automatic: true, order: [...defaultOrder] };
}

export function lyricsOrder({ automatic, order } = lyricsSettingsValue()) {
  return automatic ? [...defaultOrder] : order;
}

function cleanField(value) {
  return typeof value === 'string' ? value.normalize('NFC').trim().replace(/\s+/gu, ' ') : '';
}

export function lyricsQuery(track) {
  const title = cleanField(track?.title);
  const credits = Array.isArray(track?.artists) ? track.artists : [];
  const artist = cleanField(track?.artist) || credits.map(person => cleanField(person?.name)).filter(Boolean).join(', ');
  if (!title || !artist || /^unknown artist$/i.test(artist) || (track.source === 'local' && artist === 'Your files')) return null;
  const album = cleanField(track.album?.title ?? track.album);
  const seconds = Number(track.duration);
  return { title, artist, album, duration: Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds) : 0 };
}

export function lyricsKey(track) {
  if (!track) return '';
  const id = track.id || track.remoteId || track.fileId;
  // A queue occurrence or a better duration estimate doesn't change the recording.
  if (id) return JSON.stringify(['id', track.source || '', String(id)]);
  const query = lyricsQuery(track);
  if (!query) return '';
  return JSON.stringify(['metadata', query.artist.toLowerCase(), query.title.toLowerCase(), query.album.toLowerCase(), query.duration]);
}

export function parseLrc(source) {
  if (typeof source !== 'string') return [];
  const timeline = new Map();
  let offset = 0;
  for (const raw of source.split(/\r\n?|\n/)) {
    const line = raw.trim();
    const shift = /^\[offset:\s*([+-]?\d{1,9})\s*\]$/i.exec(line);
    if (shift) { offset = Number(shift[1]); continue; }

    // One lyric can have multiple timestamps (a repeated chorus, for example).
    const prefix = /^(?:\[\d{1,3}:[0-5]\d(?:[.:]\d{1,3})?\]\s*)+/.exec(line)?.[0];
    if (!prefix) continue;
    const text = line.slice(prefix.length).replace(/<\d{1,3}:[0-5]\d(?:[.:]\d{1,3})?>/g, '').trim();
    for (const [, minutes, seconds, fraction = ''] of prefix.matchAll(/\[(\d+):(\d{2})(?:[.:](\d+))?\]/g)) {
      const ms = (Number(minutes) * 60 + Number(seconds)) * 1000 + Number(fraction.padEnd(3, '0'));
      if (!timeline.has(ms)) timeline.set(ms, new Set());
      if (text) timeline.get(ms).add(text);
    }
  }
  // Positive LRC offsets display the line earlier. A timestamp with no words
  // ends the highlight during instrumental passages and after the last lyric.
  return [...timeline].sort(([a], [b]) => a - b).map(([ms, texts]) => ({ time: (ms - offset) / 1000, text: [...texts].join('\n') }));
}

export function activeLyricIndex(lines, seconds) {
  if (!Number.isFinite(seconds)) return -1;
  let low = 0, high = lines.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (lines[mid].time <= seconds) low = mid + 1;
    else high = mid;
  }
  return low && lines[low - 1].text ? low - 1 : -1;
}

// Keep media time and the visual lead separate. Only lyrics and their
// tap targets use the lead. File timestamps and player controls stay exact.
export function lyricLead(provider) {
  try {
    const value = localStorage.getItem('undertone.lyricsLead');
    if (value != null && Number.isFinite(+value)) return Math.max(-2, Math.min(2, +value));
  } catch {}
  return provider === 'Better Lyrics' ? 0 : 1;
}

export function lyricPosition(position, elapsedMs, running, lead) {
  // Native samples arrive 150–500 ms apart. Never advance indefinitely on a stall.
  return position + lead + (running ? Math.min(550, Math.max(0, elapsedMs)) / 1000 : 0);
}

function lyricContent(record) {
  if (record.instrumental) return { kind: 'instrumental' };
  if (Array.isArray(record.timedLines)) {
    const timed = record.timedLines.filter(row => Number.isFinite(row?.time) && typeof row.text === 'string'
      && Array.isArray(row.words) && row.words.every(part => Array.isArray(part) &&
        Number.isFinite(part[0]) && Number.isFinite(part[1]) && part[1] > part[0] && typeof part[2] === 'string'));
    if (timed.length) return { kind: 'timed', lines: timed };
  }
  const lines = parseLrc(record.syncedLyrics);
  if (lines.some(line => line.text)) return { kind: 'timed', lines };
  const text = typeof record.plainLyrics === 'string' ? record.plainLyrics.replace(/\r\n?/g, '\n').trim() : '';
  return text ? { kind: 'plain', text } : { kind: 'missing' };
}

// A cache-only read never initiates a lookup.
export function createLyricsLoader(fetchLyrics) {
  const pending = new Map();
  return async function load(track, { cacheOnly = false, refreshSync = false } = {}) {
    const query = lyricsQuery(track);
    if (!query) return cacheOnly ? null : { kind: 'missing' };
    const key = lyricsKey(track);
    const order = lyricsOrder();
    const operation = JSON.stringify([key, order, cacheOnly, refreshSync]);
    if (!pending.has(operation)) {
      const request = Promise.resolve().then(() => fetchLyrics({ ...query, key, order, cacheOnly, refreshSync })).then(record => {
        if (!record) return cacheOnly ? null : { kind: 'missing' };
        const content = lyricContent(record);
        if (content.kind === 'missing') {
          if (record.geniusURL && record.matched) {
            content.geniusURL = record.geniusURL;
            content.matched = true;
          }
          if (record.reason === 'error') content.kind = 'error';
        }
        if (record.provider) content.provider = record.provider;
        if (record.copyright) content.copyright = record.copyright;
        if (record.storageFailed) content.storageFailed = true;
        if (record.refreshSync && ['timed', 'plain'].includes(content.kind)) content.refreshSync = true;
        return content;
      }).finally(() => pending.delete(operation));
      pending.set(operation, request);
    }
    return pending.get(operation);
  };
}

// The open reader follows playback. Switching songs or reopening the reader
// supersedes outstanding responses without interrupting the audio player.
export function createLyricsSession(load, view, saveText) {
  const confirmed = new Map();
  let trackKey = '', request = 0, lines = null, position = 0;
  let absence = '';

  let sampleTime = 0;
  function sync(seconds, sampled = performance.now()) {
    position = Number.isFinite(seconds) ? seconds : 0;
    sampleTime = sampled;
    if (lines && view.isOpen()) view.highlight(activeLyricIndex(lines, position), position, sampleTime);
  }

  async function open(track) {
    const ticket = ++request;
    const key = lyricsKey(track);
    if (trackKey !== key) absence = '';
    trackKey = key;
    lines = null;
    view.show(track);
    let result;
    // A provider failure should look like a miss, but reopening the player can retry it.
    try {
      result = absence && absence !== 'error' ? { kind: absence } : confirmed.get(trackKey) || await load(track);
    } catch { result = { kind: 'error' }; }
    if (ticket !== request) return;
    const hasWords = result.kind === 'timed' || result.kind === 'plain';
    absence = hasWords || (result.matched && result.geniusURL) ? '' : result.kind;
    view.availability?.(!absence);
    if (!view.isOpen()) return;
    view.render(result);
    if (result.refreshSync && globalThis.navigator?.onLine !== false) {
      // Keep offline lyrics visible while checking the preferred source.
      if (result.kind === 'timed') { lines = result.lines; sync(position, sampleTime); }
      try { result = await load(track, { refreshSync: true }); }
      catch { return; }
      if (ticket !== request || !view.isOpen() || !['timed', 'plain'].includes(result?.kind)) return;
      lines = null;
      view.render(result);
    }
    if (result.kind === 'timed') {
      lines = result.lines;
      sync(position, sampleTime);
    }
  }

  async function readGenius(openPage, track) {
    const ticket = request;
    const text = await openPage();
    if (ticket !== request || !view.isOpen() || typeof text !== 'string' || !text.trim()) return;
    const result = { kind: 'plain', provider: 'Genius', text };
    if (saveText && track) {
      try { result.storageFailed = (await saveText({ ...lyricsQuery(track), key: trackKey, confirmedText: text }))?.storageFailed; }
      catch { result.storageFailed = true; }
      if (ticket !== request || !view.isOpen()) return;
    }
    confirmed.set(trackKey, result);
    if (confirmed.size > 24) confirmed.delete(confirmed.keys().next().value);
    view.render(result);
  }

  function providerChanged(track) {
    ++request;
    confirmed.clear();
    absence = '';
    lines = null;
    view.availability?.(!!track);
    if (track && view.isOpen()) return open(track);
  }

  function trackChanged(track) {
    const key = lyricsKey(track);
    if (key === trackKey) return;
    trackKey = key;
    absence = '';
    view.availability?.(!!track);
    lines = null;
    position = 0;
    sampleTime = performance.now();
    ++request;
    if (!view.isOpen()) return;
    if (track) return open(track);
    view.close();
  }

  return { open, readGenius, trackChanged, providerChanged, sync, get unavailable() { return !!absence; }, get position() { return position; } };
}
