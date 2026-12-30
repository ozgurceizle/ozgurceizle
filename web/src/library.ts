import {api, type MediaItem} from './api';
import {tmdb, tmdbImage, tmdbKey, type TmdbType} from './artwork';
import {ageLimit} from './parental';
import {itemNames, matchCatalog, namesOf, type TmdbTitle} from './tmdbMatch';

/**
 * Uygulamanın tam kataloğu. Siteler ana sayfalarında yalnız birkaç yüz içerik gösterir;
 * listeler bu yüzden TMDB'deki bütün yapımlarla sürer ve aşağı indikçe uzar. Buradan
 * açılan içerik önce kaynaklarda bulunur (`findPlayable`), sonra oynatılır.
 */

export type LibrarySort = 'default' | 'newest' | 'oldest' | 'rating' | 'title';

export interface LibraryQuery {
  types: TmdbType[];
  /** Uygulamadaki tür adları (`GENRES`); birden çoksa hepsi aranır. */
  genres?: string[];
  sort?: LibrarySort;
  /** En erken yapım yılı ya da `old`: 2000 öncesi. */
  year?: string;
  rating?: number;
  origin?: 'local' | 'foreign';
  duration?: 'short' | 'mid' | 'long';
  language?: string;
}

/** TMDB kimlikleri. `k` ile başlayan anahtar kelimedir: TMDB'de o türün kendisi yok. */
const GENRE_IDS: Record<string, Partial<Record<TmdbType, string>>> = {
  Aksiyon: {movie: '28', tv: '10759'},
  Komedi: {movie: '35', tv: '35'},
  Dram: {movie: '18', tv: '18'},
  Korku: {movie: '27', tv: 'k315058'},
  Gerilim: {movie: '53', tv: 'k316362|12565'},
  'Bilim Kurgu': {movie: '878', tv: '10765'},
  Fantastik: {movie: '14', tv: '10765'},
  Macera: {movie: '12', tv: '10759'},
  Romantik: {movie: '10749', tv: 'k9840'},
  Suç: {movie: '80', tv: '80'},
  Gizem: {movie: '9648', tv: '9648'},
  Animasyon: {movie: '16', tv: '16'},
  Anime: {movie: '16', tv: '16'},
  Aile: {movie: '10751', tv: '10751'},
  Belgesel: {movie: '99', tv: '99'},
  Savaş: {movie: '10752', tv: '10768'},
  Tarih: {movie: '36'},
  Biyografi: {movie: 'k5565'},
  Müzik: {movie: '10402'},
  Western: {movie: '37', tv: '37'},
  Spor: {movie: 'k6075', tv: 'k6075'},
};

/** Bu türün bu tipte tam listesi var mı? */
export const hasLibrary = (genre: string, type: TmdbType) => !!GENRE_IDS[genre]?.[type];

/** TMDB bir listenin en çok bu kadar sayfasını verir (20'şer içerik). */
const MAX_PAGES = 500;
const PAGE_SIZE = 20;
export const LIBRARY_LIMIT = MAX_PAGES * PAGE_SIZE;
const DAY_MS = 86_400_000;
const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);

const SORTS: Record<LibrarySort, Record<TmdbType, string>> = {
  default: {movie: 'popularity.desc', tv: 'popularity.desc'},
  newest: {movie: 'primary_release_date.desc', tv: 'first_air_date.desc'},
  oldest: {movie: 'primary_release_date.asc', tv: 'first_air_date.asc'},
  rating: {movie: 'vote_average.desc', tv: 'vote_average.desc'},
  title: {movie: 'title.asc', tv: 'name.asc'},
};

/** `/discover` isteği; bu tipte karşılığı olmayan tür seçildiyse null. */
export function discoverParams(query: LibraryQuery, type: TmdbType): Record<string, string | undefined> | null {
  const genres: string[] = [];
  let keywords: string | undefined;
  for (const name of query.genres ?? []) {
    const id = GENRE_IDS[name]?.[type];
    if (!id) return null;
    if (id.startsWith('k')) keywords = id.slice(1);
    else genres.push(id);
  }
  const sort = query.sort ?? 'default';
  const language = query.genres?.includes('Anime') ? 'ja' : query.origin === 'local' ? 'tr' : query.language;
  const date = type === 'movie' ? 'primary_release_date' : 'first_air_date';
  // Yalnız sinemada olan yeni filmler kaynaklarda bulunmaz.
  const until = query.year === 'old' ? '1999-12-31' : day(Date.now() - (type === 'movie' ? 45 : 0) * DAY_MS);
  const minutes = query.duration ? {short: [1, 90], mid: [91, 120], long: [121, 0]}[query.duration] : [0, 0];
  return {
    language: 'tr-TR',
    include_adult: 'false',
    sort_by: SORTS[sort][type],
    // Kimsenin izlemediği kayıtlar elenir; puan sıralamasında üç oyluk "10,0"lar başa geçmez.
    'vote_count.gte': sort === 'rating' ? (language === 'tr' ? '50' : '300') : language === 'tr' ? '3' : '15',
    'vote_average.gte': query.rating ? String(query.rating) : undefined,
    with_genres: [...new Set(genres)].join(',') || undefined,
    with_keywords: keywords,
    with_original_language: language,
    [`${date}.gte`]: query.year && query.year !== 'old' ? `${query.year}-01-01` : undefined,
    [`${date}.lte`]: until,
    'with_runtime.gte': minutes[0] ? String(minutes[0]) : undefined,
    'with_runtime.lte': minutes[1] ? String(minutes[1]) : undefined,
  };
}

interface Raw {
  id: number;
  title?: string;
  name?: string;
  original_title?: string;
  original_name?: string;
  original_language?: string;
  release_date?: string;
  first_air_date?: string;
  poster_path?: string | null;
  vote_average?: number;
  popularity?: number;
  overview?: string;
}

const TMDB_ONLY = 'tmdb';
/** Yalnız TMDB'den bilinen, kaynakta henüz aranmamış içerik mi? */
export const isUnresolved = (item: MediaItem) => item.providerId === TMDB_ONLY;

function toItem(raw: Raw, type: TmdbType): MediaItem {
  return {
    title: raw.title ?? raw.name ?? '',
    originalTitle: raw.original_title ?? raw.original_name ?? null,
    url: `tmdb:${type}/${raw.id}`,
    poster: tmdbImage(raw.poster_path, 'w300') ?? '',
    year: dateOf(raw).slice(0, 4) || null,
    rating: raw.vote_average ? raw.vote_average.toFixed(1) : null,
    description: raw.overview || null,
    mediaType: type === 'tv' ? 'series' : 'movie',
    providerId: TMDB_ONLY,
    providerName: '',
    episodes: [],
    alternateMatches: [],
  };
}

const dateOf = (raw: Raw) => raw.release_date ?? raw.first_air_date ?? '';

/** Film ve dizi listeleri tek sırada birleşirken hangisi önce gelir. */
const ORDER: Record<LibrarySort, (a: Raw, b: Raw) => number> = {
  default: (a, b) => (b.popularity ?? 0) - (a.popularity ?? 0),
  newest: (a, b) => dateOf(b).localeCompare(dateOf(a)),
  oldest: (a, b) => dateOf(a).localeCompare(dateOf(b)),
  rating: (a, b) => (b.vote_average ?? 0) - (a.vote_average ?? 0),
  title: (a, b) => (a.title ?? a.name ?? '').localeCompare(b.title ?? b.name ?? '', 'tr'),
};

interface Stream {
  type: TmdbType;
  params: Record<string, string | undefined>;
  page: number;
  pages: number;
  total: number;
  buffer: Raw[];
}

export interface FeedState {
  items: MediaItem[];
  /** Listedeki toplam içerik; ilk yanıta kadar 0. */
  total: number;
  isLoading: boolean;
  isDone: boolean;
  hasFailed: boolean;
}

interface RawPage {
  results: Raw[];
  total_pages: number;
  total_results: number;
}

const isLatin = (text: string | undefined) => !text || /\p{Script=Latin}|\d/u.test(text);
const nameOf = (raw: Raw) => raw.title ?? raw.name;

/** Türkçe adı olmayan yapım TMDB'den özgün yazısıyla ("危机航线") gelir; yerine İngilizce adı konur. */
async function fetchPage({type, params}: Stream, page: number): Promise<RawPage> {
  const ask = (language: string) => tmdb<RawPage>(`/discover/${type}`, {...params, language, page: String(page)});
  const data = await ask('tr-TR');
  if (data.results.every(raw => isLatin(nameOf(raw)))) return data;
  const english = await ask('en-US').catch(() => null);
  const names = new Map(english?.results.map(raw => [raw.id, nameOf(raw)]));
  return {
    ...data,
    results: data.results.map(raw => {
      const name = isLatin(nameOf(raw)) ? undefined : names.get(raw.id);
      return name ? {...raw, [type === 'tv' ? 'name' : 'title']: name} : raw;
    }),
  };
}

/** Bir listenin aşağı indikçe uzayan hâli. */
export class Feed {
  state: FeedState;
  private streams: Stream[];
  private known = new Set<string>();
  private listeners = new Set<() => void>();

  constructor(private query: LibraryQuery) {
    // Yaş sınırlı profilde yalnız süzgeçten geçmiş katalog gösterilir.
    this.streams = !tmdbKey() || ageLimit() ? [] : query.types.flatMap(type => {
      const params = discoverParams(query, type);
      return params ? [{type, params, page: 0, pages: 1, total: 0, buffer: []}] : [];
    });
    this.state = {items: [], total: 0, isLoading: false, isDone: !this.streams.length, hasFailed: false};
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  private set(next: Partial<FeedState>) {
    this.state = {...this.state, ...next};
    this.listeners.forEach(listener => listener());
  }

  /** Sıradaki içerikleri getirir; istek sürüyorsa ya da liste bittiyse bir şey yapmaz. */
  async more(): Promise<void> {
    if (this.state.isLoading || this.state.isDone) return;
    this.set({isLoading: true, hasFailed: false});
    const added: MediaItem[] = [];
    try {
      while (added.length < PAGE_SIZE && this.streams.some(s => s.buffer.length || s.page < s.pages)) {
        await Promise.all(this.streams.filter(s => !s.buffer.length && s.page < s.pages).map(s => this.fill(s)));
        this.drain(added);
      }
    } catch {
      this.finish(added, true);
      return;
    }
    this.finish(added, false);
  }

  private finish(added: MediaItem[], hasFailed: boolean) {
    this.set({
      items: added.length ? [...this.state.items, ...added] : this.state.items,
      total: this.streams.reduce((sum, s) => sum + s.total, 0),
      isDone: this.streams.every(s => !s.buffer.length && s.page >= s.pages),
      isLoading: false,
      hasFailed,
    });
  }

  private async fill(stream: Stream) {
    // Toplam ilk yanıtta öğrenilir; sonra ikişer sayfa, hızlı kaydırmada liste yetişsin.
    const count = stream.page ? Math.min(2, stream.pages - stream.page) : 1;
    const pages = await Promise.all(Array.from({length: count}, (_, i) => fetchPage(stream, stream.page + 1 + i)));
    stream.page += count;
    stream.pages = Math.min(pages[0]!.total_pages, MAX_PAGES);
    stream.total = Math.min(pages[0]!.total_results, LIBRARY_LIMIT);
    for (const raw of pages.flatMap(p => p.results)) {
      const url = `${stream.type}/${raw.id}`;
      if (!raw.poster_path || !(raw.title || raw.name) || this.known.has(url)) continue;
      if (this.query.origin === 'foreign' && raw.original_language === 'tr') continue;
      this.known.add(url);
      stream.buffer.push(raw);
    }
  }

  /** Sıradaki en öndekini alır; biten tamponun yerine sayfa gelmeden devam edilmez. */
  private drain(into: MediaItem[]) {
    const order = ORDER[this.query.sort ?? 'default'];
    while (this.streams.every(s => s.buffer.length || s.page >= s.pages)) {
      const ready = this.streams.filter(s => s.buffer.length);
      if (!ready.length) return;
      const next = ready.reduce((best, s) => (order(s.buffer[0]!, best.buffer[0]!) < 0 ? s : best));
      into.push(toItem(next.buffer.shift()!, next.type));
    }
  }
}

/** Son listeler bellekte durur: geri dönünce kalınan uzunlukta açılır. */
const MAX_FEEDS = 24;
const feeds = new Map<string, Feed>();

export function feedFor(query: LibraryQuery): Feed {
  const id = JSON.stringify([query, !!tmdbKey(), ageLimit()]);
  const feed = feeds.get(id) ?? new Feed(query);
  feeds.delete(id);
  feeds.set(id, feed);
  if (feeds.size > MAX_FEEDS) feeds.delete(feeds.keys().next().value!);
  return feed;
}

export function titleOf(item: MediaItem): TmdbTitle {
  return {
    id: Number(/^tmdb:\w+\/(\d+)$/.exec(item.url)?.[1] ?? 0), type: item.mediaType === 'series' ? 'tv' : 'movie', title: item.title,
    originalTitle: item.originalTitle ?? '', year: item.year ?? null, backdropPath: null,
    posterPath: /image\.tmdb\.org\/t\/p\/\w+(\/.+)$/.exec(item.poster)?.[1] ?? null,
  };
}

/** TMDB listesinden, kaynaklarda zaten bulunmuş olanları çıkarır. */
export function withoutKnown(local: MediaItem[], remote: MediaItem[]): MediaItem[] {
  if (!remote.length || !local.length) return remote;
  const names = new Set<string>();
  for (const item of local) {
    const own = itemNames(item);
    names.add(own.title);
    if (own.original) names.add(own.original);
  }
  const maybe = (item: MediaItem) => namesOf(item.title, item.originalTitle).some(name => names.has(name));
  return remote.filter(item => !maybe(item) || !matchCatalog(local, titleOf(item)));
}

/**
 * Kaynaklarda bulunanlar ile tam liste. Sıralama yoksa hemen oynatılabilenler önce;
 * varsa ikisi sırayı bozmadan iç içe geçer ve henüz gelmeyen sayfaya düşenler bekler.
 */
export function mergeTitles(local: MediaItem[], remote: MediaItem[], compare?: (a: MediaItem, b: MediaItem) => number, isDone = true): MediaItem[] {
  const rest = withoutKnown(local, remote);
  if (!rest.length) return local;
  if (!compare) return [...local, ...rest];
  const out: MediaItem[] = [];
  let next = 0;
  for (const item of rest) {
    while (next < local.length && compare(local[next]!, item) <= 0) out.push(local[next++]!);
    out.push(item);
  }
  return isDone ? [...out, ...local.slice(next)] : out;
}

/** Yavaş siteler ilk yanıttan sonra tamamlanır; bulunamayan içerik bu aralıklarla yeniden sorulur. */
const ASK_AGAIN_MS = [2500, 5000];

/** TMDB içeriğinin kaynaklardaki karşılığı: önce katalog, sonra Türkçe ve özgün adla arama. */
export async function findPlayable(wanted: TmdbTitle, catalog: MediaItem[], askAgain = ASK_AGAIN_MS): Promise<MediaItem | null> {
  const known = matchCatalog(catalog, wanted);
  if (known) return known;
  // Siteler Korece ya da Japonca yazmaz: özgün adın yerine İngilizcesi aranır.
  if (wanted.id && !isLatin(wanted.originalTitle)) {
    const english = await tmdb<Raw>(`/${wanted.type}/${wanted.id}`, {language: 'en-US'}).then(nameOf, () => undefined);
    if (english) wanted = {...wanted, title: isLatin(wanted.title) ? wanted.title : english, originalTitle: english};
  }
  const names = [...new Set([wanted.title, wanted.originalTitle].filter(name => name && isLatin(name)))];
  let failure: unknown;
  for (const delay of [0, ...askAgain]) {
    if (delay) await new Promise(resolve => setTimeout(resolve, delay));
    failure = undefined;
    for (const name of names) {
      try {
        const hit = matchCatalog(await api.search(name), wanted);
        if (hit) return {...hit, poster: hit.poster || (tmdbImage(wanted.posterPath, 'w300') ?? '')};
      } catch (reason) { failure = reason; }
    }
  }
  if (failure) throw failure;
  return null;
}
