import { gzipSync } from 'node:zlib';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { convertV4MiniflareOptions, Miniflare } from 'miniflare';
import {
  accountSnapshot, activateAccountLibrary, applyAccountSnapshot, decodeSnapshot, mergeAccountSnapshots
} from '../../web/account-library.js';
import { emptyLibrary } from '../../web/core.js';

const path = name => fileURLToPath(new URL(name, import.meta.url));
const hash = value => createHash('sha256').update(value).digest('hex');
const day = 86400;
const soon = () => Math.floor(Date.now() / 1000) + day;
const raw = id => ({ id, source: 'monochrome', title: id, artist: 'Artist', nativePath: '/device/local.flac' });
const snapshot = (liked, list, name = 'Mix') => accountSnapshot({
  liked, playlists: [{ id: 'mix', name, trackIds: list }], tracks: Object.fromEntries([...liked, ...list].map(id => [id, raw(id)]))
});

test('library sync preserves the exact Monochrome recording ID as a string', () => {
  const id = 'monochrome:175366268671557632';
  const track = { ...raw(id), recordingId: '198091630517948416' };
  const library = { liked: [id], tracks: { [id]: track } };
  assert.equal(decodeSnapshot(JSON.stringify(accountSnapshot(library))).tracks[id].recordingId, track.recordingId);
  for (const invalid of [undefined, 198091630517948416, '1', 'wrong']) {
    track.recordingId = invalid;
    assert.equal(accountSnapshot(library).tracks[id].recordingId, undefined);
  }
});

test('library sync preserves distinct edits, removals, repeated tracks, and device downloads', () => {
  const base = snapshot(['song-a', 'song-b'], ['song-a', 'song-b', 'song-a']);
  const here = snapshot(['song-b', 'song-c'], ['song-a', 'song-a', 'song-c'], 'Renamed');
  const there = snapshot(['song-d', 'song-a', 'song-b'], ['song-a', 'song-b', 'song-a', 'song-d']);
  const merged = mergeAccountSnapshots(base, here, there);
  assert.deepEqual(merged.liked, ['song-c', 'song-d', 'song-b']);
  assert.deepEqual(merged.playlists[0].trackIds, ['song-a', 'song-a', 'song-d', 'song-c']);
  assert.equal(merged.playlists[0].name, 'Renamed');
  assert.equal(merged.tracks['song-a'].nativePath, undefined);
  assert.deepEqual(decodeSnapshot(JSON.stringify(merged)), merged);

  const device = emptyLibrary();
  device.downloads['song-a'] = { nativePath: '/device/local.flac' };
  device.tracks['song-a'] = raw('song-a');
  applyAccountSnapshot(device, merged);
  assert.equal(device.downloads['song-a'].nativePath, '/device/local.flac');
  assert.equal(device.tracks['song-a'].nativePath, '/device/local.flac');
  assert.equal(accountSnapshot(device).downloads, undefined);

  activateAccountLibrary(device, '11');
  assert.deepEqual(device.liked, merged.liked);
  device.liked = ['song-b'];
  activateAccountLibrary(device, '');
  assert.deepEqual(device.liked, merged.liked);
  activateAccountLibrary(device, '22');
  assert.deepEqual(device.liked, []);
  activateAccountLibrary(device, '11');
  assert.deepEqual(device.liked, ['song-b']);
  assert.equal(device.downloads['song-a'].nativePath, '/device/local.flac');
});

test('Cloudflare accounts accept free and GitHub sign-ins and protect concurrent library writes', async t => {
  let identity = 11;
  const miniflare = new Miniflare(convertV4MiniflareOptions({
    modules: true, scriptPath: path('./worker.js'), compatibilityDate: '2026-11-23',
    serviceBindings: { NAVIDROME: async request => {
      const form = new URLSearchParams(await request.text());
      assert.equal(request.headers.has('Authorization'), false);
      assert.equal(form.get('apiKey'), 'gateway-test');
      assert.equal(form.has('url'), false);
      return Response.json({ path: new URL(request.url).pathname, id: form.get('id') });
    } },
    d1Databases: { DB: 'test-accounts' }, bindings: { NAVIDROME_GATEWAY_KEY: 'gateway-test', GENIUS_ACCESS_TOKEN: 'test-secret', GITHUB_CLIENT_ID: 'test-client', OWNER_GITHUB_ID: '11' },
    cf: false,
    outboundService: async request => {
      const url = new URL(request.url);
      if (url.host === 'github.com' && url.pathname === '/login/device/code') {
        return Response.json({ device_code: String(identity), user_code: 'TEST-CODE', interval: 5, expires_in: 900 });
      }
      if (url.host === 'github.com' && url.pathname === '/login/oauth/access_token') {
        const values = new URLSearchParams(await request.text());
        return Response.json({ access_token: values.get('device_code') });
      }
      if (url.host === 'api.github.com' && url.pathname === '/user') {
        const id = Number(request.headers.get('Authorization').slice(7));
        return Response.json({ id, login: 'account-' + id });
      }
      if (url.origin === 'https://api.genius.com' && url.pathname === '/search') {
        assert.equal(request.headers.get('Authorization'), 'Bearer test-secret');
        assert.equal(url.searchParams.get('q'), 'Artist + Song');
        return Response.json({ response: { hits: [{ type: 'song', result: {
          title: 'Song', primary_artist: { name: 'Artist' }, url: 'https://genius.com/Artist-song-lyrics', extra: 'private'
        } }] } });
      }
      throw new Error('Unexpected OAuth request');
    }
  }));
  t.after(() => miniflare.dispose());
  const db = await miniflare.getD1Database('DB');
  const migration = await readFile(path('./migrations/0001_accounts.sql'), 'utf8');
  const statements = migration.replace(/^--.*$/gm, '').trim().split(/;\s*(?=CREATE |$)/).filter(Boolean);
  await db.batch(statements.map(sql => db.prepare(sql)));
  await db.prepare(await readFile(path('./migrations/0002_credentials.sql'), 'utf8')).run();
  const blocks = await readFile(path('./migrations/0003_library_blocks.sql'), 'utf8');
  await db.batch(blocks.trim().split(/;\s*(?=CREATE |$)/).filter(Boolean).map(sql => db.prepare(sql)));
  const api = (route, options = {}, token) => miniflare.dispatchFetch('http://undertone.test' + route, {
    ...options, headers: { ...options.headers, ...(token ? { Authorization: 'Bearer ' + token } : {}) }
  });
  const start = async (id, invite = '') => {
    identity = id;
    const reply = await api('/v1/sign-in', { method: 'POST', body: JSON.stringify({ invite }) });
    assert.equal(reply.status, 200, await reply.clone().text());
    const flow = await reply.json();
    await db.prepare('UPDATE sign_ins SET next_poll = 0 WHERE hash = ?').bind(hash(flow.token)).run();
    return flow.token;
  };
  const poll = token => api('/v1/sign-in/poll', { method: 'POST' }, token);
  assert.equal((await api('/v1/library')).status, 401);

  const owner = await start(11);
  const a = await start(11);
  const profile = await (await poll(owner)).json();
  assert.equal(profile.navidrome, true);
  assert.equal(JSON.stringify(profile).includes('gateway-test'), false);
  assert.equal((await (await api('/v1/session', {}, owner)).json()).navidrome, true);
  const music = (token, method, body = 'id=demo&apiKey=override&url=bad') =>
    api('/v1/navidrome/' + method, { method: 'POST', body }, token);
  assert.equal((await music('', 'ping')).status, 401);
  assert.equal((await music(owner, 'deleteUser')).status, 404);
  assert.equal((await music(owner, 'stream', 'id=../bad')).status, 400);
  for (const method of ['ping', 'stream', 'download', 'search3', 'getCoverArt']) {
    const response = await music(owner, method);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).path, '/rest/' + method + '.view');
  }
  const other = await start(22);
  assert.equal((await (await poll(other)).json()).navidrome, undefined);
  assert.equal((await music(other, 'stream')).status, 404);
  assert.equal((await poll(a)).status, 200);
  assert.equal((await api('/v1/invites', { method: 'POST' }, owner)).status, 404);
  const password = (route, proof = hash('test')) => api('/v1/' + route, {
    method: 'POST', body: JSON.stringify({ username: 'test_user', proof })
  });
  const result1 = await password('register');
  assert.equal(result1.status, 201);
  const { token: member, user } = await result1.json();
  assert.match(user.id, /^local:/);
  assert.equal(user.navidrome, undefined);
  assert.equal((await music(member, 'search3')).status, 404);
  assert.equal((await password('register')).status, 409);
  assert.equal((await password('login', hash('wrong'))).status, 401);
  assert.deepEqual((await (await password('login')).json()).user, user);
  assert.equal((await api('/v1/session', {}, member)).status, 200);
  const get = (token, etag) => api('/v1/library', { headers: etag ? { 'If-None-Match': etag } : {} }, token);
  const put = (token, etag, body) => api('/v1/library', { method: 'PUT', headers: { 'If-Match': etag }, body }, token);
  const search = token => api('/v1/genius', { method: 'POST', body: 'Artist + Song' }, token);
  assert.equal((await search()).status, 401);
  const hits = await (await search(member)).json();
  assert.equal(hits.hits[0].result.title, 'Song');
  assert.equal(hits.hits[0].result.extra, undefined);
  const blank = await get(owner);
  const initialRevision = blank.headers.get('ETag');
  assert.equal(await blank.text(), '');
  const large = JSON.stringify({ value: 'X'.repeat(199989) + '🎵' + 'ö'.repeat(1100000) });
  const small = JSON.stringify(snapshot(['song-a'], ['song-a']));
  const writes = await Promise.all([put(owner, initialRevision, large), put(a, initialRevision, small)]);
  assert.deepEqual(writes.map(reply => reply.status).sort(), [204, 412]);
  const result = await get(a);
  assert.equal(await result.text(), writes[0].ok ? large : small);
  assert.equal((await get(a, result.headers.get('ETag'))).status, 304);
  assert.equal(await (await get(member)).text(), '');
  const compressed = body => api('/v1/library', {
    method: 'PUT', headers: { 'If-Match': initialRevision, 'Content-Type': 'application/gzip' }, body
  }, member);
  assert.equal((await compressed('broken')).status, 400);
  const saved = await compressed(gzipSync(large));
  assert.equal(saved.status, 204);
  const received = await get(member);
  assert.equal(received.headers.get('X-Library-Revision'), saved.headers.get('ETag'));
  assert.equal(await received.text(), large);
  assert.equal((await compressed(gzipSync(small))).status, 412);
  // New clients exchange verified blocks. A failed stage or a stale writer
  // must never expose an incomplete library, even to an old reader.
  const { manifestType, libraryBlocks, pullBlocks, pushBlocks } = await import('../../web/library-sync.js');
  const transfer = (token, revision, count = () => {}) => async (path, { method, body, type }) => {
    const response = await api('/v1/' + path, { method, body, headers: {
      'If-Match': revision, 'Content-Type': type || 'text/plain'
    } }, token);
    const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(await response.arrayBuffer());
    if (path.includes('/blocks/')) count(Buffer.byteLength(body || text));
    return { ok: response.ok, status: response.status, text, headers: response.headers };
  };
  const first = snapshot(Array.from({ length: 2400 }, (_, i) => 't' + i), ['t4', 't4', 't5']);
  const prev = received.headers.get('ETag');
  const stage = transfer(member, prev);
  const legacy = await api('/v1/library', { headers: { Accept: manifestType } }, member);
  assert.equal(await pullBlocks(await legacy.text(), {}, stage), large);
  const pieces = await libraryBlocks(first);
  const manifest = { method: 'PUT', type: manifestType, body: JSON.stringify(pieces.ids) };
  const key = 'library/blocks/' + pieces.ids[0];
  assert.equal((await stage('library', manifest)).status, 409);
  assert.equal((await stage(key, { method: 'PUT', body: 'wrong' })).status, 400);
  assert.equal((await stage(key, { method: 'PUT', body: pieces.blocks.get(pieces.ids[0]) })).status, 204);
  assert.equal((await stage(key, { method: 'GET' })).status, 412);
  assert.equal(await (await get(member)).text(), large);
  const full = await pushBlocks(first, stage);
  assert.equal(full.status, 204);
  const next = full.headers.get('ETag');
  assert.equal((await stage('library', manifest)).status, 412);
  assert.equal((await transfer(owner, result.headers.get('ETag'))(key, { method: 'GET' })).status, 412);
  assert.equal(await (await get(member)).text(), JSON.stringify(first));
  const second = structuredClone(first);
  second.preferences = { repeat: 'all' };
  let bytes = 0;
  const delta = await pushBlocks(second, transfer(member, next, n => bytes += n));
  assert.equal(delta.status, 204);
  assert.ok(bytes > 0 && bytes < 100);
  const view = await api('/v1/library', { headers: { Accept: manifestType } }, member);
  assert.equal(view.headers.get('Content-Type'), manifestType);
  const current = view.headers.get('ETag');
  const cached = await get(member, current);
  assert.equal(cached.status, 304);
  assert.equal(cached.headers.get('X-Library-Protocol'), 'blocks-v1');
  let fetched = 0;
  const text = await pullBlocks(await view.text(), first, transfer(member, current, n => fetched += n));
  assert.equal(text, JSON.stringify(second));
  assert.equal(bytes, fetched);
  const race = await Promise.all([transfer(member, current)('library', { ...manifest, body: JSON.stringify((await libraryBlocks(second)).ids) }), put(member, current, small)]);
  assert.deepEqual(race.map(r => r.status).sort(), [204, 412]);
  const winner = await get(member);
  assert.equal(await winner.text(), race[0].ok ? JSON.stringify(second) : small);
  assert.equal((await put(member, winner.headers.get('ETag'), small)).status, 204);
  assert.equal((await db.prepare('SELECT count(*) AS n FROM library_blocks WHERE account_id=?').bind(user.id).first()).n, 0);
  assert.equal((await api('/v1/session', { method: 'DELETE' }, a)).status, 204);
  assert.equal((await get(a)).status, 401);
  assert.equal((await music(a, 'download')).status, 401);
  assert.equal((await get(owner)).status, 200);
});

test('portable settings merge per field, preserve privacy and stay with the signed-in user', () => {
  const settings = { primary: '#abcdef', secondary: '#fedcba', scale: 100, icon: 'aurora' };
  const clean = preferences => accountSnapshot({ preferences });
  const base = clean(settings);
  const local = clean({ ...settings, primary: '#123456', token: 'secret', scale: 300, password: 'secret' });
  const remote = clean({ ...settings, secondary: '#111111', scale: 125 });
  assert.equal(JSON.stringify(local).includes('secret'), false);
  assert.equal(local.preferences.scale, undefined);
  const merged = mergeAccountSnapshots(base, clean({ ...settings, primary: '#123456' }), remote);
  assert.deepEqual(merged.preferences, { ...remote.preferences, primary: '#123456' });
  assert.deepEqual(mergeAccountSnapshots(accountSnapshot(), clean({icon:'green'}), remote), remote);
  const device = emptyLibrary();
  device.preferences = { ...settings };
  activateAccountLibrary(device, '11');
  device.preferences.icon = 'coral';
  activateAccountLibrary(device, '');
  activateAccountLibrary(device, '22');
  assert.deepEqual(device.preferences, {});
  activateAccountLibrary(device, '11');
  assert.equal(device.preferences.icon, 'coral');
});
