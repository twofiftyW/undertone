import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { changelog, releaseNotes } from '../web/changelog.js';
import { russian } from '../web/ru.js';

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url)));
function storage() {
  const values = new Map();
  return { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) };
}

test('current release has offline notes with English and Russian headings and explanations', () => {
  assert.ok(releaseNotes[version]?.length);
  for (const {title, text} of releaseNotes[version]) {
    assert.ok(title && text && russian[title] && russian[text]);
  }
});

test('a new install never sees an update popup for the version it started on', () => {
  const device = storage();
  assert.equal(changelog(device).pending(version, false), false);
  assert.equal(changelog(device).pending(version, true), false);
});

test('an upgrade remains pending until shown, then is dismissed only for that version', () => {
  const device = storage();
  device.setItem('undertone.changelog.seen.0.2.3-beta', '1');
  assert.equal(changelog(device).pending(version, true), true);
  assert.equal(changelog(device).pending(version, true), true);
  changelog(device).markSeen(version);
  assert.equal(changelog(device).pending(version, true), false);
  assert.equal(changelog(device).hidden, false);
  assert.equal(changelog(device).pending('unknown', true), false);
});

test('opt-out persists on the device independently of update notifications', () => {
  const device = storage();
  changelog(device).hidden = true;
  assert.equal(changelog(device).pending(version, true), false);
  assert.equal(device.getItem('undertone.update.skipPrompt'), null);
  changelog(device).hidden = false;
  assert.equal(changelog(device).hidden, false);
  assert.equal(changelog(device).pending(version, true), false);
});
