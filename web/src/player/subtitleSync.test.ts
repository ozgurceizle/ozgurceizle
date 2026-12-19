import { expect, it } from 'vitest';
import { nearbyLines } from './subtitleSync';

const cues = [1, 50.125, 55, 60, 110].map(start => ({ start, end: start + 1, text: String(start) }));

it('aligns earlier and later subtitles to the captured speech time', () => {
  expect(nearbyLines(cues, 55.01, 0).map(line => line.offset)).toEqual([4.88, 0.01, -4.99]);
});

it('finds nearby lines using the current delay but replaces it with an absolute correction', () => {
  expect(nearbyLines(cues, 95, 40).map(line => line.offset)).toEqual([44.88, 40, 35]);
  expect(nearbyLines(cues, 250, 0)).toEqual([]);
});
