import {createSignal} from 'solid-js';
import {invoke} from '@tauri-apps/api/core';
import {androidBridge, isNewer, noteLines, pickApk, type LatestRelease, type ReleaseAsset} from '../../updateCore';

declare const __TV_VERSION__: string;
export type UpdatePhase = 'available' | 'permission' | 'downloading' | 'ready' | 'installing' | 'error';
export interface TvUpdate {
  version: string;
  notes: string[];
  phase: UpdatePhase;
  progress: number;
  error?: string;
}

const CHECK_DELAY_MS = 6_000;
const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;
/** "Sonra" denince aynı sürüm bu süre boyunca kendiliğinden sorulmaz; menüde görünmeye devam eder. */
const SNOOZE_MS = 24 * 60 * 60 * 1000;
const SNOOZE_KEY = 'ozgurceizle.tvUpdateSnooze.v1';

export const currentVersion = __TV_VERSION__;
const [update, setUpdate] = createSignal<TvUpdate>();
/** Ekranın kendiliğinden açılması gerekiyor mu (yeni sürüm bulundu ya da indirme bitti). */
const [due, setDue] = createSignal(false);
export {update, due};

let asset: ReleaseAsset | undefined;
let desktop: import('@tauri-apps/plugin-updater').Update | undefined;
let poll: number | undefined;
let checking: Promise<UpdateCheck> | undefined;
export type UpdateCheck = 'found' | 'current' | 'failed';

const patch = (next: Partial<TvUpdate>) => setUpdate(old => old && {...old, ...next});
const fail = (error: string) => { patch({phase: 'error', error}); };

export function acknowledge() { setDue(false); }

export function snooze() {
  setDue(false);
  const version = update()?.version;
  if (version) localStorage.setItem(SNOOZE_KEY, JSON.stringify({version, until: Date.now() + SNOOZE_MS}));
}

function snoozed(version: string): boolean {
  try {
    const saved = JSON.parse(localStorage.getItem(SNOOZE_KEY) ?? '{}') as {version?: string; until?: number};
    return saved.version === version && (saved.until ?? 0) > Date.now();
  } catch { return false; }
}

function found(version: string, notes: string) {
  setUpdate({version: version.replace(/^v/, ''), notes: noteLines(notes), phase: 'available', progress: 0});
  if (!snoozed(version.replace(/^v/, ''))) setDue(true);
  return 'found' as const;
}

async function look(): Promise<UpdateCheck> {
  try {
    const native = androidBridge();
    if (native) {
      const release = await invoke<LatestRelease>('latest_release');
      if (!isNewer(release.version, currentVersion)) return 'current';
      asset = pickApk(release.assets, native.abi());
      // APK'sı henüz yüklenmemiş sürüm (derleme sürüyor): hazır olunca bulunur.
      return asset ? found(release.version, release.notes) : 'current';
    }
    const {check} = await import('@tauri-apps/plugin-updater');
    desktop = await check() ?? undefined;
    return desktop ? found(desktop.version, desktop.body ?? '') : 'current';
  } catch { return 'failed'; }
}

/** Yeni sürüm arar. Bir güncelleme zaten bulunduysa ağa çıkmaz. */
export function checkForUpdate(): Promise<UpdateCheck> {
  if (update()) return Promise.resolve('found');
  return checking ??= look().finally(() => { checking = undefined; });
}

export function startUpdate(): void {
  const phase = update()?.phase;
  if (!phase || phase === 'downloading') return;
  if (desktop) void startDesktop(desktop);
  else startAndroid();
}

function startAndroid() {
  const native = androidBridge();
  const target = asset;
  if (!native || !target) return;
  clearInterval(poll);
  try {
    if (!native.canInstall()) { patch({phase: 'permission'}); return; }
    const id = native.download(target.url, target.name);
    if (id < 0) return fail('İndirme başlatılamadı.');
    patch({phase: 'downloading', progress: 0, error: undefined});
    poll = window.setInterval(() => {
      let done = -1;
      try { done = native.progress(id); } catch { /* aşağıda hata sayılır */ }
      if (done >= 0 && done < 100) { patch({progress: done}); return; }
      clearInterval(poll);
      if (done < 0) return fail('İndirme yarıda kaldı. Bağlantını kontrol edip yeniden dene.');
      setDue(true);
      patch({phase: 'ready', progress: 100});
    }, 700);
  } catch { fail('İndirme başlatılamadı.'); }
}

async function startDesktop(target: NonNullable<typeof desktop>) {
  patch({phase: 'downloading', progress: 0, error: undefined});
  let total = 0;
  let done = 0;
  try {
    await target.download(event => {
      if (event.event === 'Started') total = event.data.contentLength ?? 0;
      if (event.event !== 'Progress') return;
      done += event.data.chunkLength;
      if (total) patch({progress: Math.min(99, Math.round(done / total * 100))});
    });
    setDue(true);
    patch({phase: 'ready', progress: 100});
  } catch { fail('İndirme yarıda kaldı. Bağlantını kontrol edip yeniden dene.'); }
}

/** Android'de sistemin kurulum ekranını açar; masaüstünde kurup yeniden başlatır. */
export async function installUpdate(): Promise<void> {
  try {
    if (desktop) {
      patch({phase: 'installing'});
      await desktop.install();
      const {relaunch} = await import('@tauri-apps/plugin-process');
      await relaunch();
    } else if (asset && androidBridge()?.install(asset.name)) patch({phase: 'installing'});
    else fail('İndirilen dosya bulunamadı. Yeniden indir.');
  } catch { fail('Kurulum başlatılamadı.'); }
}

export function openPermission() {
  try { androidBridge()?.openInstallSettings(); }
  catch { fail('İzin ekranı açılamadı. TV ayarlarından bilinmeyen uygulamalara izin ver.'); }
}

/** Açılıştan biraz sonra ve birkaç saatte bir bakar; durduran işlevi döner. */
export function watchUpdates(): () => void {
  const first = window.setTimeout(() => void checkForUpdate(), CHECK_DELAY_MS);
  const again = window.setInterval(() => void checkForUpdate(), CHECK_EVERY_MS);
  // İzin ekranından dönünce kullanıcı ikinci kez basmak zorunda kalmasın.
  function resumed() {
    if (document.visibilityState !== 'visible' || update()?.phase !== 'permission') return;
    if (androidBridge()?.canInstall()) startUpdate();
  }
  document.addEventListener('visibilitychange', resumed);
  window.addEventListener('focus', resumed);
  return () => {
    clearTimeout(first);
    clearInterval(again);
    document.removeEventListener('visibilitychange', resumed);
    window.removeEventListener('focus', resumed);
  };
}
