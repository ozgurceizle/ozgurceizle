/**
 * Uygulama ayarları (cihaz başına, profil başına değil): tema, dublaj /
 * altyazı tercihi, gizlenen kaynaklar, bildirimler, oynatıcının ses ve
 * görüntü ayarları.
 * localStorage'da tek bir kayıt olarak durur.
 */
import {useSyncExternalStore} from 'react';

import type {MediaItem} from './api';

export type ThemeChoice = 'dark' | 'light' | 'system';
export type AudioChoice = 'any' | 'dub' | 'sub';

export interface Settings {
  theme: ThemeChoice;
  /** Kaynak listesinde önce gelen ses türü. */
  audio: AudioChoice;
  /** Hiç gösterilmeyecek sağlayıcı kimlikleri. */
  hiddenProviders: string[];
  /** Takip edilen diziye yeni bölüm gelince sistem bildirimi. */
  notifyNewEpisodes: boolean;
  /** Kaynaklar arasındaki ses seviyesi farkını yumuşatır (web oynatıcı). */
  normalizeVolume: boolean;
  /** Gece modu: konuşmayı öne çıkarır, patlama seslerini bastırır (web oynatıcı). */
  nightMode: boolean;
  /** Sesi bu kadar geciktirir (ms, 0–500); ses görüntüden önce geliyorsa. */
  audioDelayMs: number;
  /** Stereo sesi tek kanala indirir (tek kulaklık). */
  monoAudio: boolean;
  /** Sol/sağ denge: -1 yalnız sol, 0 orta, 1 yalnız sağ. */
  audioBalance: number;
  /** Görüntü ayarları (yüzde; 100 = değişmemiş). */
  picture: PictureSettings;
}

export interface PictureSettings {
  brightness: number;
  contrast: number;
  saturation: number;
}

export const DEFAULT_PICTURE: PictureSettings = {brightness: 100, contrast: 100, saturation: 100};

const KEY = 'ozgurceizle.settings.v1';

const DEFAULTS: Settings = {
  theme: 'dark',
  audio: 'any',
  hiddenProviders: [],
  notifyNewEpisodes: true,
  normalizeVolume: false,
  nightMode: false,
  audioDelayMs: 0,
  monoAudio: false,
  audioBalance: 0,
  picture: DEFAULT_PICTURE,
};

function numberIn(value: unknown, min: number, max: number, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
}

function load(): Settings {
  try {
    const raw = window.localStorage.getItem(KEY);
    const saved = raw ? (JSON.parse(raw) as Partial<Settings>) : {};
    const picture: Partial<PictureSettings> = saved.picture && typeof saved.picture === 'object' ? saved.picture : {};
    return {
      ...DEFAULTS,
      ...saved,
      hiddenProviders: Array.isArray(saved.hiddenProviders) ? saved.hiddenProviders : [],
      audioDelayMs: numberIn(saved.audioDelayMs, 0, 500, 0),
      audioBalance: numberIn(saved.audioBalance, -1, 1, 0),
      picture: {
        brightness: numberIn(picture.brightness, 50, 200, 100),
        contrast: numberIn(picture.contrast, 50, 200, 100),
        saturation: numberIn(picture.saturation, 0, 200, 100),
      },
    };
  } catch {
    return DEFAULTS;
  }
}

let current: Settings = typeof window === 'undefined' ? DEFAULTS : load();
const listeners = new Set<() => void>();

function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export function getSettings(): Settings {
  return current;
}

export function useSettings(): Settings {
  return useSyncExternalStore(subscribe, () => current);
}

export function updateSettings(patch: Partial<Settings>) {
  current = {...current, ...patch};
  try {
    window.localStorage.setItem(KEY, JSON.stringify(current));
  } catch {
    /* gizli mod / kota */
  }
  listeners.forEach(fn => fn());
}

/** Sistem teması (açık/koyu) değişince yeniden çizilsin. */
function subscribeScheme(fn: () => void) {
  const mq = window.matchMedia('(prefers-color-scheme: light)');
  mq.addEventListener('change', fn);
  return () => mq.removeEventListener('change', fn);
}

export function useThemeMode(): 'dark' | 'light' {
  const {theme} = useSettings();
  const prefersLight = useSyncExternalStore(subscribeScheme, () => window.matchMedia('(prefers-color-scheme: light)').matches);
  if (theme === 'system') return prefersLight ? 'light' : 'dark';
  return theme;
}

/**
 * Gizlenen sağlayıcıları içerikten çıkarır: yalnızca gizli sitelerde olan
 * içerik düşer, birden çok sitede olanın gizli eşleşmeleri silinir (kaynak
 * çözerken onlara gidilmez).
 */
export function withoutHiddenProviders(items: MediaItem[], hidden: string[]): MediaItem[] {
  if (hidden.length === 0) return items;
  const out: MediaItem[] = [];
  for (const item of items) {
    const alternates = item.alternateMatches.filter(a => !hidden.includes(a.providerId));
    if (!hidden.includes(item.providerId)) {
      out.push(alternates.length === item.alternateMatches.length ? item : {...item, alternateMatches: alternates});
      continue;
    }
    const [first, ...rest] = alternates;
    if (!first) continue;
    out.push({
      ...item,
      url: first.url,
      providerId: first.providerId,
      providerName: first.providerName,
      episodes: [],
      alternateMatches: rest,
    });
  }
  return out;
}
