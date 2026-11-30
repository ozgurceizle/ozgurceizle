/**
 * Beğendim / beğenmedim ve buna dayalı "Sana özel" öneri. Puan; beğenilen
 * ve izlenen içeriklerin türleri, oyuncuları ve yönetmenleriyle örtüşmeden
 * gelir, beğenilmeyenlerinkiler düşer. Bilgiler sitelerin kendi
 * sayfalarından (meta.ts) okunur; TMDB anahtarı gerekmez. Profil başına.
 */
import {useMemo, useSyncExternalStore} from 'react';

import type {MediaItem} from './api';
import {historyEntries, historyKey, isWatched} from './history';
import {metaOf, useMetaVersion} from './meta';
import {scopedKey} from './profiles';

export type Taste = 'like' | 'dislike';

const KEY = 'ozgurceizle.tastes.v1';

type Store = Record<string, {taste: Taste; item: MediaItem; at: number}>;

function load(): Store {
  try {
    const raw = window.localStorage.getItem(scopedKey(KEY));
    return raw ? (JSON.parse(raw) as Store) : {};
  } catch {
    return {};
  }
}

let store: Store = typeof window === 'undefined' ? {} : load();
const listeners = new Set<() => void>();

function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export function setTaste(item: MediaItem, taste: Taste | null) {
  const key = historyKey(item);
  const next = {...store};
  if (taste) next[key] = {taste, item: {...item, episodes: []}, at: Date.now()};
  else delete next[key];
  store = next;
  try {
    window.localStorage.setItem(scopedKey(KEY), JSON.stringify(next));
  } catch {
    /* kota */
  }
  listeners.forEach(fn => fn());
}

export function useTaste(item: MediaItem | null): Taste | null {
  const all = useSyncExternalStore(subscribe, () => store);
  return item ? all[historyKey(item)]?.taste ?? null : null;
}

function features(item: MediaItem): string[] {
  const meta = metaOf(item);
  if (!meta) return [];
  return [
    ...meta.genres.map(g => `g:${g}`),
    ...meta.cast.slice(0, 5).map(c => `c:${c}`),
    ...meta.directors.map(d => `d:${d}`),
  ];
}

const WEIGHT: Record<string, number> = {g: 1, c: 1.5, d: 2};

/** Katalogdan, izlenmemiş ve beğenilmemiş olmayan içerikler arasından en uygun olanlar. */
export function useForYou(catalog: MediaItem[], limit = 16): MediaItem[] {
  const tastes = useSyncExternalStore(subscribe, () => store);
  const metaVersion = useMetaVersion();
  return useMemo(() => {
    const profile = new Map<string, number>();
    const add = (item: MediaItem, w: number) => {
      for (const f of features(item)) profile.set(f, (profile.get(f) ?? 0) + w * (WEIGHT[f[0]!] ?? 1));
    };
    for (const e of historyEntries()) add(e.item, e.finished ? 1 : 0.5);
    for (const t of Object.values(tastes)) add(t.item, t.taste === 'like' ? 3 : -3);
    if (profile.size === 0) return [];
    const skip = new Set(Object.keys(tastes));
    return catalog
      .filter(i => !skip.has(historyKey(i)) && !isWatched(i))
      .map(i => ({i, score: features(i).reduce((sum, f) => sum + (profile.get(f) ?? 0), 0)}))
      .filter(x => x.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
      .map(x => x.i);
    // metaVersion: tür bilgisi arka planda geldikçe yeniden hesapla
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [catalog, tastes, metaVersion, limit]);
}
