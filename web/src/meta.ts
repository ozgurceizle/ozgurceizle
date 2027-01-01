/**
 * Tür, oyuncu, yönetmen, süre ve açıklama: sitelerin film sayfalarından
 * (Rust: meta.rs). Katalog yüklenince arka planda birkaç sayfa birden
 * okunur; sonuç cihazda saklanır, her başlık bir kez okunur (bilgisi 30
 * gün sonra tazelenir). Açılan bir film beklemeden öne alınır.
 */
import {useEffect, useMemo, useSyncExternalStore} from 'react';
import {invoke} from '@tauri-apps/api/core';

import {ozellikVar} from './kopruModu';
import type {MediaItem} from './api';
import {historyKey} from './history';
import {backgroundTurn} from './background';
import {parseMap, writeCacheMap} from './storage';

export interface MediaMeta {
  genres: string[];
  cast: string[];
  directors: string[];
  durationMin: number | null;
  description: string | null;
  rating: number | null;
  /** Yerli yapım (sitenin "Yerli" kategorisi ya da ülke bilgisi). */
  local?: boolean;
}

interface Stored extends MediaMeta {
  /** When it was read (ms). */
  at: number;
}

// v2: "local" (yerli) alanı eklendi; eski kayıtlarda olmadığı için baştan okunur.
const STORAGE_KEY = 'ozgurceizle.meta.v2';
const MAX_ENTRIES = 4000;
const STALE_MS = 30 * 24 * 60 * 60 * 1000;
const BATCH = 12;

/** Display order of the genre rails and the filter. */
export const GENRES = [
  'Aksiyon', 'Komedi', 'Dram', 'Korku', 'Gerilim', 'Bilim Kurgu', 'Fantastik', 'Macera', 'Romantik', 'Suç',
  'Gizem', 'Animasyon', 'Anime', 'Aile', 'Belgesel', 'Savaş', 'Tarih', 'Biyografi', 'Müzik', 'Western', 'Spor',
];

function load(): Record<string, Stored> {
  try {
    const saved = parseMap<Stored>(window.localStorage.getItem(STORAGE_KEY));
    for (const key of Object.keys(saved)) if (!Array.isArray(saved[key]!.genres)) delete saved[key];
    return saved;
  } catch {
    return {};
  }
}

let store: Record<string, Stored> = typeof window === 'undefined' ? {} : load();
const listeners = new Set<() => void>();
let saveTimer: number | null = null;

/** Arrivals are announced at most this often: every announcement re-renders the catalog. */
const PUBLISH_EVERY_MS = 2500;
const SAVE_EVERY_MS = 20_000;
/** While the user scrolls, announcements wait until scrolling stops. */
const SCROLL_QUIET_MS = 800;
let lastScrollAt = 0;
if (typeof window !== 'undefined') {
  window.addEventListener(
    'scroll',
    () => {
      lastScrollAt = Date.now();
    },
    {capture: true, passive: true},
  );
}
let publishTimer: number | null = null;

function publish(now = false) {
  if (now) {
    if (publishTimer !== null) window.clearTimeout(publishTimer);
    publishTimer = null;
    flush();
    return;
  }
  if (publishTimer === null) publishTimer = window.setTimeout(flushWhenQuiet, PUBLISH_EVERY_MS);
}

function flushWhenQuiet() {
  const sinceScroll = Date.now() - lastScrollAt;
  if (sinceScroll < SCROLL_QUIET_MS) {
    publishTimer = window.setTimeout(flushWhenQuiet, SCROLL_QUIET_MS - sinceScroll);
    return;
  }
  publishTimer = null;
  flush();
}

function flush() {
  store = {...store};
  listeners.forEach(fn => fn());
  // The whole store (up to ~2.7 MB) is written each time: during a crawl that stalled the
  // page every few seconds, so arrivals are gathered and written at most this often.
  saveTimer ??= window.setTimeout(save, SAVE_EVERY_MS);
}

function save() {
  if (saveTimer !== null) window.clearTimeout(saveTimer);
  saveTimer = null;
  const byAge = Object.entries(store).sort(([, a], [, b]) => a.at - b.at);
  for (const [key] of byAge.slice(0, Math.max(0, byAge.length - MAX_ENTRIES))) delete store[key];
  writeCacheMap(STORAGE_KEY, Object.fromEntries(byAge.slice(-MAX_ENTRIES)));
}

// Uygulama kapanırken ya da arkaya geçerken (Android sonra sessizce öldürebilir) bekleyen yazma kaybolmasın.
if (typeof window !== 'undefined') {
  const saveNow = () => {
    if (saveTimer !== null) save();
  };
  window.addEventListener('pagehide', saveNow);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) saveNow();
  });
}

/** Yeni bilgi geldikçe `fn` çağrılır; aboneliği bitiren işlevi döner. */
export function onMetaChange(fn: () => void): () => void {
  return subscribe(fn);
}

function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

function needsFetch(item: MediaItem): boolean {
  const s = store[historyKey(item)];
  return !s || Date.now() - s.at > STALE_MS;
}

const inFlight = new Set<string>();

async function fetchBatch(items: MediaItem[], isUrgent = false) {
  if (!ozellikVar('siteBilgisi')) return;
  const requests = items
    .filter(i => !inFlight.has(historyKey(i)))
    .map(i => ({key: historyKey(i), urls: [i.url, ...i.alternateMatches.map(a => a.url)]}));
  if (requests.length === 0) return;
  requests.forEach(r => inFlight.add(r.key));
  try {
    const found = await invoke<Record<string, MediaMeta>>('media_meta', {requests});
    const now = Date.now();
    for (const r of requests) {
      // Titles with nothing found are remembered too, so they are not re-read every start.
      const m = found[r.key];
      store[r.key] = m
        ? {...m, at: now}
        : {genres: [], cast: [], directors: [], durationMin: null, description: null, rating: null, at: now};
    }
    publish(isUrgent);
  } catch {
    /* outside Tauri or a network hiccup: tried again next start */
  } finally {
    requests.forEach(r => inFlight.delete(r.key));
  }
}

let crawling = false;
/** Reads the pages of every catalog title not known yet, a batch at a time. */
export async function crawlCatalog(catalog: MediaItem[]) {
  if (crawling || !ozellikVar('siteBilgisi')) return;
  crawling = true;
  try {
    const todo = catalog.filter(needsFetch);
    for (let i = 0; i < todo.length; i += BATCH) {
      await backgroundTurn();
      await fetchBatch(todo.slice(i, i + BATCH));
      await new Promise(r => window.setTimeout(r, 300));
    }
  } finally {
    crawling = false;
  }
}

/** For the title the user just opened: read it now, ahead of the crawl. */
export function ensureMeta(item: MediaItem | null) {
  if (item && needsFetch(item)) void fetchBatch([item], true);
}

export function useMeta(item: MediaItem | null): MediaMeta | null {
  const key = item ? historyKey(item) : '';
  useEffect(() => ensureMeta(item), [item]);
  return useSyncExternalStore(subscribe, () => (key ? store[key] ?? null : null));
}

export function metaOf(item: MediaItem): MediaMeta | null {
  return store[historyKey(item)] ?? null;
}

/** Re-renders whenever new information arrives (for genre rails and filters); never while `isNeeded` is false. */
export function useMetaVersion(isNeeded = true): Record<string, Stored> {
  return useSyncExternalStore(subscribe, () => (isNeeded ? store : NOTHING));
}
const NOTHING: Record<string, Stored> = {};

/** Catalog titles grouped by genre, genres in display order, only those with enough titles. */
export function useGenreGroups(items: MediaItem[], minItems = 6): {genre: string; items: MediaItem[]}[] {
  const snapshot = useMetaVersion();
  return useMemo(() => {
    const groups = new Map<string, MediaItem[]>();
    for (const item of items) {
      for (const g of snapshot[historyKey(item)]?.genres ?? []) {
        const list = groups.get(g) ?? [];
        list.push(item);
        groups.set(g, list);
      }
    }
    return GENRES.filter(g => (groups.get(g)?.length ?? 0) >= minItems).map(g => ({genre: g, items: groups.get(g) ?? []}));
  }, [items, snapshot, minItems]);
}

export function durationLabel(min: number | null): string | null {
  if (!min) return null;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return h ? `${h} sa ${m ? `${m} dk` : ''}`.trim() : `${m} dk`;
}

/** A card's genre line: re-renders only when this title's genres change. */
export function useMetaGenres(item: MediaItem, count = 2): string {
  const key = historyKey(item);
  return useSyncExternalStore(subscribe, () => store[key]?.genres.slice(0, count).join(', ') ?? '');
}
