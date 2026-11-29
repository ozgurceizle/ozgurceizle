/**
 * Video kalitesi sınırı (Android'in yerel oynatıcısı için). Telefonlarda
 * zayıf bağlantıda 1080p takılabildiği için varsayılan 720p; televizyonda
 * sınır yok. Seçim cihazda saklanır.
 */
import {useSyncExternalStore} from 'react';

import {readStorage, writeStorage} from './player/playerUtils';
import {isTv} from './tv';

const STORAGE_KEY = 'ozgurceizle.maxVideoHeight';

/** 0 = no limit (the player picks by connection speed). */
export const QUALITY_OPTIONS = [
  {value: 0, label: 'Otomatik', description: 'Bağlantı hızına göre en iyisi, 1080p ve üstü dahil'},
  {value: 1080, label: 'En fazla 1080p', description: 'Full HD'},
  {value: 720, label: 'En fazla 720p', description: 'Telefonda önerilen; daha az takılır, daha az veri harcar'},
  {value: 480, label: 'En fazla 480p', description: 'Zayıf bağlantı ya da mobil veri için'},
] as const;

export const DEFAULT_MAX_HEIGHT = isTv ? 0 : 720;

let value = readStorage<number>(
  STORAGE_KEY,
  raw => {
    const n = Number(raw);
    return QUALITY_OPTIONS.some(o => o.value === n) ? n : undefined;
  },
  DEFAULT_MAX_HEIGHT,
);
const listeners = new Set<() => void>();

export function maxVideoHeight(): number {
  return value;
}

export function setMaxVideoHeight(next: number) {
  value = next;
  writeStorage(STORAGE_KEY, String(next));
  listeners.forEach(fn => fn());
}

export function useMaxVideoHeight(): number {
  return useSyncExternalStore(
    fn => {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    () => value,
  );
}

export function qualityLabel(height: number): string {
  return height > 0 ? `${height}p` : 'Otomatik';
}
