import {isLight} from './hafif';
import {normalize} from './tmdbMatch';
import {useEffect, useRef, useState, useSyncExternalStore} from 'react';
import type {RefObject} from 'react';
import {invoke} from '@tauri-apps/api/core';
import type {MediaItem} from './api';
import {kopruModu} from './kopruModu';
import {parseMap, writeCacheMap} from './storage';
import {isWebApiEnabled, webApiCall} from './webApi';

/**
 * Yatay arka plan görseli ve logo, TMDB'den. Sağlayıcı siteleri yalnızca
 * dikey afiş verir; içerik TMDB'de adı ve yılıyla aranır, bulunan kaydın
 * arka planı ve (varsa) Türkçe, yoksa İngilizce logosu kullanılır.
 *
 * Anahtar: derlemede `VITE_TMDB_API_KEY`, ya da uygulamadaki ayardan
 * girilen anahtar (ikincisi önceliklidir). v3 "API Key" ya da v4 "API Read
 * Access Token" olabilir. Anahtar yoksa hiç istek atılmaz, kartlar afişe döner.
 */
export interface Artwork {
  poster: string | null;
  backdrop: string | null;
  logo: string | null;
  isUpcoming: boolean;
}

const IMAGES = 'https://image.tmdb.org/t/p';
const KEY_STORAGE = 'ozgurceizle:tmdb-key';
const CACHE_KEY = 'ozgurceizle:tmdb-artwork:v3';
const MAX_CACHE_ENTRIES = 4000;
/** Bulunamayan içerik bu kadar süre sonra yeniden denenir. */
const MISS_RETRY_MS = 7 * 24 * 60 * 60 * 1000;
const CONCURRENCY = 4;

// ── Anahtar ────────────────────────────────────────────────────────────

/** Herkese açık TMDB demo anahtarı: derlemede başka anahtar verilmezse bu kullanılır. */
export const PUBLIC_TMDB_KEY = '095262b2872d2235d6da623056c10cd9';
const BUILT_IN_KEY = (import.meta.env.VITE_TMDB_API_KEY as string | undefined)?.trim() || PUBLIC_TMDB_KEY;
const keyListeners = new Set<() => void>();

function storedKey(): string {
  try {
    return localStorage.getItem(KEY_STORAGE)?.trim() || '';
  } catch {
    return '';
  }
}

export function tmdbKey(): string {
  return storedKey() || BUILT_IN_KEY || (isWebApiEnabled() ? 'server-managed' : '');
}

export function hasBuiltInTmdbKey(): boolean {
  return BUILT_IN_KEY.length > 0 || isWebApiEnabled();
}

/** Ayardan girilen anahtar; boş bırakılırsa derlemedeki anahtara dönülür. */
export function setTmdbKey(key: string) {
  try {
    if (key.trim()) localStorage.setItem(KEY_STORAGE, key.trim());
    else localStorage.removeItem(KEY_STORAGE);
  } catch {
    // Depolama kapalı.
  }
  for (const id of Object.keys(cache)) if (typeof cache[id] === 'object' && 'miss' in cache[id]) delete cache[id];
  keyListeners.forEach(l => l());
}

export function useTmdbKey(): string {
  return useSyncExternalStore(
    l => {
      keyListeners.add(l);
      return () => keyListeners.delete(l);
    },
    tmdbKey,
  );
}

/**
 * TMDB'yi uygulamada çekirdek sorar (önbellek, sıra). Köprü bu komutu sunmaz; TMDB tarayıcıya izin verdiğinden
 * köprünün sayfası doğrudan sorar. Hata iletisine adres (içinde anahtar) yazılmaz.
 */
async function tmdbIste<T>(key: string, path: string, params: Record<string, string>): Promise<T> {
  if (!kopruModu()) return invoke<T>('tmdb_request', {key, path, params});
  const isToken = key.startsWith('eyJ');
  const query = new URLSearchParams(isToken ? params : {...params, api_key: key});
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(`https://api.themoviedb.org/3${path}?${query}`, {
      credentials: 'omit',
      headers: isToken ? {Accept: 'application/json', Authorization: `Bearer ${key}`} : undefined,
    });
    if (res.ok) return (await res.json()) as T;
    if ((res.status !== 429 && res.status < 500) || attempt === 3) throw new Error(`TMDB ${res.status}`);
    await new Promise(r => window.setTimeout(r, 1000 * attempt));
  }
}

export async function tmdb<T>(path: string, params: Record<string, string | undefined>): Promise<T> {
  const key = tmdbKey();
  const cleanParams: Record<string, string> = {};
  for (const [name, value] of Object.entries(params)) if (value) cleanParams[name] = value;
  if (isWebApiEnabled()) {
    return webApiCall<T>('POST', '/v1/tmdb', {
      path,
      params: cleanParams,
      key: key && key !== 'server-managed' ? key : undefined,
    });
  }
  return tmdbIste<T>(key, path, cleanParams);
}

/** Anahtarı dener; geçerliyse true. */
export async function testTmdbKey(key: string): Promise<boolean> {
  if (!key.trim()) return false;
  if (isWebApiEnabled()) {
    return webApiCall<unknown>('POST', '/v1/tmdb', {path: '/configuration', params: {}, key: key.trim()})
      .then(() => true)
      .catch(() => false);
  }
  return tmdbIste(key.trim(), '/configuration', {})
    .then(() => true)
    .catch(() => false);
}

// ── Önbellek ───────────────────────────────────────────────────────────

/** Bulunan görsellerin TMDB yolları, ya da bulunamadığı zaman. */
/** `o`: yapımın orijinal dili ("tr" = yerli); eski kayıtlarda yok. */
type CacheEntry = {i: number; b: string | null; p?: string; l: string | null; r: string | null; o?: string; m?: 1} | {miss: number};

function readCache(): Record<string, CacheEntry> {
  try {
    return parseMap(localStorage.getItem(CACHE_KEY));
  } catch {
    return {};
  }
}

const cache = readCache();
let saveTimer: number | undefined;
function writeCache() {
  window.clearTimeout(saveTimer);
  saveTimer = undefined;
  const keys = Object.keys(cache);
  for (const key of keys.slice(0, Math.max(0, keys.length - MAX_CACHE_ENTRIES))) delete cache[key];
  writeCacheMap(CACHE_KEY, cache);
}
/**
 * En çok saniyede bir yazar. Zamanlayıcı her çağrıda baştan kurulmaz: art arda
 * gelen eşleşmeler (uzun şeritler) yazmayı sonsuza dek ertelemesin.
 */
function saveCache() {
  if (saveTimer === undefined) saveTimer = window.setTimeout(writeCache, 1000);
}
// Uygulama kapanırken bekleyen yazma kaybolmasın.
if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', () => {
    if (saveTimer !== undefined) writeCache();
  });
}

function keyOf(item: MediaItem): string {
  return `${item.mediaType}|${normalize(item.originalTitle || item.title)}|${item.year ?? ''}`;
}

// ── Arama ──────────────────────────────────────────────────────────────

interface SearchResult {
  id: number;
  title?: string;
  name?: string;
  original_title?: string;
  original_name?: string;
  backdrop_path?: string | null;
  poster_path?: string | null;
  release_date?: string;
  first_air_date?: string;
  original_language?: string;
}

interface ImageList {
  logos?: Array<{file_path: string; iso_639_1: string | null; vote_average: number; width: number}>;
  backdrops?: Array<{file_path: string; iso_639_1: string | null; vote_average: number}>;
}

function stripTrailingYear(title: string): string {
  return title.replace(/\s*[\(\[]\s*(19|20)\d{2}\s*[\)\]]\s*$/, '').trim();
}

function extractYearFromItem(item: MediaItem): number {
  const direct = parseInt(item.year ?? '', 10);
  if (direct >= 1920 && direct <= 2030) return direct;
  const fromTitle = item.title.match(/\b(19\d{2}|20[0-3]\d)\b/);
  if (fromTitle) return parseInt(fromTitle[1], 10);
  const fromUrl = item.url.match(/(?:^|[^0-9])(19\d{2}|20[0-3]\d)(?:[^0-9]|$)/);
  if (fromUrl) return parseInt(fromUrl[1], 10);
  return 0;
}

function candidateNames(item: MediaItem): string[] {
  const raw = [item.originalTitle, item.title].filter((n): n is string => !!n?.trim());
  const out: string[] = [];
  for (const r of raw) {
    const clean = stripTrailingYear(r);
    if (clean && !out.includes(clean)) out.push(clean);
    const parts = clean.split(/\s*[–—|]\s*|\s+-\s+/).map(p => stripTrailingYear(p));
    if (parts.length > 1) {
      for (const p of parts) {
        if (p.length >= 3 && !out.includes(p)) out.push(p);
      }
    }
  }
  return out;
}

function strongOverlap(queryNorm: string, candidateNorm: string): boolean {
  const qWords = queryNorm.split(/\s+/).filter(w => w.length >= 2);
  const cWords = new Set(candidateNorm.split(/\s+/).filter(w => w.length >= 2));
  if (qWords.length === 0 || cWords.size === 0) return false;
  const matched = qWords.filter(w => cWords.has(w)).length;
  return matched / qWords.length >= 0.7 && matched / cWords.size >= 0.5;
}

/**
 * TMDB'de içeriği bulur. Yıl biliniyorsa yıl filtresiyle, bulunamazsa
 * yılsız ama sonuç yılı ±1 tutmak şartıyla arar. İsim eşleşmeyen alakasız
 * ilk sonucu asla rastgele bağlamaz.
 */
async function find(item: MediaItem): Promise<SearchResult | null> {
  const isSeries = item.mediaType === 'series';
  const year = extractYearFromItem(item);
  const names = candidateNames(item);
  const wanted = new Set(names.map(normalize));
  const path = isSeries ? '/search/tv' : '/search/movie';
  const yearParam = isSeries ? 'first_air_date_year' : 'year';
  const yearOfResult = (r: SearchResult) => parseInt((isSeries ? r.first_air_date : r.release_date) ?? '', 10) || 0;
  const resultNames = (r: SearchResult) =>
    [r.title, r.name, r.original_title, r.original_name].filter((n): n is string => !!n).map(normalize);
  const exactNameMatches = (r: SearchResult) => resultNames(r).some(n => wanted.has(n));
  const closeNameMatches = (r: SearchResult) =>
    resultNames(r).some(rn => [...wanted].some(w => strongOverlap(w, rn)));

  const pickBest = (list: SearchResult[]): SearchResult | null =>
    list.find(exactNameMatches) ?? list.find(closeNameMatches) ?? null;

  for (const query of names) {
    if (year) {
      const exact = await tmdb<{results: SearchResult[]}>(path, {query, [yearParam]: String(year), language: 'tr-TR'});
      const hit = pickBest(exact.results);
      if (hit) return hit;
    }
    const loose = await tmdb<{results: SearchResult[]}>(path, {query, language: 'tr-TR'});
    const results = year ? loose.results.filter(r => Math.abs(yearOfResult(r) - year) <= 1) : loose.results;
    const hit = year ? pickBest(results) : results.find(exactNameMatches) ?? null;
    if (hit) return hit;
  }
  return null;
}

/** Türkçe logo, yoksa İngilizce, yoksa dilsiz; aynı dilde en çok oy alan. */
function bestLogo(images: ImageList): string | null {
  const logos = (images.logos ?? []).filter(l => !l.file_path.endsWith('.svg'));
  for (const lang of ['tr', 'en', null]) {
    const best = logos.filter(l => l.iso_639_1 === lang).sort((a, b) => b.vote_average - a.vote_average)[0];
    if (best) return best.file_path;
  }
  return null;
}

/** Yazısız arka plan tercih edilir; yoksa aramadan gelen. */
function bestBackdrop(images: ImageList, fallback: string | null | undefined): string | null {
  const clean = (images.backdrops ?? []).filter(b => b.iso_639_1 === null).sort((a, b) => b.vote_average - a.vote_average)[0];
  return clean?.file_path ?? fallback ?? null;
}

async function lookup(item: MediaItem): Promise<CacheEntry> {
  const hit = await find(item);
  if (!hit) return {miss: Date.now()};
  return entryFor(item, hit);
}

async function entryFor(item: MediaItem, hit: SearchResult): Promise<CacheEntry> {
  const images = await tmdb<ImageList>(`/${item.mediaType === 'series' ? 'tv' : 'movie'}/${hit.id}/images`, {
    include_image_language: 'tr,en,null',
  }).catch((): ImageList => ({}));
  return {
    i: hit.id,
    b: bestBackdrop(images, hit.backdrop_path),
    p: hit.poster_path ?? undefined,
    l: bestLogo(images),
    r: item.mediaType === 'series' ? null : (hit.release_date ?? null),
    o: hit.original_language ?? '',
  };
}

// Aynı anda en çok CONCURRENCY istek; aynı içerik için tek istek.
interface Lookup {
  promise: Promise<CacheEntry | null>;
  /** Sonucu bekleyenler. Sırası gelmeden sıfıra inerse (kart ekrandan çıktı) hiç istek atılmaz. */
  waiting: number;
}
const inflight = new Map<string, Lookup>();
const queue: Array<() => void> = [];
let running = 0;
/** TMDB isteğini sıraya koyar; bu dosyanın aramalarıyla ortak sınırı paylaşır. */
export function schedule<T>(task: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const run = () => {
      running++;
      task()
        .then(resolve, reject)
        .finally(() => {
          running--;
          queue.shift()?.();
        });
    };
    if (running < CONCURRENCY) run();
    else queue.push(run);
  });
}

/** Önbellekteki sonuç; hiç bakılmadıysa ya da yeniden denenecekse undefined. */
function cached(item: MediaItem): CacheEntry | undefined {
  const entry = cache[keyOf(item)];
  if (!entry) return undefined;
  if ('miss' in entry && Date.now() - entry.miss >= MISS_RETRY_MS) return undefined;
  return entry;
}

function resolve(item: MediaItem): Promise<CacheEntry | null> {
  return follow(item).promise;
}

/** `resolve` gibi; `leave` çağrılırsa ve başka bekleyen yoksa sıradaki arama düşer. */
function follow(item: MediaItem): {promise: Promise<CacheEntry | null>; leave: () => void} {
  const known = cached(item);
  if (known) return {promise: Promise.resolve(known), leave: () => undefined};
  const key = keyOf(item);
  let job = inflight.get(key);
  if (!job) {
    // Sıra boşsa arama hemen başlar; ilk bekleyen baştan sayılır.
    const own: Lookup = {waiting: 1, promise: Promise.resolve(null)};
    // Elle eşleştirme bu sırada kaydı değiştirdiyse eski aramanın sonucu üstüne yazılmaz.
    const isCurrent = () => inflight.get(key) === own;
    own.promise = schedule(async () => (own.waiting > 0 ? lookup(item) : null))
      .then(entry => {
        if (entry && isCurrent()) {
          cache[key] = entry;
          saveCache();
          announceLookup();
        }
        return entry;
      })
      .catch(() => null) // Ağ ya da anahtar hatası: önbelleğe yazmadan afişe düş.
      .finally(() => {
        if (isCurrent()) inflight.delete(key);
      });
    inflight.set(key, own);
    job = own;
  } else {
    job.waiting++;
  }
  const current = job;
  return {promise: current.promise, leave: () => { current.waiting--; }};
}

export type TmdbType = 'movie' | 'tv';
export interface TmdbRef {
  id: number;
  type: TmdbType;
}

/** İçeriğin TMDB kimliği; bulunamazsa ya da anahtar yoksa null. */
export async function resolveTmdbRef(item: MediaItem): Promise<TmdbRef | null> {
  if (!tmdbKey()) return null;
  const entry = await resolve(item);
  if (!entry || 'miss' in entry) return null;
  return {id: entry.i, type: item.mediaType === 'series' ? 'tv' : 'movie'};
}

/** Tek seferlik görsel sorgusu (hook dışı kullanım, ör. TV kartları); bulunamazsa null. */
export async function resolveArtwork(item: MediaItem, size: ArtworkSize = 'card'): Promise<Artwork | null> {
  if (!tmdbKey()) return null;
  return toArtwork(await resolve(item), size);
}

/**
 * TMDB'ye göre yerli (Türkçe) yapım mı: true / false; bilinmiyorsa null
 * (anahtar yok, henüz bakılmadı ya da kayıt dil bilgisinden önceki sürümden).
 */
export function tmdbIsTurkish(item: MediaItem): boolean | null {
  const entry = cached(item);
  if (!entry || 'miss' in entry || entry.o === undefined) return null;
  return entry.o === 'tr';
}

/** Yapımın TMDB'deki özgün dili ("ko"); bilinmiyorsa null. */
export function tmdbLanguage(item: MediaItem): string | null {
  const entry = cached(item);
  return (entry && !('miss' in entry) && entry.o?.toLowerCase()) || null;
}

/**
 * Dil bilgisi olmayan içerikler için TMDB'ye bakar (sırayla, en çok `limit`
 * tane). "Yerli" filtresi seçilince çağrılır; biten her içerikte `onProgress`.
 */
export function ensureTmdbLanguage(items: MediaItem[], onProgress: () => void, limit = 400): () => void {
  if (!tmdbKey()) return () => {};
  let stopped = false;
  const todo = items.filter(i => tmdbIsTurkish(i) === null && !(cached(i) && 'miss' in cached(i)!)).slice(0, limit);
  for (const item of todo) {
    const entry = cache[keyOf(item)];
    // Eski kayıt (dil yok): yeniden bakılsın.
    if (entry && !('miss' in entry) && entry.o === undefined) delete cache[keyOf(item)];
    void resolve(item).then(() => {
      if (!stopped) onProgress();
    });
  }
  return () => {
    stopped = true;
  };
}

// ── Elle eşleştirme ────────────────────────────────────────────────────

const matchListeners = new Set<() => void>();
let matchVersion = 0;

/** Elle eşleştirme her değiştiğinde artar; görseller ve detaylar yeniden okunur. */
export function useMatchVersion(): number {
  return useSyncExternalStore(
    l => {
      matchListeners.add(l);
      return () => matchListeners.delete(l);
    },
    () => matchVersion,
  );
}

export interface TmdbCandidate {
  id: number;
  title: string;
  originalTitle: string;
  year: string | null;
  posterPath: string | null;
  overview: string;
}

/** "Yanlış eşleşme mi?" penceresi için TMDB adayları. */
export async function searchTmdbCandidates(item: MediaItem, query: string): Promise<TmdbCandidate[]> {
  const text = query.trim();
  if (!text) return [];
  const isSeries = item.mediaType === 'series';
  const found = await tmdb<{results: Array<SearchResult & {poster_path?: string | null; overview?: string}>}>(
    isSeries ? '/search/tv' : '/search/movie',
    {query: text, language: 'tr-TR'},
  );
  return found.results.slice(0, 12).map(r => ({
    id: r.id,
    title: r.title ?? r.name ?? '',
    originalTitle: r.original_title ?? r.original_name ?? '',
    year: ((isSeries ? r.first_air_date : r.release_date) ?? '').slice(0, 4) || null,
    posterPath: r.poster_path ?? null,
    overview: r.overview ?? '',
  }));
}

/** İçeriğin şu an eşleştiği TMDB kimliği (önbellekten); yoksa null. */
export function currentTmdbId(item: MediaItem): number | null {
  const entry = cached(item);
  return entry && !('miss' in entry) ? entry.i : null;
}

/** İçerik elle mi eşleştirilmiş? */
export function isManualMatch(item: MediaItem): boolean {
  const entry = cached(item);
  return Boolean(entry && !('miss' in entry) && entry.m);
}

/**
 * İçeriği seçilen TMDB kaydına bağlar; `null` verilirse elle eşleştirme
 * silinir ve bir sonraki bakışta otomatik arama yeniden yapılır. Aynı ad ve
 * yılı taşıyan bütün kartlar aynı kaydı kullanır.
 */
export async function setTmdbMatch(item: MediaItem, candidate: TmdbCandidate | null): Promise<void> {
  const key = keyOf(item);
  if (candidate) {
    const isSeries = item.mediaType === 'series';
    const details = await tmdb<SearchResult>(`/${isSeries ? 'tv' : 'movie'}/${candidate.id}`, {language: 'tr-TR'});
    const entry = await entryFor(item, {...details, id: candidate.id});
    cache[key] = 'miss' in entry ? entry : {...entry, m: 1};
  } else {
    delete cache[key];
  }
  inflight.delete(key);
  saveCache();
  matchVersion++;
  matchListeners.forEach(l => l());
}

/** Çıkış tarihi gelecekte mi? Yalnızca TMDB'de daha önce bakılmış filmler için bilinir. */
export function isUpcomingItem(item: MediaItem): boolean {
  return toArtwork(cached(item), 'card')?.isUpcoming ?? false;
}

// ── Yeni eşleşmeleri duyurma ───────────────────────────────────────────

const lookupListeners = new Set<() => void>();
let lookupVersion = 0;
let lookupTimer: number | undefined;

/** Art arda gelen eşleşmeler tek duyuruda toplanır (şeritler her kartta yeniden kurulmasın). */
function announceLookup() {
  if (lookupTimer !== undefined) return;
  lookupTimer = window.setTimeout(() => {
    lookupTimer = undefined;
    lookupVersion++;
    lookupListeners.forEach(l => l());
  }, 1500);
}

/**
 * TMDB eşleşmeleri (orijinal dil, çıkış tarihi) geldikçe artar. Bu bilgiye
 * dayanan listeler (yerli yapımlar) bununla yeniden hesaplanır.
 */
export function useTmdbLookupVersion(): number {
  return useSyncExternalStore(
    l => {
      lookupListeners.add(l);
      return () => lookupListeners.delete(l);
    },
    () => lookupVersion,
  );
}

/** TMDB görsel adresi; yol boşsa null. */
export function tmdbImage(path: string | null | undefined, size: 'w92' | 'w185' | 'w300' | 'w500' | 'w780' | 'w1280' | 'h632' | 'original'): string | null {
  if (!path) return null;
  // Hafif modda büyük arka planlar bir boy küçük iner: çözülmüş 1280 px görsel ~3,7 MB bellek tutar.
  const fit = !isLight() ? size : size === 'original' ? 'w1280' : size === 'w1280' ? 'w780' : size;
  return `${IMAGES}/${fit}${path}`;
}

export type ArtworkSize = 'small' | 'card' | 'hero';

/** `small` görsel 300 px genişliğinde; bu kadar ekran pikseline kadar büyütülmeden yeter. */
const SMALL_BACKDROP_MAX_PX = 330;

/**
 * Kart için yeterli en küçük görsel boyutu. Kartın ekranda kapladığı gerçek piksel
 * (CSS genişliği × ekran yoğunluğu) küçük görsele sığıyorsa 780 px'lik görsel istenmez:
 * çözülmüş hâli yedi kat bellek tutar, ana sayfada yüzün üstünde kart vardır.
 * Genişlik bilinmiyorsa (0) eski davranış: `card`.
 */
export function cardBackdropSize(cssWidth: number, devicePixelRatio: number): ArtworkSize {
  if (!(cssWidth > 0)) return 'card';
  const ratio = devicePixelRatio > 0 ? devicePixelRatio : 1;
  return cssWidth * ratio <= SMALL_BACKDROP_MAX_PX ? 'small' : 'card';
}
const BACKDROP_SIZES: Record<ArtworkSize, string> = {small: 'w300', card: 'w780', hero: 'w1280'};
const LOGO_SIZES: Record<ArtworkSize, string> = {small: 'w185', card: 'w300', hero: 'w500'};

function toArtwork(entry: CacheEntry | null | undefined, size: ArtworkSize): Artwork | null {
  if (!entry || 'miss' in entry) return null;
  return {
    backdrop: entry.b ? `${IMAGES}/${BACKDROP_SIZES[isLight() && size === 'hero' ? 'card' : size]}${entry.b}` : null,
    poster: tmdbImage(entry.p, 'w300'),
    logo: entry.l ? `${IMAGES}/${LOGO_SIZES[size]}${entry.l}` : null,
    isUpcoming: Boolean(entry.r && /^\d{4}-\d{2}-\d{2}$/.test(entry.r) && new Date(`${entry.r}T00:00:00`) > new Date()),
  };
}

/**
 * İçeriğin arka plan görseli ve logosu. `isEnabled` yanlışken istek atılmaz
 * (ekranda görünmeyen kartlar için). Bulunamazsa ya da anahtar yoksa null.
 */
export function useArtwork(item: MediaItem | null, isEnabled = true, size: ArtworkSize = 'card', delayMs = 0): Artwork | null {
  return useArtworkState(item, isEnabled, size, delayMs)[0];
}

/** useArtwork + TMDB yanıtı henüz gelmediyse true (geçici görsel gösterip sonra değiştirmemek için). */
export function useArtworkState(item: MediaItem | null, isEnabled = true, size: ArtworkSize = 'card', delayMs = 0): [Artwork | null, boolean] {
  const key = useTmdbKey();
  const version = useMatchVersion();
  const [entry, setEntry] = useState<CacheEntry | null | undefined>(() => (item ? cached(item) : undefined));
  useEffect(() => {
    if (!item) {
      setEntry(undefined);
      return;
    }
    const known = cached(item);
    setEntry(known);
    if (known || !isEnabled || !key) return;
    let isCurrent = true;
    let leave: (() => void) | undefined;
    const load = () => {
      const search = follow(item);
      leave = search.leave;
      void search.promise.then(found => {
        if (isCurrent) setEntry(found);
      });
    };
    const timer = delayMs ? window.setTimeout(load, delayMs) : undefined;
    if (!delayMs) load();
    return () => {
      window.clearTimeout(timer);
      isCurrent = false;
      leave?.();
    };
  }, [item, isEnabled, key, version, delayMs]);
  return [toArtwork(entry, size), entry === undefined && Boolean(item && key)];
}

/**
 * Eleman ekrana yaklaşınca true olur (bir kez); kartların görselini tembel yükler.
 * `isEnabled` yanlışken izlenmez: sonucu kullanmayacak kart boşuna ikinci kez çizilmez.
 */
export function useNearViewport<T extends Element>(isEnabled = true): [RefObject<T | null>, boolean, number] {
  const ref = useRef<T | null>(null);
  const [isNear, setIsNear] = useState(false);
  // Öğenin yaklaştığı andaki genişliği: karta uygun görsel boyutunu seçmek için.
  const [nearWidth, setNearWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el || isNear || !isEnabled) return;
    // Genişlik gözlemciden okunur; `clientWidth` her kartta yerleşimi yeniden hesaplatıyordu.
    const reached = (width: number) => {
      setNearWidth(width);
      setIsNear(true);
    };
    if (typeof IntersectionObserver === 'undefined') {
      reached(el.clientWidth);
      return;
    }
    const observer = new IntersectionObserver(
      entries => {
        const near = entries.find(e => e.isIntersecting);
        if (near) {
          reached(near.boundingClientRect.width);
          observer.disconnect();
        }
      },
      {rootMargin: '400px'},
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [isNear, isEnabled]);
  return [ref, isNear, nearWidth];
}

// ── Logo okunurluğu ────────────────────────────────────────────────────

const logoTone = new Map<string, boolean>();
/** Uzun gezinmede büyümesin; unutulan logo gerekince yeniden ölçülür. */
const MAX_TONES = 1000;

/** Logonun ortalama parlaklığını küçük bir tuvalde ölçer; koyuysa true. Sonuç hatırlanır. */
export function isDarkLogo(url: string): Promise<boolean> {
  const known = logoTone.get(url);
  if (known !== undefined) return Promise.resolve(known);
  return new Promise(resolve => {
    const image = new Image();
    image.crossOrigin = 'anonymous';
    image.onerror = () => resolve(false);
    image.onload = () => {
      let dark = false;
      try {
        const canvas = document.createElement('canvas');
        canvas.width = 32;
        canvas.height = 16;
        const context = canvas.getContext('2d', {willReadFrequently: true});
        if (context) {
          context.drawImage(image, 0, 0, canvas.width, canvas.height);
          const data = context.getImageData(0, 0, canvas.width, canvas.height).data;
          let sum = 0;
          let weight = 0;
          for (let i = 0; i < data.length; i += 4) {
            const alpha = data[i + 3] / 255;
            if (alpha < 0.3) continue;
            sum += ((0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]) / 255) * alpha;
            weight += alpha;
          }
          dark = weight > 0 && sum / weight < 0.25;
        }
      } catch {
        // Tuval okunamadı (CORS): olduğu gibi bırak.
      }
      if (logoTone.size >= MAX_TONES) logoTone.clear();
      logoTone.set(url, dark);
      resolve(dark);
    };
    // Ölçüm için en küçük boyut yeter.
    image.src = url.replace(/\/t\/p\/w\d+\//, '/t/p/w92/');
  });
}

/**
 * Logo koyu renkli mi? Koyu arka planda kaybolan (siyah) logolar beyaza
 * çevrilerek gösterilir. Küçük boyutu bir tuvale çizilip ortalama
 * parlaklığına bakılır; sonuç oturum boyunca hatırlanır.
 */
export function useIsDarkLogo(url: string | null): boolean {
  const [isDark, setIsDark] = useState(() => (url ? logoTone.get(url) ?? false : false));
  useEffect(() => {
    if (!url) {
      setIsDark(false);
      return;
    }
    const known = logoTone.get(url);
    if (known !== undefined) {
      setIsDark(known);
      return;
    }
    let isCurrent = true;
    void isDarkLogo(url).then(dark => {
      if (isCurrent) setIsDark(dark);
    });
    return () => {
      isCurrent = false;
    };
  }, [url]);
  return isDark;
}
