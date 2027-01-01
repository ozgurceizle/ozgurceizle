import {createSignal} from 'solid-js';
import type {MediaItem, MediaType} from '../../api';
import {tmdb, tmdbImage, tmdbKey, type TmdbType} from '../../artwork';
import {kopruModu} from '../../kopruModu';
import {isAnime} from './catalog';
import {isLocal} from '../../local';
import {metaOf} from '../../meta';
import {readStorage, writeStorage} from '../../player/playerUtils';
import {discoverParams, findPlayable, hasLibrary, isUnresolved, titleOf, type Feed, type FeedState, type LibraryQuery} from '../../library';
import {createResource} from '../core/resource';

export interface Category {
  id: string;
  title: string;
  /** Tür adı (`GENRES`); "Yerli" bir tür değil, orijinal dildir. */
  genre?: string;
}

const named = (id: string, title: string): Category => ({id, title, genre: title});
export const CATEGORIES: Category[] = [
  named('aksiyon', 'Aksiyon'), named('komedi', 'Komedi'), named('dram', 'Dram'), named('bilimkurgu', 'Bilim Kurgu'),
  named('korku', 'Korku'), named('gerilim', 'Gerilim'), named('suc', 'Suç'), named('gizem', 'Gizem'),
  named('romantik', 'Romantik'), named('fantastik', 'Fantastik'), named('macera', 'Macera'), {id: 'yerli', title: 'Yerli'},
  named('anime', 'Anime'), named('animasyon', 'Animasyon'), named('aile', 'Aile'), named('belgesel', 'Belgesel'),
  named('savas', 'Savaş'), named('tarih', 'Tarih'), named('muzik', 'Müzik'), named('western', 'Western'),
];

/**
 * Köprü tür bilgisi vermez (docs/ev-koprusu.md): kategoriler orada yalnız TMDB ile dolar. Samsung ve LG paketi
 * TMDB'ye de soramaz; gösterilse boş kalırdı.
 */
export const hasCategories = () => !import.meta.env.VITE_TV_PAKET && (!kopruModu() || !!tmdbKey());

export const hasType = (category: Category, type: MediaType) => !category.genre || hasLibrary(category.genre, tmdbTypeOf(type));
export const queryOf = (category: Category, type: MediaType): LibraryQuery =>
  ({types: [tmdbTypeOf(type)], ...(category.genre ? {genres: [category.genre]} : {origin: 'local'})});
export const tmdbTypeOf = (type: MediaType): TmdbType => type === 'series' ? 'tv' : 'movie';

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
  return category => groups.get(category.id) ?? groups.get(category.title) ?? [];
}

/** Listenin o anki hâli; büyüdükçe okuyan yer yenilenir. */
const signals = new WeakMap<Feed, () => FeedState>();
export function readFeed(feed: Feed): FeedState {
  let read = signals.get(feed);
  if (!read) {
    const [state, set] = createSignal(feed.state);
    feed.subscribe(() => set(feed.state));
    signals.set(feed, read = state);
  }
  return read();
}

type Scene = {backdrop_path?: string | null};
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
      const lists = await Promise.all(group.map(c => tmdb<{results: Scene[]}>('/discover/movie', {
        ...discoverParams(queryOf(c, 'movie'), 'movie'), sort_by: 'vote_count.desc',
        'certification_country': 'US', 'certification.lte': 'PG-13',
      }).then(d => d.results).catch((): Scene[] => [])));
      group.forEach((c, n) => {
        const pick = lists[n]!.find(r => r.backdrop_path && !used.has(r.backdrop_path))?.backdrop_path;
        if (pick) { next[c.id] = pick; used.add(pick); }
      });
      setArt({...next});
    }
    if (Object.keys(next).length) writeStorage(ART_KEY, JSON.stringify({at: Date.now(), art: next}));
    else artRequest = undefined;
  })();
}

/** Kaynaklarda arama durumu; TMDB'den açılan içeriğin sayfasında kullanılır. */
export function createFinder(item: MediaItem, catalog: () => MediaItem[]) {
  return createResource(() => isUnresolved(item) && item, wanted => findPlayable(titleOf(wanted), catalog()));
}
