import type {EpisodeItem, MediaItem} from './api';

/** Testler için örnek başlık. */
export function sampleItem(title: string, extra: Partial<MediaItem> = {}): MediaItem {
  return {
    title,
    originalTitle: null,
    url: `https://ornek.test/${encodeURIComponent(title)}`,
    poster: '',
    year: null,
    rating: null,
    description: null,
    mediaType: 'movie',
    providerId: 'ornek',
    providerName: 'Örnek Kaynak',
    episodes: [],
    alternateMatches: [],
    ...extra,
  };
}

/** Testler için örnek bölüm. */
export function sampleEpisode(season: number, episode: number): EpisodeItem {
  return {title: `${season}. Sezon ${episode}. Bölüm`, url: `https://ornek.test/s${season}e${episode}`, season, episode};
}
