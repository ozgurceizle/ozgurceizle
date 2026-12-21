import {createResource} from 'solid-js';
import {api, type MediaItem} from '../../api';
import {cachedCatalog, saveCatalog} from '../../catalogCache';
import {ratingOf, seededShuffle, todaySeed, yearOf} from '../../robot';
import {useContinueWatching} from '../../history';
import {listItems, useLists} from '../../lists';
import {metaOf, useGenreGroups} from '../../meta';
import {isLocal} from '../../local';
import {useNewEpisodeSeries} from '../../follow';
import {YOUTUBE_PROVIDER} from '../../youtube';
import {isAgeBlocked} from '../../parental';
import {settings, withoutHiddenProviders} from './settings';

export function visible(items: MediaItem[]) {
  return withoutHiddenProviders(items, settings().hiddenProviders).filter(item => !isAgeBlocked(item));
}

export function createCatalog(page: string, search: () => string) {
  return createResource(() => page === 'Canlı TV' ? false : page === 'Arama' ? search().trim() || false : page, async key => {
    if (page === 'Arama') return api.search(key);
    const items = await api.popular();
    saveCatalog(items);
    return [...new Map(items.map(i => [i.url, i])).values()];
  });
}

export function fallbackCatalog() {
  return cachedCatalog()?.items ?? [];
}

export function shelves(items: MediaItem[], listsOnly: boolean) {
  const lists = useLists().map(list => ({
    id: 'list-' + list.id, title: list.name, items: visible(listItems(list, items)),
  })).filter(row => row.items.length);
  if (listsOnly) return lists;
  return [
    {id: 'resume', title: 'Kaldığın yerden devam et', items: visible(useContinueWatching(items).map(e => e.item))},
    {id: 'updates', title: 'Yeni bölümler', items: visible(useNewEpisodeSeries(items).map(e => e.item))},
    ...lists,
    ...buildRails(items),
    ...useGenreGroups(items).map(g => ({id: 'genre-' + g.genre, title: g.genre, items: g.items})),
  ].filter(row => row.items.length);
}

// Discover.tsx pure ranking rules, isolated from its React component imports.
const RAIL_SIZE = 16;
type Rail = {id: string; title: string; subtitle: string; items: MediaItem[]; target?: RailTarget};

const AWARD_PATTERN = /\b(oscar|akademi ödül|altın palmiye|palme d'or|cannes|emmy|bafta|altın küre|golden globe|venedik|berlinale|ödüllü|award)\b/i;

function isAwardedOrMasterpiece(item: MediaItem): boolean {
  const score = ratingOf(item);
  if (score >= 8) return true;
  if (score < 7.5) return false;
  const text = `${item.description ?? ''} ${metaOf(item)?.description ?? ''}`;
  return AWARD_PATTERN.test(text);
}

const ARCHIVE_PROVIDER_PATTERN = /\b(nasa|belgesel|archive|legal)\b/i;

export function isArchiveItem(item: MediaItem): boolean {
  return ARCHIVE_PROVIDER_PATTERN.test(`${item.providerId} ${item.providerName} ${item.url}`);
}

/**
 * Vitrine ve "popüler" şeridine girmeyen yan kataloglar: arşiv klipleri ve resmî YouTube
 * kanalları. YouTube filmleri arşiv sayılmaz; Filmler bölümünde kalır.
 */
function isSideCatalogItem(item: MediaItem): boolean {
  return isArchiveItem(item) || item.providerId === YOUTUBE_PROVIDER;
}

export type RailTarget = 'movie' | 'series' | 'anime' | 'all';

const ANIME_PROVIDERS = new Set(['tranimeizle', 'anizm', 'animeizle']);

/** Anime: from an anime site, or tagged so by its metadata. */
export function isAnime(item: MediaItem): boolean {
  if (ANIME_PROVIDERS.has(item.providerId)) return true;
  if (item.alternateMatches.some(m => ANIME_PROVIDERS.has(m.providerId))) return true;
  return (metaOf(item)?.genres ?? []).some(g => /^anime$/i.test(g));
}

/** Found only on anime sites: kept to the Anime section, out of the general rails. */
export function isAnimeOnly(item: MediaItem): boolean {
  return ANIME_PROVIDERS.has(item.providerId) && item.alternateMatches.every(m => ANIME_PROVIDERS.has(m.providerId));
}

export function isDocumentaryOrArchive(item: MediaItem): boolean {
  if (isArchiveItem(item)) return true;
  const genres = metaOf(item)?.genres ?? [];
  return genres.some(g => /belgesel|documentary/i.test(g));
}

function popularityScore(item: MediaItem, currentYear: number): number {
  let score = isSideCatalogItem(item) ? 0 : 1000;
  const altCount = item.alternateMatches?.length ?? 0;
  if (altCount > 0) score += altCount * 160;
  const rating = ratingOf(item);
  if (rating > 0) score += rating * 18;
  const year = yearOf(item);
  if (year >= currentYear - 1) score += 80;
  else if (year >= currentYear - 3) score += 45;
  if (item.poster) score += 40;
  if (item.description) score += 15;
  return score;
}

/** Curated rails built from the merged popular catalog (shared with the TV layout). */
export function buildRails(items: MediaItem[]): Rail[] {
  {
    const currentYear = new Date().getFullYear();
    const general = items.filter(i => !isAnimeOnly(i));
    const mainCatalog = general.some(i => !isSideCatalogItem(i)) ? general.filter(i => !isSideCatalogItem(i)) : general;
    const anime = items.filter(isAnime);
    // Puanlar bir kez hesaplanır: sıralama karşılaştırıcısında her çağrıda
    // yeniden hesaplamak büyük katalogda n·log n kez meta/puan okuyordu.
    const scores = new Map(mainCatalog.map(i => [i, popularityScore(i, currentYear)]));
    const popularSorted = mainCatalog
      .slice()
      .sort((a, b) => (scores.get(b) ?? 0) - (scores.get(a) ?? 0));
    const movies = mainCatalog.filter(i => i.mediaType === 'movie');
    const series = mainCatalog.filter(i => i.mediaType === 'series');
    const list: Rail[] = [
      {
        id: 'popular',
        title: 'Popüler içerikler',
        subtitle: 'En çok izlenen ve öne çıkan film ve diziler',
        items: popularSorted.slice(0, RAIL_SIZE),
      },
      {
        id: 'pick',
        title: 'Robotun bugünkü seçimi',
        subtitle: 'Her gün yenilenen karışık seçki',
        items: seededShuffle(mainCatalog, todaySeed()).slice(0, RAIL_SIZE),
      },
      {
        id: 'new',
        title: 'Yeni çıkanlar',
        subtitle: `${currentYear - 1}–${currentYear} yapımları`,
        items: mainCatalog.filter(i => yearOf(i) >= currentYear - 1).slice(0, RAIL_SIZE),
      },
      {
        id: 'top',
        title: 'Yüksek puanlılar',
        subtitle: 'IMDb puanı 7 ve üzeri',
        items: mainCatalog.filter(i => ratingOf(i) >= 7).sort((a, b) => ratingOf(b) - ratingOf(a)).slice(0, RAIL_SIZE),
      },
      {
        id: 'multi',
        title: 'Dublaj ve altyazı seçenekli',
        subtitle: 'Birden çok kaynakta bulunanlar',
        items: items
          .filter(i => i.alternateMatches.length > 0)
          .sort((a, b) => b.alternateMatches.length - a.alternateMatches.length)
          .slice(0, RAIL_SIZE),
      },
      {id: 'series', title: 'Popüler diziler', subtitle: `${series.length} dizi`, items: series.slice(0, RAIL_SIZE), target: 'series'},
      {id: 'movies', title: 'Popüler filmler', subtitle: `${movies.length} film`, items: movies.slice(0, RAIL_SIZE), target: 'movie'},
      {id: 'anime', title: 'Anime', subtitle: 'Türkçe altyazılı anime', items: anime.slice(0, RAIL_SIZE), target: 'anime'},
      // Hazır listeler: puan, ödül, yıl ve (sitelerin sayfalarından okunan) süreye göre.
      {
        id: 'masterpieces',
        title: 'Ödüllü & Başyapıtlar',
        subtitle: 'IMDb 8+ ve ödüllü seçkiler, en yüksekten',
        items: items
          .filter(isAwardedOrMasterpiece)
          .sort((a, b) => ratingOf(b) - ratingOf(a))
          .slice(0, RAIL_SIZE),
      },
      {
        id: 'classics',
        title: 'Klasikler',
        subtitle: '1990 öncesinin sevilen yapımları',
        items: items
          .filter(i => yearOf(i) > 0 && yearOf(i) < 1990 && ratingOf(i) >= 7)
          .sort((a, b) => ratingOf(b) - ratingOf(a))
          .slice(0, RAIL_SIZE),
      },
      {
        id: 'local',
        title: 'Türk sineması ve dizileri',
        subtitle: 'Yerli yapımlar, puanı en yüksekten',
        items: items
          .filter(i => isLocal(i) && ratingOf(i) >= 6)
          .sort((a, b) => ratingOf(b) - ratingOf(a))
          .slice(0, RAIL_SIZE),
      },
      {
        id: 'short',
        title: 'Kısa filmler',
        subtitle: '90 dakikanın altında',
        items: movies
          .filter(i => {
            const minutes = metaOf(i)?.durationMin ?? null;
            return minutes !== null && minutes > 0 && minutes <= 90;
          })
          .sort((a, b) => ratingOf(b) - ratingOf(a))
          .slice(0, RAIL_SIZE),
      },
    ];
    // Hazır listeler en az birkaç içerik bulunca gösterilir.
    const curated = new Set(['masterpieces', 'classics', 'local', 'short']);
    return list.filter(r => r.items.length >= (curated.has(r.id) ? 4 : 1));
  }
}

