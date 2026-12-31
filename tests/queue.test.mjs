import test from 'node:test';
import assert from 'node:assert/strict';
import { playbackIndices, queueSections, queueMarkup } from '../web/queue.js';
import { swipePlayer } from '../web/swipe.js';

const queue = ['a', 'b', 'a', 'c'].map((title, i) => ({ title, queueKey: `key-${i}`, duration: 120, artist: 'Artist' }));

test('queue separates duplicate occurrences and follows shuffle rather than insertion order', () => {
  const order = playbackIndices(queue, ['key-2', 'key-3', 'key-0', 'key-1']);
  assert.deepEqual(queueSections(order, 0), { earlier: [3, 2], next: [1] });
  assert.deepEqual(queueSections(order, 2), { earlier: [], next: [3, 0, 1] });
  assert.deepEqual(queueSections(order, 1), { earlier: [0, 3, 2], next: [] });
  assert.deepEqual(playbackIndices(queue, ['removed', 'key-1', 'key-1']), [1, 0, 2, 3]);
  assert.deepEqual(playbackIndices(queue, false), [0, 1, 2, 3]);
});

test('upcoming list excludes the active entry, preserves indices and only shows arrows in edit mode', () => {
  const options = { queue, order:[0, 2, 1, 3], index:2, repeat:'off', limit:1, art:()=>'', icon:()=>'' };
  const upcoming = queueMarkup(options);
  assert.match(upcoming, /2 songs · 4 min/);
  assert.match(upcoming, /data-action="queue-play" data-index="1"/);
  assert.doesNotMatch(upcoming, /queue-move|data-index="2"/);
  assert.match(upcoming, /queue-more/);
  assert.match(queueMarkup({...options, editing:true}), /queue-move/);
  assert.match(queueMarkup({...options, earlier:true}), /data-action="queue-next" data-index="0"/);
  assert.match(queueMarkup({...options, queue:[], order:[], index:-1}), /Your queue is empty/);
});

test('mini-player skips once per deliberate swipe, ignoring vertical drags, mouse, and cancellations', () => {
  const handlers = {}, skips = [];
  const area = {
    addEventListener(type, handler) { handlers[type] = handler; },
    setPointerCapture() {}, removeAttribute() {}, closest() { return null; }, dataset:{},
    classList:{ add() {}, remove() {}, toggle() {} }, style:{ setProperty() {}, removeProperty() {} },
  };
  swipePlayer(area, () => true, direction => skips.push(direction));
  const drag = (dx, dy=0, end='pointerup', pointerType='touch') => {
    const event = { pointerType, pointerId:1, isPrimary:true, target:area, clientX:100, clientY:100 };
    handlers.pointerdown(event);
    event.clientX += dx;
    event.clientY += dy;
    handlers.pointermove(event);
    handlers[end](event);
    handlers.lostpointercapture(event);
  };
  drag(-90); drag(82, 5); drag(35); drag(80, 110); drag(-80, 0, 'pointercancel'); drag(-80, 0, 'pointerup', 'mouse');
  assert.deepEqual(skips, [-1, 1]);
});

test('expanded player swipes skip once, suppress a title click and leave likes and reading mode alone', () => {
  const handlers = {}, skips = [];
  let reading = false, suppressed = false;
  const area = {
    addEventListener(type, handler) { handlers[type] = handler; },
    setPointerCapture() {}, removeAttribute() {}, dataset:{},
    classList:{ add() {}, remove() {}, toggle() {} }, style:{ setProperty() {}, removeProperty() {} },
  };
  swipePlayer(area, () => !reading, direction => skips.push(direction));
  function swipe(dx, { like = false, dy = 0, second = false } = {}) {
    const event = { pointerType:'touch', pointerId:1, isPrimary:true, clientX:150, clientY:160,
      target:{ closest: selector => like && selector.includes('.stage-like') } };
    handlers.pointerdown(event);
    handlers.pointermove({ ...event, clientX:150 + dx });
    if (second) handlers.pointerdown({ ...event, pointerId:2, isPrimary:false });
    handlers.pointerup({ ...event, clientX:150 + dx, clientY:160 + dy });
    handlers.lostpointercapture({ ...event, target:area });
  }
  swipe(-100);
  handlers.click({detail:1, preventDefault() { suppressed = true; }, stopImmediatePropagation() {} });
  assert.ok(suppressed);
  swipe(85); swipe(95, {like:true}); swipe(80, {dy:115}); swipe(85, {second:true});
  reading = true;
  swipe(-80);
  assert.deepEqual(skips, [-1,1]);
});
