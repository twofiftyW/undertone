import { importSources } from './library.js';

// Only songs still in this selection, never local files, old downloads by
// themselves, or tracks retained solely to remember an account preference.
export function rematchTargets(library, scope) {
  const ids = scope === 'library' ? [...library.liked, ...library.playlists.flatMap(p => p.trackIds)]
    : scope === 'liked' ? library.liked : library.playlists.find(p => `playlist:${p.id}` === scope)?.trackIds || [];
  const choices = library.recordingChoices || {};
  const manual = new Set(Object.values(choices));
  const targets = new Map();
  for (const id of new Set(ids)) {
    const track = library.tracks[id];
    const seed = track?.importRecord;
    if (!seed?.title || !seed.artist || !['unmatched', 'monochrome', 'navidrome', 'youtube'].includes(track.source)) continue;
    if (manual.has(id) || importSources(track).some(source => choices[source])) continue;
    targets.set(id, seed);
  }
  return targets;
}

// Stage results so cancelling a long scan never leaves a half-rematched library.
export async function scanRecordings(targets, request, signal, progress) {
  const entries = [...targets];
  const found = new Map();
  const unresolved = [];
  let errors = 0, unchanged = 0;
  // The shared catalog supports at most eight lookups per request.
  for (let i = 0; i < entries.length; i += 8) {
    if (signal.aborted) return null;
    const batch = entries.slice(i, i + 8);
    const { matches } = await request('match', { tracks: batch.map(([, seed]) => seed), force: true, rematch: true, includeCandidates: false });
    if (signal.aborted) return null;
    for (const [index, [id]] of batch.entries()) {
      const result = matches?.[index];
      if (!result || result.error) errors++;
      else if (!result.track?.id) unresolved.push(id);
      else if (result.track.id === id) unchanged++;
      else found.set(id, result.track);
    }
    progress(i + batch.length);
  }
  return { found, errors, unchanged, unresolved };
}

function sameSeed(a, b) {
  return a && b && ['title', 'artist', 'album', 'duration', 'uri', 'isrc'].every(key => a[key] === b[key]);
}

// Recheck membership and manual choices under the import writer lock. Avoid
// overwriting another import's metadata or creating A -> B -> C chains.
export function rematchChanges(library, scope, targets, found) {
  const eligible = rematchTargets(library, scope);
  const changes = new Map();
  for (const [id, candidate] of found) {
    const seed = targets.get(id);
    if (!sameSeed(eligible.get(id), seed)) continue;
    const existing = library.tracks[candidate.id]?.importRecord;
    if (existing && (!sameSeed(existing, seed) || found.has(candidate.id))) continue;
    changes.set(id, candidate);
  }
  return changes;
}
