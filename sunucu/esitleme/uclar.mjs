import { createECDH } from 'node:crypto';
import { acik, coz, denetle, dogru, Hata, json, nesne, ozet, sayi, sekil } from './bicim.mjs';
import { gun } from './depo.mjs';
import { girisiAc, zincireEkle } from './zincir.mjs';
import { oku, yaz } from './kayit.mjs';
import { oda } from './oda.mjs';

const sahte = createECDH('prime256v1').generateKeys().toString('base64url');
const sayac = /^(0|[1-9]\d*)$/;

function ayris(tam) {
  const i = tam.indexOf('?');
  const yol = i < 0 ? tam : tam.slice(0, i);
  const p = Object.create(null);
  if (i >= 0) {
    for (const parca of tam.slice(i + 1).split('&')) {
      const es = /^(sonra|adet)=(-1|0|[1-9]\d*)$/.exec(parca);
      denetle(es && !Object.hasOwn(p, es[1]));
      p[es[1]] = sayi(Number(es[2]), -1);
    }
  }
  return { yol, p };
}

function girdi(b) {
  let metin;
  try {
    metin = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(b);
  } catch {
    throw new Hata(400, 'bicim');
  }
  const x = json(metin);
  nesne(x);
  return x;
}

/** @typedef {ReturnType<import('./depo.mjs').depoAc>} Depo */
/** @typedef {{bas:number,donem:number,toplam:number,adet:number,kurtarma:string,son:number}} Hesap */
/** @typedef {{id:string,kim:string,hesap?:Hesap,an:number,ilk:boolean,
 * anahtar:import('node:crypto').KeyObject,tek:string,bitis:number,x?:object}} Oturum */
/** @param {Depo} depo @param {import('node:http').IncomingMessage} req
 * @param {Buffer} b @param {string} alan @param {number} an @param {boolean} ilk
 * @returns {Oturum} */
function dogrula(depo, req, b, alan, an, ilk) {
  const h = req.headers;
  const id = h['x-oz-hesap'], kim = h['x-oz-cihaz'], zaman = h['x-oz-zaman'];
  const tek = h['x-oz-tek'], imza = h['x-oz-imza'];
  denetle(id && kim && zaman && tek && imza, 401, 'imza');
  coz(id, 32);
  if (kim !== 'kurtarma') coz(kim, 16);
  coz(tek, 16);
  denetle(sayac.test(zaman));
  const t = sayi(Number(zaman));
  denetle(Math.abs(t - an) <= 300000, 401, 'saat', { simdi: an });
  const { sql } = depo;
  let x, hesap, imzaAdi;
  if (ilk) {
    x = girdi(b);
    const g = girisiAc(x.giris);
    denetle(g.tur === 'ilk');
    sekil(g.cihaz, 'id imza degisim');
    denetle(ozet(x.giris.govde) === id && g.kim === kim && g.cihaz.id === kim);
    imzaAdi = g.cihaz.imza;
    coz(imzaAdi, 65);
  } else {
    hesap = sql('SELECT bas,donem,toplam,adet,kurtarma,son FROM hesap WHERE id=? AND son>?')
      .get(id, gun(an) - 365);
    const c = sql('SELECT imza FROM cihaz WHERE hesap=? AND id=? AND etkin=1').get(id, kim);
    const k = kim === 'kurtarma' ? hesap?.kurtarma : c?.imza;
    if (hesap) imzaAdi = k;
  }
  const anahtar = acik(imzaAdi ?? sahte);
  const ok = dogru(anahtar, imza, 'istek', alan, req.method, req.url, ozet(b), id, kim, zaman, tek);
  denetle(ok && imzaAdi, ilk ? 401 : 403, ilk ? 'imza' : 'yetki');
  return { id, kim, hesap, an, ilk, anahtar, tek, bitis: t + 300000, x };
}

/** @param {Depo} depo @param {Oturum} o @param {string} yol
 * @param {Record<string, number>} p @param {Buffer} b
 * @param {ReturnType<import('./sinir.mjs').sinirla>['s']} s */
function imzali(depo, o, yol, p, b, s) {
  const { sql } = depo;
  const { id, kim, hesap } = o;
  if (yol === 'DELETE /v1/hesap') {
    denetle(kim !== 'kurtarma', 403, 'yetki');
    depo.sil(id);
    return { tamam: true };
  }
  if (yol === 'GET /v1/zincir') {
    sekil(p, 'sonra');
    const girisler = sql('SELECT govde,imza FROM zincir WHERE hesap=? AND sira>? ORDER BY sira').all(id, p.sonra);
    return { girisler, bas: sql('SELECT max(sira) AS bas FROM zincir WHERE hesap=?').get(id).bas };
  }
  if (yol === 'GET /v1/anahtar') {
    const { veri } = sql('SELECT veri FROM sarma WHERE hesap=? AND ad=?').get(id, kim);
    const eskiler = Object.fromEntries(sql('SELECT donem,veri FROM eski WHERE hesap=?').all(id)
      .map(r => [r.donem, r.veri]));
    return { donem: hesap.donem, sarma: veri, eskiler };
  }
  if (yol === 'POST /v1/zincir') return zincireEkle(depo, o, girdi(b));
  denetle(kim !== 'kurtarma', 403, 'yetki');
  if (yol === 'GET /v1/kayitlar') {
    sekil(p, 'sonra adet');
    return oku(sql, o, p.sonra, p.adet);
  }
  return yaz(sql, o, girdi(b), s);
}

/** @param {Depo} depo @param {import('node:http').IncomingMessage} req
 * @param {Buffer} b @param {string} alan @param {number} an
 * @param {ReturnType<import('./sinir.mjs').sinirla>} sinir */
export function isle(depo, req, b, alan, an, sinir) {
  const { sql, islem } = depo;
  const { yol, p } = ayris(req.url);
  const uc = req.method + ' ' + yol;
  if (req.method !== 'POST') denetle(!b.length);
  if (!['GET /v1/zincir', 'GET /v1/kayitlar'].includes(uc)) denetle(yol === req.url);
  if (uc === 'GET /v1/saat') return { simdi: an };
  if (uc === 'POST /v1/kurtarma') {
    const x = girdi(b);
    sekil(x, 'yer');
    coz(x.yer, 32);
    const r = sql('SELECT id AS hesap,kutu FROM hesap WHERE yer=? AND son>?').get(x.yer, gun(an) - 365);
    denetle(r && !depo.silindi(r.hesap), 404, 'yok');
    return r;
  }
  /** Silinen kayıtların boşalttığı sayfalar yeniden kullanılır, dolu sayılmaz. */
  const yerVar = pay => {
    const { bayt } = sql(`SELECT (page_count-freelist_count)*page_size AS bayt
      FROM pragma_page_count(),pragma_freelist_count(),pragma_page_size()`).get();
    denetle(bayt < sinir.s.disk * pay, 507, 'dolu');
  };
  if (['POST /v1/oda', 'POST /v1/oda/katil', 'POST /v1/oda/yaz', 'POST /v1/oda/oku'].includes(uc)) {
    const x = girdi(b);
    return islem(() => {
      if (uc === 'POST /v1/oda' || uc === 'POST /v1/oda/yaz') yerVar(1);
      return oda(sql, yol, x, an);
    });
  }
  const ilk = uc === 'POST /v1/hesap';
  denetle(ilk || ['DELETE /v1/hesap', 'GET /v1/zincir', 'POST /v1/zincir',
    'GET /v1/anahtar', 'GET /v1/kayitlar', 'POST /v1/kayitlar'].includes(uc), 404, 'yok');
  // Tek yazıcı. Doğrulama ile işlem arasında olay döngüsüne dönülmez.
  const o = dogrula(depo, req, b, alan, an, ilk);
  const { id, kim, tek, bitis } = o;
  sinir.hesap(id, an);
  const sonuc = islem(() => {
    // Bedava hesaplarla diskin doldurulması sunucudaki öteki işleri durdurmasın.
    // Yeni hesap önce durur; kalan pay var olan hesapların yazmasına ayrılır.
    if (ilk) yerVar(0.9);
    else if (uc === 'POST /v1/kayitlar') yerVar(1);
    if (!ilk) denetle(!depo.silindi(id), 403, 'yetki');
    sql('DELETE FROM tek WHERE hesap=? AND cihaz=? AND deger=? AND bitis<?').run(id, kim, tek, an);
    denetle(!sql('SELECT 1 FROM tek WHERE hesap=? AND cihaz=? AND deger=?').get(id, kim, tek), 401, 'tekrar');
    const ekle = () => sql('INSERT INTO tek VALUES(?,?,?,?)').run(id, kim, tek, bitis);
    if (ilk) {
      const r = zincireEkle(depo, o, o.x);
      ekle();
      return r;
    }
    ekle();
    if (o.hesap.son !== gun(an)) sql('UPDATE hesap SET son=? WHERE id=?').run(gun(an), id);
    // Geçerli imzalı istek iş kuralına takılsa da tek kullanımlık sayı harcanır.
    sql('SAVEPOINT veri').run();
    try {
      return imzali(depo, o, uc, p, b, sinir.s);
    } catch (e) {
      if (!(e instanceof Hata)) throw e;
      sql('ROLLBACK TO veri').run();
      return e;
    }
  });
  if (sonuc instanceof Hata) throw sonuc;
  return sonuc;
}
