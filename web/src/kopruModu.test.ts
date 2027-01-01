import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

const ac = async (adres: string, ua = '', dokunma = 0) => {
  vi.resetModules();
  vi.stubGlobal('location', Object.assign(new URL(adres), {replace: vi.fn()}));
  vi.stubGlobal('navigator', {userAgent: ua, maxTouchPoints: dokunma});
  return import('./kopruModu');
};
const KOPRU = 'http://192.168.1.5:47330/';

beforeEach(() => localStorage.clear());
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
});

describe('köprü modu', () => {
  it('yalnız köprünün verdiği sayfada açıktır', async () => {
    for (const adres of [KOPRU, 'http://10.0.0.2:47330/?tv', 'http://172.20.0.1:47330/', 'http://127.0.0.1:47330/']) {
      expect((await ac(adres)).kopruModu(), adres).toBe(true);
    }
    for (const adres of ['http://localhost:1420/', 'http://127.0.0.1:1420/', 'https://192.168.1.5:47330/', 'http://8.8.8.8:47330/',
      'http://172.32.0.1:47330/', 'http://10.kotu.example:47330/', 'http://tauri.localhost/', 'https://ozgurceizle.github.io/']) {
      const m = await ac(adres);
      expect([m.kopruModu(), m.kopruyleCalisir()], adres).toEqual([false, false]);
    }
  });
  it('Tauri içinde ve TV paketinde kapalıdır', async () => {
    vi.stubEnv('VITE_TV_PAKET', 'webos');
    const paket = await ac(KOPRU);
    expect([paket.kopruModu(), paket.kopruyleCalisir()]).toEqual([false, true]);
    vi.unstubAllEnvs();
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
    expect((await ac(KOPRU)).kopruModu()).toBe(false);
  });
});

describe('arayüz', () => {
  it('cihaza göre seçilir', async () => {
    const tv = ['Mozilla/5.0 (Windows NT 10.0; Xbox; Xbox One) Edg/126', 'Mozilla/5.0 (PlayStation; PlayStation 5/9.00)',
      'Mozilla/5.0 (Web0S; Linux/SmartTV)', 'Mozilla/5.0 (SMART-TV; Linux; Tizen 6.0)', 'Mozilla/5.0 (Linux; Android 9; AFTMM) Silk/120',
      'Mozilla/5.0 (X11; Linux x86_64) Silk/120', 'Mozilla/5.0 (Linux) Hisense VIDAA/7.0'];
    for (const ua of tv) expect((await ac(KOPRU, ua)).kopruArayuzu(), ua).toBe('tv');
    const tel: [string, number][] = [['Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X)', 5], ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 5],
      ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/126', 0], ['Mozilla/5.0 (X11; CrOS x86_64) Chrome/126', 0],
      ['Mozilla/5.0 (Linux; Android 11; KFTRWI) Silk/120', 10], ['Mozilla/5.0 (X11; Linux aarch64) CrKey/1.56', 5]];
    for (const [ua, dokunma] of tel) expect((await ac(KOPRU, ua, dokunma)).kopruArayuzu(), ua).toBe('tel');
  });
  it('adresteki seçim kalıcıdır, öbür arayüze geçilebilir', async () => {
    expect((await ac(KOPRU + '?tv')).kopruArayuzu()).toBe('tv');
    const m = await ac(KOPRU);
    expect(m.kopruArayuzu()).toBe('tv');
    m.arayuzSec('tel');
    expect(location.replace).toHaveBeenCalledWith('/?tel');
    expect((await ac(KOPRU + '?tel', 'Xbox')).kopruArayuzu()).toBe('tel');
    expect((await ac(KOPRU, 'Xbox')).kopruArayuzu()).toBe('tel');
  });
  it('depolama kapalıyken de adres geçerlidir', async () => {
    const m = await ac(KOPRU + '?tv');
    vi.stubGlobal('localStorage', {getItem() { throw new Error(); }, setItem() { throw new Error(); }});
    expect(m.kopruArayuzu()).toBe('tv');
  });
});
