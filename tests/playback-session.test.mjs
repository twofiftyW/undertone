import { test } from 'node:test';
import assert from 'node:assert/strict';

// Exercise the real dialog and shared session promise without contacting the provider.
async function setup(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const frames = [], buttons = [], exchanges = [];
  let box, status;
  globalThis.window = new EventTarget();
  window.__TAURI__ = { core: { invoke: async (_, {args}) => {
    exchanges.push(args.token);
    return { session: 'test', expires: Date.now() / 1000 + 600 };
  } } };
  globalThis.document = {
    body: { append() {} },
    createElement(tag) {
      const el = { style: {}, append() {}, setAttribute() {}, after() {}, remove() {} };
      if (tag === 'dialog') {
        box = el;
        box.showModal = () => { box.open = true; };
        box.close = () => { if (box.open) { box.open = false; box.onclose(); } };
      }
      if (tag === 'p') status = el;
      if (tag === 'button') buttons.push(el);
      if (tag === 'iframe') { el.contentWindow = {}; frames.push(el); }
      return el;
    },
  };
  t.after(() => { delete globalThis.window; delete globalThis.document; });
  const { ensurePlaybackSession } = await import('../web/playback-session.js');
  const session = ensurePlaybackSession(true);
  function send(state, frame = frames.at(-1), origin = 'https://monochrome.st') {
    window.dispatchEvent(Object.assign(new Event('message'), {
      origin, source: frame.contentWindow, data: { type: 'monochrome-challenge', state, token: 'fixture' },
    }));
  }
  return { frames, box, status, retry: buttons[0], cancel: buttons[1], send, session, exchanges, ensurePlaybackSession };
}

test('automatic retries back off, ignore duplicates and stale frames, and stop after two attempts', async t => {
  const { frames, status, send, session, exchanges } = await setup(t);
  const first = frames[0];
  first.onerror({ currentTarget:first });
  t.mock.timers.tick(5000);
  send('error');
  t.mock.timers.tick(4999);
  assert.equal(frames.length, 1);
  t.mock.timers.tick(1);
  assert.equal(frames.length, 2);
  first.onerror({ currentTarget:first });
  send('done', first);
  send('error', frames[1], 'https://unrelated.invalid');
  assert.match(status.textContent, /Loading/);
  send('error');
  t.mock.timers.tick(19999);
  assert.equal(frames.length, 2);
  t.mock.timers.tick(1);
  send('error');
  t.mock.timers.tick(120000);
  assert.equal(frames.length, 3);
  assert.match(status.textContent, /Please try again/);
  send('done');
  await session;
  assert.deepEqual(exchanges, ['fixture']);
});

test('a slow or interactive challenge is never replaced, and late success serves both callers once', async t => {
  const { frames, send, session, ensurePlaybackSession, exchanges, box } = await setup(t);
  const concurrent = ensurePlaybackSession(true);
  t.mock.timers.tick(60000);
  send('error');
  send('interactive');
  t.mock.timers.tick(60000);
  send('idle');
  send('error');
  send('done');
  await Promise.all([session, concurrent]);
  t.mock.timers.tick(60000);
  assert.equal(frames.length, 1);
  assert.equal(box.open, false);
  assert.deepEqual(exchanges, ['fixture']);
});

test('manual retry supersedes an automatic retry, and cancel stops all work', async t => {
  const { frames, retry, cancel, session, send, exchanges } = await setup(t);
  send('error');
  retry.onclick();
  t.mock.timers.tick(12000);
  assert.equal(frames.length, 2);
  send('error');
  cancel.onclick();
  await assert.rejects(session, /cancelled/);
  send('done');
  t.mock.timers.tick(60000);
  assert.equal(frames.length, 2);
  assert.deepEqual(exchanges, []);
});
