/**
 * Oyuncu / yönetmen takibi: takip edilen kişinin filmografisi ara ara
 * yeniden okunur; daha önce görülmemiş bir yapımı uygulamanın kataloğunda
 * varsa haber verilir. Profil başına saklanır.
 */
import {useSyncExternalStore} from 'react';

import type {MediaItem} from './api';
import {tmdbKey} from './artwork';
import {readStorage, writeStorage} from './player/playerUtils';
import {fetchPerson} from './tmdbData';
import type {TmdbPerson} from './tmdbData';
import {matchCatalog} from './TmdbCards';

export interface FollowedPerson {
  id: number;
  name: string;
  profilePath: string | null;
  /** Haber verilmiş ya da takip başlarken zaten katalogda olan yapımlar ("movie:603"). */
  known: string[];
  checkedAt: number;
}

export const PEOPLE_KEY = 'ozgurceizle.people.v1';
const CHECK_EVERY_MS = 12 * 60 * 60 * 1000;
const MAX_CHECKS_PER_RUN = 8;

type Store = Record<string, FollowedPerson>;

let store: Store = readStorage<Store>(
  PEOPLE_KEY,
  raw => {
    const value: unknown = JSON.parse(raw);
    return value && typeof value === 'object' ? (value as Store) : undefined;
  },
  {},
);
const listeners = new Set<() => void>();
function commit(next: Store) {
  store = next;
  writeStorage(PEOPLE_KEY, JSON.stringify(next));
  listeners.forEach(fn => fn());
}
function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** Kişinin kataloğda bulunan yapımları. */
function inCatalog(person: TmdbPerson, catalog: MediaItem[]): Array<{key: string; item: MediaItem}> {
  const out: Array<{key: string; item: MediaItem}> = [];
  for (const credit of person.credits) {
    const item = matchCatalog(catalog, {
      id: credit.id,
      type: credit.type,
      title: credit.title,
      originalTitle: credit.originalTitle,
      year: credit.year,
      backdropPath: credit.backdropPath,
      posterPath: credit.posterPath,
    });
    if (item) out.push({key: `${credit.type}:${credit.id}`, item});
  }
  return out;
}

export function useIsFollowingPerson(id: number): boolean {
  return useSyncExternalStore(subscribe, () => Boolean(store[String(id)]));
}

export function useFollowedPeople(): FollowedPerson[] {
  const snapshot = useSyncExternalStore(subscribe, () => store);
  return Object.values(snapshot);
}

/** Takibi açar / kapatır. Açarken o an katalogda olanlar "bilinen" sayılır. */
export function toggleFollowPerson(person: TmdbPerson, catalog: MediaItem[]): boolean {
  const key = String(person.id);
  if (store[key]) {
    const next = {...store};
    delete next[key];
    commit(next);
    return false;
  }
  commit({
    ...store,
    [key]: {
      id: person.id,
      name: person.name,
      profilePath: person.profilePath,
      known: inCatalog(person, catalog).map(c => c.key),
      checkedAt: Date.now(),
    },
  });
  return true;
}

let running = false;
/** Takip edilen kişilerin kataloğa yeni düşen yapımları (her kişi en çok 12 saatte bir okunur). */
export async function checkFollowedPeople(catalog: MediaItem[]): Promise<Array<{person: string; item: MediaItem}>> {
  if (running || !tmdbKey() || catalog.length === 0) return [];
  running = true;
  const found: Array<{person: string; item: MediaItem}> = [];
  try {
    const now = Date.now();
    const due = Object.values(store)
      .filter(p => now - p.checkedAt > CHECK_EVERY_MS)
      .slice(0, MAX_CHECKS_PER_RUN);
    for (const followed of due) {
      let person: TmdbPerson;
      try {
        person = await fetchPerson(followed.id);
      } catch {
        continue;
      }
      const known = new Set(followed.known);
      const fresh = inCatalog(person, catalog).filter(c => !known.has(c.key));
      for (const hit of fresh) {
        known.add(hit.key);
        found.push({person: followed.name, item: hit.item});
      }
      if (store[String(followed.id)]) {
        commit({...store, [String(followed.id)]: {...followed, known: [...known], checkedAt: Date.now()}});
      }
    }
  } finally {
    running = false;
  }
  return found;
}
