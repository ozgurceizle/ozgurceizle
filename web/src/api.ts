import {invoke} from '@tauri-apps/api/core';

export type MediaType = 'movie' | 'series';

export interface EpisodeItem {
  title: string;
  url: string;
  season: number;
  episode: number;
}

export interface SubtitleTrack {
  file: string;
  label: string;
  language: string;
  default: boolean;
}

export interface StreamVariant {
  label: string;
  streamUrl: string;
  referer: string;
  quality: string;
  isHls: boolean;
  subtitles: SubtitleTrack[];
}

export interface StreamResult {
  streamUrl: string;
  referer: string;
  quality: string;
  isHls: boolean;
  subtitles: SubtitleTrack[];
  sources: StreamVariant[];
}

export interface AlternateMatch {
  providerId: string;
  providerName: string;
  url: string;
  title: string;
  mediaType: MediaType;
}

export interface MediaItem {
  title: string;
  originalTitle?: string | null;
  url: string;
  poster: string;
  year?: string | null;
  rating?: string | null;
  description?: string | null;
  mediaType: MediaType;
  providerId: string;
  providerName: string;
  episodes: EpisodeItem[];
  alternateMatches: AlternateMatch[];
}

export interface ProviderInfo {
  id: string;
  name: string;
  supportsSeries: boolean;
}

export interface LiveChannel {
  id: string;
  name: string;
  logo: string;
  /** Turkish category ("Haber", "Spor", …). */
  group: string;
  quality: string;
  url: string;
  /** Not on air around the clock. */
  isPartTime: boolean;
  /** Opens only from Turkey. */
  isGeoBlocked: boolean;
}

export const api = {
  providers: () => invoke<ProviderInfo[]>('get_providers'),
  popular: (forceRefresh = false) => invoke<MediaItem[]>('get_popular', {forceRefresh}),
  search: (query: string) => invoke<MediaItem[]>('search_media', {query}),
  details: (item: MediaItem) => invoke<MediaItem | null>('get_media_details', {item}),
  movieStream: (item: MediaItem) => invoke<StreamResult | null>('extract_movie_stream', {item}),
  episodeStream: (series: MediaItem, episode: EpisodeItem) =>
    invoke<StreamResult | null>('extract_episode_stream', {series, episode}),
  /** Panic key that hides the app ("F9"); null on Android or if none could be registered. */
  panicShortcut: () => invoke<string | null>('panic_shortcut'),
  liveChannels: (forceRefresh = false) => invoke<LiveChannel[]>('live_channels', {forceRefresh}),
};

/** Sources with at least one playable URL, falling back to the top-level stream. */
export function playableSources(stream: StreamResult | null): StreamVariant[] {
  if (!stream) return [];
  const list = stream.sources.filter(s => s.streamUrl);
  if (list.length > 0) return list;
  if (!stream.streamUrl) return [];
  return [
    {
      label: stream.quality || 'Varsayılan',
      streamUrl: stream.streamUrl,
      referer: stream.referer,
      quality: stream.quality,
      isHls: stream.isHls,
      subtitles: stream.subtitles,
    },
  ];
}

export function providerSummary(item: MediaItem): string {
  const extra = item.alternateMatches.length;
  return extra > 0 ? `${item.providerName} +${extra}` : item.providerName;
}

export function errorText(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

export function episodeTitle(ep: EpisodeItem): string {
  return ep.title || `${ep.season}. Sezon ${ep.episode}. Bölüm`;
}

/** A live channel as a single-source stream for the player. */
export function liveStream(channel: LiveChannel): StreamResult {
  const variant: StreamVariant = {
    label: channel.name,
    streamUrl: channel.url,
    referer: '',
    quality: channel.quality,
    isHls: true,
    subtitles: [],
  };
  return {...variant, sources: [variant]};
}
