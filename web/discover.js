import { readStats, weeks } from './listening.js';

const norm = value => String(value || '').normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');
const lead = t => (t.artists?.[0]?.name || t.primary || t.artist || '').split(/[,;]|\s+feat\.?\s+/i)[0].trim();
const recording = t => norm(lead(t)) + '\n' + norm(t.title);
const genres = t => String(t.genre || t.importRecord?.genre || '').split(/[,;|]/).map(g => g.trim()).filter(Boolean);
const rank = scores => [...scores.values()].sort((a,b) => b.score - a.score);
function add(scores, name, weight, id) {
  const key = norm(name);
  if (!key || ['unknown','unknown artist','your files','youtube','other'].includes(key)) return;
  const item = scores.get(key) || { name: name.trim().slice(0,160), id:'', score:0 };
  if (/^mono:artist:\d{17,20}$/.test(id)) item.id = id;
  item.score += weight;
  scores.set(key, item);
}

export function historyRows(owner, nativeAudio) {
  if (!owner) return [];
  try { return nativeAudio ? JSON.parse(nativeAudio.listeningStats(owner)) : readStats(localStorage, owner, weeks()); }
  catch { return []; }
}

// Keep listening times and cross-provider recording comparisons on device.
// A recent play is a small hint, not a replacement for weeks of listening.
export function tasteProfile(library, rows) {
  const artists = new Map(), styles = new Map(), heard = new Set(), knownArtists = new Set();
  const scores = new Map();
  function score(t, weight, played) {
    if (!t || t.source === 'unmatched') return;
    if (played) {
      heard.add(t.id);
      heard.add(recording(t));
      if (t.isrc) heard.add('isrc:' + norm(t.isrc));
      knownArtists.add(norm(lead(t)));
    }
    const credit = t.artists?.[0];
    add(artists, lead(t), weight, credit?.id || t.artistId);
    for (const guest of t.artists?.slice(1) || []) add(artists, guest.name, weight * .15, guest.id);
    const tags = genres(t);
    for (const tag of tags) add(styles, tag, weight / tags.length);
    scores.set(t.id, (scores.get(t.id) || 0) + weight);
  }
  for (const row of rows) {
    if (row.ms > 0) score(library.tracks[row.id] || row, row.ms / 60000, true);
  }
  for (const id of library.recent) score(library.tracks[id], .5, true);
  for (const id of library.liked) score(library.tracks[id], .75, false);
  for (const a of library.followedArtists) add(artists, a.name, 2, a.id);
  // Playlists link artists even if the provider has no genre or related tags.
  const neighbours = new Map();
  const top = rank(artists).slice(0,4);
  for (const p of library.playlists) {
    const affinity = p.trackIds.reduce((n,id) => n + (scores.get(id) || 0), 0) / Math.max(1,p.trackIds.length);
    if (!affinity) continue;
    for (const id of p.trackIds) {
      const t = library.tracks[id];
      if (!t || t.source === 'unmatched' || knownArtists.has(norm(lead(t))) || top.some(a => norm(a.name) === norm(lead(t)))) continue;
      add(neighbours, lead(t), affinity, t.artists?.[0]?.id);
    }
  }
  const seeds = top.map(({name,id}) => ({ name,id }));
  const similar = rank(neighbours).slice(0,2).map(({name,id}) => ({ name,id }));
  const tags = rank(styles).slice(0,3).map(g => g.name);
  // An artist without related catalog entries can still lead to an unheard
  // track from a shared playlist or a frequently played genre.
  const matches = new Set([...top, ...similar].map(a => norm(a.name)));
  const libraryPicks = [];
  for (const id of new Set(library.playlists.flatMap(p => p.trackIds))) {
    const t = library.tracks[id];
    if (!t || t.source === 'unmatched' || heard.has(id) || heard.has(recording(t))) continue;
    if (t.source === 'local' && !(t.fileId || t.nativePath)) continue;
    if (matches.has(norm(lead(t))) || genres(t).some(g => tags.some(tag => norm(tag) === norm(g)))) libraryPicks.push(t);
    if (libraryPicks.length >= 60) break;
  }
  return { seeds, similar, tags, heard, knownArtists, libraryPicks };
}

export function mixes(sections, taste, rotation = 0) {
  const seen = new Set(taste.heard);
  const fresh = [], familiar = [], related = [], styles = new Map();
  const pools = [...sections, { tracks: taste.libraryPicks }].map(section => {
    if (section.kind === 'related') related.push(...section.artists.filter(a => !taste.knownArtists.has(norm(a.name))));
    const tracks = section.tracks || [];
    const offset = tracks.length ? rotation % tracks.length : 0;
    return [...tracks.slice(offset), ...tracks.slice(0,offset)];
  });
  // Interleave artists instead of filling the first screen from one profile.
  const counts = new Map();
  for (let i=0; pools.some(pool => pool.length > i); i++) for (const pool of pools) {
    const t = pool[i];
    if (!t || seen.has(t.id) || seen.has(recording(t)) || t.isrc && seen.has('isrc:' + norm(t.isrc))) continue;
    const artist = norm(lead(t));
    const count = counts.get(artist) || 0;
    if (count >= 6) continue;
    const genre = taste.tags.find(tag => genres(t).some(g => norm(g) === norm(tag)));
    const unknown = !taste.knownArtists.has(artist);
    let shelf = unknown ? fresh : familiar;
    if (genre && (count >= 2 || shelf.length >= 12)) {
      if (!styles.has(genre)) styles.set(genre, []);
      shelf = styles.get(genre);
    }
    if (shelf.length >= 12) continue;
    counts.set(artist, count + 1);
    seen.add(t.id); seen.add(recording(t));
    if (t.isrc) seen.add('isrc:' + norm(t.isrc));
    shelf.push(t);
  }
  const result = [];
  if (fresh.length) result.push({ kind:'new', tracks:fresh });
  if (familiar.length) result.push({ kind:'mix', tracks:familiar });
  for (const tag of taste.tags) if (styles.has(tag)) result.push({ kind:'genre', genre:tag, tracks:styles.get(tag) });
  if (related.length) result.push({kind:'related', artists:related});
  return { sections: result };
}
