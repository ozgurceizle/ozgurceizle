import {afterEach, describe, expect, it, vi} from 'vitest';

const KEY = 'ozgurceizle.liveFavorites';

async function fresh(raw?: string) {
  vi.resetModules();
  localStorage.clear();
  if (raw !== undefined) localStorage.setItem(KEY, raw);
  return import('./liveFavorites');
}

const saved = () => JSON.parse(localStorage.getItem(KEY)!) as string[];

afterEach(() => {
  localStorage.clear();
});

describe('favori kanallar', () => {
  it('toggleFavorite ekler, ikinci çağrı çıkarır', async () => {
    const m = await fresh();
    m.toggleFavorite('trt1');
    m.toggleFavorite('l1:çocuk.tr');
    expect(saved()).toEqual(['trt1', 'l1:çocuk.tr']);
    m.toggleFavorite('trt1');
    expect(saved()).toEqual(['l1:çocuk.tr']);
  });

  it('kayıtlı sıra yüklenir; dizideki metin olmayan değerler atılır', async () => {
    const m = await fresh('["a", 1, {"x":2}, "b"]');
    m.toggleFavorite('c');
    expect(saved()).toEqual(['a', 'b', 'c']);
  });

  it('bozuk JSON ya da dizi olmayan kayıt boş listeyle başlar', async () => {
    for (const raw of ['{bozuk', '"metin"', 'null', '{"a":"b"}']) {
      const m = await fresh(raw);
      m.toggleFavorite('x');
      expect(saved()).toEqual(['x']);
    }
  });

  it('moveFavorite komşusuyla yer değiştirir', async () => {
    const m = await fresh('["a","b","c"]');
    m.moveFavorite('c', -1);
    expect(saved()).toEqual(['a', 'c', 'b']);
    m.moveFavorite('a', 1);
    expect(saved()).toEqual(['c', 'a', 'b']);
  });

  it('kenarlardan dışarı ya da bilinmeyen kanal taşınmaz, depoya yazılmaz', async () => {
    const m = await fresh('["a","b"]');
    const spy = vi.spyOn(localStorage, 'setItem');
    m.moveFavorite('a', -1);
    m.moveFavorite('b', 1);
    m.moveFavorite('yok', 1);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
    expect(saved()).toEqual(['a', 'b']);
  });
});
