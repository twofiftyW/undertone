const catalogId = /^mono:artist:[0-9]{17,20}$/;
const label = name => (name || '').normalize('NFKC').trim().toLowerCase();
const image = value => typeof value === 'string' && value.startsWith('https://') ? value : '';

// Older daily aggregates keep the song ID but not the artist ID. Use the
// original artist credit, never the ID of an unrelated guest on the same song.
export function statsCredit(row, getTrack) {
  const name = label(row.primary || row.artist);
  const credit = getTrack(row.id)?.artists?.find(a => label(a.name) === name);
  return {
    artistId: catalogId.test(row.artistId) ? row.artistId : catalogId.test(credit?.id) ? credit.id : '',
    portrait: image(row.portrait) || image(credit?.artwork),
    catalogArtist: /^(monochrome|youtube|navidrome):/.test(row.id)
  };
}

// Share a lookup between the winner, ranking and periodic refreshes. Do not
// attach a partial artist profile to the normal artist/discography cache.
export function statsPortraits(request, artists) {
  const pending = new Map();
  function lookup(id, name) {
    const known = image(artists.get(id)?.artwork);
    if (known) return Promise.resolve(known);
    const key = id || 'name:' + label(name);
    const prior = pending.get(key);
    if (prior && prior.until > Date.now()) return prior.task;
    const entry = { until: Infinity };
    entry.task = request('artist', { portraitOnly: true, ...(id ? { id } : { name }) }).then(profile => {
      if (!profile || (id ? profile.id !== id : label(profile.name) !== label(name))) return '';
      return image(profile.artwork);
    }).catch(() => '').then(url => {
      entry.until = Date.now() + (url ? 6 * 3600000 : 60000);
      return url;
    });
    pending.set(key, entry);
    if (pending.size > 64) pending.delete(pending.keys().next().value);
    return entry.task;
  }
  return function fill(container) {
    for (const node of container.querySelectorAll('[data-stats-artist]')) {
      const { statsArtist, artistId, portrait, catalog } = node.dataset;
      const load = src => {
        if (!src || !node.isConnected) return;
        const photo = new Image();
        photo.alt = '';
        photo.onload = () => { if (node.isConnected) node.replaceChildren(photo); };
        photo.src = src;
      };
      if (portrait) load(portrait);
      else if (artistId || catalog) lookup(artistId, statsArtist).then(load);
    }
  };
}
