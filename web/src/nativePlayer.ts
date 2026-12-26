import {api, episodeTitle, looksLikeHls, playableSources, subtitlesFor} from './api';
import type {EpisodeItem, MediaItem, StreamResult} from './api';
import {recordProgress, resumePosition} from './history';
import {maxVideoHeight} from './quality';
import {addWatchTime} from './stats';
import {setBackgroundPaused} from './background';
import {nativePlayerSettings} from './nativePlayerSettings';
import {getSettings} from './settings';
import {sourceDisplayName} from './sourceLabel';
import {getSleepTimer, setSleepTimer} from './sleep';
import {introFor} from './intro';
import {episodePrefetchKey} from './streamPrefetch';

/** Yerel oynatıcı açıkken izleme geçmişi en çok bu aralıkla yazılır. */
const HISTORY_EVERY_MS = 30_000;
/** Bu kadar süre ilerleme bildirimi gelmezse oynatıcı kapanmış sayılır. */
const PLAYER_GONE_MS = 9_000;

/** Bekleyen ilerlemeyi yazar ve arka plan işlerini serbest bırakır (oynatıcı kapanınca). */
let releaseNative: (() => void) | null = null;
if (typeof document !== 'undefined') {
  // Oynatıcı kapanıp sayfa yeniden göründüğünde beklemeden yaz.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') releaseNative?.();
  });
}

/** Native side of the Android build (MainActivity.PlayerBridge → PlayerActivity). */
interface PlayerBridge {
  play(payload: string): boolean;
}

function bridge(): PlayerBridge | null {
  return (window as unknown as {OzgurceizlePlayer?: PlayerBridge}).OzgurceizlePlayer ?? null;
}

/** True on Android phones and TVs, where playback uses ExoPlayer instead of the web player. */
export function hasNativePlayer(): boolean {
  return bridge() !== null;
}

/**
 * Opens the native player with every source of the title, starting at the
 * chosen one; the native side falls back to the next source on its own.
 */
/** The series' episodes in season/episode order. */
function sortedEpisodes(item: MediaItem): EpisodeItem[] {
  return [...item.episodes].sort((a, b) => a.season - b.season || a.episode - b.episode);
}

/** The episode after `episode` in season/episode order, if any. */
function episodeAfter(item: MediaItem, episode: EpisodeItem): EpisodeItem | null {
  const sorted = sortedEpisodes(item);
  const at = sorted.findIndex(e => e.url === episode.url);
  return at >= 0 ? (sorted[at + 1] ?? null) : null;
}

/** Süresi dolan link yenilemesi; aynı içerikte en fazla bu kadar. */
const MAX_REFRESHES = 3;

/**
 * Next-episode prefetch: the native player asks for it at 90 % watched
 * (`__ozNativePrefetchNext`), so "next episode" opens without waiting for the
 * stream lookup. Keyed by show and episode; a resolved stream is reused for 10 minutes
 * (signed links live about an hour), a failed lookup is dropped at once.
 */
const PREFETCH_TTL_MS = 10 * 60_000;
const prefetched = new Map<string, {at: number; stream: Promise<StreamResult | null>}>();

function prefetchEpisode(show: MediaItem, episode: EpisodeItem): Promise<StreamResult | null> {
  const now = Date.now();
  for (const [key, entry] of prefetched) if (now - entry.at > PREFETCH_TTL_MS) prefetched.delete(key);
  const key = episodePrefetchKey(show, episode);
  const cached = prefetched.get(key);
  if (cached) return cached.stream;
  const stream = api.episodeStream(show, episode).then(
    result => {
      if (!result || playableSources(result).length === 0) {
        prefetched.delete(key);
        return null;
      }
      return result;
    },
    () => {
      prefetched.delete(key);
      return null;
    },
  );
  prefetched.set(key, {at: now, stream});
  return stream;
}

/** A prefetched stream for `episode`, used once; a fresh lookup when there is none. */
async function streamForEpisode(show: MediaItem, episode: EpisodeItem): Promise<StreamResult | null> {
  const key = episodePrefetchKey(show, episode);
  const cached = prefetched.get(key);
  if (cached && Date.now() - cached.at <= PREFETCH_TTL_MS) {
    prefetched.delete(key);
    const stream = await cached.stream;
    if (stream) return stream;
  }
  return api.episodeStream(show, episode);
}

/** Sleep timer handed to the native player: minutes left, or "stop at the end". */
function sleepForNative(): {sleepMinutes: number | null; sleepAtEnd: boolean} {
  const timer = getSleepTimer();
  if (timer.mode === 'end') return {sleepMinutes: null, sleepAtEnd: true};
  if (timer.mode !== 'time') return {sleepMinutes: null, sleepAtEnd: false};
  const left = (timer.until - Date.now()) / 60_000;
  if (left <= 0) {
    // Ran out while no player was open: nothing left to stop.
    setSleepTimer({mode: 'off'});
    return {sleepMinutes: null, sleepAtEnd: false};
  }
  return {sleepMinutes: Math.round(left * 100) / 100, sleepAtEnd: false};
}

// The native player's sleep menu (and its expiry) keeps the app-wide timer in step,
// so the next episode or the web player continue with the same setting.
if (typeof window !== 'undefined') {
  (window as unknown as {__ozNativeSleep?: (mode: string, minutes: number) => void}).__ozNativeSleep = (mode, minutes) => {
    if (mode === 'time' && minutes > 0) {
      setSleepTimer({mode: 'time', minutes: Math.round(minutes), until: Date.now() + minutes * 60_000});
    } else if (mode === 'end') {
      setSleepTimer({mode: 'end'});
    } else {
      setSleepTimer({mode: 'off'});
    }
  };
}

export function playNatively(
  title: string,
  stream: StreamResult,
  startIndex = 0,
  startAt = 0,
  history?: {item: MediaItem | null; episode: EpisodeItem | null},
  refreshes = 0,
): boolean {
  const native = bridge();
  if (!native) return false;
  const refreshTarget = history?.item ? {item: history.item, episode: history.episode} : null;
  const canRefresh = Boolean(refreshTarget) && refreshes < MAX_REFRESHES;
  // Tüm kaynaklar uzun izlemeden sonra düşerse (imzalı link ~1 saatte dolar)
  // native oynatıcı kapanır ve buradan taze link istenir; aynı saniyeden devam.
  (window as unknown as {__ozNativeRefresh?: (position: number, sourceIndex: number) => void}).__ozNativeRefresh =
    canRefresh && refreshTarget
      ? (position, sourceIndex) => {
          void (async () => {
            try {
              const fresh = refreshTarget.episode
                ? await api.episodeStream(refreshTarget.item, refreshTarget.episode, true)
                : await api.movieStream(refreshTarget.item, true);
              if (!fresh || playableSources(fresh).length === 0) return;
              const oldLabel = playableSources(stream)[sourceIndex]?.label;
              const same = playableSources(fresh).findIndex(v => v.label === oldLabel);
              playNatively(title, fresh, same >= 0 ? same : 0, position, history, refreshes + 1);
            } catch {
              /* yenilenemedi: kullanıcı listeden tekrar açabilir */
            }
          })();
        }
      : undefined;
  // Next episode: the native player shows a button (and starts it on its own
  // when an episode ends); this resolves its stream and reopens the player.
  const next = history?.item && history.episode ? episodeAfter(history.item, history.episode) : null;
  const show = history?.item ?? null;
  (window as unknown as {__ozNativeNext?: () => void}).__ozNativeNext =
    next && show
      ? () => {
          void (async () => {
            try {
              const nextStream = await streamForEpisode(show, next);
              if (!nextStream || playableSources(nextStream).length === 0) return;
              playNatively(`${show.title} • ${episodeTitle(next)}`, nextStream, 0, resumePosition(show, next), {
                item: show,
                episode: next,
              });
            } catch {
              /* açılamadı: kullanıcı dizi penceresinden seçebilir */
            }
          })();
        }
      : undefined;
  // Asked by the native player at 90 % watched: resolve the next episode's stream now.
  (window as unknown as {__ozNativePrefetchNext?: () => void}).__ozNativePrefetchNext =
    next && show
      ? () => {
          void prefetchEpisode(show, next);
        }
      : undefined;
  // Episode list: the native player shows it on the remote's Down key and hands back the
  // picked position in `episodes`; it opens like the next episode does.
  const allEpisodes = show && history?.episode ? sortedEpisodes(show) : [];
  const episodeIndex = history?.episode ? allEpisodes.findIndex(e => e.url === history.episode?.url) : -1;
  (window as unknown as {__ozNativeEpisode?: (index: number) => void}).__ozNativeEpisode =
    show && allEpisodes.length > 1
      ? index => {
          const picked = allEpisodes[index];
          if (!picked) return;
          void (async () => {
            try {
              const pickedStream = await api.episodeStream(show, picked);
              if (!pickedStream || playableSources(pickedStream).length === 0) return;
              playNatively(`${show.title} • ${episodeTitle(picked)}`, pickedStream, 0, resumePosition(show, picked), {
                item: show,
                episode: picked,
              });
            } catch {
              /* açılamadı: kullanıcı dizi penceresinden seçebilir */
            }
          })();
        }
      : undefined;
  // The native player reports its position back (MainActivity.reportProgress);
  // it lands in the same watch history as the web player.
  const target = history?.item ? {item: history.item, episode: history.episode} : null;
  // Reports come every 5 s; the gap between two of them is time actually watched (a seek makes a jump that is skipped).
  let last = startAt;
  /*
   * Geçmişe her yazış bütün ana sayfayı (şeritler, kartlardaki ilerleme çubukları)
   * yeniden çizdirir ve geçmişin tamamını depoya yazar. Bildirimler 5 saniyede bir
   * geldiği için zayıf TV kutularında bu, video oynarken düzenli takılma demekti.
   * Son konum bellekte tutulur; yarım dakikada bir ve oynatıcı kapanınca yazılır.
   */
  let pending: {position: number; duration: number} | null = null;
  let savedAt = Date.now();
  let goneTimer: number | undefined;
  const flush = () => {
    if (pending && target) recordProgress(target.item, target.episode, pending.position, pending.duration);
    pending = null;
    savedAt = Date.now();
  };
  // Bu oturum kapandı mı: kapandıktan sonra gelen bildirim (oynatıcının kapanırken yolladığı
  // son konum, sayfa göründükten sonra da gelebilir) bekletilmez ve zamanlayıcı kurmaz.
  let isClosed = false;
  releaseNative?.();
  const release = () => {
    if (isClosed) return;
    isClosed = true;
    window.clearTimeout(goneTimer);
    flush();
    // Araya yeni bir oynatma girdiyse duraklatma ve kapanış onundur; dokunulmaz.
    if (releaseNative === release) {
      setBackgroundPaused(false);
      releaseNative = null;
    }
  };
  releaseNative = release;
  (window as unknown as {__ozNativeProgress?: (position: number, duration: number) => void}).__ozNativeProgress =
    target
      ? (position, duration) => {
          const delta = position - last;
          last = position;
          if (delta > 0 && delta <= 15) addWatchTime(delta, target.episode ? 'series' : 'movie', target.item.title);
          pending = {position, duration};
          if (isClosed) {
            // Kapanış konumu: hemen yazılır ki "kaldığın yerden devam et" eski konumu okumasın.
            flush();
            return;
          }
          if (Date.now() - savedAt >= HISTORY_EVERY_MS) flush();
          // Bildirimler kesilince (oynatıcı kapandı) son konum yazılır, taramalar sürer.
          setBackgroundPaused(true);
          window.clearTimeout(goneTimer);
          goneTimer = window.setTimeout(release, PLAYER_GONE_MS);
        }
      : undefined;
  const sources = playableSources(stream).map((s, i) => ({
    label: sourceDisplayName(s.label, i),
    url: s.streamUrl,
    isHls: looksLikeHls(s),
    subtitles: subtitlesFor(s, stream).map(t => ({
      url: t.file,
      label: t.label,
      language: t.language,
      default: t.default,
    })),
  }));
  if (sources.length === 0) return false;
  // "Girişi atla": only the series' saved manual mark is known before playback starts. The
  // web player's other sources (AniSkip lookup, audio fingerprint) need the stream itself.
  const intro = show && history?.episode ? introFor(show.url) : null;
  // Video oynarken arkadaki taramalar bekler. Süresi bilinmeyen içerikte ilerleme bildirimi
  // gelmez; o durumda sayfa yeniden görününce (ya da en geç bir dakika sonra) serbest kalır.
  setBackgroundPaused(true);
  goneTimer = window.setTimeout(release, 60_000);
  try {
    const started = native.play(JSON.stringify({
      title,
      startIndex,
      startAt,
      sources,
      maxHeight: maxVideoHeight(),
      // Gece modu: yüksek sesler kısılır, konuşmalar duyulur (Android'de DynamicsProcessing).
      night: getSettings().nightMode,
      // Masaüstü oynatıcısıyla ortak ayarlar: altyazı görünümü, hız, görüntü yerleşimi, ses.
      settings: nativePlayerSettings(history?.episode ? 'series' : history?.item ? 'movie' : 'other'),
      canRefresh,
      next: next ? episodeTitle(next) : null,
      // Optional (older native builds ignore it): the remote's episode list.
      episodes: allEpisodes.length > 1 ? allEpisodes.map(e => ({title: episodeTitle(e), season: e.season})) : [],
      episodeIndex,
      // Optional: sleep timer, intro mark (seconds). Older native builds ignore them.
      ...sleepForNative(),
      ...(intro ? {introStart: intro.start, introEnd: intro.end} : {}),
    }));
    if (!started) release();
    return started;
  } catch {
    release();
    return false;
  }
}
