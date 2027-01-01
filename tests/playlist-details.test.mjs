import { test } from 'node:test';
import assert from 'node:assert/strict';
import { accountSnapshot, applyAccountSnapshot, decodeSnapshot, mergeAccountSnapshots } from '../web/account-library.js';
import { emptyLibrary } from '../web/core.js';
import { mergePCLibrary } from '../web/library.js';
import { playlistDetails } from '../web/playlist-details.js';
import { playlistForm } from '../web/playlist-editor.js';

const cover = 'data:image/jpeg;base64,/9j/4AAQSkZJRg==';
const playlist = { id: 'list', name: 'Mix', trackIds: ['a','b','a'] };
const snapshot = changes => accountSnapshot({ playlists: [{ ...playlist, ...changes }] });

test('account sync preserves independent edits to cover, description and songs, including removal', () => {
  const base = snapshot({});
  const edited = mergeAccountSnapshots(base, snapshot({cover}), snapshot({description: 'Road trip', trackIds: ['c', ...playlist.trackIds]}));
  const library = emptyLibrary();
  applyAccountSnapshot(library, decodeSnapshot(JSON.stringify(edited)));
  assert.deepEqual(library.playlists[0], { ...playlist, cover, description: 'Road trip', trackIds: ['c','a','b','a'] });
  const cleared = mergeAccountSnapshots(edited, snapshot({description: 'Road trip'}), snapshot({cover}));
  assert.deepEqual(cleared.playlists, [playlist]);
});

test('PC transfers add and clear playlist details on the existing copy', () => {
  const id = 'a'.repeat(32);
  const library = mergePCLibrary(emptyLibrary(), snapshot({cover, description:'Evening'}), id);
  assert.equal(library.playlists[0].cover, cover);
  assert.equal(library.playlists[0].description, 'Evening');
  const updated = mergePCLibrary(library, snapshot({}), id);
  assert.equal(updated.playlists.length, 1);
  assert.equal(updated.playlists[0].cover, undefined);
  assert.equal(updated.playlists[0].description, undefined);
});

test('covers are bounded JPEG data, never URLs, and descriptions render as plain text', () => {
  for (const invalid of ['file:///x','https://example.test/x','data:image/svg+xml,<svg>',cover+'!','data:image/jpeg;base64,/9j/'+'A'.repeat(65536)]) {
    assert.deepEqual(snapshot({cover:invalid}).playlists, [playlist]);
  }
  assert.deepEqual(playlistDetails({ description:'   ' }), {});
  assert.equal(playlistDetails({ description:'a'.repeat(301) }).description.length, 300);
  assert.doesNotMatch(playlistForm({...playlist, description:'</textarea><img src=x>'}), /<img src=x>/);
});
