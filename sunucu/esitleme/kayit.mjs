import { coz, denetle, dogru, kutu, ozet, sayi, sekil } from './bicim.mjs';

/** Bir sayfadaki kutuların toplamı; 200 büyük kayıt tek yanıta sığdırılmaz. */
const SAYFA = 1024 ** 2;

const alanlar = 'id,surum,donem,cihaz,kutu,imza,sira';

/** @param {ReturnType<import('./depo.mjs').depoAc>['sql']} sql
 * @param {import('./uclar.mjs').Oturum} oturum @param {number} sonra @param {number} adet */
export function oku(sql, { id, hesap }, sonra, adet) {
  denetle(adet >= 1 && adet <= 200);
  let boy = 0, son = sonra;
  for (const k of sql('SELECT sira,length(kutu) AS boy FROM kayit WHERE hesap=? AND sira>? ORDER BY sira LIMIT ?')
    .all(id, sonra, adet)) {
    if (boy && boy + k.boy > SAYFA) break;
    boy += k.boy;
    son = k.sira;
  }
  const kayitlar = sql('SELECT ' + alanlar + ' FROM kayit WHERE hesap=? AND sira>? AND sira<=? ORDER BY sira')
    .all(id, sonra, son);
  // Hesabın son sırası her zaman duran bir kayda aittir.
  return { kayitlar, bas: hesap.bas, devam: kayitlar.length > 0 && son < hesap.bas };
}

/** @param {ReturnType<import('./depo.mjs').depoAc>['sql']} sql
 * @param {import('./uclar.mjs').Oturum} oturum
 * @param {{kayitlar:Array<{id:string,surum:number,donem:number,kutu:string,imza:string}>}} x
 * @param {{kayit:number,toplam:number}} s */
export function yaz(sql, { id, hesap, kim, anahtar }, x, s) {
  sekil(x, 'kayitlar');
  denetle(Array.isArray(x.kayitlar));
  denetle(x.kayitlar.length <= 100, 413, 'buyuk');
  const gorulen = new Set();
  for (const k of x.kayitlar) {
    sekil(k, 'id surum donem kutu imza');
    coz(k.id, 32);
    denetle(!gorulen.has(k.id));
    gorulen.add(k.id);
    sayi(k.surum, 1);
    denetle(sayi(k.donem, 1) === hesap.donem, 409, 'donem-eski', { donem: hesap.donem });
    const n = kutu(k.kutu);
    denetle(n >= 256 && n <= 131072 && (n & (n - 1)) === 0);
    denetle(dogru(anahtar, k.imza, 'kayit-imza', id, k.id, k.donem, k.surum, ozet(k.kutu)), 401, 'imza');
  }
  let { bas, toplam, adet } = hesap;
  const sonuc = [];
  for (const k of x.kayitlar) {
    const once = sql('SELECT ' + alanlar + ' FROM kayit WHERE hesap=? AND id=?').get(id, k.id);
    if (k.surum !== (once?.surum ?? 0) + 1) {
      sonuc.push({ id: k.id, cakisma: once ?? null });
      continue;
    }
    toplam += k.kutu.length - (once?.kutu.length ?? 0);
    if (!once) adet++;
    sql('INSERT OR REPLACE INTO kayit VALUES(?,?,?,?,?,?,?,?)')
      .run(id, k.id, k.surum, k.donem, kim, k.kutu, k.imza, ++bas);
    sonuc.push({ id: k.id, sira: bas });
  }
  denetle(adet <= Math.min(s.kayit, 10000) && toplam <= Math.min(s.toplam, 20 * 1024 ** 2), 507, 'dolu');
  sql('UPDATE hesap SET bas=?,toplam=?,adet=? WHERE id=?').run(bas, toplam, adet, id);
  return { sonuc, bas };
}
