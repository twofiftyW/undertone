import { playlistDetails } from './playlist-details.js';
import { presetKey } from './equalizer.js';
import { cleanPreferences } from './preferences.js';
import { importSources, supportedRecording } from './library.js';

const ID = /^[a-z0-9][a-z0-9:_.-]{0,199}$/i;
const LIBRARY_FIELDS = ['liked', 'imports', 'playlists', 'followedArtists'];
const TRACK_FIELDS = ['id', 'remoteId', 'source', 'kind', 'title', 'artist', 'genre', 'duration',
  'explicit', 'isrc', 'year', 'views', 'addedAt'];
const PLAYLIST_FIELDS = ['id', 'name', 'pinnedAt', 'lastPlayedAt', 'importedFrom', 'importedAt', 'spotifyImportKey', 'syncDevice', 'syncId'];
const RECORD_FIELDS = ['title', 'artist', 'album', 'uri', 'duration', 'isrc', 'genre'];
const validId = value => typeof value === 'string' && ID.test(value) && !(value in Object.prototype);
const ids = values => Array.isArray(values) ? values.filter(validId) : [];
const same = (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b);
const choose = (base, local, remote) => same(base, local) ? remote : local;
const httpsImage = value => typeof value === 'string' && value.startsWith('https://') ? value : '';
const fields = (record, keys) => Object.fromEntries(keys
  .filter(key => ['string', 'boolean'].includes(typeof record?.[key]) || Number.isFinite(record?.[key]))
  .map(key => [key, record[key]]));

function trackMetadata(track) {
  if (!validId(track?.id) || typeof track.title !== 'string' || typeof track.artist !== 'string') return null;
  if (typeof track.source !== 'string' || !track.source) return null;
  track = supportedRecording(track);
  return {
    ...fields(track, TRACK_FIELDS),
    ...(track.source === 'monochrome' && typeof track.recordingId === 'string' && /^[0-9]{17,20}$/.test(track.recordingId)
      ? { recordingId: track.recordingId } : {}),
    ...(track.source === 'navidrome' && typeof track.coverId === 'string' && /^[a-zA-Z0-9_-]{1,96}(?::[0-9]{1,4})?$/.test(track.coverId)
      ? { coverId: track.coverId } : {}),
    artwork: httpsImage(track.artwork),
    artists: Array.isArray(track.artists) ? track.artists.filter(a => typeof a?.name === 'string')
      .map(a => ({ id: validId(a.id) ? a.id : '', name: a.name })) : [],
    album: fields(track.album, ['id', 'title']),
    ...(track.importRecord ? { importRecord: fields(track.importRecord, RECORD_FIELDS) } : {}),
    ...(Array.isArray(track.spotifyUris) ? { spotifyUris: ids(track.spotifyUris) } : {}),
    ...(Array.isArray(track.spotifyImportIds) ? { spotifyImportIds: ids(track.spotifyImportIds) } : {})
  };
}

export function accountSnapshot(library = {}) {
  const liked = [...new Set(ids(library.liked))];
  const imports = [...new Set(ids(library.imports))];
  const playlists = (library.playlists || []).filter(p => validId(p?.id) && typeof p.name === 'string').map(p => ({
    ...fields(p, PLAYLIST_FIELDS),
    ...playlistDetails(p),
    trackIds: ids(p.trackIds),
    ...(Array.isArray(p.spotifyAppendKeys) ? { spotifyAppendKeys: ids(p.spotifyAppendKeys) } : {})
  }));
  const followedArtists = (library.followedArtists || []).filter(a => validId(a?.id) && typeof a.name === 'string')
    .map(a => ({ id: a.id, name: a.name, artwork: httpsImage(a.artwork), seedTrack: trackMetadata(a.seedTrack) }));
  const recent = [...new Set(ids(library.recent))].slice(0, 20);
  const preferences = cleanPreferences(library.preferences);
  const referenced = new Set([...recent, ...liked, ...imports, ...playlists.flatMap(p => p.trackIds)]);
  // Keep a choice even when the last playlist containing it is removed.
  const recordingChoices = {};
  for (const source of Object.keys(library.recordingChoices || {}).sort()) {
    const id = library.recordingChoices[source];
    if (!validId(source) || !validId(id)) continue;
    const track = library.tracks?.[id];
    if (!['monochrome', 'navidrome', 'youtube'].includes(track?.source) || track.id !== id ||
        typeof track.title !== 'string' || typeof track.artist !== 'string') continue;
    recordingChoices[source] = id;
    referenced.add(id);
  }
  const tracks = Object.fromEntries([...referenced].sort().flatMap(id => {
    const track = trackMetadata(library.tracks?.[id]);
    return track?.id === id ? [[id, track]] : [];
  }));
  return { version: 1, recent, preferences, liked, imports, playlists, followedArtists, tracks, recordingChoices };
}

export function decodeSnapshot(text) {
  if (!text) return accountSnapshot();
  const value = JSON.parse(text);
  if (value?.version !== 1 || !value.tracks || Array.isArray(value.tracks) ||
      !LIBRARY_FIELDS.every(key => Array.isArray(value[key]))) {
    throw new Error('invalid_library');
  }
  return accountSnapshot(value);
}

export const encodeSnapshot = library => JSON.stringify(library);
export const sameSnapshot = same;

function mergeCollection(base, local, remote, key, mergeItem = choose) {
  if (same(base, local)) return remote;
  if (same(base, remote) || same(local, remote)) return local;
  const baseline = new Map(base.map(item => [key(item), item]));
  const here = new Map(local.map(item => [key(item), item]));
  const there = new Map(remote.map(item => [key(item), item]));
  const order = new Set([...here.keys()].filter(id => !baseline.has(id)).concat([...there.keys()], [...here.keys()]));
  const result = [];
  for (const id of order) {
    const before = baseline.get(id);
    const a = here.get(id);
    const b = there.get(id);
    if (same(a, before)) { if (b !== undefined) result.push(b); }
    else if (same(b, before) || same(a, b)) { if (a !== undefined) result.push(a); }
    else if (a !== undefined && b !== undefined) result.push(mergeItem(before, a, b));
  }
  return result;
}

function occurrences(list) {
  const counts = new Map();
  return list.map(id => {
    const index = counts.get(id) || 0;
    counts.set(id, index + 1);
    return { id, key: id + '|' + index };
  });
}

function mergeTrackOrder(base, local, remote) {
  if (same(base, local)) return remote;
  if (same(base, remote) || same(local, remote)) return local;
  // Match duplicate tracks by occurrence. Keep removals and additions made on either device.
  const shared = new Set(occurrences(base).map(item => item.key));
  const localOrder = occurrences(local);
  const remoteOrder = occurrences(remote);
  const localKeys = new Set(localOrder.map(item => item.key));
  const retained = remoteOrder.filter(item => shared.has(item.key) && localKeys.has(item.key));
  const retainedKeys = new Set(retained.map(item => item.key));
  const added = new Map();
  const inserted = new Set();
  for (const list of [remoteOrder, localOrder]) {
    let after = '';
    for (const item of list) {
      if (retainedKeys.has(item.key)) after = item.key;
      else if (!shared.has(item.key) && !inserted.has(item.key)) {
        inserted.add(item.key);
        if (!added.has(after)) added.set(after, []);
        added.get(after).push(item.id);
      }
    }
  }
  const result = [...(added.get('') || [])];
  for (const item of retained) {
    result.push(item.id, ...(added.get(item.key) || []));
  }
  return result;
}

function mergePlaylist(base = {}, local, remote) {
  const fields = new Set([...Object.keys(local), ...Object.keys(remote)]);
  const playlist = Object.fromEntries([...fields].map(key => [key, choose(base[key], local[key], remote[key])]));
  if (local.lastPlayedAt || remote.lastPlayedAt) playlist.lastPlayedAt = Math.max(local.lastPlayedAt || 0, remote.lastPlayedAt || 0);
  playlist.trackIds = mergeTrackOrder(base.trackIds || [], local.trackIds, remote.trackIds);
  if (local.spotifyAppendKeys || remote.spotifyAppendKeys) {
    playlist.spotifyAppendKeys = mergeCollection(base.spotifyAppendKeys || [], local.spotifyAppendKeys || [],
      remote.spotifyAppendKeys || [], id => id);
  }
  return playlist;
}

// Resolve aliases before comparing playlist occurrences. Otherwise a phone's
// automatic match and a desktop correction can merge as two new playlist rows.
function resolveChoices(snapshot, choices) {
  const changes = new Map();
  for (const track of Object.values(snapshot.tracks)) {
    const ids = new Set(importSources(track).filter(validId).map(key => choices[key]).filter(Boolean));
    if (ids.size === 1 && !ids.has(track.id)) changes.set(track.id, [...ids][0]);
  }
  if (!changes.size) return snapshot;
  const resolve = id => changes.get(id) || id;
  return { ...snapshot, liked: [...new Set(snapshot.liked.map(resolve))], recent: [...new Set(snapshot.recent.map(resolve))],
    playlists: snapshot.playlists.map(p => ({ ...p, trackIds: p.trackIds.map(resolve) })) };
}

export function mergeAccountSnapshots(base, local, remote) {
  // Only an explicit edit can replace another choice. Older clients may omit
  // the field altogether. Prefer the account on initial sign-in / conflict.
  const recordingChoices = { ...base.recordingChoices, ...local.recordingChoices };
  for (const [source, id] of Object.entries(remote.recordingChoices || {})) {
    if (!recordingChoices[source] || base.recordingChoices?.[source] !== id) recordingChoices[source] = id;
  }
  if (Object.keys(recordingChoices).length) {
    base = resolveChoices(base, recordingChoices);
    local = resolveChoices(local, recordingChoices);
    remote = resolveChoices(remote, recordingChoices);
  }
  const preferences = {};
  for (const key of new Set([...Object.keys(local.preferences), ...Object.keys(remote.preferences)])) {
    // Older clients omit preferences. On first sync prefer an existing cloud value.
    preferences[key] = remote.preferences[key] ?? local.preferences[key];
    if (base.preferences[key] !== undefined && !same(base.preferences[key], local.preferences[key])) {
      preferences[key] = local.preferences[key];
    }
  }
  // Saved curves are independent of the current slider values. Missing lists
  // come from older clients; an explicit empty list means the last one was deleted.
  const before = base.preferences.eqPresets;
  if (before || local.preferences.eqPresets || remote.preferences.eqPresets) {
    preferences.eqPresets = mergeCollection(before || [], local.preferences.eqPresets ?? before ?? [],
      remote.preferences.eqPresets ?? before ?? [], presetKey);
  }
  const id = value => value;
  const recent = mergeCollection(base.recent, local.recent, remote.recent, id).slice(0, 20);
  const itemId = item => item.id;
  const liked = mergeCollection(base.liked, local.liked, remote.liked, id);
  const imports = mergeCollection(base.imports, local.imports, remote.imports, id);
  const playlists = mergeCollection(base.playlists, local.playlists, remote.playlists, itemId, mergePlaylist);
  const followedArtists = mergeCollection(base.followedArtists, local.followedArtists, remote.followedArtists, itemId);
  const tracks = { ...base.tracks, ...remote.tracks };
  for (const [id, track] of Object.entries(local.tracks)) {
    if (!tracks[id] || !same(base.tracks[id], track)) tracks[id] = track;
  }
  return accountSnapshot({ recent, preferences, liked, imports, playlists, followedArtists, tracks, recordingChoices });
}

export function applyAccountSnapshot(library, snapshot) {
  const played = new Map(library.playlists.map(p => [p.id, p.lastPlayedAt]));
  for (const [id, track] of Object.entries(snapshot.tracks)) {
    const local = library.tracks[id];
    library.tracks[id] = { ...supportedRecording(track),
      ...(local?.nativePath ? { nativePath: local.nativePath } : {}),
      ...(local?.fileId ? { fileId: local.fileId } : {}) };
  }
  // Device-only downloads may survive account changes, import bindings must not.
  for (const [id, track] of Object.entries(library.tracks)) {
    if (snapshot.tracks[id]) continue;
    if (track.source === 'unmatched') delete library.tracks[id];
    else if (track.importRecord || track.spotifyUris || track.spotifyImportIds) {
      const { importRecord, spotifyUris, spotifyImportIds, ...metadata } = track;
      library.tracks[id] = metadata;
    }
  }
  library.recordingChoices = { ...snapshot.recordingChoices };
  library.preferences = { ...snapshot.preferences };
  library.recent = [...(snapshot.recent || [])];
  library.liked = [...snapshot.liked];
  library.imports = [...snapshot.imports];
  library.playlists = snapshot.playlists.map(p => ({ ...p, trackIds: [...p.trackIds],
    ...(played.has(p.id) && played.get(p.id) > (p.lastPlayedAt || 0) ? { lastPlayedAt: played.get(p.id) } : {}) }));
  library.followedArtists = structuredClone(snapshot.followedArtists);
}

export function activateAccountLibrary(library, accountId) {
  const cloud = library.cloud ||= { active: '', accounts: {} };
  if (cloud.active === accountId) {
    // Desktop JSON storage may reorder object keys. Normalize once after load
    // so comparing snapshots doesn't manufacture edits on every restart.
    const account = cloud.accounts[accountId];
    if (account?.base) account.base = accountSnapshot(account.base);
    return false;
  }
  const current = accountSnapshot(library);
  if (cloud.active) cloud.accounts[cloud.active].local = current;
  else cloud.guest = current;
  const firstAccount = !Object.keys(cloud.accounts).length;
  const account = accountId ? (cloud.accounts[accountId] ||= {}) : null;
  applyAccountSnapshot(library, account ? account.local || (firstAccount ? current : accountSnapshot()) : cloud.guest);
  if (account) {
    delete account.local;
    if (account.base) account.base = accountSnapshot(account.base);
  }
  cloud.active = accountId;
  return true;
}
