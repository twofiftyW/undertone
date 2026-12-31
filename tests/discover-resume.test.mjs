import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tasteProfile, mixes } from '../web/discover.js';
import { resumeSelection } from '../web/resume.js';
import { prepareSpotifyCollections } from '../web/library.js';
import { emptyLibrary } from '../web/core.js';

const song = (id, artist, genre = '', title = id) => ({ id, artist, genre, title, source:'navidrome', duration:120 });
function fixture() {
  const library = emptyLibrary();
  library.tracks = { a: song('a','Most','Phonk'), b: song('b','Recent','Rock'), c: song('c','Neighbour','Phonk') };
  library.recent = ['b'];
  library.playlists = [{ id:'p', name:'Mix', trackIds:['a','c','b'] }];
  return library;
}

test('Discover ranks minutes above recency, includes new artists and excludes the same recording from another source', () => {
  const taste = tasteProfile(fixture(), [{id:'a', ms:40*60000}, {id:'b',ms:20000}]);
  assert.equal(taste.seeds[0].name, 'Most');
  assert.equal(taste.tags[0], 'Phonk');
  assert.equal(taste.similar[0].name, 'Neighbour');
  const {sections} = mixes([{tracks:[song('duplicate','MOST','', 'A'), song('d','Most'),song('b','Recent')]},
    {tracks:[song('e','New'),song('d','Most')]}], taste);
  assert.equal(sections[0].kind, 'new');
  assert.deepEqual(sections.flatMap(s=>s.tracks.map(t=>t.id)).sort(), ['c','d','e']);
  assert.deepEqual(mixes([],taste).sections[0].tracks.map(t=>t.id), ['c']);
});

test('Discover interleaves tracks across artists and rotates recommendations without repeating heard songs', () => {
  const taste = tasteProfile(fixture(), [{id:'a',ms:90_000}]);
  const input = ['Most','Recent'].map(name=>({tracks:Array.from({length:10},(_,i)=>song(name+i,name,'Phonk'))}));
  const shelves = mixes(input,taste,1).sections;
  assert.deepEqual(shelves.find(s=>s.kind==='mix').tracks.map(t=>t.id), ['Most1','Recent1','Most2','Recent2']);
  assert.equal(shelves.find(s=>s.kind==='genre').genre, 'Phonk');
});

test('resume uses only current account metadata, ignores deleted IDs, rebuilds playlist context and resets a finished song', () => {
  const library = fixture();
  const start = resumeSelection(library,{id:'c',playlistId:'p',time:52.25,url:'https://stale.invalid'});
  assert.equal(start.index,1);
  assert.equal(start.position,52.25);
  assert.equal(start.tracks[start.index],library.tracks.c);
  assert.equal(resumeSelection(library,{id:'deleted'}),null);
  assert.equal(resumeSelection(library,{id:'a',time:120}).position,0);
  assert.equal(resumeSelection(library).tracks[0].id,'b');
  assert.equal(resumeSelection(emptyLibrary()),null);
});

test('reimporting a sanitized filename repairs only its original title without duplicating or overwriting renames', async () => {
  const library = emptyLibrary();
  const entry = {name:'echoes_of_chill',kind:'playlist',tracks:[{title:'A',artist:'B'}]};
  const {playlists} = await prepareSpotifyCollections(library,[entry]);
  library.playlists = playlists;
  const cleaned = {...entry,name:'echoes of chill',fileLabel:entry.name};
  const again = await prepareSpotifyCollections(library,[cleaned]);
  assert.equal(again.playlists.length,0);
  assert.equal(again.repairedNames.get(playlists[0].id),cleaned.name);
  playlists[0].name = 'manual_edit';
  assert.equal((await prepareSpotifyCollections(library,[cleaned])).repairedNames.size,0);
});
