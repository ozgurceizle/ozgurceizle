import { createHash, createPublicKey, ECDH, verify } from 'node:crypto';

export class Hata extends Error {
  constructor(durum, hata, ek = {}) {
    super(hata);
    this.durum = durum;
    this.yanit = { hata, ...ek };
  }
}

export function denetle(kosul, durum = 400, kod = 'bicim', ek = {}) {
  if (!kosul) throw new Hata(durum, kod, ek);
}

/** @param {string|Buffer} veri */
export const ozet = veri => createHash('sha256').update(veri).digest('base64url');

export function nesne(x) {
  denetle(x !== null && typeof x === 'object' && !Array.isArray(x));
}

/** Yalnız belirtilen alanları, eksiksiz kabul et. */
export function sekil(x, alanlar) {
  nesne(x);
  const adlar = alanlar.split(' ');
  denetle(Object.keys(x).length === adlar.length && adlar.every(a => Object.hasOwn(x, a)));
}

export function json(metin) {
  // Çok sayıda küçük nesnenin ayrıştırıcıyı doldurmasını baştan önle.
  let alan = 0, ayirac = 0, tirnak = false;
  for (let i = 0; i < metin.length; i++) {
    const c = metin[i];
    if (c === '\\') i++;
    else if (c === '"') tirnak = !tirnak;
    else if (!tirnak) {
      if (c === ':') alan++;
      if (c === ',' || c === '[' || c === '{') denetle(++ayirac <= 4096);
    }
  }
  let sonuc;
  try {
    sonuc = JSON.parse(metin);
  } catch {
    throw new Hata(400, 'bicim');
  }
  // JSON.parse yinelenen alanı ezer. Metindeki alan sayısıyla karşılaştır.
  let sayi = 0;
  function tara(x, derinlik) {
    denetle(derinlik <= 12);
    if (Array.isArray(x)) {
      for (const y of x) tara(y, derinlik + 1);
    } else if (x && typeof x === 'object') {
      for (const ad of Object.keys(x)) {
        denetle(ad !== '__proto__');
        sayi++;
        tara(x[ad], derinlik + 1);
      }
    }
  }
  tara(sonuc, 0);
  denetle(sayi === alan);
  return sonuc;
}

/** @param {string} s @param {number} [boy] */
export function coz(s, boy) {
  denetle(typeof s === 'string' && (boy === undefined || s.length === Math.ceil(boy * 4 / 3)));
  const b = Buffer.from(s, 'base64url');
  denetle(b.toString('base64url') === s && (boy === undefined || b.length === boy));
  return b;
}

export function nokta(b) {
  denetle(b.length === 65 && b[0] === 4);
  try {
    ECDH.convertKey(b, 'prime256v1');
  } catch {
    throw new Hata(400, 'bicim');
  }
  return b;
}

export function acik(s) {
  const b = nokta(coz(s, 65));
  return createPublicKey({ format: 'jwk', key: {
    kty: 'EC', crv: 'P-256', x: b.subarray(1, 33).toString('base64url'),
    y: b.subarray(33).toString('base64url')
  } });
}

/** @param {import('node:crypto').KeyObject} anahtar @param {string} imza
 * @param {...(string|number)} alanlar */
export function dogru(anahtar, imza, ...alanlar) {
  const veri = Buffer.from('ozgurceizle-esitleme/v1/' + alanlar.join('\n'));
  return verify('sha256', veri, { key: anahtar, dsaEncoding: 'ieee-p1363' }, coz(imza, 64));
}

export function kutu(s) {
  denetle(typeof s === 'string');
  denetle(s.length <= 180000, 413, 'buyuk');
  const n = coz(s).length - 28;
  denetle(n > 0);
  return n;
}

export function sayi(n, alt = 0) {
  denetle(Number.isSafeInteger(n) && n >= alt);
  return n;
}
