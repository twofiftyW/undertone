import test from 'node:test';
import assert from 'node:assert/strict';
import { coverColors } from '../web/cover-palette.js';
import { activeLyricIndex, createLyricsLoader, createLyricsSession, lyricsKey, lyricsQuery, parseLrc } from '../web/lyrics.js';

const track = { source: 'local', id: 'local:first', title: ' North   Star ', artist: ' Звезда ', album: { title: 'Live' }, duration: 12.6 };

test('lookup uses the playing recording and its stable ID across queue entries', () => {
  assert.deepEqual(lyricsQuery({ ...track, importRecord: { title: 'An older match' } }),
    { title: 'North Star', artist: 'Звезда', album: 'Live', duration: 13 });
  assert.equal(lyricsKey(track), lyricsKey({ ...track, queueKey: 'next-copy', album: undefined, duration: 0 }));
  assert.notEqual(lyricsKey(track), lyricsKey({ ...track, id: 'local:second' }));
  const metadataOnly = { artist: 'Moon', title: 'Song', album: 'Live', duration: 90 };
  assert.equal(lyricsKey(metadataOnly), lyricsKey({ ...metadataOnly, title: ' song ', artist: 'MOON' }));
  assert.notEqual(lyricsKey(metadataOnly), lyricsKey({ ...metadataOnly, album: 'Acoustic' }));
  assert.notEqual(lyricsKey(metadataOnly), lyricsKey({ ...metadataOnly, duration: 120 }));
  assert.deepEqual(lyricsQuery({ title: 'Song', artists: [{ name: 'A' }, { name: 'B' }], duration: Infinity }),
    { title: 'Song', artist: 'A, B', album: '', duration: 0 });
});

test('missing artist from an imported filename never causes a network request', async () => {
  const load = createLyricsLoader(() => assert.fail('unexpected request'));
  for (const incomplete of [null, { title: 'Hi', artists: {} }, { ...track, artist: 'Your files' }, { ...track, artist: 'Unknown artist' }]) {
    assert.deepEqual(await load(incomplete), { kind: 'missing' });
    assert.equal(await load(incomplete, { cacheOnly: true }), null);
  }
});

test('LRC supports repeated stamps, simultaneous lines, word tags, offsets and silent gaps', () => {
  const lines = parseLrc('\ufeff[ar:Z]\r\n[00:03.1][00:09.100] <00:03.10>North <00:03.40>Star\r\n[00:03:10]Север\r\n[00:06]\r\n[01:02.005]End\r\n[offset:+100]');
  assert.deepEqual(lines, [
    { time: 3, text: 'North Star\nСевер' }, { time: 5.9, text: '' },
    { time: 9, text: 'North Star' }, { time: 61.905, text: 'End' },
  ]);
  for (const [position, expected] of [[3, 0], [5.9, -1], [9, 2], [100, 3], [0, -1], [3.1, 0], [Infinity, -1]]) {
    assert.equal(activeLyricIndex(lines, position), expected);
  }
  assert.deepEqual(parseLrc('[00:10.00]Line\n[offset:-250]'), [{ time: 10.25, text: 'Line' }]);
});

test('prefers timed lyrics with words, falls back to plain and distinguishes instrumental from missing', async () => {
  const result = record => createLyricsLoader(async () => record)(track);
  assert.deepEqual(await result({ syncedLyrics: '[00:02.50]Line', plainLyrics: 'Other' }), { kind: 'timed', lines: [{ time: 2.5, text: 'Line' }] });
  assert.deepEqual(await result({ syncedLyrics: '[ar:artist]\n[00:00.00]\n[00:90]bad', plainLyrics: 'first\r\n\r\nsecond' }),
    { kind: 'plain', text: 'first\n\nsecond' });
  assert.deepEqual(await result({ instrumental: true }), { kind: 'instrumental' });
  assert.deepEqual(await result(null), { kind: 'missing' });
  assert.deepEqual(await result({ syncedLyrics: '', plainLyrics: ' ' }), { kind: 'missing' });
});

test('two taps share a fetch, a concurrent cache-only read stays offline and a new loader uses the saved record', async () => {
  const disk = new Map();
  const requests = [];
  let finish;
  const gate = new Promise(resolve => { finish = resolve; });
  const fetch = async ({ key, cacheOnly }) => {
    requests.push(cacheOnly);
    if (disk.has(key)) return disk.get(key);
    if (cacheOnly) return null;
    await gate;
    const record = { plainLyrics: 'Saved line' };
    disk.set(key, record);
    return record;
  };
  const load = createLyricsLoader(fetch);
  assert.equal(requests.length, 0);
  const first = load(track);
  const second = load({ ...track, queueKey: 'copy' });
  assert.equal(await load(track, { cacheOnly: true }), null);
  assert.deepEqual(requests, [false, true]);
  finish();
  assert.deepEqual(await first, { kind: 'plain', text: 'Saved line' });
  assert.deepEqual(await second, await first);
  const reopened = createLyricsLoader(fetch);
  assert.deepEqual(await reopened({ ...track, duration: 0 }, { cacheOnly: true }), await first);
  assert.deepEqual(requests, [false, true, true]);
});

test('an offline error can be retried and a failed cache write still shows the words', async () => {
  let attempts = 0;
  const load = createLyricsLoader(async () => {
    if (++attempts === 1) throw new Error('offline');
    return { plainLyrics: 'Available', storageFailed: true };
  });
  await assert.rejects(load(track), /offline/);
  assert.deepEqual(await load(track), { kind: 'plain', text: 'Available', storageFailed: true });
});

test('the open reader follows track changes and seeks without showing superseded lyrics', async () => {
  let visible = false;
  const requested = [], rendered = [], highlighted = [], replies = [];
  const session = createLyricsSession(item => {
    requested.push(item.id);
    return new Promise(resolve => replies.push(resolve));
  }, {
    isOpen: () => visible,
    show: () => { visible = true; },
    close: () => { visible = false; },
    render: result => rendered.push(result),
    highlight: index => highlighted.push(index),
  });

  const second = { ...track, id: 'local:second' };
  session.trackChanged(track);
  assert.deepEqual(requested, []);
  const firstRead = session.open(track);
  const nextRead = session.trackChanged(second);
  session.trackChanged({ ...second, queueKey: 'another-occurrence' });
  assert.deepEqual(requested, [track.id, second.id]);
  const timed = { kind: 'timed', lines: [{ time: 0, text: 'First line' }, { time: 9, text: 'Second line' }] };
  session.sync(10);
  replies[1](timed);
  await nextRead;
  replies[0]({ kind: 'plain', text: 'Words from the earlier track' });
  await firstRead;
  assert.deepEqual(rendered, [timed]);
  session.sync(1);
  assert.deepEqual(highlighted, [1, 0]);

  const closedRead = session.trackChanged(track);
  session.trackChanged(null);
  replies[2](timed);
  await closedRead;
  assert.equal(visible, false);
  session.trackChanged(second);
  session.sync(30);
  assert.equal(requested.length, 3);
  assert.deepEqual(rendered, [timed]);
  assert.deepEqual(highlighted, [1, 0]);
});

test('saved verses display before their refresh and upgrade at the current playback position', async () => {
  const rendered = [], highlighted = [], refreshes = [];
  let visible = false;
  const load = createLyricsLoader(async ({ refreshSync }) => {
    if (!refreshSync) return { plainLyrics: 'One\nTwo', refreshSync: true };
    return new Promise(resolve => refreshes.push(resolve));
  });
  const session = createLyricsSession(load, {
    show() { visible = true; },
    isOpen: () => visible,
    render: content => rendered.push(content.kind),
    highlight: index => highlighted.push(index),
  });
  const opening = session.open(track);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(rendered, ['plain']);
  session.sync(12);
  refreshes[0]({ syncedLyrics: '[00:01]One\n[00:10]Two' });
  await opening;
  assert.deepEqual(rendered, ['plain', 'timed']);
  assert.deepEqual(highlighted, [1]);

  const reopened = session.open(track);
  await new Promise(resolve => setImmediate(resolve));
  visible = false;
  refreshes[1]({ syncedLyrics: '[00:03]Obsolete' });
  await reopened;
  assert.deepEqual(rendered, ['plain', 'timed', 'plain']);
});

test('dark borders leave the cover accent visible, while grayscale and transparent covers keep their tone', () => {
  const darkCover = rgb => new Uint8ClampedArray([
    ...Array.from({ length: 96 }, () => [2, 2, 2, 255]).flat(),
    ...Array.from({ length: 4 }, () => [...rgb, 255]).flat(),
  ]);
  const red = coverColors(darkCover([240, 16, 12]));
  const blue = coverColors(darkCover([8, 14, 210]));
  assert.equal(red[0], 0);
  assert.equal(blue[0], 240);
  assert.ok(red[1] > 30 && blue[1] > 30);
  assert.ok(red[2] >= 24 && blue[2] >= 24);
  assert.equal(coverColors(darkCover([188, 188, 188]))[1], 0);
  assert.equal(coverColors([255, 0, 0, 0]), null);
});

test('a confirmed miss disables lyrics for this song only, even after the reader closes', async () => {
  const availability = [], requests = [];
  let visible = false;
  const session = createLyricsSession(() => new Promise(resolve => requests.push(resolve)), {
    show() { visible = true; }, isOpen: () => visible, render() {},
    availability(value) { availability.push(value); }
  });
  const first = session.open(track);
  visible = false;
  requests[0]({ kind: 'missing', reason: 'token' });
  await first;
  assert.equal(session.unavailable, true);
  await session.open(track);
  assert.equal(requests.length, 1);
  const next = session.trackChanged({ ...track, id: 'song2' });
  assert.equal(session.unavailable, false);
  requests[1]({ kind: 'error' });
  await next;
  assert.equal(session.unavailable, true);
  const instrumental = session.trackChanged({ ...track, id: 'song3' });
  requests[2]({ kind: 'instrumental' });
  await instrumental;
  assert.equal(availability.at(-1), false);
});

test('failed lookups hide the reader, and reopening retries without changing tracks', async () => {
  for (const failure of [() => { throw new Error('offline'); },
    () => ({ reason: 'error', matched: false, geniusURL: 'https://genius.com/search' }),
    () => ({ reason: 'error' })]) {
    const enabled = [];
    let attempts = 0, content;
    const load = createLyricsLoader(() => ++attempts === 1 ? failure() : { plainLyrics: 'Recovered' });
    const session = createLyricsSession(load, {
      show() {}, isOpen: () => true, render(value) { content = value; },
      availability(value) { enabled.push(value); }
    });
    await session.open(track);
    assert.equal(session.unavailable, true);
    assert.equal(enabled.at(-1), false);
    await session.open(track);
    assert.equal(session.unavailable, false);
    assert.deepEqual(enabled, [false, true]);
    assert.equal(content.text, 'Recovered');
  }
});

test('a matched Genius page can still be opened when verification is required', async () => {
  const match = { matched: true, reason: 'page', geniusURL: 'https://genius.com/example-lyrics' };
  let content;
  const session = createLyricsSession(createLyricsLoader(() => match), {
    show() {}, isOpen: () => true, render(value) { content = value; }
  });
  await session.open(track);
  assert.equal(session.unavailable, false);
  assert.equal(content.geniusURL, match.geniusURL);
  await session.readGenius(async () => 'Verified words', track);
  assert.equal(content.text, 'Verified words');
});

test('changing source separates pending lookups and only accepts a known preference', async t => {
  const { cleanPreferences, preferences, storePreferences } = await import('../web/preferences.js');
  const values = new Map();
  globalThis.localStorage = { getItem: key => values.get(key) ?? null, setItem: (key,v) => values.set(key,v), removeItem: key => values.delete(key) };
  globalThis.document = { documentElement: { style: {setProperty() {}}, classList: {toggle() {}} } };
  t.after(() => { delete globalThis.localStorage; delete globalThis.document; });
  assert.deepEqual(cleanPreferences({ lyricsSources:{ automatic:false, order:['lrclib','lrclib','genius'] } }), {});
  const queries = [];
  const load = createLyricsLoader(async q => { queries.push(q.order); return { plainLyrics: 'Test' }; });
  const first = load(track);
  const order = ['lrclib', 'genius', 'karaoke'];
  storePreferences({ lyricsSources:{ automatic:false, order } });
  assert.deepEqual(preferences().lyricsSources, { automatic:false, order });
  await Promise.all([first, load(track)]);
  storePreferences({ lyricsSources:{ automatic:true, order } });
  await load(track);
  assert.deepEqual(preferences().lyricsSources.order, order);
  const defaults = ['karaoke', 'lrclib', 'genius'];
  assert.deepEqual(queries, [defaults, order, defaults]);
});

test('a new source retries a confirmed miss and can replace a cached timeline with Genius text', async () => {
  let calls = 0;
  const rendered = [];
  const session = createLyricsSession(async (_, options) => {
    if (!calls++) return { kind:'missing' };
    if (options?.refreshSync) return { kind:'plain', text:'Test', provider:'Genius' };
    return { kind:'timed', lines:[], refreshSync:true };
  }, { show() {}, isOpen: () => true, render: content => rendered.push(content.kind), highlight() {} });
  await session.open(track);
  assert.equal(session.unavailable,true);
  await session.providerChanged(track);
  assert.equal(session.unavailable,false);
  assert.deepEqual(rendered, ['missing', 'timed', 'plain']);
});
