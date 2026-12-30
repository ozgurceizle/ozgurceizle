import {afterEach, describe, expect, it, vi} from 'vitest';

import {parseMap, writeCacheMap, writeStorage} from './storage';
import {sampleItem} from './testUtils';

/** Toplam `limit` karakterden fazlasını almayan depo (tarayıcı kotası gibi). */
function limitStorage(limit: number) {
  const real = window.localStorage.setItem.bind(window.localStorage);
  vi.spyOn(window.localStorage, 'setItem').mockImplementation((key, value) => {
    let used = value.length;
    for (let i = 0; i < window.localStorage.length; i++) {
      const other = window.localStorage.key(i)!;
      if (other !== key) used += window.localStorage.getItem(other)!.length;
    }
    if (used > limit) throw new DOMException('dolu', 'QuotaExceededError');
    real(key, value);
  });
}

afterEach(() => {
  vi.restoreAllMocks();
  window.localStorage.clear();
});

describe('kota dolunca', () => {
  it('kişisel kayıt için önbellek boşaltılır, başka kişisel kayda dokunulmaz', () => {
    window.localStorage.setItem('ozgurceizle.meta.v2', 'x'.repeat(80));
    window.localStorage.setItem('ozgurceizle:tmdb-artwork:v3', 'y'.repeat(10));
    window.localStorage.setItem('ozgurceizle.lists.v1', '[]');
    limitStorage(100);
    expect(writeStorage('ozgurceizle.history.v1', 'z'.repeat(40))).toBe(true);
    expect(window.localStorage.getItem('ozgurceizle.history.v1')).toBe('z'.repeat(40));
    expect(window.localStorage.getItem('ozgurceizle.meta.v2')).toBeNull();
    // Gerektiği kadarı silinir.
    expect(window.localStorage.getItem('ozgurceizle:tmdb-artwork:v3')).not.toBeNull();
    expect(window.localStorage.getItem('ozgurceizle.lists.v1')).toBe('[]');
  });

  it('hiç yer açılamıyorsa çökmez, eski kayıt durur', () => {
    window.localStorage.setItem('ozgurceizle.history.v1', 'eski');
    limitStorage(20);
    expect(writeStorage('ozgurceizle.history.v1', 'z'.repeat(40))).toBe(false);
    expect(window.localStorage.getItem('ozgurceizle.history.v1')).toBe('eski');
  });

  it('önbelleğin eski yarısı atılır', () => {
    limitStorage(30);
    writeCacheMap('deneme', {a: 'aaaaaaaa', b: 'bbbbbbbb', c: 'cccccccc', d: 'dddd'});
    expect(Object.keys(parseMap(window.localStorage.getItem('deneme')))).toEqual(['c', 'd']);
  });
});

describe('bozuk kayıt', () => {
  it('nesne olmayan her şey boş sayılır, boş girdiler atılır', () => {
    for (const bad of [null, '', '{bozuk', 'null', '42', '[1]', '"a"']) expect(parseMap(bad)).toEqual({});
    expect(parseMap('{"a":null,"b":1}')).toEqual({b: 1});
  });

  it.each(['null', '{bozuk', '[null]', '{"a":null}', '{"a":{}}'])('depolar bozuk kayıtla da yüklenir: %s', async bad => {
    const item = sampleItem('Örnek');
    vi.resetModules();
    for (const key of ['.meta.v2', '.certs.v1', '.lists.v1', '.follow.v1', '.tastes.v1', '.history.v1', '.people.v1', '.stats.v1', '.avatarCache.v1', ':tmdb-artwork:v3'])
      window.localStorage.setItem(`ozgurceizle${key}`, bad);
    const {metaOf} = await import('./meta');
    const {followedSeries} = await import('./follow');
    const {tmdbLanguage} = await import('./artwork');
    await Promise.all([import('./parental'), import('./lists'), import('./tastes'), import('./history'), import('./personFollow'), import('./stats'), import('./avatars')]);
    expect(metaOf(item)).toBeFalsy();
    expect(followedSeries()).toEqual([]);
    expect(tmdbLanguage(item)).toBeNull();
  }, 20_000);

  it('listede biçimi tutmayan öğe atılır, sağlamı kalır', async () => {
    vi.resetModules();
    const item = sampleItem('Örnek');
    window.localStorage.setItem('ozgurceizle.lists.v1', JSON.stringify([
      {id: 'l1', name: 'Benim', entries: [{key: 'k', item, at: 1}, {key: 'k2'}, null]}, {id: 'l2'}, null,
    ]));
    const {createList} = await import('./lists');
    createList('Yeni');
    const saved = JSON.parse(window.localStorage.getItem('ozgurceizle.lists.v1')!) as Array<{id: string; entries: unknown[]}>;
    expect(saved.map(l => l.id)).toEqual(['later', 'favorites', 'l1', expect.any(String)]);
    expect(saved[2]!.entries).toHaveLength(1);
  });
});
