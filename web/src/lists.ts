/**
 * Kullanıcının kendi listeleri ("Sonra izle" ve istediği kadar fazlası).
 * Cihazda (localStorage) durur. Öğeler izleme geçmişiyle aynı anahtarla
 * (tür + başlık) tutulur; aynı film iki kez eklenmez.
 */
import {useMemo, useSyncExternalStore} from 'react';

import type {MediaItem} from './api';
import {historyKey} from './history';
import {readStorage, writeStorage} from './player/playerUtils';

const STORAGE_KEY = 'ozgurceizle.lists.v1';
/** Silinemeyen, her zaman var olan liste. */
export const WATCH_LATER_ID = 'later';

export interface ListEntry {
  key: string;
  item: MediaItem;
  addedAt: number;
}

export interface UserList {
  id: string;
  name: string;
  createdAt: number;
  /** En son eklenen başta. */
  entries: ListEntry[];
}

function defaults(): UserList[] {
  return [{id: WATCH_LATER_ID, name: 'Sonra izle', createdAt: 0, entries: []}];
}

let lists: UserList[] = readStorage<UserList[]>(
  STORAGE_KEY,
  raw => {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return undefined;
    const list = parsed as UserList[];
    return list.some(l => l.id === WATCH_LATER_ID) ? list : [...defaults(), ...list];
  },
  defaults(),
);
const listeners = new Set<() => void>();

function commit(next: UserList[]) {
  lists = next;
  writeStorage(STORAGE_KEY, JSON.stringify(next));
  listeners.forEach(fn => fn());
}

function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

if (typeof window !== 'undefined') {
  window.addEventListener('storage', e => {
    if (e.key !== STORAGE_KEY) return;
    try {
      lists = e.newValue ? (JSON.parse(e.newValue) as UserList[]) : defaults();
    } catch {
      lists = defaults();
    }
    listeners.forEach(fn => fn());
  });
}

/* -------------------------------------------------------------- yazma */

export function createList(name: string): string {
  const id = `l${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  commit([...lists, {id, name: name.trim() || 'Yeni liste', createdAt: Date.now(), entries: []}]);
  return id;
}

export function renameList(id: string, name: string) {
  const trimmed = name.trim();
  if (!trimmed) return;
  commit(lists.map(l => (l.id === id ? {...l, name: trimmed} : l)));
}

export function deleteList(id: string) {
  if (id === WATCH_LATER_ID) return;
  commit(lists.filter(l => l.id !== id));
}

export function addToList(id: string, item: MediaItem) {
  const key = historyKey(item);
  commit(
    lists.map(l =>
      l.id !== id || l.entries.some(e => e.key === key)
        ? l
        : {...l, entries: [{key, item: {...item, episodes: []}, addedAt: Date.now()}, ...l.entries]},
    ),
  );
}

export function removeFromList(id: string, item: MediaItem) {
  const key = historyKey(item);
  commit(lists.map(l => (l.id === id ? {...l, entries: l.entries.filter(e => e.key !== key)} : l)));
}

export function toggleInList(id: string, item: MediaItem) {
  const list = lists.find(l => l.id === id);
  if (list?.entries.some(e => e.key === historyKey(item))) removeFromList(id, item);
  else addToList(id, item);
}

/* -------------------------------------------------------------- okuma */

export function useLists(): UserList[] {
  return useSyncExternalStore(subscribe, () => lists);
}

/** Bu öğenin bulunduğu listelerin kimlikleri. */
export function useListIdsFor(item: MediaItem | null): Set<string> {
  const all = useLists();
  return useMemo(() => {
    if (!item) return new Set<string>();
    const key = historyKey(item);
    return new Set(all.filter(l => l.entries.some(e => e.key === key)).map(l => l.id));
  }, [all, item]);
}

const PROXY_ORIGIN = /^http:\/\/127\.0\.0\.1:\d+\//;

/**
 * Listenin öğeleri, afiş adresleri bu oturumun vekil portuna taşınmış olarak
 * (port her açılışta değişir; güncel port kataloğdaki bir afişten okunur).
 */
export function listItems(list: UserList, catalog: MediaItem[]): MediaItem[] {
  const origin = catalog.map(i => PROXY_ORIGIN.exec(i.poster)?.[0]).find(Boolean);
  return list.entries.map(e =>
    origin && PROXY_ORIGIN.test(e.item.poster) ? {...e.item, poster: e.item.poster.replace(PROXY_ORIGIN, origin)} : e.item,
  );
}
