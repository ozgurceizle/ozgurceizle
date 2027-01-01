import {invoke as cekirdek} from '@tauri-apps/api/core';
import {preferAudio} from './audioPref';
import {kopruCagir} from './evKoprusu';
import {sortByHealth} from './health';
import {kopruIstemcisi, kopruModu} from './kopruModu';
import {isWebApiEnabled, webApiCall} from './webApi';
import {getSettings} from './settings';
import {isRetiredSource, sourceAlias} from './sourceNames';

/**
 * Samsung ve LG paketinde ve köprünün verdiği sayfada Rust çekirdeği yoktur: komutlar ev köprüsüne gider
 * (docs/ev-koprusu.md). Sayfada köprü istemcisi ilk komutla iner; Tauri'de hiç inmez.
 */
const invoke: <T>(komut: string, veri?: Record<string, unknown>) => Promise<T> = import.meta.env.VITE_TV_PAKET ? kopruCagir
  : kopruModu() ? (komut, veri) => kopruIstemcisi().then(k => k.kopruCagir(komut, veri))
  : cekirdek;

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
  /** Guide matching (`tvg-id` / `tvg-name`). */
  tvgId: string;
  tvgName: string;
  /** `tvg-chno` / Xtream number: number keys in the player. */
  chno: number | null;
  /** The list offers catch-up (not playable yet). */
  hasCatchup: boolean;
  /** Set on the page: id of the user's list ("" / missing = public list). */
  source?: string;
}

/** The user's own list, as the backend loads it. */
export type IptvSourceInput =
  | {kind: 'm3u'; url?: string; text?: string}
  | {kind: 'xtream'; server: string; username: string; password: string};

export interface XtreamAccount {
  /** Unix seconds; null = no end date. */
  expiresAt: number | null;
  maxConnections: number | null;
  activeConnections: number | null;
  status: string;
}

export interface IptvList {
  channels: LiveChannel[];
  /** XMLTV address from the list (`url-tvg`) or Xtream. */
  epgUrl: string;
  account: XtreamAccount | null;
}

/** A film or series from the user's IPTV list, with the list's category. */
export type IptvVodItem = MediaItem & {group: string};

/** One guide entry; times are Unix seconds. */
export interface Programme {
  start: number;
  stop: number;
  title: string;
  desc: string;
}

export interface EpgQuery {
  id: string;
  tvgId: string;
  names: string[];
}

/** Köprü yalnız izin listesindeki komutları çalıştırır; öbürleri hiç sorulmaz, boş sonuç döner. */
const komutYok = () => isWebApiEnabled() || kopruModu();

export const api = {
  providers: () =>
    isWebApiEnabled() ? webApiCall<ProviderInfo[]>('GET', '/v1/providers') : invoke<ProviderInfo[]>('get_providers'),
  popular: (forceRefresh = false) =>
    isWebApiEnabled()
      ? webApiCall<MediaItem[]>('GET', `/v1/popular${forceRefresh ? '?refresh=1' : ''}`)
      : invoke<MediaItem[]>('get_popular', {forceRefresh}),
  search: (query: string) =>
    isWebApiEnabled()
      ? webApiCall<MediaItem[]>('GET', `/v1/search?q=${encodeURIComponent(query)}`)
      : invoke<MediaItem[]>('search_media', {query}),
  details: (item: MediaItem) =>
    item.providerId === 'iptv' && item.url.startsWith('iptv-series:')
      ? import('./iptvArchive').then(m => m.resolveIptvSeries(item))
      : isWebApiEnabled()
      ? webApiCall<MediaItem | null>('POST', '/v1/details', item)
      : invoke<MediaItem | null>('get_media_details', {item}),
  movieStream: (item: MediaItem, forceRefresh = false) =>
    (isWebApiEnabled()
      ? webApiCall<StreamResult | null>('POST', '/v1/stream/movie', {item, forceRefresh})
      : invoke<StreamResult | null>('extract_movie_stream', {item, forceRefresh})
    ).then((s: StreamResult | null) => preferAudio(sortByHealth(s), null)),
  episodeStream: (series: MediaItem, episode: EpisodeItem, forceRefresh = false) =>
    (isWebApiEnabled()
      ? webApiCall<StreamResult | null>('POST', '/v1/stream/episode', {series, episode, forceRefresh})
      : invoke<StreamResult | null>('extract_episode_stream', {series, episode, forceRefresh})
    ).then((s: StreamResult | null) => preferAudio(sortByHealth(s), series.url)),
  /** Panic key that hides the app ("F9"); null on Android or if none could be registered. */
  panicShortcut: () => (komutYok() ? Promise.resolve(null) : invoke<string | null>('panic_shortcut')),
  /** "Ctrl+Shift+H" / "F9"; "" turns it off. Returns the shortcut now in use. */
  setPanicShortcut: (shortcut: string) =>
    komutYok() ? Promise.resolve(null) : invoke<string | null>('set_panic_shortcut', {shortcut}),
  liveChannels: (forceRefresh = false) =>
    isWebApiEnabled()
      ? webApiCall<LiveChannel[]>('GET', `/v1/live${forceRefresh ? '?refresh=1' : ''}`)
      : invoke<LiveChannel[]>('live_channels', {forceRefresh}),
  iptvLoad: (source: IptvSourceInput, forceRefresh = false) =>
    isWebApiEnabled()
      ? webApiCall<IptvList>('POST', '/v1/iptv/load', {source, forceRefresh})
      : invoke<IptvList>('iptv_load', {source, forceRefresh}),
  /** Films and series of the user's own list (Xtream VOD or M3U file entries). */
  iptvVod: (source: IptvSourceInput, forceRefresh = false) =>
    komutYok()
      ? Promise.resolve<IptvVodItem[]>([])
      : invoke<IptvVodItem[]>('iptv_vod', {source, forceRefresh}),
  /** Now / next per channel id from an XMLTV guide. */
  iptvEpg: (url: string, channels: EpgQuery[], forceRefresh = false) =>
    komutYok()
      ? Promise.resolve<Record<string, Programme[]>>({})
      : invoke<Record<string, Programme[]>>('iptv_epg', {url, channels, forceRefresh}),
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

/** İçeriğin bulunduğu siteler (önce kendi sitesi), kapatılan kaynaklar olmadan. */
export function activeSources(item: MediaItem): Pick<AlternateMatch, 'providerId' | 'providerName' | 'url'>[] {
  return [item, ...item.alternateMatches].filter(s => !isRetiredSource(s.providerId));
}

/** Kartta kaynağı platform adıyla: "Vega +2"; site adları açıksa gerçek ad. YouTube her zaman adıyla. */
export function providerSummary(item: MediaItem): string {
  const [first, ...rest] = activeSources(item);
  // Kayıtlı içerik yalnızca kapatılan bir kaynaktaysa.
  if (!first) return 'Kaynak kapandı';
  const extra = rest.length;
  const name = getSettings().showSiteNames || first.providerId === 'youtube' ? first.providerName : sourceAlias(first.providerId);
  return extra > 0 ? `${name} +${extra}` : name;
}

export function errorText(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

export function episodeTitle(ep: EpisodeItem): string {
  return ep.title || `${ep.season}. Sezon ${ep.episode}. Bölüm`;
}

/**
 * A live channel as a stream for the player. `backups` are the same channel
 * in other lists: when the address does not open the player moves on to them.
 */
export function liveStream(channel: LiveChannel, backups: LiveChannel[] = []): StreamResult {
  const toVariant = (c: LiveChannel, label: string): StreamVariant => ({
    label,
    streamUrl: c.url,
    referer: '',
    quality: c.quality,
    isHls: true,
    subtitles: [],
  });
  const variant = toVariant(channel, channel.name);
  return {...variant, sources: [variant, ...backups.map((c, i) => toVariant(c, `${channel.name} (yedek ${i + 1})`))]};
}

export function looksLikeHls(variant: StreamVariant): boolean {
  if (variant.isHls) return true;
  const u = variant.streamUrl.toLowerCase();
  return u.includes('.m3u8') || u.includes('%2fmt%2f') || u.includes('%2fmi%2f');
}

export function subtitlesFor(variant: StreamVariant, stream: StreamResult) {
  const seen = new Set<string>();
  const forced = (label: string) => /zorunlu|forced/i.test(label);
  const list = [...variant.subtitles, ...stream.subtitles].filter(t => {
    if (!t.file || seen.has(t.file)) return false;
    seen.add(t.file);
    return true;
  });
  // A full Turkish track is preferred over a forced one (which only covers foreign lines).
  const preferred = list.findIndex(t => t.language === 'tr' && !forced(t.label));
  return list.map((t, i) => ({
    file: t.file,
    label: t.label || t.language.toUpperCase(),
    language: t.language || 'tr',
    default: preferred >= 0 ? i === preferred : t.default || t.language === 'tr',
  }));
}
