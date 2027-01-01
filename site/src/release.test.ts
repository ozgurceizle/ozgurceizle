import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {RELEASES_URL, detectPlatform, loadDownloadPlan, planDownloads} from './release';
import type {DownloadPlan, Platform} from './release';

const desktop = (v: string) => [
  `Ozgurceizle-${v}-1.x86_64.rpm`,
  `Ozgurceizle_${v}_aarch64.dmg`,
  `Ozgurceizle_${v}_amd64.AppImage`,
  `Ozgurceizle_${v}_amd64.deb`,
  `Ozgurceizle_${v}_x64-setup.exe`,
  `Ozgurceizle_${v}_x64.dmg`,
  `Ozgurceizle_${v}_x64_en-US.msi`,
];
const arm = (v: string) => [
  `Ozgurceizle-${v}-1.aarch64.rpm`,
  `Ozgurceizle_${v}_aarch64.AppImage`,
  `Ozgurceizle_${v}_arm64-setup.exe`,
  `Ozgurceizle_${v}_arm64.deb`,
];
const android = (v: string) => ['arm', 'arm64', 'universal', 'x86', 'x86_64'].map(abi => `Ozgurceizle-Android-${abi}-v${v}.apk`);
const all = (v: string) => [...desktop(v), ...android(v)];

const release = (v: string, names: string[], extra: object = {}) => ({
  tag_name: `v${v}`,
  draft: false,
  prerelease: false,
  assets: names.map(name => ({name, state: 'uploaded', browser_download_url: `https://dl/v${v}/${name}`})),
  ...extra,
});
const urls = (plan: DownloadPlan, platform: Platform) => plan.downloads.find(d => d.platform === platform)!.links.map(l => l.url);
const allUrls = (plan: DownloadPlan) => plan.downloads.flatMap(d => d.links.map(l => l.url));

describe('planDownloads', () => {
  it('içinde eski sürümlerin dosyaları kalmış sürümden yalnızca kendi dosyalarını verir', () => {
    // v3.0.0'ın bozuk hâli: GitHub dosyaları ada göre sıralar, 2.5.2 ve 2.9.0 önce gelir.
    const names = [...all('3.0.0'), ...desktop('2.9.0'), 'Ozgurceizle_2.5.2_x64-setup.exe', 'Ozgurceizle_2.5.2_x64_en-US.msi'];
    const plan = planDownloads([release('3.0.0', names.sort())]);
    expect(plan.version).toBe('3.0.0');
    expect(urls(plan, 'windows')).toEqual([
      'https://dl/v3.0.0/Ozgurceizle_3.0.0_x64-setup.exe',
      'https://dl/v3.0.0/Ozgurceizle_3.0.0_x64_en-US.msi',
    ]);
    expect(allUrls(plan)).toHaveLength(9);
    for (const url of allUrls(plan)) expect(url.split('/').pop()).toContain('3.0.0');
  });

  it('eksik dosyayı ona sahip en yeni eski sürümden, kendi sürüm numarasıyla verir', () => {
    const plan = planDownloads([
      release('3.0.1', desktop('3.0.1').filter(n => !n.includes('_x64.dmg'))),
      release('3.0.0', all('3.0.0')),
      release('2.9.0', all('2.9.0')),
    ]);
    expect(plan.version).toBe('3.0.1');
    const links = (p: Platform) => plan.downloads.find(d => d.platform === p)!.links.map(l => l.version);
    expect(links('windows')).toEqual(['3.0.1', '3.0.1']);
    expect(links('mac')).toEqual(['3.0.1', '3.0.0']);
    expect(links('android')).toEqual(['3.0.0', '3.0.0']);
  });

  it('dosyası henüz olmayan en yeni sürümü göstermez', () => {
    const uploading = release('3.1.0', []);
    uploading.assets = [{name: 'Ozgurceizle_3.1.0_x64-setup.exe', state: 'starter', browser_download_url: 'https://dl/x'}];
    expect(planDownloads([uploading, release('3.0.0', all('3.0.0'))]).version).toBe('3.0.0');
  });

  it('taslakları ve ön sürümleri yok sayar', () => {
    const plan = planDownloads([
      release('4.0.0', all('4.0.0'), {draft: true}),
      release('3.9.0', all('3.9.0'), {prerelease: true}),
      release('3.8.0-beta.1', all('3.8.0-beta.1')),
      release('3.0.0', all('3.0.0')),
    ]);
    expect(plan.version).toBe('3.0.0');
  });

  it('sürümleri sayı olarak sıralar: 3.0.10 > 3.0.9 > 2.9.0', () => {
    const list = ['3.0.9', '2.9.0', '3.0.10'].map(v => release(v, all(v)));
    expect(planDownloads(list).version).toBe('3.0.10');
    expect(planDownloads(list.slice(0, 2)).version).toBe('3.0.9');
  });

  it('3.0.1 sürümünde 3.0.10 ya da 13.0.1 dosyasını kabul etmez', () => {
    const plan = planDownloads([release('3.0.1', ['Ozgurceizle_3.0.10_x64-setup.exe', 'Ozgurceizle_13.0.1_x64-setup.exe'])]);
    expect(plan.version).toBeNull();
  });

  it('.sig ve -test dosyalarını vermez', () => {
    const names = [...desktop('3.0.0').map(n => `${n}.sig`), 'Ozgurceizle-Android-universal-test-v3.0.0.apk'];
    const plan = planDownloads([release('3.0.0', names)]);
    expect(plan.version).toBeNull();
    expect(new Set(allUrls(plan))).toEqual(new Set([RELEASES_URL]));
  });

  it('ARM paketi x64 düğmesine karışmaz, ayrı bağlantı olur', () => {
    const plan = planDownloads([release('3.3.0', [...all('3.3.0'), ...arm('3.3.0')].sort())]);
    const names = (p: Platform) => urls(plan, p).map(u => u.split('/').pop());
    expect(names('windows')).toEqual([
      'Ozgurceizle_3.3.0_x64-setup.exe',
      'Ozgurceizle_3.3.0_x64_en-US.msi',
      'Ozgurceizle_3.3.0_arm64-setup.exe',
    ]);
    expect(names('linux')).toEqual([
      'Ozgurceizle_3.3.0_amd64.AppImage',
      'Ozgurceizle_3.3.0_amd64.deb',
      'Ozgurceizle-3.3.0-1.x86_64.rpm',
      'Ozgurceizle_3.3.0_aarch64.AppImage',
      'Ozgurceizle_3.3.0_arm64.deb',
    ]);
    expect(plan.downloads.flatMap(d => d.links.filter(l => l.isArm))).toHaveLength(3);
  });

  it('yalnız ARM dosyası olan sürüm x64 düğmesini değiştirmez', () => {
    const plan = planDownloads([release('3.3.0', arm('3.3.0')), release('3.2.0', all('3.2.0'))]);
    expect(urls(plan, 'windows')[0]).toBe('https://dl/v3.2.0/Ozgurceizle_3.2.0_x64-setup.exe');
  });

  it('Apple Silicon ve universal APK başta gelir', () => {
    const plan = planDownloads([release('3.0.0', all('3.0.0'))]);
    expect(urls(plan, 'mac').map(u => u.split('_').pop())).toEqual(['aarch64.dmg', 'x64.dmg']);
    expect(urls(plan, 'android')[0]).toContain('universal');
  });
});

describe('loadDownloadPlan', () => {
  const ok = () => new Response(JSON.stringify([release('3.0.0', all('3.0.0'))]));
  const limited = () => new Response('{"message":"API rate limit exceeded"}', {status: 403});

  beforeEach(() => {
    sessionStorage.clear();
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('yanıtı birkaç dakika saklar', async () => {
    const fetchMock = vi.fn(async () => ok());
    vi.stubGlobal('fetch', fetchMock);
    await loadDownloadPlan();
    expect((await loadDownloadPlan()).version).toBe('3.0.0');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(6 * 60 * 1000);
    await loadDownloadPlan();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('istek sınırında sürümler sayfasına düşer ve sınır kalkana dek yeniden sormaz', async () => {
    const fetchMock = vi.fn(async () => limited());
    vi.stubGlobal('fetch', fetchMock);
    const plan = await loadDownloadPlan();
    expect(plan.version).toBeNull();
    expect(new Set(allUrls(plan))).toEqual(new Set([RELEASES_URL]));
    await loadDownloadPlan();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('istek sınırında ya da ağ hatasında eldeki son planı korur', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ok()));
    await loadDownloadPlan();
    vi.advanceTimersByTime(6 * 60 * 1000);
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('ağ yok'))));
    expect((await loadDownloadPlan()).version).toBe('3.0.0');
    vi.stubGlobal('fetch', vi.fn(async () => limited()));
    expect((await loadDownloadPlan()).version).toBe('3.0.0');
  });
});

describe('detectPlatform', () => {
  it.each<[string, Platform | null]>([
    ['Mozilla/5.0 (Windows NT 10.0; Win64; x64)', 'windows'],
    ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 'mac'],
    ['Mozilla/5.0 (X11; Linux x86_64)', 'linux'],
    ['Mozilla/5.0 (Linux; Android 14; Pixel 8)', 'android'],
    ['Mozilla/5.0 (Linux; Android 12; BRAVIA 4K VH2)', 'android'],
    ['Mozilla/5.0 (Linux; Android 9; AFTMM)', 'android'],
    ['Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)', null],
    ['Mozilla/5.0 (Windows NT 10.0; Win64; x64; Xbox; Xbox Series X)', null],
    ['Mozilla/5.0 (PlayStation; PlayStation 5/9.00)', null],
    ['Mozilla/5.0 (SMART-TV; Linux; Tizen 7.0)', null],
    ['Mozilla/5.0 (Web0S; Linux/SmartTV)', null],
    ['Mozilla/5.0 (X11; CrOS x86_64 14541.0.0)', null],
  ])('%s → %s', (ua, expected) => {
    expect(detectPlatform(ua, 0)).toBe(expected);
  });

  it('dokunmatik Mac aslında iPad’dir', () => {
    expect(detectPlatform('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 5)).toBeNull();
  });
});
