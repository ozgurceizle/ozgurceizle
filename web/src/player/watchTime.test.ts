import { expect, it } from 'vitest';
import { watchTime } from './watchTime';

const now = new Date(2026, 5, 3, 23, 40).getTime();

it('uses local time across midnight and adjusts for speed', () => {
  expect(watchTime(4500, 900, 1.5, now)).toEqual({remaining: 2400, finish: '00:20'});
  expect(watchTime(4500, 900, 0.5, now)).toEqual({remaining: 7200, finish: '01:40'});
});

it('handles the last fraction, invalid rates and overshooting the end', () => {
  expect(watchTime(10, 9.9, 2, now).remaining).toBe(1);
  expect(watchTime(10, 5, 0, now).remaining).toBe(5);
  expect(watchTime(10, 11, 1, now).remaining).toBe(0);
});
