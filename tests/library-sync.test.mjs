import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { libraryBlocks, pullBlocks, manifestType } from '../web/library-sync.js';
import { accountSettings, retryDelay } from '../web/accounts.js';
import { accountOrigin } from '../web/account-config.js';
import { emptyLibrary } from '../web/core.js';

test('blocks round-trip non-ASCII runs, repeated chunks and internal byte order marks', async () => {
  const value = { tracks: { x: '音🎧\ufeff'.repeat(65000) }, playlists: [{ name: '🎵' }, { name: '🎵' }] };
  const { blocks, ids } = await libraryBlocks(value);
  assert.ok(ids.length > 3);
  for (const piece of blocks.values()) assert.ok(Buffer.byteLength(piece) <= 96 * 1024);
  const read = async path => ({ ok: true, text: blocks.get(path.split('/').pop()) });
  assert.equal(await pullBlocks(JSON.stringify(ids), {}, read), JSON.stringify(value));
  await assert.rejects(pullBlocks(JSON.stringify(ids), {}, async () => ({ ok: true, text: 'truncated' })), /offline/);
  await assert.rejects(pullBlocks(JSON.stringify(ids), {}, async () => ({ status: 412 })), /conflict/);
});

test('client negotiates blocks on 304, coalesces likes and respects retry delays across focus and edits', async t => {
  assert.deepEqual([0,1,2,6,90].map(retryDelay), [5000,10000,20000,300000,300000]);
  const user = { id: '18', login: 'test' };
  const globals = ['window','document','localStorage','fetch','setInterval'];
  const original = globals.map(name => Object.getOwnPropertyDescriptor(globalThis,name));
  t.after(() => globals.forEach((name,i) => {
    if (original[i]) Object.defineProperty(globalThis,name,original[i]);
    else delete globalThis[name];
  }));
  let poll;
  globalThis.setInterval = fn => { poll = fn; };
  globalThis.window = new EventTarget();
  globalThis.document = new EventTarget();
  document.documentElement = { classList: { toggle() {} } };
  globalThis.localStorage = { getItem: () => JSON.stringify({origin: accountOrigin, token:'a'.repeat(64), user}) };
  const device = emptyLibrary();
  const blocks = new Map();
  let revision = '"0"', commits = 0, requests = 0, fail = false, failed = false;
  const headers = () => ({ ETag: revision, 'X-Library-Protocol': 'blocks-v1' });
  globalThis.fetch = async (url, opts) => {
    requests++;
    if (url.endsWith('session')) return Response.json(user);
    if (fail) { failed = true; return new Response('unavailable',{ status: 503 }); }
    if (opts.method === 'GET') {
      assert.equal(opts.headers.get('Accept'), manifestType);
      if (opts.headers.has('If-None-Match')) return new Response(null, {status:304,headers:headers()});
      return new Response('', {headers: headers()});
    }
    assert.equal(opts.headers.get('If-Match'), revision);
    if (url.includes('/blocks/')) {
      blocks.set(url.split('/').pop(), opts.body);
      return new Response(null,{status:204});
    }
    assert.equal(opts.headers.get('Content-Type'), manifestType);
    const ids = JSON.parse(opts.body);
    const missing = ids.filter(id => !blocks.has(id));
    if (missing.length) return Response.json({missing}, {status:409});
    const received = JSON.parse(ids.map(id => blocks.get(id)).join(''));
    assert.deepEqual(received.liked, device.liked);
    revision = '"' + crypto.randomUUID() + '"';
    commits++;
    return new Response(null, {status:204,headers:headers()});
  };
  async function waitFor(fn) {
    for (let i=0; i<160 && !fn(); i++) await sleep(20);
    assert.ok(fn());
  }
  const client = accountSettings({ dialog: Object.assign(new EventTarget(),{open:false, dataset:{}}),
    readLibrary:()=>device, platform:'android', onLibraryChange(){}, persist:async()=>{} });
  await client.start();
  await waitFor(() => device.cloud?.accounts[user.id]?.etag === revision);
  poll();
  await sleep(50);
  for (const id of ['a','b','c']) {
    device.liked.push(id);
    device.tracks[id] = { id, title:id, artist:'🎧', source:'monochrome' };
    client.changed();
  }
  await waitFor(() => commits === 1);
  fail = true;
  poll();
  await waitFor(() => failed);
  const before = requests;
  device.liked.pop();
  client.changed();
  window.dispatchEvent(new Event('focus'));
  poll();
  await sleep(100);
  assert.equal(requests, before);
  fail = false;
  poll();
  window.dispatchEvent(new Event('focus'));
  // Manual sync bypasses the delay; simulate a full remote fetch here.
  const server = await libraryBlocks(device.cloud.accounts[user.id].base);
  const fetch = globalThis.fetch;
  globalThis.fetch = (url, opts) => opts.method === 'GET' && url.endsWith('/library')
    ? new Response(JSON.stringify(server.ids), {headers:{...headers(),'Content-Type':manifestType}}) : fetch(url, opts);
  client.actions['account-sync']();
  await waitFor(() => commits === 2);
});
