import {describe, expect, it} from 'vitest';
import {smartScale} from './aspectFit';

describe('smartScale', () => {
  const v169 = 16 / 9;

  it('fills a 21:9 screen with a letterboxed scope film by cutting only the bars', () => {
    // 2560×1080 ekran, 16:9 dosyada 2.39:1 film
    expect(smartScale(2560, 1080, v169, 2.39)).toBeCloseTo(2560 / 1920, 2);
  });

  it('does not crop a plain 16:9 show on a 21:9 screen', () => {
    expect(smartScale(2560, 1080, v169, v169)).toBe(1);
  });

  it('does not crop on a 16:9 screen', () => {
    expect(smartScale(1920, 1080, v169, 2.39)).toBe(1);
  });

  it('caps extreme zoom', () => {
    expect(smartScale(5120, 1080, v169, 3.5)).toBeLessThanOrEqual(1.6);
  });
});
