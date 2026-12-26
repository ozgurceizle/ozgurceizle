import {afterEach, beforeEach, expect, it, vi} from 'vitest';

import {headCrop, matchAnime, withoutSeason} from './avatarSources';
import type {AnimeTitle} from './avatarSources';

const anime = (id: number, year: number, isMovie: boolean, ...names: string[]): AnimeTitle => ({
  id, year, isMovie, names, title: names[0]!, isSequel: false, tiles: [],
});
const FOUND = [
  anime(1, 2000, true, 'ONE PIECE'),
  anime(2, 2027, false, 'THE ONE PIECE'),
  anime(3, 1999, false, 'ONE PIECE', 'ワンピース'),
];

it('anime yalnızca ad, tür ve yıl tutunca eşleşir; ilk sonuç alınmaz', () => {
  expect(matchAnime(FOUND, {names: ['One Piece'], year: 1999, isMovie: false})?.id).toBe(3);
  expect(matchAnime(FOUND, {names: ['ワンピース'], year: 2000, isMovie: false})?.id).toBe(3);
  expect(matchAnime(FOUND, {names: ['One Piece'], year: 2023, isMovie: false})).toBeNull();
  expect(matchAnime(FOUND, {names: ['One Pie'], year: 1999, isMovie: false})).toBeNull();
});

it('yıl bilinmiyorsa aynı adda tek yapım olmalı', () => {
  expect(matchAnime(FOUND, {names: ['One Piece'], year: 0, isMovie: false})?.id).toBe(3);
  expect(matchAnime([...FOUND, anime(4, 2024, false, 'One Piece')], {names: ['One Piece'], year: 0, isMovie: false})).toBeNull();
});

it.each([
  ['Attack on Titan Season 3 Part 2', 'Attack on Titan'],
  ['Attack on Titan Final Season', 'Attack on Titan'],
  ['Mob Psycho 100 2nd Season', 'Mob Psycho 100'],
  ['Hunter x Hunter (2011)', 'Hunter x Hunter'],
  ['Naruto 2. Sezon', 'Naruto'],
  ['Mob Psycho 100', 'Mob Psycho 100'],
])('sezon eki atılır: %s', (title, base) => expect(withoutSeason(title)).toBe(base));

/** Beyaz zeminde, verilen dikdörtgeni dolu resim. */
function picture(width: number, height: number, [x0, y0, x1, y1]: number[], noise = false) {
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const isFigure = x >= x0! && x < x1! && y >= y0! && y < y1!;
      if (isFigure || noise) data.fill(noise ? (x * 37 + y * 91) % 200 : 40, (y * width + x) * 4, (y * width + x) * 4 + 3);
    }
  return {data, width, height};
}

it('boy resminde başı içine alır, dolu fotoğrafa dokunmaz', () => {
  // 200×300 resmin sağında 40 px geniş, 200 px boyunda figür.
  const [x, y, side] = headCrop(picture(200, 300, [120, 50, 160, 250]))!;
  expect(side).toBeGreaterThan(350);
  expect(side).toBeLessThan(500);
  expect(x).toBeLessThanOrEqual(600);
  expect(x + side).toBeGreaterThanOrEqual(800);
  expect(y).toBeGreaterThan(200);
  expect(y).toBeLessThanOrEqual(250);
  expect(headCrop(picture(200, 300, [5, 5, 195, 300]))).toBeNull();
  expect(headCrop(picture(200, 300, [0, 0, 0, 0], true))).toBeNull();
  expect(headCrop(picture(200, 300, [0, 0, 0, 0]))).toBeNull();
});

/* ---------------------------------------------------------- satır kuralları */

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({invoke}));

const media = (id: number, english: string, year: number, extra: object = {}) => ({
  id, format: 'TV', isAdult: false, genres: ['Action'], synonyms: [], startDate: {year},
  title: {english, romaji: english, native: `原${id}`},
  characters: {nodes: ['a', 'b', 'c', 'd'].map(n => ({name: {full: `Karakter ${n}`}, image: {large: `https://s4.anilist.co/x/large/b${id}-${n}.png`}}))},
  ...extra,
});
const cast = (n: number) =>
  Array.from({length: n}, (_, i) => ({
    self: false,
    person: {name: `Oyuncu ${i}`},
    character: {name: `Rol ${i}`, image: {medium: `https://static.tvmaze.com/uploads/images/medium_portrait/1/${i}.jpg`}},
  }));

let details: Record<string, unknown>;
let anilist: unknown[] | null;
let tvmazeCast: unknown[];
let calls: string[];

beforeEach(() => {
  vi.resetModules();
  window.localStorage.clear();
  calls = [];
  anilist = [];
  tvmazeCast = [];
  details = {};
  invoke.mockReset();
  invoke.mockImplementation(async (_: string, {path}: {path: string}) => details[path] ?? {results: []});
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    calls.push(url);
    const reply = (body: unknown, status = 200) => ({ok: status < 400, status, json: async () => body});
    if (url.includes('anilist')) return anilist ? reply({data: {a0: {media: anilist}}}) : reply({}, 500);
    if (url.includes('imdb=tt1') || url.includes('thetvdb=7')) return reply({id: 5});
    if (url.endsWith('/shows/5/cast')) return reply(tvmazeCast);
    return reply(null, 404);
  }));
  vi.stubGlobal('Image', class {
    naturalWidth = 210;
    naturalHeight = 295;
    onload?: () => void;
    set src(_: string) { queueMicrotask(() => this.onload?.()); }
  });
});
afterEach(() => vi.unstubAllGlobals());

const actors = {cast: ['x', 'y', 'z', 'w'].map(n => ({name: `Kişi ${n}`, character: `Rol ${n}`, profile_path: `/${n}.jpg`}))};
const tmdbItem = (type: 'tv' | 'movie', genreIds: number[], year = 2010) => ({
  key: `${type}:1`,
  tmdb: {id: 1, type, title: 'Yapım', names: ['Show'], year, genreIds},
});
async function row(item: unknown, maxAge = 0, isSearched = false) {
  const {fetchAvatarRow} = await import('./avatarTitles');
  const found = await fetchAvatarRow(item as never, maxAge, isSearched);
  return found && {...found, paths: found.tiles.map(t => t.path)};
}

it('dizi: TVmaze karakterleri dış kimlikle bulunur; TVDB kimliği yedektir', async () => {
  tvmazeCast = [...cast(5), {...cast(1)[0], self: true}];
  details['/tv/1'] = {genres: [{id: 18}], credits: actors, external_ids: {imdb_id: 'tt9', tvdb_id: 7},
    images: {logos: [{file_path: '/en.png', iso_639_1: 'en', vote_average: 9}, {file_path: '/tr.png', iso_639_1: 'tr', vote_average: 1}]}};
  const found = await row(tmdbItem('tv', [18]));
  expect(found?.paths).toEqual([0, 1, 2, 3, 4].map(i => `tvm:1/${i}.jpg`));
  expect(found?.tiles[0]).toMatchObject({character: 'Rol 0', person: 'Oyuncu 0', title: 'Yapım'});
  expect(found?.logo).toBe('/tr.png');
  expect(calls.some(url => url.includes('/search/'))).toBe(false);
});

it('dizi: karakter fotoğrafı yoksa oyuncular yalnızca aramada gösterilir', async () => {
  tvmazeCast = cast(3);
  details['/tv/1'] = {genres: [{id: 18}], credits: actors, external_ids: {imdb_id: 'tt1'}};
  expect(await row(tmdbItem('tv', [18]))).toBeNull();
  expect((await row(tmdbItem('tv', [18]), 0, true))?.paths).toEqual(['/x.jpg', '/y.jpg', '/z.jpg', '/w.jpg']);
});

it('animasyon: AniList kesin eşleşirse o, yoksa TVmaze; seslendirenler asla', async () => {
  details['/tv/1'] = {genres: [{id: 16}], original_language: 'ja', credits: actors, external_ids: {imdb_id: 'tt1'}};
  tvmazeCast = cast(4);
  anilist = [media(8, 'Show', 2010)];
  expect(await row(tmdbItem('tv', [16]))).toMatchObject({key: 'al:8', paths: ['a', 'b', 'c', 'd'].map(n => `al:b8-${n}.png`)});
  vi.resetModules();
  anilist = [media(8, 'Show', 1990)];
  expect((await row(tmdbItem('tv', [16])))?.key).toBe('tv:1');
  vi.resetModules();
  anilist = null;
  expect((await row(tmdbItem('tv', [16])))?.paths[0]).toBe('tvm:1/0.jpg');
  vi.resetModules();
  tvmazeCast = [];
  expect(await row(tmdbItem('tv', [16]), 0, true)).toBeNull();
});

it('yetişkin ve ecchi animeler hiçbir profilde çıkmaz', async () => {
  anilist = [media(1, 'A', 2010, {isAdult: true}), media(2, 'B', 2010, {genres: ['Ecchi']}), media(3, 'C', 2010, {genres: ['Hentai']}), media(4, 'D', 2010)];
  const {searchAnime} = await import('./avatarSources');
  expect((await searchAnime('x')).map(a => a.id)).toEqual([4]);
  expect(String(vi.mocked(fetch).mock.calls[0]![1]!.body)).toContain('isAdult:false');
});

it('çocuk profilinde anime ancak yaş işareti biliniyor ve uygunsa çıkar', async () => {
  const item = async () => {
    const {searchAnime} = await import('./avatarSources');
    return {key: 'al:8', anime: (await searchAnime('show'))[0]};
  };
  anilist = [media(8, 'Show', 2010)];
  // TMDB kaydı yok: sınırsız profilde çıkar, çocukta çıkmaz.
  expect((await row(await item()))?.key).toBe('al:8');
  expect(await row(await item(), 7)).toBeNull();
  vi.resetModules();
  details['/search/tv'] = {results: [{id: 1, name: 'Show', original_language: 'ja', genre_ids: [16], first_air_date: '2010-01-01'}]};
  details['/tv/1'] = {genres: [{id: 16}]};
  expect(await row(await item(), 7)).toBeNull();
  vi.resetModules();
  details['/tv/1'] = {genres: [{id: 16}], content_ratings: {results: [{iso_3166_1: 'US', rating: 'TV-Y7'}]}};
  expect((await row(await item(), 7))?.key).toBe('al:8');
  vi.resetModules();
  details['/tv/1'] = {genres: [{id: 16}], content_ratings: {results: [{iso_3166_1: 'US', rating: 'TV-MA'}]}};
  expect(await row(await item(), 13)).toBeNull();
});

it('aynı yüzleri taşıyan devam yapımı ikinci satır olmaz; satırlar cihazda saklanır', async () => {
  const {addRows, storeCatalog, storedCatalog} = await import('./avatarTitles');
  const make = (key: string, ...names: string[]) => ({
    key, title: key, logo: null, tiles: names.map(n => ({path: `/${n}.jpg`, title: key, character: n, person: ''})),
  });
  const rows = addRows([], [make('1', 'a', 'b', 'c', 'd'), make('2', 'b', 'a', 'x', 'y'), make('3', 'k', 'l', 'm', 'a')]);
  expect(rows.map(r => r.key)).toEqual(['1', '3']);
  storeCatalog(0, {rows, rest: []});
  expect(storedCatalog(0)).toEqual({rows, rest: []});
  expect(storedCatalog(7)).toBeNull();
  vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 4 * 24 * 60 * 60 * 1000);
  expect(storedCatalog(0)).toBeNull();
  vi.restoreAllMocks();
});
