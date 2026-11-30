/**
 * Uygulama ayarları (cihaz başına, profil başına değil): tema, dublaj /
 * altyazı tercihi, gizlenen kaynaklar, bildirimler, ses dengeleme.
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
}

const KEY = 'ozgurceizle.settings.v1';

const DEFAULTS: Settings = {
  theme: 'dark',
  audio: 'any',
  hiddenProviders: [],
  notifyNewEpisodes: true,
  normalizeVolume: false,
};

function load(): Settings {
  try {
    const raw = window.localStorage.getItem(KEY);
    const saved = raw ? (JSON.parse(raw) as Partial<Settings>) : {};
    return {...DEFAULTS, ...saved, hiddenProviders: Array.isArray(saved.hiddenProviders) ? saved.hiddenProviders : []};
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
