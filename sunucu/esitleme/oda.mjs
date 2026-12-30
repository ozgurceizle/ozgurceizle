import { randomBytes, timingSafeEqual } from 'node:crypto';
import { coz, denetle, json, nokta, ozet, sekil } from './bicim.mjs';

const alfabe = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const yeni = () => randomBytes(32).toString('base64url');

/** @param {ReturnType<import('./depo.mjs').depoAc>['sql']} sql
 * @param {string} yol @param {{kod?:string,ilk?:string,anahtar?:string,veri?:string}} x @param {number} an */
export function oda(sql, yol, x, an) {
  if (yol === '/v1/oda') {
    sekil(x, 'ilk');
    coz(x.ilk, 32);
    const anahtar = yeni();
    const bitis = an + 300000;
    for (;;) {
      const kod = Array.from(randomBytes(8), b => alfabe[b & 31]).join('');
      if (sql('INSERT OR IGNORE INTO oda(kod,ilk,acan,bitis) VALUES(?,?,?,?)')
        .run(kod, x.ilk, ozet(anahtar), bitis).changes) return { kod, anahtar, bitis };
    }
  }
  const katil = yol === '/v1/oda/katil';
  const yaz = yol === '/v1/oda/yaz';
  sekil(x, katil ? 'kod' : yaz ? 'kod anahtar veri' : 'kod anahtar');
  const { kod, veri } = x;
  denetle(typeof kod === 'string' && /^[0-9A-HJKMNP-TV-Z]{8}$/.test(kod));
  const o = sql('SELECT * FROM oda WHERE kod=? AND bitis>?').get(kod, an);
  denetle(o, 404, 'yok');
  if (katil) {
    denetle(!o.katilan, 409, 'oda-dolu');
    const anahtar = yeni();
    sql('UPDATE oda SET katilan=? WHERE kod=?').run(ozet(anahtar), kod);
    return { ilk: o.ilk, anahtar, bitis: o.bitis };
  }
  coz(x.anahtar, 32);
  const h = Buffer.from(ozet(x.anahtar));
  const acan = timingSafeEqual(h, Buffer.from(o.acan));
  const katilan = timingSafeEqual(h, Buffer.from(o.katilan ?? o.acan)) && !!o.katilan;
  denetle(acan || katilan, 403, 'yetki');
  const mesajlar = JSON.parse(o.mesajlar);
  if (!yaz) return { mesajlar, katildi: !!o.katilan };
  denetle(typeof veri === 'string' && veri.isWellFormed());
  denetle(Buffer.byteLength(veri) <= 4096, 413, 'buyuk');
  const mesaj = json(veri);
  sekil(mesaj, acan ? 'imza degisim r' : 'hesap imza degisim r');
  if (!acan) coz(mesaj.hesap, 32);
  nokta(coz(mesaj.imza, 65));
  nokta(coz(mesaj.degisim, 65));
  coz(mesaj.r, 32);
  denetle(mesajlar.length < 6, 409, 'oda-dolu');
  mesajlar.push({ taraf: acan ? 'acan' : 'katilan', veri });
  sql('UPDATE oda SET mesajlar=? WHERE kod=?').run(JSON.stringify(mesajlar), kod);
  return { tamam: true };
}
