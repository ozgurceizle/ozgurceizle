/**
 * Avatar seçicinin satırları: sevilen diziler, animeler, çizgi diziler, yerli
 * diziler ve filmler; her satırda yapımın karakterleri. Resimler uygulamaya
 * gömülmez, seçici açıkken kaynağından gelir (bkz. avatarSources.ts):
 *   anime                AniList çizimi, yoksa TVmaze
 *   çizgi dizi           AniList'te varsa o, yoksa TVmaze
 *   dizi                 TVmaze karakter fotoğrafı; aramada bulunamazsa TMDB oyuncu fotoğrafı
 *   film                 TMDB oyuncu fotoğrafı (filmler için açık karakter kaynağı yok)
 *   animasyon filmi      yalnızca AniList: seslendirenin fotoğrafı gösterilmez
 */
import {schedule, tmdb} from './artwork';
import type {TmdbType} from './artwork';
import {MAX_CHARACTERS, findAnime, plainName, popularAnime, searchAnime, tvmazeCharacters, withoutSeason} from './avatarSources';
import type {AnimeTitle} from './avatarSources';
import {cachedCatalog} from './catalogCache';
import {certAge, isTmdbAgeBlocked} from './certAge';
import {isAvatarPath} from './titleAvatar';
import type {TitleAvatar} from './titleAvatar';
import {certificationOf, once} from './tmdbData';

interface TmdbTitle {
  id: number;
  type: TmdbType;
  title: string;
  names: string[];
  year: number;
  genreIds: number[];
}

export type AvatarTitle = {key: string} & (
  | {tmdb: TmdbTitle; anime?: undefined; wanted?: undefined}
  | {anime: AnimeTitle; tmdb?: undefined; wanted?: undefined}
  /** Uygulamanın kendi kataloğundaki anime; AniList kaydı satır çizilirken bulunur. */
  | {wanted: {names: string[]; year: number}; tmdb?: undefined; anime?: undefined}
);

export interface AvatarRow {
  key: string;
  title: string;
  /** Yapımın logosu (TMDB yolu). */
  logo: string | null;
  tiles: TitleAvatar[];
}

/** Seçicide en çok bu kadar yapım satırı görünür. */
export const MAX_ROWS = 60;
/** Satırın görünmesi için gereken en az resim. */
export const MIN_TILES = 4;
const ANIMATION = 16;
/** Haber, sohbet ve yarışma programları: karakter yok. */
const NO_CHARACTER_GENRES = [10763, 10767, 10764];
const ANIME_PROVIDERS = new Set(['tranimeizle', 'anizm', 'animeizle', 'turkceanime']);

/* eslint-disable @typescript-eslint/no-explicit-any */
type Raw = any;

/** Aynı anda en çok birkaç istek; aynı istek oturumda bir kez atılır. */
function request(path: string, params: Record<string, string> = {}): Promise<Raw> {
  const query = {language: 'tr-TR', ...params};
  return once(`avatar:${path}:${JSON.stringify(query)}`, () => schedule(() => tmdb<Raw>(path, query)));
}

const yearOf = (raw: Raw) => parseInt(raw.first_air_date ?? raw.release_date ?? '', 10) || 0;

function toTitles(raw: Raw, fallbackType?: TmdbType): AvatarTitle[] {
  return ((raw?.results ?? []) as Raw[]).flatMap(r => {
    const type = (r.media_type ?? fallbackType) as string;
    const title: string = r.title ?? r.name ?? '';
    const genreIds: number[] = r.genre_ids ?? [];
    if ((type !== 'movie' && type !== 'tv') || !title || r.adult || r.softcore) return [];
    if (genreIds.some(id => NO_CHARACTER_GENRES.includes(id))) return [];
    const names = [r.original_title ?? r.original_name, title].filter((n): n is string => !!n);
    return [{key: `${type}:${r.id}`, tmdb: {id: r.id, type, title, names, year: yearOf(r), genreIds}}];
  });
}

const toAnimeTitles = (list: AnimeTitle[]): AvatarTitle[] => list.map(anime => ({key: `al:${anime.id}`, anime}));

const everyOther = <T,>(list: T[], start: 0 | 1): T[] => list.filter((_, i) => i % 2 === start);

/** Listeleri sırayla birer birer karıştırır; aynı yapım bir kez geçer. */
function interleave(lists: AvatarTitle[][]): AvatarTitle[] {
  const seen = new Set<string>();
  const out: AvatarTitle[] = [];
  for (let i = 0; i < Math.max(0, ...lists.map(l => l.length)); i++) {
    for (const list of lists) {
      const item = list[i];
      if (!item || seen.has(item.key)) continue;
      seen.add(item.key);
      out.push(item);
    }
  }
  return out;
}

/** Uygulamanın sakladığı ana sayfa listesindeki animeler. */
function catalogAnime(): AvatarTitle[] {
  return (cachedCatalog()?.items ?? [])
    .filter(i => i.mediaType === 'series' && ANIME_PROVIDERS.has(i.providerId))
    .slice(0, 16)
    .map(i => {
      const names = [i.originalTitle, i.title].filter((n): n is string => !!n?.trim()).map(withoutSeason);
      return {key: `katalog:${plainName(names[0] ?? '')}`, wanted: {names, year: parseInt(i.year ?? '', 10) || 0}};
    });
}

/** Hepsi başarısızsa ilk hatayı fırlatır; yoksa gelenler, gelmeyenin yerinde boş liste. */
async function settled(jobs: Array<Promise<AvatarTitle[]>>): Promise<AvatarTitle[][]> {
  const results = await Promise.allSettled(jobs);
  const failed = results.find(r => r.status === 'rejected');
  if (failed && results.every(r => r.status === 'rejected')) throw failed.reason;
  return results.map(r => (r.status === 'fulfilled' ? r.value : []));
}

/** Öne çıkan yapımlar. Küçük yaş sınırında yalnızca aile, çocuk ve animasyon istenir. */
export async function fetchAvatarTitles(maxAge: number): Promise<AvatarTitle[]> {
  const isForKids = maxAge > 0 && maxAge < 16;
  const list = (path: string, type: TmdbType, params: Record<string, string> = {}) =>
    request(path, params).then(raw => toTitles(raw, type));
  const loved = {sort_by: 'vote_count.desc'};
  const liveOnly = {...loved, without_genres: '16,10763,10764,10767'};
  // AniList'e ulaşılamazsa anime adları TMDB'den, karakterleri TVmaze'den gelir.
  const anime = once(`avatar:anime:${isForKids}`, () => popularAnime(isForKids)).then(
    ({popular, trending, movies}) => [everyOther(popular, 0), everyOther(popular, 1), movies, trending].map(toAnimeTitles),
    async () => [await list('/discover/tv', 'tv', {...loved, with_genres: '16', with_original_language: 'ja'}), [], [], []],
  );
  const animeAt = (i: number) => anime.then(lists => lists[i]!);
  const cartoons = {...loved, with_genres: '16', with_original_language: 'en'};
  const lists = await settled(
    isForKids
      ? [
          list('/discover/tv', 'tv', {...cartoons, with_genres: '16,10762'}),
          animeAt(3),
          list('/discover/tv', 'tv', cartoons),
          animeAt(1),
          list('/discover/tv', 'tv', {...liveOnly, with_genres: '10751|10762'}),
          animeAt(2),
          animeAt(0),
          list('/discover/tv', 'tv', {...cartoons, page: '2'}),
          list('/discover/movie', 'movie', {...loved, with_genres: '10751', without_genres: '16'}),
          list('/discover/tv', 'tv', {...cartoons, with_genres: '16,10762', page: '2'}),
          list('/discover/tv', 'tv', {...cartoons, with_genres: '16,10762', page: '3'}),
        ]
      : [
          list('/discover/tv', 'tv', liveOnly),
          animeAt(0),
          list('/discover/tv', 'tv', {...liveOnly, with_origin_country: 'TR'}),
          list('/discover/tv', 'tv', cartoons),
          animeAt(1),
          list('/trending/tv/week', 'tv'),
          list('/discover/movie', 'movie', {...loved, without_genres: '16'}),
          animeAt(2),
          animeAt(3),
          list('/discover/tv', 'tv', {...liveOnly, page: '2'}),
        ],
  );
  return interleave(isForKids ? lists : [...lists, catalogAnime()]);
}

export async function searchAvatarTitles(query: string): Promise<AvatarTitle[]> {
  const text = query.trim();
  const [titles, anime] = await settled([
    request('/search/multi', {query: text}).then(raw => {
      // Aynı adı taşıyan, kimsenin bilmediği yapımlar aranan yapımın önüne geçmesin.
      const known = {results: ((raw?.results ?? []) as Raw[]).filter(r => (r.vote_count ?? 0) >= 10)};
      const titles = toTitles(known);
      return (titles.length ? titles : toTitles(raw)).slice(0, 12);
    }),
    searchAnime(text).then(found => toAnimeTitles(found.slice(0, 6))),
  ]);
  return interleave([titles!, anime!]);
}

/** Türkiye işareti bazen çok düşüktür (South Park "7+"): ABD'de yetişkin işareti taşıyan yapım çocuğa gösterilmez. */
function isAdultInUs(raw: Raw): boolean {
  const lists: Raw[] = [...(raw.content_ratings?.results ?? []), ...(raw.release_dates?.results ?? [])];
  const us = lists.filter(r => r.iso_3166_1 === 'US');
  const marks = us.flatMap(r => [r.rating, ...(r.release_dates ?? []).map((d: Raw) => d.certification)]);
  return marks.some(mark => (certAge(mark) ?? 0) >= 17);
}

/** `needsMark`: türü "animasyon" olduğu için geçmesin, yaş işareti bilinsin (anime çocuk işi olmayabilir). */
function isBlocked(raw: Raw | null, type: TmdbType, maxAge: number, needsMark: boolean): boolean {
  if (!raw) return maxAge > 0;
  if (raw.adult) return true;
  if (!maxAge) return false;
  const mark = certificationOf(raw, type);
  if (isTmdbAgeBlocked(mark, (raw.genres ?? []).map((g: Raw) => g.id), maxAge)) return true;
  return maxAge < 16 && (isAdultInUs(raw) || (needsMark && certAge(mark) === null));
}

/** Önce Türkçe, sonra İngilizce logo; aynı dilde en çok oy alan. */
function logoOf(raw: Raw | null): string | null {
  const logos = ((raw?.images?.logos ?? []) as Raw[]).filter(l => isAvatarPath(l.file_path));
  for (const language of ['tr', 'en']) {
    const best = logos.filter(l => l.iso_639_1 === language).sort((a, b) => b.vote_average - a.vote_average)[0];
    if (best) return best.file_path;
  }
  return null;
}

/** "Tony Stark (voice)" → "Tony Stark"; "Self" gibi karakter olmayan kayıtlar boş. */
function characterName(raw: unknown): string {
  const name = String(raw ?? '')
    .replace(/\s*\((?:voice|uncredited|archive footage|singing voice)[^)]*\)/gi, '')
    .trim();
  return /^(?:additional voices?|self|himself|herself|themselves)\b/i.test(name) ? '' : name;
}

function actorTiles(raw: Raw, title: string): TitleAvatar[] {
  const tiles: TitleAvatar[] = [];
  for (const c of (raw.credits?.cast ?? []) as Raw[]) {
    const character = characterName(c.character);
    if (c.adult || !character || !isAvatarPath(c.profile_path) || tiles.some(t => t.path === c.profile_path)) continue;
    tiles.push({path: c.profile_path, title, character, person: c.name ?? ''});
    if (tiles.length >= MAX_CHARACTERS) break;
  }
  return tiles;
}

const detailsOf = (type: TmdbType, id: number) =>
  request(`/${type}/${id}`, {
    append_to_response: `credits,images,external_ids,${type === 'tv' ? 'content_ratings' : 'release_dates'}`,
    include_image_language: 'tr,en',
  });

/** Animenin TMDB kaydı (logo ve yaş işareti için); ad, yıl ve tür tutmuyorsa null. */
async function tmdbOfAnime(anime: AnimeTitle): Promise<Raw | null> {
  const type: TmdbType = anime.isMovie ? 'movie' : 'tv';
  const names = new Set([...anime.names, anime.title].map(plainName));
  const isSame = (r: Raw) => {
    if (!(r.genre_ids ?? []).includes(ANIMATION) || !['ja', 'zh', 'ko'].includes(r.original_language)) return false;
    if (![r.name, r.title, r.original_name, r.original_title].some(n => n && names.has(plainName(n)))) return false;
    // Devam sezonunun yılı dizinin başlangıcından sonradır.
    const gap = anime.year - yearOf(r);
    return anime.isSequel ? gap >= 0 : Math.abs(gap) <= 1;
  };
  // Yaygın adlarda ("Your Name.") İngilizce arama kalabalıkta kaybolur; özgün ad bulur.
  const original = anime.names.find(name => /[\u3040-\u30ff\u4e00-\u9fff\uac00-\ud7af]/.test(name));
  for (const query of [anime.title, original]) {
    if (!query) continue;
    const found: Raw[] = (await request(`/search/${type}`, {query})).results ?? [];
    const hit = found.find(isSame);
    if (hit) return detailsOf(type, hit.id);
  }
  return null;
}

async function animeRow(anime: AnimeTitle, maxAge: number): Promise<AvatarRow | null> {
  if (anime.tiles.length < MIN_TILES) return null;
  const raw = await tmdbOfAnime(anime).catch(() => null);
  if (isBlocked(raw, anime.isMovie ? 'movie' : 'tv', maxAge, true)) return null;
  return {key: `al:${anime.id}`, title: anime.title, logo: logoOf(raw), tiles: anime.tiles};
}

/**
 * Yapımın karakter satırı; yaş sınırını aşan ya da yeterli resmi olmayan yapımda null.
 * `isSearched`: kullanıcı bu yapımı aradı; karakter fotoğrafı yoksa oyuncularınki gösterilir.
 */
export async function fetchAvatarRow(item: AvatarTitle, maxAge: number, isSearched = false): Promise<AvatarRow | null> {
  if (item.anime) return animeRow(item.anime, maxAge);
  if (item.wanted) {
    const anime = await findAnime({...item.wanted, isMovie: false}).catch(() => null);
    return anime && animeRow(anime, maxAge);
  }
  const {id, type, title, names, year, genreIds} = item.tmdb;
  const raw = await detailsOf(type, id);
  const isAnimation = (raw.genres?.map((g: Raw) => g.id) ?? genreIds).includes(ANIMATION);
  const isMovie = type === 'movie';
  if (isBlocked(raw, type, maxAge, isAnimation && raw.original_language === 'ja')) return null;
  const row = (tiles: TitleAvatar[], key = item.key) =>
    tiles.length >= MIN_TILES ? {key, title, logo: logoOf(raw), tiles} : null;

  if (isAnimation) {
    const anime = await findAnime({names, year, isMovie}).catch(() => null);
    const found = anime && row(anime.tiles.map(tile => ({...tile, title})), `al:${anime.id}`);
    if (found) return found;
  }
  if (!isMovie) {
    const ids = {imdb: raw.external_ids?.imdb_id, tvdb: raw.external_ids?.tvdb_id};
    const found = row(await tvmazeCharacters(ids, title).catch(() => []));
    if (found) return found;
  }
  return !isAnimation && (isMovie || isSearched) ? row(actorTiles(raw, title)) : null;
}

/** Aynı yapımı ve aynı yüzleri tekrar eden devam yapımlarını (2. sezon, serinin öteki filmi) atar. */
export function addRows(rows: AvatarRow[], found: AvatarRow[]): AvatarRow[] {
  const out = [...rows];
  for (const row of found) {
    const isRepeat = out.some(other => {
      if (other.key === row.key) return true;
      const paths = new Set(other.tiles.map(t => t.path));
      const lead = row.tiles.slice(0, 6);
      return lead.filter(t => paths.has(t.path)).length * 2 >= lead.length;
    });
    if (!isRepeat) out.push(row);
  }
  return out.slice(0, MAX_ROWS);
}

/* ------------------------------------------------------- cihazda saklama */

const STORE_KEY = 'ozgurceizle.avatarRows.v1';
const KEEP_MS = 3 * 24 * 60 * 60 * 1000;

export interface AvatarCatalog {
  rows: AvatarRow[];
  /** Satırı henüz çıkarılmamış yapımlar. */
  rest: AvatarTitle[];
}

type Store = Record<string, AvatarCatalog & {at: number}>;

function readStore(): Store {
  try {
    return (JSON.parse(window.localStorage.getItem(STORE_KEY) || '{}') as Store) ?? {};
  } catch {
    return {};
  }
}

/** Son açılışta hazırlanan satırlar: seçici ikinci kez beklemeden açılır. Yaş sınırları ayrı saklanır. */
export function storedCatalog(maxAge: number): AvatarCatalog | null {
  const saved = readStore()[maxAge];
  if (!saved || !Array.isArray(saved.rows) || !Array.isArray(saved.rest) || !saved.rows.length) return null;
  const age = Date.now() - saved.at;
  return age >= 0 && age < KEEP_MS ? {rows: saved.rows, rest: saved.rest} : null;
}

export function storeCatalog(maxAge: number, {rows, rest}: AvatarCatalog) {
  try {
    const all = readStore();
    const at = storedCatalog(maxAge) ? all[maxAge]!.at : Date.now();
    window.localStorage.setItem(STORE_KEY, JSON.stringify({...all, [maxAge]: {at, rows, rest}}));
  } catch {
    /* depolama dolu ya da kapalı: satırlar yalnızca bu açılışta kalır */
  }
}
