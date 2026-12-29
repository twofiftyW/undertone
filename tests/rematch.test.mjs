import { test } from 'node:test';
import assert from 'node:assert/strict';
import { emptyLibrary } from '../web/core.js';
import { replaceLibraryTracks } from '../web/library.js';
import { rematchTargets, scanRecordings, rematchChanges } from '../web/rematch.js';

const seed = { title: 'Say No Mo', artist: 'VOLT VISION, Beneath My Shade', uri: 'spotify:track:say' };
const correct = { id: 'mono:correct', title: seed.title, artist: seed.artist, source: 'monochrome' };
function fixture() {
  const library = emptyLibrary();
  library.tracks = {
    wrong: { ...correct, id: 'wrong', artist: 'Gucci Mane', importRecord: seed, spotifyUris: [seed.uri] },
    pending: { id: 'pending', source: 'unmatched', spotifyMatchChecked: true, importRecord: { title: 'Warm it up', artist: 'Sadfriendd' } },
    local: { id: 'local', source: 'local', importRecord: seed },
    picked: { ...correct, id: 'picked', importRecord: { ...seed, uri: 'spotify:track:picked' } },
    orphan: { ...correct, id: 'orphan', importRecord: seed },
    normal: { ...correct, id: 'normal' }
  };
  library.recordingChoices = { 'spotify:track:picked': 'picked' };
  library.liked = ['wrong', 'picked', 'local', 'normal'];
  library.recent = ['wrong'];
  library.playlists = [{ id: 'a', trackIds: ['pending', 'picked', 'wrong', 'wrong'] }, { id: 'b', trackIds: ['pending'] }];
  return library;
}

test('rematch scopes use original import details once and exclude manual, local and unrelated tracks', () => {
  const library = fixture();
  assert.deepEqual([...rematchTargets(library, 'liked')], [['wrong', seed]]);
  assert.deepEqual([...rematchTargets(library, 'library').keys()], ['wrong', 'pending']);
  assert.deepEqual([...rematchTargets(library, 'playlist:a').keys()], ['pending', 'wrong']);
  assert.deepEqual([...rematchTargets(library, 'playlist:b').keys()], ['pending']);
  assert.equal(rematchTargets(library, 'playlist:deleted').size, 0);
});

test('scan forces new searches in bounded batches; never promote misses, suggestions, same IDs or errors', async () => {
  const targets = new Map(Array.from({ length: 19 }, (_, i) => [`id:${i}`, { title: String(i), artist: 'Test' }]));
  const sizes = [], progress = [];
  const result = await scanRecordings(targets, async (op, args) => {
    assert.equal(op, 'match'); assert.equal(args.force, true); assert.equal(args.includeCandidates, false);
    sizes.push(args.tracks.length);
    return { matches: args.tracks.map(record => ({
      0: { track: correct }, 1: { track: { id: 'id:1' } }, 2: { track: correct, error: true }
    }[record.title] || { track: null, candidates: [correct] })) };
  }, new AbortController().signal, checked => progress.push(checked));
  assert.deepEqual(sizes, [8, 8, 3]); assert.deepEqual(progress, [8, 16, 19]);
  assert.deepEqual([...result.found], [['id:0', correct]]); assert.equal(result.errors, 1);
});

test('cancelling while a batch is running discards staged results and stops requesting more', async () => {
  const controller = new AbortController();
  const targets = new Map(Array.from({ length: 24 }, (_, i) => [String(i), seed]));
  let calls = 0;
  const result = await scanRecordings(targets, async () => {
    if (++calls === 2) controller.abort();
    return { matches: Array(8).fill({ track: correct }) };
  }, controller.signal, () => {});
  assert.equal(result, null); assert.equal(calls, 2);
});

test('a recheck replaces a wrong automatic match across the library without marking it manual', () => {
  const library = fixture();
  library.downloads.wrong = { nativePath: 'offline' };
  const targets = rematchTargets(library, 'liked');
  const changes = rematchChanges(library, 'liked', targets, new Map([['wrong', correct]]));
  assert.equal(replaceLibraryTracks(library, changes).size, 0);
  assert.equal(replaceLibraryTracks(library, changes, { rematch: true }).size, 1);
  assert.deepEqual(library.playlists[0].trackIds, ['pending', 'picked', correct.id, correct.id]);
  assert.equal(library.liked[0], correct.id); assert.deepEqual(library.recent, [correct.id]);
  assert.equal(library.tracks[correct.id].importRecord, seed);
  assert.equal(library.tracks.wrong.artist, 'Gucci Mane'); assert.equal(library.tracks.wrong.importRecord, undefined);
  assert.deepEqual(library.recordingChoices, { 'spotify:track:picked': 'picked' });
  assert.ok(rematchTargets(library, 'library').has(correct.id));
});

test('manual choices and edits made during a scan win, including a change on another device', () => {
  for (const edit of [lib => { lib.liked = []; }, lib => { lib.recordingChoices[seed.uri] = 'wrong'; },
    lib => { lib.recordingChoices[seed.uri] = 'picked'; }, lib => { lib.tracks.wrong.importRecord = { ...seed, title: 'New' }; },
    lib => { lib.tracks[correct.id] = { ...correct, importRecord: { ...seed, uri: 'other' } }; }]) {
    const library = fixture();
    const targets = rematchTargets(library, 'liked');
    edit(library);
    assert.equal(rematchChanges(library, 'liked', targets, new Map([['wrong', correct]])).size, 0);
  }
  const library = fixture();
  assert.equal(replaceLibraryTracks(library, [['picked', correct]], { rematch: true }).size, 0);
});

test('reuse a recording already saved for the same import, without chaining two replacements', () => {
  const library = fixture();
  library.tracks[correct.id] = { ...correct, importRecord: { uri: seed.uri, title: seed.title, artist: seed.artist } };
  library.liked.push(correct.id);
  const targets = rematchTargets(library, 'liked');
  const found = new Map([['wrong', correct]]);
  const changes = rematchChanges(library, 'liked', targets, found);
  assert.equal(changes.size, 1);
  found.set(correct.id, { ...correct, id: 'alternate' });
  assert.equal(rematchChanges(library, 'liked', targets, found).has('wrong'), false);
  replaceLibraryTracks(library, changes, { rematch: true });
  assert.deepEqual(library.liked, [correct.id, 'picked', 'local', 'normal']);
});

test('rematch reports unchanged, unresolved and failed checks separately', async () => {
  const targets = new Map(['changed', 'same', 'miss', 'error'].map(id => [id, seed]));
  const result = await scanRecordings(targets, async (op, args) => {
    assert.equal(args.rematch, true);
    return { matches: [{ track: correct }, { track: { id: 'same' } }, { track: null }, { error: true }] };
  }, new AbortController().signal, () => {});
  assert.deepEqual(result.unresolved, ['miss']);
  assert.equal(result.unchanged, 1);
  assert.equal(result.found.size, 1);
  assert.equal(result.errors, 1);
});

test('repairing collapsed imports does not relabel unrelated collections or transfer other song IDs', () => {
  for (const scope of ['liked', 'playlist:a']) {
    const library = fixture();
    library.tracks.wrong.spotifyUris.push('spotify:track:other');
    library.tracks.wrong.spotifyImportIds = ['export:other'];
    library.playlists[1].trackIds.push('wrong');
    const previous = structuredClone(library.tracks.wrong);
    replaceLibraryTracks(library, [['wrong', correct]], { rematch: true, scope });
    assert.deepEqual(library.tracks.wrong, previous);
    assert.equal(library.liked[0], scope === 'liked' ? correct.id : 'wrong');
    const expected = scope === 'playlist:a' ? correct.id : 'wrong';
    assert.deepEqual(library.playlists[0].trackIds.slice(-2), [expected, expected]);
    assert.equal(library.playlists[1].trackIds.at(-1), 'wrong');
    assert.deepEqual(library.tracks[correct.id].spotifyUris, [seed.uri]);
    assert.deepEqual(library.tracks[correct.id].spotifyImportIds, []);
    assert.deepEqual(library.recent, ['wrong']);
  }
});
