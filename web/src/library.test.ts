import {beforeEach, describe, expect, it, vi} from 'vitest';

const {search, tmdb} = vi.hoisted(() => ({search: vi.fn(), tmdb: vi.fn()}));
vi.mock('./artwork', async original => ({...await original<object>(), tmdb, tmdbKey: () => 'anahtar'}));
vi.mock('./api', async original => ({...await original<object>(), api: {search}}));

import type {MediaItem} from './api';
import {Feed, discoverParams, findPlayable, mergeTitles, titleOf} from './library';

const item = (title: string, year: string, extra: Partial<MediaItem> = {}): MediaItem => ({
  title, year, url: 'x:' + title + year, poster: '', mediaType: 'movie', providerId: 'p', providerName: 'P',
  episodes: [], alternateMatches: [], ...extra,
});
const wanted = item('Başlangıç', '2010', {originalTitle: 'Inception', providerId: 'tmdb', url: 'tmdb:movie/1'});

describe('tam katalog', () => {
  beforeEach(() => { search.mockReset(); });

  it('katalogda olan içerik ikinci kez listelenmez', () => {
    const local = [item('Inception', '2010')];
    expect(mergeTitles(local, [wanted, item('Dune', '2021')]).map(i => i.title)).toEqual(['Inception', 'Dune']);
  });
  it('iki adı yan yana yazan site de bulunur', async () => {
    search.mockResolvedValue([item('Inception – Başlangıç', '2010')]);
    expect((await findPlayable(titleOf(wanted), [], []))?.title).toBe('Inception – Başlangıç');
    expect(mergeTitles([item('Inception – Başlangıç', '2010')], [wanted])).toHaveLength(1);
  });
  it('katalogda varsa arama yapılmaz', async () => {
    const local = item('Inception', '2010');
    expect(await findPlayable(titleOf(wanted), [local])).toBe(local);
    expect(search).not.toHaveBeenCalled();
  });
  it('Türkçe adla bulunamazsa özgün adla arar, yılı tutmayanı açmaz', async () => {
    search.mockResolvedValueOnce([item('Başlangıç', '1998')]).mockResolvedValueOnce([item('Inception', '2010')]);
    expect((await findPlayable(titleOf(wanted), [], []))?.year).toBe('2010');
    search.mockResolvedValue([item('Başka', '2010')]);
    expect(await findPlayable(titleOf(wanted), [], [])).toBeNull();
  });
  it('arama hatası "bulunamadı" sayılmaz', async () => {
    search.mockImplementation(async () => { throw new Error('ağ'); });
    expect(await findPlayable(titleOf(wanted), [], []).catch((e: Error) => e.message)).toBe('ağ');
  });
});

type Page = {type: string; page: number; language: string};
/** `counts` kadar içerik; adlar sayfa ve sıradan gelir. */
function serve(counts: Record<string, number>, change: (raw: Record<string, unknown>, at: Page) => object = raw => raw) {
  tmdb.mockImplementation(async (path: string, params: Record<string, string>) => {
    const at = {type: path.split('/').pop()!, page: Number(params.page), language: params.language};
    const total = counts[at.type]!;
    const size = Math.max(0, Math.min(20, total - (at.page - 1) * 20));
    return {
      total_results: total, total_pages: Math.ceil(total / 20),
      results: Array.from({length: size}, (_, i) => {
        const n = (at.page - 1) * 20 + i;
        return change({id: n, title: `${at.type} ${n}`, poster_path: '/a.jpg', popularity: 1000 - n - (at.type === 'tv' ? 0.5 : 0)}, at);
      }),
    };
  });
}

describe('uzayan liste', () => {
  beforeEach(() => { tmdb.mockReset(); });

  it('sona kadar tekrarsız gelir, bitince istek atmaz', async () => {
    serve({movie: 95});
    const feed = new Feed({types: ['movie'], genres: ['Aksiyon']});
    for (let i = 0; i < 20 && !feed.state.isDone; i++) await feed.more();
    expect(feed.state).toMatchObject({isDone: true, total: 95});
    expect(new Set(feed.state.items.map(i => i.url)).size).toBe(95);
    const calls = tmdb.mock.calls.length;
    await feed.more();
    expect(tmdb.mock.calls.length).toBe(calls);
  });
  it('film ve dizi tek sırada birleşir', async () => {
    serve({movie: 60, tv: 60});
    const feed = new Feed({types: ['movie', 'tv']});
    await feed.more();
    expect(feed.state.items.slice(0, 4).map(i => i.title)).toEqual(['movie 0', 'tv 0', 'movie 1', 'tv 1']);
  });
  it('hata listeyi bitirmez, yeniden istenince kaldığı yerden sürer', async () => {
    serve({movie: 60});
    const feed = new Feed({types: ['movie']});
    await feed.more();
    tmdb.mockRejectedValueOnce(new Error('ağ'));
    await feed.more();
    expect(feed.state).toMatchObject({hasFailed: true, isDone: false, isLoading: false});
    while (!feed.state.isDone) await feed.more();
    expect(feed.state.items).toHaveLength(60);
  });
  it('Türkçe adı olmayan yapım İngilizce adıyla görünür', async () => {
    serve({movie: 2}, (raw, at) => raw.id === 1 ? {...raw, title: at.language === 'en-US' ? 'High Forces' : '危机航线'} : raw);
    const feed = new Feed({types: ['movie']});
    await feed.more();
    expect(feed.state.items.map(i => i.title)).toEqual(['movie 0', 'High Forces']);
  });
  it('tipte karşılığı olmayan tür istek atmaz', () => {
    expect(discoverParams({types: ['tv'], genres: ['Tarih']}, 'tv')).toBeNull();
    expect(new Feed({types: ['tv'], genres: ['Tarih']}).state.isDone).toBe(true);
  });
  it('sıralamada henüz gelmeyen sayfaya düşen içerik bekler', () => {
    const byYear = (a: MediaItem, b: MediaItem) => Number(b.year) - Number(a.year);
    const local = [item('A', '2020'), item('B', '1990')];
    const remote = [item('C', '2024'), item('D', '2010')];
    expect(mergeTitles(local, remote, byYear, false).map(i => i.title)).toEqual(['C', 'A', 'D']);
    expect(mergeTitles(local, remote, byYear, true).map(i => i.title)).toEqual(['C', 'A', 'D', 'B']);
  });
});
