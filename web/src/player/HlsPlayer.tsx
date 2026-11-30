import { useSettings } from '../settings';
import {
  forwardRef, memo, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState,
} from 'react';
import type { CSSProperties } from 'react';
import type Hls from 'hls.js';
import { IconButton } from '@astryxdesign/core/IconButton';
import { Slider } from '@astryxdesign/core/Slider';
import {
  ArrowsIn, ArrowsOut, Broadcast, ClosedCaptioning, FastForward, GearSix, Pause, PictureInPicture,
  Play, Playlist, Rewind, SkipBack, SkipForward, SpeakerHigh, SpeakerLow, SpeakerSlash,
} from '@phosphor-icons/react';
import type { AudioTrackInfo, Episode, HlsPlayerProps, PlayerHandle, SubtitleTrack } from './player.types.ts';
import PlayerTimeline from './PlayerTimeline.tsx';
import PlayerSettings from './PlayerSettings.tsx';
import type { SettingsSection } from './PlayerSettings.tsx';
import { ErrorOverlay, GestureFeedbackView, LoadingOverlay } from './PlayerOverlays.tsx';
import { useAutoHide } from './useAutoHide.ts';
import { usePlayerGestures } from './usePlayerGestures.ts';
import {
  ARROW_SEEK_STEP, PLAYBACK_RATES, SEEK_STEP, TIME_REPORT_INTERVAL, clamp, cueAt, finiteOr, formatTime,
  isTypingTarget, languageLabel, needsVideoElementFullscreen, parseWebVTT, rateLabel, readStorage, writeStorage,
} from './playerUtils.ts';
import type { SubtitleCue } from './playerUtils.ts';
import { SeekBackward10Icon, SeekForward10Icon } from './SeekIcons.tsx';
import { isAndroid } from '../tv.ts';
import styles from './player.module.css';

/* ---------------------------------------------------------------- ayarlar */

const RATE_KEY = 'ozgurceizle:playback-rate';
const SUBTITLE_STYLE_KEY = 'ozgurceizle:subtitle-style';

interface SubtitleStyle { size: number; color: string; background: number; position: number; bold: boolean }
const DEFAULT_SUBTITLE_STYLE: SubtitleStyle = { size: 100, color: 'white', background: 62, position: 18, bold: true };
/** Altyazı renkleri tema token'larına eşlenir; eski kayıtlı hex değerleri de tanınır. */
const SUBTITLE_COLORS: Record<string, { label: string; css: string }> = {
  white: { label: 'Beyaz', css: 'var(--color-text-primary)' },
  yellow: { label: 'Sarı', css: 'var(--color-text-yellow)' },
  cyan: { label: 'Mavi', css: 'var(--color-text-cyan)' },
};
const LEGACY_COLORS: Record<string, string> = { '#ffffff': 'white', '#ffe66d': 'yellow', '#8de8ff': 'cyan' };

function savedSubtitleStyle(): SubtitleStyle {
  return readStorage<SubtitleStyle>(SUBTITLE_STYLE_KEY, (raw) => {
    const value = JSON.parse(raw) as Partial<SubtitleStyle> | null;
    if (!value || typeof value !== 'object') return undefined;
    const merged = { ...DEFAULT_SUBTITLE_STYLE, ...value };
    merged.color = LEGACY_COLORS[merged.color] ?? (SUBTITLE_COLORS[merged.color] ? merged.color : 'white');
    return merged;
  }, DEFAULT_SUBTITLE_STYLE);
}

function savedPlaybackRate(): number {
  return readStorage(RATE_KEY, (raw) => {
    const value = Number(raw);
    return (PLAYBACK_RATES as readonly number[]).includes(value) ? value : undefined;
  }, 1);
}

type Status = 'loading' | 'ready' | 'buffering' | 'error';

type WebkitVideo = HTMLVideoElement & {
  webkitPresentationMode?: string;
  webkitShowPlaybackTargetPicker?: () => void;
  remote?: { prompt?: () => Promise<void> };
};

/* ------------------------------------------------------ alt bileşenler */

interface ClockState { time: number; duration: number; buffered: number }

/**
 * Videonun saatini yalnızca bu alt bileşenler dinler; ana oynatıcı her
 * `timeupdate`'te yeniden çizilmez.
 */
function useVideoClock(video: HTMLVideoElement | null): ClockState {
  const [clock, setClock] = useState<ClockState>({ time: 0, duration: 0, buffered: 0 });
  useEffect(() => {
    if (!video) return undefined;
    const read = () => {
      let buffered = 0;
      for (let index = 0; index < video.buffered.length; index += 1) buffered = Math.max(buffered, video.buffered.end(index));
      const next = { time: video.currentTime || 0, duration: finiteOr(video.duration), buffered };
      setClock((prev) => (
        Math.abs(prev.time - next.time) < 0.2 && prev.duration === next.duration && Math.abs(prev.buffered - next.buffered) < 0.5
          ? prev : next
      ));
    };
    const events = ['timeupdate', 'durationchange', 'progress', 'seeking', 'seeked', 'loadedmetadata', 'emptied'] as const;
    events.forEach((name) => video.addEventListener(name, read));
    read();
    return () => events.forEach((name) => video.removeEventListener(name, read));
  }, [video]);
  return clock;
}

const Transport = memo(function Transport({
  video, cinemaMode, onSeek, onScrub,
}: { video: HTMLVideoElement | null; cinemaMode: boolean; onSeek: (time: number) => void; onScrub: (time: number | null) => void }) {
  const clock = useVideoClock(video);
  if (cinemaMode) return null;
  return <PlayerTimeline currentTime={clock.time} duration={clock.duration} buffered={clock.buffered} onSeek={onSeek} onScrub={onScrub} />;
});

const TimeText = memo(function TimeText({ video }: { video: HTMLVideoElement | null }) {
  const { time, duration } = useVideoClock(video);
  return (
    <span className={styles.time}>
      <strong>{formatTime(time)}</strong> / {formatTime(duration)}
    </span>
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
  extraSections,
  onPlaybackError,
  startAt = 0,
  startAtFraction = 0,
}, ref) => {
  const wrapperRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [video, setVideo] = useState<HTMLVideoElement | null>(null);
  const attachVideo = useCallback((element: HTMLVideoElement | null) => { videoRef.current = element; setVideo(element); }, []);

  /* Ses dengeleme (Ayarlar): kaynaklar arası seviye farkını sıkıştırıcıyla yumuşatır.
     Bir video öğesi Web Audio'ya bir kez bağlanabildiği için zincir ilk açılışta
     kurulur, kapatınca sıkıştırıcı atlanır. */
  const {normalizeVolume} = useSettings();
  const audioGraph = useRef<{ video: HTMLVideoElement; ctx: AudioContext; source: MediaElementAudioSourceNode; chain: AudioNode; makeup: GainNode; analyser: AnalyserNode } | null>(null);
  useEffect(() => {
    // Ses dengeleme ya da giriş jeneriği analizi istendiğinde zincir kurulur.
    if (!video || (!normalizeVolume && !analyseAudio && audioGraph.current?.video !== video)) return;
    try {
      if (audioGraph.current?.video !== video) {
        const ctx = new AudioContext();
        const source = ctx.createMediaElementSource(video);
        const compressor = ctx.createDynamicsCompressor();
        compressor.threshold.value = -28;
        compressor.knee.value = 24;
        compressor.ratio.value = 6;
        compressor.attack.value = 0.005;
        compressor.release.value = 0.25;
        const makeup = ctx.createGain();
        makeup.gain.value = 1.6;
        compressor.connect(makeup);
        // Analiz düğümü yolun üstünde: ses ondan geçerek çıkışa gider (çekilmesi garanti).
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 2048;
        analyser.smoothingTimeConstant = 0;
        source.connect(analyser);
        audioGraph.current = { video, ctx, source: source, chain: compressor, makeup, analyser };
      }
      const graph = audioGraph.current!;
      graph.analyser.disconnect();
      graph.makeup.disconnect();
      if (normalizeVolume) {
        graph.analyser.connect(graph.chain);
        graph.makeup.connect(graph.ctx.destination);
      } else {
        graph.analyser.connect(graph.ctx.destination);
      }
      void graph.ctx.resume();
    } catch {
      /* Web Audio yok ya da öğe başka bir bağlamda */
    }
  }, [video, normalizeVolume, analyseAudio]);
  const hlsRef = useRef<Hls | null>(null);
  const recoveryTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const recoveryRef = useRef({ network: 0, media: 0 });
  const lastSubtitleRef = useRef(0);
  const statusRef = useRef<Status>('loading');
  const callbacksRef = useRef({ onStateChange, onTimeUpdate, onReady, onSeek, onEnded, onNativeFullscreenChange, onFullscreenToggle, onPlaybackError });
  callbacksRef.current = { onStateChange, onTimeUpdate, onReady, onSeek, onEnded, onNativeFullscreenChange, onFullscreenToggle, onPlaybackError };
  const startAtRef = useRef(startAt);
  startAtRef.current = startAt;
  const startFractionRef = useRef(startAtFraction);
  startFractionRef.current = startAtFraction;

  const [status, setStatusState] = useState<Status>('loading');
  const setStatus = useCallback((next: Status) => { statusRef.current = next; setStatusState(next); }, []);
  const [error, setError] = useState('');
  const [playing, setPlaying] = useState(false);
  const [started, setStarted] = useState(false);
  const [volume, setVolumeState] = useState(80);
  const [muted, setMuted] = useState(false);
  const [qualityLevels, setQualityLevels] = useState<Array<{ index: number; label: string }>>([]);
  const [availableAudioTracks, setAvailableAudioTracks] = useState<AudioTrackInfo[]>([]);
  const [selectedQuality, setSelectedQuality] = useState(-1);
  const [selectedAudio, setSelectedAudio] = useState(0);
  const [selectedSubtitle, setSelectedSubtitle] = useState(-1);
  const [cues, setCues] = useState<SubtitleCue[]>([]);
  const [subtitleStyle, setSubtitleStyle] = useState<SubtitleStyle>(DEFAULT_SUBTITLE_STYLE);
  /* Altyazı sesle kaymışsa düzeltmek için (saniye); her yayın için ayrı, kaydedilmez. */
  const [subtitleDelay, setSubtitleDelay] = useState(0);
  const [playbackRate, setPlaybackRateState] = useState(1);
  const [boosting, setBoosting] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [scrubbing, setScrubbing] = useState(false);
  const [pipActive, setPipActive] = useState(false);
  const [pipSupported, setPipSupported] = useState(false);
  const [remotePlaybackSupported, setRemotePlaybackSupported] = useState(false);
  const [retryNonce, setRetryNonce] = useState(0);

  /* localStorage yalnızca istemcide okunur (SSR uyumsuzluğu olmasın). */
  useEffect(() => {
    setSubtitleStyle(savedSubtitleStyle());
    setPlaybackRateState(savedPlaybackRate());
  }, []);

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

  const commitSeek = useCallback((seconds: number) => {
    const element = videoRef.current;
    if (!element) return;
    const total = Number.isFinite(element.duration) ? element.duration : Number.MAX_SAFE_INTEGER;
    const next = clamp(Number(seconds) || 0, 0, total);
    element.currentTime = next;
    callbacksRef.current.onSeek?.(next);
    showChrome();
  }, [showChrome]);

  const changePlaybackRate = useCallback((value: number) => {
    const rate = (PLAYBACK_RATES as readonly number[]).includes(value) ? value : 1;
    if (videoRef.current) {
      videoRef.current.playbackRate = rate;
      videoRef.current.preservesPitch = true;
    }
    setPlaybackRateState(rate);
    writeStorage(RATE_KEY, String(rate));
  }, []);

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
    recoveryRef.current = { network: 0, media: 0 };
    setError('');
    setStatus('loading');
    setRetryNonce((value) => value + 1);
  }, [setStatus]);

  const selectSubtitle = useCallback((index: number) => {
    if (index >= 0) lastSubtitleRef.current = index;
    setSelectedSubtitle(index);
  }, []);

  /* Dışarıdan altyazı: bilgisayardaki .srt / .vtt dosyası bu oynatmaya eklenir. */
  const [localTracks, setLocalTracks] = useState<SubtitleTrack[]>([]);
  const subtitleFile = useRef<HTMLInputElement | null>(null);
  const subtitleTracks = useMemo(() => [...(media.tracks || []), ...localTracks], [media.tracks, localTracks]);
  const loadSubtitleFile = useCallback((file: File | undefined) => {
    if (!file) return;
    void file.text().then((raw) => {
      const text = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
      const vtt = text.trimStart().startsWith('WEBVTT')
        ? text
        : `WEBVTT\n\n${text.replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2')}`;
      const url = URL.createObjectURL(new Blob([vtt], { type: 'text/vtt' }));
      const label = file.name.replace(/\.(srt|vtt)$/i, '');
      setLocalTracks((list) => {
        const next = [...list, { file: url, label, language: 'tr' }];
        const index = (media.tracks?.length ?? 0) + next.length - 1;
        window.setTimeout(() => selectSubtitle(index), 50);
        return next;
      });
    });
  }, [media.tracks, selectSubtitle]);
  const toggleSubtitles = useCallback(() => {
    if (!subtitleTracks.length) return;
    selectSubtitle(selectedSubtitle >= 0 ? -1 : Math.min(lastSubtitleRef.current, subtitleTracks.length - 1));
  }, [selectSubtitle, selectedSubtitle, subtitleTracks.length]);

  const selectAudio = useCallback((index: number) => {
    if (!Number.isInteger(index) || index < 0) return;
    if (hlsRef.current) hlsRef.current.audioTrack = index;
    setSelectedAudio(index);
  }, []);

  const selectQuality = useCallback((index: number) => {
    setSelectedQuality(index);
    if (hlsRef.current) hlsRef.current.currentLevel = index;
  }, []);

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
      if (videoRef.current && Number.isFinite(seconds)) videoRef.current.currentTime = seconds;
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
  }), [applyOutputVolume, changePlaybackRate, pause, play, playbackRate, qualityLevels, selectAudio, selectSubtitle, togglePictureInPicture, volume]);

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
      if (total > 0 && time >= 0 && time <= total) {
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
      if (statusRef.current === 'loading' || statusRef.current === 'buffering') {
        const message = 'Yayın yüklenemedi. İnternet bağlantınızı kontrol edip yeniden deneyin.';
        setError(message);
        setStatus('error');
        callbacksRef.current.onPlaybackError?.(message);
      }
    };
    const onVolume = () => { setMuted(video.muted); };
    const onEndedEvent = () => {
      setPlaying(false);
      report(true);
      callbacksRef.current.onEnded?.();
    };

    /* iOS yerel tam ekranı: kendi altyazı katmanımız orada görünmez, yerel izi aç. */
    const showNativeTrack = (showing: boolean) => {
      Array.from(video.textTracks).forEach((track) => {
        if (track.mode !== 'disabled') track.mode = showing ? 'showing' : 'hidden';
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
  }, [setStatus, video]);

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

    let cancelled = false;
    const ready = () => {
      if (cancelled) return;
      setStatus('ready');
      if (startAtRef.current > 1) {
        try { element.currentTime = startAtRef.current; } catch { /* meta veri hazır değil */ }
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
          const retry = () => { if (!cancelled && jump()) element.removeEventListener('durationchange', retry); };
          element.addEventListener('durationchange', retry);
        }
      }
      /* Özgürce İzle: kaynak seçilince kullanıcı bekletilmeden oynatma başlar. */
      element.play().catch(() => {});
      callbacksRef.current.onReady?.();
    };
    const fail = (message: string) => {
      if (cancelled) return;
      setError(message);
      setStatus('error');
      callbacksRef.current.onPlaybackError?.(message);
    };

    /* Doğrudan dosya bağlantısı (MP4/WebM): hls.js'e gerek yok, tarayıcı oynatır. */
    if (media.format === 'file') {
      const onFileError = () => fail('Video dosyası açılamadı. Bağlantının herkese açık ve doğrudan bir video dosyası (.mp4, .webm) olduğundan emin olun.');
      element.addEventListener('loadedmetadata', ready, { once: true });
      element.addEventListener('error', onFileError, { once: true });
      element.src = media.playbackUrl;
      return () => {
        cancelled = true;
        element.removeEventListener('loadedmetadata', ready);
        element.removeEventListener('error', onFileError);
        element.removeAttribute('src');
        element.load();
      };
    }

    /* hls.js ~400 KB; yalnızca gerçekten bir yayın açıldığında indirilir. */
    import('hls.js').then(({ default: HlsClass }) => {
      if (cancelled) return;
      if (HlsClass.isSupported()) {
        /* Özgürce İzle: the local proxy reads segments ahead, so a deeper
           buffer fills fast and rides out slow CDN moments without stalling.
           Low-memory devices (TV boxes, phones) keep a smaller window. */
        const lowMemory = ((navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 8) <= 2;
        const loadPolicy = {
          default: {
            maxTimeToFirstByteMs: 12_000,
            maxLoadTimeMs: 60_000,
            timeoutRetry: { maxNumRetry: 4, retryDelayMs: 0, maxRetryDelayMs: 0 },
            errorRetry: { maxNumRetry: 6, retryDelayMs: 500, maxRetryDelayMs: 4_000, backoff: 'exponential' as const },
          },
        };
        const hls = new HlsClass({
          enableWorker: true,
          lowLatencyMode: false,
          abrEwmaDefaultEstimate: 6_000_000,
          testBandwidth: true,
          backBufferLength: lowMemory ? 15 : 45,
          maxBufferLength: lowMemory ? 40 : 90,
          maxMaxBufferLength: lowMemory ? 60 : 180,
          maxBufferSize: (lowMemory ? 60 : 160) * 1000 * 1000,
          maxBufferHole: 0.5,
          nudgeMaxRetry: 6,
          highBufferWatchdogPeriod: 2,
          capLevelToPlayerSize: false,
          startFragPrefetch: true,
          progressive: true,
          fragLoadPolicy: loadPolicy,
          playlistLoadPolicy: loadPolicy,
          keyLoadPolicy: loadPolicy,
        });
        hlsRef.current = hls;
        hls.loadSource(media.playbackUrl);
        hls.attachMedia(element);
        hls.on(HlsClass.Events.MANIFEST_PARSED, (_event, data) => {
          setQualityLevels((data.levels || []).map((level, index) => ({
            index,
            label: level.height ? `${level.height}p` : `${Math.round((level.bitrate || 0) / 1000)} kbps`,
          })));
          ready();
        });
        hls.on(HlsClass.Events.AUDIO_TRACK_SWITCHED, (_event, data) => setSelectedAudio(data.id));
        hls.on(HlsClass.Events.FRAG_LOADED, () => { recoveryRef.current.network = 0; });
        hls.on(HlsClass.Events.AUDIO_TRACKS_UPDATED, (_event, data) => {
          const tracks = (data.audioTracks || []).map((track, index) => ({
            id: track.id,
            name: track.name,
            lang: track.lang,
            label: track.name || track.lang || `Ses ${index + 1}`,
          }));
          if (tracks.length) setAvailableAudioTracks(tracks);
        });
        hls.on(HlsClass.Events.ERROR, (_event, data) => {
          if (!data.fatal) return;
          if (data.type === HlsClass.ErrorTypes.NETWORK_ERROR && recoveryRef.current.network < 3) {
            recoveryRef.current.network += 1;
            setStatus('buffering');
            clearTimeout(recoveryTimerRef.current);
            recoveryTimerRef.current = setTimeout(() => hls.startLoad(), 450 * recoveryRef.current.network);
            return;
          }
          if (data.type === HlsClass.ErrorTypes.MEDIA_ERROR && recoveryRef.current.media < 2) {
            recoveryRef.current.media += 1;
            hls.recoverMediaError();
            return;
          }
          hls.stopLoad();
          fail(data.type === HlsClass.ErrorTypes.NETWORK_ERROR
            ? 'Yayına ulaşılamıyor. Bağlantınızı kontrol edip yeniden deneyin.'
            : 'Yayın oynatılırken bir sorun oluştu. Yeniden deneyebilirsiniz.');
        });
      } else if (element.canPlayType('application/vnd.apple.mpegurl')) {
        element.addEventListener('loadedmetadata', ready, { once: true });
        element.src = media.playbackUrl;
      } else {
        fail('Bu tarayıcı bu yayın türünü oynatamıyor. Güncel Chrome, Safari ya da Firefox ile deneyin.');
      }
    }).catch(() => fail('Oynatıcı yüklenemedi. Bağlantınızı kontrol edip sayfayı yenileyin.'));

    return () => {
      cancelled = true;
      clearTimeout(recoveryTimerRef.current);
      element.removeEventListener('loadedmetadata', ready);
      hlsRef.current?.destroy();
      hlsRef.current = null;
      element.removeAttribute('src');
      element.load();
    };
    // `tracks` bilerek bağımlılık değil: oda güncellemesi yeni dizi getirse de yayın yeniden yüklenmesin.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [media.format, media.playbackUrl, retryNonce, setStatus]);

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
    const trackInfo = selectedSubtitle >= 0 ? media.tracks?.[selectedSubtitle] : undefined;
    if (!trackInfo?.file) { setCues([]); return undefined; }

    const controller = new AbortController();
    fetch(trackInfo.file, { signal: controller.signal })
      .then((res) => (res.ok ? res.text() : ''))
      .then((vttText) => { if (vttText) setCues(parseWebVTT(vttText).sort((a, b) => a.start - b.start)); })
      .catch(() => { if (!controller.signal.aborted) setCues([]); });
    return () => { controller.abort(); setCues([]); };
  }, [media.playbackUrl, media.tracks, selectedSubtitle]);

  /* ----------------------------------------------------- klavye kısayolları */

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
      if (isTypingTarget(event.target)) return;
      const target = event.target as Element | null;
      const onControl = Boolean(target?.closest?.('button, a, [role="slider"], [role="menuitem"]'));
      const key = event.key.toLocaleLowerCase('tr-TR');
      if (onControl && (key === ' ' || key === 'enter')) return;
      const element = videoRef.current;
      const now = element?.currentTime || 0;
      let handled = true;

      if (key === ' ' || key === 'k') togglePlay();
      else if (key === 'arrowleft' && !cinemaMode && !onControl) commitSeek(now - ARROW_SEEK_STEP);
      else if (key === 'arrowright' && !cinemaMode && !onControl) commitSeek(now + ARROW_SEEK_STEP);
      else if (key === 'j' && !cinemaMode) commitSeek(now - SEEK_STEP);
      else if (key === 'l' && !cinemaMode) commitSeek(now + SEEK_STEP);
      else if (key === 'arrowup' && !onControl) changeVolume(volume + 5);
      else if (key === 'arrowdown' && !onControl) changeVolume(volume - 5);
      else if (key === 'm') toggleMute();
      else if (key === 'f') callbacksRef.current.onFullscreenToggle?.();
      else if (key === 'p' && pipSupported) void togglePictureInPicture();
      else if (key === 'c' && subtitleTracks.length) toggleSubtitles();
      else if (/^[0-9]$/.test(key) && !cinemaMode && element && Number.isFinite(element.duration)) commitSeek(element.duration * (Number(key) / 10));
      else if ((event.key === '>' || event.key === '.') && !cinemaMode) {
        const index = Math.min(PLAYBACK_RATES.length - 1, PLAYBACK_RATES.findIndex((rate) => rate >= playbackRate) + 1);
        changePlaybackRate(PLAYBACK_RATES[index] ?? 1);
      } else if ((event.key === '<' || event.key === ',') && !cinemaMode) {
        const index = Math.max(0, PLAYBACK_RATES.findIndex((rate) => rate >= playbackRate) - 1);
        changePlaybackRate(PLAYBACK_RATES[index] ?? 1);
      } else handled = false;

      if (handled) {
        event.preventDefault();
        showChrome();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    changePlaybackRate, changeVolume, cinemaMode, commitSeek, pipSupported, playbackRate,
    showChrome, subtitleTracks.length, toggleMute, togglePictureInPicture, togglePlay, toggleSubtitles, volume,
  ]);

  /* ------------------------------------------------- işletim sistemi medya paneli */

  useEffect(() => {
    if (!('mediaSession' in navigator)) return undefined;
    const artwork = contentInfo?.poster || media.poster || contentInfo?.backdrop || media.backdrop;
    try {
      if ('MediaMetadata' in window) {
        navigator.mediaSession.metadata = new MediaMetadata({
          title: media.title || contentInfo?.title || 'Özgürce İzle',
          artist: 'Özgürce İzle',
          album: contentInfo?.title || 'Özgürce İzle',
          artwork: artwork ? [{ src: artwork }] : [],
        });
      }
      navigator.mediaSession.setActionHandler('play', play);
      navigator.mediaSession.setActionHandler('pause', cinemaMode ? null : pause);
      navigator.mediaSession.setActionHandler('seekbackward', cinemaMode ? null : (details) => commitSeek((videoRef.current?.currentTime || 0) - (details.seekOffset || SEEK_STEP)));
      navigator.mediaSession.setActionHandler('seekforward', cinemaMode ? null : (details) => commitSeek((videoRef.current?.currentTime || 0) + (details.seekOffset || SEEK_STEP)));
      navigator.mediaSession.setActionHandler('seekto', cinemaMode ? null : (details) => commitSeek(details.seekTime ?? 0));
    } catch { /* bu tarayıcı eylemi desteklemiyor */ }

    return () => {
      for (const action of ['play', 'pause', 'seekbackward', 'seekforward', 'seekto'] as const) {
        try { navigator.mediaSession.setActionHandler(action, null); } catch { /* desteklenmiyor */ }
      }
    };
  }, [cinemaMode, commitSeek, contentInfo?.backdrop, contentInfo?.poster, contentInfo?.title, media.backdrop, media.poster, media.title, pause, play]);

  /* ---------------------------------------------------------------- jestler */

  const gestures = usePlayerGestures({
    enabled: status === 'ready' || status === 'buffering',
    canSeek: !cinemaMode,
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
      id: 'subtitle', label: 'Altyazı', value: String(selectedSubtitle),
      options: [
        { value: '-1', label: 'Kapalı' },
        ...subtitleTracks.map((track, index) => ({ value: String(index), label: languageLabel(track.label) })),
        { value: 'file', label: 'Dosyadan yükle…', description: '.srt ya da .vtt' },
      ],
      onChange: (value) => (value === 'file' ? subtitleFile.current?.click() : selectSubtitle(Number(value))),
    });
    if (audioTracks.length > 1) {
      sections.push({
        id: 'audio', label: 'Ses / dublaj', value: String(selectedAudio),
        options: audioTracks.map((track, index) => ({ value: String(index), label: languageLabel(track.label || track.name || track.lang) })),
        onChange: (value) => selectAudio(Number(value)),
      });
    }
    if (!cinemaMode) {
      sections.push({
        id: 'speed', label: 'Oynatma hızı', value: String(playbackRate),
        options: PLAYBACK_RATES.map((rate) => ({ value: String(rate), label: rateLabel(rate) })),
        onChange: (value) => changePlaybackRate(Number(value)),
      });
    }
    if (selectedSubtitle >= 0) {
      const set = (patch: Partial<SubtitleStyle>) => setSubtitleStyle((style) => ({ ...style, ...patch }));
      sections.push(
        {
          id: 'sub-delay', label: 'Altyazı zamanlaması', value: String(subtitleDelay),
          options: [-5, -3, -2, -1, -0.5, 0, 0.5, 1, 2, 3, 5].map((sec) => ({
            value: String(sec),
            label: sec === 0 ? 'Normal' : `${Math.abs(sec).toLocaleString('tr-TR')} sn ${sec > 0 ? 'geç' : 'erken'}`,
            description: sec > 0 ? 'Altyazı sesten önce geliyorsa' : sec < 0 ? 'Altyazı sesten sonra geliyorsa' : undefined,
          })),
          onChange: (value) => setSubtitleDelay(Number(value)),
        },
        {
          id: 'sub-size', label: 'Altyazı boyutu', value: String(subtitleStyle.size),
          options: [[85, 'Küçük'], [100, 'Normal'], [125, 'Büyük'], [150, 'Çok büyük']].map(([value, label]) => ({ value: String(value), label: String(label) })),
          onChange: (value) => set({ size: Number(value) }),
        },
        {
          id: 'sub-bg', label: 'Altyazı arka planı', value: String(subtitleStyle.background),
          options: [[0, 'Yok'], [35, 'Hafif'], [62, 'Koyu'], [85, 'Çok koyu']].map(([value, label]) => ({ value: String(value), label: String(label) })),
          onChange: (value) => set({ background: Number(value) }),
        },
        {
          id: 'sub-position', label: 'Altyazı konumu', value: String(subtitleStyle.position),
          options: [[10, 'Alt'], [18, 'Orta'], [28, 'Üst']].map(([value, label]) => ({ value: String(value), label: String(label) })),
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
    audioTracks, changePlaybackRate, cinemaMode, extraSections, playbackRate, qualityLevels, selectAudio, selectQuality,
    selectSubtitle, selectedAudio, selectedQuality, selectedSubtitle, subtitleStyle, subtitleTracks, subtitleDelay,
  ]);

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

  return (
    <div
      ref={wrapperRef}
      className={styles.surface}
      tabIndex={-1}
      aria-label={`${media.title || 'Video'} oynatıcısı`}
      data-fullscreen={fullscreenActive}
      data-controls={chromeVisible}
      data-idle={interactive && started && playing && !chrome.visible}
      onPointerMove={(event) => { if (event.pointerType === 'mouse') chrome.show(); }}
      onMouseLeave={() => { if (playing && !menuOpen) chrome.hide(); }}
      onFocus={chrome.show}
    >
      <video
        ref={attachVideo}
        className={styles.video}
        poster={previewImage || undefined}
        playsInline
        preload="auto"
        crossOrigin="anonymous"
        x-webkit-airplay="allow"
        tabIndex={-1}
      >
        {subtitleTracks.map((track, index) => (
          <track key={`${track.file}-${index}`} src={track.file} label={languageLabel(track.label) || 'Altyazı'} srcLang={track.language} kind="subtitles" default={Boolean(track.default)} />
        ))}
      </video>
      <input
        ref={subtitleFile}
        type="file"
        accept=".srt,.vtt,text/vtt"
        hidden
        onChange={(event) => { loadSubtitleFile(event.target.files?.[0]); event.target.value = ''; }}
      />

      {overlay && <div className={styles.overlaySlot}>{overlay}</div>}

      {previewImage && (
        <div className={styles.artwork} style={{ backgroundImage: `url("${previewImage}")` }} data-hidden={started} aria-hidden="true" />
      )}

      {selectedSubtitle >= 0 && <Subtitles video={video} cues={cues} style={subtitleStyle} delay={subtitleDelay} />}

      <div className={styles.gestures} aria-hidden="true" {...gestures.handlers} />
      <GestureFeedbackView feedback={gestures.feedback} />

      {/* Ortadaki büyük düğmeler: başlamadan önce her zaman, sonra kontrollerle birlikte. */}
      {interactive && (
        <div className={styles.center} data-visible={!started || chromeVisible}>
          {started && !cinemaMode && (
            <button type="button" className={`${styles.bigButton} ${styles.stepButton}`} onClick={() => commitSeek((videoRef.current?.currentTime || 0) - SEEK_STEP)} aria-label="10 saniye geri sar">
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
          {started && !cinemaMode && (
            <button type="button" className={`${styles.bigButton} ${styles.stepButton}`} onClick={() => commitSeek((videoRef.current?.currentTime || 0) + SEEK_STEP)} aria-label="10 saniye ileri sar">
              <SeekForward10Icon size={30} aria-hidden="true" />
            </button>
          )}
        </div>
      )}

      {interactive && (
        <div className={styles.chrome} data-visible={chromeVisible}>
          {/* Üst bar yok: içerik adı ve marka rozeti videonun üstünü kapatıyordu. */}
          <div className={styles.bottom}>
            <Transport video={video} cinemaMode={cinemaMode} onSeek={commitSeek} onScrub={(time) => setScrubbing(time != null)} />
            <div className={styles.row}>
              <IconButton
                className={`${styles.control} ${styles.hideTouch}`}
                variant="ghost" size="lg"
                label={playing ? 'Duraklat (K)' : 'Oynat (K)'}
                tooltip={playing ? 'Duraklat (K)' : 'Oynat (K)'}
                icon={playing ? <Pause weight="fill" /> : <Play weight="fill" />}
                onClick={togglePlay}
              />
              {!cinemaMode && (
                <>
                  <IconButton className={`${styles.control} ${styles.hideTouch}`} variant="ghost" size="lg" label="10 saniye geri (J)" tooltip="10 saniye geri (J)" icon={<SeekBackward10Icon size={22} />} onClick={() => commitSeek((videoRef.current?.currentTime || 0) - SEEK_STEP)} />
                  <IconButton className={`${styles.control} ${styles.hideTouch}`} variant="ghost" size="lg" label="10 saniye ileri (L)" tooltip="10 saniye ileri (L)" icon={<SeekForward10Icon size={22} />} onClick={() => commitSeek((videoRef.current?.currentTime || 0) + SEEK_STEP)} />
                </>
              )}
              {!isAndroid && (
                <div className={styles.volume}>
                  <IconButton className={styles.control} variant="ghost" size="lg" label={muted ? 'Sesi aç (M)' : 'Sesi kapat (M)'} tooltip={muted ? 'Sesi aç (M)' : 'Sesi kapat (M)'} icon={<VolumeIcon weight="bold" />} onClick={toggleMute} />
                  <Slider
                    containerClassName={styles.volumeSlider}
                    label="Ses seviyesi"
                    isLabelHidden
                    valueDisplay="none"
                    min={0}
                    max={100}
                    value={muted ? 0 : volume}
                    formatValue={(value) => `Yüzde ${Math.round(value)}`}
                    onChange={(value: number) => changeVolume(value)}
                  />
                </div>
              )}
              {cinemaMode ? <span className={styles.live}>CANLI</span> : <TimeText video={video} />}
              <span className={styles.spacer} />
              {episodeSections.length > 0 && (
                <>
                  {previousEpisode && (
                    <IconButton className={`${styles.control} ${styles.hideCompact}`} variant="ghost" size="lg" label="Önceki bölüm" tooltip="Önceki bölüm" icon={<SkipBack weight="fill" />} isDisabled={Boolean(loadingEpisode)} onClick={() => chooseEpisode(previousEpisode)} />
                  )}
                  <PlayerSettings label="Bölümler" icon={<Playlist weight="bold" />} sections={episodeSections} onOpenChange={onMenuOpenChange} />
                  {nextEpisode && (
                    <IconButton className={styles.control} variant="ghost" size="lg" label="Sonraki bölüm" tooltip="Sonraki bölüm" icon={<SkipForward weight="fill" />} isDisabled={Boolean(loadingEpisode)} isLoading={loadingEpisode === nextEpisode.url} onClick={() => chooseEpisode(nextEpisode)} />
                  )}
                </>
              )}
              {subtitleTracks.length > 0 && (
                <IconButton
                  className={styles.control}
                  variant="ghost" size="lg"
                  label={selectedSubtitle >= 0 ? 'Altyazıyı kapat (C)' : 'Altyazıyı aç (C)'}
                  tooltip={selectedSubtitle >= 0 ? 'Altyazıyı kapat (C)' : 'Altyazıyı aç (C)'}
                  icon={<ClosedCaptioning weight={selectedSubtitle >= 0 ? 'fill' : 'bold'} />}
                  aria-pressed={selectedSubtitle >= 0}
                  onClick={toggleSubtitles}
                />
              )}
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

      {(status === 'loading' || status === 'buffering') && (
        <LoadingOverlay label={status === 'loading' ? `${media.title || 'Yayın'} yükleniyor` : 'Arabelleğe alınıyor'} />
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
