import test from 'node:test';
import assert from 'node:assert/strict';
import { accountSettings, libraryRevision } from '../web/accounts.js';
import { emptyLibrary } from '../web/core.js';
import { toHex, hsv } from '../web/palette.js';
import { curve, presets } from '../web/equalizer.js';
import { coverColors } from '../web/cover-palette.js';
import { setTimeout as sleep } from 'node:timers/promises';

test('color picker, cover pair and EQ extremes', () => {
  for (const hex of ['#ff11ff','#991113','#000000','#aeaeae','#57edbc']) assert.equal(toHex(hsv(hex)),hex);
  const [a,,,b] = coverColors([222,0,0,255,1,1,245,255]);
  assert.deepEqual(new Set([a,b]),new Set([0,240]));
  for (const values of Object.values(presets)) assert.equal(values.length,5);
  assert.match(curve([12,0,0,0,-12]), /^M0 0 .*100 H100$/);
});

test('two devices sync on launch, edits and resume with edge-compressed ETags', async t => {
  assert.throws(() => libraryRevision('W/"unrelated"'));
  let offlineUpload = false;
  let revision = '"0"', body = '', writes = 0;
  const user = { id: '1', login: 'test' };
  const globals = ['window','document','localStorage','fetch','setInterval'];
  const original = globals.map(name => Object.getOwnPropertyDescriptor(globalThis,name));
  t.after(() => globals.forEach((name,i) => {
    if (original[i]) Object.defineProperty(globalThis,name,original[i]);
    else delete globalThis[name];
  }));
  globalThis.setInterval = () => {};
  globalThis.window = new EventTarget();
  globalThis.document = new EventTarget();
  document.documentElement = { classList: { toggle() {} } };
  globalThis.localStorage = { getItem: () => JSON.stringify({
    origin: 'https://undertone-accounts.skyblock-native-250w.workers.dev', token: 'a'.repeat(64), user
  }) };
  globalThis.fetch = async (url, opts) => {
    if (url.endsWith('session')) return Response.json(user);
    if (opts.method === 'PUT') {
      if (offlineUpload) throw new Error('offline');
      if (opts.headers.get('If-Match') !== revision) return new Response(null,{status:412});
      body = opts.body;
      revision = '"' + crypto.randomUUID() + '"';
      writes++;
      return new Response(null,{status:204,headers:{ETag:revision}});
    }
    if (opts.headers.get('If-None-Match') === revision) return new Response(null,{status:304});
    return new Response(body,{headers:{ETag:'W/'+revision}});
  };
  async function waitFor(fn) {
    for(let i=0;i<100 && !fn();i++) await sleep(20);
    assert.ok(fn());
  }
  async function device(library, platform) {
    const client = accountSettings({ dialog:Object.assign(new EventTarget(),{open:false, dataset:{}}), readLibrary:()=>library, platform,
      onLibraryChange(){}, persist:async()=>{} });
    await client.start();
    return client;
  }
  const pc = emptyLibrary(), phone = emptyLibrary();
  pc.downloads.x = { nativePath: '/private/song.flac' };
  pc.liked = ['x'];
  pc.tracks.x = {id:'x', title:'X', artist:'A', source:'monochrome'};
  const desktop = await device(pc,'linux');
  await waitFor(()=>writes === 1);
  const mobile = await device(phone,'android');
  await waitFor(()=>phone.liked.includes('x'));
  assert.deepEqual(phone.downloads,{});
  phone.playlists.push({ id:'mix',name:'Morning',trackIds:['x'] });
  phone.preferences = { icon:'ice', scale:120, primary:'#123abc', secondary:'#342112', glass:true, eq:{enabled:true, name:'Rock', custom:[0,0,0,0,0]} };
  mobile.changed();
  await waitFor(()=>writes === 2);
  window.dispatchEvent(new Event('focus'));
  await waitFor(()=>pc.playlists.length === 1);
  assert.deepEqual(pc.preferences, phone.preferences);
  pc.liked = [];
  desktop.changed();
  await waitFor(()=>writes === 3);
  window.dispatchEvent(new Event('undertone-resume'));
  await waitFor(()=>!phone.liked.length);
  assert.equal(pc.downloads.x.nativePath,'/private/song.flac');
  assert.equal(phone.playlists[0].name, 'Morning');

  // A phone with its own local edits must show incoming songs even if
  // uploading the combined library fails. Retry without dropping either side.
  const third = emptyLibrary();
  third.liked = ['y'];
  third.tracks.y = { id: 'y', title: 'Y', artist: 'A', source: 'monochrome' };
  offlineUpload = true;
  const tablet = await device(third, 'android');
  await waitFor(() => third.playlists.length === 1);
  assert.deepEqual(third.liked, ['y']);
  assert.equal(third.cloud.accounts[user.id].base.liked.length, 0);
  offlineUpload = false;
  tablet.actions['account-sync']();
  await waitFor(() => writes === 4);
  assert.deepEqual(JSON.parse(body).liked, ['y']);
  assert.equal(JSON.parse(body).playlists[0].name, 'Morning');
});
