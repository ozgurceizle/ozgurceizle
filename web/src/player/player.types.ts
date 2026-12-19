/**
 * Oynatıcı sözleşmesi — birlikteizle'nin `player.types.ts` dosyasından,
 * Özgürce İzle için izleme odası (soket, YouTube, ekran paylaşımı) kısımları
 * çıkarılarak sadeleştirildi.
 */
import type { ReactNode } from 'react';
import type { SettingsSection } from './PlayerSettings.tsx';

export interface SubtitleTrack {
  file: string;
  label: string;
  language?: string;
  default?: boolean;
}

export interface ContentInfo {
  title: string;
  poster?: string;
  backdrop?: string;
  type?: 'movie' | 'series';
  /** Özgürce İzle: duraklatınca bilgi ekranında başlığın altı (ör. "1. Sezon 3. Bölüm · Adı"). */
  subtitle?: string;
  /** Özgürce İzle: duraklatınca bilgi ekranındaki kısa açıklama. */
  description?: string;
  episodes?: Array<{ title: string; url: string; season?: number; episode?: number }>;
}

export interface Media {
  sourceUrl: string;
  playbackUrl: string;
  title: string;
  poster: string;
  backdrop?: string;
  /** Yükleme ekranında başlık yerine gösterilen logo. */
  logo?: string;
  /** Yükleme ekranında "Kaynak hazırlanıyor… (ad)" için. */
  sourceLabel?: string;
  tracks: SubtitleTrack[];
  audioTracks?: AudioTrackInfo[];
  /** Doğrudan dosya (MP4/WebM) ise 'file'; yoksa HLS. */
  format?: 'file';
}

export type FullscreenMode = 'native' | 'video-native' | 'fallback' | null;

export type Episode = NonNullable<ContentInfo['episodes']>[number];

export interface AudioTrackInfo {
  id?: number;
  name?: string;
  lang?: string;
  label?: string;
}

export type QualityLevel = string | { index: number; label: string };

export interface PlayerHandle {
  play: () => void;
  pause: () => void;
  seekTo: (seconds: number) => void;
  getCurrentTime: () => number;
  getDuration: () => number;
  setVolume: (volume: number) => void;
  mute: () => void;
  unMute: () => void;
  isMuted: () => boolean;
  getFullscreenElement: () => FullscreenTarget | null;
  isPlaying?: () => boolean;
  getVolume?: () => number;
  getPlaybackRate?: () => number;
  setPlaybackRate?: (rate: number) => void;
  getQualityLevels?: () => QualityLevel[];
  selectAudioTrack?: (index: number) => void;
  selectSubtitleTrack?: (index: number) => void;
  togglePictureInPicture?: () => Promise<void>;
  getVideoElement?: () => HTMLVideoElement | null;
  /** Ses analizi açıksa frekans verisi okunabilen düğüm (giriş jeneriği bulucu). */
  getAnalyser?: () => AnalyserNode | null;
}

export type FullscreenTarget = HTMLElement & {
  webkitEnterFullscreen?: () => void;
  webkitExitFullscreen?: () => void;
  webkitRequestFullscreen?: () => Promise<void> | void;
};

export type StateChangeHandler = (playing: boolean, time: number) => void;
export type TimeUpdateHandler = (time: number, duration: number) => void;
export type SeekHandler = (time: number) => void;

export interface PlayerEventProps {
  onStateChange?: StateChangeHandler;
  onTimeUpdate?: TimeUpdateHandler;
  onReady?: (target?: unknown) => void;
  onSeek?: SeekHandler;
  onEnded?: () => void;
  onFullscreenToggle?: () => void;
  onNativeFullscreenChange?: (active: boolean) => void;
  fullscreenActive?: boolean;
}

export interface HlsPlayerProps extends PlayerEventProps {
  media: Media;
  contentInfo?: ContentInfo | null;
  currentSourceUrl?: string;
  onEpisodeSelect?: (episode: Episode) => void;
  loadingEpisode?: string;
  cinemaMode?: boolean;
  isLive?: boolean;
  onRetry?: () => void;
  onLoopActiveChange?: (active: boolean) => void;
  /** Özgürce İzle: ayar menüsünün başına eklenen bölümler (ör. kaynak/dublaj seçimi). */
  extraSections?: SettingsSection[];
  /** Özgürce İzle: yayın açılamadığında çağrılır; üst katman sıradaki kaynağı dener. */
  onPlaybackError?: (message: string) => void;
  /** Özgürce İzle: başlangıç konumu (kaynak değiştirirken kalınan saniye). */
  startAt?: number;
  /** Özgürce İzle (rastgele mod): `startAt` yoksa sürenin bu oranından başlar (0–1). */
  startAtFraction?: number;
  /** Özgürce İzle: videonun üstünde sağ altta gösterilen öğe (ör. "Girişi atla"). */
  overlay?: ReactNode;
  /** Özgürce İzle: altyazı menüsünde "İnternetten bul"; altyazının metnini verir (yoksa null). */
  onFindSubtitle?: () => Promise<{ label: string; text: string; language?: string } | null>;
  /** Özgürce İzle: sesi analiz için dinle (giriş jeneriği otomatik bulucu). */
  analyseAudio?: boolean;
  /** Özgürce İzle: zaman çizelgesindeki işaretler (giriş, son jenerik, kalınan yer). */
  marks?: import('./PlayerTimeline.tsx').TimelineMark[];
  /** Özgürce İzle: verilirse "Bölümler" menüsü yerine bu çağrılır (yan panel). */
  onEpisodesOpen?: () => void;
  /** Özgürce İzle: o düğmenin adı ("Bölümler", canlı yayında "Kanallar"). */
  panelLabel?: string;
  /** Özgürce İzle: videonun sağında açılan panel (bölümler, kanallar). */
  sidePanel?: ReactNode;
  /** Özgürce İzle: videonun ortasında, her şeyin üstünde (izleme süresi doldu uyarısı). */
  centerOverlay?: ReactNode;
  /** Özgürce İzle: oynatıcıyı kapatıp geri dönmek için (yalnızca kontroller görünürken). */
  onBack?: () => void;
}

export interface PlayerStageProps {
  children?: ReactNode;
  controls?: ReactNode;
  label?: string;
  fullscreenMode?: FullscreenMode;
}
