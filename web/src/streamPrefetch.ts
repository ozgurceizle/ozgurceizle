/**
 * Akış ön-yükleme (anında başlama): detay sayfası açıldığında veya masaüstünde
 * kart önizlemesi yeterince beklendiğinde akış arka planda çözülmeye başlar;
 * Oynat'a basınca süren ya da tamamlanmış söz (promise) kullanılır.
 *
 * Kurallar:
 * - Anahtar başına en fazla bir uçuşta (in-flight) istek.
 * - Sonuçlar en fazla 3 dakika tutulur (imzalı yayın adreslerinin süresi dolar).
 * - En fazla 6 kayıt tutulur (LRU).
 * - Başarısız ya da boş dönen istekler önbellekten silinir; Oynat yeniden dener.
 * - Düşük bellekli TV (`mistick`) katmanında ön-yükleme ve önbellek kapalıdır.
 * - Hiçbir zaman kendiliğinden oynatma başlatmaz.
 */
import {api, playableSources} from './api';
import type {EpisodeItem, MediaItem, StreamResult} from './api';
import {detectDeviceTier} from './player/deviceProfile';
import type {DeviceTier} from './player/deviceProfile';

export const PREFETCH_TTL_MS = 3 * 60 * 1000;
export const PREFETCH_MAX_ENTRIES = 6;

export interface StreamPrefetchOptions {
  movieStream?: (item: MediaItem) => Promise<StreamResult | null>;
  episodeStream?: (show: MediaItem, episode: EpisodeItem) => Promise<StreamResult | null>;
  getDeviceTier?: () => DeviceTier;
  now?: () => number;
  ttlMs?: number;
  maxEntries?: number;
}

interface CacheEntry {
  createdAt: number;
  promise: Promise<StreamResult | null>;
}

type TitleKey = Pick<MediaItem, 'url' | 'title' | 'year' | 'providerId'>;

/** Kayıt yalnız aynı site, ad ve yıl (dizide aynı sezon ve bölüm) için kullanılır. */
const titleKey = (item: TitleKey) => [item.providerId, item.url, item.title, item.year ?? ''].join('|');

export function moviePrefetchKey(item: TitleKey): string {
  return `movie:${titleKey(item)}`;
}

export function episodePrefetchKey(show: TitleKey, episode: Pick<EpisodeItem, 'url' | 'season' | 'episode'>): string {
  return `episode:${titleKey(show)}|${episode.season}x${episode.episode}|${episode.url}`;
}

export function createStreamPrefetch(options: StreamPrefetchOptions = {}) {
  const movieStream = options.movieStream ?? ((item: MediaItem) => api.movieStream(item));
  const episodeStream = options.episodeStream ?? ((show: MediaItem, ep: EpisodeItem) => api.episodeStream(show, ep));
  const getDeviceTier = options.getDeviceTier ?? (() => detectDeviceTier());
  const now = options.now ?? (() => Date.now());
  const ttlMs = options.ttlMs ?? PREFETCH_TTL_MS;
  const maxEntries = options.maxEntries ?? PREFETCH_MAX_ENTRIES;

  const cache = new Map<string, CacheEntry>();

  const isExpired = (entry: CacheEntry, nowMs: number) => nowMs - entry.createdAt >= ttlMs;

  const pruneExpired = (nowMs: number) => {
    for (const [key, entry] of cache) {
      if (isExpired(entry, nowMs)) cache.delete(key);
    }
  };

  const getOrFetch = (key: string, fetcher: () => Promise<StreamResult | null>): Promise<StreamResult | null> => {
    const nowMs = now();
    const existing = cache.get(key);
    if (existing) {
      if (!isExpired(existing, nowMs)) {
        // LRU sırasını güncelle; TTL ilk oluşturulma anından itibaren sabit kalır.
        cache.delete(key);
        cache.set(key, existing);
        return existing.promise;
      }
      cache.delete(key);
    }

    pruneExpired(nowMs);
    while (cache.size >= maxEntries) {
      const oldest = cache.keys().next().value;
      if (oldest === undefined) break;
      cache.delete(oldest);
    }

    const entry: CacheEntry = {createdAt: nowMs, promise: Promise.resolve(null)};
    let raw: Promise<StreamResult | null>;
    try {
      raw = Promise.resolve(fetcher());
    } catch (err) {
      raw = Promise.reject(err);
    }
    const promise = raw.then(
      result => {
        if (!result || playableSources(result).length === 0) {
          if (cache.get(key) === entry) cache.delete(key);
        }
        return result;
      },
      err => {
        if (cache.get(key) === entry) cache.delete(key);
        throw err;
      },
    );
    entry.promise = promise;
    cache.set(key, entry);
    return promise;
  };

  return {
    prefetchMovie(item: MediaItem): void {
      if (getDeviceTier() === 'mistick') return;
      void getOrFetch(moviePrefetchKey(item), () => movieStream(item)).catch(() => undefined);
    },
    prefetchEpisode(show: MediaItem, episode: EpisodeItem): void {
      if (getDeviceTier() === 'mistick') return;
      void getOrFetch(episodePrefetchKey(show, episode), () => episodeStream(show, episode)).catch(() => undefined);
    },
    resolveMovieStream(item: MediaItem): Promise<StreamResult | null> {
      if (getDeviceTier() === 'mistick') return movieStream(item);
      return getOrFetch(moviePrefetchKey(item), () => movieStream(item));
    },
    resolveEpisodeStream(show: MediaItem, episode: EpisodeItem): Promise<StreamResult | null> {
      if (getDeviceTier() === 'mistick') return episodeStream(show, episode);
      return getOrFetch(episodePrefetchKey(show, episode), () => episodeStream(show, episode));
    },
    clear(): void {
      cache.clear();
    },
    size(): number {
      pruneExpired(now());
      return cache.size;
    },
  };
}

const defaultPrefetch = createStreamPrefetch();

export const prefetchMovie = (item: MediaItem): void => defaultPrefetch.prefetchMovie(item);
export const prefetchEpisode = (show: MediaItem, episode: EpisodeItem): void => defaultPrefetch.prefetchEpisode(show, episode);
export const resolveMovieStream = (item: MediaItem): Promise<StreamResult | null> => defaultPrefetch.resolveMovieStream(item);
export const resolveEpisodeStream = (show: MediaItem, episode: EpisodeItem): Promise<StreamResult | null> =>
  defaultPrefetch.resolveEpisodeStream(show, episode);
export const clearStreamPrefetch = (): void => defaultPrefetch.clear();
