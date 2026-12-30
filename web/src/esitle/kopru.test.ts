/** İki cihaz: her birinin kendi localStorage'ı ve yeniden yüklenen mağaza modülleri vardır. */
import {afterAll, beforeAll, expect, it, vi} from 'vitest';
import type {MediaItem} from '../api';
import {Sunucu} from './ag';
import {alanlar} from './birlesim';
import {Defter} from './defter';
import {Hesap} from './hesap';
import {cihazUret} from './sifre';
import {Bellek, sunucuBaslat} from './testSunucu';

let adres = '';
let kapat: () => void;
beforeAll(async () => {
  ({adres, kapat} = await sunucuBaslat());
});
afterAll(() => kapat?.());

const film = (title: string, tur: 'movie' | 'series' = 'movie', port = 5000): MediaItem => ({
  title, url: `https://site.example/${title}`, poster: `http://127.0.0.1:${port}/img?k=abc123&u=${title}`,
  mediaType: tur, providerId: 's', providerName: 'S', episodes: [], alternateMatches: [],
});
const bolum = (episode: number) => ({title: `B${episode}`, url: `https://site.example/b${episode}`, season: 1, episode});

// jsdom'un iptal işareti Node'un fetch'ine uymuyor.
const sunucu = () => new Sunucu(adres, (url, ayar) => fetch(url, {method: ayar?.method, headers: ayar?.headers, body: ayar?.body}));

class Cihaz {
  kayit: Record<string, string> = {};
  depo = new Bellek();
  constructor(readonly hesap: Hesap) {}

  async yukle() {
    vi.resetModules();
    const [gecmis, liste, takip, kanal, profil, {Kopru}, silinen] = await Promise.all([
      import('../history'), import('../lists'), import('../follow'), import('../liveFavorites'), import('../profiles'),
      import('./kopru'), import('./silinen'),
    ]);
    return {gecmis, liste, takip, kanal, profil, Kopru, silinen};
  }

  /** Uygulama bu cihazda açılır, `yap` çalışır, istenirse eşitlenir ve kapanır. */
  async ac<T>(yap: (m: Awaited<ReturnType<Cihaz['yukle']>>) => T, esitle: 'evet' | 'hayir' | 'ilk' = 'evet'): Promise<T> {
    localStorage.clear();
    sessionStorage.clear();
    for (const [k, v] of Object.entries(this.kayit)) localStorage.setItem(k, v);
    const m = await this.yukle();
    m.profil.selectProfile('main');
    if (esitle === 'hayir') {
      const sonuc = yap(m);
      this.#kapan();
      return sonuc;
    }
    localStorage.setItem(m.silinen.ACIK_ANAHTARI, '1');
    const defter = await Defter.ac(this.depo, this.hesap.kim.ad, this.hesap.sunucu.saat);
    const kopru = new m.Kopru(defter);
    if (esitle === 'ilk') {
      await defter.esitle(this.hesap);
      kopru.adlariEsle();
      kopru.yakala(true);
    } else {
      kopru.tabanKur();
      kopru.yakala(false);
    }
    if (yap !== (bak as unknown)) yap(m);
    kopru.silinenler();
    kopru.yakala(false);
    await defter.esitle(this.hesap);
    kopru.silinenler();
    kopru.yakala(false);
    expect(kopru.uygula()).toBe(true);
    // Yazılan, yeni bir değişiklik gibi görünüp geri gönderilmez.
    expect(kopru.yakala(false)).toBe(false);
    const sonuc = yap === (bak as unknown) ? yap(m) : undefined;
    await defter.kaydet();
    this.#kapan();
    return sonuc as T;
  }

  #kapan() {
    this.kayit = Object.fromEntries(Array.from({length: localStorage.length}, (_, i) => localStorage.key(i)!).map(k => [k, localStorage.getItem(k)!]));
  }
}

/** Mağazaların o anki hali; içe aktarılan modülden, yani ekranın gördüğünden okunur. */
const bak = (m: any) => ({
  gecmis: m.gecmis.historyEntries().map((e: any) => [e.item.title, Math.round(e.position), Object.keys(e.episodes).sort().join()]).sort(),
  profiller: m.profil.getProfiles().map((p: any) => p.name),
  liste: JSON.parse(localStorage.getItem('ozgurceizle.lists.v1') ?? '[]').map((l: any) => [l.name, l.entries.map((e: any) => e.item.title)]),
  kanal: JSON.parse(localStorage.getItem('ozgurceizle.liveFavorites') ?? '[]'),
});

async function ikili() {
  const {hesap} = await Hesap.olustur(sunucu());
  const kim = await cihazUret();
  await hesap.ekle(kim);
  return [new Cihaz(hesap), new Cihaz(await Hesap.baglan(sunucu(), kim, hesap.no))] as const;
}

it('ilk bağlanmada iki cihazdakiler birleşir, sonraki değişiklik ve silmeler yayılır', async () => {
  const [pc, tv] = await ikili();
  await pc.ac(m => {
    m.gecmis.recordProgress(film('Ortak'), null, 100, 1000);
    m.gecmis.recordProgress(film('Dizi', 'series'), bolum(1), 200, 1000);
    m.liste.addToList('later', film('Listede'));
    m.liste.addToList(m.liste.createList('Korku'), film('Testere'));
    ['trt', 'atv', 'ntv'].forEach(m.kanal.toggleFavorite);
    m.profil.createProfile('Çocuk', 'thumbs', 'x', {maxAge: 7});
  }, 'hayir');
  await new Promise(t => setTimeout(t, 5));
  await tv.ac(m => {
    m.gecmis.recordProgress(film('Ortak', 'movie', 6000), null, 500, 1000);
    m.gecmis.recordProgress(film('Dizi', 'series'), bolum(2), 300, 1000);
    m.liste.addToList(m.liste.createList('korku'), film('Halka'));
    m.profil.createProfile('çocuk', 'thumbs', 'y');
  }, 'hayir');
  await pc.ac(() => undefined, 'ilk');
  await tv.ac(() => undefined, 'ilk');
  const beklenen = {
    gecmis: [['Dizi', 300, 's1e1,s1e2'], ['Ortak', 500, '']],
    profiller: ['Ben', 'Çocuk'], kanal: ['trt', 'atv', 'ntv'],
  };
  const p = await pc.ac(bak);
  expect(p).toMatchObject(beklenen);
  expect(p!.liste.map(([ad, x]: any) => [ad, x.sort()])).toEqual([
    ['İzlemek istediklerim', ['Listede']], ['Favorilerim', []], ['Korku', ['Halka', 'Testere']],
  ]);
  const t = await tv.ac(bak);
  expect(t).toMatchObject(beklenen);
  expect(t!.liste).toHaveLength(3);
  expect(JSON.parse(tv.kayit['ozgurceizle.profiles.v1']!)[1].maxAge).toBe(7);
  // Vekil anahtarı cihazdan çıkmaz.
  expect(JSON.stringify([...pc.depo.satirlar.values()])).not.toContain('abc123');

  await tv.ac(m => {
    m.gecmis.forgetEntry('movie|ortak');
    m.gecmis.unmarkEpisodes(film('Dizi', 'series'), [bolum(1)]);
    m.liste.removeFromList('later', film('Listede'));
    m.kanal.toggleFavorite('atv');
    m.kanal.moveFavorite('ntv', -1);
    m.profil.deleteProfile(m.profil.getProfiles()[1]!.id);
  });
  const son = await pc.ac(bak);
  expect(son!.gecmis).toEqual([['Dizi', 300, 's1e2']]);
  expect(son!.kanal).toEqual(['ntv', 'trt']);
  expect(son!.profiller).toEqual(['Ben']);
  expect(son!.liste[0]).toEqual(['İzlemek istediklerim', []]);
}, 30_000);

it('80 kayda kırpma ve bozulan depo öteki cihazdan silmez', async () => {
  const [pc, tv] = await ikili();
  await pc.ac(m => { for (let i = 0; i < 70; i++) m.gecmis.recordProgress(film(`a${i}`), null, 100, 1000); }, 'ilk');
  await tv.ac(m => { for (let i = 0; i < 70; i++) m.gecmis.recordProgress(film(`b${i}`), null, 100, 1000); }, 'ilk');
  expect((await pc.ac(bak))!.gecmis).toHaveLength(80);
  tv.kayit = {'ozgurceizle.history.v1': '{bozuk'};
  expect((await tv.ac(bak))!.gecmis).toHaveLength(80);
  expect((await pc.ac(bak))!.gecmis).toHaveLength(80);
  const canli = [...pc.depo.satirlar.values()].filter(s => s.tur === 'gecmis');
  expect(canli).toHaveLength(140);
  expect(canli.some(s => s.durum.d)).toBe(false);
}, 30_000);

it('kapanmadan kaydedilemeyen eski ilerleme, öteki cihazın yenisini ezmez', async () => {
  const [pc, tv] = await ikili();
  await pc.ac(m => m.gecmis.recordProgress(film('F'), null, 100, 9000), 'ilk');
  await tv.ac(() => undefined, 'ilk');
  // TV elektriği kesilir: son saniyeler yalnız cihazda kalır, iki dakika önceki tarihle.
  await tv.ac(m => m.gecmis.recordProgress(film('F'), null, 150, 9000), 'hayir');
  tv.kayit['ozgurceizle.history.v1'] = tv.kayit['ozgurceizle.history.v1']!.replace(/"updatedAt":\d+/g, `"updatedAt":${Date.now() - 120_000}`);
  await pc.ac(m => m.gecmis.recordProgress(film('F'), null, 4000, 9000));
  expect((await tv.ac(bak))!.gecmis).toEqual([['F', 4000, '']]);
  expect((await pc.ac(bak))!.gecmis).toEqual([['F', 4000, '']]);
}, 30_000);

it('ilk profil ayrılınca açık ekranın verisi yeni profille gider', async () => {
  const [pc] = await ikili();
  await pc.ac(m => {
    m.liste.addToList('later', film('X'));
    m.profil.splitMainProfile('TV');
    expect(m.profil.getProfiles().map((p: any) => p.name)).toEqual(['Ben', 'TV']);
    const {id} = m.profil.activeProfile()!;
    expect(id).not.toBe('main');
    m.liste.addToList('later', film('Y'));
    expect(localStorage.getItem('ozgurceizle.lists.v1')).toBeNull();
    expect(JSON.parse(localStorage.getItem(`ozgurceizle.lists.v1@${id}`)!)[0].entries).toHaveLength(2);
  }, 'hayir');
});

it('başka cihazda silineni kullanıcı aynı oturumda yeniden ekleyebilir', async () => {
  const [pc] = await ikili();
  await pc.ac(m => {
    m.kanal.toggleFavorite('trt');
    m.liste.addToList('later', film('X'));
    m.gecmis.recordProgress(film('F'), null, 100, 9000);
  });
  await pc.ac(() => undefined, 'hayir');
  localStorage.clear();
  for (const [k, v] of Object.entries(pc.kayit)) localStorage.setItem(k, v);
  const m = await pc.yukle();
  m.profil.selectProfile('main');
  const defter = await Defter.ac(pc.depo, pc.hesap.kim.ad, pc.hesap.sunucu.saat);
  const kopru = new m.Kopru(defter);
  kopru.tabanKur();
  kopru.yakala(false);
  const kayitlar = [['kanal', 'trt'], ['oge', JSON.stringify(['later', 'movie|x'])], ['gecmis', 'movie|f']] as const;
  for (const [tur, anahtar] of kayitlar) defter.sil(tur, 'main', anahtar);
  expect(kopru.uygula()).toBe(true);
  expect(bak(m)).toMatchObject({gecmis: [], kanal: []});
  m.kanal.toggleFavorite('trt');
  m.liste.addToList('later', film('X'));
  m.gecmis.recordProgress(film('F'), null, 200, 9000);
  kopru.yakala(false);
  expect(kopru.uygula()).toBe(true);
  expect(bak(m)).toMatchObject({gecmis: [['F', 200, '']], kanal: ['trt']});
  expect(bak(m).liste[0][1]).toEqual(['X']);
  // Öteki cihaz da kurabilsin: içerik bilgisi yeniden yazılmış olmalı.
  for (const [tur, anahtar] of kayitlar.slice(1)) expect(alanlar(defter.al(tur, 'main', anahtar)!).has('o')).toBe(true);
});
