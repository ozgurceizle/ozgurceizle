import {expect, it} from 'vitest';
import type {MediaItem} from '../../api';
import {mergeTitles} from '../../library';
import {growingMerge} from './growingMerge';

const make = (title: string, year: number, url = 'site/' + title): MediaItem => ({
  title, originalTitle: null, url, poster: '', year: String(year), rating: null, description: null,
  mediaType: 'movie', providerId: 'x', providerName: '', episodes: [], alternateMatches: [],
});
const byYear = (a: MediaItem, b: MediaItem) => Number(b.year) - Number(a.year);

it('her sayfada baştan birleştirmeyle aynı listeyi verir', () => {
  const local = [make('Film 3', 2003), make('Film 9', 1999), make('Yerel', 1998)];
  const other = [make('Film 1', 2001)];
  const remote = Array.from({length: 12}, (_, i) => make('Film ' + i, 2000 + (i % 4), 'tmdb:movie/' + (i + 1)));
  for (const compare of [undefined, byYear]) {
    const merge = growingMerge();
    for (const [from, count, done] of [[local, 0, false], [local, 4, false], [local, 4, false], [local, 12, true], [other, 12, true], [other, 3, false]] as const) {
      const page = remote.slice(0, count);
      expect(merge(from, page, compare, done).map(i => i.url)).toEqual(mergeTitles(from, page, compare, done).map(i => i.url));
    }
  }
});
