/** Uygulamanın yaşam döngüsü: yarıda ölme, dolu depo, bağlantı kopması, hesap değiştirme, iptal. */
import {afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi} from 'vitest';
import {damgaAni} from './birlesim';
import {bulutOku, koduGir} from './esle';
import {sunucuBaslat} from './testSunucu';
import {bekle, Cihaz, depodaki, depoDolu, dursunlar, esitlensin, film, Oteki, type Uygulama} from './testUygulama';
import {etkinCihazlar} from './zincir';

let adres = '';
let kapat: () => void;
beforeAll(async () => {
  ({adres, kapat} = await sunucuBaslat());
});
afterAll(async () => {
  await dursunlar();
  kapat?.();
});
beforeEach(() => void vi.spyOn(console, 'warn').mockImplementation(() => undefined));
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const GECMIS = 'ozgurceizle.history.v1';
const LISTE = 'ozgurceizle.lists.v1';
const KUYRUK = 'ozgurceizle.esitleme.silinen';
const PROFILLER = 'ozgurceizle.profiles.v1';
const COCUK = {ad: 'Çocuk', r: ['thumbs', 'x'], y: null, s: null, u: null, t: 1};
const oku = (anahtar: string) => JSON.parse(localStorage.getItem(anahtar) ?? 'null');
const gecmis = (m: Uygulama) => m.gecmis.historyEntries().map(e => [e.item.title, e.position]).sort();
const ogeler = (liste = 'later') => oku(LISTE)?.find((l: any) => l.id === liste)?.entries.map((e: any) => e.key) ?? [];
const kopuk = () => { throw new TypeError('bağlantı yok'); };
const asili = () => new Promise(() => undefined);
const izle = (m: Uygulama, ad: string, saniye: number) => m.gecmis.recordProgress(film(ad), null, saniye, 9000);
const olana = (kosul: () => unknown) => vi.waitFor(() => expect(kosul()).toBeTruthy(), {timeout: 9000, interval: 10});

async function katil(o: Oteki, {once, ayri = false, c = new Cihaz(adres)}: {once?: (m: Uygulama) => void; ayri?: boolean; c?: Cihaz} = {}) {
  const m = await c.ac();
  once?.(m);
  await m.esitleme.basla();
  expect(await m.esitleme.kurtar(o.kod, ayri)).toBe(true);
  return {c, m};
}
async function katilVeEsitle(...x: Parameters<typeof katil>) {
  const sonuc = await katil(...x);
  await esitlensin(sonuc.m);
  expect(sonuc.m.esitleme.anlik().hata).toBeUndefined();
  return sonuc;
}

/** Uygulama o anda ölür ve yeniden açılır; `once`: eşitleme yüklenmeden önce yapılanlar. */
async function yenidenAc(c: Cihaz, once?: (m: Uygulama) => void, esitle = true) {
  c.oldur();
  const m = await c.ac();
  once?.(m);
  await m.esitleme.basla();
  if (esitle) await esitlensin(m);
  return m;
}

describe('yarıda kalan eşitleme yereldeki değişikliği geri almaz', () => {
  it.each(['ölünce', 'bağlantı kopunca'])('%s, eşitleme yüklenmeden yapılanlar kalır (veri-4, ekran-1, Neon 1)', async nasil => {
    const o = await Oteki.ac(adres);
    let [cocuk, liste] = ['', ''];
    const {c, m} = await katilVeEsitle(o, {once: m => {
      cocuk = m.profiller.createProfile('Can', 'thumbs', 'x', {maxAge: 16})!.id;
      liste = m.liste.createList('Korku');
      m.kanal.toggleFavorite('trt');
    }});
    // Alanlar bir kez değişmiş olsun: defterdeki damga profilin açılışından yeni.
    await bekle();
    m.profiller.updateProfile(cocuk, {name: 'Can2', maxAge: 13});
    m.liste.renameList(liste, 'Gerilim');
    m.kanal.toggleFavorite('trt');
    await esitlensin(m);
    c.ag = nasil === 'ölünce' ? asili : kopuk;
    izle(m, 'F', 100);
    const suren = m.esitleme.esitle();
    if (nasil === 'ölünce') await bekle(20);
    else await suren;
    c.oldur();
    c.ag = () => undefined;
    const n = await c.ac();
    n.profiller.updateProfile(cocuk, {name: 'Canan', maxAge: 7, bedtime: '20:00'});
    n.liste.renameList(liste, 'Ürperti');
    n.kanal.toggleFavorite('trt');
    await n.esitleme.basla();
    await esitlensin(n);
    expect(n.profiller.getProfiles()[1]).toMatchObject({name: 'Canan', maxAge: 7, bedtime: '20:00'});
    expect(await o.al('profil', '', cocuk)).toMatchObject({ad: 'Canan', y: 7, u: '20:00'});
    expect(oku(LISTE).find((l: any) => l.id === liste).name).toBe('Ürperti');
    expect(await o.al('liste', 'main', liste)).toMatchObject({ad: 'Ürperti'});
    expect(oku('ozgurceizle.liveFavorites')).toEqual(['trt']);
    expect(gecmis(n)).toEqual([['F', 100]]);
  });

  it('ilk bağlanma gönderirken ölse de çocuğun sınırı kalkmaz (yasam-2)', async () => {
    const o = await Oteki.ac(adres);
    await o.koy('profil', '', 'c1', {...COCUK, y: 7});
    const c = new Cihaz(adres);
    c.ag = uc => (uc === 'POST /v1/kayitlar' ? asili() : undefined);
    await katil(o, {c, once: m => {
      m.profiller.createProfile('Çocuk', 'thumbs', 'y');
      izle(m, 'F', 100);
    }});
    await olana(() => localStorage.getItem('ozgurceizle.esitleme') === '1');
    c.ag = () => undefined;
    const n = await yenidenAc(c);
    expect(n.profiller.getProfiles()).toHaveLength(2);
    expect(n.profiller.getProfiles()[1]).toMatchObject({id: 'c1', maxAge: 7});
    expect(await o.al('profil', '', 'c1')).toMatchObject({y: 7});
    expect(await o.al('gecmis', 'main', 'movie|f')).toBeDefined();
  });

  it('defter diske yazılamadıysa eski değer yenisini ezmez (yasam-4)', async () => {
    const o = await Oteki.ac(adres);
    const {c, m} = await katilVeEsitle(o);
    await o.koy('profil', '', 'main', {ad: 'Ali'});
    c.depo.once = async () => { throw new DOMException('kota', 'QuotaExceededError'); };
    const {son} = m.esitleme.anlik();
    await m.esitleme.esitle();
    expect(m.esitleme.anlik()).toMatchObject({son, hata: {name: 'QuotaExceededError'}});
    c.oldur();
    await o.koy('profil', '', 'main', {ad: 'Veli'});
    const n = await yenidenAc(c);
    expect(n.profiller.getProfiles()[0]!.name).toBe('Veli');
    expect(await o.al('profil', '', 'main')).toMatchObject({ad: 'Veli'});
  });
});

describe('silme kuyruğu', () => {
  it('silme yapıldığı anın damgasını alır: sonradan izlenen kalır, yalnız silinen gider (veri-5)', async () => {
    const o = await Oteki.ac(adres);
    for (const ad of ['F', 'G']) await o.koy('gecmis', 'main', `movie|${ad.toLowerCase()}`, {o: film(ad) as never, s: [50, 9000, 0, Date.now(), null, null]});
    const c = new Cihaz(adres);
    c.ag = uc => (uc.includes('/v1/kayitlar') ? kopuk() : undefined);
    const {m} = await katil(o, {c, once: m => { izle(m, 'F', 100); izle(m, 'G', 100); }});
    await m.esitleme.esitle();
    expect(localStorage.getItem('ozgurceizle.esitleme')).toBe('ilk');
    m.gecmis.forgetEntry('movie|f');
    m.gecmis.forgetEntry('movie|g');
    await bekle();
    izle(m, 'F', 4000);
    c.ag = () => undefined;
    await bekle();
    await esitlensin(m);
    expect(gecmis(m)).toEqual([['F', 4000]]);
    expect(await o.al('gecmis', 'main', 'movie|f')).toMatchObject({s: [4000, 9000, 0, expect.any(Number), null, null]});
    expect(await o.al('gecmis', 'main', 'movie|g')).toBeUndefined();
  });

  it.each(['ağ beklerken', 'defter yazılamadan'])('%s ölse de silme kaybolmaz (veri-6, yasam-6)', async nasil => {
    const o = await Oteki.ac(adres);
    const {c, m} = await katilVeEsitle(o, {once: m => { izle(m, 'F', 100); m.liste.addToList('later', film('X')); }});
    m.gecmis.forgetEntry('movie|f');
    m.liste.removeFromList('later', film('X'));
    c.ag = asili;
    if (nasil === 'defter yazılamadan') c.depo.once = async () => { throw new Error('yazılamadı'); };
    // Önce kapanmadan, sonra da açılışın ilk isteğinde ölür.
    void m.esitleme.esitle();
    await bekle(20);
    if (nasil === 'defter yazılamadan') expect(oku(KUYRUK).islemler).toHaveLength(2);
    await yenidenAc(c, undefined, false);
    await bekle(20);
    c.oldur();
    c.ag = () => undefined;
    const n = await yenidenAc(c);
    expect([gecmis(n), ogeler()]).toEqual([[], []]);
    expect(await o.al('gecmis', 'main', 'movie|f')).toBeUndefined();
    expect(oku(KUYRUK).islemler).toEqual([]);
  });

  it('depo doluyken de silme kaybolmaz (veri-7)', async () => {
    const o = await Oteki.ac(adres);
    const {m} = await katilVeEsitle(o, {once: m => izle(m, 'F', 100)});
    const bosalt = depoDolu(k => k === KUYRUK);
    m.gecmis.forgetEntry('movie|f');
    await esitlensin(m);
    bosalt();
    await o.koy('gecmis', 'main', 'movie|g', {o: film('G') as never, s: [1, 2, 0, 3, null, null]});
    await esitlensin(m);
    expect(gecmis(m)).toEqual([['G', 1]]);
    expect(await o.al('gecmis', 'main', 'movie|f')).toBeUndefined();
  });

  it('hesap kapanınca silinir, sonraki hesaba uygulanmaz (veri-11, yasam-10)', async () => {
    const o = await Oteki.ac(adres);
    const {c, m} = await katilVeEsitle(o, {once: m => izle(m, 'F', 100)});
    m.gecmis.forgetEntry('movie|f');
    await m.esitleme.kapat();
    expect([KUYRUK, 'ozgurceizle.esitleme', 'ozgurceizle.esitleme.fark'].map(k => localStorage.getItem(k))).toEqual([null, null, null]);
    expect(etkinCihazlar((await o.hesap.guncelle(), o.hesap.zincir))).toHaveLength(1);
    const b = await Oteki.ac(adres);
    await b.koy('gecmis', 'main', 'movie|f', {o: film('F') as never, s: [70, 9000, 0, 3, null, null]});
    expect(await m.esitleme.kurtar(b.kod, false)).toBe(true);
    await esitlensin(m);
    expect(gecmis(m)).toEqual([['F', 70]]);
    expect(await b.al('gecmis', 'main', 'movie|f')).toBeDefined();
    // Hesap kaydı kaybolmuşsa bekleyenler yine silinir.
    c.oldur();
    await c.depo.temizle();
    c.kayit[KUYRUK] = JSON.stringify({sira: 1, gorulen: '', islemler: [{tur: 'gecmis', profil: 'main', anahtar: 'movie|f', sira: 1, an: 1, gorulen: ''}]});
    await (await c.ac()).esitleme.basla();
    expect([localStorage.getItem(KUYRUK), localStorage.getItem('ozgurceizle.esitleme')]).toEqual([null, null]);
  });

  it('yalnız bu cihazda açılan içerik silinince adı bile dışarı çıkmaz', async () => {
    const o = await Oteki.ac(adres);
    const yerel = film('Gizli Dosya', {url: 'file:///C:/Users/ali/f.mkv'});
    const {m} = await katilVeEsitle(o, {once: m => { m.gecmis.recordProgress(yerel, null, 100, 9000); m.liste.addToList('later', yerel); izle(m, 'F', 100); }});
    m.gecmis.forgetEntry('movie|gizli dosya');
    m.liste.removeFromList('later', yerel);
    m.gecmis.forgetEntry('movie|f');
    await esitlensin(m);
    expect(await o.al('gecmis', 'main', 'movie|f')).toBeUndefined();
    expect(JSON.stringify(o.defter.satirlar())).not.toMatch(/gizli/i);
    expect(oku(KUYRUK).islemler).toEqual([]);
  });

  it('çok bölümlü işaretler arayüzü kilitlemez', async () => {
    const m = await new Cihaz(adres).ac();
    localStorage.setItem('ozgurceizle.esitleme', '1');
    const episodes = Array.from({length: 4000}, (_, i) => ({title: 'B', url: `https://a.example/${i}`, season: 1, episode: i + 1}));
    const t = performance.now();
    for (let i = 0; i < 2; i++) m.gecmis.markWatched(film('D', {mediaType: 'series', episodes}));
    m.gecmis.unmarkEpisodes(film('D', {mediaType: 'series'}), episodes);
    const {Defter} = await import('./defter');
    const k = new m.kopru.Kopru(await Defter.ac(new (await import('./testSunucu')).Bellek(), 'A'.repeat(22), Date.now));
    k.yakala();
    expect(performance.now() - t).toBeLessThan(1500);
  });
});

describe('cihazda yer yokken', () => {
  it('profil yazılamazsa bellek de değişmez, hata görünür, başka cihaz ezilmez (veri-8, Astra 10, 11)', async () => {
    const o = await Oteki.ac(adres);
    const {c, m} = await katilVeEsitle(o, {once: m => m.profiller.updateProfile('main', {name: 'Ali'})});
    await o.koy('profil', '', 'main', {ad: 'Veli', y: 7});
    const {son} = m.esitleme.anlik();
    depoDolu(k => k === PROFILLER);
    await bekle();
    await esitlensin(m);
    expect(m.profiller.getProfiles()[0]).toMatchObject({name: 'Ali'});
    expect(m.esitleme.anlik()).toMatchObject({calisiyor: false, son});
    expect(m.esitleme.hataMetni(m.esitleme.anlik().hata)).toContain('yer kalmadı');
    vi.restoreAllMocks();
    const n = await yenidenAc(c);
    expect(n.profiller.getProfiles()[0]).toMatchObject({name: 'Veli', maxAge: 7});
    expect(await o.al('profil', '', 'main')).toMatchObject({ad: 'Veli', y: 7});
  });

  it('geçmiş yazılamazken listeye yeniden eklenen kalır (veri-12)', async () => {
    const o = await Oteki.ac(adres);
    const {m} = await katilVeEsitle(o, {once: m => m.liste.addToList('later', film('X'))});
    await o.sil('oge', 'main', JSON.stringify(['later', 'movie|x']));
    await o.koy('gecmis', 'main', 'movie|g', {o: film('G') as never, s: [1, 2, 0, 3, null, null]});
    depoDolu(k => k === GECMIS);
    await esitlensin(m);
    expect(ogeler()).toEqual([]);
    m.liste.addToList('later', film('X'));
    await esitlensin(m);
    await esitlensin(m);
    expect(ogeler()).toEqual(['movie|x']);
    expect(m.esitleme.anlik().hata).toBeDefined();
    expect(await o.al('oge', 'main', JSON.stringify(['later', 'movie|x']))).toBeDefined();
  });

  it('sığmayan kayıt başarı diye gösterilmez, ötekiler gider (Astra 12)', async () => {
    const o = await Oteki.ac(adres);
    const {m} = await katilVeEsitle(o);
    const {son} = m.esitleme.anlik();
    await bekle();
    m.liste.addToList('later', film('Dev', {description: 'x'.repeat(140_000)}));
    izle(m, 'F', 100);
    await m.esitleme.esitle();
    expect(m.esitleme.anlik().son).toBe(son);
    expect(m.esitleme.hataMetni(m.esitleme.anlik().hata)).toContain('çok büyük');
    expect(ogeler()).toEqual(['movie|dev']);
    expect(await o.al('gecmis', 'main', 'movie|f')).toBeDefined();
  });
});

describe('profil kimliği değişirken (Astra 4, Neon 3)', () => {
  const dolu = async () => {
    const m = await new Cihaz(adres).ac();
    izle(m, 'F', 100);
    m.liste.addToList('later', film('X'));
    return m;
  };

  /** Veri kopyalandı, sıra yeni profil listesinde. */
  const listeYaziliyor = (k: string) => k === PROFILLER && !!localStorage.getItem(`${GECMIS}@yeni`);

  it('yer yetmezse her şey eski halinde kalır', async () => {
    const m = await dolu();
    const once: Record<string, string> = {...depodaki(), [PROFILLER]: JSON.stringify(m.profiller.getProfiles())};
    for (const dolan of [(k: string) => k.startsWith(`${LISTE}@`), listeYaziliyor]) {
      const bosalt = depoDolu(dolan);
      expect(m.profiller.splitMainProfile('TV', 'yeni')).toBe(false);
      bosalt();
      expect(depodaki()).toEqual(once);
      expect(m.profiller.getProfiles().map(p => p.id)).toEqual(['main']);
    }
  });

  it.each([['profil listesinden önce', false], ['kaynak silinirken', true]] as const)('%s ölürse açılışta toparlanır', async (_, bitti) => {
    const m = await dolu();
    const once: Record<string, string> = {...depodaki(), [PROFILLER]: JSON.stringify(m.profiller.getProfiles())};
    const [yaz, sil] = [localStorage.setItem.bind(localStorage), localStorage.removeItem.bind(localStorage)];
    let ol = false;
    vi.spyOn(localStorage, 'setItem').mockImplementation((k, v) => {
      if (!bitti && listeYaziliyor(k)) ol = true;
      if (!ol) yaz(k, v);
      if (bitti && listeYaziliyor(k)) ol = true;
    });
    vi.spyOn(localStorage, 'removeItem').mockImplementation(k => void (ol || sil(k)));
    m.profiller.splitMainProfile('TV', 'yeni');
    vi.restoreAllMocks();
    const c = new Cihaz(adres);
    c.oldur();
    const n = await c.ac();
    expect(localStorage.getItem('ozgurceizle.profiles.tasima')).toBeNull();
    if (bitti) {
      expect(n.profiller.getProfiles().map(p => p.id)).toEqual(['main', 'yeni']);
      expect([GECMIS, LISTE].map(k => localStorage.getItem(k))).toEqual([null, null]);
      expect([GECMIS, LISTE].map(k => localStorage.getItem(`${k}@yeni`))).toEqual([once[GECMIS], once[LISTE]]);
    } else expect(depodaki()).toEqual(once);
  });

  it("ayrı ekleme yer yokken beklenir, veri hesaba 'main' olarak karışmaz", async () => {
    const o = await Oteki.ac(adres);
    await o.koy('gecmis', 'main', 'movie|a', {o: film('A') as never, s: [1, 2, 0, 3, null, null]});
    const bosalt = {yap: () => undefined as void};
    const {c, m} = await katil(o, {ayri: true, once: m => {
      izle(m, 'F', 100);
      bosalt.yap = depoDolu(k => k.startsWith(`${GECMIS}@`));
    }});
    await esitlensin(m);
    expect(m.esitleme.hataMetni(m.esitleme.anlik().hata)).toContain('yer kalmadı');
    expect(gecmis(m)).toEqual([['F', 100]]);
    bosalt.yap();
    const n = await yenidenAc(c);
    expect(n.profiller.getProfiles()).toHaveLength(2);
    expect(Object.keys(oku(GECMIS))).toEqual(['movie|a']);
    expect(Object.keys(oku(`${GECMIS}@${n.profiller.getProfiles()[1]!.id}`))).toEqual(['movie|f']);
    expect(await o.al('gecmis', 'main', 'movie|f')).toBeUndefined();
  });
});

describe('profili bir cihaz silerken', () => {
  const ikisi = async () => {
    const o = await Oteki.ac(adres);
    await o.koy('profil', '', 'c1', COCUK);
    await o.koy('gecmis', 'c1', 'movie|f', {o: film('F') as never, s: [1, 2, 0, 3, null, null]});
    return {o, ...await katilVeEsitle(o)};
  };

  it('önce yapılan düzenleme silmeyi geri almaz, sonra yapılan profili kayıtlarıyla yaşatır', async () => {
    for (const sonra of [false, true]) {
      const {o, c, m} = await ikisi();
      c.ag = kopuk;
      const sil = async () => { await bekle(); await o.sil('profil', '', 'c1'); await o.sil('gecmis', 'c1', 'movie|f'); await bekle(); };
      if (sonra) await sil();
      m.profiller.updateProfile('c1', {name: 'Can'});
      await m.esitleme.esitle();
      if (!sonra) await sil();
      c.ag = () => undefined;
      await esitlensin(m);
      expect(m.profiller.getProfiles().map(p => p.name)).toEqual(sonra ? ['Ben', 'Can'] : ['Ben']);
      expect(!!await o.al('profil', '', 'c1')).toBe(sonra);
      expect(!!await o.al('gecmis', 'c1', 'movie|f')).toBe(sonra);
      expect(!!localStorage.getItem(`${GECMIS}@c1`)).toBe(sonra);
    }
  });

  it.each([false, true])('hesaptan ayrıyken silinen profil, yeniden bağlanınca cihazdan yok olmaz (ayrı: %s)', async ayri => {
    const {o, c, m} = await ikisi();
    await m.esitleme.kapat();
    await o.sil('profil', '', 'c1');
    c.oldur();
    const {m: n} = await katilVeEsitle(o, {c, ayri});
    const p = n.profiller.getProfiles().find(x => x.name === 'Çocuk')!;
    expect(p.id).not.toBe('c1');
    expect(Object.keys(oku(`${GECMIS}@${p.id}`))).toEqual(['movie|f']);
    expect(await o.al('profil', '', p.id)).toMatchObject({ad: 'Çocuk'});
  });

  it('aynı hesaba ayrı bağlanınca eski kimlikle de karışmaz', async () => {
    const {o, c, m} = await ikisi();
    await m.esitleme.kapat();
    c.oldur();
    const {m: n} = await katilVeEsitle(o, {c, ayri: true});
    expect(n.profiller.getProfiles().filter(p => p.id === 'c1')).toHaveLength(1);
    expect(n.profiller.getProfiles().map(p => p.name)).toContain('Çocuk 2');
  });
});

describe('açma, kapatma ve arka plan', () => {
  it("başarısız açılıştan sonra 'Tekrar dene' kendi kilidine takılmaz (yasam-3)", async () => {
    const tutan: string[] = [];
    const request = vi.fn((ad: string, ayar: {signal: AbortSignal}, is: () => Promise<void>) => {
      if (tutan.includes(ad)) return new Promise((_, hata) => ayar.signal.addEventListener('abort', () => hata(new Error('iptal'))));
      tutan.push(ad);
      return is();
    });
    const o = await Oteki.ac(adres);
    const {c} = await katilVeEsitle(o);
    c.oldur();
    Object.defineProperty(navigator, 'locks', {value: {request}, configurable: true});
    try {
      const m = await c.ac();
      const {hesapOku} = c.depo;
      c.depo.hesapOku = async () => { throw new Error('geçici'); };
      await m.esitleme.basla();
      expect(m.esitleme.anlik()).toMatchObject({durum: 'kapali', hata: expect.any(Error)});
      c.depo.hesapOku = hesapOku;
      await m.esitleme.basla();
      expect(m.esitleme.anlik()).toMatchObject({durum: 'acik', hata: undefined});
      expect(request).toHaveBeenCalledTimes(1);
      // İkinci pencere bekler, vazgeçtiği istek kuyrukta kalmaz; ilki kapanınca açılabilir.
      c.oldur();
      const ikinci = await c.ac();
      await ikinci.esitleme.basla();
      expect(ikinci.esitleme.anlik().durum).toBe('mesgul');
      expect(request.mock.calls[1]![1].signal.aborted).toBe(true);
      tutan.length = 0;
      await ikinci.esitleme.basla();
      expect(ikinci.esitleme.anlik().durum).toBe('acik');
    } finally {
      delete (navigator as any).locks;
    }
  });

  it('süren eşitleme, kapanan hesabın verisini yeni hesaba yazmaz ve onu bekletmez (yasam-5, Astra 3)', async () => {
    const o = await Oteki.ac(adres);
    const {c, m} = await katilVeEsitle(o, {once: m => izle(m, 'F', 100)});
    const eskiAd = c.depo.hesap!.kim.ad;
    let birak = () => undefined as void;
    c.ag = uc => (uc.startsWith('GET /v1/zincir') ? new Promise<void>(t => { birak = t; }) : undefined);
    void m.esitleme.esitle();
    await bekle(20);
    await m.esitleme.hesabiSil();
    expect([c.depo.satirlar.size, c.depo.konum, c.depo.hesap]).toEqual([0, undefined, undefined]);
    c.ag = () => undefined;
    await m.esitleme.hesapAc();
    birak();
    await olana(() => m.esitleme.anlik().son);
    expect(localStorage.getItem('ozgurceizle.esitleme')).toBe('1');
    expect(JSON.stringify([...c.depo.satirlar.values()])).not.toContain(eskiAd);
    expect(c.depo.hesap!.kim.ad).not.toBe(eskiAd);
  });

  it('yakalanmış ama gönderilmemiş değişiklik arka plana geçerken gönderilir (yasam-7)', async () => {
    const o = await Oteki.ac(adres);
    const {c, m} = await katilVeEsitle(o);
    m.kanal.toggleFavorite('trt');
    await olana(() => [...c.depo.satirlar.values()].some(s => s.tur === 'kanal'));
    expect(await o.al('kanal', 'main', 'trt')).toBeUndefined();
    const gizli = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    document.dispatchEvent(new Event('visibilitychange'));
    await olana(() => [...c.depo.satirlar.values()].every(s => !s.kirli));
    expect(await o.al('kanal', 'main', 'trt')).toBeDefined();
    // Eşitleme sürerken yapılıp arka plana geçilen değişiklik de gider.
    let birak = () => undefined as void;
    c.ag = uc => (uc.startsWith('GET /v1/kayitlar') ? new Promise<void>(t => { birak = t; }) : undefined);
    void m.esitleme.esitle();
    await bekle(20);
    m.kanal.toggleFavorite('atv');
    document.dispatchEvent(new Event('visibilitychange'));
    c.ag = () => undefined;
    birak();
    await vi.waitFor(async () => expect(await o.al('kanal', 'main', 'atv')).toBeDefined(), {timeout: 3000});
    gizli.mockRestore();
  }, 20_000);

  it('saati ileri cihaz geleceğe damga atmaz; farkı yeniden açılışta bilir (yasam-8)', async () => {
    const o = await Oteki.ac(adres);
    const {c, m} = await katilVeEsitle(o);
    const gercek = Date.now;
    vi.spyOn(Date, 'now').mockImplementation(() => gercek() + 365 * 86_400_000);
    await esitlensin(m);
    c.ag = kopuk;
    const n = await yenidenAc(c, m => m.profiller.updateProfile('main', {name: 'İleri'}));
    const damga = [...c.depo.satirlar.values()].find(s => s.tur === 'profil')!.durum.a['ad']![0];
    expect(damgaAni(damga)).toBeLessThan(gercek() + 5000);
    c.ag = () => undefined;
    await esitlensin(n);
    vi.mocked(Date.now).mockRestore();
    expect(await o.al('profil', '', 'main')).toMatchObject({ad: 'İleri'});
    await o.koy('profil', '', 'main', {ad: 'Sonraki'});
    await esitlensin(n);
    expect(n.profiller.getProfiles()[0]!.name).toBe('Sonraki');
  });
});

describe('vazgeçince hesaba bağlanılmaz (yasam-9, ekran-6, Astra 16)', () => {
  it('eşleştirmede onay beklerken', async () => {
    const o = await Oteki.ac(adres);
    const c = new Cihaz(adres);
    const m = await c.ac();
    izle(m, 'F', 100);
    await m.esitleme.basla();
    const iptal = new AbortController();
    const {bulut, katilim} = await m.esitleme.baglantiKodu(iptal.signal);
    const [onayE, onayY] = await Promise.all([koduGir(o.hesap, bulutOku(bulut)!, {ara: 20}), katilim()]);
    expect(onayE.sayi).toBe(onayY.sayi);
    let birak = () => undefined as void;
    c.ag = uc => (uc.startsWith('GET /v1/zincir') ? new Promise<void>(t => { birak = t; }) : undefined);
    const baglanma = onayY.onayla(false).catch(e => e);
    await bekle(20);
    iptal.abort();
    await onayE.onayla();
    c.ag = () => undefined;
    birak();
    expect(await baglanma).toBeInstanceOf(Error);
    expect([m.esitleme.anlik().durum, c.depo.hesap, localStorage.getItem('ozgurceizle.esitleme')]).toEqual(['kapali', undefined, null]);
    // Ardından açılan hesaba dokunulmaz.
    await m.esitleme.hesapAc();
    expect(c.depo.hesap).toBeDefined();
  }, 15_000);

  it.each(['POST /v1/kurtarma', 'GET /v1/zincir', 'POST /v1/zincir', 'hesapYaz'])('kurtarırken, %s sırasında', async an => {
    const o = await Oteki.ac(adres);
    const c = new Cihaz(adres);
    const m = await c.ac();
    await m.esitleme.basla();
    const iptal = new AbortController();
    c.ag = uc => { if (uc.startsWith(an)) iptal.abort(); };
    const {hesapYaz} = c.depo;
    if (an === 'hesapYaz') c.depo.hesapYaz = async k => { iptal.abort(); await hesapYaz(k); };
    await expect(m.esitleme.kurtar(o.kod, false, iptal.signal)).rejects.toThrow();
    expect([m.esitleme.anlik().durum, c.depo.hesap, localStorage.getItem('ozgurceizle.esitleme')]).toEqual(['kapali', undefined, null]);
    const once = m.esitleme.kurtar(o.kod, false, AbortSignal.abort());
    await expect(once).rejects.toThrow();
  });
});

describe('kurtarma kodu görülmeden kaybolmaz (ekran-4, ekran-8)', () => {
  it('uygulama kapansa da bekler, yazdım denince gider', async () => {
    const c = new Cihaz(adres);
    const m = await c.ac();
    await m.esitleme.basla();
    const kod = await m.esitleme.hesapAc();
    expect(m.esitleme.anlik().bekleyenKod).toBe(kod);
    const n = await yenidenAc(c);
    expect(n.esitleme.anlik().bekleyenKod).toBe(kod);
    expect(await n.esitleme.yeniKurtarmaKodu()).toBe(kod);
    await n.esitleme.koduYazdim();
    expect(n.esitleme.anlik().bekleyenKod).toBeUndefined();
    expect((await yenidenAc(c)).esitleme.anlik().bekleyenKod).toBeUndefined();
  });

  it('yenilemenin yanıtı kaybolursa geçerli kod sonraki eşitlemede gösterilir', async () => {
    const c = new Cihaz(adres);
    const m = await c.ac();
    await m.esitleme.basla();
    await m.esitleme.hesapAc();
    await m.esitleme.koduYazdim();
    await esitlensin(m);
    const {fetch: getir} = globalThis;
    vi.stubGlobal('fetch', async (url: string, ayar?: RequestInit) => {
      const yanit = await getir(url, ayar);
      if (ayar?.method === 'POST' && url.endsWith('/v1/zincir')) c.ag = kopuk;
      return c.ag === kopuk ? kopuk() : yanit;
    });
    await expect(m.esitleme.yeniKurtarmaKodu()).rejects.toThrow();
    c.ag = () => undefined;
    const n = await yenidenAc(c);
    const {bekleyenKod} = n.esitleme.anlik();
    expect(bekleyenKod).toBeDefined();
    const {m: yeni} = await katil({kod: bekleyenKod} as Oteki);
    expect(yeni.esitleme.anlik().durum).toBe('acik');
  });
});

describe('yenilemesi yarıda kalan kurtarma kodu (K1, Y1)', () => {
  /** Hesabı açık, kodu yazılmış uygulama. */
  const acikHesap = async () => {
    const c = new Cihaz(adres);
    const m = await c.ac();
    await m.esitleme.basla();
    await m.esitleme.hesapAc();
    await m.esitleme.koduYazdim();
    await esitlensin(m);
    return {c, m};
  };
  /** Yenileme isteği gider (ya da yolda kalır), ardından bağlantı kopar. Dönen işlev yolda kalanı ulaştırır. */
  const yarida = async (c: Cihaz, m: Uygulama, yolda: boolean) => {
    const {fetch: getir} = globalThis;
    let gec = async () => 0;
    vi.stubGlobal('fetch', async (url: string, ayar?: RequestInit) => {
      if (ayar?.method !== 'POST' || !url.endsWith('/v1/zincir')) return getir(url, ayar);
      vi.stubGlobal('fetch', getir);
      if (yolda) gec = async () => (await getir(url, ayar)).status;
      else expect((await getir(url, ayar)).status).toBe(201);
      c.ag = kopuk;
      return kopuk();
    });
    const hata = await m.esitleme.yeniKurtarmaKodu().catch(e => e);
    expect(m.esitleme.hataMetni(hata)).toContain('ulaşılamadı');
    return () => gec();
  };
  const kodGecerli = async (m: Uygulama) => {
    const {bekleyenKod} = m.esitleme.anlik();
    expect(bekleyenKod).toBeDefined();
    const {m: yeni} = await katil({kod: bekleyenKod} as Oteki);
    expect(yeni.esitleme.anlik().durum).toBe('acik');
  };

  it('istek eşitlemeden sonra ulaşsa da kod gösterilir', async () => {
    const {c, m} = await acikHesap();
    const ulas = await yarida(c, m, true);
    c.ag = () => undefined;
    await esitlensin(m);
    // Henüz geçerli olmayan kod gösterilmez ama unutulmaz.
    expect(m.esitleme.anlik()).toMatchObject({hata: undefined, bekleyenKod: undefined});
    expect(c.depo.hesap!.bekleyenKod).toBeDefined();
    expect(await ulas()).toBe(201);
    await esitlensin(m);
    await kodGecerli(m);
  });

  it('o sırada süren eşitleme kodu silmez', async () => {
    const {c, m} = await acikHesap();
    let birak = () => undefined as void;
    c.ag = uc => (uc.startsWith('GET /v1/kayitlar') ? new Promise<void>(t => { birak = t; }) : undefined);
    const suren = m.esitleme.esitle();
    await bekle(50);
    await yarida(c, m, false);
    c.ag = () => undefined;
    birak();
    await suren;
    expect(c.depo.hesap!.bekleyenKod).toBeDefined();
    await esitlensin(m);
    await kodGecerli(m);
  });

  it('belirsizken hesap kapatılırsa önce söylenir', async () => {
    const {c, m} = await acikHesap();
    await yarida(c, m, false);
    const hata = await m.esitleme.kapat().catch(e => e);
    expect(m.esitleme.hataMetni(hata)).toContain('kurtarma kodu');
    expect(m.esitleme.anlik().durum).toBe('acik');
    // Uyarıyı gören kullanıcı yine de kapatabilir.
    await m.esitleme.kapat();
    expect(m.esitleme.anlik().durum).toBe('kapali');
  });
});

describe('cihaz hesaba girdikten sonra vazgeçilirse (K2, K3, Y2)', () => {
  it('kurtarma denemeleri hesapta cihaz bırakmaz', async () => {
    const o = await Oteki.ac(adres);
    const c = new Cihaz(adres);
    const m = await c.ac();
    await m.esitleme.basla();
    for (let i = 0; i < 2; i++) {
      const iptal = new AbortController();
      c.ag = uc => { if (uc === 'POST /v1/zincir') iptal.abort(); };
      await expect(m.esitleme.kurtar(o.kod, false, iptal.signal)).rejects.toThrow('iptal');
    }
    await vi.waitFor(async () => expect(etkinCihazlar((await o.hesap.guncelle(), o.hesap.zincir))).toEqual([o.hesap.kim.ad]));
    expect(m.esitleme.anlik().durum).toBe('kapali');
  });

  it('eklenen cihaz geri çıkarılamadıysa, listeden çıkarılana dek söylenir', async () => {
    const o = await Oteki.ac(adres);
    const {c, m} = await katilVeEsitle(o);
    const {kodGoster} = await import('./esle');
    const y = await kodGoster(o.hesap.sunucu, {ara: 20});
    const iptal = new AbortController();
    const [onay] = await Promise.all([m.esitleme.cihazEkle(y.bulut, iptal.signal), y.katilim()]);
    const {fetch: getir} = globalThis;
    vi.stubGlobal('fetch', async (url: string, ayar?: RequestInit) => {
      const yanit = await getir(url, ayar);
      if (ayar?.method === 'POST' && url.endsWith('/v1/zincir')) {
        iptal.abort();
        c.ag = kopuk;
      }
      return yanit;
    });
    await expect(onay.onayla()).rejects.toThrow('iptal');
    vi.stubGlobal('fetch', getir);
    c.ag = () => undefined;
    await esitlensin(m);
    const {hata, cihazlar} = m.esitleme.anlik();
    expect(m.esitleme.hataMetni(hata)).toContain('Vazgeçtiğin cihaz');
    expect(cihazlar).toHaveLength(3);
    await m.esitleme.cihazCikar((hata as {ad: string}).ad);
    await esitlensin(m);
    expect(m.esitleme.anlik().hata).toBeUndefined();
  });
});

it("TV'de 'başka pencerede açık' satırı yeniden dener (Y3)", async () => {
  let dolu = true;
  const request = (_: string, ayar: {signal: AbortSignal}, is: () => Promise<void>) =>
    (dolu ? new Promise((_, hata) => ayar.signal.addEventListener('abort', () => hata(new Error('iptal')))) : is());
  Object.defineProperty(navigator, 'locks', {value: {request}, configurable: true});
  try {
    const m = await new Cihaz(adres).ac();
    const {loadAccount, account} = await import('../tvapp/data/account');
    await loadAccount();
    expect(account()!.durum).toBe('mesgul');
    dolu = false;
    await loadAccount();
    expect([account()!.durum, m.esitleme.anlik().durum]).toEqual(['kapali', 'kapali']);
  } finally {
    delete (navigator as any).locks;
  }
});

it('geriye giden ve dolan cihaz listesinin kendi açıklaması vardır', async () => {
  const {esitleme: {hataMetni}} = await new Cihaz(adres).ac();
  const metinler = await Promise.all([import('./zincir'), import('./ag')]).then(([z, a]) => [
    new z.ZincirHatasi('x', 'geri'), new z.ZincirHatasi('zincir dolu'), new z.ZincirHatasi('cihaz sınırı'), new z.ZincirHatasi('x'), new a.SunucuHatasi('ag'),
  ].map(hataMetni));
  expect(new Set(metinler).size).toBe(5);
  expect(metinler[0]).toContain('yeniden bağlan');
});

it('hesap açılırken vazgeçilirse cihaz hesapsız kalır, sunucudaki hesap silinir', async () => {
  const c = new Cihaz(adres);
  const m = await c.ac();
  await m.esitleme.basla();
  const iptal = new AbortController();
  const istekler: string[] = [];
  c.ag = uc => {
    istekler.push(uc);
    if (uc === 'POST /v1/hesap') iptal.abort();
  };
  await expect(m.esitleme.hesapAc(iptal.signal)).rejects.toThrow();
  await olana(() => istekler.includes('DELETE /v1/hesap'));
  expect(m.esitleme.anlik()).toMatchObject({durum: 'kapali', cihazlar: []});
  expect(m.esitleme.anlik().bekleyenKod).toBeUndefined();
  expect(localStorage.getItem('ozgurceizle.esitleme')).toBeNull();
  c.ag = () => undefined;
  expect(await m.esitleme.hesapAc()).toMatch(/^\w{4}(-\w{4}){6}$/);
});
