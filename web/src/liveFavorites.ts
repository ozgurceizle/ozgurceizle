/** Favori canlı kanallar (kanal kimlikleri), cihazda saklanır. */
import {useSyncExternalStore} from 'react';

import {readStorage, writeStorage} from './player/playerUtils';

const STORAGE_KEY = 'ozgurceizle.liveFavorites';

let ids: string[] = readStorage<string[]>(
  STORAGE_KEY,
  raw => {
    const v: unknown = JSON.parse(raw);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : undefined;
  },
  [],
);
const listeners = new Set<() => void>();

export function toggleFavorite(id: string) {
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
