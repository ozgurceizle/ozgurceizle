// @ts-expect-error Node türleri projede yok; yalnız test, bağımsız karşılaştırma için kullanır.
import {createHash, createHmac, hkdfSync} from 'node:crypto';
// @ts-expect-error yukarıdaki gibi
import {Buffer} from 'node:buffer';
import {describe, expect, it} from 'vitest';
import {alanlar, birlestirDurum, damgala, durumOku, duzYaz, Saat, type Durum} from './birlesim';
import {b32, b32coz, b64, b64coz, etiket, rastgele, utf8} from './kod';
import {
  Anahtarlik, cihazUret, dolgula, dolguyuAc, esleSayisi, eskiyiAc, eskiyiKapat, kurtarmaAc, kurtarmaKoduCoz,
  kurtarmaUret, kurtarmaYeriBul, sar, sarmaAc, taahhut,
} from './sifre';
import {etkinCihazlar, girisIsle, girisYaz, ilkGiris, zinciriIsle, type Zincir} from './zincir';

const boz = (metin: string, yer = metin.length >> 1) =>
  metin.slice(0, yer) + (metin[yer] === 'A' ? 'B' : 'A') + metin.slice(yer + 1);

describe('metin dönüşümleri', () => {
  it('b64 Node ile aynı, tek yazılışlı', () => {
    for (let boy = 0; boy < 70; boy++) {
      const veri = rastgele(boy);
      expect(b64(veri)).toBe(Buffer.from(veri).toString('base64url'));
      expect([...b64coz(b64(veri), boy)]).toEqual([...veri]);
    }
    for (const kotu of ['A', 'AB', 'AA==', 'A+', 'AA A', 'AAF']) expect(() => b64coz(kotu), kotu).toThrow();
    expect(() => b64coz('AAAA', 4)).toThrow();
  });

  it('b32 karışan harfleri hoş görür', () => {
    const veri = rastgele(5);
    expect([...b32coz(b32(veri, 8).toLowerCase().replace(/0/g, 'o').replace(/1/g, 'l'))!]).toEqual([...veri]);
    expect(b32coz('UUUU')).toBeNull();
  });
});

describe('anahtarlar', () => {
  it('türetmeler bağımsız Node uygulamasıyla aynı', async () => {
    const icerik = rastgele(32);
    const hkdf = (bilgi: Uint8Array) => Buffer.from(hkdfSync('sha256', icerik, new Uint8Array(), bilgi, 32));
    expect(await taahhut(icerik, 3)).toBe(hkdf(utf8('ozgurceizle-esitleme/v1/taahhut\n3')).toString('base64url'));
    const id = createHmac('sha256', hkdf(utf8('ozgurceizle-esitleme/v1/kimlik')))
      .update(etiket('kayit-adi', 'gecmis', 'main', b64(utf8('movie|dune')))).digest('base64url');
    expect(await new Anahtarlik('h', new Map([[1, icerik]])).kayitId('gecmis', 'main', 'movie|dune')).toBe(id);
    const kim = await cihazUret();
    expect(kim.ad).toBe(createHash('sha256').update(b64coz(kim.imza)).update(b64coz(kim.degisim)).digest().subarray(0, 16).toString('base64url'));
  });

  it('cihazın gizli anahtarı dışarı verilemez', async () => {
    const kim = await cihazUret();
    await expect(crypto.subtle.exportKey('pkcs8', kim.imzaGizli)).rejects.toThrow();
    await expect(crypto.subtle.exportKey('pkcs8', kim.degisimGizli)).rejects.toThrow();
  });

  it('sarmayı yalnız alıcısı, kendi dönemi için açar', async () => {
    const [a, b, icerik] = [await cihazUret(), await cihazUret(), rastgele(32)];
    const soz = await taahhut(icerik, 1);
    const sarma = await sar(icerik, 1, a.ad, a.degisim);
    expect([...await sarmaAc(sarma, 1, a, soz)]).toEqual([...icerik]);
    await expect(sarmaAc(sarma, 1, b, soz)).rejects.toThrow();
    await expect(sarmaAc(sarma, 2, a, soz)).rejects.toThrow();
    await expect(sarmaAc(boz(sarma), 1, a, soz)).rejects.toThrow();
    // Sunucunun kendi seçtiği anahtarı doğru sarması yetmez: zincirdeki taahhüt tutmaz.
    await expect(sarmaAc(await sar(rastgele(32), 1, a.ad, a.degisim), 1, a, soz)).rejects.toThrow('uyuşmuyor');
  });

  it('yeni dönem eskiyi açar, eski yeniyi açamaz', async () => {
    const [bir, iki] = [rastgele(32), rastgele(32)];
    const kutu = await eskiyiKapat(iki, 2, bir);
    expect([...await eskiyiAc(iki, 2, kutu, await taahhut(bir, 1))]).toEqual([...bir]);
    await expect(eskiyiAc(bir, 2, kutu, await taahhut(bir, 1))).rejects.toThrow();
  });

  it('kurtarma kodu yazım hatasını yakalar, kutuyu açar', async () => {
    const k = await kurtarmaUret();
    expect(k.kod).toMatch(/^([0-9A-HJKMNP-TV-Z]{4}-){6}[0-9A-HJKMNP-TV-Z]{4}$/);
    const {yer, kutu} = await k.kutula('hesap-no');
    const bulunan = (await kurtarmaYeriBul(` ${k.kod.toLowerCase().replace(/-/g, ' ')} `))!;
    expect(bulunan.yer).toBe(yer);
    expect((await kurtarmaAc(bulunan.S, kutu)).hesap).toBe('hesap-no');
    expect(await kurtarmaKoduCoz(k.kod.slice(0, -1))).toBeNull();
    expect(await kurtarmaKoduCoz(k.kod + '0')).toBeNull();
    const harf = k.kod[3] === '7' ? '8' : '7';
    // 12 bitlik sağlama: tek harf hatası 4096'da bir kaçabilir; kaçsa bile kutu açılmaz.
    const S = await kurtarmaKoduCoz(k.kod.slice(0, 3) + harf + k.kod.slice(4));
    if (S) await expect(kurtarmaAc(S, kutu)).rejects.toThrow();
  });
});

describe('kayıtlar', () => {
  it('değiştirilen, taşınan ya da başkasının yazdığı kayıt açılmaz', async () => {
    const [kim, baska] = [await cihazUret(), await cihazUret()];
    const donemler = new Map([[1, rastgele(32)], [2, rastgele(32)]]);
    const kasa = new Anahtarlik('hesap', donemler);
    const k = await kasa.kapat(kim, 'kayit', 1, 1, 'gizli ş');
    expect(await kasa.ac(k, kim.imza)).toBe('gizli ş');
    await expect(kasa.ac(k, baska.imza)).rejects.toThrow('imza');
    for (const fark of [{surum: 2}, {donem: 2}, {id: 'oteki'}, {kutu: boz(k.kutu)}, {imza: boz(k.imza)}])
      await expect(kasa.ac({...k, ...fark}, kim.imza), JSON.stringify(fark)).rejects.toThrow();
    await expect(new Anahtarlik('oteki', donemler).ac(k, kim.imza)).rejects.toThrow();
    expect((await kasa.kapat(kim, 'kayit', 1, 1, 'gizli ş')).kutu).not.toBe(k.kutu);
  });

  it('boyut basamaklı', () => {
    expect([0, 252, 253, 508, 509].map(boy => dolgula('x'.repeat(boy)).length)).toEqual([256, 256, 512, 512, 1024]);
    expect(dolguyuAc(dolgula('İzle'))).toBe('İzle');
    expect(() => dolgula('x'.repeat(131072))).toThrow();
    expect(() => dolguyuAc(new Uint8Array(256).fill(255))).toThrow();
  });
});

describe('cihaz zinciri', () => {
  async function kur() {
    const [a, b, c, k] = [await cihazUret(), await cihazUret(), await cihazUret(), await cihazUret()];
    const kurtarma = {...k, ad: 'kurtarma'};
    const soz = b64(rastgele(32));
    const ilk = await ilkGiris(a, {imza: k.imza, degisim: k.degisim}, soz);
    const cihaz = (x: typeof a) => ({id: x.ad, imza: x.imza, degisim: x.degisim});
    return {a, b, c, kurtarma, soz, ilk, cihaz, z: await girisIsle(null, ilk)};
  }

  it('ekler, çıkarır, dönemi ilerletir', async () => {
    const {a, b, kurtarma, soz, cihaz, ilk, z} = await kur();
    const g1 = await girisYaz(z, kurtarma, {tur: 'ekle', cihaz: cihaz(b)});
    const z1 = await girisIsle(z, g1);
    const g2 = await girisYaz(z1, b, {tur: 'cikar', cikan: a.ad, taahhut: soz});
    const z2 = await zinciriIsle(null, [ilk, g1, g2]);
    expect([z2.sira, z2.donem, etkinCihazlar(z2)]).toEqual([2, 2, [b.ad]]);
    expect(z2.hesap).toBe(createHash('sha256').update(ilk.govde).digest('base64url'));
  });

  it('kurala uymayan girişi reddeder', async () => {
    const {a, b, c, kurtarma, soz, cihaz, ilk, z} = await kur();
    const ekleB = await girisYaz(z, a, {tur: 'ekle', cihaz: cihaz(b)});
    const z1 = await girisIsle(z, ekleB);
    const cikarA: Zincir = await girisIsle(z1, await girisYaz(z1, b, {tur: 'cikar', cikan: a.ad, taahhut: soz}));
    const olmaz: [string, Zincir | null, {govde: string; imza: string}][] = [
      ['yetkisiz ekleyen', z, await girisYaz(z, c, {tur: 'ekle', cihaz: cihaz(c)})],
      ['çıkarılmış cihazın imzası', cikarA, await girisYaz(cikarA, a, {tur: 'ekle', cihaz: cihaz(c)})],
      ['çıkarılanın geri eklenmesi', cikarA, await girisYaz(cikarA, b, {tur: 'ekle', cihaz: cihaz(a)})],
      ['son cihazın çıkması', z, await girisYaz(z, a, {tur: 'cikar', cikan: a.ad, taahhut: soz})],
      ['kurtarmayla çıkarma', z1, await girisYaz(z1, kurtarma, {tur: 'cikar', cikan: a.ad, taahhut: soz})],
      ['kurtarmayla kurtarma', z, await girisYaz(z, kurtarma, {tur: 'kurtarma', kurtarma: {imza: c.imza, degisim: c.degisim}, taahhut: soz})],
      ['başkasının kimliği', z, await girisYaz(z, a, {tur: 'ekle', cihaz: {...cihaz(b), id: c.ad}})],
      ['bozuk imza', z, {...ekleB, imza: boz(ekleB.imza)}],
      ['değişmiş gövde', z, {...ekleB, govde: ekleB.govde + ' '}],
      ['tekrar', z1, ekleB],
      ['atlanan giriş', z, await girisYaz(z1, a, {tur: 'ekle', cihaz: cihaz(c)})],
      ['ikinci ilk giriş', z, ilk],
      ['ilk olmadan başlama', null, ekleB],
      ['fazla alan', z, await girisYaz(z, a, {tur: 'ekle', cihaz: cihaz(b), fazla: 1} as never)],
      ['bilinmeyen tür', z, await girisYaz(z, a, {tur: 'constructor'} as never)],
    ];
    for (const [neden, once, giris] of olmaz) await expect(girisIsle(once, giris), neden).rejects.toThrow();
  });
});

describe('birleştirme', () => {
  // Sabit tohumlu üreteç: hata çıkarsa yeniden üretilebilsin.
  const uretec = (tohum: number) => () => {
    tohum = (tohum * 1103515245 + 12345) & 0x7fffffff;
    return tohum / 0x7fffffff;
  };
  const rastgeleDurum = (r: () => number): Durum => {
    const damga = () => damgala(Math.floor(r() * 4), Math.floor(r() * 2), (r() < 0.5 ? 'A' : 'B').repeat(22));
    const a = Object.fromEntries(['x', 'y', 'z'].filter(() => r() < 0.7).map(ad => [ad, [damga(), r() < 0.2 ? null : Math.floor(r() * 3)] as [string, number | null]]));
    return birlestirDurum({a: {}}, r() < 0.3 ? {d: damga(), a} : {a});
  };

  it('sıra, gruplama ve tekrar sonucu değiştirmez', () => {
    const r = uretec(7);
    for (let i = 0; i < 3000; i++) {
      const [a, b, c] = [rastgeleDurum(r), rastgeleDurum(r), rastgeleDurum(r)];
      const ab = birlestirDurum(a, b);
      expect(duzYaz(ab)).toBe(duzYaz(birlestirDurum(b, a)));
      expect(duzYaz(birlestirDurum(ab, c))).toBe(duzYaz(birlestirDurum(a, birlestirDurum(b, c))));
      expect(duzYaz(birlestirDurum(ab, b))).toBe(duzYaz(ab));
    }
  });

  it('saat geri gitse de sonraki değişiklik kazanır', () => {
    let ms = 5000;
    const saat = new Saat('A'.repeat(22), () => ms);
    const ilk = saat.yeni();
    ms = 10;
    const iki = saat.yeni();
    saat.gor(damgala(9_000_000, 3, 'B'.repeat(22)));
    expect(ilk < iki && iki < saat.yeni()).toBe(true);
    expect(saat.gecmis(1e15).slice(0, 9)).toBe(damgala(10, 0, '').slice(0, 9));
  });

  it('bozuk ya da tehlikeli durumu almaz', () => {
    const damga = damgala(1, 0, 'A'.repeat(22));
    for (const kotu of [null, [], {}, {a: []}, {a: {x: 1}}, {a: {x: ['z', 1]}}, {a: {}, d: 5}, {a: {x: [damgala(4.2e12, 0, 'A'.repeat(22)), 1]}}])
      expect(durumOku(kotu), JSON.stringify(kotu)).toBeNull();
    const kirli = durumOku(JSON.parse(`{"a":{"__proto__":["${damga}",{"kotu":1}]}}`))!;
    birlestirDurum(kirli, {a: {}});
    expect(({} as {kotu?: number}).kotu).toBeUndefined();
    expect(alanlar(birlestirDurum(kirli, {a: {}})).has('__proto__')).toBe(true);
  });
});

it('eşleştirme sayısı her girdiye bağlı', async () => {
  const taraf = {imza: 'i', degisim: 'd', r: 'r'};
  const sayi = await esleSayisi('t', 'h', taraf, taraf);
  expect(sayi).toMatch(/^\d{6}$/);
  const digerleri = await Promise.all([
    esleSayisi('t2', 'h', taraf, taraf), esleSayisi('t', 'h2', taraf, taraf),
    esleSayisi('t', 'h', {...taraf, r: 'q'}, taraf), esleSayisi('t', 'h', taraf, {...taraf, r: 'q'}),
  ]);
  expect(new Set([sayi, ...digerleri]).size).toBe(5);
});
