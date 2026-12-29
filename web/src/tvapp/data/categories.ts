import {createSignal} from 'solid-js';
import {api, type MediaItem, type MediaType} from '../../api';
import {tmdb, tmdbImage, tmdbKey, type TmdbType} from '../../artwork';
import {isAnime} from './catalog';
import {isLocal} from '../../local';
import {metaOf} from '../../meta';
import {ageLimit} from '../../parental';
import {readStorage} from '../../player/playerUtils';
import {itemNames, matchCatalog, normalize, type TmdbTitle} from '../../tmdbMatch';
import {createResource} from '../core/resource';

export interface Category {
  id: string;
  title: string;
  /** TMDB tür kimlikleri; o türde karşılığı yoksa alan boş kalır. */
  movie?: string;
  tv?: string;
  /** Sitelerden okunan tür adı (meta.ts); başlıkla aynıysa yazılmaz. */
  genre?: string;
  language?: string;
}

export const CATEGORIES: Category[] = [
  {id: 'aksiyon', title: 'Aksiyon', movie: '28', tv: '10759'},
  {id: 'komedi', title: 'Komedi', movie: '35', tv: '35'},
  {id: 'dram', title: 'Dram', movie: '18', tv: '18'},
  {id: 'bilimkurgu', title: 'Bilim Kurgu', movie: '878', tv: '10765'},
  {id: 'korku', title: 'Korku', movie: '27'},
  {id: 'gerilim', title: 'Gerilim', movie: '53'},
  {id: 'suc', title: 'Suç', movie: '80', tv: '80'},
  {id: 'gizem', title: 'Gizem', movie: '9648', tv: '9648'},
  {id: 'romantik', title: 'Romantik', movie: '10749', tv: '10766'},
  {id: 'fantastik', title: 'Fantastik', movie: '14', tv: '10765'},
  {id: 'macera', title: 'Macera', movie: '12', tv: '10759'},
  {id: 'yerli', title: 'Yerli', movie: '', tv: '', language: 'tr'},
  {id: 'anime', title: 'Anime', movie: '16', tv: '16', language: 'ja'},
  {id: 'animasyon', title: 'Animasyon', movie: '16', tv: '16'},
  {id: 'aile', title: 'Aile', movie: '10751', tv: '10751'},
  {id: 'belgesel', title: 'Belgesel', movie: '99', tv: '99'},
  {id: 'savas', title: 'Savaş', movie: '10752', tv: '10768'},
  {id: 'tarih', title: 'Tarih', movie: '36'},
  {id: 'muzik', title: 'Müzik', movie: '10402'},
  {id: 'western', title: 'Western', movie: '37', tv: '37'},
];

/** Katalogda bu kategoriye giren içerikler; bunlar hemen oynatılabilir ve listenin başında durur. */
export function localTitles(items: MediaItem[]): (category: Category) => MediaItem[] {
  const groups = new Map<string, MediaItem[]>();
  const put = (key: string, item: MediaItem) => {
    const list = groups.get(key);
    if (list) list.push(item);
    else groups.set(key, [item]);
  };
  // Tek geçiş: her kategori için kataloğu baştan taramak zayıf TV'de hissedilir.
  for (const item of items) {
    if (isLocal(item)) put('yerli', item);
    if (isAnime(item)) put('anime', item);
    for (const genre of metaOf(item)?.genres ?? []) if (genre !== 'Anime') put(genre, item);
  }
  return category => groups.get(category.id) ?? groups.get(category.genre ?? category.title) ?? [];
}

/** Filmler/Diziler'de "Popüler" katalogdan sonra bununla sürer. */
export const POPULAR: Category = {id: 'populer', title: 'Popüler', movie: '', tv: ''};

interface Raw {
  id: number;
  title?: string;
  name?: string;
  original_title?: string;
  original_name?: string;
  release_date?: string;
  first_air_date?: string;
  poster_path?: string | null;
  backdrop_path?: string | null;
  vote_average?: number;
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
    year: (raw.release_date ?? raw.first_air_date ?? '').slice(0, 4) || null,
    rating: raw.vote_average ? raw.vote_average.toFixed(1) : null,
    description: raw.overview || null,
    mediaType: type === 'tv' ? 'series' : 'movie',
    providerId: TMDB_ONLY,
    providerName: '',
    episodes: [],
    alternateMatches: [],
  };
}

async function discover(category: Category, type: TmdbType, page: number): Promise<{items: MediaItem[]; pages: number; backdrop: string | null}> {
  const genres = category[type];
  // Yaş sınırlı profilde yalnız süzgeçten geçmiş katalog gösterilir.
  if (genres === undefined || !tmdbKey() || ageLimit()) return {items: [], pages: 0, backdrop: null};
  // Yalnız sinemada olan yeni filmler kaynaklarda bulunmaz; liste onlarla başlamasın.
  const until = new Date(Date.now() - (type === 'movie' ? 45 : 0) * 86_400_000).toISOString().slice(0, 10);
  const data = await tmdb<{results: Raw[]; total_pages: number}>(`/discover/${type}`, {
    language: 'tr-TR',
    include_adult: 'false',
    sort_by: 'popularity.desc',
    'vote_count.gte': category.language === 'tr' ? '20' : '200',
    with_genres: genres,
    with_original_language: category.language,
    [type === 'movie' ? 'primary_release_date.lte' : 'first_air_date.lte']: until,
    page: String(page),
  });
  return {
    items: data.results.filter(r => r.poster_path && (r.title || r.name)).map(r => toItem(r, type)),
    pages: Math.min(data.total_pages, 15),
    backdrop: data.results.find(r => r.backdrop_path)?.backdrop_path ?? null,
  };
}

interface Feed {
  items: MediaItem[];
  page: number;
  done: boolean;
  loading: boolean;
}
const EMPTY: Feed = {items: [], page: 0, done: false, loading: false};
const feeds = new Map<string, ReturnType<typeof createSignal<Feed>>>();

function feedOf(category: Category, type: MediaType) {
  const key = category.id + '/' + type;
  let feed = feeds.get(key);
  if (!feed) feeds.set(key, feed = createSignal<Feed>(EMPTY));
  return feed;
}

export const readFeed = (category: Category, type: MediaType) => feedOf(category, type)[0]();

/** Sıradaki sayfayı getirir; istek sürüyorsa ya da liste bittiyse bir şey yapmaz. */
export async function moreOf(category: Category, type: MediaType): Promise<void> {
  const [feed, set] = feedOf(category, type);
  const before = feed();
  if (before.loading || before.done) return;
  set({...before, loading: true});
  try {
    const next = await discover(category, type === 'series' ? 'tv' : 'movie', before.page + 1);
    const known = new Set(before.items.map(i => i.url));
    set({
      items: [...before.items, ...next.items.filter(i => !known.has(i.url))],
      page: before.page + 1, done: before.page + 1 >= next.pages, loading: false,
    });
  } catch { set({...before, loading: false}); }
}

/** Katalogdakiler önce; TMDB listesinde aynı yapım varsa ikinci kez gösterilmez. */
export function mergeTitles(local: MediaItem[], remote: MediaItem[]): MediaItem[] {
  if (!remote.length) return local;
  const names = new Set<string>();
  for (const item of local) {
    const own = itemNames(item);
    names.add(own.title);
    if (own.original) names.add(own.original);
  }
  const maybe = (item: MediaItem) => names.has(normalize(item.title)) || names.has(normalize(item.originalTitle ?? ''));
  return [...local, ...remote.filter(item => !maybe(item) || !matchCatalog(local, titleOf(item)))];
}

function titleOf(item: MediaItem): TmdbTitle {
  return {
    id: 0, type: item.mediaType === 'series' ? 'tv' : 'movie', title: item.title,
    originalTitle: item.originalTitle ?? '', year: item.year ?? null, backdropPath: null, posterPath: null,
  };
}

/** TMDB içeriğinin kaynaklardaki karşılığı: önce katalog, sonra Türkçe ve özgün adla arama. */
export async function findPlayable(item: MediaItem, catalog: MediaItem[]): Promise<MediaItem | null> {
  const wanted = titleOf(item);
  const known = matchCatalog(catalog, wanted);
  if (known) return known;
  let failure: unknown;
  for (const name of new Set([item.title, item.originalTitle].filter((n): n is string => !!n))) {
    try {
      const hit = matchCatalog(await api.search(name), wanted);
      if (hit) return {...hit, poster: hit.poster || item.poster};
    } catch (reason) { failure = reason; }
  }
  if (failure) throw failure;
  return null;
}

const ART_KEY = 'ozgurceizle.tvCategoryArt.v1';
const ART_MS = 7 * 24 * 60 * 60 * 1000;
type Art = Record<string, string>;
const saved = readStorage<{at?: number; art?: Art}>(ART_KEY, raw => JSON.parse(raw) ?? {}, {});
const [art, setArt] = createSignal<Art>(saved.at && Date.now() - saved.at < ART_MS ? saved.art ?? {} : {});
let artRequest: Promise<void> | undefined;

/** Kategori karolarının sahne görselleri; haftada bir yenilenir, aynı kare iki karoda kullanılmaz. */
export function categoryArt(category: Category): string | null {
  return tmdbImage(art()[category.id], 'w780');
}
export function loadCategoryArt(): Promise<void> {
  if (Object.keys(art()).length || !tmdbKey()) return Promise.resolve();
  return artRequest ??= (async () => {
    const next: Art = {};
    const used = new Set<string>();
    for (let i = 0; i < CATEGORIES.length; i += 4) {
      const group = CATEGORIES.slice(i, i + 4);
      const lists = await Promise.all(group.map(c => tmdb<{results: Raw[]}>('/discover/movie', {
        language: 'tr-TR', include_adult: 'false', sort_by: 'vote_count.desc',
        with_genres: c.movie, with_original_language: c.language, 'certification_country': 'US', 'certification.lte': 'PG-13',
      }).then(d => d.results).catch((): Raw[] => [])));
      group.forEach((c, n) => {
        const pick = lists[n]!.find(r => r.backdrop_path && !used.has(r.backdrop_path))?.backdrop_path;
        if (pick) { next[c.id] = pick; used.add(pick); }
      });
      setArt({...next});
    }
    if (Object.keys(next).length) localStorage.setItem(ART_KEY, JSON.stringify({at: Date.now(), art: next}));
    else artRequest = undefined;
  })();
}

/** Kaynaklarda arama durumu; TMDB'den açılan içeriğin sayfasında kullanılır. */
export function createFinder(item: MediaItem, catalog: () => MediaItem[]) {
  return createResource(() => isUnresolved(item) && item, wanted => findPlayable(wanted, catalog()));
}
