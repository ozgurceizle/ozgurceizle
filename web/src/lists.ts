/**
 * Kullanıcının kendi listeleri ("Sonra izle" ve istediği kadar fazlası).
 * Cihazda (localStorage) durur. Öğeler izleme geçmişiyle aynı anahtarla
 * (tür + başlık) tutulur; aynı film iki kez eklenmez.
 */
import {useMemo, useSyncExternalStore} from 'react';

import type {MediaItem} from './api';
import {paylasilir} from './esitle/birlesim';
import {degistirildi, silindi} from './esitle/silinen';
import {historyKey} from './history';
import {readStorage} from './player/playerUtils';
import {writeStorage} from './storage';
import {activeProfile, MAIN_PROFILE_ID, scopedKey} from './profiles';
import {proxySession, toSession} from './proxyUrl';

const STORAGE_KEY = 'ozgurceizle.lists.v1';
/** Silinemeyen, her zaman var olan listeler. */
export const WATCH_LATER_ID = 'later';
export const FAVORITES_ID = 'favorites';
const BUILT_IN = new Set([WATCH_LATER_ID, FAVORITES_ID]);

export function isBuiltInList(id: string): boolean {
  return BUILT_IN.has(id);
}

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
  return [
    {id: WATCH_LATER_ID, name: 'İzlemek istediklerim', createdAt: 0, entries: []},
    {id: FAVORITES_ID, name: 'Favorilerim', createdAt: 1, entries: []},
  ];
}

/** Eksik yerleşik listeleri ekler; eski varsayılan adı ("Sonra izle") yeniler. */
function withBuiltIns(list: UserList[]): UserList[] {
  // Bozuk kayıt bütün uygulamayı düşürmesin: biçimi tutmayan liste ve öğe atılır.
  const valid = list.filter(l => typeof l?.id === 'string' && Array.isArray(l.entries)).map(l => {
    const entries = l.entries.filter(e => typeof e?.key === 'string' && typeof e.item?.title === 'string');
    return entries.length === l.entries.length ? l : {...l, entries};
  });
  const fixed = valid.map(l => (l.id === WATCH_LATER_ID && l.name === 'Sonra izle' ? {...l, name: 'İzlemek istediklerim'} : l));
  const missing = defaults().filter(d => !fixed.some(l => l.id === d.id));
  // Yerleşik listeler her zaman başta: önce "İzlemek istediklerim", sonra "Favorilerim".
  const builtIns = defaults()
    .map(d => fixed.find(l => l.id === d.id) ?? missing.find(m => m.id === d.id))
    .filter((l): l is UserList => Boolean(l));
  return [...builtIns, ...fixed.filter(l => !BUILT_IN.has(l.id))];
}

let lists: UserList[] = readStorage<UserList[]>(
  STORAGE_KEY,
  raw => {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return undefined;
    return withBuiltIns(parsed as UserList[]);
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
    if (e.key !== scopedKey(STORAGE_KEY)) return;
    try {
      lists = e.newValue ? withBuiltIns(JSON.parse(e.newValue) as UserList[]) : defaults();
    } catch {
      lists = defaults();
    }
    listeners.forEach(fn => fn());
  });
}

/* -------------------------------------------------------------- yazma */

const islem = (id: string, key?: string) => ({
  tur: key === undefined ? 'liste' : 'oge', profil: activeProfile()?.id ?? MAIN_PROFILE_ID, anahtar: key === undefined ? id : JSON.stringify([id, key]),
} as const);

export function createList(name: string): string {
  const id = `l${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  commit([...lists, {id, name: name.trim() || 'Yeni liste', createdAt: Date.now(), entries: []}]);
  return id;
}

export function renameList(id: string, name: string) {
  const trimmed = name.trim();
  if (!trimmed) return;
  degistirildi({...islem(id), alanlar: ['ad']});
  commit(lists.map(l => (l.id === id ? {...l, name: trimmed} : l)));
}

export function deleteList(id: string) {
  if (BUILT_IN.has(id)) return;
  silindi(islem(id));
  commit(lists.filter(l => l.id !== id));
}

export function addToList(id: string, item: MediaItem) {
  const key = historyKey(item);
  if (!lists.some(l => l.id === id && !l.entries.some(e => e.key === key))) return;
  degistirildi(islem(id, key));
  commit(
    lists.map(l =>
      l.id !== id
        ? l
        : {...l, entries: [{key, item: {...item, episodes: []}, addedAt: Date.now()}, ...l.entries]},
    ),
  );
}

export function removeFromList(id: string, item: MediaItem) {
  const key = historyKey(item);
  const entry = lists.find(l => l.id === id)?.entries.find(e => e.key === key);
  if (!entry) return;
  silindi({...islem(id, key), paylasilir: paylasilir(entry.item)});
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

/**
 * Listenin öğeleri, afiş adresleri bu oturumun vekil portuna ve anahtarına
 * taşınmış olarak (ikisi de her açılışta değişir; bkz. proxyUrl.ts).
 */
export function listItems(list: UserList, catalog: MediaItem[]): MediaItem[] {
  const session = proxySession(catalog);
  return list.entries.map(e => {
    const poster = toSession(e.item.poster, session);
    return poster === e.item.poster ? e.item : {...e.item, poster};
  });
}
