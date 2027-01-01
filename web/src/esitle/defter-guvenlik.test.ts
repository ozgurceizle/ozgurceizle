/** Defterin yarış, düşman sunucu, bozuk kayıt, saat ve kapanış halleri; gerçek sunucu 127.0.0.1'de çalışır. */
import {afterAll, beforeAll, describe, expect, it, vi} from 'vitest';
import {Sunucu} from './ag';
import {alanlar, damgala, duzYaz, enYeniDamga, ogeAnahtari, type Durum} from './birlesim';
import {Defter, type Konum, type Satir} from './defter';
import {CihazDeposu} from './depo';
import {Hesap, type HesapKaydi} from './hesap';
import {cihazUret} from './sifre';
import {Bellek, sunucuBaslat} from './testSunucu';

let adres = '';
let kapat: () => void;
beforeAll(async () => {
  ({adres, kapat} = await sunucuBaslat());
});
afterAll(() => kapat?.());

const YIL = 365 * 86_400_000;
type Gonder = () => Promise<any>;
/** `ag`, isteğin yanıtını (JSON) verir; `gonder` gerçek sunucuya iletir. */
const sunucu = (ag: (uc: string, gonder: Gonder, istek: any) => Promise<any> = (_, gonder) => gonder()) => new Sunucu(adres, async (url, ayar) => {
  let durum = 200;
  const yanit = await ag(`${ayar?.method} ${String(url).slice(adres.length)}`, async () => {
    const y = await fetch(url, {method: ayar?.method, headers: ayar?.headers, body: ayar?.body});
    durum = y.status;
    return y.json();
  }, ayar?.body ? JSON.parse(String(ayar.body)) : null);
  return new Response(JSON.stringify(yanit), {status: durum});
});
const defterAc = (h: Hesap, depo = new Bellek()) => Defter.ac(depo, h.kim.ad, h.sunucu.saat);
const yenidenAc = (h: Hesap, s = sunucu()) => Hesap.ac(s, h.kayit());
async function cihazEkle(hesap: Hesap, s = sunucu()) {
  const kim = await cihazUret();
  await hesap.ekle(kim);
  return Hesap.baglan(s, kim, hesap.no);
}
const yeniDonem = (h: Hesap) => {
  h.koduUnut();
  return h.kurtarmayiYenile(async () => undefined);
};
const deger = (d: Defter, anahtar: string, alan: string, tur = 'gecmis') => {
  const durum = d.al(tur, 'main', anahtar);
  return durum && alanlar(durum).get(alan);
};
const ani = (d: Defter, tur: string, anahtar: string) => parseInt(enYeniDamga(d.al(tur, 'main', anahtar)!)!.slice(0, 9), 36);

/** Hesabın anahtarlarıyla, biçimi istenen kaydı yazar: hatalı ya da kötü niyetli eşlenmiş cihaz. */
async function hamYaz(h: Hesap, [t, p, k]: [unknown, unknown, unknown], s: unknown, surum = 1) {
  const kasa = await h.anahtarlik();
  const id = await kasa.kayitId(String(t), String(p), String(k));
  const kapali = await kasa.kapat(h.kim, id, surum, h.zincir.donem, JSON.stringify({t, p, k, s}));
  const {sonuc} = await h.istek<{sonuc: {sira?: number}[]}>('POST', '/v1/kayitlar', {kayitlar: [kapali]});
  expect(sonuc[0]!.sira).toBeGreaterThan(0);
}

describe('zincir eşitleme sürerken değişirse (protokol-3, yasam-1)', () => {
  const haller: [string, (b: Hesap, c: Hesap) => Promise<Hesap>][] = [
    ['yeni cihaz', b => cihazEkle(b)],
    ['yeni dönem', async b => (await yeniDonem(b), b)],
    ['cihaz çıkarma', async (b, c) => (await b.cikar(c.kim.ad), b)],
  ];
  it.each(haller)('%s: kayıt atlanmaz', async (_, degistir) => {
    const {hesap: b} = await Hesap.olustur(sunucu());
    const c = await cihazEkle(b);
    let araya = true;
    const a = await cihazEkle(b, sunucu(async (uc, gonder) => {
      if (araya && uc.startsWith('GET /v1/kayitlar')) {
        araya = false;
        const yazan = await degistir(b, c);
        const d = await defterAc(yazan);
        d.koy('gecmis', 'main', 'film', {k: 1});
        await d.esitle(yazan);
      }
      return gonder();
    }));
    const da = await defterAc(a);
    await da.esitle(a);
    expect(deger(da, 'film', 'k')).toBe(1);
  });

  it('çakışmada gelen kayıt da yeni cihazı tanıtır', async () => {
    const {hesap: b} = await Hesap.olustur(sunucu());
    let araya = true;
    const a = await cihazEkle(b, sunucu(async (uc, gonder) => {
      if (araya && uc === 'POST /v1/kayitlar') {
        araya = false;
        const yeni = await cihazEkle(b);
        const d = await defterAc(yeni);
        d.koy('gecmis', 'main', 'film', {x: 1});
        await d.esitle(yeni);
      }
      return gonder();
    }));
    const da = await defterAc(a);
    da.koy('gecmis', 'main', 'film', {y: 2});
    await da.esitle(a);
    expect([deger(da, 'film', 'x'), deger(da, 'film', 'y')]).toEqual([1, 2]);
    expect(da.satirlar()).toMatchObject([{kirli: false, surum: 2}]);
  });

  it('hiç bilinmeyen yazan döngüye sokmaz, zincir sayfa başına bir kez tazelenir', async () => {
    const {hesap: b} = await Hesap.olustur(sunucu());
    const db = await defterAc(b);
    db.koy('gecmis', 'main', 'film', {k: 1});
    await db.esitle(b);
    const ucler: string[] = [];
    const a = await cihazEkle(b, sunucu(async (uc, gonder) => {
      ucler.push(uc);
      const yanit = await gonder();
      return uc.startsWith('GET /v1/kayitlar') ? {...yanit, kayitlar: yanit.kayitlar.map((k: any) => ({...k, cihaz: 'A'.repeat(22)}))} : yanit;
    }));
    ucler.length = 0;
    const da = await defterAc(a);
    await da.esitle(a);
    expect(da.satirlar()).toEqual([]);
    expect(ucler.filter(uc => uc.startsWith('GET /v1/zincir'))).toHaveLength(2);
  });

  it('kendini çıkaranın seçtiği anahtarla kayıt yazılmaz', async () => {
    const {hesap: a} = await Hesap.olustur(sunucu());
    const c = await cihazEkle(a);
    await c.cikar(c.kim.ad);
    const da = await defterAc(a);
    await da.esitle(a);
    // Gönderilecek kayıt yokken zincir büyümez.
    expect(a.zincir.donem).toBe(2);
    da.koy('gecmis', 'main', 'film', {k: 1});
    await da.esitle(a);
    const {kayitlar} = await a.istek<{kayitlar: {donem: number}[]}>('GET', '/v1/kayitlar?sonra=0&adet=10');
    expect([a.zincir.donem, kayitlar.map(k => k.donem)]).toEqual([3, [3]]);
  });
});

describe('uydurma çakışma (Neon 5)', () => {
  it('doğrulanmadan yerel sürüm değişmez', async () => {
    const {hesap: a} = await Hesap.olustur(sunucu());
    const depo = new Bellek();
    const ilk = await defterAc(a, depo);
    ilk.koy('gecmis', 'main', 'film', {k: 1});
    ilk.koy('gecmis', 'main', 'baska', {k: 1});
    ilk.koy('gecmis', 'main', 'baska2', {k: 1});
    await ilk.esitle(a);
    ilk.koy('gecmis', 'main', 'baska', {k: 2});
    await ilk.esitle(a);
    const {kayitlar} = await a.istek<{kayitlar: any[]}>('GET', '/v1/kayitlar?sonra=0&adet=10');
    const baska = kayitlar.find(k => k.surum === 2);
    for (const sahte of [
      (id: string) => ({id, surum: Number.MAX_SAFE_INTEGER, donem: 1, cihaz: 'x', kutu: '', imza: '', sira: 0}),
      (id: string) => ({...baska, id}), () => baska,
    ]) {
      const h = yenidenAc(a, sunucu(async (uc, gonder, istek) => (uc === 'POST /v1/kayitlar'
        ? {sonuc: istek.kayitlar.map(({id}: any) => ({id, cakisma: sahte(id)})), bas: 4} : gonder())));
      const d = await defterAc(h, depo);
      d.koy('gecmis', 'main', 'film', {k: Math.random()});
      // Gönderilemeyen değişiklik başarı sayılmaz.
      await expect(d.esitle(h)).rejects.toMatchObject({kod: 'yanit'});
      expect(d.satirlar().find(s => s.anahtar === 'film')).toMatchObject({surum: 1, kirli: true});
    }
    const d = await defterAc(a, depo);
    await d.esitle(a);
    expect(d.satirlar().every(s => !s.kirli)).toBe(true);
  });

  it('yanıtta bulunmayan kayıt gönderilmiş sayılmaz', async () => {
    const {hesap: a} = await Hesap.olustur(sunucu());
    const h = yenidenAc(a, sunucu(async (uc, gonder) => (uc === 'POST /v1/kayitlar' ? {sonuc: [], bas: 0} : gonder())));
    const d = await defterAc(h);
    d.koy('gecmis', 'main', 'film', {k: 1});
    await expect(d.esitle(h)).rejects.toMatchObject({kod: 'yanit'});
    expect(d.satirlar()).toMatchObject([{kirli: true}]);
  });

  it('sahici ama biçimi bozuk ya da eski dönemden kayıt, doğrusunun yazılmasını engellemez', async () => {
    const {hesap: a} = await Hesap.olustur(sunucu());
    await hamYaz(a, ['gecmis', 'main', 'film'], {a: 5});
    const depo = new Bellek();
    const d = await defterAc(a, depo);
    d.koy('gecmis', 'main', 'film', {k: 1});
    await d.esitle(a);
    expect(d.satirlar()).toMatchObject([{surum: 2, kirli: false}]);
    // Sunucu yedekten döndü: okunmuş dönemden eski kayıt alınmaz ama üstüne yazılabilir.
    await yeniDonem(a);
    await d.esitle(a);
    depo.konum = {...depo.konum!, enSira: 1000};
    const geri = await defterAc(a, depo);
    await geri.esitle(a);
    expect(geri.satirlar()).toMatchObject([{surum: 3, kirli: false}]);
  });
});

describe('bozuk kayıt (ekran-9, Astra 13, 14)', () => {
  const an = damgala(1e12, 0, 'A'.repeat(22));
  const a = (alan: string, x: unknown) => ({a: {[alan]: [an, x]}});

  it('biçimi tutmayan kayıt deftere girmez, ötekiler girer', async () => {
    const {hesap} = await Hesap.olustur(sunucu());
    const kotu: [[unknown, unknown, unknown], unknown][] = [
      ...['bozuk', 'null', '123', '["a"]', '["a",1]', '["a","b","c"]', '{"0":"a"}'].map((k): [[string, string, string], unknown] => [['oge', 'main', k], a('t', 1)]),
      [['profil', '', 'bos'], {a: {}}], [['profil', '', 'adsiz'], a('y', null)], [['profil', '', 'adsiz2'], a('ad', null)],
      [['profil', '', 'a b'], a('ad', 'x')], [['profil', '', 'x'.repeat(41)], a('ad', 'x')], [['profil', 'main', 'p1'], a('ad', 'x')],
      [['profil', '', 'p2'], a('y', '7')], [['profil', '', 'p3'], a('r', 'thumbs')],
      [['gecmis', 'a b', 'film'], a('k', 1)], [['gecmis', '', 'film'], a('k', 1)], [['gecmis', 'main', ''], a('k', 1)],
      [['gecmis', 'main', 'f1'], a('s', [1, 2])], [['gecmis', 'main', 'f2'], a('o', 'x')], [['gecmis', 'main', 'f3'], a('b:s1e1', 5)],
      [['liste', 'main', 'l'], a('ad', 5)], [['kanal', 'main', 'k'], a('s', 'x')], [['takip', 'main', 't'], a('g', null)],
    ];
    for (const [kim, durum] of kotu) await hamYaz(hesap, kim, durum);
    const iyi: [[string, string, string], unknown][] = [
      [['oge', 'main', '["a","b"]'], a('t', 1)], [['profil', '', 'p4'], {a: {ad: [an, 'x'], y: [an, null]}}], [['profil', '', 'p5'], {d: an, a: {}}],
      [['yeni-tur', 'main', 'x'], a('z', 1)], [['gecmis', 'main', 'f4'], a('b:s1e1', [1, 2, 0, 3])],
    ];
    for (const [kim, durum] of iyi) await hamYaz(hesap, kim, durum);
    const d = await defterAc(hesap);
    await d.esitle(hesap);
    expect(d.satirlar().map(s => s.anahtar).sort()).toEqual(['["a","b"]', 'f4', 'p4', 'p5', 'x']);
  });

  it('yerelde de bozuk kayıt ya da alan deftere girmez', async () => {
    const d = await Defter.ac(new Bellek(), 'A'.repeat(22), Date.now);
    d.koy('gecmis', 'satır\nsonu', 'film', {k: 1});
    d.koy('oge', 'main', 'bozuk', {t: 1});
    d.koy('profil', '', 'p1', {ad: 'Can', t: undefined as never});
    expect(d.satirlar().map(s => [s.anahtar, Object.keys(s.durum.a)])).toEqual([['p1', ['ad']]]);
  });

  it('öge anahtarı iki metindir', () => {
    expect(ogeAnahtari('["l","k"]')).toEqual(['l', 'k']);
    for (const k of ['', 'bozuk', 'null', '["l"]', '["l",null]', '["l","k","x"]']) expect(ogeAnahtari(k)).toBeNull();
  });
});

describe('silme', () => {
  const ac = () => Defter.ac(new Bellek(), 'A'.repeat(22), Date.now);

  it('silme anı, sonradan yapılan değişikliği ezmez; öncekini geçer (veri-5)', async () => {
    vi.useFakeTimers({now: 1.8e12});
    try {
      const d = await ac();
      // Saati ileri başka cihazın damgası görülmüş: yerel damgalar duvar saatinin önünde.
      d.saat.gor(damgala(1.8e12 + 9e6, 0, 'B'.repeat(22)));
      d.koy('gecmis', 'main', 'once', {k: 1});
      d.koy('gecmis', 'main', 'sonra', {eski: 1});
      vi.advanceTimersByTime(1000);
      const an = Date.now();
      vi.advanceTimersByTime(100_000);
      d.koy('gecmis', 'main', 'sonra', {k: 4000});
      d.koy('gecmis', 'main', 'tarihli', {k: 4000}, Date.now() - 50_000);
      for (const k of ['once', 'sonra', 'tarihli']) d.sil('gecmis', 'main', k, an);
      expect([deger(d, 'once', 'k'), deger(d, 'sonra', 'k'), deger(d, 'tarihli', 'k')]).toEqual([undefined, 4000, 4000]);
      // Sonradan eklenen silmeyi geçer.
      d.koy('gecmis', 'main', 'once', {k: 2});
      expect(deger(d, 'once', 'k')).toBe(2);
      // Gelecekteki an şimdiye çekilir.
      d.sil('gecmis', 'main', 'bilinmeyen', 9e13);
      expect(ani(d, 'gecmis', 'bilinmeyen')).toBe(Date.now());
    } finally {
      vi.useRealTimers();
    }
  });

  it('silinirken başka cihazda değişen kayıt eksik kalmaz (veri-13)', async () => {
    const {hesap: a} = await Hesap.olustur(sunucu());
    const [b, c] = [await cihazEkle(a), await cihazEkle(a)];
    const [da, db, dc] = [await defterAc(a), await defterAc(b), await defterAc(c)];
    const o = {title: 'F'};
    da.koy('gecmis', 'main', 'film', {o, s: [1, 2, 0, 3]});
    await da.esitle(a);
    await db.esitle(b);
    await dc.esitle(c);
    await new Promise(t => setTimeout(t, 5));
    da.sil('gecmis', 'main', 'film');
    await da.esitle(a);
    await new Promise(t => setTimeout(t, 5));
    db.koy('gecmis', 'main', 'film', {s: [500, 900, 0, 4]});
    for (const [d, h] of [[db, b], [dc, c], [da, a]] as const) await d.esitle(h);
    for (const d of [da, db, dc]) expect([deger(d, 'film', 'o'), deger(d, 'film', 's')]).toEqual([o, [500, 900, 0, 4]]);
  });
});

describe('ileri kalmış cihaz saati (yasam-8)', () => {
  it('sunucu saati öğrenilmeden atılan damga geleceğe gönderilmez, sıra bozulmaz', async () => {
    for (const ileri of [YIL, 120_000]) {
      const {hesap: a} = await Hesap.olustur(sunucu());
      const b = await cihazEkle(a);
      const gercek = Date.now;
      Date.now = () => gercek() + ileri;
      const h = yenidenAc(a);
      const d = await defterAc(h);
      try {
        d.koy('gecmis', 'main', 'film', {k: 1, x: 1});
        d.koy('gecmis', 'main', 'film', {k: 2});
        d.koy('gecmis', 'main', 'silinen', {k: 1});
        d.sil('gecmis', 'main', 'silinen', Date.now());
        d.sil('gecmis', 'main', 'dirilen');
        d.koy('gecmis', 'main', 'dirilen', {k: 3});
        await d.esitle(h);
        d.koy('gecmis', 'main', 'sonraki', {k: 1});
        d.sil('gecmis', 'main', 'film2', Date.now());
      } finally {
        Date.now = gercek;
      }
      for (const s of d.satirlar()) expect(ani(d, s.tur, s.anahtar)).toBeLessThanOrEqual(gercek());
      expect(ani(d, 'gecmis', 'film')).toBeGreaterThan(gercek() - 30_000);
      const db = await defterAc(b);
      await db.esitle(b);
      expect([deger(db, 'film', 'k'), deger(db, 'film', 'x'), deger(db, 'silinen', 'k'), deger(db, 'dirilen', 'k')]).toEqual([2, 1, undefined, 3]);
      // Saati doğru cihazın sonraki değişikliği kazanır.
      await new Promise(t => setTimeout(t, 5));
      const e = await defterAc(b);
      e.koy('gecmis', 'main', 'film', {k: 9});
      await e.esitle(b);
      await d.esitle(a);
      expect(deger(d, 'film', 'k')).toBe(9);
    }
  });

  it('sunucuyla alınıp verilmiş damganın altına inilmez', async () => {
    const {hesap: a} = await Hesap.olustur(sunucu());
    const ileride = damgala(Date.now() + 9e6, 5, 'B'.repeat(22));
    await hamYaz(a, ['gecmis', 'main', 'film'], {a: {k: [ileride, 1]}});
    const depo = new Bellek();
    const d = await defterAc(a, depo);
    await d.esitle(a);
    const e = await defterAc(a, depo);
    e.koy('gecmis', 'main', 'film', {k: 2});
    await e.esitle(a);
    expect([deger(e, 'film', 'k'), e.satirlar()[0]!.kirli]).toEqual([2, false]);
    expect(e.al('gecmis', 'main', 'film')!.a['k']![0] > ileride).toBe(true);
  });
});

it('sığmayan satırlar sayılır (Astra 12)', async () => {
  const {hesap: a} = await Hesap.olustur(sunucu());
  const d = await defterAc(a);
  d.koy('gecmis', 'main', 'dev', {k: 'x'.repeat(140_000)});
  d.koy('gecmis', 'main', 'film', {k: 1});
  await d.esitle(a);
  expect(d.sigmayan).toBe(1);
  d.koy('gecmis', 'main', 'dev', {k: 'küçüldü'});
  await d.esitle(a);
  expect([d.sigmayan, d.satirlar().some(s => s.kirli)]).toEqual([0, false]);
});

it('yazılamayan defter kaydedildi denmez, sonra eksiksiz yazılır (yasam-4)', async () => {
  const {hesap: a} = await Hesap.olustur(sunucu());
  const b = await cihazEkle(a);
  const db = await defterAc(b);
  db.koy('liste', 'main', 'l', {ad: 'Ali'});
  await db.esitle(b);
  const depo = new Bellek();
  const yaz = depo.yaz.bind(depo);
  depo.yaz = () => Promise.reject(new Error('kota'));
  const d = await defterAc(a, depo);
  await expect(d.esitle(a)).rejects.toThrow('kota');
  await expect(d.kaydet()).rejects.toThrow('kota');
  depo.yaz = yaz;
  await d.kaydet();
  expect(deger(await defterAc(a, depo), 'l', 'ad', 'liste')).toBe('Ali');
});

describe('kapanış (yasam-5, Astra 3, Neon 11)', () => {
  it('bekleyen istek kapanmayı tutmaz, kapandıktan sonra ne istek ne yazım olur', async () => {
    const {hesap: a} = await Hesap.olustur(sunucu());
    let birak = () => undefined as void;
    let istek = 0;
    for (const takilan of ['GET /v1/zincir', 'GET /v1/kayitlar', 'POST /v1/kayitlar']) {
      let geldi = () => undefined as void;
      const takildi = new Promise<void>(t => { geldi = t; });
      const h = yenidenAc(a, sunucu(async (uc, gonder) => {
        istek++;
        if (uc.startsWith(takilan)) {
          geldi();
          await new Promise<void>(t => { birak = t; });
        }
        return gonder();
      }));
      const depo = new Bellek();
      const d = await defterAc(h, depo);
      d.koy('gecmis', 'main', `film ${takilan}`, {k: 1});
      const sonuc = d.esitle(h).then(() => 'bitti', () => 'durdu');
      await takildi;
      await d.kapat();
      expect(await sonuc).toBe('durdu');
      depo.satirlar.clear();
      depo.konum = undefined;
      istek = 0;
      birak();
      d.koy('gecmis', 'main', 'geç', {k: 1});
      await d.kaydet();
      await expect(d.esitle(h)).rejects.toThrow();
      await new Promise(t => setTimeout(t, 100));
      expect([depo.satirlar.size, depo.konum, istek]).toEqual([0, undefined, 0]);
    }
  });

  it('başlamış yazım beklenir, sıradaki yapılmaz', async () => {
    const depo = new Bellek();
    let yazilan = 0;
    depo.yaz = async () => {
      await new Promise(t => setTimeout(t, 30));
      yazilan++;
    };
    const d = await Defter.ac(depo, 'A'.repeat(22), Date.now);
    d.koy('gecmis', 'main', 'film', {k: 1});
    void d.kaydet();
    void d.kaydet();
    await new Promise(t => setTimeout(t, 5));
    await d.kapat();
    expect(yazilan).toBe(1);
    await new Promise(t => setTimeout(t, 60));
    expect(yazilan).toBe(1);
  });

  it('cihaz deposu başka hesabın defterini yazmaz', async () => {
    vi.stubGlobal('indexedDB', sahteIdb());
    try {
      const depo = await CihazDeposu.ac();
      const kayit = (ad: string) => ({kim: {ad}}) as HesapKaydi;
      await depo.hesapYaz(kayit('eski'));
      const satir = {tur: 'gecmis', profil: 'main', anahtar: 'film', durum: {a: {}}, surum: 0, kirli: true, an: 0} as Satir;
      const konum: Konum = {imlec: 1, enSira: 1, donem: 9, damga: 0};
      await depo.yaz([satir], konum, 'eski');
      expect(await depo.oku()).toEqual({satirlar: [satir], konum});
      await depo.temizle();
      await expect(depo.yaz([satir], konum, 'eski')).rejects.toThrow();
      await depo.hesapYaz(kayit('yeni'));
      await expect(depo.yaz([satir], konum, 'eski')).rejects.toThrow();
      expect(await depo.oku()).toEqual({satirlar: [], konum: undefined});
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

/** CihazDeposu'nun kullandığı kadar IndexedDB: istekler sırayla biter, yarıda kesilen işlem geri alınır. */
function sahteIdb() {
  const depolar = new Map<string, Map<string, unknown>>();
  const db = {
    createObjectStore: (ad: string) => depolar.set(ad, new Map()),
    transaction() {
      const kopya = new Map([...depolar].map(([ad, d]) => [ad, new Map(d)]));
      const isler: (() => void)[] = [];
      let kesildi = false;
      const islem: any = {error: null, abort: () => { kesildi = true; }};
      const iste = (is: () => unknown) => {
        const istek: any = {};
        isler.push(() => { istek.result = is(); istek.onsuccess?.(); });
        return istek;
      };
      islem.objectStore = (ad: string) => {
        const d = kopya.get(ad)!;
        return {
          transaction: islem,
          get: (k: string) => iste(() => structuredClone(d.get(k))), getAll: () => iste(() => structuredClone([...d.values()])),
          put: (v: unknown, k: string) => iste(() => d.set(k, structuredClone(v))), clear: () => iste(() => d.clear()),
        };
      };
      setTimeout(() => {
        while (isler.length && !kesildi) isler.shift()!();
        if (kesildi) return islem.onabort?.();
        kopya.forEach((d, ad) => depolar.set(ad, d));
        islem.oncomplete?.();
      });
      return islem;
    },
  };
  return {open() {
    const istek: any = {result: db};
    setTimeout(() => { istek.onupgradeneeded(); istek.onsuccess(); });
    return istek;
  }};
}

it('rastgele işlem, silme anı ve ileri saatle de bütün cihazlar aynı yere varır', async () => {
  let tohum = 9;
  const r = (n: number) => (tohum = (tohum * 1103515245 + 12345) & 0x7fffffff) % n;
  const {hesap} = await Hesap.olustur(sunucu());
  const acik = await Promise.all([hesap, await cihazEkle(hesap), await cihazEkle(hesap)].map(async h => ({h, depo: new Bellek(), d: undefined as never as Defter})));
  const gercek = Date.now;
  for (const c of acik) c.d = await defterAc(c.h, c.depo);
  try {
    for (let i = 0; i < 120; i++) {
      const c = acik[r(3)]!;
      // Üçüncü cihazın saati bir ileri bir doğru.
      Date.now = c === acik[2] && i % 20 < 12 ? () => gercek() + YIL : gercek;
      const ad = `film-${r(8)}`;
      if (r(5) === 0) c.d.sil('gecmis', 'main', ad, r(2) ? Date.now() - r(50) : undefined);
      else c.d.koy('gecmis', 'main', ad, {[`b:${r(4)}`]: [r(1000), 1, 0, 1], s: [r(100), 1, 0, 1]});
      if (r(4) === 0) await c.d.esitle(c.h);
      if (r(8) === 0) {
        await c.d.kaydet();
        c.h = yenidenAc(c.h);
        c.d = await defterAc(c.h, c.depo);
      }
    }
  } finally {
    Date.now = gercek;
  }
  for (let i = 0; i < 2; i++) for (const c of acik) await c.d.esitle(c.h);
  const govde = (d: Defter) => duzYaz(d.satirlar().map((s): [string, Durum] => [s.anahtar, s.durum]).sort((x, y) => (x[0] < y[0] ? -1 : 1)));
  expect(govde(acik[1]!.d)).toBe(govde(acik[0]!.d));
  expect(govde(acik[2]!.d)).toBe(govde(acik[0]!.d));
  for (const c of acik) for (const s of c.d.satirlar()) expect(ani(c.d, s.tur, s.anahtar)).toBeLessThanOrEqual(Date.now());
}, 60_000);
