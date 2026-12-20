import test from 'node:test';
import assert from 'node:assert/strict';
import { activeLyricIndex, lyricPosition, lyricLead } from '../web/lyrics.js';
import { searchSources } from '../web/search.js';
import { emptyLibrary } from '../web/core.js';
import { mergePCLibrary } from '../web/library.js';

test('lyrics can cross a line between samples and stop on pause or stall', () => {
  const lines = [{time: 3, text:'one'}, {time: 4, text:'two'}];
  assert.equal(lyricLead(), 1);
  assert.equal(lyricLead('Better Lyrics'), 0);
  assert.equal(activeLyricIndex(lines, lyricPosition(2.8, 201, true, 1)), 1);
  assert.equal(activeLyricIndex(lines, lyricPosition(2.8, 201, false, 1)), 0);
  assert.equal(lyricPosition(0, 1000, true, 0), .55);
  assert.equal(lyricPosition(30, 0, true, -.25), 29.75);
  const frames = Array.from({length: 120}, (_, i) => lyricPosition(0, i * 1000 / 240, true, 0));
  assert.equal(new Set(frames).size, 120);
});

test('results arrive before a slow private server and merge in source order', async () => {
  const pending = {}, shown = [];
  const request = op => new Promise(resolve => { pending[op] = resolve; });
  const result = searchSources(request, 'song', false, true, () => true, r => shown.push(r.tracks));
  pending.search({tracks:['catalog'], artists:[], albums:[], needsFallback:true});
  await Promise.resolve();
  assert.deepEqual(shown, [['catalog']]);
  pending.navidrome({tracks:['private']});
  await Promise.resolve();
  assert.deepEqual(shown[1], ['private','catalog']);
  assert.equal(pending.fallback, undefined);
  assert.deepEqual((await result).tracks, ['private','catalog']);
});

test('stale searches skip both previews and further lookups', async () => {
  const calls = [];
  await searchSources(async op => {
    calls.push(op);
    return { tracks: ['old'], artists: [], albums: [], needsFallback: true };
  }, 'old', false, true, () => false, () => assert.fail('obsolete preview'));
  assert.deepEqual(calls, ['navidrome','search']);
});

test('copying playlists back and forth keeps originals and avoids nested copies', () => {
  const pcId = 'a'.repeat(32), phoneId = 'b'.repeat(32);
  let pc = emptyLibrary(), phone = emptyLibrary();
  pc.playlists.push({ id:'mix', name:'PC', trackIds:['a','a'] });
  phone.playlists.push({ id:'phone', name:'Phone', trackIds:['b','c','b'] });
  phone.liked = ['b'];
  phone = mergePCLibrary(phone, pc, pcId, phoneId);
  phone.playlists[1].trackIds.push('c');
  for (let i=0; i<3; i++) {
    pc = mergePCLibrary(pc, phone, phoneId, pcId);
    phone = mergePCLibrary(phone, pc, pcId, phoneId);
  }
  assert.equal(pc.playlists.length, 2);
  assert.equal(phone.playlists.length, 2);
  assert.equal(phone.playlists[0].id, 'phone');
  assert.equal(pc.playlists[0].id, 'mix');
  assert.deepEqual(pc.playlists[0].trackIds, ['a','a','c']);
  assert.deepEqual(pc.playlists[1].trackIds, ['b','c','b']);
  assert.deepEqual(pc.liked, ['b']);
});
