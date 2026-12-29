import test from 'node:test';
import assert from 'node:assert/strict';
import { accountSnapshot, mergeAccountSnapshots } from '../web/account-library.js';
import { cleanPresets, equalizer, presets } from '../web/equalizer.js';
import { preferences, storePreferences } from '../web/preferences.js';

const night = { name: 'Night', bands: [-12, 0, 3.5, 6, 12] };
const car = { name: 'Car', bands: presets.Rock };
const gym = { name: 'Gym', bands: presets.Pop };
const snapshot = eqPresets => accountSnapshot({ preferences: { eqPresets } });

test('preset names are trimmed and unique; bad curves and unrelated fields are dropped', () => {
  const list = cleanPresets([{ name: 'night', bands: presets.Flat }, { ...night, name: ' Night ', token: 'ignored' },
    null, { name: ' ', bands: presets.Rock }, { name: 'z'.repeat(41), bands: presets.Rock },
    ...[[0], [1,2,3,4,13], [1,2,3,4,NaN], [1,2,3,4,'5']].map(bands => ({ name:'bad', bands }))]);
  assert.deepEqual(list, [night]);
  assert.notEqual(list[0].bands, night.bands);
  assert.equal(cleanPresets(Array.from({ length: 70 }, (_, i) => ({ ...night, name: String(i) }))).length, 64);
});

test('preset edits sync independently, including offline additions, deletion and older clients', () => {
  const merge = (a,b,c) => mergeAccountSnapshots(snapshot(a), snapshot(b), snapshot(c)).preferences.eqPresets;
  assert.deepEqual(merge([night], [car, night], [gym, night]), [car, gym, night]);
  assert.deepEqual(merge([night], [], [gym, night]), [gym]);
  assert.deepEqual(merge([night], [night], []), []);
  assert.deepEqual(merge([night], undefined, [night]), [night]);
  assert.deepEqual(merge([night], [night], undefined), [night]);
  assert.deepEqual(merge([night], [night], [{ ...night, bands: car.bands }]), [{ ...night, bands: car.bands }]);
});

test('restore the selected EQ on restart, keep legacy Custom, and clear presets on account switch', t => {
  const data = new Map();
  globalThis.localStorage = { getItem: key => data.get(key) ?? null, setItem: (key,v) => data.set(key, String(v)), removeItem: key => data.delete(key) };
  globalThis.document = { documentElement: { style: { setProperty() {} }, classList: { toggle() {} } } };
  t.after(() => { delete globalThis.localStorage; delete globalThis.document; });
  const eq = { name: 'Custom', enabled: true, custom: night.bands, selected: night.name };
  storePreferences({ eq, eqPresets: [night, car] });
  assert.deepEqual(preferences(), { eq, eqPresets: [night, car] });
  assert.deepEqual(equalizer().values, night.bands);
  storePreferences({ eq: { name: 'Custom', enabled: true, custom: gym.bands } });
  assert.equal(preferences().eqPresets, undefined);
  assert.deepEqual(equalizer().values, gym.bands);
  storePreferences({});
  assert.equal(equalizer().values, null);
});
