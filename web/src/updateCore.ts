/** Kendini güncellemenin arayüzden bağımsız kısmı: masaüstü/telefon penceresi ve TV ekranı ortak kullanır. */

/** Native side of the Android build (MainActivity.UpdateBridge). */
export interface AndroidBridge {
  abi(): string;
  canInstall(): boolean;
  openInstallSettings(): void;
  download(url: string, name: string): number;
  progress(id: number): number;
  install(name: string): boolean;
}

export interface ReleaseAsset {
  name: string;
  url: string;
  size: number;
}

export interface LatestRelease {
  version: string;
  notes: string;
  pageUrl: string;
  assets: ReleaseAsset[];
}

export function androidBridge(): AndroidBridge | null {
  return (window as unknown as {OzgurceizleAndroid?: AndroidBridge}).OzgurceizleAndroid ?? null;
}

export function isNewer(latest: string, current: string): boolean {
  const parse = (v: string) => v.replace(/^v/, '').split(/[.-]/).map(n => parseInt(n, 10) || 0);
  const a = parse(latest);
  const b = parse(current);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  }
  return false;
}

/** The APK built for this device's CPU, falling back to the universal one. */
export function pickApk(assets: ReleaseAsset[], abi: string): ReleaseAsset | undefined {
  const key = {'arm64-v8a': 'arm64', 'armeabi-v7a': 'arm', x86: 'x86', x86_64: 'x86_64'}[abi];
  const apks = assets.filter(a => a.name.endsWith('.apk'));
  return (
    (key && apks.find(a => a.name.includes(`-Android-${key}-`))) ||
    apks.find(a => a.name.includes('universal')) ||
    apks[0]
  );
}

/** Sürüm notlarındaki maddeler, biçimlendirmesiz: TV'de uzaktan okunacak kısa liste. */
export function noteLines(notes: string, limit = 7): string[] {
  const clean = (line: string) => line
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]*>/g, '')
    .replace(/[*_`]{1,3}/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const lines = notes.replace(/\r/g, '').split('\n');
  const bullets = lines.filter(l => /^\s*[-*+]\s+/.test(l)).map(l => clean(l.replace(/^\s*[-*+]\s+/, '')));
  const text = lines.filter(l => l.trim() && !/^\s*(#|[-*+]\s|\||>|---)/.test(l)).map(clean);
  return (bullets.some(Boolean) ? bullets : text).filter(Boolean).slice(0, limit);
}
