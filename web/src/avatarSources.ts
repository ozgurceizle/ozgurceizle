/**
 * Karakter resimlerinin geldiği anahtarsız, herkese açık servisler:
 *   AniList  anime karakter çizimleri (GraphQL, dakikada ~30 istek)
 *   TVmaze   dizilerin karakter fotoğrafları (10 saniyede 20 istek, CC BY-SA)
 * İkisi de tarayıcıdan doğrudan çağrılabilir (CORS açık); web sürümünün
 * sunucusuna iş düşmez. Eşleşme ya dış kimlikle ya da ad + yıl + türle kesindir.
 */
import {isAvatarPath, openImage} from './titleAvatar';
import type {Crop, TitleAvatar} from './titleAvatar';
import {once} from './tmdbData';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Raw = any;

const TIMEOUT_MS = 10_000;
/** Bir satırdaki en çok karakter. */
export const MAX_CHARACTERS = 14;
/** Bundan dar resim döşemede bulanık kalır. */
export const MIN_IMAGE_PX = 200;

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

/** Aynı servise en çok `concurrency` istek; `perMs` içinde en çok `max` tanesi başlar. */
function limiter(concurrency: number, max = Infinity, perMs = 0) {
  const waiting: Array<() => void> = [];
  let starts: number[] = [];
  let running = 0;
  return async <T>(task: () => Promise<T>): Promise<T> => {
    if (running >= concurrency) await new Promise<void>(resolve => waiting.push(resolve));
    else running++;
    try {
      for (;;) {
        const now = Date.now();
        starts = starts.filter(at => now - at < perMs);
        if (starts.length < max) break;
        await sleep(perMs - (now - starts[0]!) + 20);
      }
      starts.push(Date.now());
      return await task();
    } finally {
      // Sıradaki varsa yer ona geçer.
      const next = waiting.shift();
      if (next) next();
      else running--;
    }
  };
}

const anilistTurn = limiter(1, 20, 60_000);
/** Kimlikle arama yönlendirildiği için iki istek sayılır: sınır 20 yerine 10. */
const tvmazeTurn = limiter(4, 10, 10_000);
const imageTurn = limiter(8);

/** Karşılaştırma için ad: harf ve rakam dışındaki her şey atılır (Japonca kalır). */
export function plainName(name: string): string {
  return name
    .toLocaleLowerCase('en')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/ı/g, 'i')
    .replace(/[^\p{L}\p{N}]+/gu, '');
}

/** "Attack on Titan Season 3 Part 2" → "Attack on Titan". */
export function withoutSeason(title: string): string {
  const base = title
    .replace(/[\s:–-]*(?:(?:the )?final season|season \d+|\d+(?:st|nd|rd|th) season|\d+\.? sezon|part \d+|cour \d+)\b.*$/i, '')
    .replace(/\s*\(\d{4}\)\s*$/, '')
    .trim();
  return base || title;
}

/* ------------------------------------------------------------ AniList */

export interface AnimeTitle {
  id: number;
  isMovie: boolean;
  year: number;
  /** Sezon eki atılmış görünen ad. */
  title: string;
  isSequel: boolean;
  names: string[];
  tiles: TitleAvatar[];
}

const BANNED = ['Ecchi', 'Hentai'];
/** Küçük yaş sınırında hiç istenmeyen türler; kalanların yaş işaretine ayrıca bakılır. */
const NOT_FOR_KIDS = [...BANNED, 'Horror', 'Psychological', 'Thriller'];
const FIELDS = `id format isAdult genres synonyms startDate{year} title{romaji english native}
 characters(sort:[ROLE,RELEVANCE,FAVOURITES_DESC],perPage:${MAX_CHARACTERS}){nodes{name{full} image{large}}}`;
const SERIES_FORMATS = ['TV', 'TV_SHORT', 'ONA'];

async function anilist(query: string): Promise<Raw> {
  return anilistTurn(async () => {
    const response = await fetch('https://graphql.anilist.co', {
      method: 'POST',
      headers: {'Content-Type': 'application/json', Accept: 'application/json'},
      body: JSON.stringify({query}),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`AniList ${response.status}`);
    return ((await response.json()) as Raw).data ?? {};
  });
}

function toAnime(raw: Raw): AnimeTitle | null {
  const name: string = raw?.title?.english || raw?.title?.romaji || '';
  if (!name || raw.isAdult !== false || (raw.genres ?? []).some((g: string) => BANNED.includes(g))) return null;
  const isMovie = raw.format === 'MOVIE';
  if (!isMovie && !SERIES_FORMATS.includes(raw.format)) return null;
  const title = withoutSeason(name);
  const tiles: TitleAvatar[] = [];
  for (const c of (raw.characters?.nodes ?? []) as Raw[]) {
    const path = `al:${String(c.image?.large ?? '').split('/').pop()}`;
    if (path === 'al:default.jpg' || !isAvatarPath(path) || tiles.some(t => t.path === path)) continue;
    tiles.push({path, title, character: c.name?.full ?? '', person: ''});
  }
  const names = [raw.title.romaji, raw.title.english, raw.title.native, ...(raw.synonyms ?? [])].filter(Boolean);
  return {id: raw.id, isMovie, year: raw.startDate?.year ?? 0, title, isSequel: title !== name, names, tiles};
}

const toAnimes = (page: Raw): AnimeTitle[] => ((page?.media ?? []) as Raw[]).flatMap(m => toAnime(m) ?? []);

/** Sevilen, bu günlerde konuşulan (çocuk profilinde: çocuklar için yapılmış) animeler ve anime filmleri; tek istek. */
export async function popularAnime(isForKids: boolean): Promise<{popular: AnimeTitle[]; trending: AnimeTitle[]; movies: AnimeTitle[]}> {
  const common = `type:ANIME,isAdult:false,genre_not_in:${JSON.stringify(isForKids ? NOT_FOR_KIDS : BANNED)}`;
  const data = await anilist(`{
    popular:Page(perPage:50){media(${common},format_in:[TV,ONA],sort:POPULARITY_DESC){${FIELDS}}}
    trending:Page(perPage:${isForKids ? 30 : 6}){media(${common},format_in:[TV,ONA],${isForKids ? 'tag_in:["Kids"],sort:POPULARITY_DESC' : 'sort:TRENDING_DESC'}){${FIELDS}}}
    movies:Page(perPage:20){media(${common},format:MOVIE,sort:POPULARITY_DESC){${FIELDS}}}
  }`);
  return {popular: toAnimes(data.popular), trending: toAnimes(data.trending), movies: toAnimes(data.movies)};
}

interface Lookup {
  query: string;
  resolve: (found: AnimeTitle[]) => void;
  reject: (error: unknown) => void;
}
let lookups: Lookup[] = [];

async function flushLookups() {
  const batch = lookups.splice(0, 8);
  if (lookups.length) void flushLookups();
  try {
    const parts = batch.map(
      ({query}, i) => `a${i}:Page(perPage:6){media(type:ANIME,isAdult:false,search:${JSON.stringify(query)}){${FIELDS}}}`,
    );
    const data = await anilist(`{${parts.join('\n')}}`);
    batch.forEach(({resolve}, i) => resolve(toAnimes(data[`a${i}`])));
  } catch (error) {
    batch.forEach(({reject}) => reject(error));
  }
}

/** Aynı anda gelen aramalar tek GraphQL isteğinde gider; aynı ad oturumda bir kez aranır. */
export function searchAnime(query: string): Promise<AnimeTitle[]> {
  return once(
    `anilist:${plainName(query)}`,
    () =>
      new Promise((resolve, reject) => {
        lookups.push({query, resolve, reject});
        if (lookups.length === 1) setTimeout(() => void flushLookups(), 50);
      }),
  );
}

/** Ad, tür ve yıl tutmalı; yıl bilinmiyorsa aynı adda tek yapım olmalı. İlk sonuç asla körlemesine alınmaz. */
export function matchAnime(found: AnimeTitle[], wanted: {names: string[]; year: number; isMovie: boolean}): AnimeTitle | null {
  const names = new Set(wanted.names.map(plainName).filter(Boolean));
  const same = found.filter(a => a.isMovie === wanted.isMovie && a.names.some(n => names.has(plainName(n))));
  if (wanted.year) return same.find(a => Math.abs(a.year - wanted.year) <= 1) ?? null;
  return same.length === 1 ? same[0]! : null;
}

export async function findAnime(wanted: {names: string[]; year: number; isMovie: boolean}): Promise<AnimeTitle | null> {
  const query = wanted.names[0];
  return query ? matchAnime(await searchAnime(query), wanted) : null;
}

/* ------------------------------------------------------------- TVmaze */

/** Bulunamayan kayıtta null; aynı kayıt oturumda bir kez istenir. */
const tvmaze = (path: string) => once(`tvmaze:${path}`, () => requestTvmaze(path));

async function requestTvmaze(path: string): Promise<Raw | null> {
  for (let attempt = 0; ; attempt++) {
    const result = await tvmazeTurn(async () => {
      const response = await fetch(`https://api.tvmaze.com${path}`, {signal: AbortSignal.timeout(TIMEOUT_MS)});
      if (response.status === 404) return {body: null};
      if (response.status === 429 && attempt < 2) return null;
      if (!response.ok) throw new Error(`TVmaze ${response.status}`);
      return {body: (await response.json()) as Raw};
    });
    if (result) return result.body;
    await sleep(3000 * (attempt + 1));
  }
}

/** Dizinin karakter fotoğrafları; dizi IMDb ya da TheTVDB kimliğiyle bulunur. */
export async function tvmazeCharacters(ids: {imdb?: string | null; tvdb?: number | null}, title: string): Promise<TitleAvatar[]> {
  const show =
    (ids.imdb && /^tt\d+$/.test(ids.imdb) ? await tvmaze(`/lookup/shows?imdb=${ids.imdb}`) : null) ??
    (Number.isInteger(ids.tvdb) ? await tvmaze(`/lookup/shows?thetvdb=${ids.tvdb}`) : null);
  if (!Number.isInteger(show?.id)) return [];
  const cast: Raw[] = (await tvmaze(`/shows/${show.id}/cast`)) ?? [];
  const tiles: TitleAvatar[] = [];
  for (const {character, person, self} of cast) {
    const file = /\/medium_portrait\/(\d+\/\d+\.\w+)$/.exec(character?.image?.medium ?? '')?.[1];
    const path = `tvm:${file}`;
    if (self || !isAvatarPath(path) || tiles.some(t => t.path === path)) continue;
    tiles.push({path, title, character: character.name ?? '', person: person?.name ?? ''});
    if (tiles.length >= MAX_CHARACTERS) break;
  }
  const checked = await Promise.all(tiles.map(tile => imageTurn(() => checkTvmazeTile(tile))));
  return checked.flatMap(tile => tile ?? []);
}

/** Açılmayan ve küçük resim atılır; boy çizimlerinde başın yeri bulunur. */
async function checkTvmazeTile(tile: TitleAvatar): Promise<TitleAvatar | null> {
  const image = await openImage(`https://static.tvmaze.com/uploads/images/medium_portrait/${tile.path.slice(4)}`, true);
  if (!image || image.naturalWidth < MIN_IMAGE_PX) return null;
  try {
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext('2d', {willReadFrequently: true});
    if (!context) return tile;
    context.drawImage(image, 0, 0);
    const crop = headCrop(context.getImageData(0, 0, canvas.width, canvas.height));
    return crop ? {...tile, crop} : tile;
  } catch {
    return tile;
  }
}

/**
 * Düz zemin üzerindeki boy resminde (çizgi karakterlerin çoğu) başı içine alan
 * kare. Zemin düz değilse ya da kişi zaten kareyi dolduruyorsa null.
 */
export function headCrop({data, width, height}: {data: ArrayLike<number>; width: number; height: number}): Crop | null {
  const isBackground = (x: number, y: number) => {
    const i = (y * width + x) * 4;
    if (data[i + 3]! < 24) return true;
    return Math.max(...[0, 1, 2].map(c => Math.abs(data[i + c]! - data[c]!))) < 24;
  };
  // Üst kenar ve üst yarıdaki yan kenarlar tek renk olmalı (baş üst kenara değebilir).
  let edge = 0;
  let plain = 0;
  for (let x = 0; x < width; x++, edge++) if (isBackground(x, 0)) plain++;
  for (let y = 0; y < height / 2; y++, edge += 2) plain += Number(isBackground(0, y)) + Number(isBackground(width - 1, y));
  if (plain / edge < 0.9) return null;

  let top = -1;
  let bottom = 0;
  const left = new Array<number>(height).fill(width);
  const right = new Array<number>(height).fill(-1);
  for (let y = 0; y < height; y++) {
    let count = 0;
    for (let x = 0; x < width; x++) {
      if (isBackground(x, y)) continue;
      count++;
      left[y] = Math.min(left[y]!, x);
      right[y] = x;
    }
    // Tek tük pikseller sıkıştırma izidir.
    if (count < 3) continue;
    if (top < 0) top = y;
    bottom = y;
  }
  if (top < 0) return null;
  const headHeight = Math.round((bottom - top) * 0.42);
  if (headHeight < height * 0.1) return null;
  const x0 = Math.min(...left.slice(top, top + headHeight));
  const x1 = Math.max(...right.slice(top, top + headHeight));
  const side = Math.min(width, Math.round(Math.max(headHeight, x1 - x0) * 1.08));
  if (side > width * 0.88) return null;
  const x = Math.min(Math.max(0, Math.round((x0 + x1 - side) / 2)), width - side);
  const y = Math.max(0, Math.round(top - side * 0.05));
  const unit = (px: number) => Math.floor((px * 1000) / width);
  return [unit(x), unit(y), unit(side)];
}
