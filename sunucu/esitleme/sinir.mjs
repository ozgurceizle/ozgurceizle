import { createHmac, randomBytes } from 'node:crypto';
import { isIP } from 'node:net';
import { denetle } from './bicim.mjs';

const tuz = randomBytes(32);

/** Bir kişiye 2^64 adres düşer: IPv6'da tek adres değil ağ (/64) sayılır. */
function ag(ip) {
  if (isIP(ip) === 4) return ip;
  const tam = new URL('http://[' + ip + ']').hostname.slice(1, -1);
  const [bas, son] = tam.split('::');
  const sol = bas ? bas.split(':') : [];
  const sag = son ? son.split(':') : [];
  const hepsi = son === undefined ? sol : [...sol, ...Array(8 - sol.length - sag.length).fill('0'), ...sag];
  // ::ffff:a.b.c.d aslında IPv4'tür.
  if (hepsi.slice(0, 5).every(x => x === '0') && hepsi[5] === 'ffff') return hepsi.slice(6).join(':');
  return hepsi.slice(0, 4).join(':');
}

/** Süreli sayaçlar. Yer dolarsa eski sınırları düşürmeden yeni anahtarları beklet. */
export function sinirla(ayar, vekil) {
  const s = { ip: 300, hesap: 180, ac: 8, acGun: 30, oda: 30, bekle: 10000,
    kayit: 10000, toplam: 20 * 1024 ** 2, disk: 10 * 1024 ** 3, ...ayar };
  for (const n of Object.values(s)) denetle(Number.isSafeInteger(n) && n > 0);
  function sayici(sure) {
    const sayac = new Map();
    let bas = -Infinity;
    return (ad, ust, an) => {
      if (an >= bas + sure || an < bas) {
        sayac.clear();
        bas = an;
      }
      const n = sayac.get(ad) ?? 0;
      denetle(n < ust && (n || sayac.size < 32768), 429, 'yavas');
      sayac.set(ad, n + 1);
    };
  }
  const say = sayici(60000);
  const gunluk = sayici(86400000);
  return {
    s,
    /** @param {import('node:http').IncomingMessage} istek */
    gir(istek, an) {
      const ip = vekil ? istek.headers['cf-connecting-ip'] : istek.socket.remoteAddress;
      denetle(typeof ip === 'string' && isIP(ip));
      const id = createHmac('sha256', tuz).update(ag(ip)).digest('base64url');
      say('i' + id, s.ip, an);
      if (istek.method !== 'POST') return;
      if (istek.url === '/v1/hesap') {
        say('a' + id, s.ac, an);
        gunluk(id, s.acGun, an);
      }
      if (['/v1/oda', '/v1/oda/katil', '/v1/kurtarma'].includes(istek.url))
        say('o' + id, s.oda, an);
    },
    hesap: (id, an) => say('h' + id, s.hesap, an)
  };
}
