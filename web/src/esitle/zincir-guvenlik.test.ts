/** Cihaz zinciri ve anahtarların yarış, kopma ve iptal halleri; gerçek sunucu 127.0.0.1'de çalışır. */
import {afterAll, beforeAll, describe, expect, it, vi} from 'vitest';
import {Sunucu} from './ag';
import {bulutOku, koduGir, kodGoster} from './esle';
import {Hesap, type HesapKaydi} from './hesap';
import {b64, rastgele} from './kod';
import {cihazUret, sar} from './sifre';
import {sunucuBaslat} from './testSunucu';
import {etkinCihazlar, girisIsle, girisYaz} from './zincir';

let adres = '';
let kapat: () => void;
beforeAll(async () => {
  ({adres, kapat} = await sunucuBaslat());
});
afterAll(() => kapat?.());

/** Aradaki ağ: isteği geciktirir, yanıtını düşürür ya da değiştirir. */
type Ag = (uc: string, gonder: () => Promise<Response>) => Promise<Response>;
const sunucu = (ag: Ag = (_, gonder) => gonder()) => new Sunucu(adres, (url, ayar) =>
  ag(`${ayar?.method} ${String(url).slice(adres.length)}`, () => fetch(url, {method: ayar?.method, headers: ayar?.headers, body: ayar?.body})));
const json = (veri: unknown) => new Response(JSON.stringify(veri));
const kopuk = () => Promise.reject(new TypeError('ağ yok'));
const bekle = (ms: number) => new Promise(tamam => setTimeout(tamam, ms));
const bosver = async () => undefined;

async function cihazEkle(hesap: Hesap, s = sunucu()) {
  const kim = await cihazUret();
  await hesap.ekle(kim);
  return Hesap.baglan(s, kim, hesap.no);
}
async function kur(adet: number) {
  const {hesap, kod} = await Hesap.olustur(sunucu());
  hesap.koduUnut();
  const digerleri: Hesap[] = [];
  for (let i = 1; i < adet; i++) digerleri.push(await cihazEkle(hesap));
  await Promise.all(digerleri.map(h => h.guncelle()));
  return {cihazlar: [hesap, ...digerleri], kod};
}
/** İlk zincir girişi yolda kalır: istemci bağlantı koptu sanır, istek `ulas` denince sunucuya varır. */
function geciken() {
  let gec: (() => Promise<Response>) | undefined;
  return {
    ulas: async () => (await gec!()).status,
    ag: (async (uc, gonder) => {
      if (uc !== 'POST /v1/zincir' || gec) return gonder();
      gec = gonder;
      return kopuk();
    }) as Ag,
  };
}
const etkinler = async (h: Hesap) => (await h.guncelle(), etkinCihazlar(h.zincir));
/** Uygulama kapanıp açılmış gibi: anahtarlık yeniden sunucudan açılır. */
const yenidenAc = (h: Hesap, s = sunucu()) => Hesap.ac(s, h.kayit());
async function saglam(...hesaplar: Hesap[]) {
  const anahtarlar = await Promise.all(hesaplar.map(async h => {
    const yeni = yenidenAc(h);
    await yeni.guncelle();
    return b64((await yeni.anahtarlik()).icerik(yeni.zincir.donem));
  }));
  expect(new Set(anahtarlar).size).toBe(1);
}

describe('bayat zincirle işlem', () => {
  it('dönem açan işlemler hesabın anahtarlarını bozmaz', async () => {
    const isler: ((a: Hesap, d: Hesap) => Promise<unknown>)[] = [
      (a, d) => a.cikar(d.kim.ad), a => a.cikar(a.kim.ad), a => a.kurtarmayiYenile(bosver),
    ];
    for (const is of isler) {
      const {cihazlar: [a, b, c, d], kod} = await kur(4);
      await b!.cikar(c!.kim.ad);
      const bayat = yenidenAc(a!);
      const yeniKod = await is(bayat, d!);
      expect(bayat.zincir.donem).toBe(3);
      await saglam(b!);
      await saglam((await Hesap.kurtar(sunucu(), typeof yeniKod === 'string' ? yeniKod : kod))!);
    }
  });

  it('eklenen cihaz güncel dönemin anahtarını alır', async () => {
    const {cihazlar: [a, b, c]} = await kur(3);
    await b!.cikar(c!.kim.ad);
    await saglam(await cihazEkle(yenidenAc(a!)), b!);
  });

  it('sarması açılmayan cihaz bağlandı sayılmaz', async () => {
    const {cihazlar: [a]} = await kur(1);
    const kim = await cihazUret();
    await a!.ekle(kim);
    const kotu = sunucu(async (uc, gonder) => {
      const yanit = await gonder();
      return uc === 'GET /v1/anahtar' ? json({...await yanit.json(), sarma: await sar(rastgele(32), 1, kim.ad, kim.degisim)}) : yanit;
    });
    await expect(Hesap.baglan(kotu, kim, a!.no)).rejects.toThrow();
  });

  it('başka cihazın zaten çıkardığı cihaz hata sayılmaz', async () => {
    const {cihazlar: [a, b, c]} = await kur(3);
    await b!.cikar(c!.kim.ad);
    await a!.cikar(c!.kim.ad);
    expect([a!.zincir.sira, a!.zincir.donem]).toEqual([b!.zincir.sira, 2]);
  });
});

describe('eşzamanlı işlem ve kopma', () => {
  it('geciken zincir yanıtı sahte uyarı vermez, zinciri geri götürmez', async () => {
    const {cihazlar: [ilk]} = await kur(2);
    let gecik = true;
    const a = yenidenAc(ilk!, sunucu(async (uc, gonder) => {
      const yanit = await gonder();
      if (uc.startsWith('GET /v1/zincir') && gecik) {
        gecik = false;
        await bekle(300);
      }
      return yanit;
    }));
    await a.anahtarlik();
    const guncelleme = a.guncelle();
    await bekle(50);
    await a.ekle(await cihazUret());
    const {sira} = a.zincir;
    await guncelleme;
    expect(a.zincir.sira).toBe(sira);
  });

  it('aynı anda okuma, ekleme ve çıkarma birbirini bozmaz', async () => {
    const {cihazlar: [a, b, c]} = await kur(3);
    const ac = yenidenAc(a!);
    await Promise.all([
      ac.guncelle(), ac.anahtarlik(), ac.ekle(await cihazUret()), ac.cikar(c!.kim.ad), b!.ekle(await cihazUret()),
      ac.guncelle(), ac.anahtarlik(), ac.ekle(await cihazUret()),
    ]);
    await ac.guncelle();
    expect(etkinCihazlar(ac.zincir)).toHaveLength(5);
    await saglam(ac, b!);
  });

  it('yazılıp yanıtı kaybolan giriş, arkasına başka giriş gelse de bulunur', async () => {
    for (const is of ['ekle', 'kurtarma']) {
      const {cihazlar: [ilk, b]} = await kur(2);
      let dus = true;
      const a = yenidenAc(ilk!, sunucu(async (uc, gonder) => {
        const yanit = await gonder();
        if (uc !== 'POST /v1/zincir' || !dus) return yanit;
        dus = false;
        expect(yanit.status).toBe(201);
        await b!.guncelle();
        await b!.ekle(await cihazUret());
        return kopuk();
      }));
      if (is === 'ekle') await a.ekle(await cihazUret());
      else expect((await Hesap.kurtar(sunucu(), await a.kurtarmayiYenile(bosver)))!.no).toBe(a.no);
      expect(a.zincir.sira).toBe(3);
    }
  });
});

it('geciken ilk ekleme, yenisi kurulduktan sonra ulaşırsa ekleme yine başarılıdır (K4)', async () => {
  const {cihazlar: [ilk]} = await kur(1);
  const {ag, ulas} = geciken();
  let sayi = 0;
  const a = yenidenAc(ilk!, sunucu(async (uc, gonder) => {
    if (uc === 'POST /v1/zincir' && ++sayi === 2) expect(await ulas()).toBe(201);
    return ag(uc, gonder);
  }));
  const kim = await cihazUret();
  await a.ekle(kim);
  expect([sayi, etkinCihazlar(a.zincir)]).toEqual([2, [a.kim.ad, kim.ad]]);
  // Çıkarılmış cihaz ise eklenmiş sayılmaz.
  await a.cikar(kim.ad);
  await expect(a.ekle(kim)).rejects.toThrow('zaten eklenmiş');
});

describe('kendini çıkaran cihaz', () => {
  it('seçtiği anahtarla yeni kayıt yazılmaz, dönem bir kez yenilenir', async () => {
    const {cihazlar: [a, b, c]} = await kur(3);
    let istek = 0;
    const ac = yenidenAc(a!, sunucu((_, gonder) => (istek++, gonder())));
    await ac.anahtariGuvenle();
    expect(istek).toBe(0);
    await b!.cikar(b!.kim.ad);
    await Promise.all([ac.guncelle(), c!.guncelle()]);
    expect([ac.zincir.kendiCikti, ac.zincir.donem]).toEqual([true, 2]);
    const eski = b64((await ac.anahtarlik()).icerik(2));
    await Promise.all([ac.anahtariGuvenle(), ac.anahtariGuvenle(), c!.anahtariGuvenle()]);
    await Promise.all([ac.guncelle(), c!.guncelle()]);
    expect([ac.zincir.kendiCikti, ac.zincir.donem, c!.zincir.donem]).toEqual([false, 3, 3]);
    expect(b64((await ac.anahtarlik()).icerik(3))).not.toBe(eski);
    await saglam(ac, c!);
    istek = 0;
    await ac.anahtariGuvenle();
    expect(istek).toBe(0);
  });

  it('işaret eklemeyle silinmez; başkasını çıkarmak işaret koymaz', async () => {
    const {cihazlar: [a, b, c]} = await kur(3);
    await a!.cikar(b!.kim.ad);
    expect(a!.zincir.kendiCikti).toBe(false);
    await c!.guncelle();
    await c!.cikar(c!.kim.ad);
    await a!.guncelle();
    await a!.ekle(await cihazUret());
    expect(a!.zincir.kendiCikti).toBe(true);
  });

  it('anahtar girişini yalnız etkin cihaz imzalar', async () => {
    const {cihazlar: [a]} = await kur(1);
    const k = await cihazUret();
    const z = {...a!.zincir, kurtarma: {imza: k.imza, degisim: k.degisim}};
    const taahhut = b64(rastgele(32));
    expect((await girisIsle(z, await girisYaz(z, a!.kim, {tur: 'anahtar', taahhut}))).donem).toBe(2);
    await expect(girisIsle(z, await girisYaz(z, {...k, ad: 'kurtarma'}, {tur: 'anahtar', taahhut}))).rejects.toThrow('yetkisiz');
    await expect(girisIsle(z, await girisYaz(z, a!.kim, {tur: 'anahtar', taahhut, cikan: a!.kim.ad} as never))).rejects.toThrow('biçimi');
  });
});

describe('kurtarma kodu', () => {
  it('sunucuya yazılıp yanıtı kaybolan kod elde kalır ve tanınır', async () => {
    const {cihazlar: [ilk], kod: eskiKod} = await kur(1);
    let koptu = false;
    const a = yenidenAc(ilk!, sunucu(async (uc, gonder) => {
      if (koptu) return kopuk();
      if (uc !== 'POST /v1/zincir') return gonder();
      await gonder();
      koptu = true;
      return kopuk();
    }));
    let saklanan: HesapKaydi | undefined;
    await expect(a.kurtarmayiYenile(async k => { saklanan = structuredClone(k); })).rejects.toMatchObject({kod: 'ag'});
    expect(await Hesap.kurtar(sunucu(), eskiKod)).toBeNull();
    const b = Hesap.ac(sunucu(), saklanan!);
    expect(b.bekleyenGecerli).toBe(false);
    await b.guncelle();
    expect(b.bekleyenGecerli).toBe(true);
    const {kod} = b.bekleyenKod!;
    expect((await Hesap.kurtar(sunucu(), kod))!.no).toBe(b.no);
    // Kullanıcı görmeden yenisi üretilmez: o da yarıda kalırsa geçerli kod kaybolurdu.
    expect(await b.kurtarmayiYenile(bosver)).toBe(kod);
    b.koduUnut();
    expect([b.bekleyenKod, b.kayit().bekleyenKod, b.bekleyenGecerli]).toEqual([undefined, undefined, false]);
    expect(await b.kurtarmayiYenile(bosver)).not.toBe(kod);
    expect(b.bekleyenGecerli).toBe(true);
  });

  it('saklanamayan kod sunucuya gitmez, eskisi yaşar', async () => {
    const {cihazlar: [a], kod} = await kur(1);
    await expect(a!.kurtarmayiYenile(() => Promise.reject(new Error('disk')))).rejects.toThrow('disk');
    expect([a!.bekleyenKod, a!.zincir.sira]).toEqual([undefined, 0]);
    expect((await Hesap.kurtar(sunucu(), kod))!.no).toBe(a!.no);
  });

  it('hiç ulaşmayan yenilemeden sonra yeniden denenir', async () => {
    const {cihazlar: [ilk], kod} = await kur(1);
    let koptu = true;
    const a = yenidenAc(ilk!, sunucu((_, gonder) => (koptu ? kopuk() : gonder())));
    await a.anahtarlik().catch(bosver);
    await expect(a.kurtarmayiYenile(bosver)).rejects.toMatchObject({kod: 'ag'});
    koptu = false;
    expect((await Hesap.kurtar(sunucu(), kod))!.no).toBe(a.no);
    const yeni = await a.kurtarmayiYenile(bosver);
    expect(yeni).toBe(a.bekleyenKod!.kod);
    expect(await Hesap.kurtar(sunucu(), kod)).toBeNull();
  });

  it('geciken yenileme hangi sırada ulaşırsa ulaşsın geçerli kod elde olur (K1)', async () => {
    const {cihazlar: [ilk]} = await kur(1);
    const {ag, ulas} = geciken();
    let koptu = false;
    const a = yenidenAc(ilk!, sunucu((uc, gonder) => {
      if (koptu) return kopuk();
      koptu = uc === 'POST /v1/zincir';
      return ag(uc, gonder);
    }));
    await expect(a.kurtarmayiYenile(bosver)).rejects.toMatchObject({kod: 'ag'});
    koptu = false;
    await a.guncelle();
    expect([a.bekleyenGecerli, a.bekleyenKod]).toEqual([false, expect.anything()]);
    // Yeniden denenirken eskisi ulaşır, yeni isteğin yanıtı kaybolur: elde olan kod yine geçerlidir.
    let saklanan: HesapKaydi | undefined;
    const b = Hesap.ac(sunucu(async (uc, gonder) => {
      if (uc === 'POST /v1/zincir') expect(await ulas()).toBe(201);
      return uc === 'POST /v1/zincir' || koptu ? (koptu = true, kopuk()) : gonder();
    }), structuredClone(a.kayit()));
    await expect(b.kurtarmayiYenile(async k => { saklanan = structuredClone(k); })).rejects.toMatchObject({kod: 'ag'});
    const c = Hesap.ac(sunucu(), saklanan!);
    await c.guncelle();
    expect(c.bekleyenGecerli).toBe(true);
    expect((await Hesap.kurtar(sunucu(), c.bekleyenKod!.kod))!.no).toBe(c.no);
  });

  it('başka cihazın yenilediği kod unutulur, yerine yenisi üretilir', async () => {
    const {cihazlar: [a, b]} = await kur(2);
    const kod = await a!.kurtarmayiYenile(bosver);
    await b!.kurtarmayiYenile(bosver);
    await a!.guncelle();
    expect(a!.bekleyenKod).toBeUndefined();
    const yeni = await a!.kurtarmayiYenile(bosver);
    expect(yeni).not.toBe(kod);
    expect(await Hesap.kurtar(sunucu(), kod)).toBeNull();
    expect((await Hesap.kurtar(sunucu(), yeni))!.no).toBe(a!.no);
  });

  it('yanıtı kaybolan yenilemenin ardından başka cihaz da yenilediyse ölü kod verilmez', async () => {
    const {cihazlar: [ilk, b]} = await kur(2);
    let dus = true;
    const a = yenidenAc(ilk!, sunucu(async (uc, gonder) => {
      const yanit = await gonder();
      if (uc !== 'POST /v1/zincir' || !dus) return yanit;
      dus = false;
      await b!.kurtarmayiYenile(bosver);
      return kopuk();
    }));
    const kod = await a.kurtarmayiYenile(bosver).catch(() => null);
    if (kod) expect((await Hesap.kurtar(sunucu(), kod))!.no).toBe(a.no);
    else expect((await Hesap.kurtar(sunucu(), b!.bekleyenKod!.kod))!.no).toBe(a.no);
  });

  it('hesap açılışındaki kod da yazıldı denene dek saklanır', async () => {
    const {hesap, kod} = await Hesap.olustur(sunucu());
    expect([hesap.kayit().bekleyenKod!.kod, hesap.bekleyenGecerli]).toEqual([kod, true]);
  });
});

describe('iptal', () => {
  it('istek sürerken iptal edilen eşleştirme hesaba bağlanmaz', async () => {
    const {cihazlar: [a]} = await kur(1);
    for (const eklenince of [false, true]) {
      const iptal = new AbortController();
      let istek = 0;
      const y = await kodGoster(sunucu(async (uc, gonder) => {
        const yanit = await gonder();
        if (uc.startsWith('GET /v1/zincir')) {
          istek++;
          if (!eklenince || yanit.ok) iptal.abort();
        }
        return yanit;
      }), {iptal: iptal.signal, ara: 20});
      const [onayE, onayY] = await Promise.all([koduGir(a!, bulutOku(y.bulut)!, {ara: 20}), y.katilim()]);
      if (eklenince) await onayE.onayla();
      await expect(onayY.onayla()).rejects.toThrow('iptal');
      const once = istek;
      await bekle(100);
      expect(istek).toBe(once);
    }
  });

  it('önceden iptal edilmiş sinyalle hiçbir istek atılmaz, cihaz eklenmez', async () => {
    const {cihazlar: [ilk]} = await kur(1);
    let istek = 0;
    const s = sunucu((_, gonder) => (istek++, gonder()));
    const a = yenidenAc(ilk!, s);
    const iptal = new AbortController();
    const y = await kodGoster(sunucu(), {ara: 20});
    const [onay] = await Promise.all([koduGir(a, bulutOku(y.bulut)!, {iptal: iptal.signal, ara: 20}), y.katilim()]);
    iptal.abort();
    istek = 0;
    await expect(onay.onayla()).rejects.toThrow('iptal');
    await expect(koduGir(a, bulutOku(y.bulut)!, {iptal: iptal.signal})).rejects.toThrow('iptal');
    await expect(kodGoster(s, {iptal: iptal.signal})).rejects.toThrow('iptal');
    expect(istek).toBe(0);
    await a.guncelle();
    expect(etkinCihazlar(a.zincir)).toHaveLength(1);
  });

  it('iptal edilen kurtarma cihaz eklemez', async () => {
    const {cihazlar: [a], kod} = await kur(1);
    for (const uc of ['POST /v1/kurtarma', 'GET /v1/zincir', 'GET /v1/anahtar']) {
      const iptal = new AbortController();
      const s = sunucu(async (gelen, gonder) => {
        const yanit = await gonder();
        if (gelen.startsWith(uc)) iptal.abort();
        return yanit;
      });
      await expect(Hesap.kurtar(s, kod, iptal.signal), uc).rejects.toThrow('iptal');
    }
    await a!.guncelle();
    expect(a!.zincir.sira).toBe(0);
  });
});

describe('cihaz zincire girdikten sonra vazgeçilirse', () => {
  it('ekleyen cihaz onu geri çıkarır (K2)', async () => {
    const {cihazlar: [ilk]} = await kur(1);
    const iptal = new AbortController();
    const a = yenidenAc(ilk!, sunucu(async (uc, gonder) => {
      const yanit = await gonder();
      if (uc === 'POST /v1/zincir') iptal.abort();
      return yanit;
    }));
    const kim = await cihazUret();
    await expect(a.ekle(kim, iptal.signal)).rejects.toThrow('iptal');
    expect(await etkinler(ilk!)).toEqual([ilk!.kim.ad]);
    expect([ilk!.zincir.donem, ilk!.zincir.kendiCikti]).toEqual([2, false]);
    await saglam(a);
  });

  it('yolda kalan ekleme sonradan da geçmez (K2)', async () => {
    const {cihazlar: [ilk]} = await kur(1);
    const iptal = new AbortController();
    const {ag, ulas} = geciken();
    const a = yenidenAc(ilk!, sunucu((uc, gonder) => {
      if (uc === 'POST /v1/zincir') iptal.abort();
      return ag(uc, gonder);
    }));
    await expect(a.ekle(await cihazUret(), iptal.signal)).rejects.toThrow('iptal');
    expect(await ulas()).toBe(409);
    expect(await etkinler(ilk!)).toHaveLength(1);
  });

  it('geri çıkarılamıyorsa bu söylenir (K2)', async () => {
    const {cihazlar: [ilk]} = await kur(1);
    const iptal = new AbortController();
    const a = yenidenAc(ilk!, sunucu(async (uc, gonder) => {
      if (iptal.signal.aborted) return kopuk();
      const yanit = await gonder();
      if (uc === 'POST /v1/zincir') iptal.abort();
      return yanit;
    }));
    const kim = await cihazUret();
    await expect(a.ekle(kim, iptal.signal)).rejects.toMatchObject({name: 'VazgecmeHatasi', ad: kim.ad});
  });

  it.each(['iptal', 'kopma'])('kurtarma hesapta adsız cihaz bırakmaz: %s (K3, Y2)', async nasil => {
    const {cihazlar: [a], kod} = await kur(1);
    for (let i = 0; i < 2; i++) {
      const iptal = new AbortController();
      let koptu = 0;
      const s = sunucu(async (uc, gonder) => {
        // Yanıt da ardından gelen okuma da kaybolur.
        if (koptu === 1) return koptu++, kopuk();
        const yanit = await gonder();
        if (uc !== 'POST /v1/zincir' || koptu || iptal.signal.aborted) return yanit;
        if (nasil === 'iptal') return iptal.abort(), yanit;
        return koptu++, kopuk();
      });
      await expect(Hesap.kurtar(s, kod, iptal.signal)).rejects.toThrow(nasil === 'iptal' ? 'iptal' : 'ag');
      await vi.waitFor(async () => expect(await etkinler(a!)).toEqual([a!.kim.ad]));
    }
    expect(a!.zincir.sira).toBe(4);
  });

  it.each(['iptal', 'kopma'])('eşleştirme hesapta adsız cihaz bırakmaz: %s (K3)', async nasil => {
    const {cihazlar: [a]} = await kur(1);
    const iptal = new AbortController();
    let bir = true;
    const y = await kodGoster(sunucu(async (uc, gonder) => {
      if (uc !== 'GET /v1/anahtar' || !bir) return gonder();
      bir = false;
      if (nasil === 'kopma') return kopuk();
      iptal.abort();
      return gonder();
    }), {iptal: iptal.signal, ara: 20});
    const [onayE, onayY] = await Promise.all([koduGir(a!, bulutOku(y.bulut)!, {ara: 20}), y.katilim()]);
    await onayE.onayla();
    await expect(onayY.onayla()).rejects.toThrow(nasil === 'iptal' ? 'iptal' : 'ag');
    await vi.waitFor(async () => expect(await etkinler(a!)).toEqual([a!.kim.ad]));
  });

  /** Hesaptan çıkma denemelerinin araları kısalır. */
  const araKisa = () => {
    const {setTimeout: kur} = globalThis;
    vi.stubGlobal('setTimeout', (is: () => void, ms: number, ...x: unknown[]) => kur(is, ms === 5000 ? 200 : ms, ...x));
  };
  const eslesme = async (ag?: Ag) => {
    const {cihazlar: [a]} = await kur(1);
    const iptal = new AbortController();
    const y = await kodGoster(sunucu(ag), {iptal: iptal.signal, ara: 20});
    const [onayE, onayY] = await Promise.all([koduGir(a!, bulutOku(y.bulut)!, {ara: 20}), y.katilim()]);
    return {a: a!, iptal, onayE, onayY};
  };

  it('öteki cihaz beklenirken bağlantının bir an kopması eşleştirmeyi düşürmez', async () => {
    let kopma = 2;
    const {a, onayE, onayY} = await eslesme((uc, gonder) => (uc.startsWith('GET /v1/zincir') && kopma-- > 0 ? kopuk() : gonder()));
    const baglanma = onayY.onayla();
    await bekle(100);
    await onayE.onayla();
    expect((await baglanma).no).toBe(a.no);
  });

  it('vazgeçilen kimlikle yeniden bağlanılmaz: arkadaki temizlik bağlı cihazı hesaptan çıkarırdı', async () => {
    araKisa();
    try {
      let bozuk = true;
      const {a, onayE, onayY} = await eslesme((uc, gonder) =>
        (uc.startsWith('GET /v1/zincir') && bozuk ? Promise.resolve(new Response('{"hata":"ic"}', {status: 500})) : gonder()));
      await expect(onayY.onayla()).rejects.toMatchObject({kod: 'ic'});
      bozuk = false;
      await expect(Promise.all([onayY.onayla(), onayE.onayla()])).rejects.toMatchObject({kod: 'uyusmuyor'});
      await vi.waitFor(async () => {
        await a.guncelle();
        expect([Object.keys(a.zincir.cihazlar).length, etkinCihazlar(a.zincir).length]).toEqual([2, 1]);
      }, 3000);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('sayı ekranında vazgeçen cihaz, ötekinde sonradan onaylansa da hesapta kalmaz', async () => {
    araKisa();
    try {
      const {a, iptal, onayE} = await eslesme();
      iptal.abort();
      await onayE.onayla();
      expect(Object.keys(a.zincir.cihazlar)).toHaveLength(2);
      await vi.waitFor(async () => expect(await etkinler(a)).toEqual([a.kim.ad]), 3000);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('kurtarmada yanıt kaybolup sunucu da hata verirse adsız cihaz kalmaz', async () => {
    const {cihazlar: [a], kod} = await kur(1);
    let hal = 0;
    const s = sunucu(async (uc, gonder) => {
      if (hal === 1) return hal++, new Response('{"hata":"yavas"}', {status: 429});
      const yanit = await gonder();
      return uc === 'POST /v1/zincir' && !hal ? (hal++, kopuk()) : yanit;
    });
    await expect(Hesap.kurtar(s, kod)).rejects.toMatchObject({kod: 'yavas'});
    await vi.waitFor(async () => expect(await etkinler(a!)).toEqual([a!.kim.ad]));
  });
});

describe('sunucunun geri dönmesi', () => {
  it('kısalan ve aynı boyda ayrılan zincir ayırt edilir', async () => {
    const {cihazlar: [a, b]} = await kur(2);
    const kisa = yenidenAc(a!, sunucu(async uc => (uc.startsWith('GET /v1/zincir') ? json({girisler: [], bas: 0}) : kopuk())));
    await expect(kisa.guncelle()).rejects.toMatchObject({kod: 'geri'});
    // Yedeğe dönen sunucuda başka bir cihaz aynı sıraya başka giriş yazmış.
    const {girisler} = await a!.istek<{girisler: {govde: string; imza: string}[]}>('GET', '/v1/zincir?sonra=-1');
    const c = await cihazUret();
    const ayri = await girisYaz(await girisIsle(null, girisler[0]!), a!.kim, {tur: 'ekle', cihaz: {id: c.ad, imza: c.imza, degisim: c.degisim}});
    const catal = yenidenAc(b!, sunucu(async uc => {
      const sonra = Number(/sonra=(-?\d+)/.exec(uc)?.[1]);
      return json({girisler: [girisler[0], ayri].slice(sonra + 1), bas: 1});
    }));
    await expect(catal.guncelle()).rejects.toMatchObject({kod: 'geri'});
    expect(catal.zincir.son).toBe(b!.zincir.son);
  });
});

it('saat farkı ölçülür ve sonraki açılışa taşınır', async () => {
  const gercek = Date.now;
  Date.now = () => gercek() + 365 * 86_400_000;
  try {
    const s = sunucu();
    expect(s.fark).toBeUndefined();
    await s.saatiOlc();
    const yeni = new Sunucu(adres, undefined, undefined, s.fark);
    expect(Math.abs(yeni.saat() - gercek())).toBeLessThan(5000);
  } finally {
    Date.now = gercek;
  }
});
