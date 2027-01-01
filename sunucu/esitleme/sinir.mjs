import { createHmac, randomBytes } from 'node:crypto';
import { isIP } from 'node:net';
import { denetle } from './bicim.mjs';

const tuz = randomBytes(32);

/** Bir kişiye 2^64 adres düşer: IPv6'da tek adres değil ağ (/64) sayılır, üstündeki /48 de ayrıca.
 * @returns {string[]} */
function aglar(ip) {
  if (isIP(ip) === 4) return [ip];
  const tam = new URL('http://[' + ip + ']').hostname.slice(1, -1);
  const [bas, son] = tam.split('::');
  const sol = bas ? bas.split(':') : [];
  const sag = son ? son.split(':') : [];
  const hepsi = son === undefined ? sol : [...sol, ...Array(8 - sol.length - sag.length).fill('0'), ...sag];
  // ::ffff:a.b.c.d aslında IPv4'tür.
  if (hepsi.slice(0, 5).every(x => x === '0') && hepsi[5] === 'ffff') {
    const [a, b] = hepsi.slice(6).map(x => parseInt(x, 16));
    return [[a >> 8, a & 255, b >> 8, b & 255].join('.')];
  }
  return [hepsi.slice(0, 4).join(':'), hepsi.slice(0, 3).join(':') + '/48'];
}

/** Bir /48 ağında çok sayıda ev olabilir; tek /64'ten geniş tutulur. */
const genis = 8;

/** Süreli sayaçlar. Yer dolarsa en eski anahtar düşer: dolu sayaç kimseyi dışarıda bırakmaz. */
export function sinirla(ayar, vekil) {
  const s = { ip: 300, hesap: 180, ac: 8, acGun: 30, oda: 30, bekle: 10000, acik: 16, kuyruk: 4 * 1024 ** 2,
    kayit: 10000, toplam: 20 * 1024 ** 2, disk: 10 * 1024 ** 3, ...ayar };
  for (const n of Object.values(s)) denetle(Number.isSafeInteger(n) && n > 0);
  function sayici(sure) {
    const sayac = new Map();
    let bas = -Infinity;
    return (ad, ust, an, ekle = 1) => {
      if (an >= bas + sure || an < bas) {
        sayac.clear();
        bas = an;
      }
      const n = sayac.get(ad) ?? 0;
      denetle(n < ust, 429, 'yavas');
      if (!ekle) return;
      if (!n && sayac.size >= 32768) sayac.delete(sayac.keys().next().value);
      sayac.set(ad, n + ekle);
    };
  }
  const say = sayici(60000);
  const gunluk = sayici(86400000);
  /** @type {Map<string, {istek:number, bayt:number}>} O anda süren istekler ve okunmamış yanıtlar. */
  const suren = new Map();
  /** @param {string[]} kimden */
  const her = (kimden, yap) => kimden.forEach((id, i) => yap(id, i ? genis : 1));
  return {
    s,
    /** İsteği sayar. Dönen nesne istek bitince `birak` ile kapatılır.
     * @param {import('node:http').IncomingMessage} istek */
    gir(istek, an) {
      const ip = vekil ? istek.headers['cf-connecting-ip'] : istek.socket.remoteAddress;
      denetle(typeof ip === 'string' && isIP(ip));
      const kimden = aglar(ip).map(a => createHmac('sha256', tuz).update(a).digest('base64url'));
      her(kimden, (id, kat) => say('i' + id, s.ip * kat, an));
      if (istek.method === 'POST') {
        if (istek.url === '/v1/hesap') her(kimden, (id, kat) => {
          say('a' + id, s.ac * kat, an);
          gunluk(id, s.acGun * kat, an, 0);
        });
        if (['/v1/oda', '/v1/oda/katil', '/v1/kurtarma'].includes(istek.url))
          her(kimden, (id, kat) => say('o' + id, s.oda * kat, an));
      }
      const [id] = kimden;
      const o = suren.get(id) ?? { istek: 0, bayt: 0 };
      denetle(o.istek < s.acik, 429, 'yavas');
      o.istek++;
      suren.set(id, o);
      let bayt = 0;
      return {
        /** Yavaş okuyucu yalnız kendi sırasını tıkar. */
        sayfa: () => denetle(o.bayt < s.kuyruk, 429, 'yavas'),
        yanit(boy) { bayt += boy; o.bayt += boy; },
        /** Günlük sayı yalnız gerçekten açılan hesapla artar; boş istekle kimsenin hakkı yenmez. */
        acildi: () => her(kimden, (k, kat) => gunluk(k, Infinity, an)),
        birak() {
          o.istek--;
          o.bayt -= bayt;
          bayt = 0;
          if (!o.istek) suren.delete(id);
        }
      };
    },
    hesap: (id, an) => say('h' + id, s.hesap, an)
  };
}
