import { coz, denetle, dogru, json, kutu, nesne, nokta, ozet, sayi, sekil } from './bicim.mjs';
import { gun } from './depo.mjs';

const ortak = 'v sira onceki tur kim zaman ';
const alan = {
  ilk: 'cihaz kurtarma taahhut tuz',
  ekle: 'cihaz',
  cikar: 'cikan taahhut',
  kurtarma: 'kurtarma taahhut',
  anahtar: 'taahhut'
};

export function girisiAc(giris) {
  sekil(giris, 'govde imza');
  const { govde } = giris;
  denetle(typeof govde === 'string' && !/[\r\n]/.test(govde));
  denetle(govde.length <= 1024, 413, 'buyuk');
  const g = json(govde);
  nesne(g);
  denetle(typeof g.tur === 'string' && Object.hasOwn(alan, g.tur));
  sekil(g, ortak + alan[g.tur]);
  return g;
}

function cift(x, cihaz) {
  sekil(x, cihaz ? 'id imza degisim' : 'imza degisim');
  const a = nokta(coz(x.imza, 65));
  const b = nokta(coz(x.degisim, 65));
  if (cihaz) {
    const h = Buffer.from(ozet(Buffer.concat([a, b])), 'base64url');
    denetle(x.id === h.subarray(0, 16).toString('base64url'));
  }
}

function sarmalariDogrula(sarmalar, adlar) {
  nesne(sarmalar);
  denetle(Object.keys(sarmalar).length === adlar.length &&
    adlar.every(ad => Object.hasOwn(sarmalar, ad)), 400, 'sarma-eksik');
  for (const ad of adlar) nokta(coz(sarmalar[ad], 125).subarray(0, 65));
}

/** @typedef {import('./depo.mjs').depoAc} DepoAc */
/** @param {ReturnType<DepoAc>} depo @param {import('./uclar.mjs').Oturum} oturum
 * @param {{giris:{govde:string,imza:string},sarmalar:Record<string,string>,
 * kurtarma?:{yer:string,kutu:string},eski?:string}} x */
export function zincireEkle(depo, oturum, x) {
  const { sql } = depo;
  const { id, kim, anahtar, an, ilk, hesap } = oturum;
  const { giris, sarmalar, kurtarma, eski } = x;
  const g = girisiAc(giris);
  const { tur, sira, cihaz, cikan } = g;
  denetle(g.v === 1 && ilk === (tur === 'ilk'));
  sayi(g.zaman);
  sayi(sira);
  denetle(g.kim === kim && (kim !== 'kurtarma' || tur === 'ekle'), 403, 'yetki');
  denetle(dogru(anahtar, giris.imza, 'zincir', giris.govde), 401, 'imza');
  const son = sql('SELECT sira,govde FROM zincir WHERE hesap=? ORDER BY sira DESC LIMIT 1').get(id);
  if (ilk) {
    denetle(sira === 0 && g.onceki === '' && ozet(giris.govde) === id);
    denetle(!son && !depo.silindi(id), 409, 'var');
    coz(g.tuz, 16);
  } else {
    denetle(sira === son.sira + 1 && g.onceki === ozet(son.govde),
      409, 'zincir-eski', { bas: son.sira });
    denetle(sira < 500, 507, 'dolu');
  }
  const yenile = tur === 'kurtarma';
  const don = yenile || tur === 'cikar' || tur === 'anahtar';
  denetle(Object.hasOwn(x, 'sarmalar'), 400, 'sarma-eksik');
  sekil(x, 'giris sarmalar' + (don ? ' eski' : '') + (ilk || yenile ? ' kurtarma' : ''));
  if (tur !== 'ekle') coz(g.taahhut, 32);
  if (don) coz(eski, 60);
  if (ilk || yenile) {
    cift(g.kurtarma, false);
    sekil(kurtarma, 'yer kutu');
    coz(kurtarma.yer, 32);
    kutu(kurtarma.kutu);
    denetle(!sql('SELECT 1 FROM hesap WHERE yer=?').get(kurtarma.yer), 409, 'var');
  }
  let adlar = sql('SELECT id FROM cihaz WHERE hesap=? AND etkin=1').all(id).map(c => c.id);
  if (ilk || tur === 'ekle') {
    cift(cihaz, true);
    if (ilk) denetle(cihaz.id === kim);
    denetle(!sql('SELECT 1 FROM cihaz WHERE hesap=? AND id=?').get(id, cihaz.id), 409, 'var');
    // On cihazın hepsi kaybolduysa kurtarma kodu yine işe yarasın.
    denetle(adlar.length < (kim === 'kurtarma' ? 20 : 10), 507, 'dolu');
    adlar = [cihaz.id];
  } else if (tur === 'cikar') {
    coz(cikan, 16);
    denetle(adlar.includes(cikan) && adlar.length > 1, 403, 'yetki');
    adlar = adlar.filter(a => a !== cikan);
  }
  if (tur !== 'ekle') adlar.push('kurtarma');
  sarmalariDogrula(sarmalar, adlar);

  if (ilk) sql('INSERT INTO hesap(id,son,yer,kutu,kurtarma) VALUES(?,?,?,?,?)')
    .run(id, gun(an), kurtarma.yer, kurtarma.kutu, g.kurtarma.imza);
  if (yenile) sql('UPDATE hesap SET yer=?,kutu=?,kurtarma=? WHERE id=?')
    .run(kurtarma.yer, kurtarma.kutu, g.kurtarma.imza, id);
  if (don) {
    sql('UPDATE hesap SET donem=donem+1 WHERE id=?').run(id);
    sql('INSERT INTO eski VALUES(?,?,?)').run(id, hesap.donem + 1, eski);
    sql('DELETE FROM sarma WHERE hesap=?').run(id);
  }
  if (cihaz) sql('INSERT INTO cihaz(hesap,id,imza) VALUES(?,?,?)').run(id, cihaz.id, cihaz.imza);
  if (cikan) sql('UPDATE cihaz SET etkin=0 WHERE hesap=? AND id=?').run(id, cikan);
  for (const ad of adlar) sql('INSERT INTO sarma VALUES(?,?,?)').run(id, ad, sarmalar[ad]);
  sql('INSERT INTO zincir VALUES(?,?,?,?)').run(id, sira, giris.govde, giris.imza);
  return ilk ? { hesap: id } : { bas: sira };
}
