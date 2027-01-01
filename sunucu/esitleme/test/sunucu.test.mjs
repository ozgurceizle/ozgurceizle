import test from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { copyFileSync, mkdtempSync, readdirSync, rmSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { ortam, rast, cihaz, zincir, sar, kurtar } from './istemci.mjs';
import { yedekle } from '../yedekle.mjs';
import { sinirla } from '../sinir.mjs';
import { ozet } from '../bicim.mjs';

test('İstek, alan, ham hedef, saat ve tekrar', async t => {
  const { a, id, x, ac, hazirla, gonder, iste, simdi, ilerle } = await ortam(t);
  await iste(a, 'hesap', x, 'imza', { alan: 'yanlis.invalid' });
  assert.deepEqual(await ac(), { hesap: id });
  const p = hazirla(a, '/v1/anahtar');
  assert.equal((await gonder('anahtar', p)).veri.donem, 1);
  assert.equal((await gonder('anahtar', p)).veri.hata, 'tekrar');
  await iste(a, 'anahtar', undefined, 403, { alan: 'diger.invalid' });
  await iste(a, 'anahtar', undefined, 403, { id: rast() });
  await iste({ ...cihaz(), id: a.id }, 'anahtar', undefined, 403);
  await iste(a, 'zincir?sonra=0', undefined, 403, { yol: '/v1/zincir?sonra=-1' });
  const q = hazirla(a, '/v1/kayitlar', { kayitlar: [] });
  q.body += ' ';
  assert.equal((await gonder('kayitlar', q)).durum, 403);
  assert.deepEqual(await iste(a, 'anahtar', undefined, 'saat', { an: simdi() - 300001 }),
    { hata: 'saat', simdi: simdi() });
  const gelecek = hazirla(a, '/v1/anahtar', undefined, { an: simdi() + 300000 });
  assert.equal((await gonder('anahtar', gelecek)).durum, 200);
  ilerle(600000);
  assert.equal((await gonder('anahtar', gelecek)).durum, 401);
  assert.equal((await gonder('anahtar', gelecek)).veri.hata, 'tekrar');
});

test('Biçim, yinelenen alan, eğri, sarma ve kanonik kodlama', async t => {
  const { a, x, k, iste, ac } = await ortam(t);
  for (const veri of ['{', 'null', '{"__proto__":{}}', '{"yer":"a","y\\u0065r":"b"}'])
    await iste(null, 'kurtarma', veri, 'bicim');
  await iste(a, 'hesap', { ...x, fazla: 1 }, 'bicim');
  await iste(a, 'hesap', { ...x, sarmalar: sar(a) }, 'sarma-eksik');
  await iste(a, 'hesap', { ...x, sarmalar: sar(a, k, cihaz()) }, 'sarma-eksik');
  const sahte = Buffer.alloc(125);
  sahte[0] = 4;
  await iste(a, 'hesap', { ...x, sarmalar: { ...x.sarmalar, kurtarma: sahte.toString('base64url') } }, 'bicim');
  await iste(a, 'hesap', { ...x, giris: { ...x.giris, imza: rast(64) } }, 'imza');
  await ac();
  await iste(a, 'anahtar', undefined, 'bicim', { tek: 'A'.repeat(21) + 'B' });
  await iste(a, 'anahtar', undefined, 'bicim', { tek: rast(16) + '==' });
  await iste(a, 'zincir?sonra=-1&sonra=1', undefined, 'bicim');
  await iste(a, 'kayitlar', '{"kayitlar":[],"__proto__":1}', 'bicim');
});

test('Zincir yarışı, kurtarma yetkisi, çıkarma ve dönem', async t => {
  const { a, k, ilk, ac, iste, kayit, hazirla, gonder } = await ortam(t);
  await ac();
  const b = cihaz();
  const ek = zincir(k, ilk, 'ekle', { cihaz: b.acik });
  const ekle = { giris: ek, sarmalar: sar(b) };
  await iste(k, 'zincir', { ...ekle, sarmalar: sar(b, k) }, 'sarma-eksik');
  const yanit = await Promise.all([1, 2].map(() => gonder('zincir', hazirla(k, '/v1/zincir', ekle)).then(r => r.veri)));
  assert.equal(yanit.filter(r => r.bas === 1 && !r.hata).length, 1);
  assert.equal(yanit.filter(r => r.hata === 'zincir-eski').length, 1);
  assert.deepEqual((await iste(b, 'zincir?sonra=-1')).girisler, [ilk, ek]);
  for (const tur of ['cikar', 'kurtarma']) {
    const g = zincir(k, ek, tur, tur === 'cikar' ? { cikan: b.id } : { kurtarma: cihaz(true).acik });
    await iste(k, 'zincir', { giris: g, eski: rast(60), sarmalar: sar(a, k) }, 403);
  }
  await iste(k, 'hesap', undefined, 403, { method: 'DELETE' });
  const cikar = zincir(b, ek, 'cikar', { cikan: b.id });
  const don = { giris: cikar, eski: rast(60), sarmalar: sar(a, k) };
  await iste(b, 'zincir', { ...don, sarmalar: sar(k) }, 'sarma-eksik');
  await iste(b, 'zincir', don, 201);
  await iste(b, 'anahtar', undefined, 403);
  assert.deepEqual(await iste(a, 'anahtar'), { donem: 2, sarma: don.sarmalar[a.id], eskiler: { 2: don.eski } });
  await iste(a, 'kayitlar', { kayitlar: [kayit(a, rast(), 1, 2), kayit()] }, 'donem-eski');
  assert.equal((await iste(a, 'kayitlar?sonra=0&adet=1')).bas, 0);
  await iste(a, 'zincir', { ...ekle, giris: zincir(a, cikar, 'ekle', { cihaz: b.acik }) }, 'var');
  await iste(a, 'zincir', { ...don, giris: zincir(a, cikar, 'cikar', { cikan: a.id }) }, 403);
});

test('Kurtarma değişince eski kutu ve imza geçmez', async t => {
  const { a, k, x, ilk, id, iste, ac } = await ortam(t);
  await ac();
  const yeni = cihaz(true), kurtarma = kurtar();
  const giris = zincir(a, ilk, 'kurtarma', { kurtarma: yeni.acik });
  await iste(a, 'zincir', { giris, kurtarma, eski: rast(60), sarmalar: sar(a, yeni) }, 201);
  await iste(null, 'kurtarma', { yer: x.kurtarma.yer }, 'yok');
  assert.deepEqual(await iste(null, 'kurtarma', { yer: kurtarma.yer }), { hesap: id, kutu: kurtarma.kutu });
  await iste(k, 'anahtar', undefined, 403);
  assert.equal((await iste(yeni, 'anahtar')).donem, 2);
});

test('Kayıt çakışması, sayfalama, imza ve işlem geri alma', async t => {
  const { a, ac, iste, kayit } = await ortam(t, { sinirlar: { kayit: 2 } });
  await ac();
  const y = (kayitlar, d) => iste(a, 'kayitlar', { kayitlar }, d);
  const r = kayit(), b = kayit(), c = kayit(a, rast(), 2);
  await y([r, { ...b, imza: rast(64) }], 'imza');
  assert.equal((await y([r])).bas, 1);
  const { sonuc, bas } = await y([r, b, c]);
  assert.equal(bas, 2);
  assert.deepEqual(sonuc, [{ id: r.id, cakisma: { ...r, cihaz: a.id, sira: 1 } },
    { id: b.id, sira: 2 }, { id: c.id, cakisma: null }]);
  const iki = kayit(a, r.id, 2);
  await y([iki, kayit()], 507);
  assert.equal((await y([iki])).bas, 3);
  const sayfa = await iste(a, 'kayitlar?adet=1&sonra=0');
  assert.equal(sayfa.devam, true);
  assert.equal(sayfa.kayitlar[0].id, b.id);
  assert.equal((await iste(a, 'kayitlar?sonra=2&adet=1')).devam, false);
  await iste(a, 'kayitlar?sonra=0&adet=201',  undefined, 400);
  await y(Array(101).fill(r), 413);
  await y([kayit(a, rast(), 1, 1, 257)], 400);
  await y([{ ...r, kutu: 'A'.repeat(180001) }], 413);
});

test('Toplam boyut ve hız sınırları', async t => {
  const { a, ac, iste, kayit, gonder, ilerle } = await ortam(t,
    { sinirlar: { toplam: 400, ip: 5, hesap: 3 } });
  await ac();
  await iste(a, 'kayitlar', { kayitlar: [kayit(), kayit()] }, 507);
  await iste(a, 'kayitlar', { kayitlar: [kayit()] });
  await iste(a, 'anahtar', undefined, 429);
  const r = await gonder('saat');
  assert.equal(r.h.get('cache-control'), 'no-store');
  assert.equal(r.h.get('access-control-allow-origin'), '*');
  assert.equal((await gonder('saat')).h.get('retry-after'), '60');
  ilerle(60000);
  await iste(a, 'anahtar');
});

test('Vekil, CORS ve bozuk gövde', async t => {
  const { gonder } = await ortam(t, { vekil: true, sinirlar: { ip: 1 } });
  const headers = { 'CF-Connecting-IP': '::1' };
  assert.equal((await gonder('saat')).durum, 400);
  const r = await gonder('hesap', { method: 'OPTIONS', headers });
  assert.equal(r.h.get('access-control-max-age'), '86400');
  assert.equal((await gonder('saat', { headers })).durum, 429);
  assert.equal((await gonder('oda', { method: 'POST', body: Buffer.from([255]),
    headers: { 'CF-Connecting-IP': '127.0.0.1' } })).durum, 400);
});

test('Yavaş ve büyük gövde', async t => {
  const { port } = await ortam(t, { sinirlar: { bekle: 100 } });
  function dene(boy, veri, path = '/v1/oda') {
    return new Promise((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port, path, method: 'POST',
        headers: boy ? { 'Content-Length': boy } : {}, agent: false }, res => {
        res.resume();
        resolve(res.statusCode);
        req.destroy();
      });
      req.on('error', reject);
      req.write(veri);
    });
  }
  assert.equal(await dene(30, '{'), 400);
  assert.equal(await dene(3000000, '{'), 413);
  assert.equal(await dene(0, Buffer.alloc(2097153), '/v1/hesap'), 413);
  assert.equal(await dene(0, Buffer.alloc(16385)), 413);
});

test('Oda tek katılımlı, süreli ve iki taraflı', async t => {
  const { iste, ilerle } = await ortam(t);
  const ilk = rast();
  const { kod, anahtar } = await iste(null, 'oda', { ilk }, 201);
  const oku = (anahtar, d) => iste(null, 'oda/oku', { kod, anahtar }, d);
  assert.equal((await oku(anahtar)).katildi, false);
  const b = await iste(null, 'oda/katil', { kod });
  assert.equal(b.ilk, ilk);
  await iste(null, 'oda/katil', { kod }, 'oda-dolu');
  await oku(rast(), 'yetki');
  const yaz = (anahtar, veri, d) => iste(null, 'oda/yaz', { kod, anahtar, veri }, d);
  await yaz(anahtar, 'ş'.repeat(2049), 413);
  const mesaj = (c, ek) => JSON.stringify({ imza: c.acik.imza, degisim: c.acik.degisim, r: rast(), ...ek });
  const acan = mesaj(cihaz()), katilan = mesaj(cihaz(), { hesap: rast() });
  await yaz(anahtar, katilan, 400);
  for (let i = 0; i < 3; i++) {
    await yaz(b.anahtar, katilan);
    await yaz(anahtar, acan);
  }
  await yaz(anahtar, acan, 'oda-dolu');
  const m = (await oku(b.anahtar)).mesajlar;
  assert.equal(m[0].taraf, 'katilan');
  assert.equal(m[1].taraf, 'acan');
  ilerle(300000);
  await oku(anahtar, 404);
});

async function dosyali(t) {
  const dizin = mkdtempSync(join(import.meta.dirname, 'deneme-'));
  const veri = join(dizin, 'test.db');
  const istemci = await ortam(t, { veri });
  t.after(() => rmSync(dizin, { recursive: true, force: true }));
  return { veri, ...istemci };
}

test('Yeniden açma, çevrimiçi yedek, silme ve eski yedekten dönüş', async t => {
  const { veri, a, ac, iste, kayit, hazirla, gonder, kapat, basla, x, ilk } = await dosyali(t);
  await ac();
  await iste(a, 'kayitlar', { kayitlar: [kayit()] });
  const y = cihaz(true);
  const giris = zincir(a, ilk, 'kurtarma', { kurtarma: y.acik });
  await iste(a, 'zincir', { giris, kurtarma: kurtar(), eski: rast(60), sarmalar: sar(a, y) }, 201);
  const p = hazirla(a, '/v1/anahtar');
  await gonder('anahtar', p);
  await kapat();
  await basla();
  assert.equal((await gonder('anahtar', p)).veri.hata, 'tekrar');
  assert.equal((await iste(a, 'kayitlar?sonra=0&adet=2')).bas, 1);
  let yol;
  for (let i = 0; i < 15; i++) yol = yedekle(veri);
  assert.equal(readdirSync(veri + '.yedek').filter(a => a.endsWith('.db')).length, 14);
  const db = new DatabaseSync(yol, { readOnly: true });
  assert.equal(db.prepare('SELECT count(*) n FROM kayit').get().n, 1);
  db.close();
  await kapat();
  copyFileSync(yol, veri);
  await basla();
  assert.equal((await iste(a, 'anahtar')).donem, 2);
  assert.equal((await gonder('anahtar', p)).veri.hata, 'tekrar');
  await iste(a, 'hesap', undefined, 200, { method: 'DELETE' });
  await kapat();
  function bos() {
    const db = new DatabaseSync(veri, { readOnly: true });
    for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all())
      assert.equal(db.prepare('SELECT count(*) n FROM ' + name).get().n, 0, name);
    db.close();
  }
  bos();
  copyFileSync(yol, veri);
  await basla();
  await iste(a, 'anahtar', undefined, 'yetki');
  await iste(a, 'hesap', x, 'var');
  await kapat();
  bos();
  renameSync(veri + '.silinen', veri + '.eski');
  await assert.rejects(basla);
});

test('365 gün kullanılmayan hesap geri gelmez', async t => {
  const { a, ac, iste, ilerle, kapat, basla, x } = await dosyali(t);
  await ac();
  ilerle(365 * 86400000);
  await kapat();
  await basla();
  await iste(a, 'anahtar', undefined, 403);
  await iste(a, 'hesap', x, 'var');
});

test('On etkin cihaz ve geçersiz anahtar değişimi', async t => {
  const { a, ac, ilk, iste } = await ortam(t);
  await ac();
  const gecersiz = cihaz();
  const ham = Buffer.alloc(65);
  ham[0] = 4;
  gecersiz.acik.degisim = ham.toString('base64url');
  const giris = zincir(a, ilk, 'ekle', { cihaz: gecersiz.acik });
  await iste(a, 'zincir', { giris, sarmalar: sar(gecersiz) }, 400);
  let once = ilk;
  for (let i = 2; i <= 11; i++) {
    const c = cihaz();
    once = zincir(a, once, 'ekle', { cihaz: c.acik });
    await iste(a, 'zincir', { giris: once, sarmalar: sar(c) }, i <= 10 ? 201 : 507);
  }
  assert.equal((await iste(a, 'zincir?sonra=9')).bas, 9);
});

test('Kurtarma anahtarı on cihazın üstüne, yirmiye kadar ekler', async t => {
  const { a, k, ac, ilk, iste } = await ortam(t);
  await ac();
  let once = ilk;
  for (let i = 2; i <= 21; i++) {
    const c = cihaz(), kim = i <= 10 ? a : k;
    const giris = zincir(kim, once, 'ekle', { cihaz: c.acik });
    await iste(kim, 'zincir', { giris, sarmalar: sar(c) }, i <= 20 ? 201 : 507);
    if (i <= 20) once = giris;
  }
});

test('IPv6 ağı tek kişi sayılır, günlük hesap sınırı tutar', async t => {
  const { a, x, iste, gonder, ilerle } = await ortam(t, { vekil: true, sinirlar: { ip: 2, acGun: 1 } });
  const ip = adres => ({ headers: { 'CF-Connecting-IP': adres } });
  for (const [adres, durum] of [['2001:db8:1:2::1', 200], ['2001:db8:1:2:ffff::9', 200], ['2001:db8:1:2:3:4:5:6', 429],
    ['2001:db8:1:3::1', 200], ['::ffff:192.0.2.1', 200], ['::ffff:192.0.2.1', 200], ['::ffff:192.0.2.1', 429], ['::ffff:192.0.2.2', 200]])
    assert.equal((await gonder('saat', ip(adres))).durum, durum, adres);
  const ek = { 'CF-Connecting-IP': '192.0.2.9' };
  await iste(a, 'hesap', x, 201, { ek });
  ilerle(60000);
  await iste(a, 'hesap', x, 429, { ek });
  ilerle(86400000);
  await iste(a, 'hesap', x, 409, { ek });
});

test('Disk sınırında yazma durur, okuma sürer', async t => {
  const { a, ac, iste, kayit } = await ortam(t, { sinirlar: { disk: 300000 } });
  await ac();
  let durum;
  for (let i = 0; i < 100 && durum !== 507; i++)
    durum = await iste(a, 'kayitlar', { kayitlar: [kayit(a, undefined, 1, 1, 8192)] }).then(() => 200, () => 507);
  assert.equal(durum, 507);
  await iste(a, 'kayitlar', { kayitlar: [kayit()] }, 'dolu');
  assert.ok((await iste(a, 'kayitlar?sonra=0&adet=200')).kayitlar.length > 5);
});

test('Varsayılan 10.000 kayıt sınırı ve tam sayfa', async t => {
  const { a, ac, iste, kayit } = await ortam(t);
  await ac();
  for (let i = 1; i <= 100; i++) {
    const kayitlar = Array.from({ length: 100 }, () => kayit());
    const r = await iste(a, 'kayitlar', { kayitlar });
    assert.equal(r.bas, i * 100);
  }
  await iste(a, 'kayitlar', { kayitlar: [kayit()] }, 507);
  const son = await iste(a, 'kayitlar?sonra=9800&adet=200');
  assert.equal(son.kayitlar.length, 200);
  assert.equal(son.devam, false);
});

test('En büyük dolgulu kayıtlarla toplam kutu kotası', async t => {
  const { a, ac, iste, kayit } = await ortam(t);
  await ac();
  const grup = n => Array.from({ length: n }, () => kayit(a, rast(), 1, 1, 131072));
  for (let i = 0; i < 10; i++) await iste(a, 'kayitlar', { kayitlar: grup(11) });
  await iste(a, 'kayitlar', { kayitlar: grup(9) });
  await iste(a, 'kayitlar', { kayitlar: grup(1) }, 507);
  assert.equal((await iste(a, 'kayitlar?sonra=119&adet=1')).bas, 119);
});

test('Dolan sayaç yeni ağları dışarıda bırakmaz, boş istek hesap hakkı yemez', () => {
  const sinir = sinirla({ ip: 1e6, ac: 1e6 }, true);
  const gir = (ip, an = 0) => sinir.gir({ headers: { 'cf-connecting-ip': ip }, method: 'POST', url: '/v1/hesap' }, an);
  for (let i = 0; i < 40000; i++) gir('2001:db8:' + (i >> 8).toString(16) + ':' + (i & 255).toString(16) + '::1').birak();
  gir('192.0.2.1', 1).birak();
  for (let i = 0; i < 40; i++) gir('192.0.2.2', 2).birak();
});

test('Bir /48 ağı sınırsız /64 ile çoğalamaz', () => {
  const sinir = sinirla({ ip: 2 }, true);
  const gir = i => sinir.gir({ headers: { 'cf-connecting-ip': '2001:db8:1:' + i.toString(16) + '::1' }, method: 'GET', url: '/v1/saat' }, 0);
  for (let i = 0; i < 16; i++) gir(i).birak();
  assert.throws(() => gir(99), /yavas/);
});

test('Bir adresin açık istekleri ve okumadığı yanıtlar yalnız onu durdurur', () => {
  const sinir = sinirla({ acik: 2, kuyruk: 100 }, true);
  const gir = ip => sinir.gir({ headers: { 'cf-connecting-ip': ip }, method: 'GET', url: '/v1/saat' }, 0);
  const a = gir('192.0.2.1'), b = gir('192.0.2.1');
  assert.throws(() => gir('192.0.2.1'), /yavas/);
  a.yanit(100);
  assert.throws(() => b.sayfa(), /yavas/);
  gir('192.0.2.2').sayfa();
  a.birak();
  b.sayfa();
  gir('192.0.2.1');
});

test('Yarım gövdeler başka adresi durdurmaz', async t => {
  const { port, gonder } = await ortam(t, { vekil: true });
  const ac = ip => request({ host: '127.0.0.1', port, path: '/v1/oda/oku', method: 'POST', agent: false,
    headers: { 'Content-Length': 10, 'CF-Connecting-IP': ip } }).on('error', () => {});
  const acik = Array.from({ length: 64 }, () => ac('192.0.2.1'));
  acik.forEach(q => q.write('{'));
  await new Promise(r => setTimeout(r, 200));
  assert.equal((await gonder('saat', { headers: { 'CF-Connecting-IP': '192.0.2.2' } })).durum, 200);
  acik.forEach(q => q.destroy());
});

test('Sayfa bayt ile de sınırlıdır ve hiçbir kaydı atlamaz', async t => {
  const { a, ac, iste, kayit } = await ortam(t);
  await ac();
  const hepsi = Array.from({ length: 20 }, () => kayit(a, rast(), 1, 1, 131072));
  for (let i = 0; i < 20; i += 5) await iste(a, 'kayitlar', { kayitlar: hepsi.slice(i, i + 5) });
  const gelen = [];
  let sonra = 0, sayfa = 0, r;
  do {
    r = await iste(a, 'kayitlar?sonra=' + sonra + '&adet=200');
    gelen.push(...r.kayitlar.map(k => k.id));
    sonra = r.kayitlar.at(-1).sira;
    sayfa++;
  } while (r.devam);
  assert.ok(sayfa > 1);
  assert.deepEqual(gelen, hepsi.map(k => k.id));
  assert.equal((await iste(a, 'kayitlar?sonra=' + sonra + '&adet=200')).devam, false);
});

test('Silinen hesabın yeri yeniden kullanılır', async t => {
  const { a, ac, iste, kayit } = await ortam(t, { sinirlar: { disk: 1000000 } });
  await ac();
  let durum;
  for (let i = 0; i < 100 && durum !== 507; i++)
    durum = await iste(a, 'kayitlar', { kayitlar: [kayit(a, undefined, 1, 1, 32768)] }).then(() => 200, () => 507);
  assert.equal(durum, 507);
  await iste(a, 'hesap', undefined, 200, { method: 'DELETE' });
  const b = cihaz(), k = cihaz(true);
  const giris = zincir(b, null, 'ilk', { cihaz: b.acik, kurtarma: k.acik, tuz: rast(16) });
  await iste(b, 'hesap', { giris, sarmalar: sar(b, k), kurtarma: kurtar() }, 201, { id: ozet(giris.govde) });
});

test('Anahtar yenileme yalnız dönemi değiştirir', async t => {
  const { a, k, ilk, ac, iste } = await ortam(t);
  await ac();
  const g = zincir(a, ilk, 'anahtar');
  const don = { giris: g, eski: rast(60), sarmalar: sar(a, k) };
  await iste(k, 'zincir', { ...don, giris: zincir(k, ilk, 'anahtar') }, 403);
  await iste(a, 'zincir', { ...don, sarmalar: sar(a) }, 'sarma-eksik');
  await iste(a, 'zincir', don, 201);
  assert.deepEqual(await iste(a, 'anahtar'), { donem: 2, sarma: don.sarmalar[a.id], eskiler: { 2: don.eski } });
});
