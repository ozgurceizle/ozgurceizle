import {beforeEach, describe, expect, it, vi} from 'vitest';

const {search} = vi.hoisted(() => ({search: vi.fn()}));
vi.mock('../../api', async original => ({...await original<object>(), api: {search}}));

import type {MediaItem} from '../../api';
import {findPlayable, mergeTitles} from './categories';

const item = (title: string, year: string, extra: Partial<MediaItem> = {}): MediaItem => ({
  title, year, url: 'x:' + title + year, poster: '', mediaType: 'movie', providerId: 'p', providerName: 'P',
  episodes: [], alternateMatches: [], ...extra,
});
const wanted = item('Başlangıç', '2010', {originalTitle: 'Inception', providerId: 'tmdb', url: 'tmdb:movie/1'});

describe('kategori içerikleri', () => {
  beforeEach(() => { search.mockReset(); });

  it('katalogda olan içerik ikinci kez listelenmez', () => {
    const local = [item('Inception', '2010')];
    expect(mergeTitles(local, [wanted, item('Dune', '2021')]).map(i => i.title)).toEqual(['Inception', 'Dune']);
  });
  it('katalogda varsa arama yapılmaz', async () => {
    const local = item('Inception', '2010');
    expect(await findPlayable(wanted, [local])).toBe(local);
    expect(search).not.toHaveBeenCalled();
  });
  it('Türkçe adla bulunamazsa özgün adla arar, yılı tutmayanı açmaz', async () => {
    search.mockResolvedValueOnce([item('Başlangıç', '1998')]).mockResolvedValueOnce([item('Inception', '2010')]);
    expect((await findPlayable(wanted, []))?.year).toBe('2010');
    search.mockResolvedValue([item('Başka', '2010')]);
    expect(await findPlayable(wanted, [])).toBeNull();
  });
  it('arama hatası "bulunamadı" sayılmaz', async () => {
    search.mockImplementation(async () => { throw new Error('ağ'); });
    expect(await findPlayable(wanted, []).catch((e: Error) => e.message)).toBe('ağ');
  });
});
