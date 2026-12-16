/**
 * Trakt.tv entegrasyonu: OAuth Device Code akışı, token saklama,
 * izlenenler/izleme listesi içe aktarma ve scrobble yardımcıları.
 */
import {useSyncExternalStore} from 'react';

import type {EpisodeItem, MediaItem} from './api';
import {currentTmdbId} from './artwork';
import {markWatched} from './history';
import {WATCH_LATER_ID, addToList} from './lists';
import {fold} from './robot';

const TRAKT_API = 'https://api.trakt.tv';
const CLIENT_ID_KEY = 'ozgurceizle.trakt.clientId.v1';
const CLIENT_SECRET_KEY = 'ozgurceizle.trakt.clientSecret.v1';
const TOKEN_KEY = 'ozgurceizle.trakt.token.v1';

export interface TraktToken {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  createdAt: number;
  tokenType: string;
  scope: string;
}

export interface TraktDeviceCode {
  deviceCode: string;
  userCode: string;
  verificationUrl: string;
  expiresIn: number;
  interval: number;
}

export type TraktPollResult =
  | {status: 'authorized'; token: TraktToken}
  | {status: 'pending'}
  | {status: 'slow_down'}
  | {status: 'expired'}
  | {status: 'denied'}
  | {status: 'error'; message: string};

export interface TraktImportResult {
  watchedTotal: number;
  watchedMatched: number;
  watchlistTotal: number;
  watchlistMatched: number;
}

export interface TraktState {
  clientId: string;
  clientSecret: string;
  token: TraktToken | null;
  connected: boolean;
}

function readString(key: string): string {
  try {
    return window.localStorage.getItem(key)?.trim() ?? '';
  } catch {
    return '';
  }
}

function writeString(key: string, value: string) {
  try {
    const clean = value.trim();
    if (clean) window.localStorage.setItem(key, clean);
    else window.localStorage.removeItem(key);
  } catch {
    // Depolama kapalı.
  }
}

function readToken(): TraktToken | null {
  try {
    const raw = window.localStorage.getItem(TOKEN_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<TraktToken>;
    if (!parsed || typeof parsed.accessToken !== 'string' || !parsed.accessToken) return null;
    return {
      accessToken: parsed.accessToken,
      refreshToken: typeof parsed.refreshToken === 'string' ? parsed.refreshToken : '',
      expiresIn: typeof parsed.expiresIn === 'number' ? parsed.expiresIn : 0,
      createdAt: typeof parsed.createdAt === 'number' ? parsed.createdAt : 0,
      tokenType: typeof parsed.tokenType === 'string' ? parsed.tokenType : 'bearer',
      scope: typeof parsed.scope === 'string' ? parsed.scope : 'public',
    };
  } catch {
    return null;
  }
}

function saveToken(token: TraktToken | null) {
  try {
    if (token) window.localStorage.setItem(TOKEN_KEY, JSON.stringify(token));
    else window.localStorage.removeItem(TOKEN_KEY);
  } catch {
    // Depolama kapalı.
  }
}

function buildSnapshot(): TraktState {
  const clientId = readString(CLIENT_ID_KEY);
  const clientSecret = readString(CLIENT_SECRET_KEY);
  const token = readToken();
  return {
    clientId,
    clientSecret,
    token,
    connected: Boolean(clientId && token?.accessToken),
  };
}

let snapshot: TraktState = typeof window !== 'undefined' ? buildSnapshot() : {clientId: '', clientSecret: '', token: null, connected: false};
const listeners = new Set<() => void>();

function emit() {
  snapshot = buildSnapshot();
  listeners.forEach(fn => fn());
}

export function getTraktClientId(): string {
  return snapshot.clientId;
}

export function setTraktClientId(clientId: string) {
  writeString(CLIENT_ID_KEY, clientId);
  emit();
}

export function getTraktClientSecret(): string {
  return snapshot.clientSecret;
}

export function setTraktClientSecret(clientSecret: string) {
  writeString(CLIENT_SECRET_KEY, clientSecret);
  emit();
}

export function getTraktToken(): TraktToken | null {
  return snapshot.token;
}

export function isTraktConnected(): boolean {
  return snapshot.connected;
}

export function disconnectTrakt() {
  saveToken(null);
  emit();
}

export function useTraktState(): TraktState {
  return useSyncExternalStore(
    fn => {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    () => snapshot,
  );
}

function traktHeaders(clientId: string, accessToken?: string): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'trakt-api-version': '2',
    'trakt-api-key': clientId,
  };
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
  return headers;
}

/** OAuth Device Code ister: kullanıcı kodu ve doğrulama adresini döner. */
export async function requestDeviceCode(clientId = getTraktClientId()): Promise<TraktDeviceCode> {
  const cid = clientId.trim();
  if (!cid) throw new Error('Önce Trakt Client ID gir.');
  const res = await fetch(`${TRAKT_API}/oauth/device/code`, {
    method: 'POST',
    headers: traktHeaders(cid),
    body: JSON.stringify({client_id: cid}),
  });
  if (!res.ok) {
    throw new Error(`Trakt cihaz kodu alınamadı (HTTP ${res.status}). Client ID değerini kontrol et.`);
  }
  const data = (await res.json()) as {
    device_code: string;
    user_code: string;
    verification_url: string;
    expires_in: number;
    interval: number;
  };
  return {
    deviceCode: data.device_code,
    userCode: data.user_code,
    verificationUrl: data.verification_url,
    expiresIn: data.expires_in,
    interval: Math.max(2, data.interval || 5),
  };
}

/** Cihaz kodu onaylandı mı diye sorar; onaylandıysa token'ı kaydeder. */
export async function pollDeviceToken(
  deviceCode: string,
  clientId = getTraktClientId(),
  clientSecret = getTraktClientSecret(),
): Promise<TraktPollResult> {
  const cid = clientId.trim();
  if (!cid) return {status: 'error', message: 'Trakt Client ID eksik.'};
  const body: Record<string, string> = {
    code: deviceCode,
    client_id: cid,
  };
  if (clientSecret.trim()) body.client_secret = clientSecret.trim();

  const res = await fetch(`${TRAKT_API}/oauth/device/token`, {
    method: 'POST',
    headers: traktHeaders(cid),
    body: JSON.stringify(body),
  });

  if (res.status === 200) {
    const data = (await res.json()) as {
      access_token: string;
      refresh_token?: string;
      expires_in?: number;
      created_at?: number;
      token_type?: string;
      scope?: string;
    };
    const token: TraktToken = {
      accessToken: data.access_token,
      refreshToken: data.refresh_token ?? '',
      expiresIn: data.expires_in ?? 7776000,
      createdAt: data.created_at ?? Math.floor(Date.now() / 1000),
      tokenType: data.token_type ?? 'bearer',
      scope: data.scope ?? 'public',
    };
    saveToken(token);
    emit();
    return {status: 'authorized', token};
  }
  if (res.status === 400) return {status: 'pending'};
  if (res.status === 429) return {status: 'slow_down'};
  if (res.status === 410) return {status: 'expired'};
  if (res.status === 418) return {status: 'denied'};
  if (res.status === 404 || res.status === 409) {
    return {status: 'error', message: 'Cihaz kodu geçersiz ya da daha önce kullanılmış.'};
  }
  return {status: 'error', message: `Trakt doğrulama hatası (HTTP ${res.status}).`};
}

/* ───────────────────────── İçe aktarma ───────────────────────── */

interface TraktMediaStub {
  title?: string;
  year?: number | null;
  ids?: {tmdb?: number | null; imdb?: string | null};
}

interface TraktWatchedMovie {
  movie?: TraktMediaStub;
}

interface TraktWatchedShow {
  show?: TraktMediaStub;
}

interface TraktWatchlistItem {
  type?: 'movie' | 'show';
  movie?: TraktMediaStub;
  show?: TraktMediaStub;
}

function cleanTitle(text: string | null | undefined): string {
  return fold(text ?? '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * Trakt kaydını katalogdaki içerikle eşleştirir. Katalog bir kez dizinlenir:
 * her kayıt için tüm kataloğu (ve TMDB kimliklerini) yeniden taramak yerine.
 */
function traktMatcher(catalog: MediaItem[]) {
  const byTmdb = new Map<string, MediaItem>();
  const byTitle = new Map<string, MediaItem[]>();
  for (const item of catalog) {
    const tmdbId = currentTmdbId(item);
    const idKey = tmdbId ? `${item.mediaType}:${tmdbId}` : '';
    if (idKey && !byTmdb.has(idKey)) byTmdb.set(idKey, item);
    const titles = new Set([cleanTitle(item.title), cleanTitle(item.originalTitle)]);
    for (const title of titles) {
      if (!title) continue;
      const key = `${item.mediaType}:${title}`;
      const list = byTitle.get(key);
      if (list) list.push(item);
      else byTitle.set(key, [item]);
    }
  }
  return (stub: TraktMediaStub | undefined, mediaType: 'movie' | 'series'): MediaItem | null => {
    if (!stub) return null;
    const tmdbId = stub.ids?.tmdb ?? null;
    if (tmdbId) {
      const byId = byTmdb.get(`${mediaType}:${tmdbId}`);
      if (byId) return byId;
    }
    const wanted = cleanTitle(stub.title);
    if (!wanted) return null;
    const stubYear = stub.year ?? 0;
    return (
      byTitle.get(`${mediaType}:${wanted}`)?.find(item => {
        const itemYear = parseInt(item.year ?? '', 10) || 0;
        return !stubYear || !itemYear || Math.abs(itemYear - stubYear) <= 1;
      }) ?? null
    );
  };
}

/** Trakt yanıt vermezse istek sonsuza dek beklemesin. */
const TRAKT_TIMEOUT_MS = 20000;

async function traktGet<T>(path: string, clientId: string, accessToken: string): Promise<T> {
  const res = await fetch(`${TRAKT_API}${path}`, {
    method: 'GET',
    headers: traktHeaders(clientId, accessToken),
    signal: AbortSignal.timeout(TRAKT_TIMEOUT_MS),
  });
  if (res.status === 401) {
    throw new Error('Trakt oturumu geçersiz veya süresi dolmuş. Yeniden bağlan.');
  }
  if (!res.ok) {
    throw new Error(`Trakt verisi alınamadı (${path}, HTTP ${res.status}).`);
  }
  return (await res.json()) as T;
}

/** Trakt izlenen film/dizi geçmişi ile izleme listesini yerel geçmiş ve listelere aktarır. */
export async function importTraktLibrary(catalog: MediaItem[]): Promise<TraktImportResult> {
  const clientId = getTraktClientId();
  const token = getTraktToken();
  if (!clientId || !token?.accessToken) {
    throw new Error('Trakt bağlı değil.');
  }

  const [watchedMovies, watchedShows, watchlistMovies, watchlistShows] = await Promise.all([
    traktGet<TraktWatchedMovie[]>('/sync/watched/movies', clientId, token.accessToken),
    traktGet<TraktWatchedShow[]>('/sync/watched/shows', clientId, token.accessToken),
    traktGet<TraktWatchlistItem[]>('/sync/watchlist/movies', clientId, token.accessToken),
    traktGet<TraktWatchlistItem[]>('/sync/watchlist/shows', clientId, token.accessToken),
  ]);

  const matchTraktItem = traktMatcher(catalog);
  let watchedMatched = 0;
  for (const row of watchedMovies) {
    const match = matchTraktItem(row.movie, 'movie');
    if (match) {
      markWatched(match);
      watchedMatched += 1;
    }
  }
  for (const row of watchedShows) {
    const match = matchTraktItem(row.show, 'series');
    if (match) {
      markWatched(match);
      watchedMatched += 1;
    }
  }

  let watchlistMatched = 0;
  for (const row of watchlistMovies) {
    const match = matchTraktItem(row.movie, 'movie');
    if (match) {
      addToList(WATCH_LATER_ID, match);
      watchlistMatched += 1;
    }
  }
  for (const row of watchlistShows) {
    const match = matchTraktItem(row.show, 'series');
    if (match) {
      addToList(WATCH_LATER_ID, match);
      watchlistMatched += 1;
    }
  }

  return {
    watchedTotal: watchedMovies.length + watchedShows.length,
    watchedMatched,
    watchlistTotal: watchlistMovies.length + watchlistShows.length,
    watchlistMatched,
  };
}

/* ───────────────────────── Scrobble ───────────────────────── */

function scrobblePayload(item: MediaItem, progressPercent: number, episode?: EpisodeItem | null): Record<string, unknown> {
  const progress = Math.max(0, Math.min(100, Number.isFinite(progressPercent) ? progressPercent : 0));
  const tmdbId = currentTmdbId(item);
  const year = parseInt(item.year ?? '', 10) || undefined;
  const title = item.originalTitle || item.title;
  const ids = tmdbId ? {tmdb: tmdbId} : undefined;

  if (item.mediaType === 'series' && episode && episode.season > 0 && episode.episode > 0) {
    return {
      show: {title, ...(year ? {year} : {}), ...(ids ? {ids} : {})},
      episode: {season: episode.season, number: episode.episode},
      progress,
    };
  }
  return {
    movie: {title, ...(year ? {year} : {}), ...(ids ? {ids} : {})},
    progress,
  };
}

async function sendScrobble(
  endpoint: 'start' | 'pause' | 'stop',
  item: MediaItem,
  progressPercent: number,
  episode?: EpisodeItem | null,
): Promise<boolean> {
  const clientId = getTraktClientId();
  const token = getTraktToken();
  if (!clientId || !token?.accessToken) return false;
  try {
    const res = await fetch(`${TRAKT_API}/scrobble/${endpoint}`, {
      method: 'POST',
      headers: traktHeaders(clientId, token.accessToken),
      body: JSON.stringify(scrobblePayload(item, progressPercent, episode)),
      signal: AbortSignal.timeout(TRAKT_TIMEOUT_MS),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export function scrobbleStart(item: MediaItem, progressPercent: number, episode?: EpisodeItem | null): Promise<boolean> {
  return sendScrobble('start', item, progressPercent, episode);
}

export function scrobbleStop(item: MediaItem, progressPercent: number, episode?: EpisodeItem | null): Promise<boolean> {
  return sendScrobble('stop', item, progressPercent, episode);
}
