import test from "node:test";
import assert from "node:assert/strict";
import { trackWindowRange } from '../web/track-window.js';
import { nextIndex, escapeHTML, fileMetadata, formatTime, matches, rankTracks, sortReleases, emptyLibrary } from "../web/core.js";
import { insertUpNext, listeningArtists, nextQueueIndex, shuffleQueueKeys, playlistRowPositions, filterPlaylistTracks, removePlaylistEntry } from '../web/core.js';
import { appLanguage, countLabel, setLanguage, tr } from '../web/i18n.js';
import { isFileDrag, searchTracks } from '../web/core.js';
import { savedTrackMetadata, isDuplicateImport } from '../web/library.js';
import { BrowserPlayer, inPreloadWindow, isStreamingAudio } from '../web/player.js';

test('playlist name search keeps matching pinned and recently played playlists in order', () => {
  const playlists = [
    { name: 'Night Shift', lastPlayedAt: 5 },
    { name: 'Morning', pinnedAt: 4 },
    { name: 'Night Drive', pinnedAt: 2 },
    { name: 'Last Night', lastPlayedAt: 6 },
    { name: 'Вечерние песни', lastPlayedAt: 1 },
  ];
  assert.deepEqual(sortPlaylists(playlists, ' NIGHT ').map(playlist => playlist.name), ['Night Drive', 'Last Night', 'Night Shift']);
  assert.equal(sortPlaylists(playlists, 'ВЕЧЕР')[0].name, 'Вечерние песни');
  assert.deepEqual(sortPlaylists(playlists, 'absent'), []);
  assert.equal(sortPlaylists(playlists, '').length, playlists.length);
});

test('playlist track search preserves playback and stored indexes for repeated songs', () => {
  const repeats = { id: 'a', title: 'Night Drive', artist: 'Star Duo' };
  const before = { id: 'b', title: 'First Light', artist: 'Day' };
  const after = { id: 'c', title: 'Sunrise', artist: 'Star Duo' };
  const trackIds = ['a', 'b', 'a', 'c'];
  const sorted = [before, repeats, repeats, after];
  assert.deepEqual(filterPlaylistTracks(trackIds, sorted, ' NIGHT '), {
    tracks: [repeats, repeats], playlistPositions: [0, 2], trackPositions: [1, 2],
  });
  assert.deepEqual(filterPlaylistTracks(trackIds, sorted, 'star duo').trackPositions, [1, 2, 3]);
  assert.deepEqual(filterPlaylistTracks(trackIds, sorted, 'absent').tracks, []);
  assert.equal(filterPlaylistTracks(trackIds, sorted, '').tracks, sorted);
});

test('preloading uses the last twenty seconds of a streaming track', () => {
  const audio = { duration: 120, currentTime: 99.9, paused: false };
  assert.equal(inPreloadWindow(audio), false);
  assert.equal(inPreloadWindow({ ...audio, currentTime: 100 }), true);
  assert.equal(inPreloadWindow({ ...audio, currentTime: 116, paused: true }), false);
  assert.equal(inPreloadWindow({ ...audio, currentTime: 120 }), false);
  assert.equal(inPreloadWindow({ ...audio, duration: Infinity }), false);
  assert.equal(isStreamingAudio('https://tracks.monochrome.st/track/123'), true);
  for (const local of ['/downloads/song.flac', 'blob:https://tauri.localhost/local', 'http://asset.localhost/file', 'https://asset.localhost/file']) {
    assert.equal(isStreamingAudio(local), false);
  }
});

test('the browser reports each failed recording once, during startup or after it starts', async () => {
  const element = new EventTarget();
  const player = new BrowserPlayer(element);
  let errors = 0;
  player.addEventListener('error', () => errors++);
  element.play = async () => {
    element.error = { code: 4 };
    element.dispatchEvent(new Event('error'));
    throw new DOMException('Failed to load because no supported source was found.', 'NotSupportedError');
  };
  player.setSource('https://example.test/expired', 'occurrence');
  await assert.rejects(player.play(), { name: 'NotSupportedError' });
  element.dispatchEvent(new Event('error'));
  assert.equal(errors, 0);

  element.error = null;
  element.play = async () => {};
  player.setSource('https://example.test/fresh', 'occurrence');
  await player.play();
  element.error = { code: 2 };
  element.dispatchEvent(new Event('error'));
  element.dispatchEvent(new Event('error'));
  assert.equal(errors, 1);
});

test('Windows switches to the element that is still buffering the selected occurrence', async () => {
  class AudioElement extends EventTarget {
    constructor() { super(); this.volume = 0.25; this.muted = true; this.loads = 0; this.plays = 0; this.sourceChanges = 0; }
    get src() { return this.url; }
    set src(value) { this.url = value; this.sourceChanges++; }
    removeAttribute() { this.url = ''; }
    load() { this.loads++; }
    pause() {}
    async play() { this.plays++; }
  }
  const first = new AudioElement();
  const next = new AudioElement();
  next.volume = 1;
  next.muted = false;
  const player = new BrowserPlayer(first, () => next);
  await player.prepareNext({ key: 'second-occurrence', url: 'https://tracks.monochrome.st/track/123' });
  assert.equal(next.preload, 'auto');
  assert.equal(player.takePreloaded('different-occurrence'), false);
  assert.equal(player.takePreloaded('second-occurrence'), true);
  await player.play();
  assert.equal(next.sourceChanges, 1);
  assert.equal(next.loads, 1);
  assert.equal(next.plays, 1);
  assert.equal(first.loads, 1);
  assert.equal(next.volume, 0.25);
  assert.equal(next.muted, true);
  let endings = 0;
  player.addEventListener('ended', () => endings++);
  first.dispatchEvent(new Event('ended'));
  next.dispatchEvent(new Event('ended'));
  assert.equal(endings, 1);
});

test('large track windows cover the viewport after fast jumps including both ends of a list', () => {
  const count = 2191;
  assert.deepEqual(trackWindowRange(count, 3000, 800), { start: 0, end: 0 });
  assert.deepEqual(trackWindowRange(count, -count * 62 - 3000, 800), { start: count, end: count });
  for (const height of [320, 800, 1280]) {
    for (const first of [0, 2120, 130, 1400, 3, 2190]) {
      const { start, end } = trackWindowRange(count, -first * 62 - 20, height);
      assert.ok(start >= 0 && start <= first);
      assert.ok(end <= count && end >= Math.min(count, first + Math.ceil((height + 20) / 62)));
      assert.ok(end - start < 110);
    }
  }
});

test('manual queues play in addition order before the playlist, including duplicate songs', () => {
  const active = { id: 'repeat', queueKey: 'playing' };
  const first = { id: 'repeat', queueKey: 'first' };
  const second = { id: 'repeat', queueKey: 'second' };
  const later = { id: 'playlist-song', queueKey: 'later' };
  const keys = entries => entries.map(track => track.queueKey);

  const queued = insertUpNext([active, later], 0, [first], true);
  const more = insertUpNext(queued.queue, 0, [second], true);
  assert.equal(more.queue[more.index], active);
  assert.deepEqual(keys(more.queue), ['playing', 'first', 'second', 'later']);
  assert.deepEqual(keys(insertUpNext(queued.queue, 1, [second], true).queue), keys(more.queue));

  const idle = insertUpNext([], -1, [first], false);
  const idleMore = insertUpNext(idle.queue, idle.index, [second], false);
  assert.equal(idleMore.index, 0);
  assert.deepEqual(keys(idleMore.queue), ['first', 'second']);
});

test('home derives artist order from listening, with likes and follows filling empty spots', () => {
  const artist = { name: 'Sade', id: 'mono:artist:152942198986379264' };
  const recentlyPlayed = [{ source: 'youtube', artist: 'Sade' }, { source: 'local', artist: 'Björk' }, { source: 'local', artist: 'Your files' }];
  const result = listeningArtists(recentlyPlayed, [{ source: 'monochrome', artists: [artist] }], [{ name: 'Boards of Canada' }]);
  assert.deepEqual(result, [artist, { name: 'Björk', id: '' }, { name: 'Boards of Canada', id: '' }]);
  assert.deepEqual(listeningArtists([], [], []), []);
});

test('Russian labels use Russian plurals and leave formatted artist names intact', () => {
  const before = appLanguage();
  try {
    setLanguage('ru');
    assert.equal(tr('Your library'), 'Медиатека');
    assert.equal(tr('More from {artist}', { artist: 'A & B' }), 'Ещё от A & B');
    assert.deepEqual([1, 2, 5, 11, 21].map(n => countLabel(n)), ['1 трек', '2 трека', '5 треков', '11 треков', '21 трек']);
    setLanguage('en');
    assert.equal(tr('Your library'), 'Your library');
  } finally { setLanguage(before); }
});

test("queue boundaries and imported metadata", () => {
  assert.equal(nextIndex(2, 3), -1);
  assert.equal(nextIndex(2, 3, { repeat: "all" }), 0);
  assert.equal(nextIndex(0, 3, { direction: -1 }), -1);
  assert.equal(nextIndex(1, 3, { repeat: "one", ended: true }), 1);
  assert.equal(nextIndex(1, 3, { repeat: "one" }), 2);
  assert.equal(nextIndex(0, 0), -1);
  assert.deepEqual(fileMetadata("Artist - Song_title.flac"), { artist: "Artist", title: "Song title" });
  assert.deepEqual(fileMetadata("my.song.mp3"), { artist: "Your files", title: "my.song" });
  assert.equal(formatTime(Infinity), "0:00");
  assert.equal(formatTime(126.9), "2:06");
  assert.equal(formatTime(-3), "0:00");
  assert.equal(escapeHTML('<img src="x">'), "&lt;img src=&quot;x&quot;&gt;");
  assert.ok(matches({ title: "Song", artist: "An artist" }, " ARTIST "));
  assert.deepEqual(emptyLibrary().followedArtists, []);
});

test('removing a sorted playlist row deletes only that occurrence in the stored playlist', () => {
  const ids = ['A', 'B', 'missing', 'A', 'C'];
  const displayed = ['C', 'A', 'A', 'B'].map(id => ({ id }));
  const rows = playlistRowPositions(ids, displayed);
  assert.deepEqual(rows, [4, 0, 3, 1]);
  assert.equal(removePlaylistEntry(ids, rows[2], 'A'), true);
  assert.deepEqual(ids, ['A', 'B', 'missing', 'C']);
  assert.equal(removePlaylistEntry(ids, rows[2], 'A'), false, 'a stale menu cannot remove another track');
});

test('shuffle plays each occurrence once, goes back in order, and wraps only on repeat all', () => {
  const queue = [{ id: 'A', queueKey: 'first' }, { id: 'B', queueKey: 'middle' }, { id: 'A', queueKey: 'last' }];
  const order = shuffleQueueKeys(queue, 'middle', [], () => 0);
  assert.deepEqual(order, ['middle', 'last', 'first']);
  const next = (index, options) => nextQueueIndex(queue, index, order, options);
  assert.equal(next(1, { ended: true }), 2);
  assert.equal(next(1, { ended: false }), 2);
  assert.equal(next(2, { ended: true }), 0);
  assert.equal(next(0, { ended: true }), -1);
  assert.equal(next(0, { ended: false }), -1);
  assert.equal(next(0, { direction: -1 }), 2);
  assert.equal(next(1, { direction: -1 }), -1);
  assert.equal(next(0, { ended: true, repeat: 'all' }), 1);
  assert.equal(next(0, { ended: true, repeat: 'one' }), 0);
  const pair = queue.slice(0, 2), pairOrder = shuffleQueueKeys(pair, 'first');
  assert.equal(nextQueueIndex(pair, 0, pairOrder, { ended: true }), 1);
  assert.equal(nextQueueIndex(pair, 1, pairOrder, { ended: true }), -1);
});

test('shuffle prunes removed entries, incorporates new ones and resets for a new queue or toggle', () => {
  const entries = (...keys) => keys.map(queueKey => ({ queueKey }));
  const original = entries('a', 'b', 'c');
  const previous = shuffleQueueKeys(original, 'b', [], () => 0);
  assert.deepEqual(previous, ['b', 'c', 'a']);
  const edited = entries('a', 'b', 'd', 'e');
  const updated = shuffleQueueKeys(edited, 'b', previous, () => 0);
  assert.deepEqual(updated, ['b', 'a', 'e', 'd']);
  const added = insertUpNext(edited, 1, entries('explicit'), true);
  assert.equal(added.queue[nextQueueIndex(added.queue, 1, null, {})].queueKey, 'explicit');
  assert.deepEqual(shuffleQueueKeys(edited, 'a', [], () => 0.999), ['a', 'b', 'd', 'e']);
  assert.deepEqual(shuffleQueueKeys(entries('x', 'y'), 'y', previous), ['y', 'x']);
});

test('removing the active shuffled song starts a fresh order on the next selection', () => {
  const queue = ['A', 'B', 'C'].map(queueKey => ({ queueKey }));
  const original = shuffleQueueKeys(queue, 'A', [], () => 0.999);
  const remaining = queue.filter(entry => entry.queueKey !== 'B');
  const stopped = shuffleQueueKeys(remaining, undefined, original);
  assert.deepEqual(stopped, []);
  const resumed = shuffleQueueKeys(remaining, 'A', stopped);
  assert.equal(remaining[nextQueueIndex(remaining, 0, resumed, { ended: true })].queueKey, 'C');
});

test("search ranks originals and preserves canonical metadata when video results arrive", () => {
  const original = { id: "youtube:original", title: "Close Eyes", artist: "DVRST", kind: "song", album: { id: "album" } };
  const slowed = { id: "youtube:slowed", title: "Close Eyes Slowed Reverb", artist: "DVRST", kind: "song" };
  const unrelated = { id: "youtube:other", title: "Close Eyes", artist: "Someone else", kind: "song" };
  const ranked = rankTracks([unrelated, slowed, original, { ...original, artist: "Uploader", album: null }], "DVRST Close Eyes");
  assert.equal(ranked[0].id, original.id);
  assert.deepEqual(ranked[0].album, { id: "album" });
  assert.equal(ranked.length, 3);
  assert.equal(rankTracks([original, slowed], "DVRST Close Eyes Slowed Reverb")[0].id, slowed.id);
});

test('file drags use the browser format in both interface languages', () => {
  const before = appLanguage();
  try {
    for (const lang of ['en', 'ru']) {
      setLanguage(lang);
      assert.equal(isFileDrag({ types: ['Files'] }), true);
      assert.equal(isFileDrag({ types: ['text/plain'] }), false);
      assert.equal(isFileDrag(null), false);
    }
  } finally { setLanguage(before); }
});

test('YouTube plays previous downloads before contacting the provider', async () => {
  const song = { source: 'youtube', remoteId: 'ao4RCon11eY' };
  const lookup = () => assert.fail('Offline playback tried the internet');
  const native = { invoke: async () => ({ nativePath: 'old.m4a' }) };
  assert.equal((await resolveCatalogAudio(song, native, lookup)).url, 'old.m4a');
  assert.equal(await resolveCatalogAudio(song, null, lookup, false, true), null);
  assert.equal(await resolveCatalogAudio(song, null, (op, args) => {
    assert.equal(op, 'resolve');
    assert.equal(args.source, 'youtube');
    return args.id;
  }), song.remoteId);
  assert.equal(canDownload(song), true);
});

test("discography category filters and sorting leave the source collection intact", () => {
  const releases = [{ title: "Z", year: "2022", type: "Album" }, { title: "B", year: "2025", type: "Single" }, { title: "A", year: "2024", type: "EP" }];
  assert.deepEqual(sortReleases(releases, "albums").map(r => r.title), ["Z"]);
  assert.deepEqual(sortReleases(releases, "singles").map(r => r.title), ["B", "A"]);
  assert.deepEqual(sortReleases(releases, "all", "name").map(r => r.title), ["A", "B", "Z"]);
  assert.deepEqual(sortReleases(releases).map(r => r.title), ["B", "A", "Z"]);
  assert.deepEqual(releases.map(r => r.title), ["Z", "B", "A"]);
});

import { LinuxPlayer } from '../web/player.js';
import { sortPlaylists, queueEntries, moveQueueEntry, playableSelection } from '../web/core.js';

test('pinned playlists stay above recently played playlists without changing their stored order', () => {
  const list = [{ id: 'old' }, { id: 'played', lastPlayedAt: 50 }, { id: 'pinned', pinnedAt: 10, lastPlayedAt: 1 }, { id: 'latest-pin', pinnedAt: 20 }];
  assert.deepEqual(sortPlaylists(list).map(p => p.id), ['latest-pin', 'pinned', 'played', 'old']);
  list[0].lastPlayedAt = 100;
  assert.deepEqual(sortPlaylists(list).map(p => p.id), ['latest-pin', 'pinned', 'old', 'played']);
  list[2].pinnedAt = 0;
  assert.deepEqual(sortPlaylists(list).map(p => p.id), ['latest-pin', 'old', 'played', 'pinned']);
  assert.deepEqual(list.map(p => p.id), ['old', 'played', 'pinned', 'latest-pin']);
});

test('queue edits preserve the playing occurrence when the same song appears twice', () => {
  const track = { id: 'same', source: 'local' };
  let id = 0;
  const queue = queueEntries([track, track, { id: 'third', source: 'local' }, { source: 'unmatched' }], 'playlist', () => String(++id));
  assert.equal(queue.length, 3);
  assert.notEqual(queue[0].queueKey, queue[1].queueKey);
  assert.equal(queue[0].playlistId, 'playlist');
  const moved = moveQueueEntry(queue, 1, 2, 0);
  assert.equal(moved.index, 2);
  assert.equal(moved.queue[moved.index], queue[1]);
  assert.equal(moveQueueEntry(moved.queue, 2, 2, 0).index, 0);
  assert.equal(moveQueueEntry(queue, 1, -1, 9).queue, queue);
  assert.equal(queueEntries(queue)[0].queueKey, queue[0].queueKey);
  const selection = playableSelection([track, { source: 'unmatched' }, track], 2);
  assert.equal(selection.index, 1, 'Starting the second copy jumped to the first copy');
  assert.equal(playableSelection([{ source: 'unmatched' }, track], 0).index, 0);
  assert.equal(playableSelection([{ source: 'unmatched' }], 0).index, -1);
});

test('Linux prepared handoffs change the queue item without stopping or loading audio again', async () => {
  let state = { token: 0, key: '', serial: 0, position: 0, duration: 3, paused: false, ready: true };
  const calls = [];
  const native = { invoke: async (_, { operation, args }) => {
    calls.push(operation);
    if (operation === 'load') state = { ...state, token: args.token, key: args.key };
    if (operation === 'next') state = { ...state, key: args.key, serial: state.serial + 1, position: 0 };
    return { ...state };
  } };
  const player = new LinuxPlayer(native);
  try {
    const changed = [];
    let ended = 0;
    player.addEventListener('trackchange', event => changed.push(event.key));
    player.addEventListener('ended', () => ended++);
    player.setSource('/audio/first.wav', 'first');
    await player.play();
    await player.prepareNext({ key: 'second', url: '/audio/second.wav' });
    assert.equal(await player.advance('wrong'), false);
    assert.equal(await player.advance('second'), true);
    assert.deepEqual(changed, ['second']);
    assert.equal(player.src, '/audio/second.wav');
    assert.equal(calls.filter(op => op === 'load').length, 1);
    assert.equal(calls.filter(op => op === 'stop').length, 0);
    await player.prepareNext({ key: 'second', url: '/audio/second.wav' });
    state = { ...state, serial: 2, position: 0, ended: true };
    player._apply(state);
    assert.deepEqual(changed, ['second', 'second']);
    assert.equal(ended, 0, 'A stale end flag skipped the new queue entry');
    await assert.rejects(player.prepareNext({ key: 'missing' }), /file is missing/);
  } finally { player.dispose(); }
});

test('Linux skips only a confirmed preload and can recover when an earlier preparation fails', async () => {
  let state;
  let rejectSlowPrepare, signalSlowStart;
  const slowStarted = new Promise(resolve => { signalSlowStart = resolve; });
  const skips = [];
  const player = new LinuxPlayer({ invoke: async (_, { operation, args }) => {
    if (operation === 'load') state = { token: args.token, key: args.key, serial: 0, ready: true, paused: false };
    if (operation === 'prepare' && args.key === 'missing') throw new Error('Append failed');
    if (operation === 'prepare' && args.url === '/slow') {
      signalSlowStart();
      await new Promise((_, reject) => { rejectSlowPrepare = reject; });
    }
    if (operation === 'next') {
      skips.push(args.key);
      state = { ...state, key: args.key, serial: state.serial + 1 };
    }
    return { ...state };
  } });
  try {
    player.setSource('/playing', 'current');
    await player.play();
    await assert.rejects(player.prepareNext({ key: 'missing', url: '/missing' }), /Append failed/);
    assert.equal(await player.advance('missing'), false);
    const failed = assert.rejects(player.prepareNext({ key: 'retry', url: '/slow' }), /Interrupted/);
    await slowStarted;
    const premature = player.advance('retry');
    const newer = player.prepareNext({ key: 'retry', url: '/working' });
    rejectSlowPrepare(new Error('Interrupted'));
    await failed;
    await newer;
    assert.equal(await premature, false);
    assert.equal(await player.advance('retry'), true);
    assert.equal(player.entry, 'retry');
    assert.deepEqual(skips, ['retry']);
  } finally { player.dispose(); }
});

test('Linux player connects play, pause, seek, volume, and song changes to native playback', async () => {
  const calls = [];
  let state = { token: 0, position: 0, duration: 0, paused: true, ready: false, ended: false, error: null };
  const native = { invoke: async (command, { operation, args }) => {
    assert.equal(command, 'playback');
    calls.push({ operation, ...args });
    if (operation === 'load') state = { ...state, token: args.token, position: 0, duration: 132, paused: false, ready: true, ended: false };
    if (operation === 'stop') state = { ...state, token: args.token, ready: false, paused: true };
    if (operation === 'pause') state.paused = args.paused;
    if (operation === 'seek') state.position = args.seconds;
    return { ...state };
  } };
  const player = new LinuxPlayer(native);
  try {
    let plays = 0;
    player.addEventListener('play', () => plays++);
    player.load();
    player.src = 'https://tracks.monochrome.st/track/159277913216937984';
    await player.play();
    assert.equal(player.paused, false);
    assert.equal(player.duration, 132);
    assert.equal(plays, 1);
    player.pause();
    await player._chain;
    assert.equal(state.paused, true);
    player.currentTime = 40;
    player.volume = 0.4;
    player.muted = true;
    await player._chain;
    assert.equal(state.position, 40);
    assert.deepEqual(calls.filter(call => call.operation === 'volume').at(-1), { operation: 'volume', volume: 0.4, muted: true });
    await player.play();
    assert.equal(state.paused, false);
    player.removeAttribute('src');
    player.load();
    player.src = 'https://tracks.monochrome.st/track/155142491052445696';
    await player.play();
    assert.equal(state.token, 2);
    assert.equal(player.currentTime, 0);
    assert.equal(calls.filter(call => call.operation === 'load').length, 2);
  } finally { player.dispose(); }
});

test('cancelling a native load ignores its late status', async () => {
  let release;
  const player = new LinuxPlayer({ invoke: async (_, { operation, args }) => {
    if (operation === 'load') return new Promise(resolve => { release = () => resolve({ token: args.token, ready: true, paused: false, duration: 99, position: 5 }); });
    return { token: args.token || 0, ready: false, paused: true };
  } });
  try {
    player.load();
    player.src = 'https://tracks.monochrome.st/track/159277913216937984';
    const pending = player.play();
    await new Promise(resolve => setTimeout(resolve, 5));
    player.removeAttribute('src');
    player.load();
    release();
    await pending;
    await player._chain;
    assert.equal(player.paused, true);
    assert.equal(player.duration, 0);
    assert.equal(player.currentTime, 0);
  } finally { player.dispose(); }
});

test('a failed native load reports an error and can be retried', async () => {
  let attempts = 0;
  const player = new LinuxPlayer({ invoke: async (_, { operation, args }) => {
    if (operation === 'load' && ++attempts === 1) throw new Error('Recording unavailable');
    return { token: args.token || 1, ready: operation !== 'stop', paused: operation === 'stop', duration: 132, position: 0 };
  } });
  try {
    let errors = 0;
    player.addEventListener('error', () => errors++);
    player.load();
    player.src = 'https://tracks.monochrome.st/track/159277913216937984';
    await assert.rejects(player.play(), /Recording unavailable/);
    assert.equal(player.error.message, 'Recording unavailable');
    assert.equal(errors, 1);
    await player.play();
    assert.equal(attempts, 2);
    assert.equal(player.error, null);
    assert.equal(player.paused, false);
  } finally { player.dispose(); }
});

import { canDownload, canDownloadInBulk, resolveCatalogAudio, spotifyPlaceholder, replaceLibraryTrack, replaceLibraryTracks, prepareSpotifyCollections, appendSpotifyPreview, appendSpotifyToPlaylist } from '../web/library.js';

test('switching Linux tracks stops the old sound and ignores its delayed native errors', async () => {
  let state = { token: 0, paused: true, ready: false };
  let failPoll;
  const player = new LinuxPlayer({ invoke: async (_, { operation, args }) => {
    if (operation === 'load') state = { token: args.token, key: args.key, paused: false, ready: true };
    if (operation === 'stop') state = { token: args.token, paused: true, ready: false };
    if (operation === 'state' && failPoll === null) return new Promise((_, reject) => { failPoll = reject; });
    return state;
  } });
  try {
    player.setSource('/audio/a.wav', 'A');
    await player.play();
    // The previous track has a native state request in flight when the new track is selected.
    failPoll = null;
    const pending = player._poll();
    await new Promise(resolve => setImmediate(resolve));
    player.removeAttribute('src');
    player.load();
    failPoll(new Error('old audio disconnected'));
    await pending;
    await player._chain;
    assert.equal(state.ready, false);
    assert.equal(player.paused, true);
    assert.equal(player.src, '');
    assert.equal(player.error, null);
    assert.equal(await player.advance('A'), false);
    player.setSource('/audio/b.wav', 'B');
    await player.play();
    assert.equal(player.entry, 'B');
    assert.equal(player.paused, false);
  } finally { player.dispose(); }
});
import { mergePCLibrary } from '../web/library.js';
import { coverCollage, coverSongs } from '../web/covers.js';

test('generated covers use the first four songs in order and handle missing artwork', () => {
  const album = { tracks: Array.from({ length: 5 }, (_, i) => ({ title: i === 1 ? '<Script>' : `Song ${i}`, artwork: i === 1 ? '' : `https://art.example/${i}.jpg` })) };
  assert.equal(coverSongs(album).length, 4);
  assert.equal(coverSongs({ ...album, coverTracks: [{ title: 'First listed song' }] })[0].title, 'First listed song');
  const cover = coverCollage(album);
  assert.equal((cover.match(/class="cover-tile"/g) || []).length, 4);
  assert.ok(cover.indexOf('/0.jpg') < cover.indexOf('/2.jpg'));
  assert.ok(!cover.includes('/4.jpg') && !cover.includes('<Script>'));
  assert.equal((coverCollage({ tracks: album.tracks.slice(0, 1) }).match(/class="cover-tile"/g) || []).length, 4);
});

test('copying a PC library preserves phone collections and updates stable PC copies without duplicates', () => {
  const local = emptyLibrary();
  local.volume = 0.2;
  local.playlists = [{ id: 'phone-only', name: 'Phone', trackIds: ['own'] }];
  local.liked = ['own'];
  local.downloads = { own: { nativePath: '/phone/own.flac' } };
  const incoming = { ...emptyLibrary(), tracks: { remote: { id: 'remote', title: 'PC song' } }, liked: ['remote'], playlists: [{ id: 'pc-list', name: 'PC', trackIds: ['remote', 'remote'] }] };
  const device = 'a'.repeat(32);
  const merged = mergePCLibrary(local, incoming, device);
  assert.equal(merged.volume, 0.2);
  assert.deepEqual(merged.liked, ['own', 'remote']);
  assert.equal(merged.downloads.own.nativePath, '/phone/own.flac');
  assert.deepEqual(merged.playlists[1].trackIds, ['remote', 'remote']);
  const again = mergePCLibrary(merged, { ...incoming, playlists: [{ ...incoming.playlists[0], name: 'Renamed PC' }] }, device);
  assert.equal(again.playlists.length, 2);
  assert.equal(again.playlists[1].id, merged.playlists[1].id);
  assert.equal(again.playlists[1].name, 'Renamed PC');
  assert.equal(local.playlists.length, 1);
  merged.playlists[1].pinnedAt = 100;
  merged.playlists[1].lastPlayedAt = 200;
  const pinned = mergePCLibrary(merged, incoming, device);
  assert.equal(pinned.playlists[1].pinnedAt, 100);
  assert.equal(pinned.playlists[1].lastPlayedAt, 200);
});

test('Download all skips Navidrome without disabling individual server downloads', () => {
  const server = { source: 'navidrome', remoteId: 'server-song_42' };
  const video = { source: 'youtube', remoteId: 'ao4RCon11eY' };
  const catalog = { source: 'monochrome', remoteId: '159277913216937984' };
  assert.equal(canDownload(server), true);
  assert.equal([server].some(canDownloadInBulk), false);
  assert.deepEqual([server, video, { source: 'local' }, catalog, server].filter(canDownloadInBulk), [video, catalog]);
});

test('downloaded songs resolve from the device without resolving an internet stream', async () => {
  const track = { id: 'monochrome:159277913216937984', remoteId: '159277913216937984', source: 'monochrome' };
  const native = { invoke: async (name, args) => {
    assert.equal(name, 'offline_file');
    assert.equal(args.id, track.remoteId);
    return { nativePath: '/private/app/downloads/song.flac', bytes: 1000 };
  } };
  const resolved = await resolveCatalogAudio(track, native, () => { throw new Error('Offline playback tried the internet'); });
  assert.equal(resolved.url, '/private/app/downloads/song.flac');
  assert.equal(resolved.offline, true);
  assert.equal(canDownload(track), true);
  assert.equal(canDownload({ ...track, source: 'unmatched' }), false);
  assert.equal(canDownload({ source: 'youtube', kind: 'song', remoteId: '../invalid' }), false);
  assert.equal(canDownload({ source: 'youtube', kind: 'video', remoteId: 'ao4RCon11eY' }), true);
});

test('a Monochrome cache miss resolves through the playback session, with offline-only playback and other sources preserved', async () => {
  const track = { source: 'monochrome', remoteId: '159277913216937984', duration: 132 };
  const noEngine = () => assert.fail('A deterministic stream URL started the music engine');
  const native = { invoke: async (name, args) => {
    assert.equal(name, 'offline_file');
    assert.deepEqual(args, { id: track.remoteId, source: track.source });
    return null;
  } };
  const expected = { url: 'https://apiv2.monochrome.st/default/track/159277913216937984?s=test', format: 'flac', duration: 132 };
  const signed = (op, args) => { assert.equal(op, 'resolve'); assert.equal(args.track, track); return expected; };
  assert.deepEqual(await resolveCatalogAudio(track, native, signed), expected);
  assert.deepEqual(await resolveCatalogAudio(track, null, signed, true), expected);
  assert.equal(await resolveCatalogAudio(track, native, noEngine, false, true), null);

  for (const other of [{ source: 'navidrome', remoteId: 'ao4RCon11eY' }, { ...track, remoteId: 'mono:track:' + track.remoteId }]) {
    const result = await resolveCatalogAudio(other, null, (operation, args) => {
      assert.equal(operation, 'resolve');
      assert.deepEqual(args, { id: other.remoteId, source: other.source, track: other, force: true });
      return { url: 'from-engine' };
    }, true);
    assert.equal(result.url, 'from-engine');
  }
});

test('a metadata-only PC import can be filled on Android and is skipped once its audio exists', async () => {
  const incoming = emptyLibrary(), id = 'local:' + 'a'.repeat(64);
  const fileId = 'a'.repeat(64) + '.wav';
  incoming.imports = [id];
  incoming.tracks[id] = { id, fileId, source: 'local', title: 'PC recording' };
  const phone = mergePCLibrary(emptyLibrary(), incoming, 'b'.repeat(32));
  const track = phone.tracks[id];
  let present = false;
  const android = { invoke: async (command, args) => {
    assert.equal(command, 'has_audio');
    assert.deepEqual(args, { id: fileId, bytes: 48 });
    return present;
  } };
  const listed = phone.imports.includes(id);
  assert.equal(listed, true);
  assert.equal(await isDuplicateImport(listed, track, 48, android), false);
  track.nativePath = '/audio/' + fileId;
  assert.equal(await isDuplicateImport(listed, track, 48, android), false);
  present = true;
  assert.equal(await isDuplicateImport(listed, track, 48, android), true);
  assert.equal(await isDuplicateImport(listed, track, 48, null), true);
  incoming.tracks[id].fileId = 'a'.repeat(64) + '.weba';
  const refreshed = mergePCLibrary(phone, incoming, 'b'.repeat(32));
  assert.equal(refreshed.tracks[id].fileId, fileId);
  assert.equal(refreshed.tracks[id].nativePath, track.nativePath);
});

test('every launcher color uses the original waveform, rim and highlights', async () => {
  const { readFile } = await import('node:fs/promises');
  const { iconNames } = await import('../web/preferences.js');
  const shape = async id => (await readFile(new URL(`../web/icons/${id}.svg`, import.meta.url), 'utf8'))
    .replace(/stop-color="#[a-f0-9]+"/gi, 'stop-color="swatch"');
  const original = await shape('green');
  for (const id of Object.keys(iconNames)) assert.equal(await shape(id), original, id);
});

test('app icons stay independent of the old theme across restarts', async (t) => {
  const dataset = { theme: 'amoled' };
  const preferences = new Map([['undertone-theme', 'amoled'], ['undertone-app-icon', 'green']]);
  let nativeIcon = 'blue';
  const bridge = {
    getAppIcon: () => JSON.stringify({ data: nativeIcon }),
    setAppIcon(id) {
      if (id === 'green') return JSON.stringify({ error: 'Launcher unavailable' });
      nativeIcon = id;
      return JSON.stringify({ data: id });
    },
  };
  const favicon = { setAttribute(key, value) { this[key] = value; } };
  const globals = {
    window: { UndertoneDevice: bridge },
    document: { documentElement: { dataset }, querySelector: selector => selector.startsWith('link') ? favicon : null,
      getElementById: () => null, querySelectorAll: () => [] },
    localStorage: { removeItem: key => preferences.delete(key), getItem: key => preferences.get(key), setItem: (key, value) => preferences.set(key, value) },
  };
  for (const [name, value] of Object.entries(globals)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true });
    t.after(() => {
      if (original) Object.defineProperty(globalThis, name, original);
      else delete globalThis[name];
    });
  }
  const { restoreAppIcon, selectAppIcon, iconNames } = await import('../web/app-icon.js');
  assert.equal(Object.keys(iconNames).length, 12);
  await restoreAppIcon();
  assert.equal(dataset.appIcon, 'blue');
  await selectAppIcon('aurora');
  await restoreAppIcon();
  assert.equal(dataset.appIcon, 'aurora');
  assert.equal(nativeIcon, 'aurora');
  await assert.rejects(selectAppIcon('green'));
  assert.equal(dataset.appIcon, 'aurora');
  await Promise.all([selectAppIcon('ice'), selectAppIcon('rose')]);
  assert.equal(nativeIcon, 'rose');
  assert.equal(preferences.get('undertone-app-icon'), 'rose');
});

test('background Spotify results are acknowledged only after the library is saved, and replay after an interrupted save', async () => {
  const { spotifyJobClient } = await import('../web/spotify-job.js');
  const outstanding = Array.from({ length: 77 }, (_, index) => ({ seq: index + 1, id: 's' + index }));
  let fail = true, visible = true;
  const writes = [], acknowledgements = [];
  const client = spotifyJobClient({
    visible: () => visible,
    update() {},
    onError() { visible = false; },
    apply(items) { writes.push(items.map(item => item.seq)); },
    save: async () => { if (fail) throw Error('Disk full'); },
    request: async (operation, args) => {
      if (operation === 'spotify_job_status') return { jobId: 'a', state: 'done', pending: outstanding.length };
      if (operation === 'spotify_job_results') return { jobId: 'a', items: outstanding.filter(item => item.seq > args.after).slice(0, args.limit) };
      assert.equal(operation, 'spotify_job_ack');
      acknowledgements.push(args.through);
      outstanding.splice(0, args.through);
    }
  });
  await client.refresh();
  assert.deepEqual(acknowledgements, []);
  fail = false;
  visible = true;
  await client.refresh();
  assert.deepEqual(acknowledgements, [77]);
  assert.deepEqual(writes[0], writes[1]);
  assert.equal(writes[1].length, 77);
});

test('Android requests return asynchronously, carry provider arguments, and expose engine errors', async () => {
  const originalWindow = globalThis.window;
  globalThis.window = { UndertoneDevice: { request(id, operation, args) {
    queueMicrotask(() => window.__undertoneReply(id, operation === 'remove_download' ? { error: 'Storage unavailable' } : { data: { operation, args: JSON.parse(args) } }));
  } } };
  try {
    const runtime = await import('../web/runtime.js?android-bridge-check');
    const result = await runtime.musicRequest('search', { query: 'DVRST' });
    assert.deepEqual(result, { operation: 'music', args: { operation: 'search', args: { query: 'DVRST' } } });
    const download = await runtime.nativeRuntime.invoke('download_track', { id: 'ao4RCon11eY', source: 'youtube' });
    assert.equal(download.args.source, 'youtube');
    assert.deepEqual(await runtime.nativeRuntime.invoke('link_discover'), { operation: 'link_discover', args: {} });
    for (const operation of ['link_phone_start', 'link_phone_status', 'link_phone_stop']) {
      const args = { session: 'visible-dialog' };
      assert.deepEqual(await runtime.nativeRuntime.invoke(operation, args), { operation, args });
    }
    await assert.rejects(runtime.nativeRuntime.invoke('remove_download', { id: 'ao4RCon11eY', source: 'youtube' }), /Storage unavailable/);
  } finally { globalThis.window = originalWindow; }
});

test('Android streams export bytes and restores paged tracks without a single oversized bridge reply', async () => {
  const originalWindow = globalThis.window;
  const input = Buffer.alloc(700001, 0xa3);
  const chunks = [];
  const file = new Blob([input]);
  file.name = 'Мне нравится.csv';
  file.arrayBuffer = () => { throw new Error('Full export was read at once'); };
  const ok = data => JSON.stringify({ data });
  let cleaned = 0, fail = false;
  globalThis.window = { UndertoneDevice: {
    beginImport: () => ok('job'),
    appendImport(token, part) {
      assert.equal(token, 'job');
      const chunk = Buffer.from(part, 'base64');
      assert.ok(chunk.length <= 32768);
      chunks.push(chunk);
      return ok(true);
    },
    request(id, operation, payload) {
      assert.equal(operation, 'parse_spotify');
      assert.equal(decodeURIComponent(JSON.parse(payload).filename), file.name);
      queueMicrotask(() => window.__undertoneReply(id, { data: {
        collections: [{ name: 'a', firstPage: 0, pageCount: 1 }, { name: 'b', firstPage: 1, pageCount: 2 }]
      } }));
    },
    importPage(token, page) {
      assert.equal(token, 'job');
      if (fail) throw new Error('Page unavailable');
      return JSON.stringify([page * 2, page * 2 + 1]);
    },
    endImport(token) { assert.equal(token, 'job'); cleaned++; return ok(true); }
  } };
  try {
    const { parseSpotifyFile } = await import('../web/runtime.js?android-export-pages');
    assert.deepEqual((await parseSpotifyFile(file)).collections, [
      { name: 'a', tracks: [0, 1] }, { name: 'b', tracks: [2, 3, 4, 5] }
    ]);
    assert.deepEqual(Buffer.concat(chunks), input);
    assert.equal(cleaned, 1);
    fail = true;
    await assert.rejects(parseSpotifyFile(file), /Page unavailable/);
    assert.equal(cleaned, 2);
  } finally { globalThis.window = originalWindow; }
});

test('desktop imports use bounded binary writes, read each collection in order and clean up failed jobs', async () => {
  const originalWindow = globalThis.window;
  const content = new Uint8Array(600003).fill(41);
  const file = new Blob([content]);
  file.name = 'Тест 100%.csv';
  file.arrayBuffer = () => { throw Error('Read entire file'); };
  const parts = [];
  let ends = 0, fail = false;
  globalThis.window = { __TAURI__: { core: { async invoke(command, args, options) {
    if (command === 'begin_spotify_file') return 'session';
    if (command === 'spotify_job') return args;
    if (command === 'append_spotify_file') {
      assert.equal(options.headers['x-import-job'], 'session');
      assert.ok(args.byteLength <= 262144);
      parts.push(args);
      return;
    }
    assert.equal(args.token, 'session');
    if (command === 'finish_spotify_file') {
      assert.equal(decodeURIComponent(args.filename), file.name);
      return { collections: [{ firstPage: 0, pageCount: 2 }, { firstPage: 2, pageCount: 1 }] };
    }
    if (command === 'spotify_file_page') {
      if (fail) throw Error('Page unavailable');
      return JSON.stringify([args.page]);
    }
    assert.equal(command, 'end_spotify_file');
    ends++;
  } } } };
  try {
    const { parseSpotifyFile, spotifyJobRequest } = await import('../web/runtime.js?desktop-import');
    assert.deepEqual(await parseSpotifyFile(file), { collections: [{ tracks: [0, 1] }, { tracks: [2] }] });
    assert.deepEqual(Buffer.concat(parts), Buffer.from(content));
    assert.equal(ends, 1);
    fail = true;
    await assert.rejects(parseSpotifyFile(file), /Page unavailable/);
    assert.equal(ends, 2);
    assert.deepEqual(await spotifyJobRequest('spotify_job_pause', { jobId: 'saved' }), { operation: 'spotify_job_pause', args: { jobId: 'saved' } });
  } finally { globalThis.window = originalWindow; }
});

test('Spotify matching preserves playlist positions, liked membership, and original identifiers', async () => {
  const seed = { title: 'Close Eyes', artist: 'DVRST', album: 'Close Eyes', uri: 'spotify:track:1234567890123456789012' };
  const original = await spotifyPlaceholder(seed);
  assert.equal((await spotifyPlaceholder(seed)).id, original.id);
  const library = { tracks: { [original.id]: original }, liked: [original.id], recent: [], playlists: [{ trackIds: ['before', original.id, 'after', original.id] }] };
  const track = replaceLibraryTrack(library, original.id, { id: 'monochrome:159277913216937984', title: seed.title, artist: seed.artist, source: 'monochrome' });
  assert.deepEqual(library.playlists[0].trackIds, ['before', track.id, 'after', track.id]);
  assert.deepEqual(library.liked, [track.id]);
  assert.deepEqual(track.spotifyUris, [seed.uri]);
  assert.equal(library.tracks[original.id], undefined);
});

test('Spotify preview enforces the 20,000-song total across multiple files and links', () => {
  const state = { collections: [] };
  appendSpotifyPreview(state, [{ tracks: Array(12000) }]);
  appendSpotifyPreview(state, [{ tracks: Array(7999) }, { tracks: Array(1) }]);
  assert.throws(() => appendSpotifyPreview(state, [{ tracks: Array(1) }]), /20,000/);
  assert.equal(state.collections.length, 3);
  assert.equal(state.previewCount, 20000);
});

test('a large repeat Spotify export resumes the original playlist while preserving distinct selections', async () => {
  const records = Array.from({ length: 2400 }, (_, index) => ({
    title: `Track ${index}`, artist: 'Artist', album: 'Album', uri: `spotify:track:${index}`
  }));
  const oldFormat = { title: 'Older format', artist: 'Artist', album: 'Album' };
  const all = [records[0], ...records, oldFormat];
  const selected = [{ name: 'Road', kind: 'playlist', tracks: all }, { name: 'Likes', kind: 'liked', tracks: [records[0], records[0], oldFormat] }];
  const library = { tracks: {}, playlists: [], liked: [], recent: [] };
  const prepared = await prepareSpotifyCollections(library, selected);
  assert.equal(prepared.placeholders.size, 2401);
  assert.equal(Object.keys(library.tracks).length, 0);
  library.tracks = Object.fromEntries(prepared.placeholders);
  library.liked = [...prepared.liked];
  library.playlists = prepared.playlists;
  const playlist = library.playlists[0];
  const legacyId = (await spotifyPlaceholder(oldFormat)).id;
  assert.deepEqual(playlist.trackIds, [...all.slice(0, -1).map(record => record.uri), legacyId]);
  const recording = { id: 'monochrome:1', source: 'monochrome', title: 'First' };
  replaceLibraryTracks(library, [[records[0].uri, recording], [legacyId, recording]]);
  assert.deepEqual(library.liked, [recording.id]);
  assert.deepEqual(playlist.trackIds.slice(0, 2), [recording.id, recording.id]);
  assert.equal(playlist.trackIds.at(-1), recording.id);
  const retry = await prepareSpotifyCollections(library, selected);
  assert.equal(retry.playlists.length, 0);
  assert.equal(retry.placeholders.size, 0);
  assert.deepEqual([...retry.liked], [recording.id]);
  assert.equal(retry.reused.get(playlist.id), playlist.spotifyImportKey);
  // Upgrade an unedited playlist saved by 0.0.6, which had no fingerprint.
  delete playlist.spotifyImportKey;
  const legacy = await prepareSpotifyCollections(library, [selected[0], selected[0]]);
  assert.ok(legacy.reused.has(playlist.id));
  assert.equal(legacy.playlists.length, 1);
  playlist.spotifyImportKey = legacy.reused.get(playlist.id);
  const distinct = await prepareSpotifyCollections(library, [
    { ...selected[0], tracks: all.slice(1) },
    { ...selected[0], sourceUrl: 'https://open.spotify.com/playlist/another-id' }
  ]);
  assert.equal(distinct.playlists.length, 2);
});

test('a batch of provider results respects intervening manual choices and merges aliases once', async () => {
  const originals = await Promise.all(['a', 'b', 'c'].map(uri => spotifyPlaceholder({ uri, title: uri, artist: 'A' })));
  const otherPlaylist = { trackIds: ['x', 'y'] };
  const unchanged = otherPlaylist.trackIds;
  const library = { tracks: Object.fromEntries(originals.map(track => [track.id, track])), liked: ['a', 'x', 'b', 'c'], recent: ['c', 'b', 'a'], playlists: [{ trackIds: ['c', 'a', 'b', 'a'] }, otherPlaylist] };
  const manual = { id: 'monochrome:manual', source: 'monochrome' };
  const automatic = { id: 'monochrome:auto', source: 'monochrome', spotifyUris: ['prior'] };
  replaceLibraryTrack(library, 'c', manual);
  const applied = replaceLibraryTracks(library, originals.map(track => [track.id, automatic]));
  assert.deepEqual([...applied.keys()], ['a', 'b']);
  assert.deepEqual(library.tracks[automatic.id].spotifyUris, ['prior', 'a', 'b']);
  assert.deepEqual(library.liked, [automatic.id, 'x', manual.id]);
  assert.deepEqual(library.recent, [manual.id, automatic.id]);
  assert.deepEqual(library.playlists[0].trackIds, [manual.id, automatic.id, automatic.id, automatic.id]);
  assert.equal(otherPlaylist.trackIds, unchanged);
});

test('import into an existing playlist appends in source order and can be retried after matching', async () => {
  const a = { title: 'A', artist: 'One', uri: 'spotify:track:a' };
  const b = { title: 'B', artist: 'Two' };
  const source = [
    { name: 'Export', kind: 'playlist', tracks: [a, b, a] },
    { name: 'Saved', kind: 'liked', tracks: [b, a] }
  ];
  const target = { id: 'one', name: 'My playlist', trackIds: ['original'] };
  const other = { id: 'two', name: 'Another', trackIds: ['keep'] };
  const library = { tracks: {}, playlists: [target, other], liked: ['keep-liked'], recent: [] };
  const prepared = await prepareSpotifyCollections(library, source, target.id);
  assert.equal(prepared.playlists.length, 0);
  assert.equal(prepared.liked.size, 0);
  target.trackIds.push('added-during-preview');
  appendSpotifyToPlaylist(target, prepared.additions);
  library.tracks = Object.fromEntries(prepared.placeholders);
  const bId = (await spotifyPlaceholder(b)).id;
  assert.deepEqual(target.trackIds, ['original', 'added-during-preview', a.uri, bId, a.uri, bId, a.uri]);
  assert.deepEqual(library.liked, ['keep-liked']);
  assert.deepEqual(other.trackIds, ['keep']);
  replaceLibraryTracks(library, [[a.uri, { id: 'matched-a', source: 'monochrome' }], [bId, { id: 'matched-b', source: 'youtube' }]]);
  const retry = await prepareSpotifyCollections(library, source, target.id);
  assert.equal(retry.placeholders.size, 0);
  const beforeRetry = target.trackIds;
  appendSpotifyToPlaylist(target, retry.additions);
  assert.equal(target.trackIds, beforeRetry);
  assert.deepEqual(target.trackIds.slice(2), ['matched-a', 'matched-b', 'matched-a', 'matched-b', 'matched-a']);
  appendSpotifyToPlaylist(other, retry.additions);
  assert.deepEqual(other.trackIds.slice(1), target.trackIds.slice(2));
  assert.throws(() => appendSpotifyToPlaylist(undefined, retry.additions), /playlist is gone/);
});

test('a manual correction remaps playlist and likes while retaining the downloaded file', () => {
  const library = emptyLibrary();
  const previous = { id: 'youtube:wrong', source: 'youtube', title: 'Wrong recording',
    spotifyUris: ['spotify:track:record'], importRecord: { title: 'Intended song', artist: 'Artist' } };
  const correct = { id: 'monochrome:correct', source: 'monochrome', title: 'Intended song' };
  library.tracks[previous.id] = previous;
  library.downloads[previous.id] = { nativePath: '/saved/old.m4a' };
  library.playlists = [{ trackIds: [previous.id, previous.id] }];
  library.liked = [previous.id];
  assert.equal(replaceLibraryTracks(library, [[previous.id, correct]]).size, 0);
  replaceLibraryTracks(library, [[previous.id, correct]], { correction: true });
  assert.deepEqual(library.playlists[0].trackIds, [correct.id, correct.id]);
  assert.deepEqual(library.liked, [correct.id]);
  assert.deepEqual(library.tracks[correct.id].importRecord, previous.importRecord);
  assert.deepEqual(library.tracks[correct.id].spotifyUris, previous.spotifyUris);
  assert.equal(library.downloads[previous.id].nativePath, '/saved/old.m4a');
  assert.equal(library.tracks[previous.id].spotifyUris, undefined);
});

test('Navidrome cover IDs survive sync but private images and keys do not', async () => {
  const { accountSnapshot } = await import('../web/account-library.js');
  const { coverCollage } = await import('../web/covers.js');
  const track = { id: 'navidrome:abc', source: 'navidrome', remoteId: 'abc', title: 'Title', artist: 'Artist',
    coverId: 'al-art', artwork: 'data:image/png;base64,private', apiKey: 'secret' };
  const snapshot = accountSnapshot({ liked: [track.id], tracks: { [track.id]: track } });
  assert.doesNotMatch(JSON.stringify(snapshot), /private|secret/);
  assert.equal(snapshot.tracks[track.id].coverId, 'al-art');
  assert.match(coverCollage({ tracks: [snapshot.tracks[track.id]] }), /data-cover-id="al-art"/);
});

test('restore the canonical YouTube video ID before checking device storage', async () => {
  const { supportedRecording } = await import('../web/library.js');
  const song = supportedRecording({ id: 'youtube:abcd-E_0123', source: 'youtube', remoteId: 'old' });
  const native = { invoke: async (name, args) => {
    assert.equal(name, 'offline_file');
    assert.deepEqual(args, { id: 'abcd-E_0123', source: 'youtube' });
    return { nativePath: 'saved.m4a' };
  } };
  const result = await resolveCatalogAudio(song, native, () => assert.fail('requested stream'), true);
  assert.equal(result.url, 'saved.m4a');
});
