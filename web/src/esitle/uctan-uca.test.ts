/** Gerçek sunucu (sunucu/esitleme) ayrı bir süreçte çalışır; aradaki ağ testte bozulabilir. */
// @ts-expect-error Node türleri projede yok
import {spawn} from 'node:child_process';
// @ts-expect-error yukarıdaki gibi
import {createServer} from 'node:net';
import {afterAll, beforeAll, describe, expect, it} from 'vitest';
import {Sunucu} from './ag';
import {alanlar, damgala, duzYaz, Saat} from './birlesim';
import {Defter, type Depo, type Konum, type Satir} from './defter';
import {koduGir, kodGoster, kodOku} from './esle';
import {Hesap} from './hesap';
import {cihazUret} from './sifre';
import {etkinCihazlar} from './zincir';

let adres = '';
let surec: {kill(): void} | undefined;

beforeAll(async () => {
  const kapi = await new Promise<number>(tamam => {
    const s = createServer().listen(0, '127.0.0.1', () => {
      const {port} = s.address();
      s.close(() => tamam(port));
    });
  });
  adres = `http://127.0.0.1:${kapi}`;
  const {env, execPath} = (globalThis as any).process;
  const kod = `import('./sunucu/esitleme/sunucu.mjs').then(s => s.baslat({veri: ':memory:', alan: '127.0.0.1:${kapi}', port: ${kapi},
    sinirlar: {ip: 100000, hesap: 100000, ac: 1000, acGun: 1000, oda: 1000}}))`;
  surec = spawn(execPath, ['--no-warnings', '-e', kod], {
    env, stdio: 'inherit',
  });
  for (let i = 0; i < 100; i++) {
    if (await fetch(adres + '/v1/saat').then(y => y.ok, () => false)) return;
    await new Promise(tamam => setTimeout(tamam, 50));
  }
  throw new Error('sunucu açılmadı');
});
afterAll(() => surec?.kill());

class Bellek implements Depo {
  satirlar = new Map<string, Satir>();
  konum?: Konum;
  async oku() {
    return {satirlar: [...this.satirlar.values()], konum: this.konum};
  }
  async yaz(satirlar: Satir[], konum: Konum) {
    for (const s of satirlar) this.satirlar.set(JSON.stringify([s.tur, s.profil, s.anahtar]), structuredClone(s));
    this.konum = konum;
  }
}

/** Sunucu yanıtını yolda değiştirir: düşman sunucu. */
type Kurcala = (yol: string, yanit: any, istek: any) => any;
const sunucu = (kurcala?: Kurcala) => new Sunucu(adres, async (url, ayar) => {
  const yanit = await fetch(url, {method: ayar?.method, headers: ayar?.headers, body: ayar?.body});
  if (!kurcala) return yanit;
  const yeni = kurcala(String(url).slice(adres.length), await yanit.json(), ayar?.body ? JSON.parse(String(ayar.body)) : null);
  return new Response(JSON.stringify(yeni), {status: yanit.status});
});

const defterAc = (hesap: Hesap, depo: Depo = new Bellek()) => Defter.ac(depo, hesap.kim.ad, hesap.sunucu.saat);
const govde = (d: Defter) => duzYaz(d.satirlar().map(s => [s.tur, s.profil, s.anahtar, s.durum]).sort((a, b) => (duzYaz(a) < duzYaz(b) ? -1 : 1)));

async function ikinciCihaz(hesap: Hesap, s = sunucu()) {
  const y = await kodGoster(s, {ara: 20});
  const [onayE, onayY] = await Promise.all([koduGir(hesap, kodOku(y.karekod)!, {ara: 20}), y.katilim()]);
  expect(onayE.sayi).toBe(onayY.sayi);
  await onayE.onayla();
  return onayY.onayla();
}

describe('eşitleme', () => {
  it('eşleşen cihazlar aynı kaydı görür, sunucu düz metin görmez', async () => {
    const giden: string[] = [];
    const s = sunucu((_, yanit, istek) => {
      giden.push(JSON.stringify([yanit, istek]));
      return yanit;
    });
    const {hesap: pc} = await Hesap.olustur(s);
    const tv = await ikinciCihaz(pc, s);
    const [dPc, dTv] = [await defterAc(pc), await defterAc(tv)];
    dPc.koy('gecmis', 'main', 'movie|interstellar', {ust: {baslik: 'Yıldızlararası', konum: 1200}});
    await dPc.esitle(pc);
    expect((await dTv.esitle(tv)).map(x => x.anahtar)).toEqual(['movie|interstellar']);
    expect(alanlar(dTv.al('gecmis', 'main', 'movie|interstellar')!).get('ust')).toEqual({baslik: 'Yıldızlararası', konum: 1200});
    dTv.sil('gecmis', 'main', 'movie|interstellar');
    await dTv.esitle(tv);
    await dPc.esitle(pc);
    expect(alanlar(dPc.al('gecmis', 'main', 'movie|interstellar')!).size).toBe(0);
    expect(giden.join()).not.toMatch(/interstellar|Yıldızlararası|gecmis|konum/);
    expect(await dPc.esitle(pc)).toEqual([]);
  });

  it('üç cihaz rastgele işlem, kopma ve yeniden açılmadan sonra aynı yere varır', async () => {
    let tohum = 42;
    const r = (n: number) => (tohum = (tohum * 1103515245 + 12345) & 0x7fffffff) % n;
    const {hesap} = await Hesap.olustur(sunucu());
    const cihazlar = [hesap, await ikinciCihaz(hesap), await ikinciCihaz(hesap)].map(h => ({h, depo: new Bellek(), kopuk: false}));
    const acik = await Promise.all(cihazlar.map(async c => ({...c, d: await defterAc(c.h, c.depo)})));
    for (let i = 0; i < 150; i++) {
      const c = acik[r(3)]!;
      const ad = `film-${r(12)}`;
      if (r(6) === 0) c.d.sil('gecmis', 'main', ad);
      else c.d.koy('gecmis', 'main', ad, {[`b${r(4)}`]: r(5) === 0 ? null : r(1000)});
      if (r(8) === 0) {
        await c.d.kaydet();
        c.d = await defterAc(c.h, c.depo);
      }
      if (r(5) === 0) await Promise.all(acik.filter(() => r(2)).map(x => x.d.esitle(x.h)));
    }
    for (let i = 0; i < 2; i++) for (const c of acik) await c.d.esitle(c.h);
    expect(govde(acik[1]!.d)).toBe(govde(acik[0]!.d));
    expect(govde(acik[2]!.d)).toBe(govde(acik[0]!.d));
    expect(acik.every(c => c.d.satirlar().every(x => !x.kirli))).toBe(true);
  }, 60_000);

  it('iki yüzden çok kayıt sayfa sayfa gider', async () => {
    const {hesap: a} = await Hesap.olustur(sunucu());
    const b = await ikinciCihaz(a);
    const [da, db] = [await defterAc(a), await defterAc(b)];
    for (let i = 0; i < 450; i++) da.koy('liste', 'main', `öğe ${i}`, {ad: 'x'.repeat(i)});
    await da.esitle(a);
    expect((await db.esitle(b)).length).toBe(450);
    expect(govde(db)).toBe(govde(da));
  }, 60_000);

  it('gönderirken gelen yerel değişiklik kaybolmaz', async () => {
    let defter: Defter;
    let bir = true;
    const s = sunucu((yol, yanit, istek) => {
      if (yol === '/v1/kayitlar' && istek && bir) {
        bir = false;
        defter.koy('gecmis', 'main', 'x', {konum: 2});
      }
      return yanit;
    });
    const {hesap} = await Hesap.olustur(s);
    defter = await defterAc(hesap);
    defter.koy('gecmis', 'main', 'x', {konum: 1});
    await defter.esitle(hesap);
    const b = await ikinciCihaz(hesap);
    const db = await defterAc(b);
    await db.esitle(b);
    expect(alanlar(db.al('gecmis', 'main', 'x')!).get('konum')).toBe(2);
  });
});

describe('cihaz ve hesap', () => {
  it('çıkarılan cihaz giremez, kalanlar okumaya devam eder', async () => {
    const {hesap: a} = await Hesap.olustur(sunucu());
    const [b, c] = [await ikinciCihaz(a), await ikinciCihaz(a)];
    const [da, db, dc] = [await defterAc(a), await defterAc(b), await defterAc(c)];
    da.koy('gecmis', 'main', 'eski', {k: 1});
    await da.esitle(a);
    await b.guncelle();
    await b.cikar(c.kim.ad);
    await expect(dc.esitle(c)).rejects.toMatchObject({kod: 'yetki'});
    // a yeni dönemi henüz bilmiyor: eşitlerken öğrenir.
    da.koy('gecmis', 'main', 'yeni', {k: 2});
    await da.esitle(a);
    await db.esitle(b);
    expect(govde(db)).toBe(govde(da));
    expect(etkinCihazlar(a.zincir)).toHaveLength(2);
    // Sonradan katılan, eski dönemin kayıtlarını da okur.
    const d = await ikinciCihaz(a);
    const dd = await defterAc(d);
    await dd.esitle(d);
    expect(govde(dd)).toBe(govde(da));
  });

  it('iki cihaz aynı anda ekleyince ikisi de girer', async () => {
    const {hesap: a} = await Hesap.olustur(sunucu());
    const b = await ikinciCihaz(a);
    await Promise.all([ikinciCihaz(a), ikinciCihaz(b)]);
    await a.guncelle();
    expect(etkinCihazlar(a.zincir)).toHaveLength(4);
  });

  it('kurtarma koduyla geri dönülür, yenilenen kodun eskisi ölür', async () => {
    const {hesap: a, kod} = await Hesap.olustur(sunucu());
    const da = await defterAc(a);
    da.koy('gecmis', 'main', 'film', {k: 1});
    await da.esitle(a);
    const b = (await Hesap.kurtar(sunucu(), kod))!;
    const db = await defterAc(b);
    await db.esitle(b);
    expect(govde(db)).toBe(govde(da));
    const yeniKod = await b.kurtarmayiYenile();
    expect(await Hesap.kurtar(sunucu(), kod)).toBeNull();
    expect((await Hesap.kurtar(sunucu(), yeniKod))!.no).toBe(a.no);
    await b.sil();
    await expect(da.esitle(a)).rejects.toMatchObject({kod: 'yetki'});
    expect(await Hesap.kurtar(sunucu(), yeniKod)).toBeNull();
    expect(da.satirlar()).toHaveLength(1);
  });
});

describe('düşman sunucu', () => {
  it('araya girip kendi anahtarını koyarsa sayı ya da taahhüt tutmaz', async () => {
    const {hesap: a} = await Hesap.olustur(sunucu());
    const y = await kodGoster(sunucu(), {ara: 20});
    // Sunucu, yeni cihazın yerine kendi anahtarını açar.
    const saldirgan = Hesap.ac(sunucu((yol, yanit) => {
      if (yol !== '/v1/oda/oku') return yanit;
      return {...yanit, mesajlar: yanit.mesajlar.map((m: any) => (m.taraf === 'acan'
        ? {...m, veri: JSON.stringify({...JSON.parse(m.veri), imza: a.kim.imza})} : m))};
    }), a.kayit());
    void y.katilim().catch(() => undefined);
    await expect(koduGir(saldirgan, kodOku(y.kod)!, {ara: 20})).rejects.toMatchObject({kod: 'uyusmuyor'});
    // Karekoddaki taahhüt, odadakiyle aynı değilse baştan durur.
    const z = await kodGoster(sunucu(), {ara: 20});
    await expect(koduGir(a, {kod: z.kod, taahhut: 'A'.repeat(43)}, {ara: 20})).rejects.toMatchObject({kod: 'uyusmuyor'});
  });

  it('bozuk, yer değiştirmiş ve uydurma kayıt eldekini değiştiremez', async () => {
    const {hesap: a} = await Hesap.olustur(sunucu());
    const da = await defterAc(a);
    da.koy('gecmis', 'main', 'bir', {k: 1});
    da.koy('gecmis', 'main', 'iki', {k: 2});
    await da.esitle(a);
    const dene = async (kurcala: (kayitlar: any[]) => any[]) => {
      const h = Hesap.ac(sunucu((yol, yanit) => (yol.startsWith('/v1/kayitlar?') ? {...yanit, kayitlar: kurcala(yanit.kayitlar)} : yanit)), a.kayit());
      const d = await defterAc(h);
      await d.esitle(h);
      return d.satirlar().map(s => s.anahtar).sort();
    };
    expect(await dene(k => k)).toEqual(['bir', 'iki']);
    expect(await dene(k => k.map((x, i) => ({...x, id: k[1 - i].id})))).toEqual([]);
    expect(await dene(k => k.map(x => ({...x, kutu: 'A'.repeat(x.kutu.length)})))).toEqual([]);
    expect(await dene(k => k.map(x => ({...x, cihaz: '__proto__'})))).toEqual([]);
    expect(await dene(k => k.map(x => ({...x, surum: x.surum + 1})))).toEqual([]);
  });

  it('cihaz listesini kısaltırsa ya da başka hesabı verirse fark edilir', async () => {
    const {hesap: a} = await Hesap.olustur(sunucu());
    await ikinciCihaz(a);
    const kisa = Hesap.ac(sunucu((yol, yanit) => (yol.startsWith('/v1/zincir') ? {girisler: [], bas: 0} : yanit)), a.kayit());
    await expect(kisa.guncelle()).rejects.toThrow('geriye');
    const {hesap: b} = await Hesap.olustur(sunucu());
    const {girisler} = await b.istek<{girisler: unknown[]}>('GET', '/v1/zincir?sonra=-1');
    await expect(Hesap.baglan(sunucu(yol => (yol.startsWith('/v1/zincir') ? {girisler, bas: 0} : null)), a.kim, a.no)).rejects.toThrow('başka bir hesabın');
  });

  it('eski yedeğe dönerse cihazlar eksikleri geri yükler', async () => {
    const {hesap: a} = await Hesap.olustur(sunucu());
    const depo = new Bellek();
    const da = await defterAc(a, depo);
    for (let i = 0; i < 5; i++) da.koy('gecmis', 'main', `f${i}`, {k: i});
    await da.esitle(a);
    // Yedekten dönmüş sunucunun imleci cihazın gördüğünden geridedir.
    depo.konum = {...depo.konum!, enSira: 1000};
    for (const s of depo.satirlar.values()) s.surum = 9;
    const geri = await defterAc(a, depo);
    await geri.esitle(a);
    expect(geri.satirlar().every(s => !s.kirli && s.surum === 1)).toBe(true);
    const b = await ikinciCihaz(a);
    const db = await defterAc(b);
    await db.esitle(b);
    expect(db.satirlar()).toHaveLength(5);
  });

  it('çıkarılmış cihazın sunucuyla uydurduğu kayıt eldekini silemez', async () => {
    const {hesap: a} = await Hesap.olustur(sunucu());
    const b = await ikinciCihaz(a);
    const kasa = await b.anahtarlik();
    let uydurma: unknown;
    let kurcala = false;
    const h = Hesap.ac(sunucu((yol, yanit) => (kurcala && yol.startsWith('/v1/kayitlar?')
      ? {kayitlar: [uydurma], bas: yanit.bas + 1, devam: false} : yanit)), a.kayit());
    const d = await defterAc(h);
    await h.cikar(b.kim.ad);
    d.koy('gecmis', 'main', 'film', {k: 1});
    await d.esitle(h);
    for (const ms of [Date.now() + 9e9, 9.8e13]) {
      const damga = damgala(ms, 0, b.kim.ad);
      const metin = JSON.stringify({t: 'gecmis', p: 'main', k: 'film', s: {d: damga, a: {}}});
      uydurma = {...await kasa.kapat(b.kim, await kasa.kayitId('gecmis', 'main', 'film'), 2, 1, metin), cihaz: b.kim.ad, sira: 99};
      kurcala = true;
      await d.esitle(h);
      expect(alanlar(d.al('gecmis', 'main', 'film')!).get('k')).toBe(1);
      kurcala = false;
      await d.esitle(h);
    }
  });

  it('biçimi bozuk yanıt konumu bozmaz, sonsuz döngüye sokmaz', async () => {
    const {hesap: a} = await Hesap.olustur(sunucu());
    const depo = new Bellek();
    let kotu: unknown = null;
    const h = Hesap.ac(sunucu((yol, yanit) => (kotu && yol.startsWith('/v1/kayitlar?') ? kotu : yanit)), a.kayit());
    const d = await defterAc(h, depo);
    d.koy('gecmis', 'main', 'film', {k: 1});
    await d.esitle(h);
    for (kotu of [
      {kayitlar: [{sira: 'abc', surum: 1}], bas: 1, devam: false}, {kayitlar: [{sira: 1e308, surum: 1}], bas: 1e308, devam: true},
      {kayitlar: [], bas: -1, devam: false}, {kayitlar: null, bas: 1}, {}, {kayitlar: Array(201).fill({sira: 1, surum: 1}), bas: 1},
    ]) await expect(d.esitle(h), JSON.stringify(kotu).slice(0, 80)).rejects.toMatchObject({kod: 'yanit'});
    // Hep "geri döndüm" diyen sunucu: bir kez inanılır, ikincide durulur.
    let n = 5;
    kotu = {kayitlar: [], get bas() { return n--; }, devam: false};
    depo.konum = {...depo.konum!, enSira: 9};
    const e = await defterAc(h, depo);
    await e.esitle(h).catch(() => undefined);
    expect(n).toBeGreaterThan(-3);
    kotu = null;
    await d.esitle(h);
    expect(Object.values(depo.konum!).every(Number.isSafeInteger)).toBe(true);
    expect(d.satirlar()).toMatchObject([{kirli: false}]);
  });

  it('ilk gönderimden hemen sonra yedeğe dönen sunucu da fark edilir', async () => {
    const {hesap: a} = await Hesap.olustur(sunucu());
    const depo = new Bellek();
    const d = await defterAc(a, depo);
    d.koy('gecmis', 'main', 'film', {k: 1});
    await d.esitle(a);
    expect(depo.konum!.enSira).toBe(1);
  });

  it('sığmayan tek kayıt ötekileri durdurmaz', async () => {
    const {hesap: a} = await Hesap.olustur(sunucu());
    const d = await defterAc(a);
    d.koy('gecmis', 'main', 'dev', {k: 'x'.repeat(140_000)});
    d.koy('gecmis', 'main', 'film', {k: 1});
    await d.esitle(a);
    expect(d.satirlar().map(s => [s.anahtar, s.kirli])).toEqual([['dev', true], ['film', false]]);
  });

  it('on cihaz kaybolsa da kurtarma kodu çalışır', async () => {
    const {hesap: a, kod} = await Hesap.olustur(sunucu());
    for (let i = 0; i < 9; i++) await a.ekle(await cihazUret());
    await expect(a.ekle(await cihazUret())).rejects.toThrow('cihaz sınırı');
    expect(etkinCihazlar((await Hesap.kurtar(sunucu(), kod))!.zincir)).toHaveLength(11);
  });

  it('damga saati ne sunucuya ne ileri kalmış cihaza kanar, sınırı aşmaz', async () => {
    const s = new Sunucu(adres, async () => new Response(JSON.stringify({hata: 'saat', simdi: 4.1e12}), {status: 401}));
    await s.istek('GET', '/v1/saat').catch(() => undefined);
    expect(s.saat() - Date.now()).toBeLessThan(1000);
    const saat = new Saat('A'.repeat(22), Date.now, damgala(4.102e12, 36 ** 4 - 1, 'B'.repeat(22)));
    expect(saat.yeni() <= damgala(4.102e12, 36 ** 4 - 1, 'z'.repeat(22))).toBe(true);
  });

  it('uydurma sunucu saatine inanmaz', async () => {
    for (const simdi of [9e13, 5, 'yarın', null]) {
      const s = new Sunucu(adres, async () => new Response(JSON.stringify({hata: 'saat', simdi}), {status: 401}));
      await expect(s.istek('GET', '/v1/saat')).rejects.toMatchObject({kod: 'saat'});
      expect(Math.abs(s.simdi() - Date.now())).toBeLessThan(1000);
    }
  });

  it('saati yanlış cihaz sunucu saatiyle devam eder', async () => {
    const {hesap: a} = await Hesap.olustur(sunucu());
    const gercek = Date.now;
    Date.now = () => gercek() - 3 * 365 * 86_400_000;
    try {
      const h = Hesap.ac(sunucu(), a.kayit());
      const d = await defterAc(h);
      await d.esitle(h);
      expect(Math.abs(h.sunucu.simdi() - gercek())).toBeLessThan(5000);
    } finally {
      Date.now = gercek;
    }
  });
});
