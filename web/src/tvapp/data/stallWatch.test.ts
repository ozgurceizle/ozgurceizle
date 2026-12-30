import {expect, it} from 'vitest';
import {stallWatch} from './stallWatch';

const run = (watch: ReturnType<typeof stallWatch>, ticks: number, state: Partial<Parameters<ReturnType<typeof stallWatch>['tick']>[0]>) =>
  Array.from({length: ticks}, () => watch.tick({time: 5, isStarted: true, isIdle: false, ...state})).filter(Boolean).length;

it('ilerlemeyen yayını bir kez bildirir, sonra yeniden sayar', () => {
  const watch = stallWatch();
  expect(run(watch, 6, {})).toBe(0);
  expect(run(watch, 1, {})).toBe(1);
  expect(run(watch, 5, {})).toBe(0);
});

it('ilerleyen, durdurulan ya da çevrimdışı yayına karışmaz', () => {
  const watch = stallWatch();
  expect(run(watch, 60, {isIdle: true})).toBe(0);
  for (let i = 0; i < 60; i++) expect(watch.tick({time: i, isStarted: true, isIdle: false})).toBe(false);
});

it('açılmayan kaynağa daha uzun süre tanır', () => {
  const watch = stallWatch();
  expect(run(watch, 15, {time: 0, isStarted: false})).toBe(0);
  expect(run(watch, 1, {time: 0, isStarted: false})).toBe(1);
});
