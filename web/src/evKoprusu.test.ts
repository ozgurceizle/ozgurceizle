// @ts-expect-error node türleri yok (bkz. esitle/cekirdek.test.ts)
import {createHash, createHmac} from 'node:crypto';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import type * as Kopru from './evKoprusu';

const ANAHTAR = 'a'.repeat(64);
const TV = '0a1b';
const KAYIT = 'ozgurceizle.kopru.v1';
type Yanit = [durum: number, govde: unknown] | 'ag' | 'asili';
/** Köprü rolündeki adresler anahtarı bildiğini kanıtlar; öteki cihazlar kanıtlayamaz. */
let kopruler: string[];
const kanit = (sayi: string, ip: string) => createHmac('sha256', createHash('sha256').update(ANAHTAR).digest())
  .update(`ozgurceizle-kopru|${sayi}|${ip}`).digest('hex');
let cevap: (yol: string, ip: string, istek: RequestInit) => Yanit;
let istekler: {yol: string; ip: string; baslik: Record<string, string>; govde: any}[];
let k: typeof Kopru;

beforeEach(async () => {
  vi.useFakeTimers();
  vi.resetModules();
  localStorage.clear();
  istekler = [];
  kopruler = ['10.0.0.5'];
  vi.stubGlobal('fetch', vi.fn((adres: string, istek: RequestInit) => new Promise((tamam, olmadi) => {
    const {hostname: ip, pathname: yol} = new URL(adres);
    istekler.push({yol, ip, baslik: istek.headers as Record<string, string>, govde: istek.body && JSON.parse(istek.body as string)});
    istek.signal?.addEventListener('abort', () => olmadi(new Error('kesildi')));
    let y = cevap(yol, ip, istek);
    if (yol === '/ev/tani' && y[0] === 200) y = [200, {kanit: kopruler.includes(ip) ? kanit(istekler.at(-1)!.govde.sayi, ip) : 'f'.repeat(64)}];
    if (y === 'asili') return;
    if (y === 'ag') return olmadi(new TypeError('Failed to fetch'));
    tamam({ok: y[0] < 400, text: async () => typeof y[1] === 'string' ? y[1] : JSON.stringify(y[1])});
  })));
  k = await import('./evKoprusu');
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

const hata = (kod: string, ek = {}) => ({hata: {kod, mesaj: kod, ...ek}});
const bagla = (ip = '10.0.0.5') => {
  localStorage.setItem(KAYIT, JSON.stringify({ip, ad: 'Bilgisayar', tvId: TV, anahtar: ANAHTAR}));
  k.kopruyuBaslat(async () => ['10.0.0.3']);
};

describe('adresler', () => {
  it('yalnız yerel ağ adresi kabul edilir', () => {
    for (const ip of ['10.1.2.3', '172.16.0.1', '172.31.9.9', '192.168.1.20', '127.0.0.1']) expect(k.yerelIpMi(ip), ip).toBe(true);
    for (const ip of ['8.8.8.8', '172.32.0.1', '192.169.1.1', '192.168.1.256', '192.168.1', '192.168.1.1.1', 'localhost', '']) expect(k.yerelIpMi(ip), ip).toBe(false);
  });
  it('TV’nin ağı yakından uzağa, kendisi olmadan taranır', () => {
    const liste = k.taranacaklar(['192.168.1.20'], '192.168.1.90');
    expect(liste.slice(0, 4)).toEqual(['192.168.1.90', '192.168.1.21', '192.168.1.19', '192.168.1.22']);
    expect(liste).toHaveLength(253);
    expect(liste).not.toContain('192.168.1.20');
    expect(k.taranacaklar(['8.8.8.8', '127.0.0.1'])).toEqual([]);
  });
});

describe('keşif', () => {
  it('yalnız Özgürce İzle sayılır, uyuşmayan sürüm belirtilir', async () => {
    cevap = (_, ip) => ip.endsWith('.1') ? [200, {urun: 'yazici'}] : ip.endsWith('.2') ? [200, {urun: 'ozgurceizle', surum: 2, ad: 'Telefon'}]
      : ip.endsWith('.3') ? [200, {urun: 'ozgurceizle', surum: 1, ad: 'Bilgisayar'}] : 'ag';
    const bulunan: Kopru.Bulunan[] = [];
    await k.tara(['10.0.0.1', '10.0.0.2', '10.0.0.3', '10.0.0.4'], b => bulunan.push(b));
    expect(bulunan).toEqual([{ip: '10.0.0.2', ad: 'Telefon', uyumsuz: true}, {ip: '10.0.0.3', ad: 'Bilgisayar'}]);
  });
  it('aynı anda en çok 16 adres yoklanır, yanıt vermeyen 800 ms’de bırakılır', async () => {
    cevap = () => 'asili';
    const bitti = k.tara(k.taranacaklar(['10.0.0.3']), () => undefined);
    await vi.advanceTimersByTimeAsync(700);
    expect(istekler).toHaveLength(16);
    await vi.advanceTimersByTimeAsync(200);
    expect(istekler).toHaveLength(32);
    await vi.advanceTimersByTimeAsync(20_000);
    await bitti;
  });
});

describe('köprünün verdiği sayfa', () => {
  const sayfa = (adres: string) => vi.stubGlobal('location', new URL(adres));
  const sayfadaYukle = async (adres: string) => {
    sayfa(adres);
    vi.resetModules();
    const modu = await import('./kopruModu');
    return {modu, istemci: await modu.kopruIstemcisi(), api: (await import('./api')).api};
  };

  it('eşlenir, komutu sayfanın adresine yollar', async () => {
    cevap = yol => yol === '/ev/kim' ? [200, {urun: 'ozgurceizle', surum: 1, ad: 'Telefon'}]
      : yol === '/ev/esle/bitir' ? [200, {anahtar: ANAHTAR, tvId: TV}]
      : yol === '/ev/cagir' ? [200, {sonuc: [{id: 'a'}]}] : [200, {tamam: true}];
    const {istemci, api} = await sayfadaYukle('http://10.0.0.5:47330/');
    const bulunan = (await istemci.sayfaKoprusu())!;
    expect(bulunan).toEqual({ip: '10.0.0.5', ad: 'Telefon'});
    // POST: tarayıcı `Origin` ekler, köprü bunu başka sitelerin isteklerinden ayrı sayar.
    expect(istekler[0]).toMatchObject({yol: '/ev/kim', govde: {}});
    await istemci.esleBitir(bulunan, 'x', '123456');
    await expect(api.providers()).resolves.toEqual([{id: 'a'}]);
    // İzin listesinde olmayan komut köprüye hiç sorulmaz.
    await expect(api.panicShortcut()).resolves.toBeNull();
    expect(istekler.filter(i => i.yol === '/ev/cagir')).toHaveLength(1);
    expect(new Set(istekler.map(i => i.ip))).toEqual(new Set(['10.0.0.5']));
  });
  it('köprü gidince ağı taramaz, başka adresin kaydını kullanmaz', async () => {
    cevap = () => 'ag';
    localStorage.setItem(KAYIT, JSON.stringify({ip: '10.0.0.5', ad: 'Telefon', tvId: TV, anahtar: ANAHTAR}));
    const {istemci} = await sayfadaYukle('http://10.0.0.5:47330/');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(istemci.kopruDurumu()).toBe('kopuk');
    expect(new Set(istekler.map(i => i.ip))).toEqual(new Set(['10.0.0.5']));
    const baska = await sayfadaYukle('http://10.0.0.6:47330/');
    expect(baska.istemci.kopruDurumu()).toBe('eslesmemis');
  });
  it('iPad kendini dokunmatik Mac olarak bildirir, öbürleri boş gövde yollar', async () => {
    cevap = () => [200, {istek: 'x', hane: 6, sureSn: 120, kalanDeneme: 5}];
    await k.esleBasla('10.0.0.5');
    vi.stubGlobal('navigator', {userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', maxTouchPoints: 5});
    await k.esleBasla('10.0.0.5');
    expect(istekler.map(i => i.govde)).toEqual([{}, {dokunmatik: true}]);
  });
});

describe('bağlantı', () => {
  it('doğru kodla anahtar saklanır, hatanın ayrıntısı taşınır', async () => {
    cevap = () => [403, hata('kod_yanlis', {kalanDeneme: 4})];
    await expect(k.esleBitir({ip: '10.0.0.5', ad: 'Telefon'}, 'x', '000000')).rejects.toMatchObject({kod: 'kod_yanlis', kalanDeneme: 4});
    expect(k.kopruDurumu()).toBe('eslesmemis');
    cevap = () => [200, {anahtar: ANAHTAR, tvId: TV, ad: 'TV'}];
    await k.esleBitir({ip: '10.0.0.5', ad: 'Telefon'}, 'x', '123456');
    expect(k.kopruDurumu()).toBe('bagli');
    expect(JSON.parse(localStorage.getItem(KAYIT)!)).toEqual({ip: '10.0.0.5', ad: 'Telefon', tvId: TV, anahtar: ANAHTAR});
  });
  it('komut sözleşmedeki biçimde gider, sonucu döner', async () => {
    cevap = yol => yol === '/ev/cagir' ? [200, {sonuc: [1]}] : [200, {tamam: true}];
    bagla();
    await expect(k.kopruCagir('search_media', {query: 'a'})).resolves.toEqual([1]);
    expect(istekler.find(i => i.yol === '/ev/cagir')).toMatchObject({ip: '10.0.0.5',
      baslik: {Authorization: 'Bearer ' + ANAHTAR, 'Content-Type': 'application/json'}, govde: {komut: 'search_media', veri: {query: 'a'}}});
  });
  it('köprü kapanınca istek bekler, gelince kendiliğinden tamamlanır', async () => {
    cevap = () => 'ag';
    bagla();
    const sonuc = k.kopruCagir('get_popular');
    await vi.advanceTimersByTimeAsync(3_000);
    expect(k.kopruDurumu()).toBe('kopuk');
    cevap = yol => yol === '/ev/cagir' ? [200, {sonuc: 'geldi'}] : [200, {tamam: true}];
    await vi.advanceTimersByTimeAsync(5_000);
    await expect(sonuc).resolves.toBe('geldi');
  });
  it('komutun kendi hatası yinelenmez', async () => {
    cevap = yol => yol === '/ev/cagir' ? [502, hata('komut_hatasi')] : [200, {tamam: true}];
    bagla();
    await expect(k.kopruCagir('get_popular')).rejects.toMatchObject({kod: 'komut_hatasi'});
    expect(istekler.filter(i => i.yol === '/ev/cagir')).toHaveLength(1);
  });
  it('öteki cihazdan kaldırılan TV anahtarı unutur', async () => {
    cevap = () => [401, hata('anahtar_gecersiz')];
    bagla();
    await vi.advanceTimersByTimeAsync(10);
    expect(k.kopruDurumu()).toBe('eslesmemis');
    expect(k.baskasiCikardi()).toBe(true);
    expect(localStorage.getItem(KAYIT)).toBeNull();
  });
  it('kullanıcı ayrılınca köprüye ulaşılamasa da anahtar silinir', async () => {
    cevap = () => [200, {tamam: true}];
    bagla();
    cevap = () => 'ag';
    await k.ayril();
    expect(localStorage.getItem(KAYIT)).toBeNull();
    expect(k.baskasiCikardi()).toBe(false);
  });
  it('köprünün adresi değişince bulunur; anahtar kanıtlamayan cihaza gitmez', async () => {
    localStorage.setItem('liste', JSON.stringify([{poster: 'http://10.0.0.5:47330/img?k=0a1b.99&u=http%3A%2F%2F10.0.0.5%3A47330%2F'}, 'http://127.0.0.1:9/x']));
    kopruler = ['10.0.0.9'];
    cevap = (yol, ip) => ip === '10.0.0.9' ? [200, yol === '/ev/kim' ? {urun: 'ozgurceizle', surum: 1, ad: 'Bilgisayar'} : {tamam: true}]
      : ip === '10.0.0.8' ? [200, {urun: 'ozgurceizle', surum: 1, ad: 'Bilgisayar'}] : 'ag';
    bagla();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(k.kopruDurumu()).toBe('bagli');
    expect(k.kopruKaydi()?.ip).toBe('10.0.0.9');
    expect(istekler.some(i => i.ip === '10.0.0.8' && i.baslik.Authorization)).toBe(false);
    expect(localStorage.getItem('liste')).toBe(JSON.stringify([{poster: 'http://10.0.0.9:47330/img?k=0a1b.99&u=http%3A%2F%2F10.0.0.5%3A47330%2F'}, 'http://127.0.0.1:9/x']));
  });
  it('kayıtlı adrese geçen başka cihaz anahtarı alamaz', async () => {
    kopruler = [];
    cevap = () => [200, {tamam: true}];
    bagla();
    const sonuc = k.kopruCagir('get_popular');
    await vi.advanceTimersByTimeAsync(20_000);
    expect(k.kopruDurumu()).toBe('kopuk');
    await k.ayril();
    expect(istekler.some(i => i.baslik.Authorization)).toBe(false);
    void sonuc.catch(() => undefined);
  });
  it('kanıt bir dakikada bir yenilenir, her istekte sorulmaz', async () => {
    cevap = yol => yol === '/ev/cagir' ? [200, {sonuc: 1}] : [200, {tamam: true}];
    bagla();
    const say = () => istekler.filter(i => i.yol === '/ev/tani').length;
    await Promise.all([k.kopruCagir('a'), k.kopruCagir('b')]);
    expect(say()).toBe(1);
    await vi.advanceTimersByTimeAsync(61_000);
    kopruler = [];
    const once = istekler.length;
    void k.kopruCagir('c').catch(() => undefined);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(istekler.slice(once).some(i => i.baslik.Authorization)).toBe(false);
  });
  it('yeniden eşlenince eski imzalı afişler sitedeki adrese döner', async () => {
    localStorage.setItem('liste', JSON.stringify([
      'http://10.0.0.5:47330/img?k=ff.1&u=https%3A%2F%2Fsite.example%2Fa.jpg&r=x', 'http://10.0.0.5:47330/img?k=ff.1&u=javascript%3A1',
      'http://10.0.0.5:47330/img?k=0a1b.2&u=https%3A%2F%2Fsite.example%2Fb.jpg']));
    cevap = () => [200, {anahtar: ANAHTAR, tvId: TV}];
    await k.esleBitir({ip: '10.0.0.5', ad: 'Telefon'}, 'x', '123456');
    expect(JSON.parse(localStorage.getItem('liste')!)).toEqual(['https://site.example/a.jpg', '',
      'http://10.0.0.5:47330/img?k=0a1b.2&u=https%3A%2F%2Fsite.example%2Fb.jpg']);
  });
  it('Rust tarafıyla aynı kanıtı hesaplar', () => {
    expect(kanit('00112233445566778899aabbccddeeff', '10.0.0.5')).toBe('ffee4d1484cf825d831f7be4893a428a79a152a8d9785a91729d1e7f398578f4');
  });
  it('bozuk ya da yerel olmayan kayıt kullanılmaz', () => {
    cevap = () => 'ag';
    for (const ham of ['{', JSON.stringify({ip: '8.8.8.8', ad: 'Telefon', tvId: TV, anahtar: ANAHTAR})]) {
      localStorage.setItem(KAYIT, ham);
      k.kopruyuBaslat(async () => []);
      expect(k.kopruKaydi()).toBeNull();
    }
    expect(istekler).toEqual([]);
  });
});
