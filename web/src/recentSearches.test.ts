import {act, renderHook} from '@testing-library/react';
import {describe, expect, it, vi} from 'vitest';

const KEY = 'ozgurceizle.recentSearches.v1';

/** Liste modül yüklenirken okunur; her test temiz bir kopyayla başlar. */
async function fresh(saved?: string) {
  vi.resetModules();
  window.localStorage.clear();
  if (saved !== undefined) window.localStorage.setItem(KEY, saved);
  return import('./recentSearches');
}

function stored(): unknown {
  return JSON.parse(window.localStorage.getItem(KEY) ?? 'null');
}

describe('rememberSearch', () => {
  it('en yeni arama başa gelir ve diske yazılır', async () => {
    const {rememberSearch} = await fresh();
    rememberSearch('Ezel');
    rememberSearch('Şahsiyet');
    expect(stored()).toEqual(['Şahsiyet', 'Ezel']);
  });

  it('kenar boşlukları atılır; 2 harften kısa aramalar kaydedilmez', async () => {
    const {rememberSearch} = await fresh();
    rememberSearch('  Kurtlar Vadisi  ');
    rememberSearch('a');
    rememberSearch('   ');
    rememberSearch(' b ');
    expect(stored()).toEqual(['Kurtlar Vadisi']);
  });

  it('büyük/küçük harf farkı (Türkçe İ/ı dahil) aynı arama sayılır', async () => {
    const {rememberSearch} = await fresh();
    rememberSearch('istanbul');
    rememberSearch('Ilık');
    rememberSearch('İSTANBUL');
    rememberSearch('ILIK');
    expect(stored()).toEqual(['ILIK', 'İSTANBUL']);
  });

  it('en fazla 8 arama tutulur', async () => {
    const {rememberSearch} = await fresh();
    for (let i = 1; i <= 10; i += 1) rememberSearch(`arama ${i}`);
    const list = stored() as string[];
    expect(list).toHaveLength(8);
    expect(list[0]).toBe('arama 10');
    expect(list.at(-1)).toBe('arama 3');
  });

  it('temizleme listeyi boşaltır', async () => {
    const {rememberSearch, clearRecentSearches} = await fresh();
    rememberSearch('Ezel');
    clearRecentSearches();
    expect(stored()).toEqual([]);
  });
});

describe('kayıtlı liste', () => {
  it('kayıtlı aramalar okunur ve kancayla izlenir', async () => {
    const {rememberSearch, useRecentSearches} = await fresh(JSON.stringify(['Ezel']));
    const {result} = renderHook(() => useRecentSearches());
    expect(result.current).toEqual(['Ezel']);
    act(() => rememberSearch('Behzat Ç.'));
    expect(result.current).toEqual(['Behzat Ç.', 'Ezel']);
  });

  it.each(['{bozuk', '"metin"', '{"a":1}', 'null'])('bozuk kayıt (%s) boş liste sayılır', async raw => {
    const {useRecentSearches} = await fresh(raw);
    const {result} = renderHook(() => useRecentSearches());
    expect(result.current).toEqual([]);
  });

  it('dizideki metin olmayan öğeler atılır', async () => {
    const {useRecentSearches} = await fresh(JSON.stringify(['Ezel', 5, null, {x: 1}, 'Leyla']));
    const {result} = renderHook(() => useRecentSearches());
    expect(result.current).toEqual(['Ezel', 'Leyla']);
  });
});
