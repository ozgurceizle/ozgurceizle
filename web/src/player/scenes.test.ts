import {beforeEach, expect, it, vi} from 'vitest';
import {savedScenes, saveScenes} from './scenes';

beforeEach(() => localStorage.clear());

it('keeps separate ordered scenes per episode and supports removal', () => {
  expect(saveScenes('ep1', [0, 24, 52])).toBe(true);
  saveScenes('ep2', [40]);
  expect(savedScenes('ep1')).toEqual([0, 24, 52]);
  saveScenes('ep1', []);
  expect(savedScenes('ep1')).toEqual([]);
  expect(savedScenes('ep2')).toEqual([40]);
});

it('ignores malformed data and reports quota errors', () => {
  localStorage.setItem('ozgurceizle.scenes.v1', '{');
  expect(savedScenes('ep1')).toEqual([]);
  vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('quota'); });
  expect(saveScenes('ep1', [10])).toBe(false);
});

it('isolates the same episode in two profiles', async () => {
  const {createProfile, selectProfile, MAIN_PROFILE_ID} = await import('../profiles');
  selectProfile(MAIN_PROFILE_ID);
  saveScenes('ep', [1]);
  const profile = createProfile('Test', 'bottts', 'seed')!;
  try {
    selectProfile(profile.id);
    expect(savedScenes('ep')).toEqual([]);
    saveScenes('ep', [2]);
    expect(savedScenes('ep')).toEqual([2]);
  } finally {
    selectProfile(MAIN_PROFILE_ID);
  }
  expect(savedScenes('ep')).toEqual([1]);
});

it('guards against invalid writes and overflows without discarding earlier scenes', () => {
  const times = Array.from({length: 12}, (_, i) => i);
  expect(saveScenes('ep', [...times].reverse().concat(2))).toBe(true);
  for (const bad of [[-1], [Infinity], [NaN], [0.5], [...times, 12]]) {
    expect(saveScenes('ep', bad)).toBe(false);
    expect(savedScenes('ep')).toEqual(times);
  }
  expect(saveScenes(' ', [1])).toBe(false);
});

it('salvages usable entries from a malformed profile', () => {
  localStorage.setItem('ozgurceizle.scenes.v1', JSON.stringify([
    null, {}, {id: 'ep', times: [null, -1]}, {id: 'ep', times: [9, '1', 9, 0, 2.5, 5]},
  ]));
  expect(savedScenes('ep')).toEqual([0, 5, 9]);
});

it('retains only the last 150 updated items', () => {
  for (let i = 0; i < 150; i++) saveScenes(String(i), [i]);
  saveScenes('0', [5]);
  saveScenes('150', [150]);
  expect(savedScenes('0')).toEqual([5]);
  expect(savedScenes('1')).toEqual([]);
  expect(savedScenes('150')).toEqual([150]);
});

it('preserves unrelated records on storage failure', () => {
  saveScenes('first', [3]);
  vi.spyOn(localStorage, 'getItem').mockImplementationOnce(() => { throw new Error('blocked'); });
  expect(saveScenes('second', [5])).toBe(false);
  vi.spyOn(localStorage, 'setItem').mockImplementationOnce(() => { throw new Error('quota'); });
  expect(saveScenes('first', [6])).toBe(false);
  expect(savedScenes('first')).toEqual([3]);
});
