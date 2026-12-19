import { expect, it } from 'vitest';
import { recentScene } from './sceneLoop';

it('keeps fractional boundaries when repeating a recent scene', () => {
  expect(recentScene(82.25, 10)).toEqual({ a: 72.25, b: 82.25 });
  expect(recentScene(82.25, 30)).toEqual({ a: 52.25, b: 82.25 });
});

it('clamps near the opening and rejects empty or invalid ranges', () => {
  expect(recentScene(3, 30)).toEqual({ a: 0, b: 3 });
  for (const now of [-1, 0, 0.5, Infinity, NaN]) expect(recentScene(now, 10)).toBeNull();
});
