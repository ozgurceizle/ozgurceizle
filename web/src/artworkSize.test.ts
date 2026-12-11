import {describe, expect, it} from 'vitest';

import {cardBackdropSize} from './artwork';

describe('kart görseli boyutu', () => {
  it('kart küçük görsele sığıyorsa küçük görsel istenir', () => {
    expect(cardBackdropSize(227, 1)).toBe('small');
    expect(cardBackdropSize(260, 1.25)).toBe('small');
    expect(cardBackdropSize(330, 1)).toBe('small');
  });

  it('yoğun ekranda ya da geniş kartta büyük görsel kalır', () => {
    expect(cardBackdropSize(227, 1.5)).toBe('card');
    expect(cardBackdropSize(227, 2)).toBe('card');
    expect(cardBackdropSize(420, 1)).toBe('card');
  });

  it('genişlik ya da yoğunluk bilinmiyorsa güvenli tarafta kalır', () => {
    expect(cardBackdropSize(0, 1)).toBe('card');
    expect(cardBackdropSize(Number.NaN, 1)).toBe('card');
    expect(cardBackdropSize(227, 0)).toBe('small');
  });
});
