import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import type {EpisodeItem, MediaItem, StreamResult} from './api';
import {PREFETCH_MAX_ENTRIES, PREFETCH_TTL_MS, createStreamPrefetch, episodePrefetchKey, moviePrefetchKey} from './streamPrefetch';

function movie(id: string): MediaItem {
  return {
    title: `Film ${id}`,
    url: `https://ornek.test/film/${id}`,
    poster: '',
    mediaType: 'movie',
    providerId: 'test',
    providerName: 'Test',
    episodes: [],
    alternateMatches: [],
  };
}

function series(id: string, episodes: EpisodeItem[] = []): MediaItem {
  return {
    title: `Dizi ${id}`,
    url: `https://ornek.test/dizi/${id}`,
    poster: '',
    mediaType: 'series',
    providerId: 'test',
    providerName: 'Test',
    episodes,
    alternateMatches: [],
  };
}

function episode(id: string, season = 1, ep = 1): EpisodeItem {
  return {title: `${ep}. Bölüm`, url: `https://ornek.test/bolum/${id}`, season, episode: ep};
}

function makeStream(id: string): StreamResult {
  const variant = {
    label: `Kaynak ${id}`,
    streamUrl: `https://cdn.ornek.test/${id}.m3u8`,
    referer: '',
    quality: '1080p',
    isHls: true,
    subtitles: [],
  };
  return {...variant, sources: [variant]};
}

function emptyStream(): StreamResult {
  return {streamUrl: '', referer: '', quality: '', isHls: false, subtitles: [], sources: []};
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return {promise, resolve, reject};
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-01-01T12:00:00Z'));
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('streamPrefetch', () => {
  it('kayıt yalnız aynı site, ad, yıl ve bölüm için kullanılır', () => {
    const film = {...movie('1'), year: '2021'};
    const key = moviePrefetchKey(film);
    expect(moviePrefetchKey({...film})).toBe(key);
    for (const other of [{title: 'Başka'}, {year: '1984'}, {providerId: 'öteki'}, {url: 'https://ornek.test/x'}]) {
      expect(moviePrefetchKey({...film, ...other})).not.toBe(key);
    }
    const show = series('1');
    const ep = episode('a', 1, 1);
    const epKey = episodePrefetchKey(show, ep);
    expect(episodePrefetchKey(show, {...ep, episode: 2})).not.toBe(epKey);
    expect(episodePrefetchKey(show, {...ep, season: 2})).not.toBe(epKey);
    expect(episodePrefetchKey(series('2'), ep)).not.toBe(epKey);
  });

  it('aynı film için uçuşta olan ve tamamlanan istekleri tekilleştirir', async () => {
    const req = deferred<StreamResult | null>();
    const movieStream = vi.fn(() => req.promise);
    const cache = createStreamPrefetch({movieStream, getDeviceTier: () => 'desktop'});
    const m1 = movie('1');

    cache.prefetchMovie(m1);
    cache.prefetchMovie(m1);
    const playPromise = cache.resolveMovieStream(m1);
    expect(movieStream).toHaveBeenCalledTimes(1);

    const stream = makeStream('1');
    req.resolve(stream);
    expect(await playPromise).toBe(stream);

    vi.advanceTimersByTime(3000);
    expect(await cache.resolveMovieStream(m1)).toBe(stream);
    expect(movieStream).toHaveBeenCalledTimes(1);
  });

  it('aynı dizinin farklı bölümlerini ayrı anahtarlarda tutar ve aynı bölümü tekilleştirir', async () => {
    const ep1 = episode('1-1', 1, 1);
    const ep2 = episode('1-2', 1, 2);
    const show = series('1', [ep1, ep2]);
    const episodeStream = vi.fn(async (_s: MediaItem, ep: EpisodeItem) => makeStream(ep.url));
    const cache = createStreamPrefetch({episodeStream, getDeviceTier: () => 'desktop'});

    cache.prefetchEpisode(show, ep1);
    cache.prefetchEpisode(show, ep1);
    cache.prefetchEpisode(show, ep2);
    await vi.runAllTimersAsync();

    expect(episodeStream).toHaveBeenCalledTimes(2);
    const s1 = await cache.resolveEpisodeStream(show, ep1);
    const s2 = await cache.resolveEpisodeStream(show, ep2);
    expect(episodeStream).toHaveBeenCalledTimes(2);
    expect(s1?.streamUrl).toContain(ep1.url);
    expect(s2?.streamUrl).toContain(ep2.url);
  });

  it('TTL süresi (3 dakika) dolunca kaydı yeniler; erişim TTL süresini uzatmaz', async () => {
    let call = 0;
    const movieStream = vi.fn(async () => makeStream(String(++call)));
    const cache = createStreamPrefetch({movieStream, getDeviceTier: () => 'desktop'});
    const m1 = movie('ttl');

    cache.prefetchMovie(m1);
    await Promise.resolve();
    expect(movieStream).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(2 * 60 * 1000);
    expect((await cache.resolveMovieStream(m1))?.sources[0]?.label).toBe('Kaynak 1');
    expect(movieStream).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(PREFETCH_TTL_MS - 2 * 60 * 1000 - 1);
    expect((await cache.resolveMovieStream(m1))?.sources[0]?.label).toBe('Kaynak 1');
    expect(movieStream).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(1);
    expect((await cache.resolveMovieStream(m1))?.sources[0]?.label).toBe('Kaynak 2');
    expect(movieStream).toHaveBeenCalledTimes(2);
  });

  it('en fazla 6 kayıt tutar ve en az yakın zamanda kullanılanı (LRU) siler', async () => {
    const movieStream = vi.fn(async (item: MediaItem) => makeStream(item.title));
    const cache = createStreamPrefetch({movieStream, getDeviceTier: () => 'desktop'});
    const items = Array.from({length: PREFETCH_MAX_ENTRIES + 1}, (_, i) => movie(String(i + 1)));

    for (let i = 0; i < PREFETCH_MAX_ENTRIES; i += 1) {
      cache.prefetchMovie(items[i]!);
    }
    await vi.runAllTimersAsync();
    expect(cache.size()).toBe(PREFETCH_MAX_ENTRIES);

    // 1. filme erişmek onu en yeni yapar; 2. film LRU olur.
    await cache.resolveMovieStream(items[0]!);
    cache.prefetchMovie(items[PREFETCH_MAX_ENTRIES]!);
    await vi.runAllTimersAsync();

    expect(cache.size()).toBe(PREFETCH_MAX_ENTRIES);
    expect(movieStream).toHaveBeenCalledTimes(PREFETCH_MAX_ENTRIES + 1);

    // 1 ve 3..7 hâlâ önbellekte olmalı.
    await cache.resolveMovieStream(items[0]!);
    for (let i = 2; i <= PREFETCH_MAX_ENTRIES; i += 1) {
      await cache.resolveMovieStream(items[i]!);
    }
    expect(movieStream).toHaveBeenCalledTimes(PREFETCH_MAX_ENTRIES + 1);

    // 2 silindiği için yeniden çözülmeli.
    await cache.resolveMovieStream(items[1]!);
    expect(movieStream).toHaveBeenCalledTimes(PREFETCH_MAX_ENTRIES + 2);
  });

  it('başarısız ön-yüklemeyi siler ve Oynat normal şekilde yeniden dener', async () => {
    const okStream = makeStream('recovered');
    const movieStream = vi
      .fn<() => Promise<StreamResult | null>>()
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValueOnce(okStream);
    const cache = createStreamPrefetch({movieStream, getDeviceTier: () => 'desktop'});
    const m1 = movie('fail');

    cache.prefetchMovie(m1);
    await Promise.resolve();
    await Promise.resolve();
    expect(cache.size()).toBe(0);

    expect(await cache.resolveMovieStream(m1)).toBe(okStream);
    expect(movieStream).toHaveBeenCalledTimes(2);
  });

  it('uçuşta başarısız olan isteği çağıranlara iletir ve sonraki denemede yeniden ister', async () => {
    const first = deferred<StreamResult | null>();
    const okStream = makeStream('retry');
    const movieStream = vi
      .fn<() => Promise<StreamResult | null>>()
      .mockReturnValueOnce(first.promise)
      .mockResolvedValueOnce(okStream);
    const cache = createStreamPrefetch({movieStream, getDeviceTier: () => 'desktop'});
    const m1 = movie('inflight-fail');

    cache.prefetchMovie(m1);
    const waiter = cache.resolveMovieStream(m1);
    first.reject(new Error('timeout'));

    await expect(waiter).rejects.toThrow('timeout');
    expect(cache.size()).toBe(0);
    expect(await cache.resolveMovieStream(m1)).toBe(okStream);
    expect(movieStream).toHaveBeenCalledTimes(2);
  });

  it('boş ya da null dönen sonucu önbellekte tutmaz', async () => {
    const okStream = makeStream('ok');
    const movieStream = vi
      .fn<() => Promise<StreamResult | null>>()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(emptyStream())
      .mockResolvedValueOnce(okStream);
    const cache = createStreamPrefetch({movieStream, getDeviceTier: () => 'desktop'});
    const m1 = movie('empty');

    cache.prefetchMovie(m1);
    await Promise.resolve();
    await Promise.resolve();
    expect(cache.size()).toBe(0);

    expect(await cache.resolveMovieStream(m1)).toEqual(emptyStream());
    expect(cache.size()).toBe(0);

    expect(await cache.resolveMovieStream(m1)).toBe(okStream);
    expect(movieStream).toHaveBeenCalledTimes(3);
  });

  it('mistick katmanında ön-yükleme yapmaz ve Oynat doğrudan çağırır', async () => {
    const movieStream = vi.fn(async () => makeStream('m'));
    const episodeStream = vi.fn(async () => makeStream('e'));
    const cache = createStreamPrefetch({movieStream, episodeStream, getDeviceTier: () => 'mistick'});
    const m1 = movie('stick');
    const ep1 = episode('stick-1');
    const show = series('stick', [ep1]);

    cache.prefetchMovie(m1);
    cache.prefetchEpisode(show, ep1);
    expect(movieStream).not.toHaveBeenCalled();
    expect(episodeStream).not.toHaveBeenCalled();
    expect(cache.size()).toBe(0);

    await cache.resolveMovieStream(m1);
    await cache.resolveMovieStream(m1);
    await cache.resolveEpisodeStream(show, ep1);
    expect(movieStream).toHaveBeenCalledTimes(2);
    expect(episodeStream).toHaveBeenCalledTimes(1);
    expect(cache.size()).toBe(0);
  });
});
