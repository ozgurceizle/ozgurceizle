import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {useToast} from '@astryxdesign/core/Toast';

import {api, errorText, episodeTitle, liveStream, playableSources} from './api';
import {followSearch, mergeResults} from './lateResults';
import type {EpisodeItem, LiveChannel, MediaItem, ProviderInfo, StreamResult} from './api';
import {continueEpisode, episodeKey, historyEntryFor, resumePosition} from './history';
import {isUpcomingItem} from './artwork';
import {ageLimit, crawlCertifications, isAgeBlocked, limitMessage, useAgeVersion, watchLimit} from './parental';
import {useMetaVersion} from './meta';
import {getLiveChannels} from './liveChannels';
import {playNatively} from './nativePlayer';
import {deferBackgroundWork} from './background';
import {checkFollowedSeries} from './follow';
import {crawlCatalog} from './meta';
import {getSettings, useSettings, withoutHiddenProviders} from './settings';
import {audioKindOf, preferAudio, rememberAudio} from './audioPref';
import {sortByHealth} from './health';
import {resolveEpisodeStream, resolveMovieStream} from './streamPrefetch';
import {getRandomFilters, hasRandomFilters, randomPool} from './randomFilters';
import {notifyNewEpisodes} from './notify';
import {rememberSearch} from './recentSearches';
import {cachedCatalog, saveCatalog} from './catalogCache';
import {useLiveKeys} from './useLiveKeys';
import {syncYoutubeKey, youtubeVideoOf} from './youtube';
import type {YoutubeVideo} from './youtube';
import {syncDebrid} from './debrid';

// Katalog istenmeden önce: anahtar varsa kanalların tam listesi gelir.
void syncYoutubeKey();
// Debrid anahtarı ilk akış isteğinden önce arka uca gider.
void syncDebrid();

export interface PlayerState {
  title: string;
  mediaUrl: string;
  stream: StreamResult;
  /** What the watch history records: the movie, or the series of `episode`. */
  item: MediaItem | null;
  series: MediaItem | null;
  episode: EpisodeItem | null;
  /** Source chosen in the picker. */
  startIndex: number;
  /** Random mode: start at this fraction of the runtime (0–1). */
  randomStart?: number;
  /** Live TV channel (no history, no episodes). */
  isLive?: boolean;
  /** Live TV: the channels channel up / down steps through, and where this one is. */
  liveList?: LiveChannel[];
  liveIndex?: number;
}

/** The source picker shown before playback; `stream` is null while resolving. */
export interface PickerState {
  title: string;
  mediaUrl: string;
  stream: StreamResult | null;
  item: MediaItem | null;
  isLoading: boolean;
  series: MediaItem | null;
  episode: EpisodeItem | null;
}

/**
 * Catalog, search and playback state shared by the desktop and TV layouts.
 * The layouts only decide how things look; this hook talks to the backend.
 */
export function useOzgurceizle(isTvLayout = false) {
  const showToast = useToast();
  useEffect(() => {
    if (!isTvLayout) return;
    window.addEventListener('keydown', deferBackgroundWork, true);
    return () => window.removeEventListener('keydown', deferBackgroundWork, true);
  }, [isTvLayout]);

  const [providers, setProviders] = useState<ProviderInfo[]>([]);
  // TV'de ilk kare için ağ turunu bekleme. Aynı profil ve sağlayıcı süzgeçleri uygulanır.
  const [catalog, setCatalog] = useState<MediaItem[]>(() => isTvLayout ? uniqueByUrl(cachedCatalog()?.items ?? []) : []);
  const [results, setResults] = useState<MediaItem[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isSearching, setIsSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState('Popüler içerikler yükleniyor…');
  const [activeQuery, setActiveQuery] = useState('');

  const [series, setSeries] = useState<MediaItem | null>(null);
  const [busyUrl, setBusyUrl] = useState<string | null>(null);
  const [loadingEpisodeUrl, setLoadingEpisodeUrl] = useState<string | null>(null);
  const [player, setPlayer] = useState<PlayerState | null>(null);
  const [picker, setPicker] = useState<PickerState | null>(null);
  const [youtube, setYoutube] = useState<YoutubeVideo | null>(null);

  /**
   * Dışarıdan oynatıcı açma / kapama. Süren çözüm geçersiz kalır: sıradaki bölüm
   * çözülürken kapatılan oynatıcı, çözüm bitince kendiliğinden yeniden açılmasın.
   */
  const replacePlayer = useCallback((next: PlayerState | null) => {
    extractId.current += 1;
    pendingKey.current = null;
    setBusyUrl(null);
    setLoadingEpisodeUrl(null);
    setPicker(null);
    setPlayer(next);
  }, []);

  const catalogId = useRef(0);
  const searchId = useRef(0);
  const searching = useRef(false);
  const extractId = useRef(0);
  const pendingKey = useRef<string | null>(null);

  // Çevrimdışı: son kaydedilen katalog; bağlantı gelince yeniden denenir.
  const [offlineSince, setOfflineSince] = useState<number | null>(null);
  const showOfflineCatalog = () => {
    const cache = cachedCatalog();
    if (!cache) return false;
    setCatalog(uniqueByUrl(cache.items));
    setOfflineSince(cache.savedAt);
    if (!searching.current) setStatus('Çevrimdışı: son kaydedilen liste');
    return true;
  };

  const loadPopular = useCallback(async (forceRefresh: boolean) => {
    const id = ++catalogId.current;
    setIsLoading(true);
    if (!searching.current) {
      setError(null);
      setStatus(forceRefresh ? 'Sağlayıcılar yenileniyor…' : 'Popüler içerikler yükleniyor…');
    }
    try {
      const list = uniqueByUrl(await api.popular(forceRefresh));
      if (id !== catalogId.current) return;
      if (list.length === 0 && showOfflineCatalog()) return;
      setCatalog(list);
      setOfflineSince(null);
      saveCatalog(list);
      if (!searching.current) setStatus(`${list.length} içerik hazır`);
    } catch (err) {
      if (id !== catalogId.current) return;
      if (!showOfflineCatalog() && !searching.current) setError(errorText(err));
    } finally {
      if (id === catalogId.current) setIsLoading(false);
    }
  }, []);

  const stopFollowing = useRef<() => void>(() => undefined);
  useEffect(() => () => stopFollowing.current(), []);
  const runSearch = useCallback(async (q: string) => {
    const trimmed = q.trim();
    const id = ++searchId.current;
    stopFollowing.current();
    searching.current = Boolean(trimmed);
    setActiveQuery(trimmed);
    if (!trimmed) {
      setIsSearching(false);
      setError(null);
      setResults([]);
      return;
    }
    setIsSearching(true);
    setError(null);
    setStatus(`'${trimmed}' tüm sağlayıcılarda aranıyor…`);
    try {
      const list = uniqueByUrl(await api.search(trimmed));
      if (id !== searchId.current) return;
      setResults(list);
      if (list.length > 0) rememberSearch(trimmed);
      setStatus(`'${trimmed}' için ${list.length} sonuç`);
      // Yavaş sitelerin sonuçları ilk yanıttan sonra gelir; ekrana burada eklenir.
      stopFollowing.current = followSearch(() => api.search(trimmed), fresh =>
        setResults(shown => mergeResults(shown, uniqueByUrl(fresh), trimmed, window.scrollY > 0
          || (document.getElementById('astryx-app-shell-main')?.scrollTop ?? 0) > 0)));
    } catch (err) {
      if (id !== searchId.current) return;
      setResults([]);
      setError(errorText(err));
    } finally {
      if (id === searchId.current) setIsSearching(false);
    }
  }, []);

  const clearSearch = useCallback(() => { void runSearch(''); }, [runSearch]);

  useEffect(() => {
    api.providers().then(setProviders, () => setProviders([]));
    void loadPopular(false);
  }, [loadPopular]);

  useEffect(() => {
    if (offlineSince === null) return undefined;
    const retry = () => void loadPopular(true);
    window.addEventListener('online', retry);
    return () => window.removeEventListener('online', retry);
  }, [offlineSince, loadPopular]);

  // Series tracking: once the catalog is in, check followed series for new
  // episodes in the background, then again every hour (each series at most every 6 h).
  const catalogReady = catalog.length > 0;
  // Genres, cast and plots: read from the titles' pages in the background.
  useEffect(() => {
    if (!catalogReady || isLoading) return undefined;
    const probe = navigator as Navigator & {deviceMemory?: number};
    const lowMemory = isTvLayout || (probe.deviceMemory ?? 8) <= 4 || (navigator.hardwareConcurrency ?? 8) <= 4;
    const work = lowMemory ? catalog.slice(0, 120) : catalog;
    const t = window.setTimeout(() => void crawlCatalog(work), lowMemory ? 10000 : 3000);
    return () => window.clearTimeout(t);
  }, [catalogReady, catalog, isTvLayout, isLoading]);
  const toldNewCount = useRef(0);
  useEffect(() => {
    if (!catalogReady) return undefined;
    const run = () =>
      void checkFollowedSeries().then(count => {
        // Only speak up when there is something the user has not been told about yet.
        const isNews = count > toldNewCount.current;
        toldNewCount.current = count;
        if (isNews) {
          const body = count === 1 ? 'Takip ettiğin bir diziye yeni bölüm geldi' : `Takip ettiğin ${count} diziye yeni bölüm geldi`;
          showToast({body, uniqueID: 'new-episodes'});
          void notifyNewEpisodes(body);
        }
      });
    const first = window.setTimeout(run, 8000);
    const hourly = window.setInterval(run, 60 * 60 * 1000);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(hourly);
    };
  }, [catalogReady, showToast]);

  const startPlayer = useCallback(
    (
      title: string,
      stream: StreamResult | null,
      ctx: {mediaUrl: string; series: MediaItem | null; episode: EpisodeItem | null; movie?: MediaItem},
    ) => {
      if (!stream || playableSources(stream).length === 0) {
        showToast({body: `${title} için oynatılabilir akış bulunamadı.`, type: 'error'});
        return false;
      }
      const ordered = orderStreamSources(stream, ctx.series?.url ?? null);
      if (!ordered || playableSources(ordered).length === 0) {
        showToast({body: `${title} için oynatılabilir akış bulunamadı.`, type: 'error'});
        return false;
      }
      // Geçmişe yazılan içerik: dizi ya da (tek tuşla açılan) film.
      const item = ctx.series ?? ctx.movie ?? null;
      if (isLimitReached(showToast)) return false;
      if (playNatively(title, ordered, 0, resumePosition(item, ctx.episode), {item, episode: ctx.episode})) {
        return true;
      }
      setPlayer({title, mediaUrl: ctx.mediaUrl, stream: ordered, item, series: ctx.series, episode: ctx.episode, startIndex: 0});
      setSeries(null);
      return true;
    },
    [showToast],
  );

  /**
   * Çıkış tarihi gelecekte olan film oynatılmaz: bazı siteler vizyona
   * girmemiş filmi fragmanla ya da başka bir videoyla yüklüyor.
   */
  const blockUpcoming = useCallback(
    (item: MediaItem) => {
      if (isAgeBlocked(item)) {
        showToast({body: `${item.title} bu profilin yaş sınırının üstünde.`, type: 'error', uniqueID: 'age-limit'});
        return true;
      }
      if (item.mediaType !== 'movie' || !isUpcomingItem(item)) return false;
      showToast({body: `${item.title} henüz vizyona girmedi; çıkış tarihinden sonra açılır.`, uniqueID: 'upcoming'});
      return true;
    },
    [showToast],
  );

  /** Resmî YouTube kanalı başlığıysa YouTube'un oynatıcısını açar. */
  const openYoutube = useCallback(
    (item: MediaItem) => {
      const video = youtubeVideoOf(item);
      if (!video) return false;
      // Süren bir akış araması varsa geçersiz kalsın: bittiğinde arkada o film başlamasın.
      extractId.current += 1;
      pendingKey.current = null;
      setBusyUrl(null);
      setLoadingEpisodeUrl(null);
      setPicker(null);
      if (!isLimitReached(showToast)) setYoutube(video);
      return true;
    },
    [showToast],
  );

  /** Film için kaynak seçici penceresini açar (ayar açıkken ya da "Kaynak seç" düğmesiyle). */
  const pickMovieSource = useCallback(
    async (item: MediaItem) => {
      if (blockUpcoming(item)) return;
      if (openYoutube(item)) return;
      const key = `movie:pick:${item.url}`;
      if (pendingKey.current === key) return;
      const id = ++extractId.current;
      pendingKey.current = key;
      setBusyUrl(item.url);
      setStatus(`${item.title} için kaynaklar çözümleniyor…`);
      setPicker({title: item.title, mediaUrl: item.url, stream: null, item, isLoading: true, series: null, episode: null});
      try {
        const stream = await resolveMovieStream(item);
        if (id !== extractId.current) return;
        const ordered = orderStreamSources(stream, null);
        setPicker(p => (p ? {...p, stream: ordered, isLoading: false} : p));
        setStatus(`${item.title}: ${playableSources(ordered).length} kaynak`);
      } catch (err) {
        if (id !== extractId.current) return;
        setPicker(p => (p ? {...p, stream: null, isLoading: false} : p));
        showToast({body: `Akış çözümleme hatası: ${errorText(err)}`, type: 'error'});
      } finally {
        if (id === extractId.current) {
          pendingKey.current = null;
          setBusyUrl(null);
        }
      }
    },
    [showToast, blockUpcoming, openYoutube],
  );

  /** Kaynak seçmeden ilk çalışan kaynakla oynatır (varsayılan tek tıkla oynatma ve Birlikte İzle). */
  const playMovieDirect = useCallback(
    async (item: MediaItem) => {
      if (blockUpcoming(item)) return false;
      if (openYoutube(item)) return true;
      const key = `movie:play:${item.url}`;
      if (pendingKey.current === key) return false;
      const id = ++extractId.current;
      pendingKey.current = key;
      setBusyUrl(item.url);
      setPicker(null);
      setStatus(`${item.title} açılıyor…`);
      try {
        const stream = await resolveMovieStream(item);
        if (id !== extractId.current) return false;
        return startPlayer(item.title, stream, {mediaUrl: item.url, series: null, episode: null, movie: item});
      } catch (err) {
        if (id === extractId.current) showToast({body: `Akış çözümleme hatası: ${errorText(err)}`, type: 'error'});
        return false;
      } finally {
        if (id === extractId.current) {
          pendingKey.current = null;
          setBusyUrl(null);
        }
      }
    },
    [showToast, blockUpcoming, startPlayer, openYoutube],
  );

  const openMovie = useCallback(
    async (item: MediaItem) => {
      if (getSettings().askSourceBeforePlay) {
        await pickMovieSource(item);
        return;
      }
      await playMovieDirect(item);
    },
    [pickMovieSource, playMovieDirect],
  );

  const openItem = useCallback(
    (item: MediaItem) => {
      if (item.mediaType === 'series') setSeries(item);
      else void openMovie(item);
    },
    [openMovie],
  );

  /**
   * Varsayılan olarak bölümü en iyi kaynakla doğrudan oynatır; `direct`
   * verilmezse "Oynatmadan önce kaynak sor" ayarına uyulur. `direct: false`
   * kaynak seçici penceresini her zaman açar.
   */
  const playEpisode = useCallback(
    async (show: MediaItem, ep: EpisodeItem, direct?: boolean) => {
      if (isAgeBlocked(show)) {
        showToast({body: `${show.title} bu profilin yaş sınırının üstünde.`, type: 'error', uniqueID: 'age-limit'});
        return false;
      }
      const isDirect = direct ?? !getSettings().askSourceBeforePlay;
      const key = `episode:${isDirect ? 'play' : 'pick'}:${ep.url}`;
      if (pendingKey.current === key) return false;
      const id = ++extractId.current;
      pendingKey.current = key;
      const label = `${show.title} • ${episodeTitle(ep)}`;
      setLoadingEpisodeUrl(ep.url);
      setStatus(`${label} çözümleniyor…`);
      if (!isDirect) setPicker({title: label, mediaUrl: ep.url, stream: null, item: show, isLoading: true, series: show, episode: ep});
      else setPicker(null);
      try {
        const stream = await resolveEpisodeStream(show, ep);
        if (id !== extractId.current) return false;
        if (isDirect) return startPlayer(label, stream, {mediaUrl: ep.url, series: show, episode: ep});
        const ordered = orderStreamSources(stream, show.url);
        setPicker(p => (p ? {...p, stream: ordered, isLoading: false} : p));
        return true;
      } catch (err) {
        if (id !== extractId.current) return false;
        if (!isDirect) setPicker(p => (p ? {...p, stream: null, isLoading: false} : p));
        showToast({body: `Bölüm oynatma hatası: ${errorText(err)}`, type: 'error'});
        return false;
      } finally {
        if (id === extractId.current) {
          pendingKey.current = null;
          setLoadingEpisodeUrl(null);
        }
      }
    },
    [startPlayer, showToast],
  );

  /** Ayardan bağımsız olarak bölüm için kaynak seçici penceresini açar. */
  const pickEpisodeSource = useCallback(
    (show: MediaItem, ep: EpisodeItem) => playEpisode(show, ep, false),
    [playEpisode],
  );

  /**
   * Tek tuşla oynatma (TV'de kartta OK): kaynak seçici açılmaz, ilk kaynak
   * başlar (oynatıcı açılmazsa sıradakine kendisi geçer). Film kaldığı
   * yerden, dizi kalınan ya da sıradaki bölümden, hiç izlenmediyse ilk
   * bölümden açılır. Bölüm listesi alınamazsa dizi penceresine düşülür.
   */
  const playDirect = useCallback(
    async (item: MediaItem) => {
      if (item.mediaType !== 'series') {
        await playMovieDirect(item);
        return;
      }
      if (blockUpcoming(item)) return;
      if (openYoutube(item)) return;
      const key = `direct:${item.url}`;
      if (pendingKey.current === key) return;
      const id = ++extractId.current;
      pendingKey.current = key;
      setBusyUrl(item.url);
      try {
        let show = item;
        if (show.episodes.length === 0) {
          const details = await api.details(item);
          if (id !== extractId.current) return;
          if (details) {
            show = {
              ...details,
              poster: details.poster || item.poster,
              alternateMatches: details.alternateMatches.length ? details.alternateMatches : item.alternateMatches,
            };
          }
        }
        const episodes = [...show.episodes].sort((a, b) => a.season - b.season || a.episode - b.episode);
        if (episodes.length === 0) {
          setSeries(show);
          return;
        }
        const target = continueEpisode(historyEntryFor(show));
        const episode = target ? episodes.find(e => episodeKey(e) === episodeKey(target.episode)) : episodes[0];
        // Kalınan bölüm bu listede yoksa başka bölüm başlatılmaz; seçim kullanıcının.
        if (!episode) {
          setSeries(show);
          return;
        }
        const label = `${show.title} • ${episodeTitle(episode)}`;
        setStatus(`${label} açılıyor…`);
        setLoadingEpisodeUrl(episode.url);
        const stream = await resolveEpisodeStream(show, episode);
        if (id !== extractId.current) return;
        startPlayer(label, stream, {mediaUrl: episode.url, series: show, episode});
      } catch (err) {
        if (id !== extractId.current) return;
        showToast({body: `Oynatılamadı: ${errorText(err)}`, type: 'error'});
      } finally {
        if (id === extractId.current) {
          pendingKey.current = null;
          setBusyUrl(null);
          setLoadingEpisodeUrl(null);
        }
      }
    },
    [playMovieDirect, blockUpcoming, openYoutube, startPlayer, showToast],
  );

  // Read at click time; side effects stay out of state updaters (StrictMode runs those twice).
  const pickerRef = useRef<PickerState | null>(null);
  pickerRef.current = picker;

  const chooseSource = useCallback((index: number) => {
    const current = pickerRef.current;
    setPicker(null);
    if (!current?.stream) return;
    setStatus(`${current.title} oynatılıyor`);
    if (current.series) rememberAudio(current.series.url, playableSources(current.stream)[index]);
    // Android phones and TVs play in the native player; elsewhere the web player opens.
    const history = {item: current.item, episode: current.episode};
    if (isLimitReached(showToast)) return;
    if (playNatively(current.title, current.stream, index, resumePosition(current.item, current.episode), history)) return;
    setPlayer({
      title: current.title,
      mediaUrl: current.mediaUrl,
      stream: current.stream,
      item: current.item,
      series: current.series,
      episode: current.episode,
      startIndex: index,
    });
    setSeries(null);
  }, [showToast]);

  /**
   * Random mode: a random movie from the catalog, opened straight away (no
   * picker) at a random point between 10% and 85% of its runtime. Movies
   * already watched are skipped; a title without a working source is
   * replaced by another, a few times at most.
   */
  const [isRandomLoading, setIsRandomLoading] = useState(false);
  // Rastgele aramanın kendi sayacı: başka bir başlık açılıp arama geçersiz kalsa da
  // (extractId değişir) düğmenin "yükleniyor" hali en son rastgele aramayla birlikte biter.
  const randomRun = useRef(0);
  const playRandom = useCallback(
    async (excludeUrl?: string) => {
      const filters = getRandomFilters();
      // Çocuk profili: yaş sınırını aşan filmler rastgele modda da seçilmez.
      const allowed = catalog.filter(i => !isAgeBlocked(i));
      const pool = randomPool(allowed, filters, excludeUrl);
      // Filtre yoksa ve hepsi izlendiyse izlenenlerden de seç.
      const candidates =
        pool.length > 0 || hasRandomFilters(filters) ? pool : allowed.filter(i => i.mediaType === 'movie');
      if (candidates.length === 0) {
        showToast({
          body: hasRandomFilters(filters)
            ? 'Bu filtrelere uyan film yok; rastgele düğmesinden filtreleri gevşet.'
            : 'Rastgele seçecek film yok; katalog henüz yüklenmedi.',
          type: 'error',
        });
        return;
      }
      const id = ++extractId.current;
      const run = ++randomRun.current;
      pendingKey.current = null;
      setIsRandomLoading(true);
      const tried = new Set<string>();
      try {
        const attempts = filters.dubOnly ? 8 : 4;
        for (let attempt = 0; attempt < attempts && tried.size < candidates.length; attempt += 1) {
          let pick = candidates[Math.floor(Math.random() * candidates.length)];
          while (tried.has(pick.url)) pick = candidates[Math.floor(Math.random() * candidates.length)];
          tried.add(pick.url);
          setBusyUrl(pick.url);
          setStatus(`Rastgele: ${pick.title} hazırlanıyor…`);
          let stream: StreamResult | null = null;
          try {
            stream = await api.movieStream(pick);
          } catch {
            stream = null;
          }
          if (id !== extractId.current) return;
          if (playableSources(stream).length === 0 || !stream) continue;
          if (filters.dubOnly) {
            // Dublajlı kaynak öne alınır ve oradan açılır; yoksa başka film.
            const dubbed = playableSources(stream).filter(s => audioKindOf(s.label) === 'Dublaj');
            if (dubbed.length === 0) continue;
            stream = {...stream, sources: [...dubbed, ...stream.sources.filter(s => !dubbed.includes(s))]};
          }
          const randomStart = 0.1 + Math.random() * 0.75;
          setSeries(null);
          setPicker(null);
          setPlayer({title: pick.title, mediaUrl: pick.url, stream, item: pick, series: null, episode: null, startIndex: 0, randomStart});
          setStatus(`Rastgele: ${pick.title}`);
          return;
        }
        showToast({
          body: filters.dubOnly
            ? 'Denenen filmlerde açılan dublajlı kaynak bulunamadı, bir daha dene.'
            : 'Rastgele seçilen filmlerin kaynakları açılmadı, bir daha dene.',
          type: 'error',
        });
      } finally {
        if (id === extractId.current) setBusyUrl(null);
        if (run === randomRun.current) setIsRandomLoading(false);
      }
    },
    [catalog, showToast],
  );

  const playLive = useCallback((channel: LiveChannel, list: LiveChannel[] = [channel]) => {
    extractId.current += 1;
    pendingKey.current = null;
    setBusyUrl(null);
    setLoadingEpisodeUrl(null);
    setSeries(null);
    setPicker(null);
    // Yedek adres: aynı kanal (rehber kimliği ya da adı aynı) başka bir listede de varsa.
    const name = channel.name.trim().toLocaleLowerCase('tr-TR');
    const backups = getLiveChannels()
      .filter(
        c =>
          c.url !== channel.url &&
          ((channel.tvgId && c.tvgId === channel.tvgId) || c.name.trim().toLocaleLowerCase('tr-TR') === name),
      )
      .slice(0, 4);
    setPlayer({
      title: channel.name,
      mediaUrl: channel.url,
      stream: liveStream(channel, backups),
      item: null,
      series: null,
      episode: null,
      startIndex: 0,
      isLive: true,
      liveList: list,
      liveIndex: Math.max(0, list.findIndex(c => c.id === channel.id && c.url === channel.url)),
    });
    setStatus(`${channel.name} canlı yayını açılıyor`);
  }, []);
  // Live TV: number keys pick a channel, Backspace goes back to the last one.
  useLiveKeys(player, playLive, showToast);

  const closePicker = useCallback(() => {
    extractId.current += 1;
    pendingKey.current = null;
    setBusyUrl(null);
    setLoadingEpisodeUrl(null);
    setPicker(null);
  }, []);

  // Ayarlarda gizlenen siteler hiçbir listede görünmez.
  const {hiddenProviders} = useSettings();
  // Çocuk profili: yaş sınırını aşan içerik de (yaş işaretleri ve türler okundukça) düşer.
  // Yaş sınırı olmayan profilde süzecek bir şey yok: liste, bilgi geldikçe yeniden kurulmaz
  // (yeni bir dizi, altındaki bütün şeritleri ve kartları yeniden çizdirir).
  const limit = ageLimit();
  const ageVersion = useAgeVersion();
  const metaVersionForAge = useMetaVersion();
  const ageKey = limit ? ageVersion : 0;
  const metaKey = limit ? metaVersionForAge : null;
  const filteredCatalog = useMemo(
    () => {
      const shown = withoutHiddenProviders(catalog, hiddenProviders);
      return limit ? shown.filter(item => !isAgeBlocked(item, limit)) : shown;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [catalog, hiddenProviders, limit, ageKey, metaKey],
  );
  const filteredResults = useMemo(
    () => {
      const shown = withoutHiddenProviders(results, hiddenProviders);
      return limit ? shown.filter(item => !isAgeBlocked(item, limit)) : shown;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [results, hiddenProviders, limit, ageKey, metaKey],
  );
  // Yaş sınırlı profilde süzgeç her bilgi kümesinde yeniden çalışır ama çoğunda sonuç aynıdır:
  // aynıysa önceki dizi verilir ki altındaki şeritler ve kartlar boşuna yeniden çizilmesin.
  const visibleCatalog = useStableList(filteredCatalog);
  const visibleResults = useStableList(filteredResults);
  useEffect(() => {
    if (!isLoading && catalog.length > 0) void crawlCertifications(catalog);
  }, [catalog, isLoading]);

  const closeYoutube = useCallback(() => setYoutube(null), []);
  /** Live TV: next (+1) or previous (-1) channel, wrapping around. */
  const stepChannel = useCallback(
    (delta: number) => {
      const list = player?.liveList;
      if (!player?.isLive || !list || list.length < 2) return;
      const next = list[((player.liveIndex ?? 0) + delta + list.length) % list.length];
      playLive(next, list);
    },
    [player, playLive],
  );

  return {
    providers,
    catalog: visibleCatalog,
    offlineSince,
    results: visibleResults,
    isLoading,
    isSearching,
    error,
    status,
    activeQuery,
    loadPopular,
    runSearch,
    clearSearch,
    series,
    setSeries,
    busyUrl,
    loadingEpisodeUrl,
    player,
    setPlayer: replacePlayer,
    picker,
    youtube,
    closeYoutube,
    chooseSource,
    pickMovieSource,
    pickEpisodeSource,
    playMovieDirect,
    closePicker,
    openMovie,
    openItem,
    playDirect,
    playEpisode,
    playRandom,
    isRandomLoading,
    playLive,
    stepChannel,
  };
}

/** Tercih edilen ses türü (dizi hatırası / ayar) ve site sağlığına göre kaynakları sıralar. */
function orderStreamSources(stream: StreamResult | null, seriesUrl: string | null): StreamResult | null {
  return preferAudio(sortByHealth(stream), seriesUrl);
}

/**
 * Aynı adresli içeriği bir kez bırakır (ilk geleni). Sağlayıcılar bazen aynı
 * başlığı iki kez döndürüyor; şeritlerde yinelenen React anahtarlarına yol açıyordu.
 */
function uniqueByUrl(list: MediaItem[]): MediaItem[] {
  const seen = new Set<string>();
  let hasDuplicate = false;
  const out = list.filter(item => {
    if (seen.has(item.url)) {
      hasDuplicate = true;
      return false;
    }
    seen.add(item.url);
    return true;
  });
  return hasDuplicate ? out : list;
}

/** Öğeleri aynı (aynı sırada) kaldıkça aynı dizi nesnesini döndürür. */
function useStableList(list: MediaItem[]): MediaItem[] {
  const previous = useRef(list);
  const last = previous.current;
  if (last !== list && (last.length !== list.length || last.some((item, index) => item !== list[index]))) {
    previous.current = list;
  }
  return previous.current;
}

/**
 * Çocuk profilinde günlük süre dolduysa ya da yatma saati geldiyse oynatma
 * hiç başlamaz. Android'in yerel oynatıcısı web oynatıcıdaki denetimi
 * görmediği için sınır burada, ortak başlangıç noktasında uygulanır.
 */
function isLimitReached(showToast: (options: {body: string; type?: 'error'; uniqueID?: string}) => void): boolean {
  const text = limitMessage(watchLimit());
  if (!text) return false;
  showToast({body: `${text.title}. ${text.description}`, type: 'error', uniqueID: 'watch-limit'});
  return true;
}

export type Ozgurceizle = ReturnType<typeof useOzgurceizle>;
