import {useEffect, useState} from 'react';

export const REPO_URL = 'https://github.com/ozgurceizle/ozgurceizle';
export const RELEASES_URL = `${REPO_URL}/releases/latest`;
const API_URL = 'https://api.github.com/repos/ozgurceizle/ozgurceizle/releases?per_page=30';

export type Platform = 'windows' | 'mac' | 'linux' | 'android';

export interface DownloadLink {
  label: string;
  url: string;
  platformName: string;
  /** ARM işlemcili Windows ya da Linux paketi. */
  isArm?: boolean;
  /** Sürümler sayfasına giden yedek bağlantıda null. */
  version: string | null;
}

export interface PlatformDownloads {
  platform: Platform;
  title: string;
  subtitle: string;
  links: DownloadLink[];
}

export interface DownloadPlan {
  /** Dosyası olan en yeni sürüm; GitHub'a ulaşılamadıysa null. */
  version: string | null;
  downloads: PlatformDownloads[];
}

interface Asset {
  name: string;
  browser_download_url: string;
  state?: string;
}

interface Release {
  tag_name: string;
  draft?: boolean;
  prerelease?: boolean;
  assets?: Asset[];
}

/** Which files belong to which button; matched against the release's asset names. */
const PLAN: {platform: Platform; title: string; subtitle: string; files: {label: string; test: RegExp; isArm?: boolean}[]}[] = [
  {
    platform: 'windows',
    title: 'Windows',
    subtitle: 'Windows 10 ve 11',
    files: [
      {label: 'Kurulum (.exe)', test: /_x64-setup\.exe$/},
      {label: 'MSI paketi', test: /_x64_[^/]*\.msi$/},
      {label: 'ARM kurulumu (.exe)', test: /_arm64-setup\.exe$/, isArm: true},
    ],
  },
  {
    platform: 'mac',
    title: 'macOS',
    subtitle: 'Apple Silicon ve Intel',
    files: [
      {label: 'Apple Silicon (.dmg)', test: /_aarch64\.dmg$/},
      {label: 'Intel (.dmg)', test: /_x64\.dmg$/},
    ],
  },
  {
    platform: 'linux',
    title: 'Linux',
    subtitle: 'AppImage, Debian/Ubuntu, Fedora',
    files: [
      {label: 'AppImage', test: /_amd64\.AppImage$/},
      {label: '.deb', test: /_amd64\.deb$/},
      {label: '.rpm', test: /\.x86_64\.rpm$/},
      {label: 'ARM AppImage', test: /_aarch64\.AppImage$/, isArm: true},
      {label: 'ARM .deb', test: /_arm64\.deb$/, isArm: true},
    ],
  },
  {
    platform: 'android',
    title: 'Android ve TV',
    subtitle: 'Telefon, tablet, Android TV',
    files: [
      {label: 'Universal APK', test: /-Android-universal-.*\.apk$/},
      {label: 'arm64 APK (daha küçük)', test: /-Android-arm64-.*\.apk$/},
    ],
  },
];

const CACHE_KEY = 'ozgurceizle.site.release.v2';
const CACHE_MS = 5 * 60 * 1000;
const RATE_LIMIT_MS = 15 * 60 * 1000;

export function fallbackPlan(): DownloadPlan {
  return {
    version: null,
    downloads: PLAN.map(p => ({
      platform: p.platform,
      title: p.title,
      subtitle: p.subtitle,
      links: [{label: 'Sürümler sayfası', url: RELEASES_URL, platformName: p.title, version: null}],
    })),
  };
}

function parseVersion(tag: string): number[] | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(tag);
  return m ? m.slice(1).map(Number) : null;
}

/** 3.0.1, "3.0.10" ya da "13.0.1" içinde eşleşmez. */
function belongsTo(name: string, version: string): boolean {
  const escaped = version.replaceAll('.', '\\.');
  return new RegExp(`(?:^|[^\\d.])${escaped}(?!\\.?\\d)`).test(name) && !/-test\b/i.test(name);
}

/**
 * GitHub'ın sürüm listesinden indirme düğmelerini çıkarır. Her dosya, ona sahip en yeni
 * sürümden gelir: derlemesi süren sürümde eksik olan dosya bir önceki sürümden verilir.
 */
export function planDownloads(json: unknown): DownloadPlan {
  if (!Array.isArray(json)) return fallbackPlan();
  const releases = (json as Release[])
    .flatMap(r => {
      const parts = r.draft || r.prerelease ? null : parseVersion(r.tag_name);
      if (!parts) return [];
      const version = parts.join('.');
      const assets = (r.assets ?? []).filter(a => (a.state ?? 'uploaded') === 'uploaded' && belongsTo(a.name, version));
      return [{parts, version, assets}];
    })
    .sort((a, b) => b.parts[0] - a.parts[0] || b.parts[1] - a.parts[1] || b.parts[2] - a.parts[2]);

  const downloads = fallbackPlan().downloads.map((d, i) => {
    const links = PLAN[i].files.flatMap((f): DownloadLink[] => {
      for (const r of releases) {
        const asset = r.assets.find(a => f.test.test(a.name));
        if (asset) return [{label: f.label, url: asset.browser_download_url, platformName: d.title, version: r.version, ...(f.isArm && {isArm: true})}];
      }
      return [];
    });
    return links.length ? {...d, links} : d;
  });
  const offered = new Set(downloads.flatMap(d => d.links.map(l => l.version)));
  return {version: releases.find(r => offered.has(r.version))?.version ?? null, downloads};
}

/**
 * Android TV tarayıcıları da "Android" der; TV ve telefon aynı universal APK'yı alır. Kurulacak paketi
 * olmayan cihazda (iPhone, iPad, konsol, Samsung/LG/Hisense TV, Chromebook) null. iPadOS kendini Mac diye tanıtır.
 */
export function detectPlatform(ua: string = navigator.userAgent, touchPoints: number = navigator.maxTouchPoints ?? 0): Platform | null {
  if (/iphone|ipad|ipod|xbox|playstation|nintendo|tizen|web0s|webos|vidaa|hisense|\bcros\b/i.test(ua)) return null;
  if (/macintosh/i.test(ua) && touchPoints > 1) return null;
  if (/android|google ?tv|\bAFT[A-Z]/i.test(ua)) return 'android';
  if (/mac os|macintosh/i.test(ua)) return 'mac';
  if (/linux|x11/i.test(ua)) return 'linux';
  return 'windows';
}

/** İşlemci ARM mı? Linux'ta Firefox User-Agent'ta, Chromium ayrı sorulunca söyler; söylemeyende false. */
export function useIsArm(): boolean {
  const [isArm, setIsArm] = useState(() => /aarch64|arm64/i.test(navigator.userAgent));
  useEffect(() => {
    const data = (navigator as {userAgentData?: {getHighEntropyValues(hints: string[]): Promise<{architecture?: string}>}}).userAgentData;
    data
      ?.getHighEntropyValues(['architecture'])
      .then(v => v.architecture === 'arm' && setIsArm(true))
      .catch(() => {});
  }, []);
  return isArm;
}

interface Cached {
  plan: DownloadPlan | null;
  /** Bu ana kadar GitHub'a yeniden sorulmaz. */
  until: number;
}

function readCache(): Cached | null {
  try {
    return JSON.parse(sessionStorage.getItem(CACHE_KEY) ?? 'null') as Cached | null;
  } catch {
    return null;
  }
}

function writeCache(entry: Cached) {
  try {
    sessionStorage.setItem(CACHE_KEY, JSON.stringify(entry));
  } catch {
    /* Depolama kapalı: her açılışta yeniden sorulur. */
  }
}

/** Hata durumunda eldeki son plan, o da yoksa sürümler sayfasına giden düğmeler döner. */
export async function loadDownloadPlan(): Promise<DownloadPlan> {
  const cached = readCache();
  const lastKnown = cached?.plan ?? fallbackPlan();
  if (cached && Date.now() < cached.until) return lastKnown;
  try {
    const res = await fetch(API_URL, {headers: {Accept: 'application/vnd.github+json'}});
    if (res.status === 403 || res.status === 429) {
      const reset = Number(res.headers.get('x-ratelimit-reset')) * 1000;
      writeCache({plan: cached?.plan ?? null, until: reset > Date.now() ? reset : Date.now() + RATE_LIMIT_MS});
      return lastKnown;
    }
    if (!res.ok) return lastKnown;
    const plan = planDownloads(await res.json());
    if (!plan.version) return lastKnown;
    writeCache({plan, until: Date.now() + CACHE_MS});
    return plan;
  } catch {
    return lastKnown;
  }
}

/** Download buttons point straight at the newest release's files. */
export function useLatestRelease(): DownloadPlan {
  const [plan, setPlan] = useState(fallbackPlan);

  useEffect(() => {
    let cancelled = false;
    void loadDownloadPlan().then(p => {
      if (!cancelled) setPlan(p);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  return plan;
}
