import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { denetle, Hata } from './bicim.mjs';
import { depoAc } from './depo.mjs';
import { sinirla } from './sinir.mjs';
import { isle } from './uclar.mjs';

const ust = 2 * 1024 ** 2;
/** Zincir ve kayıt dışındaki uçların gövdesi birkaç kilobayttır. */
const buyukUclar = ['/v1/hesap', '/v1/zincir', '/v1/kayitlar'];
const kucuk = 16 * 1024;
/** Yanıt bu sürede okunmazsa bağlantı kesilir. */
const YANIT_SURESI = 60000;
const bildir = () => console.error('Eşitleme işlemi tamamlanamadı.');

/** @param {import('node:http').IncomingMessage} req @param {number} sure @param {number} ust
 * @returns {Promise<Buffer>} */
function oku(req, sure, ust) {
  return new Promise((resolve, reject) => {
    let n = 0;
    let veri = Buffer.alloc(0);
    const saat = setTimeout(() => bitir(new Hata(400, 'bicim')), sure);
    function bitir(hata) {
      clearTimeout(saat);
      req.off('error', kes);
      req.off('data', al);
      req.off('end', son);
      req.off('close', kes);
      if (hata) {
        req.pause();
        reject(hata);
      } else resolve(veri.subarray(0, n));
    }
    function al(b) {
      const son = n + b.length;
      if (son > ust) return bitir(new Hata(413, 'buyuk'));
      if (son > veri.length) {
        const buyuk = Buffer.allocUnsafe(Math.min(ust, Math.max(son, 4096, veri.length * 2)));
        veri.copy(buyuk, 0, 0, n);
        veri = buyuk;
      }
      b.copy(veri, n);
      n = son;
    }
    const son = () => bitir();
    const kes = () => bitir(new Hata(400, 'bicim'));
    req.on('error', kes);
    req.once('close', kes);
    req.once('end', son);
    req.on('data', al);
  });
}

/** @typedef {{ip?:number,hesap?:number,ac?:number,oda?:number,bekle?:number,acik?:number,kuyruk?:number,kayit?:number,toplam?:number}} Sinirlar */
/** @param {{veri:string,alan:string,port?:number,adres?:string,simdi?:()=>number,sinirlar?:Sinirlar,vekil?:boolean}} ayar */
export async function baslat({ veri, alan, port = 0, adres = '127.0.0.1',
  simdi = Date.now, sinirlar = {}, vekil = false }) {
  denetle(typeof veri === 'string' && veri && typeof alan === 'string' && alan && !/\s/.test(alan));
  const sinir = sinirla(sinirlar, vekil);
  const depo = depoAc(veri, simdi());
  const sunucu = createServer({ headersTimeout: 10000, requestTimeout: 0,
    connectionsCheckingInterval: 1000, maxHeaderSize: 8192 }, async (req, res) => {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Strict-Transport-Security', 'max-age=31536000');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Oz-Hesap, X-Oz-Cihaz, X-Oz-Zaman, X-Oz-Tek, X-Oz-Imza');
    res.setHeader('Access-Control-Max-Age', '86400');
    try {
      const g = sinir.gir(req, simdi());
      res.once('close', g.birak);
      const buyuk = req.method === 'POST' && buyukUclar.includes(req.url);
      const sinirBoy = buyuk ? ust : kucuk;
      denetle(Number(req.headers['content-length'] ?? 0) <= sinirBoy, 413, 'buyuk');
      const b = await oku(req, buyuk ? sinir.s.bekle : Math.min(sinir.s.bekle, 5000), sinirBoy);
      if (req.method === 'OPTIONS') {
        res.writeHead(204).end();
        return;
      }
      if (req.url.startsWith('/v1/kayitlar')) g.sayfa();
      const sonuc = isle(depo, req, b, alan, simdi(), sinir);
      res.statusCode = req.method === 'POST' && ['/v1/hesap', '/v1/zincir', '/v1/oda'].includes(req.url) ? 201 : 200;
      if (req.method === 'POST' && req.url === '/v1/hesap') g.acildi();
      const metin = JSON.stringify(sonuc);
      g.yanit(Buffer.byteLength(metin));
      const saat = setTimeout(() => res.destroy(), YANIT_SURESI);
      res.once('close', () => clearTimeout(saat));
      res.end(metin);
    } catch (e) {
      if (!(e instanceof Hata)) {
        bildir();
        e = new Hata(e?.errcode === 13 ? 507 : 500, e?.errcode === 13 ? 'dolu' : 'ic');
      }
      if (!req.complete) res.setHeader('Connection', 'close');
      if (e.durum === 429) res.setHeader('Retry-After', '60');
      res.statusCode = e.durum;
      res.end(JSON.stringify(e.yanit));
    }
  });
  sunucu.maxConnections = 256;
  sunucu.maxRequestsPerSocket = 200;
  sunucu.setTimeout(30000);
  try {
    await new Promise((resolve, reject) => {
      sunucu.once('error', reject);
      sunucu.listen(port, adres, () => {
        sunucu.off('error', reject);
        resolve();
      });
    });
  } catch (e) {
    depo.kapat();
    throw e;
  }
  sunucu.on('error', bildir);
  const bakim = setInterval(() => {
    try { depo.temizle(simdi()); } catch { bildir(); }
  }, 60000);
  let kapanis;
  function kapat() {
    return kapanis ??= new Promise(resolve => {
      clearInterval(bakim);
      sunucu.close(resolve);
    }).then(() => depo.kapat());
  }
  return { port: sunucu.address().port, kapat };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.umask(0o077);
  const e = process.env;
  try {
    denetle(['0', '1', 'true', 'false', undefined].includes(e.ESITLEME_VEKIL));
    const sunucu = await baslat({ veri: e.ESITLEME_VERI, alan: e.ESITLEME_ALAN,
      port: Number(e.ESITLEME_PORT ?? 8787), adres: e.ESITLEME_ADRES,
      vekil: ['1', 'true'].includes(e.ESITLEME_VEKIL) });
    const dur = () => sunucu.kapat().catch(() => { bildir(); process.exitCode = 1; });
    process.once('SIGTERM', dur);
    process.once('SIGINT', dur);
  } catch {
    bildir();
    process.exitCode = 1;
  }
}
