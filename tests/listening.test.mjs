import test from 'node:test';
import assert from 'node:assert/strict';
import { dateKey, weeks, summarize, desktopListening, pruneStats, readStats } from '../web/listening.js';

class Storage extends Map {
  get length() { return this.size; }
  key(i) { return [...this.keys()][i]; }
  getItem(key) { return this.get(key); }
  setItem(key, value) { this.set(key, value); }
  removeItem(key) { this.delete(key); }
}

test('weeks start Monday and end Sunday, including a change of year', () => {
  const week = weeks(new Date(2027, 0, 3, 23, 59))[0];
  assert.equal(week.key, '2026-12-28');
  assert.equal(dateKey(week.end), '2027-01-03');
  assert.equal(weeks(new Date(2027, 0, 4))[0].key, '2027-01-04');
});

test('prune exactly a calendar month after closing, clamped to February, for all accounts', () => {
  // The week starting Jan 24 ends at midnight Jan 31; Feb has only 28 days.
  const store = new Storage();
  const k = 'undertone.listening.v1:';
  for (const owner of ['a','b']) store.set(k + owner + ':2022-01-30', '{}');
  store.set('other', 'keep');
  store.set(k + 'b:2022-01-31', '{}');
  pruneStats(store, weeks(new Date(2022,1,27,23,59)));
  assert.equal(store.size, 4);
  pruneStats(store, weeks(new Date(2022,1,28)));
  assert.deepEqual([...store.keys()], ['other', k+'b:2022-01-31']);
  const visible = day => weeks(new Date(2026,11,day)).some(w => w.key === '2026-11-23');
  assert.equal(visible(29), true);
  assert.equal(visible(30), false);
});

test('rank songs and primary artists by listening time, not queue occurrences', () => {
  const week = weeks(new Date(2026,11,29))[0];
  const result = summarize([
    { day: week.key, id:'1', primary:'Anne', artist:'Anne, Lee', ms:20000 },
    { day: '2026-12-29', id:'1', artist:'Anne', ms:30000 },
    { day: week.key, id:'2', artist:'Lee', ms:48000 },
    { day: week.key, id:'3', artist:'LEE', ms:10000 },
    { day: '2026-12-27', id:'4', artist:'Other', ms:1000000 },
  ], week);
  assert.equal(result.ms, 108000);
  assert.deepEqual(result.daily, [78000,30000,0,0,0,0,0]);
  assert.equal(result.songs[0].id, '1');
  assert.equal(result.artists[0].name, 'Lee');
  assert.equal(result.artists[0].ms, 58000);
});

test('skip seeks, stalls and pauses, split midnight, and isolate accounts without storing audio paths', () => {
  const storage = new Storage(), stats = desktopListening(storage);
  const track = { id:'1', queueKey:'slot1', nativePath:'private', artwork:'file:///private', title:'Night' };
  const monday = new Date(2026,11,28).getTime();
  const sample = (ms, pos, playing=true) => stats.sample('one',track,pos,playing,monday+ms,ms+10000);
  sample(-500, 0); sample(500,1); sample(750, 40); sample(1750,40); sample(2250,40.5,false);
  sample(4000,40.5,false); stats.reset();
  const dates = weeks(new Date(monday));
  const rows = readStats(storage,'one',dates);
  assert.equal(summarize(rows,dates[0]).ms,1000);
  assert.equal(summarize(rows,dates[1]).ms,500);
  assert.equal(readStats(storage,'two',dates).length,0);
  assert.doesNotMatch(JSON.stringify(rows),/private/);
});

test('optional server falls back when slow or unavailable and returns fast matches', async () => {
  globalThis.window = {};
  try {
    const { serverPreference } = await import('../web/playback-session.js');
    assert.equal(await serverPreference(() => new Promise(()=>{}), 5), null);
    assert.equal(await serverPreference(() => Promise.reject(new Error('offline'))), null);
    assert.deepEqual(await serverPreference(async () => ({url:'local'})), {url:'local'});
  } finally { delete globalThis.window; }
});

test('historical credits use matching artist IDs, not song covers or other collaborators', async () => {
  const { statsCredit } = await import('../web/stats-portraits.js');
  const id = 'mono:artist:152942198986379264';
  const get = () => ({ artists: [{ id, name: 'Anne' }, { name: 'Lee' }] });
  const old = { id: 'monochrome:1', primary: 'ANNE', artwork: 'https://example.org/song.jpg' };
  assert.deepEqual(statsCredit(old, get), { artistId: id, portrait: '', catalogArtist: true });
  assert.equal(statsCredit({ ...old, primary: 'Lee' }, get).artistId, '');
  assert.equal(statsCredit({ ...old, artistId: id }, () => null).artistId, id);
  assert.equal(statsCredit({ id: 'local:1', artist: 'Private' }, () => null).catalogArtist, false);
});

test('new desktop rows preserve the primary ID for later weeks even after library removal', () => {
  const storage = new Storage(), stats = desktopListening(storage);
  const track = { id:'monochrome:1', queueKey:'slot1', artists:[{ name:'Ann', id:'mono:artist:152942198986379264' }] };
  const now = new Date(2026,11,30,12).getTime();
  stats.sample('one',track,0,true,now,0);
  stats.sample('one',track,2,false,now+2000,2000);
  const dates = weeks(new Date(now));
  const summary = summarize(readStats(storage,'one',dates),dates[0]);
  assert.equal(summary.artists[0].artistId, track.artists[0].id);
  assert.equal(summary.artists[0].ms, 2000);
});
