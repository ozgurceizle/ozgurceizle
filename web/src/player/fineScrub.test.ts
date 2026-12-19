import { expect, it } from 'vitest';
import { fineScrub } from './fineScrub';

it('changes sensitivity without jumping when fingers lift or descend', () => {
  const step = (time: number, dx: number, lift: number) => fineScrub(time, dx, lift, 320, 3200).time;
  expect([0, 40, 84, 132].map(lift => step(100, 32, lift))).toEqual([420, 180, 140, 110]);
  expect(step(110, 0, 0)).toBe(110);
  expect(step(110, -32, 132)).toBe(100);
});

it('stays inside the timeline even if touch leaves the track', () => {
  expect(fineScrub(10, -90, 50, 40, 100).time).toBe(0);
  expect(fineScrub(90, 90, 0, 40, 100).time).toBe(100);
  expect(fineScrub(10, 90, 50, 0, 100).time).toBe(10);
});
