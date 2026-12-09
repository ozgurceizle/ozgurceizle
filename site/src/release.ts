import {useEffect, useState} from 'react';

export const REPO_URL = 'https://github.com/ozgurceizle/ozgurceizle';
export const RELEASES_URL = `${REPO_URL}/releases/latest`;
const API_URL = 'https://api.github.com/repos/ozgurceizle/ozgurceizle/releases/latest';

export type Platform = 'windows' | 'mac' | 'linux' | 'android';

export interface DownloadLink {
  label: string;
  url: string;
  platformName: string;
}

export interface PlatformDownloads {
  platform: Platform;
  title: string;
  subtitle: string;
  links: DownloadLink[];
}

interface Asset {
  name: string;
  browser_download_url: string;
}

/** Which files belong to which button; matched against the release's asset names. */
const PLAN: {platform: Platform; title: string; subtitle: string; files: {label: string; test: RegExp}[]}[] = [
  {
    platform: 'windows',
    title: 'Windows',
    subtitle: 'Windows 10 ve 11',
    files: [
      {label: 'Kurulum (.exe)', test: /-setup\.exe$/},
      {label: 'MSI paketi', test: /\.msi$/},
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
      {label: 'AppImage', test: /\.AppImage$/},
      {label: '.deb', test: /\.deb$/},
      {label: '.rpm', test: /\.rpm$/},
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

function fallback(): PlatformDownloads[] {
  return PLAN.map(p => ({
    platform: p.platform,
    title: p.title,
    subtitle: p.subtitle,
    links: [{label: 'Sürümler sayfası', url: RELEASES_URL, platformName: p.title}],
  }));
}

export function detectPlatform(): Platform {
  const ua = navigator.userAgent;
  if (/android/i.test(ua)) return 'android';
  if (/mac os|macintosh/i.test(ua)) return 'mac';
  if (/linux|x11/i.test(ua)) return 'linux';
  return 'windows';
}

/** Download buttons point straight at the newest release's files. */
export function useLatestRelease() {
  const [state, setState] = useState<{version: string | null; downloads: PlatformDownloads[]}>({
    version: null,
    downloads: fallback(),
  });

  useEffect(() => {
    let cancelled = false;
    fetch(API_URL, {headers: {Accept: 'application/vnd.github+json'}})
      .then(r => (r.ok ? r.json() : Promise.reject(r.status)))
      .then((json: {tag_name: string; assets: Asset[]}) => {
        if (cancelled) return;
        const downloads = PLAN.map(p => {
          const links = p.files.flatMap(f => {
            const asset = json.assets.find(a => f.test.test(a.name));
            return asset ? [{label: f.label, url: asset.browser_download_url, platformName: p.title}] : [];
          });
          return {
            platform: p.platform,
            title: p.title,
            subtitle: p.subtitle,
            links: links.length ? links : fallback().find(x => x.platform === p.platform)!.links,
          };
        });
        setState({version: json.tag_name.replace(/^v/, ''), downloads});
      })
      .catch(() => {
        /* GitHub unreachable or rate-limited: the buttons open the releases page. */
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return state;
}
