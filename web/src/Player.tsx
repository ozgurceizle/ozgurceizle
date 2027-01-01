import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {invoke, isTauri} from '@tauri-apps/api/core';
import {listen} from '@tauri-apps/api/event';
import {getCurrentWindow} from '@tauri-apps/api/window';
import {Dialog} from '@astryxdesign/core/Dialog';
import {HStack, VStack} from '@astryxdesign/core/Stack';
import {Heading, Text} from '@astryxdesign/core/Text';
import {Icon} from '@astryxdesign/core/Icon';
import {useToast} from '@astryxdesign/core/Toast';
import {Button} from '@astryxdesign/core/Button';
import {Card} from '@astryxdesign/core/Card';
import {Link} from '@astryxdesign/core/Link';
import {AspectRatio} from '@astryxdesign/core/AspectRatio';
import {MapPin, ArrowsVertical, DownloadSimple, Moon, PictureInPicture, Record as RecordIcon, Screencast, Shuffle, Stack as StackIcon, StopCircle, Warning, FastForward, BookmarkSimple} from '@phosphor-icons/react';
import {panoyaYaz} from './pano';
import {ozellikVar} from './kopruModu';
import {CastBar, CastDialog} from './CastDialog';
import {useMorph} from './useMorph';
import {toggleInList, useListIdsFor, useLists} from './lists';
import {useCastStatus} from './cast';

import {bindMediaControls} from './player/mediaControls';
import HlsPlayer from './player/HlsPlayer.tsx';
import PlayerStage from './player/PlayerStage.tsx';
import type {ContentInfo, Episode, FullscreenTarget, Media, PlayerHandle} from './player/player.types.ts';
import type {SettingsSection} from './player/PlayerSettings.tsx';
import type {TimelineMark} from './player/PlayerTimeline.tsx';
import {EpisodesPanel} from './player/EpisodesPanel.tsx';
import {enterMiniPlayer, exitMiniPlayer, isDesktopTauri, watchMiniPlayerBounds} from './player/miniPlayer';
import type {WindowSnapshot} from './player/miniPlayer';
import endStyles from './player/episodes.module.css';
import {tmdbImage, useArtwork} from './artwork';
import {useTmdbDetails, useTmdbSeason} from './tmdbData';
import {limitMessage, watchLimit} from './parental';
import type {WatchLimit} from './parental';
import {errorLogCount, hostOf, logError, saveErrorLog} from './errorLog';

import type {EpisodeItem, LiveChannel, MediaItem, StreamResult} from './api';
import {ChannelsPanel} from './player/ChannelsPanel.tsx';
import {api, episodeTitle, looksLikeHls, playableSources, subtitlesFor} from './api';
import {savedScenes, saveScenes, SCENE_LIMIT} from './player/scenes';
import {historyKey, recordProgress, resumePosition} from './history';
import {usePanicPause} from './panic';
import {addWatchTime} from './stats';
import {recordSourceResult} from './health';
import {animeSkipTimes, isAnimeSeries} from './aniskip';
import type {AnimeSkip} from './aniskip';
import {clearIntro, introFor, markIntro} from './intro';
import {canSearchSubtitles, downloadSubtitle, hitLabel, searchSubtitles} from './opensubtitles';
import type {SubtitleHit} from './opensubtitles';
import type {IntroMark} from './intro';
import {FPS, LISTEN_SECONDS, createPrinter, findTemplateStart, forgetTemplate, introTemplate, learnFromEpisode, newPrint} from './introDetect';
import {episodeKey as historyEpisodeKey} from './history';
import {SLEEP_MINUTES, getSleepTimer, setSleepTimer, useSleepTimer} from './sleep';
import {getSettings} from './settings';
import {clearDiscordPresence, updateDiscordPresence} from './discordPresence';
import {formatTime} from './player/playerUtils';
import {isAndroid} from './tv';
import {isTauriRuntime} from './webApi';
import {prefetchEpisode} from './streamPrefetch';
import {DownloadChoiceDialog} from './DownloadChoiceDialog';
import type {DownloadChoice} from './downloads';
import {rememberDownloadPoster} from './downloads';
import {sourceDisplayName} from './sourceLabel';

interface PlayerProps {
  title: string;
  mediaUrl?: string;
  stream: StreamResult;
  /** Series context: enables the episode menu and previous/next buttons. */
  series: MediaItem | null;
  episode: EpisodeItem | null;
  /** Recorded in the watch history (the movie, or the series of `episode`). */
  historyItem: MediaItem | null;
  /** Source picked before playback. */
  initialIndex?: number;
  /** Random mode: start at this fraction of the runtime and offer "Başka bir tane". */
  randomStart?: number;
  onShuffle?: () => void;
  isShuffling?: boolean;
  /** Live TV: switch to the next (+1) or previous (-1) channel. */
  onChannelStep?: (delta: number) => void;
  /** Live TV: tells the TV it is a live stream when casting. */
  isLive?: boolean;
  /** Live TV: oynatıcıdan çıkmadan kanal değiştirmek için liste ve seçim. */
  liveList?: LiveChannel[];
  liveIndex?: number;
  onLiveSelect?: (channel: LiveChannel) => void;
  loadingEpisodeUrl: string | null;
  onEpisodeSelect: (episode: EpisodeItem) => void;
  onClose: () => void;
}

type LoadMode = 'hls' | 'file';

/* Her yazış bütün geçmişi depoya yazar ve arkadaki ana sayfayı yeniden çizdirir. Duraklatınca,
   kapanınca ve pencere gizlenince ayrıca yazıldığı için aralık uzun tutulur. */
const SAVE_INTERVAL_MS = 15_000;
/** Bitime bu kadar kala sıradaki bölümün akışı arkada çözülür (ön çözüm 3 dk geçerli). */
const PREFETCH_NEXT_S = 90;
const DOWNLOAD_SETTINGS_KEY = 'ozgurceizle.downloads.settings.v1';

interface RemoteCommandPayload {
  action?: string;
  value?: number;
  query?: string;
}

function readOfflineDownloadPrefs(): {maxMb: number; deleteAfterWatch: boolean} {
  try {
    const raw = window.localStorage.getItem(DOWNLOAD_SETTINGS_KEY);
    if (!raw) return {maxMb: 4096, deleteAfterWatch: false};
    const parsed = JSON.parse(raw) as {maxMb?: unknown; deleteAfterWatch?: unknown};
    const maxMb =
      typeof parsed.maxMb === 'number' && Number.isFinite(parsed.maxMb) && parsed.maxMb >= 0
        ? Math.round(parsed.maxMb)
        : 4096;
    const deleteAfterWatch = typeof parsed.deleteAfterWatch === 'boolean' ? parsed.deleteAfterWatch : false;
    return {maxMb, deleteAfterWatch};
  } catch {
    return {maxMb: 4096, deleteAfterWatch: false};
  }
}
/** Canlı yayın kopunca en çok bu kadar kez kendiliğinden yeniden bağlanılır. */
const LIVE_RETRIES = 6;
/** Yayın bu kadar saniye kesintisiz oynarsa "düzeldi" sayılır ve yeniden bağlanma hakkı yenilenir. */
const LIVE_STABLE_S = 30;
const RANDOM_RECORD_AFTER_S = 180;
/** Jenerikte sıradaki bölüme geçmeden önceki geri sayım (saniye). */
const NEXT_COUNTDOWN_S = 10;
/** Bu kadar bölüm kullanıcı hiçbir şeye dokunmadan art arda geçince "Hâlâ izliyor musun?" sorulur. */
const STILL_WATCHING_AFTER = 3;
/* Kanal değişince oynatıcı yeniden kurulur; kanal listesi açık kalsın diye durum burada. */
let channelsPanelOpen = false;
/* Bölüm değişince de oynatıcı yeniden kurulur; pencere tam ekranda kaldığı için bu bilgi de taşınır. */
let windowFullscreen = false;

/** iPadOS 16.4'ten önceki Safari tam ekranı yalnız bu adlarla verir. */
type WebkitDocument = Document & {webkitFullscreenElement?: Element | null; webkitExitFullscreen?: () => void};
const fullscreenElement = () => document.fullscreenElement ?? (document as WebkitDocument).webkitFullscreenElement ?? null;

/** Art arda kendiliğinden geçilen bölüm sayısı; bir tuş ya da tıklama sıfırlar. Oturum boyunca. */
let autoAdvanceStreak = 0;
const stillWatchingDue = () => autoAdvanceStreak >= STILL_WATCHING_AFTER;

/** "1. Sezon 3. Bölüm · Adı" (ad bölüm numarasının tekrarıysa yazılmaz). */
function episodeLine(ep: EpisodeItem): string {
  const numbered = `${ep.season}. Sezon ${ep.episode}. Bölüm`;
  return ep.title && !/^\d+\. bölüm$/i.test(ep.title.trim()) ? `${numbered} · ${ep.title}` : numbered;
}

/**
 * Özgürce İzle' player shell: HlsPlayer inside a fullscreen
 * Astryx dialog. Adds source/dub switching and automatic fallback
 * (HLS ↔ file, then the next source) on top of the original player.
 */
export function Player({
  title,
  stream,
  series,
  episode,
  historyItem,
  initialIndex = 0,
  randomStart,
  onShuffle,
  isShuffling = false,
  onChannelStep,
  isLive = false,
  liveList,
  liveIndex = 0,
  onLiveSelect,
  loadingEpisodeUrl,
  onEpisodeSelect,
  onClose,
}: PlayerProps) {
  // Basılan karttan ya da vitrinden büyüyerek açılır.
  const entry = useMorph({});
  const showToast = useToast();
  // Kaynağın imzalı linki (genelde ~1 saat) dolunca yenisi buraya gelir.
  const [currentStream, setCurrentStream] = useState(stream);
  const [refreshNonce, setRefreshNonce] = useState(0);
  useEffect(() => setCurrentStream(stream), [stream]);
  const sources = useMemo(() => playableSources(currentStream), [currentStream]);
  const playerRef = useRef<PlayerHandle | null>(null);
  const stageRef = useRef<HTMLElement | null>(null);
  usePanicPause(playerRef);
  // Bölümler sezon/bölüm sırasıyla; medya tuşları, sonraki bölüm ve kumanda bunu paylaşır.
  const sortedEpisodes = useMemo(
    () => (series ? [...series.episodes].sort((a, b) => a.season - b.season || a.episode - b.episode) : []),
    [series],
  );

  useEffect(() => {
    const session = navigator.mediaSession;
    if (!session) return;
    const poster = series?.poster ?? historyItem?.poster;
    try {
      session.metadata = new MediaMetadata({
        title: episode ? `${series?.title ?? title} — ${episodeTitle(episode)}` : title,
        artist: series?.title ?? 'Özgürce İzle',
        artwork: poster ? [{src: poster}] : [],
      });
    } catch { /* Bazı WebView sürümlerinde kapak desteği yok. */ }
    return () => {
      try { session.metadata = null; } catch { /* isteğe bağlı */ }
    };
  }, [title, episode, series, historyItem?.poster]);

  useEffect(() => {
    if (!navigator.mediaSession) return;
    const index = episode ? sortedEpisodes.findIndex(e => e.url === episode.url) : -1;
    const adjacent = (direction: -1 | 1) => {
      if (isLive) return onChannelStep ? () => onChannelStep(direction) : undefined;
      const target = index >= 0 && sortedEpisodes[index + direction];
      return target ? () => onEpisodeSelect(target) : undefined;
    };
    return bindMediaControls(navigator.mediaSession, () => playerRef.current, isLive, adjacent(-1), adjacent(1));
  }, [episode, sortedEpisodes, isLive, onChannelStep, onEpisodeSelect]);

  useEffect(() => () => {
    const session = navigator.mediaSession;
    if (!session) return;
    try { session.playbackState = 'none'; } catch { /* isteğe bağlı */ }
    try { session.setPositionState?.(); } catch { /* isteğe bağlı */ }
  }, [isLive]);

  const firstIndex = Math.min(Math.max(initialIndex, 0), Math.max(sources.length - 1, 0));
  const [variantIndex, setVariantIndex] = useState(firstIndex);
  const [mode, setMode] = useState<LoadMode>(() =>
    sources[firstIndex] && !looksLikeHls(sources[firstIndex]) ? 'file' : 'hls',
  );
  const [triedModes, setTriedModes] = useState<LoadMode[]>([]);
  // Opens where the user left off last time (0 when new or already finished).
  // Random mode starts at a random point instead.
  const [resumeAt, setResumeAt] = useState(() => (randomStart ? 0 : resumePosition(historyItem, episode)));
  const [isFullscreen, setIsFullscreen] = useState(() => windowFullscreen);
  useEffect(() => {
    if (isTauri()) windowFullscreen = isFullscreen;
  }, [isFullscreen]);
  /** Tarayıcı tam ekran vermeyince oynatıcı pencereyi kaplar; bundan yalnız biz çıkarız. */
  const cssFullscreenRef = useRef(false);
  useEffect(() => {
    if (isTauri()) return undefined;
    const sync = () => setIsFullscreen(cssFullscreenRef.current || Boolean(fullscreenElement()));
    const events = ['fullscreenchange', 'webkitfullscreenchange'];
    events.forEach(name => document.addEventListener(name, sync));
    return () => events.forEach(name => document.removeEventListener(name, sync));
  }, []);

  const variant = sources[Math.min(variantIndex, Math.max(sources.length - 1, 0))];

  useEffect(() => {
    if (randomStart) {
      showToast({body: `Rastgele: ${title}. Beğenmezsen “Başka bir tane”.`, uniqueID: 'player-resume'});
    } else if (resumeAt > 0) {
      showToast({body: `Kaldığın yerden devam ediliyor (${formatTime(resumeAt)})`, uniqueID: 'player-resume'});
    }
    // Only for the position the player opened with, not for source switches.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Watch history: saved every few seconds, on pause and when the player closes.
  // Random mode only records once the user has actually stayed a while, so
  // channel surfing does not fill "Kaldığın yerden devam et".
  const lastPosition = useRef({time: 0, duration: 0, savedAt: 0, watched: 0});
  const reportedOk = useRef<string | null>(null);
  const introKey = series?.url ?? null;
  const [intro, setIntro] = useState(() => (introKey ? introFor(introKey) : null));
  const [inIntro, setInIntro] = useState(false);

  /* Giriş jeneriği otomatik bulucu (elle işaret yoksa). İlk 10 dakikanın ses
     izi çıkarılır; dizinin şablonu varsa duyulduğu anda "Girişi atla" çıkar,
     yoksa bölüm kapanınca öğrenilir (iki bölüm yeter). */
  const [autoIntro, setAutoIntro] = useState<IntroMark | null>(null);
  /* Anime: topluluğun işaretlediği jenerikler (AniSkip). Süre belli olunca sorulur;
     elle işaret her zaman önce gelir, sonra AniSkip, sonra ses izinden bulunan. */
  const [mediaDuration, setMediaDuration] = useState(0);
  const [aniSkip, setAniSkip] = useState<AnimeSkip | null>(null);
  const aniSkipRef = useRef<AnimeSkip | null>(null);
  aniSkipRef.current = aniSkip;
  const animeSeries = series && episode && isAnimeSeries(series) ? series : null;
  const roundedDuration = Math.round(mediaDuration / 10) * 10;
  useEffect(() => {
    setAniSkip(null);
    if (!animeSeries || !episode || roundedDuration < 120) return undefined;
    const ctrl = new AbortController();
    void animeSkipTimes(animeSeries.title, episode.season, episode.episode, mediaDuration, ctrl.signal).then(found => {
      if (!ctrl.signal.aborted) setAniSkip(found);
    });
    return () => ctrl.abort();
    // mediaDuration rounded: a few seconds of drift must not ask again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [animeSeries, episode, roundedDuration]);
  const activeIntro = intro ?? aniSkip?.intro ?? autoIntro;
  const activeIntroRef = useRef<IntroMark | null>(activeIntro);
  activeIntroRef.current = activeIntro;
  const listenForIntro = Boolean(introKey && episode) && !intro;
  useEffect(() => {
    if (!listenForIntro || !introKey || !episode) return undefined;
    const seriesKey = introKey;
    const epKey = historyEpisodeKey(episode);
    const print = newPrint();
    const template = introTemplate(seriesKey);
    let printer: ReturnType<typeof createPrinter> | null = null;
    let analyserSeen: AnalyserNode | null = null;
    let found = false;
    let heard = 0;
    const timer = window.setInterval(() => {
      const player = playerRef.current;
      if (!player?.isPlaying?.()) return;
      const t = player.getCurrentTime();
      if (t >= LISTEN_SECONDS) return;
      const analyser = player.getAnalyser?.() ?? null;
      if (!analyser) return;
      if (analyser !== analyserSeen) {
        analyserSeen = analyser;
        printer = createPrinter(analyser);
      }
      const idx = Math.floor(t * FPS);
      const bits = printer!.frame();
      print[idx] = bits;
      if (bits) heard += 1;
      if (template && !found && idx % 5 === 0) {
        const start = findTemplateStart(print, template, idx);
        if (start !== null) {
          found = true;
          const begin = start / FPS;
          setAutoIntro({start: begin, end: begin + template.length / FPS});
        }
      }
    }, 1000 / FPS);
    return () => {
      window.clearInterval(timer);
      // Şablon yoksa bu bölümün izinden öğren (eşleştirme ~yarım saniye sürebilir).
      if (!template && heard > 60 * FPS) window.setTimeout(() => learnFromEpisode(seriesKey, epKey, print), 0);
    };
  }, [listenForIntro, introKey, episode]);
  // Jenerik: bitime 30 sn kala sıradaki bölüm kartı.
  const [inCredits, setInCredits] = useState(false);
  const nextEpisode = useMemo(() => {
    if (!series || !episode) return null;
    const idx = sortedEpisodes.findIndex(e => e.url === episode.url);
    return idx >= 0 ? sortedEpisodes[idx + 1] ?? null : null;
  }, [series, episode, sortedEpisodes]);
  // TMDB: arka plan / logo (yükleme ekranı), bölüm adı ve açıklaması (duraklatma ekranı, bölümler paneli).
  const artItem = series ?? historyItem;
  const art = useArtwork(isLive ? null : artItem, true, 'hero');
  const details = useTmdbDetails(isLive ? null : artItem);
  const tmdb = details.status === 'ready' ? details.data : null;
  const tvId = tmdb && tmdb.ref.type === 'tv' ? tmdb.ref.id : null;

  /* İnternetten altyazı (OpenSubtitles): ilk basışta arar, her basışta sıradaki sonucu indirir. */
  const subtitleSearch = useRef<{key: string; hits: SubtitleHit[]; next: number} | null>(null);
  const findSubtitle = useCallback(async () => {
    if (!artItem) return null;
    const query = {
      imdbId: tmdb?.imdbId ?? null,
      title: artItem.originalTitle || artItem.title,
      year: artItem.year ?? null,
      season: episode?.season ?? null,
      episode: episode?.episode ?? null,
    };
    const key = JSON.stringify(query);
    try {
      if (subtitleSearch.current?.key !== key) {
        subtitleSearch.current = {key, hits: await searchSubtitles(query), next: 0};
      }
      const state = subtitleSearch.current;
      const hit = state.hits[state.next];
      if (!hit) {
        showToast({
          body: state.hits.length ? 'Başka altyazı kalmadı' : 'OpenSubtitles’ta altyazı bulunamadı',
          uniqueID: 'player-subtitle-search',
        });
        return null;
      }
      state.next += 1;
      const text = await downloadSubtitle(hit.fileId);
      showToast({body: `Altyazı eklendi: ${hitLabel(hit)}`, uniqueID: 'player-subtitle-search'});
      return {label: hitLabel(hit), text, language: hit.language};
    } catch (e) {
      showToast({body: String(e), uniqueID: 'player-subtitle-search'});
      return null;
    }
  }, [artItem, tmdb?.imdbId, episode, showToast]);
  const seasonMeta = useTmdbSeason(tvId, episode?.season ?? null);
  const episodeMeta =
    episode && seasonMeta.status === 'ready' ? seasonMeta.data.episodes.find(e => e.episode === episode.episode) ?? null : null;
  const nextSeasonMeta = useTmdbSeason(tvId, nextEpisode?.season ?? null);
  const nextEpisodeMeta =
    nextEpisode && nextSeasonMeta.status === 'ready'
      ? nextSeasonMeta.data.episodes.find(e => e.episode === nextEpisode.episode) ?? null
      : null;
  const nextEpisodeStill = tmdbImage(nextEpisodeMeta?.stillPath, 'w500');
  const [nextStillFailed, setNextStillFailed] = useState(false);
  useEffect(() => setNextStillFailed(false), [nextEpisodeStill]);
  const nextEpisodeName =
    nextEpisodeMeta?.name ||
    (nextEpisode?.title && !/^\d+\. bölüm$/i.test(nextEpisode.title.trim()) ? nextEpisode.title.trim() : '');
  const [isEpisodesOpen, setIsEpisodesOpen] = useState(false);
  const hasChannelList = Boolean(isLive && onLiveSelect && liveList && liveList.length > 1);
  const [isChannelsOpen, setIsChannelsOpenState] = useState(() => channelsPanelOpen && hasChannelList);
  const setIsChannelsOpen = useCallback((open: boolean) => {
    channelsPanelOpen = open;
    setIsChannelsOpenState(open);
  }, []);
  // Panellerin Esc dinleyicisi her oynatıcı çiziminde yeniden kurulmasın diye sabit.
  const closeChannels = useCallback(() => setIsChannelsOpen(false), [setIsChannelsOpen]);
  const closeEpisodes = useCallback(() => setIsEpisodesOpen(false), []);
  // Zaman çizelgesi işaretleri: kalınan yer (açılıştaki), giriş ve son jenerik.
  const openedAt = useRef(resumeAt);
  // Çocuk profili: günlük süre dolunca ya da yatma saati gelince oynatma durur.
  const [limitHit, setLimitHit] = useState<WatchLimit>(() => watchLimit());
  useEffect(() => {
    const check = () => {
      const limit = watchLimit();
      setLimitHit(current => (current.kind === limit.kind ? current : limit));
      if (limit.kind !== 'ok') playerRef.current?.pause();
    };
    check();
    const timer = window.setInterval(check, 15_000);
    return () => window.clearInterval(timer);
  }, []);
  const limitText = limitMessage(limitHit);
  const saveProgress = useCallback(() => {
    const {time, duration, watched} = lastPosition.current;
    if (historyItem && (!randomStart || watched >= RANDOM_RECORD_AFTER_S)) {
      recordProgress(historyItem, episode, time, duration);
    }
    lastPosition.current.savedAt = Date.now();
  }, [historyItem, episode, randomStart]);
  const discordLastSent = useRef(0);
  const discordImage =
    art?.backdrop ?? (tmdb?.posterPath ? tmdbImage(tmdb.posterPath, 'w500') : undefined) ?? historyItem?.poster ?? series?.poster;
  const pushDiscord = useCallback(
    (playing: boolean, time: number, duration: number, force = false) => {
      const now = Date.now();
      if (!force && now - discordLastSent.current < 15_000) return;
      discordLastSent.current = now;
      const cfg = getSettings();
      const details = series?.title ?? historyItem?.title ?? title;
      const qualitySuffix = variant?.quality ? ` • ${variant.quality}` : '';
      const baseState = isLive ? 'Canlı TV' : episode ? `${episodeTitle(episode)}${qualitySuffix}` : `Film${qualitySuffix}`;
      const state = playing ? baseState : `${baseState} • Duraklatıldı`;
      updateDiscordPresence({
        details,
        state,
        imageUrl: discordImage,
        imageText: details,
        positionSec: isLive ? undefined : time,
        durationSec: isLive ? undefined : duration,
        playing,
        enabled: cfg.discordPresence,
        clientId: cfg.discordClientId,
      });
    },
    [series, historyItem, title, isLive, episode, variant?.quality, discordImage],
  );
  useEffect(() => {
    pushDiscord(true, resumeAt, 0, true);
    return () => clearDiscordPresence();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [title, episode?.url]);
  useEffect(() => {
    if (!discordImage) return;
    const playing = playerRef.current?.isPlaying?.() ?? true;
    const time = playerRef.current?.getCurrentTime?.() ?? lastPosition.current.time;
    const duration = playerRef.current?.getDuration?.() ?? lastPosition.current.duration;
    pushDiscord(playing, time, duration, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [discordImage]);

  const prefetchedNext = useRef<string | null>(null);
  const onTimeUpdate = useCallback(
    (time: number, duration: number) => {
      const delta = time - lastPosition.current.time;
      if (delta > 0 && delta < 5) {
        lastPosition.current.watched += delta;
        if (isLive) {
          if (liveRetry.current.timer !== undefined) {
            window.clearTimeout(liveRetry.current.timer);
            liveRetry.current.timer = undefined;
          }
          liveRetry.current.stable += delta;
          if (liveRetry.current.stable >= LIVE_STABLE_S) liveRetry.current.count = 0;
        }
        // 20 sn sorunsuz oynayan kaynak "açıldı" sayılır (sağlık puanı).
        if (variant && reportedOk.current !== variant.label && lastPosition.current.watched >= 20) {
          reportedOk.current = variant.label;
          recordSourceResult(variant.label, true);
        }
        addWatchTime(delta, historyItem ? (episode ? 'series' : 'movie') : 'live', historyItem?.title ?? title);
      }
      lastPosition.current.time = time;
      lastPosition.current.duration = duration;
      if (duration > 0 && Number.isFinite(duration)) setMediaDuration(d => (Math.abs(d - duration) > 5 ? duration : d));
      const mark = activeIntroRef.current;
      setInIntro(Boolean(mark && time >= mark.start && time < mark.end - 1));
      const creditsAt = aniSkipRef.current?.creditsAt ?? duration - 30;
      setInCredits(Boolean(nextEpisode) && duration > 120 && time >= creditsAt && duration - time > 1);
      if (series && nextEpisode && duration > 120 && duration - time <= PREFETCH_NEXT_S &&
          prefetchedNext.current !== nextEpisode.url && getSleepTimer().mode !== 'end') {
        prefetchedNext.current = nextEpisode.url;
        prefetchEpisode(series, nextEpisode);
      }
      if (Date.now() - lastPosition.current.savedAt >= SAVE_INTERVAL_MS) saveProgress();
      pushDiscord(true, time, duration);
    },
    [saveProgress, pushDiscord, historyItem, episode, title, variant, intro, series, nextEpisode, isLive],
  );
  const onStateChange = useCallback(
    (playing: boolean, time: number) => {
      pushDiscord(playing, time, lastPosition.current.duration, true);
      if (playing) {
        // Süre / yatma saati sınırı dolmuşken başlatılan oynatma hemen durdurulur.
        if (watchLimit().kind !== 'ok') playerRef.current?.pause();
        return;
      }
      lastPosition.current.time = time;
      saveProgress();
    },
    [saveProgress, pushDiscord],
  );
  useEffect(() => {
    const hidden = () => { if (document.visibilityState === 'hidden') saveProgress(); };
    document.addEventListener('visibilitychange', hidden);
    window.addEventListener('pagehide', saveProgress);
    return () => {
      document.removeEventListener('visibilitychange', hidden);
      window.removeEventListener('pagehide', saveProgress);
      saveProgress();
    };
  }, [saveProgress]);

  // A failed decoder may have reset currentTime to zero before the next source opens.
  const recoveryPosition = useCallback(() => {
    if (isLive) return 0;
    const player = playerRef.current;
    const video = player?.getVideoElement?.();
    const time = player?.getCurrentTime() ?? 0;
    if (time > 0 || (video && video.readyState > 0 && !video.error)) return time;
    return lastPosition.current.time || resumeAt;
  }, [isLive, resumeAt]);

  const activateVariant = useCallback(
    (index: number, keepPosition: boolean) => {
      const next = sources[index];
      if (!next) return;
      setResumeAt(keepPosition ? recoveryPosition() : 0);
      setTriedModes([]);
      setMode(looksLikeHls(next) ? 'hls' : 'file');
      setVariantIndex(index);
    },
    [sources, recoveryPosition],
  );

  /**
   * Uzun izlemede (çoğunlukla ~1 saat) video sunucusunun imzalı linki dolar ve
   * parçalar 403 verir. Aynı linki denemek yerine arka uçtan önbelleği atlayarak
   * taze bir link alınır ve aynı saniyeden devam edilir.
   */
  const refreshState = useRef({attempts: 0, lastAt: 0, running: false});
  const tryRefreshStream = useCallback(async (): Promise<boolean> => {
    const position = recoveryPosition();
    const owner = playerRef.current?.getVideoElement?.();
    const state = refreshState.current;
    if (state.running) return true;
    if (Date.now() - state.lastAt > 20 * 60_000) state.attempts = 0;
    const canRefresh = (series && episode) || (historyItem && !episode);
    if (!canRefresh || position < 60 || state.attempts >= 2) return false;
    state.running = true;
    state.attempts += 1;
    state.lastAt = Date.now();
    showToast({body: 'Bağlantı yenileniyor, kaldığın yerden devam edilecek…', uniqueID: 'player-refresh'});
    try {
      const fresh = series && episode
        ? await api.episodeStream(series, episode, true)
        : await api.movieStream(historyItem as MediaItem, true);
      // The user may have selected another source while the provider was resolving.
      if (!owner || state !== refreshState.current || owner !== playerRef.current?.getVideoElement?.()) return true;
      const freshSources = playableSources(fresh);
      if (!fresh || freshSources.length === 0) return false;
      // Aynı kaynak (etiket) hâlâ varsa onda kal; yoksa ilkine geç.
      const sameIndex = freshSources.findIndex(v => v.label === variant?.label);
      const index = sameIndex >= 0 ? sameIndex : 0;
      setResumeAt(position);
      setCurrentStream(fresh);
      setTriedModes([]);
      setMode(looksLikeHls(freshSources[index]) ? 'hls' : 'file');
      setVariantIndex(index);
      setRefreshNonce(n => n + 1);
      return true;
    } catch {
      return owner !== playerRef.current?.getVideoElement?.();
    } finally {
      state.running = false;
    }
  }, [series, episode, historyItem, variant, showToast, recoveryPosition]);

  // `stable`: son denemeden beri kesintisiz oynayan süre (sn); yeterince oynayınca hak yenilenir.
  const liveRetry = useRef<{count: number; stable: number; timer: number | undefined}>({count: 0, stable: 0, timer: undefined});
  const cancelPendingRecovery = useCallback(() => {
    refreshState.current = {...refreshState.current, running: false};
    window.clearTimeout(liveRetry.current.timer);
    liveRetry.current.timer = undefined;
  }, []);
  useEffect(() => {
    cancelPendingRecovery();
    return () => window.clearTimeout(liveRetry.current.timer);
  }, [variant?.streamUrl, variantIndex, mode, refreshNonce, cancelPendingRecovery]);
  const fallbackAfterError = useCallback(
    (message: string) => {
      // Günlük: hata metni, kaynağın adı ve sunucunun alan adı (içerik adı yazılmaz).
      if (variant) logError('playback', message, `${variant.label} • ${mode} • ${hostOf(variant.streamUrl)}`);
      const tried = [...triedModes, mode];
      const other: LoadMode = mode === 'hls' ? 'file' : 'hls';
      if (!tried.includes(other)) {
        // The backend sniffs the content type, but a misreported stream still
        // gets a second chance in the other mode before we give up on it.
        setTriedModes(tried);
        setResumeAt(recoveryPosition());
        setMode(other);
        return;
      }
      if (variant) recordSourceResult(variant.label, false);
      if (variantIndex + 1 < sources.length) {
        const next = sources[variantIndex + 1];
        showToast({
          body: `${sourceDisplayName(variant?.label ?? '', variantIndex)} açılamadı, “${sourceDisplayName(next.label, variantIndex + 1)}” deneniyor…`,
          uniqueID: 'player-fallback',
        });
        activateVariant(variantIndex + 1, true);
        return;
      }
      // Canlı yayın: bütün adresler denendiyse biraz bekleyip baştan bağlan (yayın kopmuş olabilir).
      if (isLive) {
        const retry = liveRetry.current;
        if (retry.count < LIVE_RETRIES) {
          retry.count += 1;
          retry.stable = 0;
          showToast({body: `Yayın koptu, yeniden bağlanılıyor… (${retry.count}/${LIVE_RETRIES})`, uniqueID: 'player-fallback'});
          window.clearTimeout(retry.timer);
          retry.timer = window.setTimeout(() => {
            setTriedModes([]);
            setMode('hls');
            setVariantIndex(0);
            setRefreshNonce(n => n + 1);
          }, 2000 * retry.count);
          return;
        }
      }
      showToast({body: `Video akışı oynatılamadı: ${message}`, type: 'error', uniqueID: 'player-fallback'});
    },
    [triedModes, mode, variantIndex, sources, variant, showToast, activateVariant, isLive, recoveryPosition],
  );

  const onPlaybackError = useCallback((message: string) => {
    const state = refreshState.current;
    if (state.running) return;
    if (recoveryPosition() < 60) return fallbackAfterError(message);
    // The refresh function also resets the retry allowance after a stable interval.
    void tryRefreshStream().then(ok => {
      if (!ok && refreshState.current === state) fallbackAfterError(message);
    });
  }, [tryRefreshStream, recoveryPosition, fallbackAfterError]);

  const media = useMemo<Media | null>(() => {
    if (!variant) return null;
    return {
      sourceUrl: episode?.url ?? variant.streamUrl,
      playbackUrl: variant.streamUrl,
      title,
      poster: series?.poster ?? '',
      backdrop: art?.backdrop ?? undefined,
      logo: art?.logo ?? undefined,
      sourceLabel: variant.label,
      tracks: subtitlesFor(variant, currentStream),
      format: mode === 'file' ? 'file' : undefined,
    };
  }, [variant, episode, title, series, currentStream, mode, art?.backdrop, art?.logo]);

  const sceneItem = series ?? historyItem;
  const sceneId = !isLive && sceneItem ? JSON.stringify([
    historyKey(sceneItem), sceneItem.title, sceneItem.year, episode && historyEpisodeKey(episode),
  ]) : '';
  const [sceneRevision, refreshScenes] = useState(0);
  const scenes = useMemo(() => sceneId ? savedScenes(sceneId) : [], [sceneId, sceneRevision]);
  const sceneSection = useMemo<SettingsSection | null>(() => sceneId ? {
    id: 'scenes',
    label: scenes.length ? `Sahnelerim (${scenes.length})` : 'Sahnelerim',
    icon: <Icon icon={MapPin} />,
    value: '',
    hint: 'Bu profilde, bu cihazda saklanır.',
    options: [
      {value: 'save', label: 'Bu anı kaydet', disabled: scenes.length >= SCENE_LIMIT},
      ...scenes.map(time => ({value: String(time), label: formatTime(time)})),
      ...scenes.map(time => ({value: 'delete:' + time, label: formatTime(time) + ' kaydını sil'})),
    ],
    onChange(value) {
      const player = playerRef.current;
      if (!player) return;
      const adding = value === 'save';
      const duration = player.getDuration();
      const time = adding ? Math.floor(player.getCurrentTime()) : Number(value.replace('delete:', ''));
      const notify = (body: string) => showToast({body, uniqueID: 'player-scenes'});
      if (!value.startsWith('delete:')) {
        if (!Number.isFinite(time) || time < 0 || !(duration > time)) return notify('Bu sahne şu an açılamıyor');
        if (!adding) return player.seekTo(time);
        if (scenes.some(t => Math.abs(t - time) < 2)) return notify('Bu an zaten kayıtlı');
        if (scenes.length >= SCENE_LIMIT) return;
      }
      const next = adding ? [...scenes, time].sort((a, b) => a - b) : scenes.filter(t => t !== time);
      if (!saveScenes(sceneId, next)) return notify('Sahne kaydedilemedi. Cihaz depolamasını kontrol et.');
      refreshScenes(n => n + 1);
      notify(formatTime(time) + (adding ? ' kaydedildi' : ' kaydı silindi'));
    },
  } : null, [sceneId, scenes, showToast]);

  const marks = useMemo<TimelineMark[]>(
    () => [
      ...scenes.map(start => ({kind: 'scene' as const, start, label: `Sahnem · ${formatTime(start)}`})),
      ...(openedAt.current > 30 ? [{kind: 'resume' as const, start: openedAt.current, label: 'Kaldığın yer'}] : []),
      ...(activeIntro ? [{kind: 'intro' as const, start: activeIntro.start, end: activeIntro.end, label: 'Giriş jeneriği'}] : []),
      ...(nextEpisode
        ? [
            aniSkip?.creditsAt && mediaDuration
              ? {kind: 'credits' as const, start: aniSkip.creditsAt, end: mediaDuration, label: 'Son jenerik'}
              : {kind: 'credits' as const, fromEnd: 30, label: 'Son jenerik'},
          ]
        : []),
    ],
    [activeIntro, nextEpisode, aniSkip, mediaDuration, scenes],
  );

  const contentInfo = useMemo<ContentInfo | null>(
    () =>
      series
        ? {
            title: series.title,
            poster: series.poster,
            type: 'series',
            subtitle: episode
              ? episodeMeta?.name
                ? `${episode.season}. Sezon ${episode.episode}. Bölüm · ${episodeMeta.name}`
                : episodeLine(episode)
              : undefined,
            description: episodeMeta?.overview || tmdb?.overview || series.description || undefined,
            episodes: series.episodes.map(e => ({title: e.title, url: e.url, season: e.season, episode: e.episode})),
          }
        : historyItem
          ? {
              // Film: oynatma hızı film için ayrı hatırlanır, duraklatınca bilgi ekranı.
              title: historyItem.title,
              poster: historyItem.poster,
              type: 'movie',
              subtitle: historyItem.year ?? undefined,
              description: tmdb?.overview || historyItem.description || undefined,
            }
          : null,
    [series, episode, historyItem, episodeMeta, tmdb],
  );

  /* Otomatik sonraki bölüm: jenerikte 10 sn geri sayım ("İptal" ile durur); art arda
     3 bölüm hiçbir şeye dokunulmadan geçildiyse önce "Hâlâ izliyor musun?" sorulur. */
  const sleep = useSleepTimer();
  const [loopActive, setLoopActive] = useState(false);
  const holdEpisode = loopActive || sleep.mode === 'end';
  const [countdown, setCountdown] = useState<number | null>(null);
  const [nextCancelled, setNextCancelled] = useState(false);
  const [askStillWatching, setAskStillWatching] = useState(false);
  // Sıradaki bölüm yüklenirken jenerik sürer; aynı bölüme ikinci kez geçilmesin.
  const advancedRef = useRef(false);
  useEffect(() => {
    advancedRef.current = false;
    setCountdown(null);
    setNextCancelled(false);
    setAskStillWatching(false);
  }, [episode?.url]);
  useEffect(() => {
    const touched = () => {
      autoAdvanceStreak = 0;
    };
    window.addEventListener('keydown', touched, true);
    window.addEventListener('pointerdown', touched, true);
    return () => {
      window.removeEventListener('keydown', touched, true);
      window.removeEventListener('pointerdown', touched, true);
    };
  }, []);
  const goToNext = useCallback(
    (auto: boolean) => {
      if (!nextEpisode || advancedRef.current) return;
      advancedRef.current = true;
      setCountdown(null);
      setInCredits(false);
      setAskStillWatching(false);
      if (auto) autoAdvanceStreak += 1;
      onEpisodeSelect(nextEpisode);
    },
    [nextEpisode, onEpisodeSelect],
  );
  useEffect(() => {
    if (holdEpisode || !inCredits || !nextEpisode || nextCancelled || askStillWatching || advancedRef.current) {
      setCountdown(null);
      return;
    }
    if (stillWatchingDue()) {
      playerRef.current?.pause();
      setAskStillWatching(true);
      return;
    }
    setCountdown(c => c ?? NEXT_COUNTDOWN_S);
  }, [holdEpisode, inCredits, nextEpisode, nextCancelled, askStillWatching]);
  useEffect(() => {
    if (holdEpisode || countdown === null || !inCredits) return undefined;
    if (countdown <= 0) {
      goToNext(true);
      return undefined;
    }
    // Duraklatılmışken geri sayım da bekler.
    const t = window.setInterval(() => {
      if (playerRef.current?.isPlaying?.() ?? true) setCountdown(c => (c === null ? null : c - 1));
    }, 1000);
    return () => window.clearInterval(t);
  }, [countdown, goToNext, holdEpisode, inCredits]);

  // Chromecast: the stream continues on the TV from where it is here; the app pauses.
  const [isCastOpen, setIsCastOpen] = useState(false);
  // Oynatırken listeye / favorilere ekleme (dizide dizinin kendisi).
  const listTarget = series ?? historyItem ?? null;
  const lists = useLists();
  const inLists = useListIdsFor(listTarget);
  const cast = useCastStatus();

  // Film / dizi: kumandanın ⏭ / ⏮ (ve Kanal +/−) tuşları sonraki / önceki bölüm.
  useEffect(() => {
    if (onChannelStep || !series || !episode) return undefined;
    const sorted = sortedEpisodes;
    const idx = sorted.findIndex(e => e.url === episode.url);
    const onKey = (e: KeyboardEvent) => {
      const step =
        e.key === 'MediaTrackNext' || e.key === 'ChannelUp' ? 1 : e.key === 'MediaTrackPrevious' || e.key === 'ChannelDown' ? -1 : 0;
      const target = step && idx >= 0 ? sorted[idx + step] : undefined;
      if (!target) return;
      e.preventDefault();
      e.stopPropagation();
      onEpisodeSelect(target);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onChannelStep, series, episode, sortedEpisodes, onEpisodeSelect]);

  // Live TV: the remote's channel keys (and Page Up / Down on a keyboard) switch channels.
  useEffect(() => {
    if (!onChannelStep) return undefined;
    const onKey = (e: KeyboardEvent) => {
      const delta = e.key === 'ChannelUp' || e.key === 'PageUp' ? -1 : e.key === 'ChannelDown' || e.key === 'PageDown' ? 1 : 0;
      if (!delta) return;
      e.preventDefault();
      e.stopPropagation();
      onChannelStep(delta);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onChannelStep]);

  // Sleep timer: checked every few seconds; the header shows what is left.
  // Kalan süre ekranda gösterilmiyor; her 5 sn'de tüm oynatıcıyı yeniden çizmeye gerek yok.
  useEffect(() => {
    if (sleep.mode !== 'time') return undefined;
    const t = window.setInterval(() => {
      if (Date.now() < sleep.until) return;
      playerRef.current?.pause();
      setSleepTimer({mode: 'off'});
      showToast({body: 'Uyku zamanlayıcısı: oynatma durduruldu', uniqueID: 'player-sleep'});
    }, 5000);
    return () => window.clearInterval(t);
  }, [sleep, showToast]);

  const sleepSection = useMemo<SettingsSection>(
    () => ({
      id: 'sleep',
      label: 'Uyku zamanlayıcısı',
      icon: <Icon icon={Moon} />,
      value: sleep.mode === 'time' ? String(sleep.minutes) : sleep.mode,
      options: [
        {value: 'off', label: 'Kapalı'},
        ...SLEEP_MINUTES.map(m => ({value: String(m), label: `${m} dakika sonra durdur`})),
        {value: 'end', label: series && episode ? 'Bu bölüm bitince durdur' : 'Film bitince durdur'},
      ],
      onChange: (value: string) => {
        if (value === 'off') setSleepTimer({mode: 'off'});
        else if (value === 'end') setSleepTimer({mode: 'end'});
        else setSleepTimer({mode: 'time', minutes: Number(value), until: Date.now() + Number(value) * 60_000});
      },
    }),
    [sleep, series, episode],
  );

  // Mini oynatıcı (masaüstü Tauri): her zaman üstte + hatırlanan köşe/boyut.
  const canUseMiniPlayer = useMemo(() => isDesktopTauri(), []);
  const isDesktopTauriApp = useMemo(() => isTauriRuntime() && !isAndroid, []);
  const activeLiveChannel = isLive && liveList ? (liveList[liveIndex] ?? null) : null;
  const isUserIptvChannel = Boolean(activeLiveChannel?.source);
  const canOfflineDownload = isDesktopTauriApp && !isLive && Boolean(variant) && Boolean(historyItem || (series && episode));
  const canRecordIptv = isDesktopTauriApp && isLive && isUserIptvChannel && Boolean(variant);
  const [isDownloadBusy, setIsDownloadBusy] = useState(false);
  const [recordingId, setRecordingId] = useState<string | null>(null);
  const [isRecordBusy, setIsRecordBusy] = useState(false);
  const recordingIdRef = useRef<string | null>(null);
  recordingIdRef.current = recordingId;

  // "İndir": önce kalite / ses / altyazı seçimi, sonra indirme.
  const [isDownloadChoiceOpen, setIsDownloadChoiceOpen] = useState(false);
  const startOfflineDownload = useCallback(async (choice?: DownloadChoice) => {
    if (!canOfflineDownload || !variant || isDownloadBusy) return;
    setIsDownloadChoiceOpen(false);
    setIsDownloadBusy(true);
    try {
      const {maxMb, deleteAfterWatch} = readOfflineDownloadPrefs();
      const downloadTitle = episode ? `${series?.title ?? title} — ${episodeTitle(episode)}` : title;
      const subtitleUrl = subtitlesFor(variant, currentStream)[0]?.file || undefined;
      const id = `offline-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      rememberDownloadPoster(id, series?.poster || historyItem?.poster);
      await invoke('download_start', {
        id,
        title: downloadTitle,
        url: variant.streamUrl,
        referer: variant.referer || undefined,
        subtitleUrl,
        maxMb,
        deleteAfterWatch,
        choice,
      });
      showToast({body: `İndirme başlatıldı: ${downloadTitle}. İlerlemeyi Ayarlar → Araçlar → İndirilenler'de görebilirsin.`, uniqueID: 'player-download'});
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err || 'Bilinmeyen hata');
      showToast({body: `İndirme başlatılamadı: ${detail}`, type: 'error', uniqueID: 'player-download'});
    } finally {
      setIsDownloadBusy(false);
    }
  }, [canOfflineDownload, currentStream, episode, historyItem?.poster, isDownloadBusy, series?.poster, series?.title, showToast, title, variant]);

  const toggleIptvRecord = useCallback(async () => {
    if (!canRecordIptv || !variant || isRecordBusy) return;
    setIsRecordBusy(true);
    try {
      if (recordingIdRef.current) {
        const activeId = recordingIdRef.current;
        await invoke('iptv_record_stop', {id: activeId});
        setRecordingId(null);
        showToast({body: 'IPTV kaydı durduruldu', uniqueID: 'player-record'});
      } else {
        const recordTitle = activeLiveChannel?.name || title;
        const id = `rec-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        await invoke('iptv_record_start', {
          id,
          title: recordTitle,
          url: variant.streamUrl,
          referer: variant.referer || undefined,
        });
        setRecordingId(id);
        showToast({body: `IPTV kaydı başlatıldı: ${recordTitle}`, uniqueID: 'player-record'});
      }
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err || 'Bilinmeyen hata');
      showToast({body: `IPTV kaydı işlemi başarısız: ${detail}`, type: 'error', uniqueID: 'player-record'});
    } finally {
      setIsRecordBusy(false);
    }
  }, [activeLiveChannel?.name, canRecordIptv, isRecordBusy, showToast, title, variant]);

  useEffect(() => {
    return () => {
      const activeId = recordingIdRef.current;
      if (activeId && isTauriRuntime()) {
        recordingIdRef.current = null;
        void invoke('iptv_record_stop', {id: activeId}).catch(() => {});
      }
    };
  }, [variant?.streamUrl]);

  // LAN telefon kumandası: Tauri 'remote-command' olaylarını oynatıcıya bağlar.
  useEffect(() => {
    if (!isTauriRuntime()) return undefined;
    let disposed = false;
    let unlisten: (() => void) | null = null;
    void listen<RemoteCommandPayload>('remote-command', event => {
      if (disposed) return;
      const payload = event.payload;
      const player = playerRef.current;
      if (!payload?.action || !player) return;
      switch (payload.action) {
        case 'play':
          player.play();
          break;
        case 'pause':
          player.pause();
          break;
        case 'seek':
          if (!isLive && typeof payload.value === 'number' && Number.isFinite(payload.value)) {
            const current = player.getCurrentTime();
            const duration = player.getDuration() || Number.MAX_SAFE_INTEGER;
            player.seekTo(Math.min(duration, Math.max(0, current + payload.value)));
          }
          break;
        case 'volume':
          if (typeof payload.value === 'number' && Number.isFinite(payload.value)) {
            player.setVolume(Math.min(100, Math.max(0, Math.round(payload.value))));
          }
          break;
        default:
          break;
      }
    })
      .then(stop => {
        if (disposed) stop();
        else unlisten = stop;
      })
      .catch(() => {});
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [isLive]);
  const [isMiniPlayer, setIsMiniPlayer] = useState(false);
  const miniSnapshotRef = useRef<WindowSnapshot | null>(null);
  const miniBusyRef = useRef(false);
  const mountedRef = useRef(true);

  const toggleMiniPlayer = useCallback(async () => {
    if (!canUseMiniPlayer || miniBusyRef.current) return;
    miniBusyRef.current = true;
    try {
      if (miniSnapshotRef.current) {
        const snap = miniSnapshotRef.current;
        miniSnapshotRef.current = null;
        setIsMiniPlayer(false);
        await exitMiniPlayer(snap, true);
        if (snap.fullscreen) setIsFullscreen(true);
      } else {
        const snap = await enterMiniPlayer();
        if (snap && !mountedRef.current) {
          // Pencere küçülürken oynatıcı kapandı: uygulama küçük ve üstte kalmasın.
          await exitMiniPlayer(snap, false);
        } else if (snap) {
          miniSnapshotRef.current = snap;
          setIsFullscreen(false);
          setIsMiniPlayer(true);
        }
      }
    } finally {
      miniBusyRef.current = false;
    }
  }, [canUseMiniPlayer]);

  useEffect(() => {
    if (!isMiniPlayer) return undefined;
    return watchMiniPlayerBounds();
  }, [isMiniPlayer]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (miniSnapshotRef.current) {
        const snap = miniSnapshotRef.current;
        miniSnapshotRef.current = null;
        void exitMiniPlayer(snap, false);
      }
    };
  }, []);

  /** Tam ekranda pencereler görünmez: önce tam ekrandan çıkıp gönderme penceresini aç. */
  const openCast = useCallback(async () => {
    try {
      const win = getCurrentWindow();
      if (await win.isFullscreen()) {
        await win.setFullscreen(false);
        setIsFullscreen(false);
      }
    } catch {
      setIsFullscreen(false);
    }
    if (document.fullscreenElement) await document.exitFullscreen().catch(() => {});
    setIsCastOpen(true);
  }, []);

  /** "Bu kaynak çalışmıyor": sağlık puanına işlenir, sıradaki kaynağa geçilir, GitHub için metin panoya. */
  const reportBroken = useCallback(() => {
    if (!variant) return;
    recordSourceResult(variant.label, false);
    recordSourceResult(variant.label, false);
    const where = [title, episode ? episodeTitle(episode) : null].filter(Boolean).join(' • ');
    const text = `Çalışmayan kaynak: ${variant.label}
İçerik: ${where}
Adres: ${variant.streamUrl.split('?')[0]}`;
    const hasNext = variantIndex + 1 < sources.length;
    void panoyaYaz(text).then(copied => showToast({
      body: `Teşekkürler. ${copied ? 'Bildirim panoya kopyalandı (GitHub Issues için).' : 'Bu kaynak bundan sonra geri sıraya alınır.'}${hasNext ? ' Sıradaki kaynağa geçiliyor.' : ''}`,
      uniqueID: 'player-report',
    }));
    if (hasNext) activateVariant(variantIndex + 1, true);
  }, [variant, title, episode, variantIndex, sources, showToast, activateVariant]);

  const sourceSections = useMemo<SettingsSection[]>(
    () => [
      ...(sources.length > 1
        ? [
            {
              id: 'source',
              label: 'Kaynak / dublaj',
              icon: <Icon icon={StackIcon} />,
              value: String(variantIndex),
              options: sources.map((s, i) => ({
                value: String(i),
                label: sourceDisplayName(s.label, i),
                description: `${s.quality || 'HD'} • ${looksLikeHls(s) ? 'HLS' : 'MP4'}`,
              })),
              onChange: (value: string) => activateVariant(Number(value), true),
            },
          ]
        : []),
      sleepSection,
      ...(sceneSection ? [sceneSection] : []),
      ...(introKey
        ? [
            {
              id: 'intro',
              label: 'Giriş (jenerik)',
              icon: <Icon icon={FastForward} />,
              value: '',
              options: [
                {value: 'start', label: 'Giriş şu an başlıyor', description: 'Bu dizinin bütün bölümleri için'},
                {value: 'end', label: 'Giriş şu an bitti', description: 'Sonraki bölümlerde “Girişi atla” çıkar'},
                ...(intro ? [{value: 'clear', label: 'İşareti sil'}] : []),
                ...(!intro && autoIntro
                  ? [{value: 'forget', label: 'Otomatik bulunan yanlış', description: 'Bu dizi için yeniden öğrenilir'}]
                  : []),
              ],
              onChange: (value: string) => {
                if (!introKey) return;
                if (value === 'forget') {
                  forgetTemplate(introKey);
                  setAutoIntro(null);
                  showToast({body: 'Otomatik giriş işareti silindi; sonraki bölümlerden yeniden öğrenilecek', uniqueID: 'player-intro'});
                  return;
                }
                if (value === 'clear') clearIntro(introKey);
                else markIntro(introKey, value as 'start' | 'end', playerRef.current?.getCurrentTime() ?? 0);
                setIntro(introFor(introKey));
                showToast({
                  body: value === 'clear' ? 'Giriş işareti silindi' : value === 'start' ? 'Giriş başlangıcı kaydedildi' : 'Giriş bitişi kaydedildi',
                  uniqueID: 'player-intro',
                });
              },
            },
          ]
        : []),
      ...(listTarget
        ? [
            {
              id: 'lists',
              label: 'Listeye ekle',
              icon: <Icon icon={BookmarkSimple} />,
              value: '',
              options: lists.map(l => ({
                value: l.id,
                label: `${inLists.has(l.id) ? '✓ ' : ''}${l.name}`,
                description: inLists.has(l.id) ? 'Listede; seçince çıkar' : undefined,
              })),
              onChange: (id: string) => {
                const list = lists.find(l => l.id === id);
                if (!list || !listTarget) return;
                const had = inLists.has(id);
                toggleInList(id, listTarget);
                showToast({body: had ? `“${list.name}” listesinden çıkarıldı` : `“${list.name}” listesine eklendi`, uniqueID: 'player-list'});
              },
            },
          ]
        : []),
      ...(canOfflineDownload
        ? [
            {
              id: 'offline-download',
              label: 'İndir',
              icon: <Icon icon={DownloadSimple} />,
              value: '',
              options: [
                {
                  value: 'open',
                  label: isDownloadBusy ? 'İndirme başlatılıyor…' : 'Cihaza indir',
                  description: 'Çevrimdışı izlemek için ses/altyazı ve kalite seç',
                },
              ],
              onChange: () => {
                if (!isDownloadBusy) setIsDownloadChoiceOpen(true);
              },
            },
          ]
        : []),
      ...(canRecordIptv
        ? [
            {
              id: 'iptv-record',
              label: recordingId ? 'Kaydı durdur' : 'Kaydet',
              icon: <Icon icon={recordingId ? StopCircle : RecordIcon} />,
              value: recordingId ? 'recording' : 'idle',
              options: [
                {
                  value: recordingId ? 'stop' : 'start',
                  label: isRecordBusy
                    ? 'İşleniyor…'
                    : recordingId
                      ? 'Canlı kaydı durdur'
                      : 'Canlı yayını kaydet',
                  description: recordingId
                    ? 'Aktif kaydı sonlandırıp dosyaya yazar'
                    : 'Yayını yerel dosyaya kaydetmeye başla',
                },
              ],
              onChange: () => {
                if (!isRecordBusy) void toggleIptvRecord();
              },
            },
          ]
        : []),
      ...(onChannelStep
        ? [
            {
              id: 'channel-step',
              label: 'Kanal değiştir',
              icon: <Icon icon={ArrowsVertical} />,
              value: '',
              options: [
                {value: 'prev', label: 'Önceki kanal', description: 'Kısayol: Page Up'},
                {value: 'next', label: 'Sonraki kanal', description: 'Kısayol: Page Down'},
              ],
              onChange: (value: string) => onChannelStep(value === 'prev' ? -1 : 1),
            },
          ]
        : []),
      ...(onShuffle
        ? [
            {
              id: 'shuffle',
              label: 'Başka bir tane',
              icon: <Icon icon={Shuffle} />,
              value: '',
              options: [
                {
                  value: 'next',
                  label: isShuffling ? 'Seçiliyor…' : 'Rastgele başka içerik',
                  description: 'Başka bir film veya bölüme geç',
                },
              ],
              onChange: () => {
                if (!isShuffling) onShuffle();
              },
            },
          ]
        : []),
      ...(canUseMiniPlayer
        ? [
            {
              id: 'mini-player',
              label: 'Mini oynatıcı',
              icon: <Icon icon={PictureInPicture} />,
              value: isMiniPlayer ? 'on' : 'off',
              options: [
                {value: 'off', label: 'Kapalı', description: 'Normal pencere boyutu'},
                {value: 'on', label: 'Açık (her zaman üstte)', description: 'Küçük pencere, konumu hatırlanır'},
              ],
              onChange: (value: string) => {
                const want = value === 'on';
                if (want !== isMiniPlayer) void toggleMiniPlayer();
              },
            },
          ]
        : []),
      ...(ozellikVar('yayinla')
        ? [
            {
              id: 'cast',
              label: 'Televizyona gönder',
              icon: <Icon icon={Screencast} />,
              value: '',
              options: [{value: 'open', label: 'Chromecast ya da TV sayfası…', description: 'Video televizyonda kaldığı yerden sürer'}],
              onChange: () => void openCast(),
            },
          ]
        : []),
      ...(variant
        ? [
            {
              id: 'report',
              label: 'Sorun bildir',
              icon: <Icon icon={Warning} />,
              value: '',
              options: [
                {
                  value: 'broken',
                  label: 'Bu kaynak çalışmıyor',
                  description: 'Site bir hafta boyunca listenin sonuna iner; bildirim metni panoya kopyalanır.',
                },
                {
                  value: 'log',
                  label: 'Hata günlüğünü kaydet',
                  description: `${errorLogCount()} kayıt • tek dosya, kişisel veri içermez`,
                },
              ],
              onChange: (value: string) => {
                if (value === 'broken') {
                  reportBroken();
                  return;
                }
                void saveErrorLog().then(
                  ({path}) =>
                    showToast({
                      body: path ? `Hata günlüğü kaydedildi: ${path}` : 'Hata günlüğü panoya kopyalandı',
                      uniqueID: 'player-log',
                    }),
                  () => showToast({body: 'Hata günlüğü kaydedilemedi', type: 'error', uniqueID: 'player-log'}),
                );
              },
            },
          ]
        : []),
    ],
    [sources, variantIndex, activateVariant, sleepSection, sceneSection, variant, reportBroken, introKey, intro, autoIntro, showToast, listTarget, lists, inLists, canOfflineDownload, isDownloadBusy, canRecordIptv, recordingId, isRecordBusy, toggleIptvRecord, onChannelStep, onShuffle, isShuffling, canUseMiniPlayer, isMiniPlayer, toggleMiniPlayer, openCast],
  );

  const toggleFullscreen = useCallback(async () => {
    if (!isTauri()) {
      const page = document as WebkitDocument;
      if (fullscreenElement()) {
        await (page.exitFullscreen ?? page.webkitExitFullscreen)?.call(page);
        return;
      }
      if (cssFullscreenRef.current) {
        setIsFullscreen(cssFullscreenRef.current = false);
        return;
      }
      const target = playerRef.current?.getFullscreenElement();
      const stageElement = stageRef.current as FullscreenTarget | null;
      const request = stageElement?.requestFullscreen ?? stageElement?.webkitRequestFullscreen;
      try {
        // iPhone: yalnız videonun kendisi tam ekran olur; bilgisi inmeden istenirse hata verir.
        if (target?.webkitEnterFullscreen) target.webkitEnterFullscreen();
        else if (request) await request.call(stageElement);
        else setIsFullscreen(cssFullscreenRef.current = true);
      } catch {
        setIsFullscreen(cssFullscreenRef.current = true);
      }
      return;
    }

    try {
      const win = getCurrentWindow();
      const next = !(await win.isFullscreen());
      if (next && miniSnapshotRef.current) {
        const snap = miniSnapshotRef.current;
        miniSnapshotRef.current = null;
        setIsMiniPlayer(false);
        await exitMiniPlayer(snap, false);
      }
      await win.setFullscreen(next);
      setIsFullscreen(next);
    } catch {
      setIsFullscreen(v => !v);
    }
  }, []);

  const close = useCallback(async () => {
    if (miniSnapshotRef.current) {
      const snap = miniSnapshotRef.current;
      miniSnapshotRef.current = null;
      setIsMiniPlayer(false);
      await exitMiniPlayer(snap, false);
    }
    if (isFullscreen) {
      windowFullscreen = false;
      try {
        await getCurrentWindow().setFullscreen(false);
      } catch {
        /* not running inside Tauri */
      }
    }
    onClose();
  }, [isFullscreen, onClose]);

  // Escape leaves fullscreen first, then closes the player.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !isFullscreen) return;
      e.preventDefault();
      e.stopPropagation();
      void toggleFullscreen();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [isFullscreen, toggleFullscreen]);

  const selectEpisode = useCallback(
    (ep: Episode) => {
      const match = series?.episodes.find(e => e.url === ep.url);
      if (match) onEpisodeSelect(match);
    },
    [series, onEpisodeSelect],
  );

  const handleEnded = useCallback(() => {
    const duration = playerRef.current?.getDuration() || lastPosition.current.duration;
    if (historyItem && duration > 0) {
      lastPosition.current = {...lastPosition.current, time: duration, duration, savedAt: Date.now()};
      recordProgress(historyItem, episode, duration, duration);
    }
    if (getSleepTimer().mode === 'end') {
      setNextCancelled(true);
      setInCredits(false);
      setSleepTimer({mode: 'off'});
      showToast({body: 'Uyku zamanlayıcısı: bittiği için durduruldu', uniqueID: 'player-sleep'});
      return;
    }
    if (!series || !episode || !nextEpisode || nextCancelled) return;
    if (stillWatchingDue()) {
      setAskStillWatching(true);
      return;
    }
    showToast({body: `Sonraki bölüme geçiliyor: ${episodeTitle(nextEpisode)}`, uniqueID: 'player-next-episode'});
    goToNext(true);
  }, [historyItem, series, episode, nextEpisode, nextCancelled, showToast, goToNext]);

  if (!media || !variant) return null;

  const stage = (
    <PlayerStage ref={stageRef} label={`${title} oynatıcısı`} fullscreenMode={isFullscreen ? 'fallback' : null}>
      <HlsPlayer
        key={`${variant.streamUrl}|${mode}|${refreshNonce}`}
        ref={playerRef}
        isLive={isLive}
        analyseAudio={listenForIntro}
        onFindSubtitle={canSearchSubtitles() ? findSubtitle : undefined}
        media={media}
        contentInfo={contentInfo}
        currentSourceUrl={episode?.url}
        onEpisodeSelect={selectEpisode}
        loadingEpisode={loadingEpisodeUrl ?? undefined}
        fullscreenActive={isFullscreen}
        onFullscreenToggle={() => void toggleFullscreen()}
        onBack={() => void close()}
        onEnded={handleEnded}
        extraSections={sourceSections}
        onPlaybackError={onPlaybackError}
        onRetry={cancelPendingRecovery}
        onLoopActiveChange={setLoopActive}
        onTimeUpdate={onTimeUpdate}
        onStateChange={onStateChange}
        startAt={resumeAt}
        startAtFraction={randomStart}
        marks={isLive ? undefined : marks}
        panelLabel={hasChannelList ? 'Kanallar' : 'Bölümler'}
        onEpisodesOpen={
          hasChannelList
            ? () => setIsChannelsOpen(!isChannelsOpen)
            : series && series.episodes.length > 0
              ? () => setIsEpisodesOpen(open => !open)
              : undefined
        }
        sidePanel={
          isChannelsOpen && hasChannelList && liveList && onLiveSelect ? (
            <ChannelsPanel
              channels={liveList}
              current={liveList[liveIndex] ?? null}
              onSelect={onLiveSelect}
              onClose={closeChannels}
            />
          ) : isEpisodesOpen && series ? (
            <EpisodesPanel
              series={series}
              tvId={tvId}
              currentUrl={episode?.url ?? null}
              loadingUrl={loadingEpisodeUrl}
              onSelect={onEpisodeSelect}
              onClose={closeEpisodes}
            />
          ) : undefined
        }
        centerOverlay={
          limitText ? (
            <div className={endStyles.endCard} role="alertdialog" aria-label={limitText.title}>
              <strong>{limitText.title}</strong>
              <small>{limitText.description}</small>
              <div className={endStyles.endActions}>
                <Button label="Kapat" variant="primary" onClick={() => void close()} />
              </div>
            </div>
          ) : undefined
        }
        overlay={
          askStillWatching && nextEpisode ? (
            <Card padding={3}>
              <VStack gap={2}>
                <Text weight="semibold">Hâlâ izliyor musun?</Text>
                <HStack gap={2}>
                  <Button label="Vazgeç" variant="secondary" onClick={() => {
                    setAskStillWatching(false);
                    setNextCancelled(true);
                  }} />
                  <Button label="Devam et" variant="primary" icon={<Icon icon={FastForward} />} onClick={() => goToNext(false)} />
                </HStack>
              </VStack>
            </Card>
          ) : inCredits && !holdEpisode && nextEpisode ? (
            <Card padding={0} width="min(20rem, calc(100vw - var(--spacing-8)))">
              {nextEpisodeStill && !nextStillFailed && (
                <AspectRatio ratio={16 / 9} fit="cover">
                  <img
                    src={nextEpisodeStill}
                    alt={nextEpisodeName || `Sıradaki bölüm ${nextEpisode.season}x${String(nextEpisode.episode).padStart(2, '0')}`}
                    loading="lazy"
                    decoding="async"
                    onError={() => setNextStillFailed(true)}
                  />
                </AspectRatio>
              )}
              <VStack gap={2} padding={3}>
                <VStack gap={0.5}>
                  <Text type="supporting" color="secondary" maxLines={1}>
                    {`Sıradaki: ${nextEpisode.season}x${String(nextEpisode.episode).padStart(2, '0')}${countdown !== null ? ` · ${countdown} sn` : ''}`}
                  </Text>
                  {nextEpisodeName && (
                    <Text weight="semibold" maxLines={2}>
                      {nextEpisodeName}
                    </Text>
                  )}
                </VStack>
                <HStack gap={2}>
                  {countdown !== null && (
                    <Button
                      label="İptal"
                      variant="secondary"
                      size="sm"
                      onClick={() => {
                        setCountdown(null);
                        setNextCancelled(true);
                      }}
                    />
                  )}
                  <Button
                    label="Şimdi oynat"
                    variant="primary"
                    size="sm"
                    icon={<Icon icon={FastForward} />}
                    onClick={() => goToNext(false)}
                  />
                </HStack>
              </VStack>
            </Card>
          ) : inIntro && activeIntro ? (
            <Button
              label="Girişi atla"
              variant="secondary"
              icon={<Icon icon={FastForward} />}
              onClick={() => {
                playerRef.current?.seekTo(activeIntro.end);
                setInIntro(false);
              }}
            />
          ) : undefined
        }
      />
    </PlayerStage>
  );

  return (
    <>
    <Dialog ref={entry.ref} isOpen variant="fullscreen" padding={0} onOpenChange={open => !open && void close()}>
      {/* Üst başlık dikdörtgeni kaldırıldı: video ekranı kenardan kenara kaplar; tüm eylemler oynatıcı ayarlarında. */}
      <VStack height="100%">
        {(cast.active || cast.error) && <CastBar />}
        {stage}
      </VStack>
    </Dialog>
    {isCastOpen && (
      <CastDialog
        request={{
          url: variant.streamUrl,
          title,
          poster: series?.poster ?? historyItem?.poster ?? '',
          isHls: looksLikeHls(variant),
          isLive,
          startAt: isLive ? 0 : playerRef.current?.getCurrentTime() ?? 0,
        }}
        onStarted={() => playerRef.current?.pause()}
        onClose={() => setIsCastOpen(false)}
      />
    )}
    {isDownloadChoiceOpen && (
      <DownloadChoiceDialog
        title={episode ? `${series?.title ?? title} — ${episodeTitle(episode)}` : title}
        streamUrl={variant.streamUrl}
        referer={variant.referer || undefined}
        durationSec={playerRef.current?.getDuration() || undefined}
        sidecarSubtitles={subtitlesFor(variant, currentStream)}
        onConfirm={choice => void startOfflineDownload(choice)}
        onClose={() => setIsDownloadChoiceOpen(false)}
      />
    )}
    </>
  );
}
