import {afterEach, describe, expect, it, vi} from 'vitest';

import type {IptvListConfig} from './iptvStore';

const KEY = 'ozgurceizle.iptv.v1';

async function fresh(raw?: string) {
  vi.resetModules();
  localStorage.clear();
  if (raw !== undefined) localStorage.setItem(KEY, raw);
  return import('./iptvStore');
}

const m3u = (id: string, extra: Partial<Extract<IptvListConfig, {kind: 'm3u'}>> = {}): IptvListConfig => ({
  id,
  name: `Liste ${id}`,
  kind: 'm3u',
  url: '',
  text: '',
  epgUrl: '',
  ...extra,
});

afterEach(() => {
  localStorage.clear();
});

describe('okuma', () => {
  it('kayıt yoksa varsayılanlar: liste yok, herkese açık liste açık', async () => {
    const {getIptvConfig} = await fresh();
    expect(getIptvConfig()).toEqual({lists: [], showPublic: true, publicEpgUrl: '', hiddenGroups: []});
  });

  it('bozuk JSON ya da null varsayılanlara döner', async () => {
    for (const raw of ['{bozuk', 'null', '42']) {
      const {getIptvConfig} = await fresh(raw);
      expect(getIptvConfig().lists).toEqual([]);
      expect(getIptvConfig().showPublic).toBe(true);
    }
  });

  it('geçersiz listeler ve gruplar atılır, eksik epgUrl boş metin olur', async () => {
    const {getIptvConfig} = await fresh(
      JSON.stringify({
        lists: [
          {id: 'a', name: 'Ev', kind: 'm3u', url: 'https://ornek.test/a.m3u', text: ''},
          {id: 'b', name: 'Bozuk', kind: 'rtsp'},
          {name: 'Kimliksiz', kind: 'm3u'},
          null,
        ],
        showPublic: false,
        publicEpgUrl: 5,
        hiddenGroups: ['Spor', 3, 'Çocuk'],
      }),
    );
    const config = getIptvConfig();
    expect(config.lists.map(l => l.id)).toEqual(['a']);
    expect(config.lists[0]!.epgUrl).toBe('');
    expect(config.showPublic).toBe(false);
    expect(config.publicEpgUrl).toBe('');
    expect(config.hiddenGroups).toEqual(['Spor', 'Çocuk']);
  });

  it('showPublic yalnızca açıkça false ise kapalıdır', async () => {
    const {getIptvConfig} = await fresh(JSON.stringify({showPublic: 'hayır'}));
    expect(getIptvConfig().showPublic).toBe(true);
  });
});

describe('yazma', () => {
  it('saveList yeni listeyi sona ekler, aynı kimliği yerinde günceller', async () => {
    const {saveList, getIptvConfig} = await fresh();
    saveList(m3u('a'));
    saveList(m3u('b'));
    saveList(m3u('a', {name: 'Güncellenmiş'}));
    expect(getIptvConfig().lists.map(l => [l.id, l.name])).toEqual([
      ['a', 'Güncellenmiş'],
      ['b', 'Liste b'],
    ]);
    expect(JSON.parse(localStorage.getItem(KEY)!).lists).toHaveLength(2);
  });

  it('removeList yalnızca o listeyi siler', async () => {
    const {saveList, removeList, getIptvConfig} = await fresh();
    saveList(m3u('a'));
    saveList(m3u('b'));
    removeList('a');
    removeList('yok');
    expect(getIptvConfig().lists.map(l => l.id)).toEqual(['b']);
  });

  it('setPublicEpgUrl boşlukları kırpar; setShowPublic kaydedilir', async () => {
    const m = await fresh();
    m.setPublicEpgUrl('  https://ornek.test/rehber.xml  ');
    m.setShowPublic(false);
    const again = await import('./iptvStore');
    expect(again.getIptvConfig().publicEpgUrl).toBe('https://ornek.test/rehber.xml');
    // Depodan yeniden okununca da aynı.
    vi.resetModules();
    const reloaded = await import('./iptvStore');
    expect(reloaded.getIptvConfig()).toMatchObject({publicEpgUrl: 'https://ornek.test/rehber.xml', showPublic: false});
  });

  it('setGroupHidden çift kayıt bırakmaz, kaldırınca çıkarır', async () => {
    const {setGroupHidden, getIptvConfig} = await fresh();
    setGroupHidden('Müzik', true);
    setGroupHidden('Müzik', true);
    setGroupHidden('Haber', true);
    expect(getIptvConfig().hiddenGroups).toEqual(['Haber', 'Müzik']);
    setGroupHidden('Müzik', false);
    setGroupHidden('Yok', false);
    expect(getIptvConfig().hiddenGroups).toEqual(['Haber']);
  });

  it('newListId her çağrıda farklı ve "l" ile başlar', async () => {
    const {newListId} = await fresh();
    const ids = new Set(Array.from({length: 20}, () => newListId()));
    expect(ids.size).toBe(20);
    for (const id of ids) expect(id).toMatch(/^l[0-9a-z]+$/);
  });
});

describe('toSource', () => {
  it('M3U: adres varsa kırpılmış adres, yoksa metin gider', async () => {
    const {toSource} = await fresh();
    expect(toSource(m3u('a', {url: '  https://ornek.test/a.m3u ', text: '#EXTM3U'}))).toEqual({
      kind: 'm3u',
      url: 'https://ornek.test/a.m3u',
    });
    expect(toSource(m3u('a', {url: '   ', text: '#EXTM3U\n#EXTINF:-1,Şov TV'}))).toEqual({
      kind: 'm3u',
      text: '#EXTM3U\n#EXTINF:-1,Şov TV',
    });
  });

  it('Xtream: sunucu ve giriş bilgileri aynen gider, rehber adresi gitmez', async () => {
    const {toSource} = await fresh();
    expect(
      toSource({id: 'x', name: 'X', kind: 'xtream', server: 'http://ornek.test:8080', username: 'kullanıcı', password: 'p', epgUrl: 'e'}),
    ).toEqual({kind: 'xtream', server: 'http://ornek.test:8080', username: 'kullanıcı', password: 'p'});
  });
});
