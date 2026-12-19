import {beforeEach, describe, expect, it, vi} from 'vitest';

import type {MediaItem} from './api';
import {sampleItem} from './testUtils';

const state = vi.hoisted(() => ({
  watched: new Set<string>(),
  local: new Set<string>(),
  genres: {} as Record<string, string[]>,
}));

vi.mock('./history', async original => ({
  ...(await original<typeof import('./history')>()),
  isWatched: (item: MediaItem) => state.watched.has(item.title),
}));
vi.mock('./local', () => ({isLocal: (item: MediaItem) => state.local.has(item.title)}));
vi.mock('./meta', async original => ({
  ...(await original<typeof import('./meta')>()),
  metaOf: (item: MediaItem) => (state.genres[item.title] ? {genres: state.genres[item.title]} : null),
}));

import {
  DEFAULT_RANDOM_FILTERS,
  getRandomFilters,
  hasRandomFilters,
  randomPool,
  type RandomFilters,
  setRandomFilters,
} from './randomFilters';

const KEY = 'ozgurceizle.randomFilters.v1';

beforeEach(() => {
  window.localStorage.clear();
  state.watched.clear();
  state.local.clear();
  state.genres = {};
});

const all: RandomFilters = {...DEFAULT_RANDOM_FILTERS, unwatchedOnly: false};
const titles = (list: MediaItem[]) => list.map(i => i.title);

describe('kayıtlı filtreler', () => {
  it('kayıt yoksa varsayılanlar döner', () => {
    expect(getRandomFilters()).toEqual(DEFAULT_RANDOM_FILTERS);
  });

  it('kaydedilen filtre geri okunur', () => {
    const f: RandomFilters = {genre: 'Dram', origin: 'local', years: '2010', dubOnly: true, unwatchedOnly: false};
    setRandomFilters(f);
    expect(getRandomFilters()).toEqual(f);
  });

  it('eksik alanlar varsayılanla tamamlanır', () => {
    window.localStorage.setItem(KEY, JSON.stringify({genre: 'Komedi'}));
    expect(getRandomFilters()).toEqual({...DEFAULT_RANDOM_FILTERS, genre: 'Komedi'});
  });

  it.each(['{bozuk', 'null', '5'])('bozuk kayıt (%s) varsayılana döner', raw => {
    window.localStorage.setItem(KEY, raw);
    expect(getRandomFilters()).toEqual(DEFAULT_RANDOM_FILTERS);
  });
});

describe('hasRandomFilters', () => {
  it('varsayılanlarda filtre yok sayılır', () => {
    expect(hasRandomFilters(DEFAULT_RANDOM_FILTERS)).toBe(false);
  });

  it('herhangi bir alan değişince filtre var sayılır', () => {
    expect(hasRandomFilters({...DEFAULT_RANDOM_FILTERS, genre: 'Dram'})).toBe(true);
    expect(hasRandomFilters({...DEFAULT_RANDOM_FILTERS, origin: 'foreign'})).toBe(true);
    expect(hasRandomFilters({...DEFAULT_RANDOM_FILTERS, years: 'old'})).toBe(true);
    expect(hasRandomFilters({...DEFAULT_RANDOM_FILTERS, dubOnly: true})).toBe(true);
    expect(hasRandomFilters({...DEFAULT_RANDOM_FILTERS, unwatchedOnly: false})).toBe(true);
  });
});

describe('randomPool', () => {
  it('yalnızca filmler alınır ve hariç tutulan adres atılır', () => {
    const film = sampleItem('Kış Uykusu');
    const other = sampleItem('Babam ve Oğlum');
    const dizi = sampleItem('Ezel', {mediaType: 'series'});
    expect(titles(randomPool([film, other, dizi], all))).toEqual(['Kış Uykusu', 'Babam ve Oğlum']);
    expect(titles(randomPool([film, other, dizi], all, film.url))).toEqual(['Babam ve Oğlum']);
  });

  it('boş katalog boş havuz verir', () => {
    expect(randomPool([], DEFAULT_RANDOM_FILTERS)).toEqual([]);
  });

  it('izlenenler yalnızca istenirse atılır', () => {
    state.watched.add('A');
    const list = [sampleItem('A'), sampleItem('B')];
    expect(titles(randomPool(list, DEFAULT_RANDOM_FILTERS))).toEqual(['B']);
    expect(titles(randomPool(list, all))).toEqual(['A', 'B']);
  });

  it('türe göre süzer; türü bilinmeyen film elenir', () => {
    state.genres = {A: ['Dram', 'Komedi'], B: ['Korku']};
    const list = [sampleItem('A'), sampleItem('B'), sampleItem('C')];
    expect(titles(randomPool(list, {...all, genre: 'Komedi'}))).toEqual(['A']);
  });

  it('yerli / yabancı ayrımı', () => {
    state.local.add('Yerli');
    const list = [sampleItem('Yerli'), sampleItem('Yabancı')];
    expect(titles(randomPool(list, {...all, origin: 'local'}))).toEqual(['Yerli']);
    expect(titles(randomPool(list, {...all, origin: 'foreign'}))).toEqual(['Yabancı']);
  });

  it('yıl filtreleri sınırları doğru uygular; yılı bilinmeyen elenir', () => {
    const list = [
      sampleItem('1999', {year: '1999'}),
      sampleItem('2000', {year: '2000'}),
      sampleItem('2009', {year: '2009'}),
      sampleItem('2010', {year: '2010'}),
      sampleItem('2020', {year: '2020'}),
      sampleItem('yok', {year: null}),
    ];
    expect(titles(randomPool(list, {...all, years: '2010'}))).toEqual(['2010', '2020']);
    expect(titles(randomPool(list, {...all, years: '2000'}))).toEqual(['2000', '2009', '2010', '2020']);
    expect(titles(randomPool(list, {...all, years: 'old'}))).toEqual(['1999']);
  });
});
