/** Cihazdaki veriyle hesap birleşirken: kimin değişikliği geçer, ebeveyn sınırı, dışarı ne çıkar. */
import {afterAll, afterEach, beforeAll, describe, expect, it, vi} from 'vitest';
import {sunucuBaslat} from './testSunucu';
import {bekle, bolum, Cihaz, esitlensin, film, Oteki, type Uygulama} from './testUygulama';

let adres = '';
let kapat: () => void;
beforeAll(async () => {
  ({adres, kapat} = await sunucuBaslat());
});
afterAll(() => kapat?.());
afterEach(() => vi.restoreAllMocks());

const COCUK = {ad: 'Çocuk', r: ['thumbs', 'x'], t: 1};
const oku = (anahtar: string) => JSON.parse(localStorage.getItem(anahtar) ?? 'null');
const gecmis = (m: Uygulama) => m.gecmis.historyEntries().map(e => e.item.title).sort();
const kanallar = () => oku('ozgurceizle.liveFavorites');

/** `once`: hesaba katılmadan önce cihazda yapılanlar. */
async function katil(o: Oteki, {once, ayri = false}: {once?: (m: Uygulama) => void; ayri?: boolean} = {}) {
  const c = new Cihaz(adres);
  const m = await c.ac();
  once?.(m);
  await m.esitleme.basla();
  expect(await m.esitleme.kurtar(o.kod, ayri)).toBe(true);
  await esitlensin(m);
  expect(m.esitleme.anlik().hata).toBeUndefined();
  return {c, m};
}

/** Uygulama kapanıp açılır; `arada`: kapalıyken depoda olan. */
async function yenidenAc(c: Cihaz, arada?: () => void) {
  c.oldur();
  arada?.();
  const m = await c.ac();
  await m.esitleme.basla();
  await esitlensin(m);
  return m;
}

describe('canlı kanallar', () => {
  it('başka cihazda silinen kanal geri gelmez (veri-1)', async () => {
    const o = await Oteki.ac(adres);
    const {m} = await katil(o, {once: m => ['trt', 'atv', 'ntv', 'now'].forEach(m.kanal.toggleFavorite)});
    await o.sil('kanal', 'main', 'atv');
    await esitlensin(m);
    await esitlensin(m);
    expect(kanallar()).toEqual(['trt', 'ntv', 'now']);
    expect(await o.al('kanal', 'main', 'atv')).toBeUndefined();
  });

  it('başka cihazdaki sıralama geri alınmaz, buradaki taşıma yayılır (veri-2)', async () => {
    const o = await Oteki.ac(adres);
    const {m} = await katil(o, {once: m => ['trt', 'atv', 'ntv'].forEach(m.kanal.toggleFavorite)});
    await o.koy('kanal', 'main', 'ntv', {s: -5});
    await esitlensin(m);
    await esitlensin(m);
    expect(kanallar()).toEqual(['ntv', 'trt', 'atv']);
    expect(await o.al('kanal', 'main', 'ntv')).toEqual({s: -5});
    m.kanal.moveFavorite('atv', -1);
    m.kanal.toggleFavorite('now');
    await esitlensin(m);
    expect(kanallar()).toEqual(['ntv', 'atv', 'trt', 'now']);
    const s = Object.fromEntries((await o.hepsi('kanal')).map(k => [k.anahtar, Number(k.durum.a['s']![1])]));
    expect(Object.keys(s).sort((a, b) => s[a]! - s[b]!)).toEqual(['ntv', 'atv', 'trt', 'now']);
  });

  it('araya yüzlerce kez taşınan kanal sırasını korur', async () => {
    const o = await Oteki.ac(adres);
    const {m} = await katil(o, {once: m => ['a', 'b', 'c'].forEach(m.kanal.toggleFavorite)});
    for (let i = 0; i < 70; i++) {
      // Sondaki her defasında ortaya girer: aradaki boşluk yarılanır.
      m.kanal.moveFavorite(kanallar()[2], -1);
      const beklenen = kanallar();
      await m.esitleme.esitle();
      expect(kanallar()).toEqual(beklenen);
    }
  }, 30_000);
});

describe('bozulan ya da eskiye dönen depo değişiklik sayılmaz', () => {
  it('bozuk profil deposu adı ve sınırları sıfırlamaz (veri-3)', async () => {
    const o = await Oteki.ac(adres);
    const {c, m} = await katil(o);
    m.profiller.updateProfile('main', {name: 'Ayşe', maxAge: 13, dailyMinutes: 60, bedtime: '21:00'});
    await esitlensin(m);
    const n = await yenidenAc(c, () => { c.kayit['ozgurceizle.profiles.v1'] = '{bozuk'; });
    const beklenen = {name: 'Ayşe', maxAge: 13, dailyMinutes: 60, bedtime: '21:00'};
    expect(n.profiller.getProfiles()[0]).toMatchObject(beklenen);
    expect(await o.al('profil', '', 'main')).toMatchObject({ad: 'Ayşe', y: 13, s: 60, u: '21:00'});
  });

  it('defterden eski depo silineni ve eski adı geri getirmez (veri-9)', async () => {
    const o = await Oteki.ac(adres);
    let liste = '';
    const {c, m} = await katil(o, {once: m => {
      m.gecmis.recordProgress(film('F'), null, 100, 1000);
      liste = m.liste.createList('Eski');
      m.liste.addToList(liste, film('X'));
      m.kanal.toggleFavorite('trt');
    }});
    c.oldur();
    const eski = c.kayit;
    const n = await c.ac();
    await n.esitleme.basla();
    n.gecmis.forgetEntry('movie|f');
    n.liste.removeFromList(liste, film('X'));
    n.liste.renameList(liste, 'Yeni');
    n.kanal.toggleFavorite('trt');
    await esitlensin(n);
    const son = await yenidenAc(c, () => { c.kayit = eski; });
    expect([gecmis(son), kanallar()]).toEqual([[], []]);
    expect(oku('ozgurceizle.lists.v1').find((l: any) => l.id === liste)).toMatchObject({name: 'Yeni', entries: []});
    expect(await o.al('gecmis', 'main', 'movie|f')).toBeUndefined();
    expect(await o.al('kanal', 'main', 'trt')).toBeUndefined();
    expect(await o.al('liste', 'main', liste)).toMatchObject({ad: 'Yeni'});
  });
});

it('yedekten geri yüklenen, eskiden silinmiş olsa da kalır (veri-10)', async () => {
  const o = await Oteki.ac(adres);
  const {c, m} = await katil(o, {once: m => {
    m.gecmis.recordProgress(film('F'), null, 100, 1000);
    m.liste.addToList('later', film('X'));
    m.kanal.toggleFavorite('trt');
  }});
  const paket = m.aktarim.buildPacket();
  m.gecmis.forgetEntry('movie|f');
  m.liste.removeFromList('later', film('X'));
  m.kanal.toggleFavorite('trt');
  await esitlensin(m);
  await bekle();
  m.aktarim.applyPacket(paket);
  const n = await yenidenAc(c);
  expect([gecmis(n), kanallar()]).toEqual([['F'], ['trt']]);
  expect(oku('ozgurceizle.lists.v1')[0].entries.map((e: any) => e.key)).toEqual(['movie|x']);
  expect(await o.al('gecmis', 'main', 'movie|f')).toMatchObject({o: {title: 'F'}});
  expect(await o.al('kanal', 'main', 'trt')).toBeDefined();
});

describe('silinirken başka cihazda değişen kayıt eksik kalmaz (veri-13)', () => {
  it('geçmiş', async () => {
    const o = await Oteki.ac(adres);
    const {m} = await katil(o, {once: m => m.gecmis.recordProgress(film('F'), null, 100, 1000)});
    await o.sil('gecmis', 'main', 'movie|f');
    await bekle();
    m.gecmis.recordProgress(film('F'), null, 200, 1000);
    await esitlensin(m);
    expect(await o.al('gecmis', 'main', 'movie|f')).toMatchObject({o: {title: 'F'}, s: [200, 1000, 0, expect.any(Number), null, null]});
  });

  it('profil, içindekilerle', async () => {
    const o = await Oteki.ac(adres);
    await o.koy('profil', '', 'c1', {...COCUK, y: 7});
    await o.koy('gecmis', 'c1', 'movie|f', {o: film('F') as never, s: [1, 2, 0, 3, null, null]});
    const {m} = await katil(o);
    await o.sil('profil', '', 'c1');
    await o.sil('gecmis', 'c1', 'movie|f');
    await bekle();
    m.profiller.updateProfile('c1', {name: 'Can'});
    await esitlensin(m);
    expect(m.profiller.getProfiles()[1]).toMatchObject({id: 'c1', name: 'Can', maxAge: 7});
    expect(await o.al('profil', '', 'c1')).toMatchObject({ad: 'Can', r: ['thumbs', 'x'], y: 7});
    expect(await o.al('gecmis', 'c1', 'movie|f')).toMatchObject({o: {title: 'F'}});
  });
});

describe('ebeveyn sınırı', () => {
  it('aynı adlı profiller birleşirken sıkı olan kalır (ekran-2)', async () => {
    const o = await Oteki.ac(adres);
    await o.koy('profil', '', 'c1', {...COCUK, y: null, s: 30, u: '22:00'});
    const {m} = await katil(o, {once: m => {
      m.profiller.updateProfile('main', {maxAge: 16});
      m.profiller.createProfile('çocuk', 'thumbs', 'y', {maxAge: 7, dailyMinutes: 60, bedtime: '20:30'});
    }});
    expect(m.profiller.getProfiles()).toHaveLength(2);
    expect(m.profiller.getProfiles()[1]).toMatchObject({id: 'c1', maxAge: 7, dailyMinutes: 30, bedtime: '20:30'});
    expect(await o.al('profil', '', 'c1')).toMatchObject({y: 7, s: 30, u: '20:30'});
    expect(await o.al('profil', '', 'main')).toMatchObject({y: 16});
  });

  it("PIN'li cihazda başka cihazdan gevşetilemez, sıkılaştırılabilir (ekran-5)", async () => {
    const o = await Oteki.ac(adres);
    await o.koy('profil', '', 'c1', {...COCUK, y: 7, s: 60, u: null});
    const {c, m} = await katil(o);
    m.profiller.updateProfile('main', {pin: await m.profiller.hashPin('1234')});
    await o.koy('profil', '', 'c1', {y: null, s: 30, u: '21:00'});
    await esitlensin(m);
    expect(m.profiller.getProfiles()[1]).toMatchObject({maxAge: 7, dailyMinutes: 30, bedtime: '21:00'});
    const n = await yenidenAc(c);
    expect(n.profiller.getProfiles()[1]).toMatchObject({maxAge: 7});
    // Burada bilerek gevşetilen yayılır.
    await bekle();
    n.profiller.updateProfile('c1', {maxAge: undefined, dailyMinutes: 90});
    await esitlensin(n);
    expect(n.profiller.getProfiles()[1]!.maxAge).toBeUndefined();
    expect(await o.al('profil', '', 'c1')).toMatchObject({s: 90});
  });

  it('biçimi bozuk sınır uygulanmaz', async () => {
    const o = await Oteki.ac(adres);
    await o.koy('profil', '', 'c1', {...COCUK, y: 7, s: 60, u: '21:00'});
    const {m} = await katil(o);
    await o.koy('profil', '', 'c1', {y: -1, s: 0.0001 - 1, u: '00:00'});
    await esitlensin(m);
    expect(m.profiller.getProfiles()[1]).toMatchObject({maxAge: 7, dailyMinutes: 60, bedtime: '21:00'});
  });
});

it('ayrı profil olarak eklenen hiçbir şey ada göre karışmaz (ekran-3)', async () => {
  const o = await Oteki.ac(adres);
  await o.koy('profil', '', 'c1', COCUK);
  await o.koy('liste', 'main', 'l1', {ad: 'Korku', t: 1});
  await o.koy('gecmis', 'c1', 'movie|a', {o: film('A') as never, s: [1, 2, 0, 3, null, null]});
  const {c, m} = await katil(o, {ayri: true, once: m => {
    m.gecmis.recordProgress(film('Benim'), null, 100, 1000);
    m.liste.addToList(m.liste.createList('Korku'), film('Testere'));
    const {id} = m.profiller.createProfile('Çocuk', 'thumbs', 'y', {maxAge: 7})!;
    localStorage.setItem(`ozgurceizle.history.v1@${id}`, localStorage.getItem('ozgurceizle.history.v1')!);
  }});
  const profiller = m.profiller.getProfiles();
  expect(profiller.map(p => p.name).sort()).toEqual(['Ben', 'Çocuk', 'Çocuk 2', 'Linux bilgisayar'.replace('bilgisayar', 'Bilgisayar')].sort().map(ad => (ad === 'Linux Bilgisayar' ? expect.any(String) : ad)));
  const ayri = profiller.find(p => !['Ben', 'Çocuk', 'Çocuk 2'].includes(p.name))!;
  expect(Object.keys(oku(`ozgurceizle.history.v1@${ayri.id}`))).toEqual(['movie|benim']);
  expect(oku('ozgurceizle.history.v1')).toBeNull();
  expect(Object.keys(oku('ozgurceizle.history.v1@c1'))).toEqual(['movie|a']);
  expect(oku('ozgurceizle.lists.v1').find((l: any) => l.id === 'l1').entries).toEqual([]);
  expect(await o.al('gecmis', 'main', 'movie|benim')).toBeUndefined();
  // Karar yeniden açılışta da değişmez.
  const n = await yenidenAc(c);
  expect(n.profiller.getProfiles()).toHaveLength(4);
});

describe('cihazdan çıkan ve cihaza giren içerik (Astra, Neon)', () => {
  const vekil = (u: string) => `http://127.0.0.1:5001/img?k=gizli99&u=${encodeURIComponent(u)}&r=x`;

  it('yerel adres, yol ve vekil anahtarı hiçbir alanda çıkmaz; yerel kayıtlar cihazda durur', async () => {
    const o = await Oteki.ac(adres);
    const yerel = ['file:///C:/Users/ali/f.mkv', 'C:\\Users\\ali\\f.mkv', 'http://localhost:9/f', 'http://127.1:9/f', 'http://[::1]:9/f', 'http://0.0.0.0/f'];
    const {m} = await katil(o, {once: m => {
      yerel.forEach((url, i) => m.gecmis.recordProgress(film(`yerel${i}`, {url}), null, 100, 1000));
      m.liste.addToList('later', film('yerelliste', {url: yerel[0]!}));
      const es = {providerId: 'p', providerName: 'P', title: 'D', mediaType: 'series' as const};
      const dizi = film('Dizi', {
        mediaType: 'series', poster: vekil('https://resim.example/d.jpg'),
        alternateMatches: [{...es, url: yerel[2]!}, {...es, url: 'https://baska.example/d'}] as never,
      });
      m.gecmis.recordProgress(dizi, {title: 'B', url: yerel[0]!, season: 0, episode: 0}, 200, 1000);
      m.liste.addToList('later', film('afis', {poster: vekil('http://localhost/a.jpg')}));
      // TV paketinde afiş ev köprüsünün imzalı adresidir.
      const kopru = (u: string) => `http://192.168.77.5:47330/img?k=0a1b.gizli99&u=${encodeURIComponent(u)}&r=x`;
      m.liste.addToList('later', film('tv', {poster: kopru('https://resim.example/tv.jpg')}));
      m.liste.addToList('later', film('tv2', {poster: kopru('http://10.0.0.4/a.jpg')}));
      m.liste.addToList('later', film('tv3', {poster: 'http://192.168.77.9/logo.png'}));
    }});
    const hepsi = JSON.stringify(o.defter.satirlar()) + JSON.stringify((await o.hepsi('gecmis')).concat(await o.hepsi('oge')));
    expect(hepsi).not.toMatch(/127\.|localhost|gizli99|file:|Users|\[::1|0\.0\.0\.0|yerel|192\.168|10\.0\.0|47330/);
    expect(hepsi).toContain('https://resim.example/tv.jpg');
    expect(await o.al('gecmis', 'main', 'series|dizi')).toMatchObject({o: {poster: 'https://resim.example/d.jpg', alternateMatches: [{url: 'https://baska.example/d'}]}});
    expect(gecmis(m)).toHaveLength(7);
    expect(oku('ozgurceizle.lists.v1')[0].entries).toHaveLength(5);
    // Aynı adlı kayıt başka cihazdan gelirse yerel dosyanınki ezilmez.
    await o.koy('gecmis', 'main', 'movie|yerel0', {o: film('yerel0') as never, s: [900, 1000, 0, Date.now(), null, null]});
    await esitlensin(m);
    expect(oku('ozgurceizle.history.v1')['movie|yerel0']).toMatchObject({position: 100, item: {url: yerel[0]}});
  });

  it('gelen içerikte yalnız http(s) açılır; afiş cihazın vekilinden geçer', async () => {
    const o = await Oteki.ac(adres);
    const s = [1, 2, 0, 3, null, null];
    const kotu = ['javascript:alert(1)', 'file:///etc/passwd', 'intent://x', 'http://127.0.0.1:80/'];
    for (const [i, url] of kotu.entries()) await o.koy('gecmis', 'main', `movie|k${i}`, {o: film(`k${i}`, {url}) as never, s});
    await o.koy('gecmis', 'main', 'movie|b', {o: film('b') as never, s: [1, 2, 0, 3, {title: 'B', url: kotu[1]!, season: 1, episode: 1}, null]});
    const {m} = await katil(o);
    expect(gecmis(m)).toEqual(['b']);
    const [e] = m.gecmis.historyEntries();
    expect(e!.episode).toBeNull();
    expect(oku('ozgurceizle.history.v1')['movie|b'].item.poster).toBe('http://127.0.0.1:0/img?u=https%3A%2F%2Fresim.example%2Fa.jpg&r=https%3A%2F%2Fsite.example%2Fb');
  });

  it('`__proto__` adlı kayıt zararsızdır', async () => {
    const o = await Oteki.ac(adres);
    await o.koy('gecmis', 'main', '__proto__', {o: film('P') as never, s: [1, 2, 0, 3, null, null], 'b:__proto__': [1, 2, 0, 3]});
    await o.koy('takip', 'main', '__proto__', {o: film('P') as never, g: 3});
    await o.koy('liste', 'main', '__proto__', {ad: 'P', t: 1});
    await o.koy('gecmis', 'main', 'movie|f', {o: film('F') as never, s: [1, 2, 0, 3, null, null]});
    const {c, m} = await katil(o);
    expect(gecmis(m)).toContain('F');
    expect(({} as any).item).toBeUndefined();
    const n = await yenidenAc(c);
    expect(gecmis(n)).toContain('F');
    n.aktarim.applyPacket(n.aktarim.buildPacket());
    expect([({} as any).item, ({} as any).seenCount]).toEqual([undefined, undefined]);
  });
});

it('yerelVeriVar, eşitlenen her türü sayar', async () => {
  const dene = async (yap: (m: Uygulama) => void) => {
    const m = await new Cihaz(adres).ac();
    yap(m);
    return m.kopru.yerelVeriVar();
  };
  expect(await dene(() => undefined)).toBe(false);
  const dizi = film('D', {mediaType: 'series', episodes: [bolum(1)]});
  const haller: ((m: Uygulama) => void)[] = [
    m => m.gecmis.recordProgress(film('F'), null, 100, 1000), m => void m.liste.createList('L'), m => m.liste.addToList('later', film('F')),
    m => m.kanal.toggleFavorite('trt'), m => m.profiller.updateProfile('main', {name: 'Ali'}), m => m.profiller.updateProfile('main', {maxAge: 7}),
    m => void m.profiller.createProfile('C', 'thumbs', 'x'),
    () => localStorage.setItem('ozgurceizle.follow.v1', JSON.stringify({d: {seenCount: 1, latestCount: 1, latest: null, checkedAt: 0, item: dizi}})),
  ];
  for (const yap of haller) expect(await dene(yap), String(yap)).toBe(true);
});

it('uzun dizinin ilk yakalanması bölüm sayısının karesiyle büyümez (yasam-12)', async () => {
  const {Defter} = await import('./defter');
  const {Bellek} = await import('./testSunucu');
  const sure = async (n: number) => {
    const m = await new Cihaz(adres).ac();
    const an = Date.now() - 1e9;
    const episodes = Object.fromEntries(Array.from({length: n}, (_, i) => [`s1e${i}`, {position: 1, duration: 2, finished: true, updatedAt: an + i * 1000}]));
    const e = {...episodes['s1e0'], key: 'series|d', item: film('D', {mediaType: 'series'}), episode: null, next: null, episodes};
    localStorage.setItem('ozgurceizle.history.v1', JSON.stringify({'series|d': e}));
    const k = new m.kopru.Kopru(await Defter.ac(new Bellek(), 'A'.repeat(22), Date.now));
    const t = performance.now();
    k.yakala();
    return performance.now() - t;
  };
  await sure(500);
  const [az, cok] = [await sure(1000), await sure(4000)];
  console.info('yakalama ms', Math.round(az), Math.round(cok));
  expect(cok).toBeLessThan(1000);
}, 60_000);

describe('başka pencerede değişen profil (V3)', () => {
  /** İkinci pencere: aynı depo, kendi modülleri. */
  async function pencere() {
    vi.resetModules();
    return import('../profiles');
  }

  it('sınır ve ad hesaba geçer, yeniden açılışta geri alınmaz', async () => {
    const o = await Oteki.ac(adres);
    await o.koy('profil', '', 'c1', {...COCUK, y: 16});
    const {c, m} = await katil(o);
    (await pencere()).updateProfile('c1', {maxAge: 7, name: 'Can'});
    await esitlensin(m);
    expect(m.profiller.getProfiles()[1]).toMatchObject({maxAge: 7, name: 'Can'});
    expect(await o.al('profil', '', 'c1')).toMatchObject({y: 7, ad: 'Can'});
    const n = await yenidenAc(c);
    expect(n.profiller.getProfiles()[1]).toMatchObject({maxAge: 7, name: 'Can'});
  });

  it('eski bellek, öteki pencerenin yazdığını ezmez', async () => {
    const m = await new Cihaz(adres).ac();
    const iki = await pencere();
    const {id} = iki.createProfile('Can', 'thumbs', 'x', {maxAge: 7})!;
    m.profiller.updateProfile('main', {name: 'Ali'});
    expect(oku('ozgurceizle.profiles.v1')).toMatchObject([{name: 'Ali'}, {id, maxAge: 7}]);
    iki.updateProfile(id, {maxAge: 13});
    window.dispatchEvent(new StorageEvent('storage', {key: 'ozgurceizle.profiles.v1', newValue: localStorage.getItem('ozgurceizle.profiles.v1')}));
    expect(m.profiller.getProfiles()[1]).toMatchObject({maxAge: 13});
    // Bozulan kayıt bellektekinin yerine geçmez.
    localStorage.setItem('ozgurceizle.profiles.v1', '{bozuk');
    m.profiller.reloadProfiles();
    expect(m.profiller.getProfiles()).toHaveLength(2);
  });

  it('bozuk satırı olan liste her bakışta değişmiş sayılmaz', async () => {
    const m = await new Cihaz(adres).ac();
    localStorage.setItem('ozgurceizle.profiles.v1', JSON.stringify([...m.profiller.getProfiles(), {id: 5}]));
    const duyulan = vi.fn();
    m.profiller.subscribeProfiles(duyulan);
    for (let i = 0; i < 3; i++) m.profiller.reloadProfiles();
    expect(duyulan).not.toHaveBeenCalled();
  });

  it('açık profil öteki pencerede silinirse geri yazılmaz, sayfa seçim ekranıyla yenilenir', async () => {
    const reload = vi.fn();
    const m = await new Cihaz(adres).ac();
    const {id} = m.profiller.createProfile('Can', 'thumbs', 'x')!;
    m.profiller.selectProfile(id);
    const iki = await pencere();
    vi.stubGlobal('location', {...window.location, reload});
    iki.deleteProfile(id);
    m.profiller.reloadProfiles();
    vi.unstubAllGlobals();
    expect(reload).toHaveBeenCalledOnce();
    expect(oku('ozgurceizle.profiles.v1')).toHaveLength(1);
    expect(sessionStorage.getItem('ozgurceizle.activeProfile')).toBeNull();
  });
});

describe('başka cihazda silinmiş ama burada açık profil (V4)', () => {
  const acikken = async () => {
    const o = await Oteki.ac(adres);
    await o.koy('profil', '', 'c1', {...COCUK, y: 7});
    for (const ad of ['F', 'G']) await o.koy('gecmis', 'c1', `movie|${ad.toLowerCase()}`, {o: film(ad) as never, s: [100, 1000, 0, 3, null, null]});
    const {c} = await katil(o);
    c.oldur();
    const m = await c.ac('c1');
    // Uygulamada mağazalar profil seçildikten sonra yüklenir; burada önce yüklendi.
    window.dispatchEvent(new StorageEvent('storage', {key: 'ozgurceizle.history.v1@c1', newValue: localStorage.getItem('ozgurceizle.history.v1@c1')}));
    await m.esitleme.basla();
    await esitlensin(m);
    await o.sil('profil', '', 'c1');
    for (const k of ['movie|f', 'movie|g']) await o.sil('gecmis', 'c1', k);
    await esitlensin(m);
    expect(m.profiller.getProfiles()[1]).toMatchObject({id: 'c1', deletedElsewhere: true});
    await bekle();
    return {o, c, m};
  };

  it('sonradan değiştirilirse izlenenlerle birlikte yaşar', async () => {
    const {o, c, m} = await acikken();
    m.gecmis.recordProgress(film('F'), null, 500, 1000);
    m.profiller.updateProfile('c1', {name: 'Can'});
    await esitlensin(m);
    expect(await o.al('profil', '', 'c1')).toMatchObject({ad: 'Can', r: ['thumbs', 'x'], y: 7});
    expect(await o.al('gecmis', 'c1', 'movie|f')).toMatchObject({s: [500, 1000, 0, expect.any(Number), null, null]});
    expect(await o.al('gecmis', 'c1', 'movie|g')).toMatchObject({o: {title: 'G'}});
    const n = await yenidenAc(c);
    expect(n.profiller.getProfiles()[1]).toMatchObject({id: 'c1', name: 'Can', maxAge: 7});
    expect(n.profiller.getProfiles()[1]!.deletedElsewhere).toBeUndefined();
    expect(Object.keys(oku('ozgurceizle.history.v1@c1')).sort()).toEqual(['movie|f', 'movie|g']);
  });

  it('yalnız izlendiyse sessizce silinmez, kullanıcıya sorulur: tutulursa eksiksiz döner', async () => {
    const {o, c, m} = await acikken();
    m.gecmis.recordProgress(film('F'), null, 500, 1000);
    await esitlensin(m);
    const n = await yenidenAc(c);
    expect(n.profiller.getProfiles()[1]).toMatchObject({id: 'c1', deletedElsewhere: true});
    expect(oku('ozgurceizle.history.v1@c1')['movie|f'].position).toBe(500);
    expect(await o.al('profil', '', 'c1')).toBeUndefined();
    n.profiller.keepProfile('c1');
    await esitlensin(n);
    expect(await o.al('profil', '', 'c1')).toMatchObject({ad: 'Çocuk', y: 7});
    expect(await o.al('gecmis', 'c1', 'movie|f')).toMatchObject({s: [500, 1000, 0, expect.any(Number), null, null]});
    expect(await o.al('gecmis', 'c1', 'movie|g')).toMatchObject({o: {title: 'G'}});
    expect(n.profiller.getProfiles()[1]!.deletedElsewhere).toBeUndefined();
  });

  it('silme onaylanırsa izlenenlerle birlikte gider', async () => {
    const {o, c, m} = await acikken();
    m.gecmis.recordProgress(film('F'), null, 500, 1000);
    await esitlensin(m);
    const n = await yenidenAc(c);
    n.profiller.deleteProfile('c1');
    await esitlensin(n);
    expect([n.profiller.getProfiles().length, oku('ozgurceizle.history.v1@c1')]).toEqual([1, null]);
    expect(await o.al('gecmis', 'c1', 'movie|f')).toBeUndefined();
  });

  it('sonradan kullanılmadıysa kapanınca silinir', async () => {
    const {c} = await acikken();
    const n = await yenidenAc(c);
    expect(n.profiller.getProfiles()).toHaveLength(1);
  });
});

describe('silindiği öğrenilmeden değiştirilen profil', () => {
  it('yalnız sınırı kaldırıldıysa da yaşar', async () => {
    const o = await Oteki.ac(adres);
    await o.koy('profil', '', 'c1', {...COCUK, y: 13});
    const {m} = await katil(o);
    await o.sil('profil', '', 'c1');
    await bekle();
    m.profiller.updateProfile('c1', {maxAge: undefined});
    await esitlensin(m);
    expect(await o.al('profil', '', 'c1')).toMatchObject({ad: 'Çocuk', r: ['thumbs', 'x']});
    expect(m.profiller.getProfiles()[1]).toMatchObject({id: 'c1', name: 'Çocuk'});
    expect(m.profiller.getProfiles()[1]!.maxAge).toBeUndefined();
  });

  it('geri yazılan alanlar, sonradan yapılıp geç gelen silmeyi ezmez', async () => {
    const o = await Oteki.ac(adres);
    await o.koy('profil', '', 'c1', COCUK);
    await o.koy('gecmis', 'c1', 'movie|f', {o: film('F') as never, s: [100, 1000, 0, 3, null, null]});
    const {m} = await katil(o);
    await o.sil('profil', '', 'c1');
    await bekle();
    m.profiller.updateProfile('c1', {name: 'Can'});
    await bekle();
    // Öteki cihaz çevrimdışıyken yeniden siler.
    o.defter.sil('profil', '', 'c1');
    o.defter.sil('gecmis', 'c1', 'movie|f');
    await bekle();
    await esitlensin(m);
    expect(await o.al('profil', '', 'c1')).toBeUndefined();
    expect(await o.al('gecmis', 'c1', 'movie|f')).toBeUndefined();
    await esitlensin(m);
    expect(m.profiller.getProfiles()).toHaveLength(1);
  });
});

it('silinen listeye burada yeni ad verildiyse içindekilerle yaşar (V5)', async () => {
  const o = await Oteki.ac(adres);
  let id = '';
  const {c, m} = await katil(o, {once: m => {
    id = m.liste.createList('Korku');
    for (const ad of ['X', 'Y', 'Z']) m.liste.addToList(id, film(ad));
  }});
  const oge = (ad: string) => JSON.stringify([id, `movie|${ad}`]);
  c.ag = () => { throw new TypeError('bağlantı yok'); };
  // Z listeden önce, tek başına silindi: geri gelmez.
  await o.hepsi('oge');
  await o.sil('oge', 'main', oge('z'));
  await bekle(1100);
  await o.sil('liste', 'main', id);
  for (const ad of ['x', 'y']) await o.sil('oge', 'main', oge(ad));
  await bekle();
  m.liste.renameList(id, 'Gerilim');
  await m.esitleme.esitle();
  c.ag = () => undefined;
  await esitlensin(m);
  expect(oku('ozgurceizle.lists.v1').find((l: any) => l.id === id)).toMatchObject({name: 'Gerilim'});
  expect(oku('ozgurceizle.lists.v1').find((l: any) => l.id === id).entries.map((e: any) => e.key).sort()).toEqual(['movie|x', 'movie|y']);
  expect(await o.al('liste', 'main', id)).toMatchObject({ad: 'Gerilim'});
  expect(await o.al('oge', 'main', oge('x'))).toMatchObject({o: {title: 'X'}});
  expect(await o.al('oge', 'main', oge('y'))).toMatchObject({o: {title: 'Y'}});
});

it('değiştirilip eski haline getirilen sınır ve ad da son karardır (V6)', async () => {
  const o = await Oteki.ac(adres);
  await o.koy('profil', '', 'c1', {...COCUK, y: 7});
  const {m} = await katil(o);
  await o.koy('profil', '', 'c1', {y: 16, ad: 'Başka'});
  await bekle();
  for (const maxAge of [13, 7]) m.profiller.updateProfile('c1', {maxAge});
  for (const name of ['Can', 'Çocuk']) m.profiller.updateProfile('c1', {name});
  await esitlensin(m);
  expect(m.profiller.getProfiles()[1]).toMatchObject({maxAge: 7, name: 'Çocuk'});
  expect(await o.al('profil', '', 'c1')).toMatchObject({y: 7, ad: 'Çocuk'});
});

it('iki yakalama arasında eklenip silinen, başka cihazdakini de siler; yerel dosyanın adı çıkmaz (V7)', async () => {
  const o = await Oteki.ac(adres);
  const {m} = await katil(o);
  const s = [100, 1000, 0, Date.now(), null, null];
  const dizi = film('D', {mediaType: 'series', episodes: [bolum(1), bolum(2)]});
  await o.koy('oge', 'main', JSON.stringify(['later', 'movie|x']), {o: film('X') as never, t: 1});
  await o.koy('gecmis', 'main', 'movie|f', {o: film('F') as never, s});
  await o.koy('gecmis', 'main', 'series|d', {o: film('D', {mediaType: 'series'}) as never, s, 'b:s1e1': [1, 1, 1, Date.now()]});
  await o.koy('kanal', 'main', 'trt', {s: 1});
  // Sunucu saati tahmini yük altında onlarca ms kayar; iki cihazın işi bundan ayrık olsun.
  await bekle(200);
  const yerel = film('gizli', {url: 'file:///C:/gizli.mkv'});
  for (const x of [film('F'), yerel]) {
    m.gecmis.recordProgress(x, null, 200, 1000);
    m.gecmis.forgetEntry(m.gecmis.historyKey(x));
  }
  for (const x of [film('X'), yerel]) {
    m.liste.addToList('later', x);
    m.liste.removeFromList('later', x);
  }
  m.gecmis.markWatched(dizi, dizi.episodes);
  await bekle();
  m.gecmis.unmarkEpisodes(dizi, [bolum(1)]);
  m.kanal.toggleFavorite('trt');
  m.kanal.toggleFavorite('trt');
  await esitlensin(m);
  expect(gecmis(m)).toEqual(['D']);
  expect(Object.keys(oku('ozgurceizle.history.v1')['series|d'].episodes)).toEqual(['s1e2']);
  expect(oku('ozgurceizle.lists.v1')[0].entries).toEqual([]);
  expect(kanallar() ?? []).toEqual([]);
  expect(await o.al('gecmis', 'main', 'movie|f')).toBeUndefined();
  expect(await o.al('oge', 'main', JSON.stringify(['later', 'movie|x']))).toBeUndefined();
  expect(JSON.stringify(o.defter.satirlar())).not.toContain('gizli');
});
