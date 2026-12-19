import {beforeEach, describe, expect, it} from 'vitest';
import {clearIntro, introFor, markIntro} from './intro';

const KEY = 'ozgurceizle.intros.v1';
const SERIES = 'https://ornek.test/dizi/şahsiyet';

beforeEach(() => {
  window.localStorage.clear();
});

describe('intro', () => {
  it('başı ve sonu işaretlenince jeneriği verir (saniyeler yuvarlanır)', () => {
    expect(introFor(SERIES)).toBeNull();
    markIntro(SERIES, 'start', 12.4);
    expect(introFor(SERIES)).toBeNull();
    markIntro(SERIES, 'end', 87.6);
    expect(introFor(SERIES)).toEqual({start: 12, end: 88});
  });

  it('negatif süreyi 0 yapar', () => {
    markIntro(SERIES, 'start', -3);
    markIntro(SERIES, 'end', 30);
    expect(introFor(SERIES)).toEqual({start: 0, end: 30});
  });

  it('5 saniyeden kısa ya da ters işareti yok sayar', () => {
    markIntro(SERIES, 'start', 10);
    markIntro(SERIES, 'end', 14);
    expect(introFor(SERIES)).toBeNull();
    markIntro(SERIES, 'end', 15);
    expect(introFor(SERIES)).toEqual({start: 10, end: 15});
    markIntro(SERIES, 'start', 100);
    expect(introFor(SERIES)).toBeNull();
  });

  it('diziler birbirini etkilemez; silinen dizi gider', () => {
    markIntro(SERIES, 'start', 0);
    markIntro(SERIES, 'end', 60);
    markIntro('başka', 'start', 5);
    markIntro('başka', 'end', 50);
    clearIntro(SERIES);
    expect(introFor(SERIES)).toBeNull();
    expect(introFor('başka')).toEqual({start: 5, end: 50});
  });

  it.each(['{bozuk', 'null', '[]', '"yazı"'])('"%s" kaydında çökmez', raw => {
    window.localStorage.setItem(KEY, raw);
    expect(introFor(SERIES)).toBeNull();
    markIntro(SERIES, 'start', 1);
    markIntro(SERIES, 'end', 40);
    expect(introFor(SERIES)).toEqual({start: 1, end: 40});
  });
});
