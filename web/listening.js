// Use device-local calendar dates, not fixed 24-hour or 30-day offsets.
export function dateKey(date) {
  const two = n => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${two(date.getMonth()+1)}-${two(date.getDate())}`;
}
function shift(date, days) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
}
function nextMonth(date) {
  const end = new Date(date.getFullYear(), date.getMonth() + 2, 0);
  end.setDate(Math.min(date.getDate(), end.getDate()));
  return end;
}
export function weeks(now = new Date()) {
  const monday = shift(now, -(now.getDay() + 6) % 7);
  const list = [];
  for (let start = monday; nextMonth(shift(start, 7)) > now; start = shift(start, -7)) {
    list.push({ key: dateKey(start), start, end: shift(start, 6),
      days: Array.from({ length: 7 }, (_, i) => shift(start, i)) });
  }
  return list;
}

export function summarize(rows, week) {
  const songs = new Map(), artists = new Map();
  const days = week.days.map(dateKey), daily = Array(7).fill(0);
  for (const row of rows) {
    const i = days.indexOf(row.day);
    if (i < 0 || !Number.isFinite(row.ms) || row.ms <= 0) continue;
    daily[i] += row.ms;
    const track = songs.get(row.id) || { ...row, ms: 0 };
    track.ms += row.ms;
    songs.set(row.id, track);
    const name = (row.primary || row.artist || '').trim();
    if (!name) continue;
    const key = name.normalize().toLowerCase();
    const artist = artists.get(key) || { name, ms: 0 };
    artist.ms += row.ms;
    artist.artwork ||= row.portrait;
    artist.artistId ||= row.artistId;
    artist.catalogArtist ||= row.catalogArtist;
    artists.set(key, artist);
  }
  const rank = map => [...map.values()].sort((a,b) => b.ms - a.ms);
  return { ...week, ms: daily.reduce((a,b) => a+b, 0), daily, songs: rank(songs), artists: rank(artists) };
}

const prefix = 'undertone.listening.v1:';
export function pruneStats(storage, dates = weeks()) {
  const oldest = dates.at(-1).key;
  for (let i = storage.length - 1; i >= 0; i--) {
    const key = storage.key(i);
    if (key?.startsWith(prefix) && key.slice(-10) < oldest) storage.removeItem(key);
  }
}
function readDay(storage, key) {
  try { return JSON.parse(storage.getItem(key) || '{}'); } catch { return {}; }
}
export function readStats(storage, owner, dates) {
  pruneStats(storage, dates);
  return dates.flatMap(week => week.days.flatMap(day => Object.values(readDay(storage, prefix + owner + ':' + dateKey(day)))));
}

// Persist small daily aggregates, not a play-by-play log or an audio URL.
export function desktopListening(storage) {
  let last, pending = null;
  const image = url => /^https:\/\//.test(url) && url.length <= 1024 ? url : '';
  function flush() {
    if (!pending) return;
    const { owner, day, track, ms } = pending;
    pending = null;
    const key = prefix + owner + ':' + day;
    const data = readDay(storage, key);
    const id = 'song:' + track.id;
    const primary = track.artists?.[0];
    data[id] = { day, ms: (data[id]?.ms || 0) + ms, id: track.id, title: track.title, artist: track.artist,
      genre: track.genre || track.importRecord?.genre || '', primary: primary?.name, artistId: /^mono:artist:[0-9]{17,20}$/.test(primary?.id) ? primary.id : '',
      portrait: image(primary?.artwork), artwork: image(track.artwork) };
    try { storage.setItem(key, JSON.stringify(data)); } catch { /* Do not interrupt playback on quota errors. */ }
  }
  function add(owner, track, day, ms) {
    if (!ms) return;
    if (pending && (pending.owner !== owner || pending.day !== day || pending.track.id !== track.id)) flush();
    pending ||= { owner, day, track, ms: 0 };
    pending.ms += ms;
    if (pending.ms >= 5000) flush();
  }
  function sample(owner, track, position, playing, now = Date.now(), tick = performance.now()) {
    const key = track?.queueKey;
    if (owner && key && last?.owner === owner && last.key === key) {
      const delta = Math.round((position - last.position) * 1000);
      const elapsed = Math.round(tick - last.tick);
      if (delta > 0 && delta <= elapsed + 500) {
        const ms = Math.min(delta, elapsed + 25);
        const today = new Date(now);
        const sinceMidnight = now - shift(today, 0).getTime();
        if (ms > sinceMidnight) add(owner, track, dateKey(shift(today,-1)), ms - sinceMidnight);
        add(owner, track, dateKey(today), Math.min(ms, sinceMidnight));
      }
    }
    last = playing && key ? { key, owner, position, tick } : null;
    if (!last) flush();
  }
  return { sample, flush, reset() { last = null; flush(); } };
}
