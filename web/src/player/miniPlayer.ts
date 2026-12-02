/**
 * Masaüstü mini oynatıcı (her zaman üstte): pencereyi küçük boyuta ve
 * hatırlanan köşeye/konuma alır; kapatılınca ya da oynatıcı kapanınca
 * önceki boyut, konum ve alwaysOnTop durumunu geri yükler.
 *
 * Tarayıcıda ve Android'de güvenli no-op olarak çalışır.
 */
import {isTauri} from '@tauri-apps/api/core';
import {LogicalSize, PhysicalPosition, PhysicalSize} from '@tauri-apps/api/dpi';
import {currentMonitor, getCurrentWindow} from '@tauri-apps/api/window';
import {isAndroid} from '../tv';

export const MINI_PLAYER_STORAGE_KEY = 'ozgurceizle.miniPlayer.v1';

export type MiniPlayerCorner = 'bottom-right' | 'bottom-left' | 'top-right' | 'top-left';

export interface MiniPlayerPrefs {
  width: number;
  height: number;
  x?: number;
  y?: number;
  corner: MiniPlayerCorner;
}

export interface WindowSnapshot {
  width: number;
  height: number;
  x: number;
  y: number;
  maximized: boolean;
  fullscreen: boolean;
  alwaysOnTop: boolean;
}

const DEFAULT_PREFS: MiniPlayerPrefs = {
  width: 480,
  height: 270,
  corner: 'bottom-right',
};

const MIN_WIDTH = 320;
const MIN_HEIGHT = 180;
const MAX_WIDTH = 960;
const MAX_HEIGHT = 600;
/** tauri.conf.json'daki ana pencere en küçük boyutu. */
const DEFAULT_MIN_WIDTH = 960;
const DEFAULT_MIN_HEIGHT = 600;
const CORNER_MARGIN_LOGICAL = 24;

export function isDesktopTauri(): boolean {
  try {
    return isTauri() && !isAndroid;
  } catch {
    return false;
  }
}

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}

function isValidCorner(v: unknown): v is MiniPlayerCorner {
  return v === 'bottom-right' || v === 'bottom-left' || v === 'top-right' || v === 'top-left';
}

export function readMiniPlayerPrefs(): MiniPlayerPrefs {
  try {
    const raw = window.localStorage.getItem(MINI_PLAYER_STORAGE_KEY);
    if (!raw) return {...DEFAULT_PREFS};
    const parsed = JSON.parse(raw) as Partial<MiniPlayerPrefs>;
    const width =
      typeof parsed.width === 'number' && Number.isFinite(parsed.width)
        ? clamp(Math.round(parsed.width), MIN_WIDTH, MAX_WIDTH)
        : DEFAULT_PREFS.width;
    const height =
      typeof parsed.height === 'number' && Number.isFinite(parsed.height)
        ? clamp(Math.round(parsed.height), MIN_HEIGHT, MAX_HEIGHT)
        : DEFAULT_PREFS.height;
    const x = typeof parsed.x === 'number' && Number.isFinite(parsed.x) ? Math.round(parsed.x) : undefined;
    const y = typeof parsed.y === 'number' && Number.isFinite(parsed.y) ? Math.round(parsed.y) : undefined;
    const corner = isValidCorner(parsed.corner) ? parsed.corner : DEFAULT_PREFS.corner;
    return {width, height, x, y, corner};
  } catch {
    return {...DEFAULT_PREFS};
  }
}

export function writeMiniPlayerPrefs(prefs: MiniPlayerPrefs): void {
  try {
    window.localStorage.setItem(MINI_PLAYER_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    /* depolama kapalı */
  }
}

async function computeTargetPosition(
  prefs: MiniPlayerPrefs,
  scaleFactor: number,
): Promise<PhysicalPosition | null> {
  const monitor = await currentMonitor().catch(() => null);
  const physW = Math.round(prefs.width * scaleFactor);
  const physH = Math.round(prefs.height * scaleFactor);
  const margin = Math.round(CORNER_MARGIN_LOGICAL * scaleFactor);

  if (typeof prefs.x === 'number' && typeof prefs.y === 'number') {
    if (!monitor) return new PhysicalPosition(prefs.x, prefs.y);
    const minX = monitor.position.x;
    const minY = monitor.position.y;
    const maxX = Math.max(minX, monitor.position.x + monitor.size.width - physW);
    const maxY = Math.max(minY, monitor.position.y + monitor.size.height - physH);
    return new PhysicalPosition(clamp(prefs.x, minX, maxX), clamp(prefs.y, minY, maxY));
  }

  if (!monitor) return null;
  const left = monitor.position.x + margin;
  const top = monitor.position.y + margin;
  const right = Math.max(monitor.position.x, monitor.position.x + monitor.size.width - physW - margin);
  const bottom = Math.max(monitor.position.y, monitor.position.y + monitor.size.height - physH - margin);

  switch (prefs.corner) {
    case 'top-left':
      return new PhysicalPosition(left, top);
    case 'top-right':
      return new PhysicalPosition(right, top);
    case 'bottom-left':
      return new PhysicalPosition(left, bottom);
    case 'bottom-right':
    default:
      return new PhysicalPosition(right, bottom);
  }
}

export async function saveCurrentMiniBounds(): Promise<void> {
  if (!isDesktopTauri()) return;
  try {
    const win = getCurrentWindow();
    const [size, pos, scale] = await Promise.all([win.innerSize(), win.outerPosition(), win.scaleFactor()]);
    const factor = scale > 0 ? scale : 1;
    const logicalW = clamp(Math.round(size.width / factor), MIN_WIDTH, MAX_WIDTH);
    const logicalH = clamp(Math.round(size.height / factor), MIN_HEIGHT, MAX_HEIGHT);
    const current = readMiniPlayerPrefs();
    writeMiniPlayerPrefs({
      ...current,
      width: logicalW,
      height: logicalH,
      x: Math.round(pos.x),
      y: Math.round(pos.y),
    });
  } catch {
    /* yoksay */
  }
}

export async function enterMiniPlayer(): Promise<WindowSnapshot | null> {
  if (!isDesktopTauri()) return null;
  try {
    const win = getCurrentWindow();
    const [fullscreen, maximized, alwaysOnTop, size, pos, scale] = await Promise.all([
      win.isFullscreen().catch(() => false),
      win.isMaximized().catch(() => false),
      win.isAlwaysOnTop().catch(() => false),
      win.innerSize().catch(() => new PhysicalSize(1280, 720)),
      win.outerPosition().catch(() => new PhysicalPosition(0, 0)),
      win.scaleFactor().catch(() => 1),
    ]);

    const snapshot: WindowSnapshot = {
      width: size.width,
      height: size.height,
      x: pos.x,
      y: pos.y,
      maximized,
      fullscreen,
      alwaysOnTop,
    };

    if (fullscreen) await win.setFullscreen(false).catch(() => {});
    if (maximized) await win.unmaximize().catch(() => {});

    const prefs = readMiniPlayerPrefs();
    const targetPos = await computeTargetPosition(prefs, scale > 0 ? scale : 1);

    await win.setMinSize(new LogicalSize(MIN_WIDTH, MIN_HEIGHT)).catch(() => {});
    await win.setSize(new LogicalSize(prefs.width, prefs.height)).catch(() => {});
    if (targetPos) await win.setPosition(targetPos).catch(() => {});
    await win.setAlwaysOnTop(true).catch(() => {});

    return snapshot;
  } catch {
    return null;
  }
}

export async function exitMiniPlayer(snapshot: WindowSnapshot, restoreFullscreen = true): Promise<void> {
  if (!isDesktopTauri()) return;
  try {
    await saveCurrentMiniBounds();
    const win = getCurrentWindow();
    await win.setAlwaysOnTop(snapshot.alwaysOnTop).catch(() => {});
    if (snapshot.maximized) {
      await win.setMinSize(new LogicalSize(DEFAULT_MIN_WIDTH, DEFAULT_MIN_HEIGHT)).catch(() => {});
      await win.maximize().catch(() => {});
    } else {
      await win.setSize(new PhysicalSize(snapshot.width, snapshot.height)).catch(() => {});
      await win.setPosition(new PhysicalPosition(snapshot.x, snapshot.y)).catch(() => {});
      await win.setMinSize(new LogicalSize(DEFAULT_MIN_WIDTH, DEFAULT_MIN_HEIGHT)).catch(() => {});
    }
    if (restoreFullscreen && snapshot.fullscreen) {
      await win.setFullscreen(true).catch(() => {});
    }
  } catch {
    /* yoksay */
  }
}

/** Mini oynatıcı açıkken pencere taşınır/boyutlanırsa konumu hatırlar. */
export function watchMiniPlayerBounds(): () => void {
  if (!isDesktopTauri()) return () => {};
  let disposed = false;
  let timer: number | undefined;
  const unlisteners: Array<() => void> = [];

  const scheduleSave = () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      if (!disposed) void saveCurrentMiniBounds();
    }, 250);
  };

  const win = getCurrentWindow();
  void Promise.all([win.onMoved(scheduleSave), win.onResized(scheduleSave)])
    .then(([u1, u2]) => {
      if (disposed) {
        u1();
        u2();
      } else {
        unlisteners.push(u1, u2);
      }
    })
    .catch(() => {});

  return () => {
    disposed = true;
    window.clearTimeout(timer);
    unlisteners.forEach(fn => fn());
  };
}
