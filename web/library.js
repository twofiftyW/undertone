import { playlistDetails } from './playlist-details.js';
// A metadata-only PC copy can list a local track before the phone has its audio.
export async function isDuplicateImport(listed, track, bytes, androidDevice) {
  if (!listed || !androidDevice) return listed;
  return !!(track?.nativePath && track.fileId && await androidDevice.invoke("has_audio", { id: track.fileId, bytes }));
}

export function savedTrackMetadata(track, previous) {
  const { queueKey, playlistId, manuallyQueued, ...metadata } = track;
  if (previous?.spotifyImportIds || track.spotifyImportIds) {
    metadata.spotifyImportIds = [...new Set([...(previous?.spotifyImportIds || []), ...(track.spotifyImportIds || [])])];
  }
  const importRecord = track.importRecord || previous?.importRecord;
  if (importRecord) metadata.importRecord = importRecord;
  return { ...metadata, spotifyUris: [...new Set([...(previous?.spotifyUris || []), ...(track.spotifyUris || [])])] };
}

// Preserve library references to retired catalogs without keeping their media URLs.
export function supportedRecording(track) {
  // Older builds kept the YouTube ID but converted non-downloaded tracks to placeholders.
  if (['unmatched', 'youtube'].includes(track?.source) && /^youtube:[A-Za-z0-9_-]{11}$/.test(track.id)) {
    return { ...track, source: 'youtube', kind: 'song', remoteId: track.id.slice(8) };
  }
  if (!track?.source || ['local', 'youtube', 'monochrome', 'navidrome', 'unmatched'].includes(track.source)) return track;
  const { id, title, artist, duration, isrc, spotifyUris, spotifyImportIds } = track;
  const album = track.album?.title || '';
  return { id, title, artist, duration, isrc, spotifyUris, spotifyImportIds,
    source: 'unmatched', album: { id: '', title: album }, artists: [{ id: '', name: artist }],
    importRecord: track.importRecord || { title, artist, album, duration, isrc } };
}

export function canDownload(track) {
  return track?.source === 'youtube' && /^[A-Za-z0-9_-]{11}$/.test(track.remoteId || '') ||
    track?.source === 'navidrome' && /^[A-Za-z0-9_-]{1,96}$/.test(track.remoteId || '') ||
    track?.source === 'monochrome' && /^\d{17,20}$/.test(String(track.remoteId));
}

// Navidrome downloads are opt-in, not part of a collection's Download all.
export function canDownloadInBulk(track) {
  return canDownload(track) && track.source !== 'navidrome';
}

// Check the device before resolving a network stream, including after a restart.
export async function resolveCatalogAudio(track, native, request, force = false, offlineOnly = false) {
  if (native && canDownload(track)) {
    const file = await native.invoke('offline_file', { id: track.remoteId, source: track.source });
    if (file) return { ...file, url: file.nativePath, offline: true };
  }
  if (offlineOnly) return null;
  return request('resolve', { id: track.remoteId, source: track.source, track, force });
}

export async function spotifyPlaceholder(record) {
  let id = record.uri;
  if (!id) {
    const key = [record.artist, record.title, record.album].join('\n');
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key));
    id = 'spotify:import:' + [...new Uint8Array(digest)].map(x => x.toString(16).padStart(2, '0')).join('');
  }
  return { id, title: record.title, artist: record.artist, artists: [{ id: '', name: record.artist }], album: { id: '', title: record.album || '' }, duration: record.duration || 0, artwork: '', source: 'unmatched', importRecord: record };
}

export function appendSpotifyPreview(state, incoming) {
  const count = incoming.reduce((total, collection) => total + collection.tracks.length, state.previewCount || 0);
  if (count > 20000) throw new Error('Import up to 20,000 songs at a time. Split this export into smaller files.');
  for (const collection of incoming) state.collections.push({ ...collection, selected: true });
  state.previewCount = count;
}

// A single catalog recording can represent several Spotify or file import IDs.
export function importSources(track) {
  return [...new Set([...(track.spotifyUris || []), ...(track.spotifyImportIds || []),
    track.importRecord?.uri, track.source === 'unmatched' && track.id].filter(Boolean))];
}

// Only bridge differences in case and credit separators, not songs by the
// same artist, different albums or alternate versions with similar names.
function metadataKey(record) {
  const clean = text => String(text || '').normalize('NFKC').toLowerCase().trim().replace(/\s+/g, ' ');
  return JSON.stringify([clean(record.title), clean(record.artist).replace(/\s*[,;]\s*/g, ','), clean(record.album)]);
}

export async function prepareSpotifyCollections(library, selected, targetPlaylistId = null) {
  const known = new Map();
  for (const track of Object.values(library.tracks)) {
    if (track.source === 'unmatched') continue;
    for (const uri of track.spotifyUris || []) known.set(uri, track.id);
    for (const id of track.spotifyImportIds || []) known.set(id, track.id);
  }
  const byMetadata = new Map();
  for (const [source, id] of Object.entries(library.recordingChoices || {})) {
    const chosen = library.tracks[id];
    if (!chosen) continue;
    known.set(source, id);
    if (!chosen.importRecord) continue;
    const key = metadataKey(chosen.importRecord);
    if (byMetadata.has(key) && byMetadata.get(key) !== id) byMetadata.set(key, null);
    else byMetadata.set(key, id);
  }
  const placeholders = new Map();
  const liked = new Set();
  const playlists = [];
  const previous = library.playlists.filter(playlist => ['Spotify', 'Yandex Music'].includes(playlist.importedFrom));
  const reused = new Map();
  const repairedNames = new Map();
  const additions = new Map();
  for (const item of selected) {
    const provider = item.provider === 'Yandex Music' ? 'Yandex Music' : 'Spotify';
    const ids = [];
    const sourceIds = [];
    for (let offset = 0; offset < item.tracks.length; offset += 128) {
      // Bound simultaneous SHA-256 operations for older exports without Spotify URIs.
      const chunk = item.tracks.slice(offset, offset + 128);
      const resolved = await Promise.all(chunk.map(async record => {
        if (known.has(record.uri)) return [record.uri, known.get(record.uri)];
        const placeholder = await spotifyPlaceholder(record);
        if (known.has(placeholder.id)) return [placeholder.id, known.get(placeholder.id)];
        const chosenId = byMetadata.size && byMetadata.get(metadataKey(record));
        const chosen = chosenId && library.tracks[chosenId];
        const prior = chosen?.importRecord;
        if (prior && !(record.uri && prior.uri) &&
            !(record.isrc && prior.isrc && record.isrc !== prior.isrc) &&
            !(record.duration && prior.duration && Math.abs(record.duration - prior.duration) > 5)) {
          return [placeholder.id, chosen.id];
        }
        if (!library.tracks[placeholder.id] && !placeholders.has(placeholder.id)) placeholders.set(placeholder.id, placeholder);
        return [placeholder.id, placeholder.id];
      }));
      for (const [sourceId, id] of resolved) {
        if (!targetPlaylistId && item.kind === 'liked') liked.add(id);
        else { ids.push(id); sourceIds.push(sourceId); }
      }
      if (offset + chunk.length < item.tracks.length) await new Promise(resolve => setTimeout(resolve, 0));
    }
    if (!targetPlaylistId && item.kind === 'liked') continue;
    const keyBytes = new TextEncoder().encode(JSON.stringify([item.sourceUrl || (provider === 'Spotify' ? '' : provider), item.fileLabel || item.name, sourceIds]));
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', keyBytes));
    const importKey = Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
    if (targetPlaylistId) {
      additions.set(importKey, { name: item.name, ids });
      continue;
    }
    // Older imports have no fingerprint. Reuse only a complete ordered match
    // from Spotify, including every duplicate, and consume each playlist once.
    const existing = previous.find(playlist => playlist.importedFrom === provider && !reused.has(playlist.id) &&
      (playlist.spotifyImportKey ? playlist.spotifyImportKey === importKey :
        (playlist.name === item.name || playlist.name === item.fileLabel) && playlist.trackIds.length === ids.length && ids.every((id, i) => id === playlist.trackIds[i])));
    if (existing) {
      reused.set(existing.id, importKey);
      if (item.fileLabel && existing.name === item.fileLabel) repairedNames.set(existing.id, item.name);
    } else playlists.push({ id: crypto.randomUUID(), name: item.name, trackIds: ids, importedFrom: provider, spotifyImportKey: importKey, importedAt: Date.now() });
  }
  return { placeholders, liked, playlists, reused, additions, repairedNames };
}

// Track whole exports by their original ordered Spotify IDs, even after matching
// replaces those IDs in the playlist or the listener edits the playlist by hand.
export function appendSpotifyToPlaylist(playlist, additions) {
  if (!playlist) throw new Error('This playlist is gone.');
  const imported = new Set(playlist.spotifyAppendKeys || []);
  const tracks = [];
  for (const [key, { name, ids }] of additions) {
    if (imported.has(key) || playlist.spotifyImportKey === key) continue;
    if (!playlist.spotifyImportKey && playlist.importedFrom === 'Spotify' && playlist.name === name &&
        playlist.trackIds.length === ids.length && ids.every((id, i) => playlist.trackIds[i] === id)) {
      playlist.spotifyImportKey = key;
      continue;
    }
    for (const id of ids) tracks.push(id);
    imported.add(key);
  }
  if (tracks.length) {
    playlist.trackIds = playlist.trackIds.concat(tracks);
    playlist.spotifyAppendKeys = [...imported];
  }
}

export function replaceLibraryTracks(library, candidates, { correction = false, rematch = false, scope = 'library' } = {}) {
  const replacements = new Map();
  const scoped = new Set();
  const manual = rematch && new Set(Object.values(library.recordingChoices || {}));
  for (const [oldId, suggestion] of candidates) {
    const original = library.tracks[oldId];
    // Late automatic results cannot replace a recording the user already corrected.
    if (!original || !['monochrome', 'youtube', 'navidrome', 'unmatched'].includes(original.source)) continue;
    if (!correction && (!original.importRecord || (!rematch && original.source !== 'unmatched'))) continue;
    const sources = importSources(original);
    if (rematch && (manual.has(oldId) || sources.some(id => library.recordingChoices?.[id]))) continue;
    const chosen = sources.map(id => library.recordingChoices?.[id]).find(id => library.tracks[id]);
    const candidate = !correction && chosen ? library.tracks[chosen] : suggestion;
    const existing = library.tracks[candidate.id];
    // Older imports sometimes collapsed unrelated songs into one catalog ID.
    // Never redirect other collections or copy all their aliases on a scoped repair.
    const split = rematch && scope !== 'library' && sources.length > 1;
    if (split) scoped.add(oldId);
    const spotifyUris = [...new Set([...(existing?.spotifyUris || []), ...(split ? [] : original.spotifyUris || []),
      ...(candidate.spotifyUris || []), original.importRecord?.uri].filter(Boolean))];
    const inheritedIds = split && (original.importRecord.uri || original.spotifyImportIds?.length !== 1)
      ? [] : original.spotifyImportIds || [];
    const spotifyImportIds = [...inheritedIds, ...(candidate.spotifyImportIds || [])];
    if (original.source === 'unmatched' && !original.importRecord?.uri) spotifyImportIds.push(oldId);
    const track = savedTrackMetadata({ ...candidate, spotifyUris, spotifyImportIds,
      importRecord: original.importRecord || candidate.importRecord }, existing);
    if (correction) {
      const choices = library.recordingChoices ||= {};
      for (const [source, id] of Object.entries(choices)) {
        if (id === oldId) choices[source] = candidate.id;
      }
      for (const source of sources) choices[source] = candidate.id;
    }
    library.tracks[candidate.id] = track;
    if (!split && oldId !== candidate.id) {
      if (library.downloads?.[oldId]) {
        const { importRecord, spotifyImportIds, spotifyUris, ...downloaded } = original;
        library.tracks[oldId] = downloaded;
      } else delete library.tracks[oldId];
    }
    replacements.set(oldId, candidate.id);
  }
  if (replacements.size) {
    const remap = collection => id => scoped.has(id) && scope !== collection ? id : replacements.get(id) || id;
    library.liked = [...new Set(library.liked.map(remap('liked')))];
    library.recent = [...new Set(library.recent.map(remap('recent')))];
    for (const playlist of library.playlists) {
      if (playlist.trackIds.some(id => replacements.has(id))) playlist.trackIds = playlist.trackIds.map(remap(`playlist:${playlist.id}`));
    }
  }
  return replacements;
}

export function replaceLibraryTrack(library, oldId, candidate) {
  const replacements = replaceLibraryTracks(library, [[oldId, candidate]]);
  return library.tracks[replacements.get(oldId)];
}

export function mergePCLibrary(local, incoming, deviceId, recipient) {
  if (incoming?.version !== 1 || !incoming.tracks || ![incoming.liked, incoming.imports, incoming.playlists].every(Array.isArray) || !/^[a-f0-9]{32}$/.test(deviceId)) throw new Error('The PC returned an unsupported library.');
  const merged = structuredClone(local);
  for (const [id, track] of Object.entries(incoming.tracks)) {
    const previous = merged.tracks[id];
    merged.tracks[id] = supportedRecording({ ...previous, ...track });
    if (previous?.nativePath && !track.nativePath) {
      merged.tracks[id].nativePath = previous.nativePath;
      if (previous.source === 'local' && previous.fileId) merged.tracks[id].fileId = previous.fileId;
    }
  }
  merged.liked = [...new Set([...local.liked, ...incoming.liked])];
  merged.imports = [...new Set([...local.imports, ...incoming.imports])];
  // The receiving device owns its original playlists. A return trip should
  // never turn a copy into another nested copy or undo newer local edits.
  const byId = new Map(merged.playlists.map(p => [p.id, p]));
  const copies = new Map(merged.playlists.filter(p => p.syncDevice).map(p => [p.syncDevice + ':' + p.syncId, p]));
  for (const p of incoming.playlists) {
    const source = p.syncDevice || deviceId;
    const sourceId = p.syncId || p.id;
    const returning = recipient && source === recipient;
    const previous = byId.get(returning ? sourceId : p.id) || copies.get(source + ':' + sourceId);
    if (previous && !previous.syncDevice) {
      // Preserve local order and duplicates while adding songs from the other device.
      const existing = new Set(previous.trackIds);
      previous.trackIds.push(...p.trackIds.filter(id => !existing.has(id)));
      continue;
    }
    const next = { id: previous?.id || (returning ? sourceId : `pc:${source}:${sourceId}`), name: p.name,
      trackIds: [...p.trackIds], pinnedAt: previous?.pinnedAt ?? p.pinnedAt ?? 0,
      lastPlayedAt: Math.max(previous?.lastPlayedAt || 0, p.lastPlayedAt || 0) };
    if (previous) {
      delete previous.cover;
      delete previous.description;
    }
    Object.assign(next, playlistDetails(p));
    if (!returning) Object.assign(next, { syncDevice: source, syncId: sourceId });
    if (previous) Object.assign(previous, next);
    else {
      merged.playlists.push(next);
      byId.set(next.id, next);
      copies.set(source + ':' + sourceId, next);
    }
  }
  merged.downloads = { ...local.downloads, ...incoming.downloads };
  merged.followedArtists = [...new Map([...local.followedArtists, ...(incoming.followedArtists || [])].map(a => [a.id, a])).values()];
  return merged;
}
