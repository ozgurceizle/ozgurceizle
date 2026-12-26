import {afterEach, describe, expect, it, vi} from 'vitest';

import {sampleItem} from './testUtils';

const KEY = 'ozgurceizle.lists.v1';

/** Depo modül yüklenirken okunur; her test temiz (ya da verilen) bir depoyla başlar. */
async function freshLists(saved?: string) {
  vi.resetModules();
  window.localStorage.clear();
  if (saved !== undefined) window.localStorage.setItem(KEY, saved);
  const lists = await import('./lists');
  // Okuma kancası yerine depoyu son yazılan değerden okuruz.
  const read = () => JSON.parse(window.localStorage.getItem(KEY) ?? '[]') as import('./lists').UserList[];
  return {...lists, read};
}

afterEach(() => {
  vi.useRealTimers();
});

describe('yükleme', () => {
  it('boş depoda iki yerleşik liste vardır ve silinemez', async () => {
    const {deleteList, isBuiltInList, WATCH_LATER_ID, FAVORITES_ID, read, createList} = await freshLists();
    expect(isBuiltInList(WATCH_LATER_ID)).toBe(true);
    expect(isBuiltInList(FAVORITES_ID)).toBe(true);
    expect(isBuiltInList('l123')).toBe(false);
    deleteList(WATCH_LATER_ID);
    deleteList(FAVORITES_ID);
    // Silme yerleşik listede hiç yazmaz; ilk yazma bir ekleme olsun.
    createList('Deneme');
    expect(read().map(l => l.id).slice(0, 2)).toEqual([WATCH_LATER_ID, FAVORITES_ID]);
    expect(read()[0]!.name).toBe('İzlemek istediklerim');
  });

  it('bozuk ya da dizi olmayan kayıt varsayılanlara döner', async () => {
    for (const bad of ['{bozuk', '{"a":1}', 'null', '42']) {
      const {createList, read} = await freshLists(bad);
      createList('X');
      expect(read().map(l => l.id)).toEqual(['later', 'favorites', expect.any(String)]);
    }
  });

  it('eski "Sonra izle" adı yenilenir, eksik yerleşik eklenir, yerleşikler başa alınır', async () => {
    const saved = JSON.stringify([
      {id: 'lözel', name: 'Çocuklar için', createdAt: 5, entries: []},
      {id: 'later', name: 'Sonra izle', createdAt: 0, entries: []},
    ]);
    const {createList, read} = await freshLists(saved);
    createList('Yeni');
    const lists = read();
    expect(lists.map(l => l.id).slice(0, 3)).toEqual(['later', 'favorites', 'lözel']);
    expect(lists[0]!.name).toBe('İzlemek istediklerim');
    expect(lists[1]!.name).toBe('Favorilerim');
    expect(lists[2]!.name).toBe('Çocuklar için');
  });

  it('kullanıcının verdiği özel ad korunur', async () => {
    const saved = JSON.stringify([{id: 'later', name: 'Bekleyenler', createdAt: 0, entries: []}]);
    const {createList, read} = await freshLists(saved);
    createList('Y');
    expect(read()[0]!.name).toBe('Bekleyenler');
  });
});

describe('liste işlemleri', () => {
  it('boş ad "Yeni liste" olur, ad kırpılır', async () => {
    const {createList, read} = await freshLists();
    const a = createList('   ');
    const b = createList('  Şöyle böyle  ');
    expect(a).not.toBe(b);
    const byId = new Map(read().map(l => [l.id, l.name]));
    expect(byId.get(a)).toBe('Yeni liste');
    expect(byId.get(b)).toBe('Şöyle böyle');
  });

  it('yeniden adlandırma boş adı yok sayar', async () => {
    const {createList, renameList, read} = await freshLists();
    const id = createList('İlk');
    renameList(id, '   ');
    expect(read().find(l => l.id === id)!.name).toBe('İlk');
    renameList(id, ' Ğüşiöç ');
    expect(read().find(l => l.id === id)!.name).toBe('Ğüşiöç');
  });

  it('kullanıcı listesi silinir', async () => {
    const {createList, deleteList, read} = await freshLists();
    const id = createList('Geçici');
    deleteList(id);
    expect(read().some(l => l.id === id)).toBe(false);
  });
});

describe('öğeler', () => {
  it('kapatılan kaynağa ait favori listede kalır ve çıkarılabilir', async () => {
    const old = sampleItem('Eski Film', {providerId: 'filmekseni', providerName: 'FilmEkseni'});
    const saved = JSON.stringify([
      {id: 'favorites', name: 'Favoriler', entries: [{key: 'movie|eski film', item: old, addedAt: 1}]},
    ]);
    const {listItems, removeFromList, read} = await freshLists(saved);
    const {providerSummary} = await import('./api');
    const items = listItems(JSON.parse(saved)[0], []);
    expect(items).toEqual([old]);
    expect(providerSummary(items[0]!)).toBe('Kaynak kapandı');
    removeFromList('favorites', old);
    expect(read().find(l => l.id === 'favorites')!.entries).toEqual([]);
  });

  it('aynı içerik iki kez eklenmez; Türkçe harf farkı aynı içerik sayılır', async () => {
    const {addToList, read} = await freshLists();
    addToList('later', sampleItem('Çağan'));
    addToList('later', sampleItem('ÇAĞAN'));
    expect(read()[0]!.entries).toHaveLength(1);
  });

  it('en son eklenen başta durur ve bölüm listesi saklanmaz', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1000);
    const {addToList, read} = await freshLists();
    addToList('favorites', sampleItem('Bir', {mediaType: 'series', episodes: [{title: 'b', url: 'u', season: 1, episode: 1}]}));
    vi.setSystemTime(2000);
    addToList('favorites', sampleItem('İki'));
    const entries = read()[1]!.entries;
    expect(entries.map(e => e.item.title)).toEqual(['İki', 'Bir']);
    expect(entries[1]!.item.episodes).toEqual([]);
    expect(entries.map(e => e.addedAt)).toEqual([2000, 1000]);
  });

  it('yalnızca hedef listeye eklenir; olmayan listeye ekleme bir şey yapmaz', async () => {
    const {addToList, read} = await freshLists();
    addToList('yok', sampleItem('Film'));
    expect(read().every(l => l.entries.length === 0)).toBe(true);
    addToList('later', sampleItem('Film'));
    expect(read()[1]!.entries).toHaveLength(0);
  });

  it('film ile aynı adlı dizi ayrı öğedir', async () => {
    const {addToList, read} = await freshLists();
    addToList('later', sampleItem('Fargo'));
    addToList('later', sampleItem('Fargo', {mediaType: 'series'}));
    expect(read()[0]!.entries).toHaveLength(2);
  });

  it('toggle ekler, ikinci kez çıkarır', async () => {
    const {toggleInList, removeFromList, read} = await freshLists();
    const film = sampleItem('Kış Uykusu');
    toggleInList('later', film);
    expect(read()[0]!.entries).toHaveLength(1);
    toggleInList('later', film);
    expect(read()[0]!.entries).toHaveLength(0);
    removeFromList('later', film);
    expect(read()[0]!.entries).toHaveLength(0);
  });
});

describe('listItems', () => {
  it('kayıtlı vekil afişini bu oturumun port ve anahtarına taşır', async () => {
    const {addToList, listItems, useLists: _u, read} = await freshLists();
    addToList('later', sampleItem('Eski', {poster: 'http://127.0.0.1:1111/img?k=aa&u=x'}));
    addToList('later', sampleItem('Dış', {poster: 'https://cdn.test/a.jpg'}));
    const list = read()[0]!;
    const catalog = [sampleItem('Güncel', {poster: 'http://127.0.0.1:2222/img?k=bb&u=y'})];
    const items = listItems(list, catalog);
    expect(items.map(i => i.poster)).toEqual(['https://cdn.test/a.jpg', 'http://127.0.0.1:2222/img?k=bb&u=x']);
    // Oturum bulunamazsa öğeler aynen döner.
    expect(listItems(list, [])[1]).toBe(list.entries[1]!.item);
  });
});
