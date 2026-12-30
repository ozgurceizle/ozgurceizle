import { randomBytes, createHash, createECDH, generateKeyPairSync, sign } from 'node:crypto';
import assert from 'node:assert/strict';
import { baslat } from '../sunucu.mjs';

export const rast = (n = 32) => randomBytes(n).toString('base64url');
const h = x => createHash('sha256').update(x).digest();
const b64 = x => h(x).toString('base64url');
const alan = 'ornek.invalid';

function nokta() {
  return createECDH('prime256v1').generateKeys();
}

export function cihaz(kurtar = false) {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const imza = publicKey.export({ type: 'spki', format: 'der' }).subarray(-65);
  const degisim = nokta();
  const id = kurtar ? 'kurtarma' : h(Buffer.concat([imza, degisim])).subarray(0, 16).toString('base64url');
  const acik = { imza: imza.toString('base64url'), degisim: degisim.toString('base64url') };
  if (!kurtar) acik.id = id;
  function imzala(...dizi) {
    return sign('sha256', Buffer.from('ozgurceizle-esitleme/v1/' + dizi.join('\n')),
      { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url');
  }
  return { id, acik, imzala };
}

export const sar = (...liste) => Object.fromEntries(liste.map(c => [c.id,
  Buffer.concat([nokta(), randomBytes(60)]).toString('base64url')]));

export function zincir(c, once, tur, ek) {
  const govde = JSON.stringify({ v: 1, sira: once ? JSON.parse(once.govde).sira + 1 : 0,
    onceki: once ? b64(once.govde) : '', tur, kim: c.id, zaman: Date.now(),
    ...(tur === 'ekle' ? {} : { taahhut: rast() }), ...ek });
  return { govde, imza: c.imzala('zincir', govde) };
}

export const kurtar = () => ({ yer: rast(), kutu: rast(500) });

/** @param {import('node:test').TestContext} t @param {object} [ayar] */
export async function ortam(t, ayar = {}) {
  let an = Date.now();
  const simdi = () => an;
  const a = cihaz(), k = cihaz(true);
  const ilk = zincir(a, null, 'ilk', { cihaz: a.acik, kurtarma: k.acik, tuz: rast(16) });
  const id = b64(ilk.govde);
  const x = { giris: ilk, sarmalar: sar(a, k), kurtarma: kurtar() };
  let s;
  async function basla() {
    s = await baslat({ veri: ':memory:', alan, simdi, ...ayar });
  }
  await basla();
  t.after(() => s.kapat());
  function hazirla(c, yol, veri, sec = {}) {
    const body = typeof veri === 'string' ? veri : JSON.stringify(veri);
    const method = sec.method ?? (body === undefined ? 'GET' : 'POST');
    const headers = { 'Content-Type': 'application/json', ...sec.ek };
    if (c) {
      const zaman = String(sec.an ?? an), tek = sec.tek ?? rast(16), hesap = sec.id ?? id;
      Object.assign(headers, { 'X-Oz-Hesap': hesap, 'X-Oz-Cihaz': c.id, 'X-Oz-Zaman': zaman,
        'X-Oz-Tek': tek, 'X-Oz-Imza': c.imzala('istek', sec.alan ?? alan, method,
          sec.yol ?? yol, b64(body ?? ''), hesap, c.id, zaman, tek) });
    }
    return { body, method, headers };
  }
  async function gonder(yol, istek) {
    const r = await fetch('http://127.0.0.1:' + s.port + '/v1/' + yol, istek);
    return { durum: r.status, veri: r.status === 204 ? null : await r.json(), h: r.headers };
  }
  async function iste(c, yol, veri, bekle = 200, sec) {
    const r = await gonder(yol, hazirla(c, '/v1/' + yol, veri, sec));
    if (typeof bekle === 'string') assert.equal(r.veri.hata, bekle);
    else assert.equal(r.durum, bekle, r.veri?.hata);
    return r.veri;
  }
  function kayit(c = a, ad = rast(), surum = 1, donem = 1, boy = 256) {
    const kutu = rast(boy + 28);
    return { id: ad, surum, donem, kutu,
      imza: c.imzala('kayit-imza', id, ad, donem, surum, b64(kutu)) };
  }
  return { a, k, ilk, id, x, hazirla, gonder, iste, kayit, basla, simdi,
    ilerle: ms => { an += ms; }, kapat: () => s.kapat(), port: s.port,
    ac: () => iste(a, 'hesap', x, 201) };
}
