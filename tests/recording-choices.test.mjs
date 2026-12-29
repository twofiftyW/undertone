import { test } from 'node:test';
import assert from 'node:assert/strict';
import { emptyLibrary } from '../web/core.js';
import { accountSnapshot, activateAccountLibrary, applyAccountSnapshot, decodeSnapshot, mergeAccountSnapshots } from '../web/account-library.js';
import { prepareSpotifyCollections, replaceLibraryTracks, spotifyPlaceholder } from '../web/library.js';

const seed = { title: 'Say No Mo', artist: 'VOLT VISION, Beneath My Shade', uri: 'spotify:track:say', duration: 123 };
const right = { id: 'monochrome:right', title: seed.title, artist: seed.artist, source: 'monochrome', nativePath: '/private/device' };
const wrong = { ...right, id: 'monochrome:wrong', artist: 'Gucci Mane' };
const sync = device => decodeSnapshot(JSON.stringify(accountSnapshot(device)));
async function device(record = seed) {
  const library = emptyLibrary();
  const track = await spotifyPlaceholder(record);
  library.tracks[track.id] = track;
  library.playlists = [{ id: 'mix', name: 'Mix', trackIds: [track.id, track.id] }];
  library.liked = [track.id];
  return library;
}
const pick = (library, id, track) => replaceLibraryTracks(library, [[id, track]], { correction: true });

test('a manual pick beats a simultaneous automatic match without duplicating playlist positions', async () => {
  const phone = await device(), desktop = await device(), base = sync(phone);
  replaceLibraryTracks(phone, [[seed.uri, wrong]]);
  phone.playlists[0].name = 'Renamed';
  pick(desktop, seed.uri, right);
  assert.equal(replaceLibraryTracks(desktop, [[seed.uri, wrong]]).size, 0);
  for (const [here, there] of [[desktop, phone], [phone, desktop]]) {
    const merged = mergeAccountSnapshots(base, sync(here), sync(there));
    assert.deepEqual(merged.liked, [right.id]);
    assert.deepEqual(merged.playlists[0].trackIds, [right.id, right.id]);
    assert.equal(merged.playlists[0].name, 'Renamed');
    assert.equal(merged.recordingChoices[seed.uri], right.id);
    assert.equal(merged.tracks[right.id].nativePath, undefined);
    assert.equal(merged.tracks[wrong.id], undefined);
    assert.deepEqual(mergeAccountSnapshots(merged, merged, merged), merged);
  }
});

test('corrections survive removal, a new device and reimport but do not leak to a second account', async () => {
  const desktop = await device();
  replaceLibraryTracks(desktop, [[seed.uri, wrong]]);
  pick(desktop, wrong.id, right);
  desktop.liked = []; desktop.playlists = [];
  const phone = emptyLibrary();
  activateAccountLibrary(phone, '1');
  applyAccountSnapshot(phone, sync(desktop));
  const reimport = item => prepareSpotifyCollections(phone, [{ kind: 'liked', tracks: [item] }]);
  for (const item of [seed, { ...seed, uri: '', artist: 'Volt Vision;Beneath My Shade' }]) {
    assert.deepEqual([...(await reimport(item)).liked], [right.id]);
  }
  for (const item of [{ ...seed, uri: 'spotify:track:another' }, { ...seed, uri: '', duration: 300 }, { ...seed, uri: '', title: 'Another song' }]) {
    assert.equal((await reimport(item)).placeholders.size, 1);
  }
  activateAccountLibrary(phone, '2');
  assert.equal((await reimport(seed)).placeholders.size, 1);
  activateAccountLibrary(phone, '1');
  assert.deepEqual([...(await reimport(seed)).liked], [right.id]);
});

test('a second choice replaces the first for imports without URIs even after an old client syncs', async () => {
  const record = { ...seed, uri: '' };
  const phone = await device(record);
  const source = phone.liked[0];
  pick(phone, source, wrong);
  const base = sync(phone);
  pick(phone, wrong.id, right);
  const old = structuredClone(base);
  delete old.recordingChoices;
  for (const [here, there] of [[old, sync(phone)], [sync(phone), old]]) {
    const merged = mergeAccountSnapshots(base, here, there);
    assert.equal(merged.recordingChoices[source], right.id);
    assert.deepEqual(merged.liked, [right.id]);
    assert.deepEqual(merged.playlists[0].trackIds, [right.id, right.id]);
  }
});
