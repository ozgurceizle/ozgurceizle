/** Köprünün verdiği sayfada ortak modüllerin davranışı: gizlenen özellikler ve güvenli bağlam isteyen yollar. */
import {afterEach, beforeEach, expect, it, vi} from 'vitest';

const kopruden = (ua = 'Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit/537.36 Chrome/126 Safari/537.36') => {
  vi.resetModules();
  vi.stubGlobal('location', Object.assign(new URL('http://192.0.2.10:47330/'), {hostname: '192.168.1.5'}));
  vi.stubGlobal('navigator', {userAgent: ua, maxTouchPoints: 5});
};

beforeEach(() => localStorage.clear());
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetModules();
  document.body.replaceChildren();
});

it('köprünün sunmadığı özellikler yalnız onun sayfasında kapalıdır', async () => {
  expect((await import('./kopruModu')).ozellikVar('indirme')).toBe(true);
  kopruden();
  const {ozellikVar} = await import('./kopruModu');
  expect([ozellikVar('indirme'), ozellikVar('iptv'), ozellikVar('yayinla')]).toEqual([false, false, false]);
});

it('Android tablet köprü sayfasında TV sayılmaz', async () => {
  kopruden();
  const tv = await import('./tv');
  expect([tv.isTv, tv.isTvForced, tv.isAndroid]).toEqual([false, false, true]);
});

it('saklı IPTV listesi ve TV düzeni köprü sayfasında kullanılmaz', async () => {
  localStorage.setItem('ozgurceizle.iptv.v1', JSON.stringify({lists: [{id: 'a', name: 'A', kind: 'm3u', url: 'https://ornek.test/a.m3u'}], showPublic: false}));
  localStorage.setItem('ozgurceizle.settings.v1', JSON.stringify({tvLayout: true}));
  kopruden();
  expect((await import('./iptvStore')).getIptvConfig()).toMatchObject({lists: [], showPublic: true});
  expect((await import('./settings')).getSettings().tvLayout).toBe(false);
});

it('PIN özeti crypto.subtle olmadan da eskisiyle aynıdır', async () => {
  vi.stubGlobal('crypto', {getRandomValues: crypto.getRandomValues.bind(crypto)});
  const {hashPin} = await import('./profiles');
  // SHA-256('ozgurceizle:' + PIN)
  expect(await hashPin('1234')).toBe('91747b602af7b2d2914c8d8cbb76b60fcf9f7301b6ca57a4dad375f937138918');
  expect(await hashPin('00000000')).toBe('89848b4175fadd309c07f7294e494dc2e3940b24e160502486956f4acc43f877');
});

it('hesap, şifreleme yoksa köprü sayfasında hiç görünmez', async () => {
  vi.stubEnv('VITE_ESITLEME_SUNUCU', 'https://esitleme.test');
  kopruden();
  vi.stubGlobal('crypto', {});
  expect((await import('./esitle/baslat')).esitlemeVar).toBe(false);
  vi.resetModules();
  vi.stubGlobal('crypto', {subtle: {}});
  expect((await import('./esitle/baslat')).esitlemeVar).toBe(true);
});

it('TMDB köprü sayfasında doğrudan sorulur, hata adresi sızdırmaz', async () => {
  kopruden();
  const istek = vi.fn(async (_: string) => new Response('{"id":1}'));
  vi.stubGlobal('fetch', istek);
  const {tmdb} = await import('./artwork');
  expect(await tmdb('/movie/1', {language: 'tr-TR', bos: undefined})).toEqual({id: 1});
  const adres = new URL(istek.mock.calls[0]![0]);
  expect([adres.origin + adres.pathname, adres.searchParams.get('language'), adres.searchParams.has('bos')])
    .toEqual(['https://api.themoviedb.org/3/movie/1', 'tr-TR', false]);
  istek.mockResolvedValue(new Response('', {status: 404}));
  await expect(tmdb('/movie/2', {})).rejects.toThrow(/^TMDB 404$/);
});

it('pano yokken eski kopyalama komutu açık pencerenin içinde çalışır', async () => {
  vi.stubGlobal('navigator', {userAgent: '', maxTouchPoints: 0});
  const pencere = document.createElement('dialog');
  pencere.setAttribute('open', '');
  document.body.append(pencere);
  let secili = '';
  document.execCommand = vi.fn(() => {
    secili = pencere.querySelector('textarea')?.value ?? '';
    return true;
  });
  const {panoyaYaz} = await import('./pano');
  expect(await panoyaYaz('kurtarma')).toBe(true);
  expect([secili, document.querySelector('textarea')]).toEqual(['kurtarma', null]);
});
