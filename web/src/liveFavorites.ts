/** Favori canlı kanallar (kanal kimlikleri), cihazda saklanır. */
import {useSyncExternalStore} from 'react';

import {readStorage} from './player/playerUtils';
import {degistirildi, silindi} from './esitle/silinen';
import {activeProfile, MAIN_PROFILE_ID, scopedKey} from './profiles';
import {writeStorage} from './storage';

const STORAGE_KEY = 'ozgurceizle.liveFavorites';

const load = () => readStorage<string[]>(
  STORAGE_KEY,
  raw => {
    const v: unknown = JSON.parse(raw);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : undefined;
  },
  [],
);
let ids: string[] = load();
const listeners = new Set<() => void>();

// Başka pencere ya da eşitleme yazdı.
if (typeof window !== 'undefined') {
  window.addEventListener('storage', e => {
    if (e.key !== scopedKey(STORAGE_KEY)) return;
    ids = load();
    listeners.forEach(fn => fn());
  });
}

const islem = (id: string) => ({tur: 'kanal', profil: activeProfile()?.id ?? MAIN_PROFILE_ID, anahtar: id} as const);

export function toggleFavorite(id: string) {
  (ids.includes(id) ? silindi : degistirildi)(islem(id));
  ids = ids.includes(id) ? ids.filter(x => x !== id) : [...ids, id];
  writeStorage(STORAGE_KEY, JSON.stringify(ids));
  listeners.forEach(fn => fn());
}

export function useFavoriteIds(): string[] {
  return useSyncExternalStore(
    fn => {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    () => ids,
  );
}

/** Favoriyi listede bir sola (−1) ya da sağa (+1) taşır: kendi sıralaman. */
export function moveFavorite(id: string, delta: -1 | 1) {
  const index = ids.indexOf(id);
  const target = index + delta;
  if (index < 0 || target < 0 || target >= ids.length) return;
  const next = [...ids];
  [next[index], next[target]] = [next[target]!, next[index]!];
  ids = next;
  degistirildi(islem(id));
  writeStorage(STORAGE_KEY, JSON.stringify(ids));
  listeners.forEach(fn => fn());
}
