/**
 * Dizi takibi: izlenen dizilerin bölüm listesi arka planda ara ara yeniden
 * okunur; son bilinen bölümden sonra bölüm geldiyse dizi "yeni bölüm" diye
 * işaretlenir. Dizi sayfası açılınca işaret kalkar. Cihazda saklanır.
 */
import {useMemo, useSyncExternalStore} from 'react';

import {api} from './api';
import type {EpisodeItem, MediaItem} from './api';
import {degistirildi} from './esitle/silinen';
import {historyEntries, historyKey} from './history';
import {readStorage} from './player/playerUtils';
import {activeProfile, MAIN_PROFILE_ID, scopedKey} from './profiles';
import {writeStorage} from './storage';
import {proxySession, toSession} from './proxyUrl';

const STORAGE_KEY = 'ozgurceizle.follow.v1';
/** A series is checked again at most this often. */
const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;
/** Only series watched within this window are followed. */
const FOLLOW_WINDOW_MS = 120 * 24 * 60 * 60 * 1000;
const MAX_CHECKS_PER_RUN = 20;

export interface FollowState {
  /** Episode count last seen by the user (on the series page or when first followed). */
  seenCount: number;
  /** Episode count found by the last check. */
  latestCount: number;
  /** Newest episode found by the last check. */
  latest: EpisodeItem | null;
  checkedAt: number;
  /** The series as recorded (no episode list). */
  item: MediaItem;
}

type Store = Record<string, FollowState>;

const load = () => readStorage<Store>(
  STORAGE_KEY,
  raw => {
    const v: unknown = JSON.parse(raw);
    if (!v || typeof v !== 'object') return undefined;
    // Eksik kayıt raf çizilirken çöküyordu.
    return Object.fromEntries(Object.entries(v as Store).filter(([, s]) => typeof s?.item?.title === 'string'));
  },
  {},
);
let store: Store = load();
const listeners = new Set<() => void>();

// Başka pencere ya da eşitleme yazdı.
if (typeof window !== 'undefined') {
  window.addEventListener('storage', e => {
    if (e.key !== scopedKey(STORAGE_KEY)) return;
    store = load();
    listeners.forEach(fn => fn());
  });
}
function commit(next: Store) {
  store = next;
  writeStorage(STORAGE_KEY, JSON.stringify(next));
  listeners.forEach(fn => fn());
}
function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

function newest(episodes: EpisodeItem[]): EpisodeItem | null {
  return episodes.reduce<EpisodeItem | null>(
    (best, e) => (!best || e.season > best.season || (e.season === best.season && e.episode > best.episode) ? e : best),
    null,
  );
}

export function newEpisodeCount(state: FollowState | undefined): number {
  return state ? Math.max(0, state.latestCount - state.seenCount) : 0;
}

/** Called when the series page shows the full episode list: the user has now seen what exists. */
export function markSeen(item: MediaItem, episodes: EpisodeItem[]) {
  if (episodes.length === 0) return;
  const key = historyKey(item);
  const prev = store[key];
  if (!prev) return;
  if (prev.seenCount === episodes.length && prev.latestCount === episodes.length) return;
  degistirildi({tur: 'takip', profil: activeProfile()?.id ?? MAIN_PROFILE_ID, anahtar: key, alanlar: ['g']});
  commit({
    ...store,
    [key]: {...prev, seenCount: episodes.length, latestCount: episodes.length, latest: newest(episodes), checkedAt: Date.now()},
  });
}

/** Takip edilen diziler (yayın takvimi için), en son denetlenen önce. */
export function followedSeries(): MediaItem[] {
  return Object.values(store)
    .sort((a, b) => b.checkedAt - a.checkedAt)
    .map(s => s.item);
}

let running = false;
/**
 * Re-reads the episode lists of recently watched series (a few at a time,
 * each at most every 6 hours). Returns how many series have new episodes.
 */
export async function checkFollowedSeries(): Promise<number> {
  if (running) return 0;
  running = true;
  try {
    const now = Date.now();
    const series = historyEntries()
      .filter(e => e.episode && e.item.mediaType === 'series' && now - e.updatedAt < FOLLOW_WINDOW_MS)
      .sort((a, b) => b.updatedAt - a.updatedAt);
    const due = series.filter(e => now - (store[e.key]?.checkedAt ?? 0) > CHECK_EVERY_MS).slice(0, MAX_CHECKS_PER_RUN);
    for (const entry of due) {
      let details: MediaItem | null = null;
      try {
        details = await api.details(entry.item);
      } catch {
        details = null;
      }
      const episodes = details?.episodes ?? [];
      if (episodes.length === 0) continue;
      const prev = store[entry.key];
      commit({
        ...store,
        [entry.key]: {
          // First time: everything that exists now counts as already seen.
          seenCount: prev ? prev.seenCount : episodes.length,
          latestCount: episodes.length,
          latest: newest(episodes),
          checkedAt: Date.now(),
          item: {...entry.item, episodes: []},
        },
      });
    }
    return Object.values(store).filter(s => newEpisodeCount(s) > 0).length;
  } finally {
    running = false;
  }
}

export function useFollowState(item: MediaItem | null): FollowState | undefined {
  const key = item ? historyKey(item) : '';
  return useSyncExternalStore(subscribe, () => (key ? store[key] : undefined));
}

/** Series with new episodes, newest check first, posters moved to this session's proxy port and key. */
export function useNewEpisodeSeries(catalog: MediaItem[]): {item: MediaItem; count: number; latest: EpisodeItem | null}[] {
  const snapshot = useSyncExternalStore(subscribe, () => store);
  const session = useMemo(() => proxySession(catalog), [catalog]);
  return useMemo(() => Object.values(snapshot)
    .filter(s => newEpisodeCount(s) > 0)
    .sort((a, b) => b.checkedAt - a.checkedAt)
    .map(s => ({
      item: {...s.item, poster: toSession(s.item.poster, session)},
      count: newEpisodeCount(s),
      latest: s.latest,
    })), [snapshot, session]);
}
