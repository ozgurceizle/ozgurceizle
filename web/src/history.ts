/**
 * İzleme geçmişi: hangi film/bölümün nerede bırakıldığını cihazda
 * (localStorage) tutar. Aynı film farklı sitelerden açılsa da tek kayıt olsun
 * diye anahtar sitenin adresi değil, tür + başlıktır.
 */
import {useMemo, useSyncExternalStore} from 'react';

import type {EpisodeItem, MediaItem} from './api';
import {paylasilir} from './esitle/birlesim';
import {degistirildi, silindi} from './esitle/silinen';
import {readStorage} from './player/playerUtils';
import {writeStorage} from './storage';
import {activeProfile, MAIN_PROFILE_ID, scopedKey} from './profiles';
import {proxySession, toSession} from './proxyUrl';

const STORAGE_KEY = 'ozgurceizle.history.v1';
const MAX_ENTRIES = 80;
/** Bundan kısa izlemeler kaydedilmez (yanlışlıkla açılanlar, yükleme anındaki 0. saniye). */
export const MIN_POSITION = 30;
/** Sürenin bu kadarı izlenince "izlendi" sayılır (jenerik kısmı kalsa da). */
const FINISHED_RATIO = 0.9;

export interface Progress {
  position: number;
  duration: number;
  finished: boolean;
  updatedAt: number;
}

export interface HistoryEntry extends Progress {
  key: string;
  /** Film ya da dizinin kendisi; yer kaplamasın diye bölüm listesi atılır. */
  item: MediaItem;
  /** Dizide en son izlenen bölüm. */
  episode: EpisodeItem | null;
  /** Son bölüm bittiyse sıradaki bölüm. */
  next: EpisodeItem | null;
  /** Dizide bölüm bazında ilerleme (anahtar: `episodeKey`). */
  episodes: Record<string, Progress>;
}

type Store = Record<string, HistoryEntry>;

function normalize(raw: string): string {
  return raw
    .toLocaleLowerCase('tr-TR')
    .replace(/ı/g, 'i')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * Yıl anahtara girmez: dizinin ayrıntı sayfası yılı kataloğdakinden farklı
 * (ya da boş) verebiliyor, o zaman kart ile kayıt eşleşmezdi.
 * Latin harfi olmayan ad boşa iner; o adlar aynı kaydı paylaşmasın diye olduğu gibi yazılır.
 */
// Raflar, türler ve geçmiş aynı içeriğin anahtarını defalarca sorar; binlerce başlıkta
// adı her seferinde yeniden normalleştirmek zayıf cihazlarda arayüzü donduruyordu.
const keys = new WeakMap<MediaItem, {title: string; type: string; key: string}>();

export function historyKey(item: MediaItem): string {
  const known = keys.get(item);
  if (known && known.title === item.title && known.type === item.mediaType) return known.key;
  const key = `${item.mediaType}|${normalize(item.title) || item.title.trim().toLowerCase()}`;
  keys.set(item, {title: item.title, type: item.mediaType, key});
  return key;
}

/** Sezon/bölüm numarası varsa onu kullanır; böylece başka siteden açılan aynı bölüm de eşleşir. */
export function episodeKey(ep: EpisodeItem): string {
  return ep.season > 0 || ep.episode > 0 ? `s${ep.season}e${ep.episode}` : ep.url;
}

/* ------------------------------------------------------------- depolama */

function parseHistory(raw: string): Store {
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
  const valid = (p: Progress) => Number.isFinite(p?.position) && p.position >= 0 &&
    Number.isFinite(p.duration) && typeof p.finished === 'boolean' && Number.isFinite(p.updatedAt);
  // Anahtarlar başka cihazdan gelebilir: `__proto__` adı nesneyi bozmasın diye tek tek atanmaz.
  return Object.fromEntries(Object.entries(parsed as Store)
    .filter(([key, entry]) => valid(entry) && entry.key === key && typeof entry.item?.title === 'string' && typeof entry.item.poster === 'string')
    .map(([key, entry]) => [key, {...entry, episodes: Object.fromEntries(Object.entries(entry.episodes ?? {}).filter(([, p]) => valid(p)))}]));
}

let store: Store = readStorage<Store>(STORAGE_KEY, parseHistory, {});
const listeners = new Set<() => void>();

function commit(next: Store) {
  store = next;
  writeStorage(STORAGE_KEY, JSON.stringify(next));
  listeners.forEach(fn => fn());
}

export function subscribeHistory(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

// Başka bir pencere (masaüstünde ikinci pencere) yazarsa burası da güncellensin.
if (typeof window !== 'undefined') {
  window.addEventListener('storage', e => {
    if (e.key !== scopedKey(STORAGE_KEY)) return;
    try {
      store = e.newValue ? parseHistory(e.newValue) : {};
    } catch {
      store = {};
    }
    listeners.forEach(fn => fn());
  });
}

/* -------------------------------------------------------------- yazma */

const islem = (key: string, alanlar?: string[]) => ({tur: 'gecmis', profil: activeProfile()?.id ?? MAIN_PROFILE_ID, anahtar: key, alanlar} as const);

function progressOf(position: number, duration: number, now: number): Progress {
  const hasDuration = Number.isFinite(duration) && duration > 0;
  return {
    position,
    duration: hasDuration ? duration : 0,
    finished: hasDuration && position / duration >= FINISHED_RATIO,
    updatedAt: now,
  };
}

function sortedEpisodes(series: MediaItem): EpisodeItem[] {
  return [...series.episodes].sort((a, b) => a.season - b.season || a.episode - b.episode);
}

function nextUnfinished(list: EpisodeItem[], current: EpisodeItem, episodes: Record<string, Progress>) {
  const key = episodeKey(current);
  const index = list.findIndex(e => episodeKey(e) === key);
  return index < 0 ? null : list.find((e, i) => i > index && !episodes[episodeKey(e)]?.finished) ?? null;
}

/**
 * Oynatıcı birkaç saniyede bir çağırır. `item` film ya da dizidir; dizide
 * `episode` izlenen bölümdür.
 */
export function recordProgress(item: MediaItem, episode: EpisodeItem | null, position: number, duration: number) {
  if (!Number.isFinite(position) || position < MIN_POSITION) return;
  const key = historyKey(item);
  const now = Date.now();
  const previous = store[key];
  const progress = progressOf(position, duration, now);

  let next: EpisodeItem | null = null;
  const episodes = {...(previous?.episodes ?? {})};
  if (episode) {
    episodes[episodeKey(episode)] = progress;
    if (progress.finished) {
      next = nextUnfinished(sortedEpisodes(item), episode, episodes);
    }
  }

  const entry: HistoryEntry = {
    ...progress,
    key,
    item: {...item, episodes: []},
    episode,
    next,
    episodes,
  };

  const updated: Store = {...store, [key]: entry};
  const keys = Object.keys(updated);
  if (keys.length > MAX_ENTRIES) {
    keys
      .sort((a, b) => updated[a].updatedAt - updated[b].updatedAt)
      .slice(0, keys.length - MAX_ENTRIES)
      .forEach(k => delete updated[k]);
  }
  degistirildi(islem(key, ['o', 's', ...(episode ? [`b:${episodeKey(episode)}`] : [])]));
  commit(updated);
}

/**
 * Elle "izlendi" işareti. Filmde içerik, dizide verilen bölümler (boşsa
 * hepsi) bitmiş sayılır; "Devam et"te sıradaki bölüm buna göre çıkar.
 */
export function markWatched(item: MediaItem, only: EpisodeItem[] = []) {
  const key = historyKey(item);
  const now = Date.now();
  const done: Progress = {position: 1, duration: 1, finished: true, updatedAt: now};
  const previous = store[key];
  const list = sortedEpisodes(item);
  const targets = item.mediaType === 'series' ? (only.length > 0 ? only : list) : [];
  const episodes = {...(previous?.episodes ?? {})};
  for (const ep of targets) episodes[episodeKey(ep)] = done;
  const last = targets.length > 0 ? [...targets].sort((a, b) => a.season - b.season || a.episode - b.episode).at(-1)! : null;
  const entry: HistoryEntry = {
    ...done,
    key,
    item: {...item, episodes: []},
    episode: last ?? previous?.episode ?? null,
    next: last ? nextUnfinished(list, last, episodes) : null,
    episodes,
  };
  degistirildi(islem(key, ['o', 's', ...targets.map(ep => `b:${episodeKey(ep)}`)]));
  commit({...store, [key]: entry});
}

/** Bölümlerin izleme bilgisini siler (izlenmedi yapar). */
export function unmarkEpisodes(item: MediaItem, only: EpisodeItem[]) {
  const key = historyKey(item);
  const previous = store[key];
  if (!previous) return;
  const episodes = {...(previous.episodes ?? {})};
  for (const ep of only) delete episodes[episodeKey(ep)];
  silindi(islem(key, only.map(ep => `b:${episodeKey(ep)}`)));
  commit({...store, [key]: {...previous, episodes}});
}

/** Kaydı tamamen siler ("Devam et" listesinden kaldırır). */
export function forgetEntry(key: string) {
  if (!store[key]) return;
  silindi({...islem(key), paylasilir: paylasilir(store[key].item)});
  const updated = {...store};
  delete updated[key];
  commit(updated);
}

/* -------------------------------------------------------------- okuma */

/** Bütün kayıtlar (dizi takibi ve istatistikler için). */
export function historyEntries(): HistoryEntry[] {
  return Object.values(store);
}

/** İzlenip bitmiş içerikler, en son izlenen önce ("İzlediklerin" şeridi). */
export function useFinishedEntries(limit = 24): HistoryEntry[] {
  const all = useSyncExternalStore(subscribeHistory, () => store);
  return useMemo(
    () =>
      Object.values(all)
        .filter(e => e.finished && (e.item.mediaType !== 'series' || !e.next))
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, limit),
    [all, limit],
  );
}

/** Kaldığı saniye; izlenmemiş, bitmiş ya da çok kısa izlenmişse 0. */
export function resumePosition(item: MediaItem | null, episode: EpisodeItem | null): number {
  if (!item) return 0;
  const entry = store[historyKey(item)];
  if (!entry) return 0;
  const progress = episode ? entry.episodes[episodeKey(episode)] : entry.episode ? undefined : entry;
  if (!progress || progress.finished || progress.position < MIN_POSITION) return 0;
  return progress.position;
}

/** Hook dışında okumak için (ör. tek tuşla oynatırken sıradaki bölümü bulmak). */
export function historyEntryFor(item: MediaItem): HistoryEntry | null {
  return store[historyKey(item)] ?? null;
}

export function useHistoryEntry(item: MediaItem | null): HistoryEntry | null {
  const key = item ? historyKey(item) : '';
  return useSyncExternalStore(subscribeHistory, () => (key ? store[key] ?? null : null));
}

/** Kalınan bölüm (bitmediyse) ya da sıradaki bölüm. Dizi değilse null. */
export function continueEpisode(entry: HistoryEntry | null): {episode: EpisodeItem; progress: Progress | null} | null {
  if (!entry?.episode) return null;
  const last = entry.episodes[episodeKey(entry.episode)] ?? null;
  if (last && !last.finished) return {episode: entry.episode, progress: last};
  if (entry.next) return {episode: entry.next, progress: entry.episodes[episodeKey(entry.next)] ?? null};
  return null;
}

/** Film bitmiş ya da dizinin son bölümü de izlenmiş mi? */
export function isWatched(item: MediaItem): boolean {
  const entry = store[historyKey(item)];
  return entry ? !isUnfinished(entry) : false;
}

/** "Devam et" satırında gösterilecek kayıtlar, en yeniden eskiye. */
export function isUnfinished(entry: HistoryEntry): boolean {
  return entry.episode ? continueEpisode(entry) !== null : !entry.finished;
}

/**
 * Afişler yerel vekilden geçer ve vekilin portu ile anahtarı her açılışta
 * değişir; kayıtlı afiş adresini bu oturumunkine taşır (bkz. proxyUrl.ts).
 */
export function useContinueWatching(catalog: MediaItem[]): HistoryEntry[] {
  const snapshot = useSyncExternalStore(subscribeHistory, () => store);
  const session = useMemo(() => proxySession(catalog), [catalog]);

  return useMemo(
    () =>
      Object.values(snapshot)
        .filter(isUnfinished)
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .map(entry => {
          const poster = toSession(entry.item.poster, session);
          return poster === entry.item.poster ? entry : {...entry, item: {...entry.item, poster}};
        }),
    [snapshot, session],
  );
}

/** "12 dk kaldı" / "1 sa 5 dk kaldı". */
export function remainingLabel(progress: Progress): string | null {
  if (progress.duration <= 0) return null;
  const minutes = Math.max(1, Math.round((progress.duration - progress.position) / 60));
  if (minutes < 60) return `${minutes} dk kaldı`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest > 0 ? `${hours} sa ${rest} dk kaldı` : `${hours} sa kaldı`;
}

export function progressRatio(progress: Progress): number {
  return progress.duration > 0 ? Math.min(1, progress.position / progress.duration) : 0;
}
