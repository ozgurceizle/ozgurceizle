import {describe, expect, it} from 'vitest';

import type {MediaItem} from './api';
import {matchCatalog} from './TmdbCards';
import type {TmdbTitle} from './TmdbCards';

function item(title: string, year: string | null, mediaType: MediaItem['mediaType'] = 'movie'): MediaItem {
  return {
    title,
    year,
    url: `https://ornek.test/${mediaType}/${title}/${year}`,
    poster: '',
    mediaType,
    providerId: 'test',
    providerName: 'Test',
    episodes: [],
    alternateMatches: [],
  };
}

const wanted = (title: string, year: string | null, type: 'tv' | 'movie' = 'movie', originalTitle = title) =>
  ({id: 1, type, title, originalTitle, year, backdropPath: null, posterPath: null}) as TmdbTitle;

describe('matchCatalog', () => {
  it('ad, tür ve yıl birlikte tutmalı', () => {
    const catalog = [
      item('Dune', '1984'),
      item('Dune: Part Two', '2024'),
      item('Fargo', '1996'),
      item('Joker: Folie à Deux', '2024'),
      item('Dark Matter', '2024', 'series'),
    ];
    expect(matchCatalog(catalog, wanted('Dune', '2021'))).toBeNull();
    expect(matchCatalog(catalog, wanted('Dune', '1984'))?.year).toBe('1984');
    expect(matchCatalog(catalog, wanted('Fargo', '1996', 'tv'))).toBeNull();
    expect(matchCatalog(catalog, wanted('Joker', '2019'))).toBeNull();
    expect(matchCatalog(catalog, wanted('Dark', '2017', 'tv'))).toBeNull();
  });

  it('yılı tutan kayıt yılı bilinmeyenden önce gelir', () => {
    const catalog = [item('Mr. Robot', null, 'series'), item('Mr. Robot', '2015', 'series')];
    expect(matchCatalog(catalog, wanted('Mr. Robot', '2015', 'tv'))?.year).toBe('2015');
  });

  it('komşu yıldaki adaşı değil, yılı birebir tutanı seçer', () => {
    const catalog = [item('Baba', '1971'), item('Baba', '1972')];
    expect(matchCatalog(catalog, wanted('Baba', '1972', 'movie', 'The Godfather'))?.year).toBe('1972');
  });

  it('yılı bilinmeyen kayıt başka yılda adaşı varsa kabul edilmez', () => {
    expect(matchCatalog([item('Dune', null)], wanted('Dune', '2021'))).not.toBeNull();
    expect(matchCatalog([item('Dune', null), item('Dune', '1984')], wanted('Dune', '2021'))).toBeNull();
  });

  it('Latin harfi olmayan adlar birbirine eşit sayılmaz', () => {
    expect(matchCatalog([item('鬼滅の刃', null, 'series')], wanted('Attack on Titan', '2013', 'tv', '進撃の巨人'))).toBeNull();
  });
});
