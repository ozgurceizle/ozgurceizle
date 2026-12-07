import {describe, expect, it} from 'vitest';
import {pickSkips, searchTitle} from './aniskip';

describe('aniskip', () => {
  it('cleans the title for the AniList search', () => {
    expect(searchTitle('Frieren (2023)')).toBe('Frieren');
    expect(searchTitle('Jujutsu Kaisen 2. Sezon')).toBe('Jujutsu Kaisen');
    expect(searchTitle('Vinland Saga Season 2 [Altyazılı]')).toBe('Vinland Saga');
  });

  it('takes the opening and a closing in the second half', () => {
    const skips = pickSkips(
      [
        {skipType: 'op', interval: {startTime: 3.2, endTime: 93.2}},
        {skipType: 'ed', interval: {startTime: 1417, endTime: 1507}},
      ],
      1510,
    );
    expect(skips.intro).toEqual({start: 3.2, end: 93.2});
    expect(skips.creditsAt).toBe(1417);
  });

  it('drops times that do not fit the episode', () => {
    const skips = pickSkips(
      [
        {skipType: 'op', interval: {startTime: 10, endTime: 12}},
        {skipType: 'ed', interval: {startTime: 200, endTime: 290}},
      ],
      1400,
    );
    expect(skips.intro).toBeNull();
    expect(skips.creditsAt).toBeNull();
  });
});
