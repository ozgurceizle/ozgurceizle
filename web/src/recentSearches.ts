/** Son aramalar (profil başına, en fazla 8). Arama kutusu boşken öneri olarak çıkar. */
import {useSyncExternalStore} from 'react';

import {scopedKey} from './profiles';

const KEY = 'ozgurceizle.recentSearches.v1';
const MAX = 8;

function load(): string[] {
  try {
    const raw = window.localStorage.getItem(scopedKey(KEY));
    const list = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

let recent: string[] = typeof window === 'undefined' ? [] : load();
const listeners = new Set<() => void>();

function save(next: string[]) {
  recent = next;
  try {
    window.localStorage.setItem(scopedKey(KEY), JSON.stringify(next));
  } catch {
    /* kota */
  }
  listeners.forEach(fn => fn());
}

export function rememberSearch(query: string) {
  const q = query.trim();
  if (q.length < 2) return;
  const lower = q.toLocaleLowerCase('tr-TR');
  save([q, ...recent.filter(r => r.toLocaleLowerCase('tr-TR') !== lower)].slice(0, MAX));
}

export function clearRecentSearches() {
  save([]);
}

export function useRecentSearches(): string[] {
  return useSyncExternalStore(
    fn => {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    () => recent,
  );
}
