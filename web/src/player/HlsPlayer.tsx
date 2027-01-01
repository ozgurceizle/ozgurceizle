import { DEFAULT_PICTURE, updateSettings, useSettings } from '../settings';
import {detectDeviceTier} from './deviceProfile';
import { VIDEO_FIT_OPTIONS, useVideoFitStyle } from './aspectFit';
import type { VideoFit } from './aspectFit';
import type { PictureSettings } from '../settings';
import {
  forwardRef, memo, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState,
} from 'react';
import type { CSSProperties } from 'react';
import type Hls from 'hls.js';
import { IconButton } from '@astryxdesign/core/IconButton';
import { Button } from '@astryxdesign/core/Button';
import { PlaybackStats } from './PlaybackStats';
import { LiveEdge } from './LiveEdge';
import { usePlaybackWakeLock } from './usePlaybackWakeLock';
import { watchTime } from './watchTime';
import { Slider } from '@astryxdesign/core/Slider';
import { useToast } from '@astryxdesign/core/Toast';
import {
  ArrowLeft, ArrowsIn, ArrowsOut, Broadcast, Camera, ClosedCaptioning, GearSix, Pause, PictureInPicture,
  Play, Playlist, SkipBack, SkipForward, SlidersHorizontal, SpeakerHigh, SpeakerLow, SpeakerSlash, X,
} from '@phosphor-icons/react';
import type { AudioTrackInfo, Episode, HlsPlayerProps, PlayerHandle, SubtitleTrack } from './player.types.ts';
import PlayerTimeline from './PlayerTimeline.tsx';
import type { TimelineMark } from './PlayerTimeline.tsx';
import { recentScene } from './sceneLoop.ts';
import type { ThumbnailSource } from './thumbnails.ts';
import PlayerSettings from './PlayerSettings.tsx';
import type { SettingsSection } from './PlayerSettings.tsx';
import AudioSubtitlePanel from './AudioSubtitlePanel.tsx';
import { delayLabel } from './subtitleSync';
import { AudioGraph, needsGraph } from './audioGraph.ts';
import type { AudioEffects } from './audioGraph.ts';
import { WebGlUpscaler, isWebGlUpscalerSupported } from './upscaler.ts';
import { ErrorOverlay, GestureFeedbackView, LoadingOverlay } from './PlayerOverlays.tsx';
import { useAutoHide } from './useAutoHide.ts';
import { usePlayerGestures } from './usePlayerGestures.ts';
import {
  ARROW_SEEK_STEP, PLAYBACK_RATES, SEEK_STEP, TIME_REPORT_INTERVAL, bufferProfile, bufferedUntil, gapTarget, clamp, cueAt, finiteOr, formatTime, networkRetryLimit, receivedBytes, watchFileStall, watchMediaError,
  isTypingTarget, languageLabel, needsVideoElementFullscreen, parseWebVTT, rateLabel, readStorage, writeStorage,
} from './playerUtils.ts';
import type { SubtitleCue } from './playerUtils.ts';
import { savePlaybackRate, savedPlaybackRate } from './playbackRate.ts';
import type { RateScope } from './playbackRate.ts';
import {
  DEFAULT_SUBTITLE_STYLE, SUBTITLE_BACKGROUNDS, SUBTITLE_COLORS, SUBTITLE_POSITIONS, SUBTITLE_SIZES, SUBTITLE_STYLE_KEY,
  savedSubtitleStyle, withCurrent,
} from './subtitleStyle.ts';
import type { SubtitleStyle } from './subtitleStyle.ts';
import { SeekBackward10Icon, SeekForward10Icon } from './SeekIcons.tsx';
import { isIos } from '../ios.ts';
import { isAndroid } from '../tv.ts';
import styles from './player.module.css';

/* ---------------------------------------------------------------- ayarlar */

const TIP_KEY = 'ozgurceizle.playerTip.v1';
/** Kare kare ilerleme adımı: kare hızı bilinmediği için sinema standardı 24 fps. */
const FRAME_STEP = 1 / 24;
/** Art arda sarmalar bu süre içinde gelirse toplam gösterilir (ms). */
const SEEK_CHAIN_MS = 1000;
/** Duraklatıldıktan bu kadar sonra bilgi ekranı çıkar (ms). */
const PAUSE_INFO_DELAY = 5000;
const BOOST_STEP = 0.25;
/** Ses yükseltici oturum boyunca (bölüm, kaynak değişse de) korunur; kaydedilmez. */
let sessionBoost = 1;

const pictureFilter = (picture: PictureSettings): string | undefined => {
  const tone = picture.brightness === 100 && picture.contrast === 100 && picture.saturation === 100
    ? ''
    : `brightness(${picture.brightness}%) contrast(${picture.contrast}%) saturate(${picture.saturation}%)`;
  /* Keskinleştirme: sayfadaki SVG süzgeci (bkz. SharpenFilters). */
  const sharpen = picture.sharpness ? `url(#${SHARPEN_ID}-${picture.sharpness})` : '';
  return [sharpen, tone].filter(Boolean).join(' ') || undefined;
};

const SHARPEN_ID = 'oz-sharpen';
/** Keskinleştirme çekirdeğinin kenar ağırlığı (hafif, güçlü); merkez 1 + 4a. */
const SHARPEN_AMOUNTS = [0.3, 0.7];

/**
 * Düşük çözünürlüklü kaynaklar için keskinleştirme süzgeçleri (3×3 evrişim).
 * Bir kez çizilir, `<video>` üstünde CSS `filter: url(#…)` ile kullanılır.
 */
const SharpenFilters = memo(function SharpenFilters() {
  return (
    <svg width="0" height="0" aria-hidden="true" focusable="false" style={{ position: 'absolute' }}>
      <defs>
        {SHARPEN_AMOUNTS.map((a, index) => (
          <filter key={a} id={`${SHARPEN_ID}-${index + 1}`} colorInterpolationFilters="sRGB">
            <feConvolveMatrix order="3" preserveAlpha="true" kernelMatrix={`0 ${-a} 0 ${-a} ${1 + 4 * a} ${-a} 0 ${-a} 0`} />
          </filter>
        ))}
      </defs>
    </svg>
  );
});

/** "Karanlık sahne": gölgeleri açar, kontrastı biraz korur. */
const DARK_SCENE: PictureSettings = { brightness: 135, contrast: 110, saturation: 105, sharpness: 0 };

const percentLabel = (value: number) => `%${Math.round(value)}`;

/** Bilgi ekranı için kısa açıklama: ilk birkaç cümle. */
function shortDescription(text: string | undefined): string {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (clean.length <= 260) return clean;
  const cut = clean.slice(0, 260);
  const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '));
  return end > 80 ? cut.slice(0, end + 1) : `${cut.slice(0, cut.lastIndexOf(' '))}…`;
}

/** Tema değişkenini (`var(--x)`) tuvalde kullanılabilecek gerçek renge çevirir. */
function resolveColor(element: Element | null, css: string | undefined, fallback: string): string {
  const name = /var\((--[^),]+)/.exec(css || '')?.[1];
  if (!element || !name) return fallback;
  return getComputedStyle(element).getPropertyValue(name).trim() || fallback;
}

type Status = 'loading' | 'ready' | 'buffering' | 'error';

interface NativeAudioTrack { enabled: boolean; label: string; language: string }
type WebkitVideo = HTMLVideoElement & {
  audioTracks?: EventTarget & ArrayLike<NativeAudioTrack>;
  webkitPresentationMode?: string;
  webkitShowPlaybackTargetPicker?: () => void;
  remote?: { prompt?: () => Promise<void> };
};

/** iOS'ta ses düzeyini yalnız cihazın tuşları değiştirir; Web Audio da yerel HLS'in sesini alamaz, video susar. */
const CAN_SHAPE_AUDIO = !isIos;
const AUDIO_SECTIONS = ['boost', 'night', 'audio-delay', 'mono', 'balance'];
const NATIVE_HLS = 'application/vnd.apple.mpegurl';
const nativeAudioTracks = (video: HTMLVideoElement | null) => Array.from((video as WebkitVideo | null)?.audioTracks ?? []);
/** `http://` sayfasında pano yoktur. */
const canCopyImage = () => Boolean(navigator.clipboard?.write) && typeof ClipboardItem === 'function';

/* ------------------------------------------------------ alt bileşenler */

/** Takılma bekçisinin bakma aralığı. */
const STALL_TICK_MS = 2_000;
/* Bazı Android WebView'ler `online` olayını hiç yollamıyor: çevrimdışı beklerken
   bu aralıkla kendimiz yoklayıp yüklemeyi yeniden deneriz. */
const OFFLINE_POLL_MS = 8_000;
/* Çevrimdışı bekleme en fazla bu kadar sürer; sonra olağan deneme/hata yoluna dönülür. */
const OFFLINE_MAX_WAIT_MS = 120_000;

interface ClockState { time: number; duration: number; buffered: number }

/**
 * Videonun saatini yalnızca bu alt bileşenler dinler; ana oynatıcı her
 * `timeupdate`'te yeniden çizilmez.
 */
function useVideoClock(video: HTMLVideoElement | null, timeline = true): ClockState {
  const [clock, setClock] = useState<ClockState>({ time: 0, duration: 0, buffered: 0 });
  useEffect(() => {
    if (!video) return undefined;
    const read = () => {
      const buffered = timeline ? bufferedUntil(video.buffered, video.currentTime || 0) : 0;
      const next = { time: timeline ? video.currentTime || 0 : Math.floor(video.currentTime || 0), duration: finiteOr(video.duration), buffered };
      setClock((prev) => (
        Math.abs(prev.time - next.time) < 0.2 && prev.duration === next.duration && Math.abs(prev.buffered - next.buffered) < 0.5
          ? prev : next
      ));
    };
    const events = ['timeupdate', 'durationchange', 'seeking', 'seeked', 'loadedmetadata', 'emptied'];
    if (timeline) events.push('progress');
    events.forEach((name) => video.addEventListener(name, read));
    read();
    return () => events.forEach((name) => video.removeEventListener(name, read));
  }, [video, timeline]);
  return clock;
}

const Transport = memo(function Transport({
  video, cinemaMode, onSeek, onScrub, marks, thumbnailSource,
}: {
  video: HTMLVideoElement | null; cinemaMode: boolean; onSeek: (time: number) => void; onScrub: (time: number | null) => void;
  marks?: TimelineMark[]; thumbnailSource?: ThumbnailSource | null;
}) {
  const clock = useVideoClock(video);
  if (cinemaMode) return null;
  return (
    <PlayerTimeline
      currentTime={clock.time} duration={clock.duration} buffered={clock.buffered}
      onSeek={onSeek} onScrub={onScrub} marks={marks} thumbnailSource={thumbnailSource}
    />
  );
});

const TimeText = memo(function TimeText({ video }: { video: HTMLVideoElement | null }) {
  const { time, duration } = useVideoClock(video, false);
  const [estimate, setEstimate] = useState(false);
  const [, refresh] = useState(0);
  useEffect(() => {
    if (!estimate || !video) return;
    const update = () => refresh(n => n + 1);
    video.addEventListener('ratechange', update);
    // Duraklatırken ve arabelleği beklerken video saati ilerlemez.
    const timer = window.setInterval(update, 30_000);
    return () => {
      video.removeEventListener('ratechange', update);
      window.clearInterval(timer);
    };
  }, [estimate, video]);
  const active = estimate && duration > 0;
  const eta = active ? watchTime(duration, time, video?.playbackRate ?? 1, Date.now()) : null;
  const label = eta ? `−${formatTime(eta.remaining)} → ${eta.finish}` : `${formatTime(time)} / ${formatTime(Math.round(duration))}`;
  const action = active ? 'Geçen süreyi göster' : 'Kalan süreyi ve tahmini bitiş saatini göster';
  return (
    <Button
      className={styles.time}
      variant="ghost"
      size="sm"
      label={label}
      tooltip={action}
      aria-label={eta ? `Kalan ${formatTime(eta.remaining)}, tahmini bitiş ${eta.finish}. ${action}` : `${label}. ${action}`}
      aria-pressed={active}
      isDisabled={duration <= 0}
      onClick={() => setEstimate(value => !value)}
    />
  );
});

const Subtitles = memo(function Subtitles({
  video, cues, style, delay = 0,
}: { video: HTMLVideoElement | null; cues: SubtitleCue[]; style: SubtitleStyle; delay?: number }) {
  const [text, setText] = useState('');
  useEffect(() => {
    if (!video || !cues.length) { setText(''); return undefined; }
    /* Özgürce İzle: gecikme > 0 altyazıyı geciktirir, < 0 öne alır. */
    const update = () => setText(cueAt(cues, (video.currentTime || 0) - delay));
    update();
    video.addEventListener('timeupdate', update);
    video.addEventListener('seeked', update);
    return () => { video.removeEventListener('timeupdate', update); video.removeEventListener('seeked', update); };
  }, [cues, video, delay]);
  if (!text) return null;
  const css = {
    '--sub-position': `${style.position}%`,
    '--sub-scale': String(style.size / 100),
    '--sub-bg': `${style.background}%`,
    '--sub-color': SUBTITLE_COLORS[style.color]?.css,
    '--sub-weight': style.bold ? 800 : 500,
  } as CSSProperties;
  return <div className={styles.subtitles} style={css} aria-live="off"><span>{text}</span></div>;
});

/* ------------------------------------------------------------ oynatıcı */

/**
 * HLS (hls.js, tembel yüklenir) ve doğrudan dosya (MP4/WebM) oynatıcısı.
 * Kendi kontrollerini çizer; oda senkronu `onStateChange`/`onSeek`/ref
 * metotlarıyla akar.
 */
const HlsPlayer = forwardRef<PlayerHandle, HlsPlayerProps>(({
  media,
  contentInfo,
  overlay,
  analyseAudio = false,
  onFindSubtitle,
  currentSourceUrl,
  onEpisodeSelect,
  loadingEpisode,
  onStateChange,
  onTimeUpdate,
  onReady,
  onSeek,
  onEnded,
  onFullscreenToggle,
  onNativeFullscreenChange,
  fullscreenActive = false,
  cinemaMode = false,
  isLive = false,
  extraSections,
  onPlaybackError,
  onRetry,
  onLoopActiveChange,
  startAt = 0,
  startAtFraction = 0,
  marks,
  onEpisodesOpen,
  panelLabel = 'Bölümler',
  sidePanel,
  centerOverlay,
  onBack,
}, ref) => {
  const canSeek = !cinemaMode && !isLive;
  /* Önizleme karesi: canlı yayında, dokunmatikte ve az bellekli cihazda kapalı. */
  const thumbnailSource = useMemo<ThumbnailSource | null>(() => {
    const lowMemory = ((navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 8) <= 2;
    if (!canSeek || isAndroid || isIos || lowMemory || !media.playbackUrl) return null;
    return { url: media.playbackUrl, isFile: media.format === 'file' };
  }, [canSeek, media.format, media.playbackUrl]);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [video, setVideo] = useState<HTMLVideoElement | null>(null);
  const attachVideo = useCallback((element: HTMLVideoElement | null) => { videoRef.current = element; setVideo(element); }, []);

  /* Ses zinciri (audioGraph.ts): ses dengeleme, gece modu, gecikme, mono/denge,
     yükseltici ve giriş jeneriği analizi. Bir video öğesi Web Audio'ya bir kez
     bağlanabildiği için zincir ilk gerektiğinde kurulur, sonra yalnızca ayarlanır. */
  const settings = useSettings();
  const showToast = useToast();
  const [boost, setBoostState] = useState(sessionBoost);
  /* Ses senkronu (-500..+500 ms): pozitif değer WebAudio DelayNode kullanır;
     negatif değer Bluetooth gibi durumlarda mikro sarma (nudge) uygular. */
  const [audioSyncMs, setAudioSyncMs] = useState<number>(() => settings.audioDelayMs);
  useEffect(() => {
    if (settings.audioDelayMs > 0) setAudioSyncMs(settings.audioDelayMs);
  }, [settings.audioDelayMs]);
  const audioEffects = useMemo<AudioEffects>(() => ({
    normalize: settings.normalizeVolume,
    night: settings.nightMode,
    delay: Math.max(0, audioSyncMs) / 1000,
    mono: settings.monoAudio,
    balance: settings.audioBalance,
    boost,
  }), [audioSyncMs, boost, settings.audioBalance, settings.monoAudio, settings.nightMode, settings.normalizeVolume]);

  /* WebGL RCAS keskinleştirme (FSR esinli): varsayılan kapalı, WebGL yoksa devre dışı. */
  const webglSupported = useMemo(() => isWebGlUpscalerSupported(), []);
  const [fsrEnabled, setFsrEnabled] = useState(false);
  const [upscalerCanvas, setUpscalerCanvas] = useState<HTMLCanvasElement | null>(null);
  useEffect(() => {
    if (!fsrEnabled || !webglSupported || !video || !upscalerCanvas) return undefined;
    const upscaler = new WebGlUpscaler(video, upscalerCanvas, {
      sharpness: 0.55,
      onUnavailable: (reason) => {
        setFsrEnabled(false);
        showToast({ body: reason || 'WebGL keskinleştirme kullanılamıyor', uniqueID: 'player-fsr' });
      },
    });
    return () => { upscaler.destroy(); };
  }, [fsrEnabled, showToast, upscalerCanvas, video, webglSupported]);
  const audioGraph = useRef<AudioGraph | null>(null);
  useEffect(() => {
    if (!video || !CAN_SHAPE_AUDIO) return;
    try {
      if (audioGraph.current?.video !== video) {
        if (!analyseAudio && !needsGraph(audioEffects)) return;
        audioGraph.current = new AudioGraph(video);
      }
      audioGraph.current.apply(audioEffects);
      audioGraph.current.resume();
    } catch {
      /* Web Audio yok ya da öğe başka bir bağlamda */
    }
  }, [video, audioEffects, analyseAudio]);
  /* Öğe sayfadan kalkınca bağlamı kapat (tarayıcı açık bağlam sayısını sınırlar).
     StrictMode'un deneme amaçlı söküp takmasında öğe yerinde kaldığı için kapanmaz. */
  useEffect(() => () => {
    const graph = audioGraph.current;
    if (graph) window.setTimeout(() => { if (!graph.video.isConnected) graph.close(); }, 0);
  }, []);
  const setBoost = useCallback((value: number) => {
    const next = clamp(Math.round(value / BOOST_STEP) * BOOST_STEP, 1, 3);
    sessionBoost = next;
    setBoostState(next);
    return next;
  }, []);
  const hlsRef = useRef<Hls | null>(null);
  /* Dosya modunda hatayı kendi dinleyicisi bildirir; genel dinleyici ikinci kez bildirmesin. */
  const fileModeRef = useRef(false);
  const recoveryTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const recoveryRef = useRef({ network: 0, media: 0 });
  const lastSubtitleRef = useRef(0);
  const statusRef = useRef<Status>('loading');
  const callbacksRef = useRef({ onStateChange, onTimeUpdate, onReady, onSeek, onEnded, onNativeFullscreenChange, onFullscreenToggle, onPlaybackError, onRetry });
  callbacksRef.current = { onStateChange, onTimeUpdate, onReady, onSeek, onEnded, onNativeFullscreenChange, onFullscreenToggle, onPlaybackError, onRetry };
  const startAtRef = useRef(startAt);
  startAtRef.current = startAt;
  const startFractionRef = useRef(startAtFraction);
  startFractionRef.current = startAtFraction;

  const [status, setStatusState] = useState<Status>('loading');
  const setStatus = useCallback((next: Status) => { statusRef.current = next; setStatusState(next); }, []);
  const [error, setError] = useState('');
  const [playing, setPlaying] = useState(false);
  const [started, setStarted] = useState(false);
  // 21:9 ekranlar: siyah bantlı filmleri ekranı dolduracak kadar yakınlaştır (aspectFit.ts).
  const fitStyle = useVideoFitStyle(video, settings.videoFit);
  const [volume, setVolumeState] = useState(80);
  const [muted, setMuted] = useState(false);
  const [qualityLevels, setQualityLevels] = useState<Array<{ index: number; label: string }>>([]);
  const [availableAudioTracks, setAvailableAudioTracks] = useState<AudioTrackInfo[]>([]);
  const [selectedQuality, setSelectedQuality] = useState(-1);
  const [selectedAudio, setSelectedAudio] = useState(0);
  const [selectedSubtitle, setSelectedSubtitle] = useState(-1);
  const selectedSubtitleRef = useRef(selectedSubtitle);
  selectedSubtitleRef.current = selectedSubtitle;
  const [cues, setCues] = useState<SubtitleCue[]>([]);
  const [subtitleStyle, setSubtitleStyle] = useState<SubtitleStyle>(DEFAULT_SUBTITLE_STYLE);
  /* Altyazı sesle kaymışsa düzeltmek için (saniye); her yayın için ayrı, kaydedilmez. */
  const [subtitleDelay, setSubtitleDelay] = useState(0);
  const [playbackRate, setPlaybackRateState] = useState(1);
  const [boosting, setBoosting] = useState(false);
  const [showStats, setShowStats] = useState(false);
  const getSyncPosition = useCallback(() => hlsRef.current?.liveSyncPosition ?? null, []);
  usePlaybackWakeLock(isAndroid ? null : video);
  const [menuOpen, setMenuOpen] = useState(false);
  const [scrubbing, setScrubbing] = useState(false);
  const handleScrub = useCallback((time: number | null) => setScrubbing(time != null), []);
  const [pipActive, setPipActive] = useState(false);
  const [pipSupported, setPipSupported] = useState(false);
  const [remotePlaybackSupported, setRemotePlaybackSupported] = useState(false);
  const [retryNonce, setRetryNonce] = useState(0);
  const retryPosition = useRef<{url: string; time: number} | null>(null);
  /* Ortada kısa süre görünen bilgi: "+30 sn", "Ses %150", "A noktası: 12:03"… */
  const [pill, setPill] = useState<{ text: string; key: number } | null>(null);
  const pillTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const flashPill = useCallback((text: string, ms = 1100) => {
    clearTimeout(pillTimer.current);
    setPill({ text, key: Date.now() });
    pillTimer.current = setTimeout(() => setPill(null), ms);
  }, []);
  useEffect(() => () => clearTimeout(pillTimer.current), []);
  /* A-B tekrar: iki nokta da konunca B'ye gelince A'ya döner. */
  const [loop, setLoop] = useState<{ a: number | null; b: number | null }>({ a: null, b: null });
  useEffect(() => {
    setLoop(previous => previous.a == null ? previous : { a: null, b: null });
  }, [media.playbackUrl]);
  const loopRef = useRef(loop);
  loopRef.current = loop;
  const repeating = loop.a != null && loop.b != null;
  useEffect(() => {
    onLoopActiveChange?.(repeating);
    return () => { if (repeating) onLoopActiveChange?.(false); };
  }, [repeating, onLoopActiveChange]);
  const sceneMarks = useMemo<TimelineMark[] | undefined>(() => loop.a == null ? marks : [
    ...(marks ?? []),
    { kind: 'loop', start: loop.a, end: loop.b ?? undefined, label: loop.b == null ? 'A noktası' : 'Tekrar aralığı' },
  ], [marks, loop]);
  const [pauseInfo, setPauseInfo] = useState(false);
  const [tipVisible, setTipVisible] = useState(false);

  const rateScope: RateScope = contentInfo?.type ?? 'other';
  /* localStorage yalnızca istemcide okunur (SSR uyumsuzluğu olmasın). */
  useEffect(() => {
    setSubtitleStyle(savedSubtitleStyle());
    setPlaybackRateState(savedPlaybackRate(rateScope));
  }, [rateScope]);

  const chrome = useAutoHide(playing && started && !menuOpen && !scrubbing);
  const showChrome = chrome.show;

  /* ---------------------------------------------------- dizi bölümleri */

  const seriesEpisodes = useMemo<Episode[]>(() => (contentInfo?.type === 'series'
    ? [...(contentInfo.episodes || [])].sort((left, right) => (
      (Number(left.season) || 0) - (Number(right.season) || 0)
      || (Number(left.episode) || 0) - (Number(right.episode) || 0)
    ))
    : []), [contentInfo?.episodes, contentInfo?.type]);
  const activeSourceUrl = currentSourceUrl || media.sourceUrl || '';
  const currentEpisodeIndex = seriesEpisodes.findIndex((episode) => episode.url === activeSourceUrl);
  const previousEpisode = currentEpisodeIndex > 0 ? seriesEpisodes[currentEpisodeIndex - 1] : undefined;
  const nextEpisode = currentEpisodeIndex >= 0 ? seriesEpisodes[currentEpisodeIndex + 1] : undefined;

  const chooseEpisode = useCallback((episode: Episode | undefined) => {
    if (!episode || !onEpisodeSelect || loadingEpisode) return;
    onEpisodeSelect(episode);
  }, [loadingEpisode, onEpisodeSelect]);

  /* -------------------------------------------------------- eylemler */

  const play = useCallback(() => { videoRef.current?.play().catch(() => {}); }, []);
  const pause = useCallback(() => { videoRef.current?.pause(); }, []);

  // Keep the origin of a burst of key presses, not its last intermediate stop.
  const [returnTime, setReturnTime] = useState<number | null>(null);
  const lastJump = useRef(-Infinity);
  const undoTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => {
    setReturnTime(null);
    lastJump.current = -Infinity;
    return () => clearTimeout(undoTimer.current);
  }, [media.playbackUrl]);

  const commitSeek = useCallback((seconds: number, remember = true) => {
    const element = videoRef.current;
    if (!element || !canSeek || !Number.isFinite(seconds)) return;
    const total = Number.isFinite(element.duration) ? element.duration : Number.MAX_SAFE_INTEGER;
    const next = clamp(Number(seconds) || 0, 0, total);
    const origin = element.currentTime;
    if (remember && Number.isFinite(element.duration) && Number.isFinite(origin) && Math.abs(next - origin) >= 5) {
      const now = performance.now();
      if (now - lastJump.current > SEEK_CHAIN_MS) setReturnTime(origin);
      lastJump.current = now;
      clearTimeout(undoTimer.current);
      undoTimer.current = setTimeout(() => setReturnTime(null), 6500);
    }
    if (loop.a != null && loop.b != null && (next < loop.a || next >= loop.b)) setLoop({ a: null, b: null });
    element.currentTime = next;
    callbacksRef.current.onSeek?.(next);
    showChrome();
  }, [showChrome, canSeek, loop]);

  const undoSeek = useCallback(() => {
    if (returnTime == null) return;
    clearTimeout(undoTimer.current);
    lastJump.current = -Infinity;
    setReturnTime(null);
    commitSeek(returnTime, false);
    flashPill('Geri dönüldü · ' + formatTime(returnTime));
  }, [commitSeek, returnTime, flashPill]);

  const changePlaybackRate = useCallback((value: number) => {
    const rate = (PLAYBACK_RATES as readonly number[]).includes(value) ? value : 1;
    if (videoRef.current) {
      videoRef.current.playbackRate = rate;
      videoRef.current.preservesPitch = true;
    }
    setPlaybackRateState(rate);
    savePlaybackRate(rateScope, rate);
  }, [rateScope]);

  /* Art arda sarmalar birikir: "+30 sn". */
  const seekChain = useRef({ total: 0, at: 0 });
  const seekBy = useCallback((delta: number) => {
    const now = performance.now();
    const chain = seekChain.current;
    chain.total = now - chain.at < SEEK_CHAIN_MS && Math.sign(chain.total) === Math.sign(delta) ? chain.total + delta : delta;
    chain.at = now;
    flashPill(`${chain.total > 0 ? '+' : '−'}${Math.abs(chain.total)} sn`, SEEK_CHAIN_MS);
    commitSeek((videoRef.current?.currentTime || 0) + delta);
  }, [commitSeek, flashPill]);

  useEffect(() => {
    if (!video) return;
    const remote = (event: Event) => {
      event.preventDefault();
      const seconds = (event as CustomEvent<number>).detail;
      if (canSeek && Number.isFinite(seconds)) seekBy(seconds);
    };
    video.addEventListener('ozgurceizle:seek-by', remote);
    return () => video.removeEventListener('ozgurceizle:seek-by', remote);
  }, [video, canSeek, seekBy]);

  /* Kare kare: oynuyorsa önce durdurur. */
  const stepFrame = useCallback((direction: 1 | -1) => {
    const element = videoRef.current;
    if (!element) return;
    if (!element.paused) element.pause();
    commitSeek((element.currentTime || 0) + direction * FRAME_STEP);
    flashPill(direction > 0 ? '1 kare ileri' : '1 kare geri', 700);
  }, [commitSeek, flashPill]);

  const setLoopPoint = useCallback((point: string) => {
    const now = videoRef.current?.currentTime || 0;
    if (point === 'last10' || point === 'last30') {
      const range = recentScene(now, point === 'last10' ? 10 : 30);
      if (!range || !videoRef.current) {
        flashPill('Tekrar için önce birkaç saniye izle');
        return;
      }
      setLoop(range);
      videoRef.current.currentTime = range.a;
      setPill(null);
      return;
    }
    if (point === 'clear') {
      setLoop({ a: null, b: null });
      flashPill('A-B tekrar kapalı');
      return;
    }
    if (point === 'a') {
      setLoop({ a: now, b: loop.b != null && loop.b > now + 0.5 ? loop.b : null });
      flashPill(`A noktası: ${formatTime(now)}`);
      return;
    }
    if (loop.a == null || now <= loop.a + 0.5) {
      flashPill('B noktası A\'dan sonra olmalı', 1600);
      return;
    }
    setLoop({ a: loop.a, b: now });
    setPill(null);
    if (videoRef.current) videoRef.current.currentTime = loop.a;
  }, [flashPill, loop.a, loop.b]);
  /* B tuşu: A koy → B koy (döngü başlar) → kapat. */
  const cycleLoop = useCallback(() => {
    if (loop.a == null) setLoopPoint('a');
    else if (loop.b == null) setLoopPoint('b');
    else setLoopPoint('clear');
  }, [loop.a, loop.b, setLoopPoint]);
  useEffect(() => {
    const { a, b } = loop;
    if (!video || a == null || b == null) return undefined;
    const check = () => { if (!video.seeking && video.currentTime >= b) video.currentTime = a; };
    video.addEventListener('timeupdate', check);
    return () => video.removeEventListener('timeupdate', check);
  }, [loop, video]);

  const applyOutputVolume = useCallback((nextVolume: number, nextMuted: boolean) => {
    const element = videoRef.current;
    if (!element) return;
    element.muted = nextMuted;
    element.volume = clamp(Number(nextVolume) || 0, 0, 100) / 100;
  }, []);

  const changeVolume = useCallback((value: number) => {
    const safe = clamp(value, 0, 100);
    setVolumeState(safe);
    setMuted(safe === 0);
    applyOutputVolume(safe, safe === 0);
  }, [applyOutputVolume]);

  const toggleMute = useCallback(() => {
    const element = videoRef.current;
    const nextMuted = !(element?.muted ?? muted);
    const restored = !nextMuted && volume === 0 ? 50 : volume;
    if (restored !== volume) setVolumeState(restored);
    applyOutputVolume(restored, nextMuted);
    setMuted(nextMuted);
  }, [applyOutputVolume, muted, volume]);

  const togglePictureInPicture = useCallback(async () => {
    const element = videoRef.current;
    if (!element || !document.pictureInPictureEnabled || element.disablePictureInPicture) return;
    try {
      if (document.pictureInPictureElement) await document.exitPictureInPicture();
      else await element.requestPictureInPicture();
    } catch { /* tarayıcı/DRM reddedebilir */ }
  }, []);

  const openRemotePlayback = useCallback(async () => {
    const element = videoRef.current as WebkitVideo | null;
    if (!element) return;
    try {
      if (typeof element.webkitShowPlaybackTargetPicker === 'function') element.webkitShowPlaybackTargetPicker();
      else await element.remote?.prompt?.();
    } catch { /* kullanıcı vazgeçti ya da alıcı yok */ }
  }, []);

  const retryPlayback = useCallback(() => {
    const video = videoRef.current;
    callbacksRef.current.onRetry?.();
    if (video && media.playbackUrl && canSeek && Number.isFinite(video.duration) && video.currentTime > 1 && !video.ended) {
      retryPosition.current = {url: media.playbackUrl, time: video.currentTime};
    }
    recoveryRef.current = { network: 0, media: 0 };
    setError('');
    setStatus('loading');
    setRetryNonce((value) => value + 1);
  }, [setStatus, canSeek, media.playbackUrl]);

  const selectSubtitle = useCallback((index: number) => {
    if (index >= 0) lastSubtitleRef.current = index;
    setSelectedSubtitle(index);
  }, []);

  /* Dışarıdan altyazı: bilgisayardaki .srt / .vtt dosyası bu oynatmaya eklenir. */
  const [localTracks, setLocalTracks] = useState<SubtitleTrack[]>([]);
  const subtitleFile = useRef<HTMLInputElement | null>(null);
  /* Eklenen altyazıların blob adresleri; oynatıcı kapanınca bırakılır. */
  const subtitleUrls = useRef<string[]>([]);
  useEffect(() => () => { subtitleUrls.current.splice(0).forEach((url) => URL.revokeObjectURL(url)); }, []);
  const subtitleTracks = useMemo(() => [...(media.tracks || []), ...localTracks], [media.tracks, localTracks]);
  const syncTrack = subtitleTracks[selectedSubtitle >= 0 ? selectedSubtitle : lastSubtitleRef.current]?.file;
  useEffect(() => { setSubtitleDelay(0); }, [media.playbackUrl, syncTrack]);
  const addSubtitleText = useCallback((raw: string, label: string, language = 'tr') => {
    const text = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
    const vtt = text.trimStart().startsWith('WEBVTT')
      ? text
      : `WEBVTT\n\n${text.replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2')}`;
    const url = URL.createObjectURL(new Blob([vtt], { type: 'text/vtt' }));
    subtitleUrls.current.push(url);
    setLocalTracks((list) => {
      const next = [...list, { file: url, label, language }];
      const index = (media.tracks?.length ?? 0) + next.length - 1;
      window.setTimeout(() => selectSubtitle(index), 50);
      return next;
    });
  }, [media.tracks, selectSubtitle]);
  const loadSubtitleFile = useCallback((file: File | undefined) => {
    if (!file) return;
    void file.text().then((raw) => addSubtitleText(raw, file.name.replace(/\.(srt|vtt)$/i, '')));
  }, [addSubtitleText]);
  /* \u0130nternetten altyaz\u0131: \u00FCst katman bulup metnini verir (her bas\u0131\u015Fta s\u0131radaki sonu\u00E7). */
  const [isFindingSubtitle, setIsFindingSubtitle] = useState(false);
  const findOnlineSubtitle = useCallback(() => {
    if (!onFindSubtitle || isFindingSubtitle) return;
    setIsFindingSubtitle(true);
    void onFindSubtitle()
      .then((found) => { if (found) addSubtitleText(found.text, found.label, found.language); })
      .finally(() => setIsFindingSubtitle(false));
  }, [onFindSubtitle, isFindingSubtitle, addSubtitleText]);
  const toggleSubtitles = useCallback(() => {
    if (!subtitleTracks.length) return;
    selectSubtitle(selectedSubtitle >= 0 ? -1 : Math.min(lastSubtitleRef.current, subtitleTracks.length - 1));
  }, [selectSubtitle, selectedSubtitle, subtitleTracks.length]);

  const selectAudio = useCallback((index: number) => {
    if (!Number.isInteger(index) || index < 0) return;
    if (hlsRef.current) hlsRef.current.audioTrack = index;
    else nativeAudioTracks(videoRef.current).forEach((track, i) => { track.enabled = i === index; });
    setSelectedAudio(index);
  }, []);

  const selectQuality = useCallback((index: number) => {
    setSelectedQuality(index);
    if (hlsRef.current) hlsRef.current.currentLevel = index;
  }, []);

  /* Ses: %100'ün üstü yükseltici (↑ tuşu %100'deyken, ya da Ses ve görüntü menüsü). */
  const stepVolume = useCallback((direction: 1 | -1) => {
    if (direction > 0 && volume >= 100 && !muted) {
      flashPill(`Ses ${percentLabel(setBoost(boost + BOOST_STEP) * 100)}`);
      return;
    }
    if (direction < 0 && boost > 1) {
      flashPill(`Ses ${percentLabel(setBoost(boost - BOOST_STEP) * 100)}`);
      return;
    }
    const next = clamp(volume + direction * 5, 0, 100);
    changeVolume(next);
    flashPill(next === 0 ? 'Ses kapalı' : `Ses ${percentLabel(next)}`, 700);
  }, [boost, changeVolume, flashPill, muted, setBoost, volume]);

  /* Ekran görüntüsü: o anki kare (görüntü ayarlarıyla), istenirse altyazı üstüne yazılır. */
  const captureFrame = useCallback(async (withSubtitles: boolean, target: 'clipboard' | 'file') => {
    const element = videoRef.current;
    if (!element || !element.videoWidth) {
      showToast({ body: 'Görüntü henüz hazır değil', uniqueID: 'player-shot' });
      return;
    }
    const canvas = document.createElement('canvas');
    canvas.width = element.videoWidth;
    canvas.height = element.videoHeight;
    const context = canvas.getContext('2d');
    if (!context) return;
    context.filter = pictureFilter(settings.picture) ?? 'none';
    context.drawImage(element, 0, 0, canvas.width, canvas.height);
    context.filter = 'none';
    const text = withSubtitles && selectedSubtitle >= 0 ? cueAt(cues, (element.currentTime || 0) - subtitleDelay) : '';
    if (text) {
      const lines = text.split('\n');
      const size = Math.round(canvas.height * 0.045 * (subtitleStyle.size / 100));
      context.font = `${subtitleStyle.bold ? 800 : 500} ${size}px ${getComputedStyle(wrapperRef.current ?? document.body).fontFamily}`;
      context.textAlign = 'center';
      context.textBaseline = 'middle';
      const lineHeight = size * 1.34;
      const bottom = canvas.height * (1 - subtitleStyle.position / 100);
      const padX = size * 0.42;
      lines.forEach((line, index) => {
        const y = bottom - (lines.length - index - 0.5) * lineHeight;
        const width = context.measureText(line).width;
        if (subtitleStyle.background > 0) {
          context.fillStyle = `rgba(0, 0, 0, ${subtitleStyle.background / 100})`;
          context.fillRect(canvas.width / 2 - width / 2 - padX, y - lineHeight / 2, width + padX * 2, lineHeight);
        }
        context.shadowColor = 'rgba(0, 0, 0, 0.8)';
        context.shadowBlur = size / 4;
        context.fillStyle = resolveColor(wrapperRef.current, SUBTITLE_COLORS[subtitleStyle.color]?.css, 'white');
        context.fillText(line, canvas.width / 2, y);
        context.shadowBlur = 0;
      });
    }
    let blob: Blob | null = null;
    try {
      blob = await new Promise<Blob | null>((resolve, reject) => {
        try { canvas.toBlob(resolve, 'image/png'); } catch (failure) { reject(failure); }
      });
    } catch {
      /* Başka bir siteden CORS'suz gelen görüntü tuvali "kirletir"; okunamaz. */
    }
    if (!blob) {
      showToast({ body: 'Bu kaynakta ekran görüntüsü alınamıyor', type: 'error', uniqueID: 'player-shot' });
      return;
    }
    const save = () => {
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      const name = `${media.title || 'Özgürce İzle'} ${formatTime(element.currentTime).replace(/:/g, '.')}`.replace(/[\\/:*?"<>|]+/g, ' ');
      link.href = url;
      link.download = `${name}.png`;
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
    };
    if (target === 'clipboard') {
      try {
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
        showToast({ body: 'Ekran görüntüsü panoya kopyalandı', uniqueID: 'player-shot' });
        return;
      } catch {
        save();
        showToast({ body: 'Panoya kopyalanamadı; PNG dosyası olarak kaydedildi', uniqueID: 'player-shot' });
        return;
      }
    }
    save();
    showToast({ body: 'Ekran görüntüsü kaydedildi', uniqueID: 'player-shot' });
  }, [cues, media.title, selectedSubtitle, settings.picture, showToast, subtitleDelay, subtitleStyle]);

  const togglePlay = useCallback(() => {
    if (!started) { play(); return; }
    if (cinemaMode) { if (videoRef.current?.paused) play(); return; }
    if (videoRef.current?.paused) play();
    else pause();
  }, [cinemaMode, pause, play, started]);

  /* ---------------------------------------------------- imperative ref */

  useImperativeHandle(ref, () => ({
    play,
    pause,
    seekTo: (seconds: number) => {
      if (Number.isFinite(seconds)) commitSeek(seconds);
    },
    getCurrentTime: () => videoRef.current?.currentTime || 0,
    getDuration: () => finiteOr(videoRef.current?.duration),
    isPlaying: () => Boolean(videoRef.current && !videoRef.current.paused && !videoRef.current.ended),
    setVolume: (value: number) => {
      const safe = clamp(Number(value) || 0, 0, 100);
      applyOutputVolume(safe, false);
      setVolumeState(safe);
      setMuted(false);
    },
    getVolume: () => volume,
    getPlaybackRate: () => videoRef.current?.playbackRate || playbackRate,
    setPlaybackRate: changePlaybackRate,
    mute: () => { applyOutputVolume(volume, true); setMuted(true); },
    unMute: () => { applyOutputVolume(volume, false); setMuted(false); },
    isMuted: () => videoRef.current?.muted || false,
    /* iPhone'da öğe tam ekranı yok: App `webkitEnterFullscreen` için videoyu alır. */
    getFullscreenElement: () => (needsVideoElementFullscreen(videoRef.current) ? videoRef.current : wrapperRef.current || videoRef.current),
    getVideoElement: () => videoRef.current,
    getAnalyser: () => audioGraph.current?.analyser ?? null,
    getQualityLevels: () => qualityLevels,
    togglePictureInPicture,
    selectAudioTrack: selectAudio,
    selectSubtitleTrack: selectSubtitle,
  }), [applyOutputVolume, changePlaybackRate, commitSeek, pause, play, playbackRate, qualityLevels, selectAudio, selectSubtitle, togglePictureInPicture, volume]);

  /* --------------------------------------- video olayları (durum + App) */

  useEffect(() => {
    if (!video) return undefined;
    let lastReport = 0;
    const report = (force: boolean) => {
      const now = performance.now();
      if (!force && now - lastReport < TIME_REPORT_INTERVAL) return;
      lastReport = now;
      const time = video.currentTime || 0;
      const total = finiteOr(video.duration);
      callbacksRef.current.onTimeUpdate?.(time, total);
      if (!isLive && total > 0 && time >= 0 && time <= total) {
        try {
          navigator.mediaSession?.setPositionState?.({ duration: total, playbackRate: video.playbackRate || 1, position: time });
        } catch { /* seviye değişirken süre geçici olarak geçersiz olabilir */ }
      }
    };
    const onTime = () => report(false);
    const onSeeked = () => { report(true); if (statusRef.current === 'buffering') setStatus('ready'); };
    const onPlay = () => {
      setStatus('ready');
      setStarted(true);
      setPlaying(true);
      try { if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'playing'; } catch { /* isteğe bağlı */ }
      report(true);
      callbacksRef.current.onStateChange?.(true, video.currentTime || 0);
    };
    const onPause = () => {
      setPlaying(false);
      try { if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'paused'; } catch { /* isteğe bağlı */ }
      report(true);
      callbacksRef.current.onStateChange?.(false, video.currentTime || 0);
    };
    const onPlaying = () => setStatus('ready');
    const onCanPlay = () => { if (statusRef.current !== 'error') setStatus('ready'); };
    const onWaiting = () => { if (statusRef.current !== 'error' && statusRef.current !== 'loading') setStatus('buffering'); };
    const onError = () => {
      /* Önceki kaynağın temizliğinden kalan olay (error boş) ya da hls.js'in kendi kurtardığı hata değilse. */
      if (!video.error || hlsRef.current || fileModeRef.current || !video.getAttribute('src')) return;
      if (statusRef.current === 'loading' || statusRef.current === 'buffering') {
        const message = 'Yayın yüklenemedi. İnternet bağlantınızı kontrol edip yeniden deneyin.';
        setError(message);
        setStatus('error');
        callbacksRef.current.onPlaybackError?.(message);
      }
    };
    const onVolume = () => { setMuted(video.muted); };
    const onEndedEvent = () => {
      const {a, b} = loopRef.current;
      if (a != null && b != null) {
        video.currentTime = a;
        video.play().catch(() => {});
        return;
      }
      setPlaying(false);
      report(true);
      callbacksRef.current.onEnded?.();
    };

    /* iOS yerel tam ekranı: kendi altyazı katmanımız orada görünmez, yerel izi aç. */
    const showNativeTrack = (showing: boolean) => {
      Array.from(video.textTracks).forEach((track, index) => {
        track.mode = index === selectedSubtitleRef.current && showing ? 'showing' : 'disabled';
      });
    };
    const begin = () => { showNativeTrack(true); callbacksRef.current.onNativeFullscreenChange?.(true); };
    const end = () => { showNativeTrack(false); callbacksRef.current.onNativeFullscreenChange?.(false); };
    const presentationModeChanged = () => {
      const active = (video as WebkitVideo).webkitPresentationMode === 'fullscreen';
      showNativeTrack(active);
      callbacksRef.current.onNativeFullscreenChange?.(active);
    };
    /* Özgürce İzle: kendi altyazı katmanımız küçük pencereye taşınmaz; orada yerel izi göster. */
    const enterPip = () => { setPipActive(true); showNativeTrack(true); };
    const leavePip = () => { setPipActive(false); showNativeTrack(false); };

    const listeners: Array<[string, () => void]> = [
      ['timeupdate', onTime], ['seeked', onSeeked], ['play', onPlay], ['pause', onPause], ['playing', onPlaying],
      ['canplay', onCanPlay], ['waiting', onWaiting], ['error', onError], ['volumechange', onVolume], ['ended', onEndedEvent],
      ['webkitbeginfullscreen', begin], ['webkitendfullscreen', end], ['webkitpresentationmodechanged', presentationModeChanged],
      ['enterpictureinpicture', enterPip], ['leavepictureinpicture', leavePip],
    ];
    listeners.forEach(([name, handler]) => video.addEventListener(name, handler));

    const webkit = video as WebkitVideo;
    setPipSupported(Boolean(document.pictureInPictureEnabled && typeof video.requestPictureInPicture === 'function'));
    setRemotePlaybackSupported(Boolean(typeof webkit.webkitShowPlaybackTargetPicker === 'function' || webkit.remote?.prompt));

    return () => listeners.forEach(([name, handler]) => video.removeEventListener(name, handler));
  }, [isLive, setStatus, video]);

  /* ------------------------------------------------------ kaynak yükleme */

  useEffect(() => {
    const element = videoRef.current;
    if (!element || !media.playbackUrl) return undefined;
    setStatus('loading');
    setError('');
    setPlaying(false);
    setStarted(false);
    setQualityLevels([]);
    setAvailableAudioTracks(media.audioTracks || []);
    setSelectedQuality(-1);
    setSelectedAudio(0);
    setSelectedSubtitle((media.tracks || []).findIndex((track) => track.default));
    recoveryRef.current = { network: 0, media: 0 };
    clearTimeout(recoveryTimerRef.current);
    fileModeRef.current = media.format === 'file';

    let cancelled = false;
    /* Rastgele mod için süre beklenirken eklenen dinleyici; kaynak değişince sökülür. */
    let durationRetry: (() => void) | undefined;
    let failed = false;
    if (retryPosition.current?.url !== media.playbackUrl) retryPosition.current = null;
    const ready = () => {
      if (cancelled || failed) return;
      setStatus('ready');
      const initialTime = retryPosition.current?.time ?? startAtRef.current;
      retryPosition.current = null;
      if (initialTime > 1) {
        try { element.currentTime = initialTime; } catch { /* meta veri hazır değil */ }
      } else if (startFractionRef.current > 0) {
        /* Rastgele mod: süre belli olunca o orana atla (HLS'te süre biraz sonra gelebilir). */
        const fraction = startFractionRef.current;
        const jump = () => {
          const total = element.duration;
          if (!Number.isFinite(total) || total <= 0) return false;
          try { element.currentTime = total * fraction; } catch { /* meta veri hazır değil */ }
          return true;
        };
        if (!jump()) {
          const retry = () => {
            if (cancelled || jump()) { element.removeEventListener('durationchange', retry); durationRetry = undefined; }
          };
          durationRetry = retry;
          element.addEventListener('durationchange', retry);
        }
      }
      /* Özgürce İzle: kaynak seçilince kullanıcı bekletilmeden oynatma başlar. */
      element.play().catch(() => {});
      callbacksRef.current.onReady?.();
    };
    const fail = (message: string) => {
      if (cancelled || failed) return;
      failed = true;
      clearTimeout(recoveryTimerRef.current);
      setError(message);
      setStatus('error');
      callbacksRef.current.onPlaybackError?.(message);
    };

    /* iPhone pil tasarrufundayken dokunulmadan hiç yüklemez: bekleme yazısı yerine Oynat düğmesi görünsün. */
    const onSuspend = () => {
      if (isIos && element.readyState === 0 && element.paused && statusRef.current === 'loading') setStatus('ready');
    };

    /* Doğrudan dosya bağlantısı (MP4/WebM): hls.js'e gerek yok, tarayıcı oynatır. */
    if (media.format === 'file') {
      /* Yeni src atanınca error sıfırlanır; boşsa olay önceki kaynağın temizliğinden kalmıştır. */
      const onFileError = () => element.error && fail('Video dosyası açılamadı. Bağlantının herkese açık ve doğrudan bir video dosyası (.mp4, .webm) olduğundan emin olun.');
      element.addEventListener('loadedmetadata', ready, { once: true });
      element.addEventListener('error', onFileError);
      element.addEventListener('suspend', onSuspend);
      const stopStallWatch = watchFileStall(element, () => fail('Video sunucusu yanıt vermiyor. Yeniden deneyin veya başka bir kaynak seçin.'));
      element.src = media.playbackUrl;
      return () => {
        cancelled = true;
        stopStallWatch();
        element.removeEventListener('loadedmetadata', ready);
        element.removeEventListener('error', onFileError);
        element.removeEventListener('suspend', onSuspend);
        if (durationRetry) element.removeEventListener('durationchange', durationRetry);
        element.removeAttribute('src');
        element.load();
      };
    }

    let stallTimer: ReturnType<typeof setInterval> | undefined;
    let stopMediaWatch: (() => void) | undefined;
    let offlinePoll: ReturnType<typeof setInterval> | undefined;
    let onOnline: (() => void) | undefined;
    let onOffline: (() => void) | undefined;
    const sourceUrl = media.playbackUrl;
    /* Yerel HLS (Safari). hls.js kendi hatalarını kurtarır; burada tek hata kaynağı video öğesidir. */
    let stopNative: (() => void) | undefined;
    const startNative = (onFail: () => void) => {
      const trackList = (element as WebkitVideo).audioTracks;
      const readTracks = () => {
        const tracks = nativeAudioTracks(element);
        if (tracks.length < 2) return;
        setAvailableAudioTracks(tracks.map((track, index) => ({
          id: index, name: track.label, lang: track.language, label: track.label || track.language || `Ses ${index + 1}`,
        })));
        setSelectedAudio(Math.max(0, tracks.findIndex((track) => track.enabled)));
      };
      const onMeta = () => { readTracks(); ready(); };
      const onNativeError = () => { if (element.error) onFail(); };
      element.addEventListener('loadedmetadata', onMeta, { once: true });
      element.addEventListener('error', onNativeError);
      element.addEventListener('suspend', onSuspend);
      trackList?.addEventListener?.('addtrack', readTracks);
      const stopStallWatch = watchFileStall(element, onFail);
      stopNative = () => {
        stopNative = undefined;
        stopStallWatch();
        element.removeEventListener('loadedmetadata', onMeta);
        element.removeEventListener('error', onNativeError);
        element.removeEventListener('suspend', onSuspend);
        trackList?.removeEventListener?.('addtrack', readTracks);
      };
      element.src = sourceUrl;
    };
    const failNative = () => fail('Yayın yüklenemedi. İnternet bağlantınızı kontrol edip yeniden deneyin.');
    const canPlayNative = Boolean(element.canPlayType(NATIVE_HLS));
    const hasMediaSource = 'MediaSource' in window || 'ManagedMediaSource' in window;
    /* hls.js ~400 KB; yalnızca gerçekten bir yayın açıldığında indirilir. */
    const startHls = () => import('hls.js').then(({ default: HlsClass }) => {
      if (cancelled) return;
      if (HlsClass.isSupported()) {
        const tier = detectDeviceTier();
        const buffer = bufferProfile(tier, isLive ? 'live' : 'vod');
        const loadPolicy = {
          default: {
            maxTimeToFirstByteMs: 12_000,
            maxLoadTimeMs: 60_000,
            timeoutRetry: { maxNumRetry: 4, retryDelayMs: 0, maxRetryDelayMs: 0 },
            errorRetry: { maxNumRetry: 6, retryDelayMs: 500, maxRetryDelayMs: 4_000, backoff: 'exponential' as const },
          },
        };
        let lastMediaErrorAt = 0;
        const initialTime = retryPosition.current?.time ?? startAtRef.current;
        const hls = new HlsClass({
          enableWorker: true,
          lowLatencyMode: false,
          abrEwmaDefaultEstimate: isLive && tier === 'mistick' ? 3_000_000 : 6_000_000,
          // Canlıda deneme segmenti yerine tahminle başla. Bir segment ek tampon bırak.
          ...(isLive ? {startLevel: -1, liveSyncDurationCount: 4} : {}),
          testBandwidth: !isLive,
          // Kalınan yerden açılırken önce filmin başındaki parçalar boşuna inmesin.
          startPosition: !isLive && initialTime > 1 ? initialTime : -1,
          backBufferLength: buffer.backSeconds,
          maxBufferLength: buffer.aheadSeconds,
          maxMaxBufferLength: buffer.maxAheadSeconds,
          // Geri sarınca ileride kalan kopuk tampon parçası (eski konumun önü) bırakılır;
          // yoksa oynatma oraya varana kadar bellekte bekler.
          frontBufferFlushThreshold: buffer.maxAheadSeconds,
          maxBufferSize: buffer.megabytes * 1000 * 1000,
          maxBufferHole: 0.5,
          nudgeOffset: 0.1,
          nudgeMaxRetry: isLive ? 4 : 6,
          highBufferWatchdogPeriod: 2,
          capLevelToPlayerSize: isLive && tier !== 'desktop',
          startFragPrefetch: true,
          /* Parça akışı (deneysel) bazı CDN'lerde yarım parça ve takılma yapıyor; kapalı. */
          progressive: false,
          fragLoadPolicy: isLive ? {
            default: {
              ...loadPolicy.default,
              maxTimeToFirstByteMs: 8_000,
              maxLoadTimeMs: 20_000,
              timeoutRetry: { maxNumRetry: 2, retryDelayMs: 250, maxRetryDelayMs: 1_000 },
              errorRetry: { maxNumRetry: 3, retryDelayMs: 300, maxRetryDelayMs: 1_200 },
            },
          } : loadPolicy,
          // Yanıt vermeyen kaynakta uzun bekleme yok: sıradaki kaynağa geçilir.
          manifestLoadPolicy: {
            default: {
              maxTimeToFirstByteMs: 20_000,
              maxLoadTimeMs: 20_000,
              timeoutRetry: { maxNumRetry: 0, retryDelayMs: 0, maxRetryDelayMs: 0 },
              errorRetry: { maxNumRetry: 1, retryDelayMs: 1_000, maxRetryDelayMs: 8_000 },
            },
          },
          playlistLoadPolicy: loadPolicy,
          keyLoadPolicy: loadPolicy,
        });
        hlsRef.current = hls;
        /* Yüklemeyi kalınan yerden sürdür; ana liste hiç gelmediyse (seviye yok)
           startLoad işe yaramaz, listeyi baştan iste. */
        const resumeLoad = () => {
          if (cancelled || failed) return;
          if (!hls.levels?.length) hls.loadSource(sourceUrl);
          else hls.startLoad(element.currentTime || -1);
        };
        hls.on(HlsClass.Events.MANIFEST_PARSED, (_event, data) => {
          setQualityLevels((data.levels || []).map((level, index) => ({
            index,
            label: level.height ? `${level.height}p` : `${Math.round((level.bitrate || 0) / 1000)} kbps`,
          })));
          ready();
        });
        hls.on(HlsClass.Events.AUDIO_TRACK_SWITCHED, (_event, data) => setSelectedAudio(data.id));
        /* Çevrimdışı bekleyiş: `online` gelmese de OFFLINE_POLL_MS'de bir yoklanır;
           OFFLINE_MAX_WAIT_MS dolunca bekleyiş bırakılır ve olağan deneme/hata yolu işler. */
        let offlineSince = 0;
        let offlineWaitExpired = false;
        const stopOfflineWait = () => {
          clearInterval(offlinePoll);
          offlinePoll = undefined;
          offlineSince = 0;
        };
        const startOfflineWait = () => {
          if (!offlineSince) offlineSince = Date.now();
          if (offlinePoll !== undefined) return;
          offlinePoll = setInterval(() => {
            if (cancelled) { stopOfflineWait(); return; }
            if (navigator.onLine !== false) {
              /* Bağlantı döndü ama `online` olayı gelmedi. */
              stopOfflineWait();
              recoveryRef.current.network = 0;
              resumeLoad();
              return;
            }
            if (Date.now() - offlineSince >= OFFLINE_MAX_WAIT_MS) {
              stopOfflineWait();
              offlineWaitExpired = true;
            }
            /* navigator.onLine bazı WebView'lerde yanlış kalabiliyor: yine de dene.
               Bekleyiş dolduysa bu deneme olağan yoldan sayılır. */
            resumeLoad();
          }, OFFLINE_POLL_MS);
        };
        hls.on(HlsClass.Events.FRAG_LOADED, () => {
          recoveryRef.current.network = 0;
          offlineWaitExpired = false;
          if (offlinePoll !== undefined) stopOfflineWait();
        });
        /* Uzun filmde ara sıra gelen hatalar sayacı tüketmesin: 30 sn sorunsuz akınca sıfırla. */
        hls.on(HlsClass.Events.FRAG_BUFFERED, () => {
          if (Date.now() - lastMediaErrorAt > 30_000) recoveryRef.current.media = 0;
        });
        hls.on(HlsClass.Events.AUDIO_TRACKS_UPDATED, (_event, data) => {
          const tracks = (data.audioTracks || []).map((track, index) => ({
            id: track.id,
            name: track.name,
            lang: track.lang,
            label: track.name || track.lang || `Ses ${index + 1}`,
          }));
          if (tracks.length) setAvailableAudioTracks(tracks);
        });
        let liveStall = false;
        /* Süren parçalar (görüntü ve ayrı ses): takılma bekçisi bayt akışını buradan görür. */
        const loadingFrags = new Map<string, { stats: { loaded: number } }>();
        hls.on(HlsClass.Events.FRAG_LOADING, (_event, data) => { loadingFrags.set(data.frag.type, data.frag); });
        const bufferAhead = () => bufferedUntil(element.buffered, element.currentTime) - element.currentTime;
        /* Tampon doluyken video oynamayı sürdürür; perde açılırsa onu kapatacak bir olay gelmez. */
        const showBuffering = () => { if (element.readyState < 3) setStatus('buffering'); };
        hls.on(HlsClass.Events.ERROR, (_event, data) => {
          if (failed || cancelled) return;
          if (!data.fatal) {
            // hls.js mikro sarmayı zaten yapıyor. İlerleme olmazsa bekçiyi hızlandır.
            if (isLive && (data.details === HlsClass.ErrorDetails.BUFFER_STALLED_ERROR ||
                data.details === HlsClass.ErrorDetails.BUFFER_NUDGE_ON_STALL)) liveStall = true;
            return;
          }
          /* Cihaz çevrimdışıyken deneme hakkı harcama: bağlantı gelince `online` sürdürür. */
          if (data.type === HlsClass.ErrorTypes.NETWORK_ERROR && !offlineWaitExpired && typeof navigator !== 'undefined' && navigator.onLine === false) {
            clearTimeout(recoveryTimerRef.current);
            showBuffering();
            startOfflineWait();
            return;
          }
          if (data.type === HlsClass.ErrorTypes.NETWORK_ERROR && recoveryRef.current.network < networkRetryLimit(data.details, data.response?.code)) {
            recoveryRef.current.network += 1;
            showBuffering();
            clearTimeout(recoveryTimerRef.current);
            const delay = Math.min(8_000, 500 * 2 ** (recoveryRef.current.network - 1));
            recoveryTimerRef.current = setTimeout(resumeLoad, delay);
            return;
          }
          /* Hak bitti ama önde izlenecek görüntü var: filmi kesme, tampon azalana dek seyrek dene. */
          if (data.type === HlsClass.ErrorTypes.NETWORK_ERROR && !isLive && bufferAhead() > 10) {
            clearTimeout(recoveryTimerRef.current);
            recoveryTimerRef.current = setTimeout(resumeLoad, element.paused ? 30_000 : 8_000);
            return;
          }
          if (data.type === HlsClass.ErrorTypes.MEDIA_ERROR && recoveryRef.current.media < 3) {
            recoveryRef.current.media += 1;
            lastMediaErrorAt = Date.now();
            /* hls.js'in önerdiği sıra: önce kurtar, yine olursa ses kodeğini değiştirip kurtar. */
            if (recoveryRef.current.media > 1) hls.swapAudioCodec();
            hls.recoverMediaError();
            return;
          }
          stopOfflineWait();
          hls.stopLoad();
          fail(data.type === HlsClass.ErrorTypes.NETWORK_ERROR
            ? 'Yayına ulaşılamıyor. Bağlantınızı kontrol edip yeniden deneyin.'
            : 'Yayın oynatılırken bir sorun oluştu. Yeniden deneyebilirsiniz.');
        });
        /*
         * Takılma bekçisi: oynatılıyor görünüp 10 sn boyunca hiç ilerlemezse
         * önce tampondaki küçük boşluğu atla, olmazsa yüklemeyi o noktadan
         * yeniden başlat. Kullanıcı durdurduysa karışmaz. Yavaş bağlantıda parça hâlâ
         * iniyorsa bekler: yeniden başlatmak inen kısmı çöpe atıp parçayı hiç bitirtmezdi.
         */
        let lastReceived = 0;
        let lastTime = -1;
        let stuckFor = 0;
        let stalledReloads = 0;
        stallTimer = setInterval(() => {
          if (failed || element.paused || (isLive && element.seeking) || element.ended || !element.currentSrc || statusRef.current === 'error' || navigator.onLine === false) {
            stuckFor = 0; lastTime = element.currentTime; liveStall = false; return;
          }
          // 2 sn'de en düşük hızda bile 1 sn ilerler. Tek nudge (≤0,4 sn) yetmez.
          const delta = Math.abs(element.currentTime - lastTime);
          if (delta > (liveStall ? 0.5 : 0.05)) {
            stalledReloads = 0; stuckFor = 0; lastTime = element.currentTime; liveStall = false; return;
          }
          lastTime = element.currentTime;
          const received = receivedBytes(loadingFrags.values());
          const downloading = received !== lastReceived;
          lastReceived = received;
          if (!isLive && downloading && element.readyState < 3) { stuckFor = 0; return; }
          stuckFor += STALL_TICK_MS;
          if (stuckFor < (liveStall ? 6_000 : 10_000)) return;
          stuckFor = 0;
          const now = element.currentTime;
          if (stalledReloads++ >= 3) {
            hls.stopLoad();
            fail('Yayın ilerlemiyor. Yeniden deneyin veya başka bir kaynak seçin.');
            return;
          }
          const target = gapTarget(element.buffered, now);
          if (target !== null) {
            try { element.currentTime = target; lastTime = target; return; } catch { /* yüklemeyi sürdür */ }
          }
          // İlk denemede devam eden segmenti iptal etme. Pencere geride kaldıysa
          // veya ilk deneme yetmediyse güncel canlı konumuna dön.
          const sync = isLive ? hls.liveSyncPosition : null;
          if (sync != null && Number.isFinite(sync) && sync > now + 1 &&
              (stalledReloads > 1 || (element.seekable.length && now < element.seekable.start(0)))) {
            element.currentTime = sync;
            lastTime = sync;
            hls.startLoad(sync);
          } else if (!liveStall || stalledReloads > 1) hls.startLoad(now);
        }, STALL_TICK_MS);
        /* İnternet koptu ve geri geldi: kalınan yerden yüklemeye devam et. */
        onOnline = () => {
          stalledReloads = 0;
          recoveryRef.current.network = 0;
          clearTimeout(recoveryTimerRef.current);
          stopOfflineWait();
          offlineWaitExpired = false;
          if (failed || statusRef.current === 'error') { retryPlayback(); return; }
          resumeLoad();
          flashPill('Bağlantı geri geldi', 1600);
        };
        onOffline = () => { if (!element.paused) flashPill('Bağlantı koptu — geri gelince kaldığı yerden sürecek', 3500); };
        window.addEventListener('online', onOnline);
        window.addEventListener('offline', onOffline);
        stopMediaWatch = watchMediaError(element, () => {
          if (failed || cancelled) return;
          stopOfflineWait();
          hls.stopLoad();
          fail('Video çözümlenemedi. Yeniden deneyin veya başka bir kaynak seçin.');
        });
        hls.loadSource(sourceUrl);
        hls.attachMedia(element);
      } else if (canPlayNative) {
        startNative(failNative);
      } else {
        fail('Bu tarayıcı bu yayın türünü oynatamıyor. Güncel Chrome, Safari ya da Firefox ile deneyin.');
      }
    }).catch(() => fail('Oynatıcı yüklenemedi. Bağlantınızı kontrol edip sayfayı yenileyin.'));

    /* iPhone ve iPad yayını kendi açar: AirPlay, kilit ekranı ve tam ekran orada eksiksizdir. Açamadığını hls.js dener. */
    if (canPlayNative && (isIos || !hasMediaSource)) {
      startNative(() => {
        if (!hasMediaSource) { failNative(); return; }
        stopNative?.();
        element.removeAttribute('src');
        element.load();
        setStatus('loading');
        void startHls();
      });
    } else void startHls();

    return () => {
      cancelled = true;
      clearTimeout(recoveryTimerRef.current);
      clearInterval(stallTimer);
      stopMediaWatch?.();
      clearInterval(offlinePoll);
      if (onOnline) window.removeEventListener('online', onOnline);
      if (onOffline) window.removeEventListener('offline', onOffline);
      if (durationRetry) element.removeEventListener('durationchange', durationRetry);
      stopNative?.();
      hlsRef.current?.destroy();
      hlsRef.current = null;
      element.removeAttribute('src');
      element.load();
    };
    // `tracks` bilerek bağımlılık değil: oda güncellemesi yeni dizi getirse de yayın yeniden yüklenmesin.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isLive, media.format, media.playbackUrl, retryNonce, setStatus]);

  useEffect(() => () => { if (videoRef.current) videoRef.current.playbackRate = 1; }, []);

  /* Hız: kayıtlı değer ve kaynak değişiminde uygula (geçici 2× sırasında dokunma). */
  useEffect(() => {
    const element = videoRef.current;
    if (!element || boosting) return;
    element.playbackRate = cinemaMode ? 1 : playbackRate;
    element.preservesPitch = true;
  }, [boosting, cinemaMode, media.playbackUrl, playbackRate, status]);

  useEffect(() => { writeStorage(SUBTITLE_STYLE_KEY, JSON.stringify(subtitleStyle)); }, [subtitleStyle]);

  /* Altyazı: <track> modlarını ayarla ve VTT'yi kendi katmanımız için ayrıştır. */
  useEffect(() => {
    const element = videoRef.current;
    const inPip = Boolean(element && document.pictureInPictureElement === element);
    Array.from(element?.textTracks || []).forEach((track, index) => {
      track.mode = index === selectedSubtitle ? (inPip ? 'showing' : 'hidden') : 'disabled';
    });
    // Dosyadan yüklenen altyazılar da listede (subtitleTracks), yalnızca yayınınkiler değil.
    const trackInfo = selectedSubtitle >= 0 ? subtitleTracks[selectedSubtitle] : undefined;
    if (!trackInfo?.file) { setCues([]); return undefined; }

    const controller = new AbortController();
    fetch(trackInfo.file, { signal: controller.signal })
      .then((res) => (res.ok ? res.text() : ''))
      .then((vttText) => { if (vttText) setCues(parseWebVTT(vttText).sort((a, b) => a.start - b.start)); })
      .catch(() => { if (!controller.signal.aborted) setCues([]); });
    return () => { controller.abort(); setCues([]); };
  }, [media.playbackUrl, subtitleTracks, selectedSubtitle]);

  /* ----------------------------------------------------- klavye kısayolları */

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
      if (menuOpen || sidePanel || isTypingTarget(event.target)) return;
      const target = event.target as Element | null;
      const onControl = Boolean(target?.closest?.('button, a, [role="slider"], [role="menuitem"]'));
      const key = event.key.toLocaleLowerCase('tr-TR');
      if (onControl && (key === ' ' || key === 'enter')) return;
      const element = videoRef.current;
      let handled = true;

      if (key === ' ' || key === 'k') togglePlay();
      else if (key === 'arrowleft' && canSeek && !onControl) seekBy(-ARROW_SEEK_STEP);
      else if (key === 'arrowright' && canSeek && !onControl) seekBy(ARROW_SEEK_STEP);
      else if (key === 'j' && canSeek) seekBy(-SEEK_STEP);
      else if (key === 'l' && canSeek) seekBy(SEEK_STEP);
      else if (key === 'arrowup' && !onControl) stepVolume(1);
      else if (key === 'arrowdown' && !onControl) stepVolume(-1);
      else if (event.key === ',' && canSeek) stepFrame(-1);
      else if (event.key === '.' && canSeek) stepFrame(1);
      else if (key === 'b' && canSeek) cycleLoop();
      else if (key === 'z' && returnTime != null && !event.repeat) undoSeek();
      else if (key === 'd' && !event.repeat) setShowStats(value => !value);
      else if (key === 's') void captureFrame(true, canCopyImage() ? 'clipboard' : 'file');
      else if (key === 'm') toggleMute();
      else if (key === 'f') callbacksRef.current.onFullscreenToggle?.();
      else if (key === 'p' && pipSupported) void togglePictureInPicture();
      else if (key === 'c' && subtitleTracks.length) toggleSubtitles();
      else if (/^[0-9]$/.test(key) && canSeek && element && Number.isFinite(element.duration)) commitSeek(element.duration * (Number(key) / 10));
      else if (event.key === '>' && !cinemaMode) {
        const index = Math.min(PLAYBACK_RATES.length - 1, PLAYBACK_RATES.findIndex((rate) => rate >= playbackRate) + 1);
        const rate = PLAYBACK_RATES[index] ?? 1;
        changePlaybackRate(rate);
        flashPill(`Hız: ${rateLabel(rate)}`, 800);
      } else if (event.key === '<' && !cinemaMode) {
        const index = Math.max(0, PLAYBACK_RATES.findIndex((rate) => rate >= playbackRate) - 1);
        const rate = PLAYBACK_RATES[index] ?? 1;
        changePlaybackRate(rate);
        flashPill(`Hız: ${rateLabel(rate)}`, 800);
      } else handled = false;

      if (handled) {
        event.preventDefault();
        showChrome();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    captureFrame, changePlaybackRate, cinemaMode, commitSeek, cycleLoop, flashPill, canSeek, returnTime, undoSeek, menuOpen, sidePanel, pipSupported, playbackRate, seekBy,
    showChrome, stepFrame, stepVolume, subtitleTracks.length, toggleMute, togglePictureInPicture, togglePlay, toggleSubtitles,
  ]);

  /* ------------------------------------------- duraklatınca bilgi ekranı */

  /* Birkaç saniye duraklatılmış ve dokunulmamışsa video soluklaşır, başlık ve
     açıklama görünür; fare hareketi ya da bir tuş onu kaldırır. */
  const pauseInfoEligible = started && !playing && status === 'ready' && !menuOpen && !scrubbing && !cinemaMode;
  const pauseInfoEligibleRef = useRef(pauseInfoEligible);
  pauseInfoEligibleRef.current = pauseInfoEligible;
  const pauseInfoTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const bumpPauseInfo = useCallback(() => {
    clearTimeout(pauseInfoTimer.current);
    setPauseInfo(false);
    if (!pauseInfoEligibleRef.current) return;
    pauseInfoTimer.current = setTimeout(() => { if (pauseInfoEligibleRef.current) setPauseInfo(true); }, PAUSE_INFO_DELAY);
  }, []);
  useEffect(() => {
    bumpPauseInfo();
    if (!pauseInfoEligible) return undefined;
    window.addEventListener('keydown', bumpPauseInfo, true);
    return () => window.removeEventListener('keydown', bumpPauseInfo, true);
  }, [bumpPauseInfo, pauseInfoEligible]);
  useEffect(() => () => clearTimeout(pauseInfoTimer.current), []);

  /* İlk açılışta köşede kısayol ipucu (bir kez; fareli cihazlarda). */
  useEffect(() => {
    if (!started || cinemaMode) return;
    try {
      if (window.localStorage.getItem(TIP_KEY) || !window.matchMedia('(hover: hover) and (pointer: fine)').matches) return;
      window.localStorage.setItem(TIP_KEY, '1');
    } catch { return; }
    setTipVisible(true);
  }, [cinemaMode, started]);
  useEffect(() => {
    if (!tipVisible) return undefined;
    const timer = setTimeout(() => setTipVisible(false), 12_000);
    return () => clearTimeout(timer);
  }, [tipVisible]);

  /* ---------------------------------------------------------------- jestler */

  const gestures = usePlayerGestures({
    enabled: status === 'ready' || status === 'buffering',
    canSeek,
    getTime: () => videoRef.current?.currentTime || 0,
    getDuration: () => finiteOr(videoRef.current?.duration),
    onTap: (pointerType) => {
      if (pointerType === 'mouse') { togglePlay(); chrome.show(); return; }
      if (!started) { play(); return; }
      chrome.toggle();
    },
    onMouseDoubleClick: () => callbacksRef.current.onFullscreenToggle?.(),
    onSeek: commitSeek,
    onLongPress: (active) => {
      const element = videoRef.current;
      if (!element) return;
      if (active) {
        setBoosting(true);
        element.playbackRate = 2;
        element.preservesPitch = true;
      } else {
        setBoosting(false);
        element.playbackRate = playbackRate;
        /* 2× sırasında oda önde kaldı; herkesi bu konuma getir. */
        callbacksRef.current.onSeek?.(element.currentTime || 0);
      }
    },
  });

  /* ---------------------------------------------------------- ayar menüsü */

  const audioTracks = availableAudioTracks.length ? availableAudioTracks : [];
  const subtitleSection = useMemo<SettingsSection>(() => ({
    id: 'subtitle', label: 'Altyazı', value: String(selectedSubtitle),
    options: [
      { value: '-1', label: 'Kapalı' },
      ...subtitleTracks.map((track, index) => ({ value: String(index), label: languageLabel(track.label) })),
      { value: 'file', label: 'Dosyadan yükle…', description: '.srt ya da .vtt' },
      ...(onFindSubtitle
        ? [{ value: 'online', label: isFindingSubtitle ? 'Aranıyor…' : 'İnternetten bul…', description: 'OpenSubtitles, önce Türkçe' }]
        : []),
    ],
    onChange: (value) => {
      if (value === 'file') subtitleFile.current?.click();
      else if (value === 'online') findOnlineSubtitle();
      else selectSubtitle(Number(value));
    },
  }), [selectSubtitle, selectedSubtitle, subtitleTracks, onFindSubtitle, isFindingSubtitle, findOnlineSubtitle]);
  const audioSection = useMemo<SettingsSection | null>(() => (audioTracks.length > 1 ? {
    id: 'audio', label: 'Ses / dublaj', value: String(selectedAudio),
    options: audioTracks.map((track, index) => ({ value: String(index), label: languageLabel(track.label || track.name || track.lang) })),
    onChange: (value) => selectAudio(Number(value)),
  } : null), [audioTracks, selectAudio, selectedAudio]);
  /* "Ses ve altyazılar" paneli: solda kaynak/dublaj (Player'dan) ve yayının ses izleri. */
  const panelAudioSections = useMemo<SettingsSection[]>(() => [
    ...(extraSections ?? []).filter((section) => section.id === 'source'),
    ...(audioSection ? [audioSection] : []),
  ], [audioSection, extraSections]);

  const settingsSections = useMemo<SettingsSection[]>(() => {
    const sections: SettingsSection[] = [...(extraSections ?? [])];
    if (qualityLevels.length > 1) {
      sections.push({
        id: 'quality', label: 'Kalite', value: String(selectedQuality),
        options: [{ value: '-1', label: 'Otomatik' }, ...[...qualityLevels].reverse().map((level) => ({ value: String(level.index), label: level.label }))],
        onChange: (value) => selectQuality(Number(value)),
      });
    }
    sections.push({
      id: 'stream-stats', label: 'Yayın istatistikleri', value: showStats ? 'on' : 'off',
      options: [{ value: 'on', label: 'Göster' }, { value: 'off', label: 'Gizle' }],
      onChange: value => setShowStats(value === 'on'),
    });
    sections.push(subtitleSection);
    if (audioSection) sections.push(audioSection);
    sections.push({
      id: 'fit', label: 'Görüntü', value: settings.videoFit,
      options: VIDEO_FIT_OPTIONS,
      onChange: (value) => updateSettings({ videoFit: value as VideoFit }),
    });
    if (!cinemaMode) {
      sections.push({
        id: 'speed', label: 'Oynatma hızı', value: String(playbackRate),
        options: PLAYBACK_RATES.map((rate) => ({ value: String(rate), label: rateLabel(rate) })),
        onChange: (value) => changePlaybackRate(Number(value)),
      });
      if (!isLive) sections.push({
        id: 'ab', label: 'Sahne tekrarı (A-B)',
        value: '',
        options: [
          { value: 'last10', label: 'Son 10 saniyeyi tekrarla' },
          { value: 'last30', label: 'Son 30 saniyeyi tekrarla' },
          { value: 'a', label: 'A noktası: şimdi', description: loop.a != null ? `Şu an ${formatTime(loop.a)}` : 'Döngünün başı' },
          ...(loop.a != null ? [{ value: 'b', label: 'B noktası: şimdi', description: loop.b != null ? `Şu an ${formatTime(loop.b)}` : 'Döngünün sonu; tekrar başlar' }] : []),
          ...(loop.a != null ? [{ value: 'clear', label: 'Tekrarı kapat' }] : []),
        ],
        onChange: setLoopPoint,
      });
    }
    if (selectedSubtitle >= 0) {
      const set = (patch: Partial<SubtitleStyle>) => setSubtitleStyle((style) => ({ ...style, ...patch }));
      sections.push(
        {
          id: 'sub-delay', label: 'Altyazı zamanlaması', value: String(subtitleDelay),
          options: Array.from(new Set([-5, -3, -2, -1, -0.5, 0, 0.5, 1, 2, 3, 5, subtitleDelay])).sort((a, b) => a - b).map((sec) => ({
            value: String(sec),
            label: delayLabel(sec),
            description: sec > 0 ? 'Altyazı sesten önce geliyorsa' : sec < 0 ? 'Altyazı sesten sonra geliyorsa' : undefined,
          })),
          onChange: (value) => setSubtitleDelay(Number(value)),
        },
        {
          id: 'sub-size', label: 'Altyazı boyutu', value: String(subtitleStyle.size),
          options: withCurrent(SUBTITLE_SIZES, subtitleStyle.size).map(([value, label]) => ({ value: String(value), label })),
          onChange: (value) => set({ size: Number(value) }),
        },
        {
          id: 'sub-bg', label: 'Altyazı arka planı', value: String(subtitleStyle.background),
          options: withCurrent(SUBTITLE_BACKGROUNDS, subtitleStyle.background).map(([value, label]) => ({ value: String(value), label })),
          onChange: (value) => set({ background: Number(value) }),
        },
        {
          id: 'sub-position', label: 'Altyazı konumu', value: String(subtitleStyle.position),
          options: withCurrent(SUBTITLE_POSITIONS, subtitleStyle.position).map(([value, label]) => ({ value: String(value), label })),
          onChange: (value) => set({ position: Number(value) }),
        },
        {
          id: 'sub-color', label: 'Altyazı rengi', value: `${subtitleStyle.color}:${subtitleStyle.bold ? 'b' : 'n'}`,
          options: Object.entries(SUBTITLE_COLORS).flatMap(([key, color]) => [
            { value: `${key}:b`, label: `${color.label} · kalın` },
            { value: `${key}:n`, label: color.label },
          ]),
          onChange: (value) => { const [color, weight] = value.split(':'); set({ color: color ?? 'white', bold: weight === 'b' }); },
        },
      );
    }
    return sections;
  }, [
    audioSection, changePlaybackRate, cinemaMode, isLive, showStats, extraSections, loop.a, loop.b, playbackRate, qualityLevels, selectQuality,
    selectedQuality, selectedSubtitle, setLoopPoint, subtitleSection, subtitleStyle, subtitleDelay, settings.videoFit,
  ]);

  const applyAudioSync = useCallback((nextMs: number) => {
    const clamped = clamp(Math.round(nextMs), -500, 500);
    const prevNegMs = audioSyncMs < 0 ? audioSyncMs : 0;
    const nextNegMs = clamped < 0 ? clamped : 0;
    setAudioSyncMs(clamped);
    updateSettings({ audioDelayMs: Math.max(0, clamped) });

    if (clamped < 0) {
      const element = videoRef.current;
      if (element && !cinemaMode) {
        const deltaSec = (nextNegMs - prevNegMs) / 1000;
        const total = Number.isFinite(element.duration) ? element.duration : Number.MAX_SAFE_INTEGER;
        if (deltaSec !== 0) {
          try {
            element.currentTime = clamp((element.currentTime || 0) + deltaSec, 0, total);
          } catch { /* meta veri hazır değil */ }
        }
      }
      flashPill(`Ses senkronu: ${clamped} ms`, 1400);
      showToast({
        body: `Negatif ses senkronu (${clamped} ms): mikro sarma uygulandı. Bluetooth gecikmesi için kulaklık düşük gecikme modunu da kontrol edin.`,
        uniqueID: 'player-audio-sync',
      });
    } else if (prevNegMs < 0) {
      flashPill(clamped === 0 ? 'Ses senkronu: Normal' : `Ses gecikmesi: +${clamped} ms`, 1200);
    }
  }, [audioSyncMs, cinemaMode, flashPill, showToast]);

  /* "Ses ve görüntü" menüsü: ses yükseltici, gece modu, gecikme, mono/denge ve görüntü ayarları. */
  const effectSections = useMemo<SettingsSection[]>(() => {
    const picture = settings.picture;
    const setPicture = (patch: Partial<PictureSettings>) => updateSettings({ picture: { ...picture, ...patch } });
    const isNormal = !pictureFilter(picture);
    const isDark = picture.brightness === DARK_SCENE.brightness && picture.contrast === DARK_SCENE.contrast
      && picture.saturation === DARK_SCENE.saturation;
    const pictureLevels = (values: number[]) => values.map((value) => ({ value: String(value), label: value === 100 ? 'Normal' : percentLabel(value) }));
    const sections: SettingsSection[] = [
      {
        id: 'boost', label: 'Ses yükseltme', value: String(boost),
        options: [1, 1.5, 2, 2.5, 3].map((value) => ({
          value: String(value),
          label: value === 1 ? 'Kapalı (%100)' : percentLabel(value * 100),
          description: value === 3 ? 'Kısık kaynaklar için; ses bozulursa azaltın' : undefined,
        })),
        onChange: (value) => setBoost(Number(value)),
      },
      {
        id: 'night', label: 'Gece modu', value: settings.nightMode ? 'on' : 'off',
        options: [
          { value: 'off', label: 'Kapalı' },
          { value: 'on', label: 'Açık', description: 'Konuşmalar netleşir, patlama sesleri kısılır' },
        ],
        onChange: (value) => updateSettings({ nightMode: value === 'on' }),
      },
      {
        id: 'audio-delay',
        label: 'Ses senkronu',
        value: String(audioSyncMs),
        hint: 'Pozitif (+): sesi geciktirir · Negatif (−): Bluetooth için mikro sarma',
        options: [-500, -400, -300, -200, -150, -100, -50, 0, 50, 100, 150, 200, 300, 400, 500].map((ms) => ({
          value: String(ms),
          label: ms === 0 ? '0 ms (Normal)' : ms > 0 ? `+${ms} ms` : `${ms} ms`,
          description: ms === 0
            ? 'Varsayılan senkron'
            : ms > 0
              ? 'Ses görüntüden önce geliyorsa geciktirin'
              : 'Bluetooth / geç ses için mikro sarma uygular',
        })),
        onChange: (value) => applyAudioSync(Number(value)),
      },
      {
        id: 'mono', label: 'Mono ses', value: settings.monoAudio ? 'on' : 'off',
        options: [
          { value: 'off', label: 'Kapalı (stereo)' },
          { value: 'on', label: 'Açık', description: 'İki kanal birleşir; tek kulaklık için' },
        ],
        onChange: (value) => updateSettings({ monoAudio: value === 'on' }),
      },
      {
        id: 'balance', label: 'Sol / sağ denge', value: String(settings.audioBalance),
        options: ([[-1, 'Yalnız sol'], [-0.5, 'Sola yakın'], [0, 'Orta'], [0.5, 'Sağa yakın'], [1, 'Yalnız sağ']] as const)
          .map(([value, label]) => ({ value: String(value), label })),
        onChange: (value) => updateSettings({ audioBalance: Number(value) }),
      },
      {
        id: 'fsr-upscaler',
        label: 'FSR Keskinleştirme (WebGL)',
        value: fsrEnabled && webglSupported ? 'on' : 'off',
        hint: webglSupported
          ? 'Düşük çözünürlüklü yayınları RCAS WebGL gölgelendiricisiyle keskinleştirir'
          : 'Bu cihazda WebGL desteklenmiyor',
        options: webglSupported
          ? [
              { value: 'off', label: 'Kapalı' },
              { value: 'on', label: 'Açık', description: 'WebGL RCAS keskinleştirme (düşük çözünürlükler için)' },
            ]
          : [
              { value: 'off', label: 'Kullanılamıyor', description: 'WebGL desteklenmiyor', disabled: true },
            ],
        onChange: (value) => {
          if (!webglSupported) {
            setFsrEnabled(false);
            return;
          }
          setFsrEnabled(value === 'on');
        },
      },
      {
        id: 'picture', label: 'Görüntü', value: isNormal ? 'normal' : isDark ? 'dark' : 'custom',
        options: [
          { value: 'normal', label: 'Normal', description: 'Görüntü ayarlarını sıfırlar' },
          { value: 'dark', label: 'Karanlık sahne', description: 'Karanlık filmlerde gölgeleri açar' },
          ...(!isNormal && !isDark ? [{ value: 'custom', label: 'Özel' }] : []),
        ],
        onChange: (value) => {
          if (value === 'normal') updateSettings({ picture: DEFAULT_PICTURE });
          else if (value === 'dark') updateSettings({ picture: DARK_SCENE });
        },
      },
      {
        id: 'brightness', label: 'Parlaklık', value: String(picture.brightness),
        options: pictureLevels([70, 85, 100, 115, 135, 150]),
        onChange: (value) => setPicture({ brightness: Number(value) }),
      },
      {
        id: 'contrast', label: 'Kontrast', value: String(picture.contrast),
        options: pictureLevels([70, 85, 100, 110, 125, 150]),
        onChange: (value) => setPicture({ contrast: Number(value) }),
      },
      {
        id: 'sharpness', label: 'Keskinleştirme', value: String(picture.sharpness ?? 0),
        options: [
          { value: '0', label: 'Kapalı' },
          { value: '1', label: 'Hafif', description: 'Düşük çözünürlüklü kaynaklarda ayrıntıyı belirginleştirir' },
          { value: '2', label: 'Güçlü', description: 'Güçsüz cihazda takılma yaparsa kapat' },
        ],
        onChange: (value) => setPicture({ sharpness: Number(value) }),
      },
      {
        id: 'saturation', label: 'Renk doygunluğu', value: String(picture.saturation),
        options: pictureLevels([0, 50, 75, 100, 105, 125, 150]).map((option) => (option.value === '0' ? { ...option, label: 'Siyah beyaz' } : option)),
        onChange: (value) => setPicture({ saturation: Number(value) }),
      },
    ];
    return CAN_SHAPE_AUDIO ? sections : sections.filter((section) => !AUDIO_SECTIONS.includes(section.id));
  }, [applyAudioSync, audioSyncMs, boost, fsrEnabled, setBoost, settings.audioBalance, settings.monoAudio, settings.nightMode, settings.picture, webglSupported]);

  const screenshotSection = useMemo<SettingsSection>(() => {
    const subs = selectedSubtitle >= 0;
    return {
      id: 'screenshot', label: 'Ekran görüntüsü', value: '',
      options: [
        ...(canCopyImage() ? [{ value: 'clip-sub', label: 'Panoya kopyala (S)', description: subs ? 'Altyazıyla' : undefined }] : []),
        ...(subs && canCopyImage() ? [{ value: 'clip', label: 'Panoya kopyala, altyazısız' }] : []),
        { value: 'file-sub', label: 'PNG olarak kaydet', description: subs ? 'Altyazıyla' : undefined },
        ...(subs ? [{ value: 'file', label: 'PNG olarak kaydet, altyazısız' }] : []),
      ],
      onChange: (value) => { void captureFrame(value.endsWith('-sub'), value.startsWith('clip') ? 'clipboard' : 'file'); },
    };
  }, [captureFrame, selectedSubtitle]);

  const episodeSections = useMemo<SettingsSection[]>(() => {
    if (!seriesEpisodes.length || !onEpisodeSelect) return [];
    const seasons = [...new Set(seriesEpisodes.map((episode) => Number(episode.season) || 1))];
    return seasons.map((season) => ({
      id: `season-${season}`,
      label: `${season}. Sezon`,
      value: activeSourceUrl,
      options: seriesEpisodes
        .filter((episode) => (Number(episode.season) || 1) === season)
        .map((episode) => ({
          value: episode.url,
          label: `${episode.episode}. Bölüm`,
          description: episode.title && !/^\d+\. bölüm$/i.test(episode.title) ? episode.title : undefined,
        })),
      onChange: (url: string) => chooseEpisode(seriesEpisodes.find((episode) => episode.url === url)),
    }));
  }, [activeSourceUrl, chooseEpisode, onEpisodeSelect, seriesEpisodes]);

  /* ----------------------------------------------------------------- çizim */

  const VolumeIcon = muted || volume === 0 ? SpeakerSlash : volume < 50 ? SpeakerLow : SpeakerHigh;
  const previewImage = contentInfo?.backdrop || media.backdrop || media.poster || '';
  const interactive = status === 'ready' || status === 'buffering';
  const chromeVisible = interactive && (chrome.visible || !started);
  const onMenuOpenChange = (open: boolean) => { setMenuOpen(open); if (!open) chrome.show(); };
  const filter = pictureFilter(settings.picture);
  const infoTitle = contentInfo?.title || media.title;
  const infoDescription = shortDescription(contentInfo?.description);
  const showPauseInfo = pauseInfo && pauseInfoEligible && Boolean(infoTitle);

  return (
    <div
      ref={wrapperRef}
      className={styles.surface}
      tabIndex={-1}
      aria-label={`${media.title || 'Video'} oynatıcısı`}
      data-fullscreen={fullscreenActive}
      data-controls={chromeVisible}
      data-idle={interactive && started && playing && !chrome.visible}
      data-pause-info={showPauseInfo}
      onPointerMove={(event) => { if (event.pointerType === 'mouse') { chrome.show(); bumpPauseInfo(); } }}
      onPointerDown={bumpPauseInfo}
      onMouseLeave={() => { if (playing && !menuOpen) chrome.hide(); }}
      onFocus={chrome.show}
    >
      <video
        ref={attachVideo}
        data-live={isLive}
        className={styles.video}
        poster={previewImage || undefined}
        playsInline
        preload="auto"
        crossOrigin="anonymous"
        x-webkit-airplay="allow"
        tabIndex={-1}
        style={{ ...fitStyle, ...(filter ? { filter } : {}) }}
      >
        {subtitleTracks.map((track, index) => (
          <track key={`${track.file}-${index}`} src={track.file} label={languageLabel(track.label) || 'Altyazı'} srcLang={track.language} kind="subtitles" default={Boolean(track.default)} />
        ))}
      </video>
      {fsrEnabled && webglSupported && (
        <canvas
          ref={setUpscalerCanvas}
          className={styles.video}
          aria-hidden="true"
          style={{
            ...fitStyle,
            ...(filter ? { filter } : {}),
            pointerEvents: 'none',
          }}
        />
      )}
      <input
        ref={subtitleFile}
        type="file"
        accept=".srt,.vtt,text/vtt"
        hidden
        onChange={(event) => { loadSubtitleFile(event.target.files?.[0]); event.target.value = ''; }}
      />

      {settings.picture.sharpness > 0 && <SharpenFilters />}

      {overlay && <div className={styles.overlaySlot}>{overlay}</div>}

      {previewImage && (
        <div className={styles.artwork} style={{ backgroundImage: `url("${previewImage}")` }} data-hidden={started} aria-hidden="true" />
      )}

      {selectedSubtitle >= 0 && <Subtitles video={video} cues={cues} style={subtitleStyle} delay={subtitleDelay} />}

      <div className={styles.gestures} aria-hidden="true" {...gestures.handlers} />
      <GestureFeedbackView feedback={gestures.feedback} />
      {pill && !gestures.feedback && <div key={pill.key} className={styles.pill} role="status">{pill.text}</div>}

      {showStats && video && !sidePanel && <PlaybackStats video={video} onClose={() => setShowStats(false)} />}

      {returnTime != null && !menuOpen && !scrubbing && !gestures.feedback && (
        <Button
          className={styles.undoSeek}
          variant="secondary"
          size="sm"
          label={`Geri dön · ${formatTime(returnTime)}`}
          onClick={undoSeek}
        />
      )}

      {showPauseInfo && (
        <div className={styles.pauseInfo} aria-live="polite">
          <div className={styles.pauseInfoText}>
            <span className={styles.pauseInfoEyebrow}>Duraklatıldı</span>
            <h2 className={styles.pauseInfoTitle}>{infoTitle}</h2>
            {contentInfo?.subtitle && <p className={styles.pauseInfoSubtitle}>{contentInfo.subtitle}</p>}
            {infoDescription && <p className={styles.pauseInfoDescription}>{infoDescription}</p>}
          </div>
        </div>
      )}

      {loop.a != null && chromeVisible && !menuOpen && (
        <Button
          className={styles.loopBadge}
          variant="secondary"
          size="sm"
          label={loop.b == null ? `B noktasını seç · ${formatTime(loop.a)}` : `${formatTime(loop.a)} – ${formatTime(loop.b)} · Kapat`}
          onClick={cycleLoop}
        />
      )}

      {tipVisible && chromeVisible && !showStats && !pill && loop.a == null && !menuOpen && !isLive && (
        <div className={styles.tip} role="note">
          <span>
            <strong>Boşluk</strong> oynat · <strong>← →</strong> 5 sn · <strong>F</strong> tam ekran · <strong>S</strong> ekran görüntüsü
          </span>
          <IconButton className={styles.control} variant="ghost" size="sm" label="İpucunu kapat" icon={<X weight="bold" />} onClick={() => setTipVisible(false)} />
        </div>
      )}

      {/* Ortadaki büyük düğmeler: başlamadan önce her zaman, sonra kontrollerle birlikte. */}
      {interactive && (
        <div className={styles.center} data-visible={!started || chromeVisible}>
          {started && canSeek && (
            <button type="button" className={`${styles.bigButton} ${styles.stepButton}`} onClick={() => seekBy(-SEEK_STEP)} aria-label="10 saniye geri sar">
              <SeekBackward10Icon size={30} aria-hidden="true" />
            </button>
          )}
          {(!started || !playing || chromeVisible) && (
            <button
              type="button"
              className={`${styles.bigButton} ${started && playing ? styles.hideFine : ''}`}
              data-primary={!started}
              onClick={togglePlay}
              aria-label={playing ? 'Duraklat' : 'Oynat'}
            >
              {playing ? <Pause size={30} weight="fill" aria-hidden="true" /> : <Play size={30} weight="fill" aria-hidden="true" />}
            </button>
          )}
          {started && canSeek && (
            <button type="button" className={`${styles.bigButton} ${styles.stepButton}`} onClick={() => seekBy(SEEK_STEP)} aria-label="10 saniye ileri sar">
              <SeekForward10Icon size={30} aria-hidden="true" />
            </button>
          )}
        </div>
      )}

      {interactive && (
        <div className={styles.chrome} data-visible={chromeVisible}>
          {/* Üst bar yok: içerik ekranı tamamen kaplar; yalnızca kontroller görünürken sol üstte geri düğmesi. */}
          {onBack && (
            <div className={styles.backFloating}>
              <IconButton
                className={styles.control}
                variant="ghost"
                size="lg"
                label="Geri (Esc)"
                tooltip="Geri (Esc)"
                icon={<ArrowLeft />}
                onClick={onBack}
              />
            </div>
          )}
          <div className={styles.bottom}>
            <Transport
              video={chromeVisible && canSeek ? video : null} cinemaMode={!canSeek} onSeek={commitSeek} onScrub={handleScrub}
              marks={sceneMarks} thumbnailSource={thumbnailSource}
            />
            <div className={styles.row}>
              <IconButton
                className={`${styles.control} ${styles.hideTouch}`}
                variant="ghost" size="lg"
                label={playing ? 'Duraklat (K)' : 'Oynat (K)'}
                tooltip={playing ? 'Duraklat (K)' : 'Oynat (K)'}
                icon={playing ? <Pause weight="fill" /> : <Play weight="fill" />}
                onClick={togglePlay}
              />
              {canSeek && (
                <>
                  <IconButton className={`${styles.control} ${styles.hideTouch} ${styles.skipCompact}`} variant="ghost" size="lg" label="10 saniye geri (J)" tooltip="10 saniye geri (J)" icon={<SeekBackward10Icon size={22} />} onClick={() => seekBy(-SEEK_STEP)} />
                  <IconButton className={`${styles.control} ${styles.hideTouch} ${styles.skipCompact}`} variant="ghost" size="lg" label="10 saniye ileri (L)" tooltip="10 saniye ileri (L)" icon={<SeekForward10Icon size={22} />} onClick={() => seekBy(SEEK_STEP)} />
                </>
              )}
              {!isAndroid && (
                <div className={styles.volume}>
                  <IconButton className={styles.control} variant="ghost" size="lg" label={muted ? 'Sesi aç (M)' : 'Sesi kapat (M)'} tooltip={muted ? 'Sesi aç (M)' : 'Sesi kapat (M)'} icon={<VolumeIcon weight="bold" />} onClick={toggleMute} />
                  {CAN_SHAPE_AUDIO && <Slider
                    containerClassName={styles.volumeSlider}
                    label="Ses seviyesi"
                    isLabelHidden
                    valueDisplay="none"
                    min={0}
                    max={100}
                    value={muted ? 0 : volume}
                    formatValue={(value) => `Yüzde ${Math.round(value)}`}
                    onChange={(value: number) => changeVolume(value)}
                  />}
                  {boost > 1 && (
                    <button
                      type="button"
                      className={`${styles.textButton} ${styles.rate} ${styles.boostValue}`}
                      aria-label={`Ses yükseltme ${percentLabel(boost * 100)}; kapatmak için tıklayın`}
                      title="Ses yükseltme (↑ / ↓) · kapatmak için tıklayın"
                      onClick={() => { setBoost(1); flashPill('Ses yükseltme kapalı'); }}
                    >
                      {percentLabel(boost * 100)}
                    </button>
                  )}
                </div>
              )}
              {isLive && video ? <LiveEdge video={video} getSyncPosition={getSyncPosition} /> :
                cinemaMode || isLive ? <span className={styles.live}>CANLI</span> : <TimeText video={chromeVisible ? video : null} />}
              <span className={styles.spacer} />
              {(episodeSections.length > 0 || onEpisodesOpen) && (
                <>
                  {previousEpisode && (
                    <IconButton className={`${styles.control} ${styles.hideCompact}`} variant="ghost" size="lg" label="Önceki bölüm" tooltip="Önceki bölüm" icon={<SkipBack weight="fill" />} isDisabled={Boolean(loadingEpisode)} onClick={() => chooseEpisode(previousEpisode)} />
                  )}
                  {onEpisodesOpen ? (
                    <IconButton className={styles.control} variant="ghost" size="lg" label={panelLabel} tooltip={panelLabel} icon={<Playlist weight="bold" />} onClick={onEpisodesOpen} />
                  ) : (
                    <PlayerSettings label="Bölümler" icon={<Playlist weight="bold" />} sections={episodeSections} onOpenChange={onMenuOpenChange} />
                  )}
                  {nextEpisode && (
                    <IconButton className={`${styles.control} ${styles.skipCompact}`} variant="ghost" size="lg" label="Sonraki bölüm" tooltip="Sonraki bölüm" icon={<SkipForward weight="fill" />} isDisabled={Boolean(loadingEpisode)} isLoading={loadingEpisode === nextEpisode.url} onClick={() => chooseEpisode(nextEpisode)} />
                  )}
                </>
              )}
              <AudioSubtitlePanel
                label="Ses ve altyazılar"
                icon={<ClosedCaptioning weight={selectedSubtitle >= 0 ? 'fill' : 'bold'} />}
                audio={panelAudioSections}
                subtitles={subtitleSection}
                sync={video && selectedSubtitle >= 0 && cues.length ? {
                  video, cues, delay: subtitleDelay,
                  apply: seconds => {
                    setSubtitleDelay(seconds);
                    flashPill(`Altyazı · ${delayLabel(seconds)}`);
                  },
                } : undefined}
                onOpenChange={onMenuOpenChange}
              />
              {!cinemaMode && (
                <PlayerSettings label="Ekran görüntüsü" icon={<Camera weight="bold" />} sections={[screenshotSection]} onOpenChange={onMenuOpenChange} className={styles.hideCompact} />
              )}
              <PlayerSettings label={CAN_SHAPE_AUDIO ? 'Ses ve görüntü' : 'Görüntü'} icon={<SlidersHorizontal weight="bold" />} sections={effectSections} onOpenChange={onMenuOpenChange} />
              <PlayerSettings label="Oynatıcı ayarları" icon={<GearSix weight="bold" />} sections={settingsSections} onOpenChange={onMenuOpenChange} />
              {pipSupported && (
                <IconButton className={`${styles.control} ${styles.hideCompact}`} variant="ghost" size="lg" label={pipActive ? 'Resim içinde resimden çık (P)' : 'Resim içinde resim (P)'} tooltip="Resim içinde resim (P)" icon={<PictureInPicture weight="bold" />} aria-pressed={pipActive} onClick={() => { void togglePictureInPicture(); }} />
              )}
              {remotePlaybackSupported && (
                <IconButton className={`${styles.control} ${styles.hideCompact}`} variant="ghost" size="lg" label="TV veya AirPlay cihazına aktar" tooltip="Cihaza aktar" icon={<Broadcast weight="bold" />} onClick={() => { void openRemotePlayback(); }} />
              )}
              <IconButton
                className={styles.control}
                variant="ghost" size="lg"
                label={fullscreenActive ? 'Tam ekrandan çık (F)' : 'Tam ekran (F)'}
                tooltip={fullscreenActive ? 'Tam ekrandan çık (F)' : 'Tam ekran (F)'}
                icon={fullscreenActive ? <ArrowsIn weight="bold" /> : <ArrowsOut weight="bold" />}
                onClick={() => callbacksRef.current.onFullscreenToggle?.()}
              />
            </div>
          </div>
        </div>
      )}

      {sidePanel && <div className={styles.sidePanel}>{sidePanel}</div>}
      {centerOverlay && <div className={styles.centerOverlay}>{centerOverlay}</div>}

      {(status === 'loading' || status === 'buffering') && (
        <LoadingOverlay
          label={status === 'loading' ? `${media.title || 'Yayın'} yükleniyor` : 'Arabelleğe alınıyor'}
          title={status === 'loading' && !started ? (contentInfo?.title || media.title) : undefined}
          logo={status === 'loading' && !started ? media.logo : undefined}
          detail={status === 'loading' && !started ? `Kaynak hazırlanıyor…${media.sourceLabel ? ` (${media.sourceLabel})` : ''}` : undefined}
        />
      )}
      {status === 'error' && (
        <ErrorOverlay
          message={error || 'Yayın yüklenemedi.'}
          hint="Sorun sürerse sayfayı yenileyin ya da başka bir kaynak seçin."
          onRetry={retryPlayback}
        />
      )}
    </div>
  );
});

HlsPlayer.displayName = 'HlsPlayer';
export default HlsPlayer;
