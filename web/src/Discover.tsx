import {Fragment, memo, useEffect, useMemo, useState} from 'react';
import {Card} from '@astryxdesign/core/Card';
import {Rail} from './Rail';
import {HStack, StackItem, VStack} from '@astryxdesign/core/Stack';
import {Heading} from '@astryxdesign/core/Text';
import {Button} from '@astryxdesign/core/Button';

import type {MediaItem} from './api';
import {BackdropCard, MediaGrid, Top10Card} from './MediaGrid';
import {HoverPreviewProvider} from './HoverPreview';
import {useBillboardShell} from './billboard';
import {FeaturedHero} from './FeaturedHero';
import {HomeSkeleton} from './HomeSkeleton';
import {CategoryTile, useCategories} from './Categories';
import {ratingOf, seededShuffle, todaySeed, yearOf} from './robot';
import {continueEpisode, forgetEntry, historyKey, remainingLabel, useContinueWatching, useFinishedEntries} from './history';
import {listItems, removeFromList, useLists} from './lists';
import {metaOf, useGenreGroups, useMetaVersion} from './meta';
import {isLocal} from './local';
import cardStyles from './card.module.css';
import {useTmdbLookupVersion} from './artwork';
import {useSettings} from './settings';
import {useNewEpisodeSeries} from './follow';
import {useForYou} from './tastes';
import {YOUTUBE_PROVIDER} from './youtube';

const RAIL_SIZE = 16;
/** Afiş yerine yatay sahne görseliyle çizilen raflar. */
const WIDE_RAILS = new Set(['continue', 'new-episodes', 'top']);

export interface Rail {
  id: string;
  title: string;
  subtitle: string;
  items: MediaItem[];
  /** Sidebar section the "Tümü" button jumps to. */
  target?: RailTarget;
  /** Per-card caption by item URL (replaces the year/type line). */
  captions?: Record<string, string>;
  /** "Devam et": kalınan bölüm (kartta o bölümün görseli gösterilir). */
  episodes?: Record<string, {season: number; episode: number}>;
  /** Kişisel şeritlerde "Düzenle" ile kartın altında "Kaldır" çıkar. */
  onRemove?: (item: MediaItem) => void;
  removeLabel?: string;
}

/** Followed series that got new episodes since the user last opened them. */
export function useNewEpisodesRail(catalog: MediaItem[]): Rail | null {
  const series = useNewEpisodeSeries(catalog);
  return useMemo(() => {
    if (series.length === 0) return null;
    const captions: Record<string, string> = {};
    for (const s of series) {
      const last = s.latest ? ` • son: ${s.latest.season}x${String(s.latest.episode).padStart(2, '0')}` : '';
      captions[s.item.url] = `${s.count} yeni bölüm${last}`;
    }
    return {
      id: 'new-episodes',
      title: 'Yeni bölümler',
      subtitle: 'İzlediğin dizilere yeni bölüm geldi',
      items: series.map(s => s.item),
      captions,
    };
  }, [series]);
}

/** One rail per genre with enough titles (filled in as the background crawl reads pages). */
export function useGenreRails(catalog: MediaItem[]): Rail[] {
  const groups = useGenreGroups(catalog);
  return useMemo(
    () =>
      groups
        .slice()
        .sort((a, b) => b.items.length - a.items.length)
        .slice(0, 10)
        .map(g => ({
          id: `genre-${g.genre}`,
          title: g.genre,
          subtitle: `${g.items.length} içerik`,
          items: seededShuffle(g.items, todaySeed()).slice(0, RAIL_SIZE),
        })),
    [groups],
  );
}

/** "Devam et" rail from the watch history; null when there is nothing to resume. */
export function useContinueRail(catalog: MediaItem[]): Rail | null {
  const entries = useContinueWatching(catalog);
  return useMemo(() => {
    if (entries.length === 0) return null;
    const captions: Record<string, string> = {};
    const episodes: Record<string, {season: number; episode: number}> = {};
    for (const entry of entries) {
      const next = continueEpisode(entry);
      if (next) episodes[entry.item.url] = {season: next.episode.season, episode: next.episode.episode};
      const progress = next ? next.progress : entry;
      const left = progress && !progress.finished ? remainingLabel(progress) : null;
      const episode = next ? `${next.episode.season}x${String(next.episode.episode).padStart(2, '0')}` : null;
      captions[entry.item.url] =
        next && !left ? `Sıradaki: ${episode}` : [episode, left].filter(Boolean).join(' • ') || 'Devam et';
    }
    return {
      id: 'continue',
      title: 'Kaldığın yerden devam et',
      subtitle: `${entries.length} yarım kalan içerik`,
      items: entries.slice(0, RAIL_SIZE).map(e => e.item),
      captions,
      episodes,
      onRemove: (item: MediaItem) => forgetEntry(historyKey(item)),
      removeLabel: 'Listeden kaldır',
    };
  }, [entries]);
}

interface DiscoverProps {
  items: MediaItem[];
  isLoading: boolean;
  busyUrl: string | null;
  onOpen: (item: MediaItem) => void;
  /** Vitrindeki Oynat düğmesi; verilmezse onOpen. */
  onPlay?: (item: MediaItem) => void;
  onRetry: () => void;
  onShowAll: (target: RailTarget) => void;
  onOpenGenre?: (genre: string, tile?: HTMLElement | null) => void;
}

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

const ANIME_PROVIDERS = new Set(['tranimeizle', 'anizm', 'animeizle', 'turkceanime']);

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

export const Discover = memo(function Discover({items, isLoading, busyUrl, onOpen, onPlay, onRetry, onShowAll, onOpenGenre}: DiscoverProps) {
  const continueRail = useContinueRail(items);
  const newEpisodesRail = useNewEpisodesRail(items);
  const [railsRef, CARD_WIDTH] = useRowCardWidth();
  // Yatay sahne kartı iki afiş genişliğinde: raflar aynı sütunlara oturur.
  const WIDE_WIDTH = CARD_WIDTH * 2 + 12;
  const TILE_WIDTH = Math.max(160, Math.round(CARD_WIDTH * 1.4));
  // Süreler okundukça "Kısa filmler" dolar.
  const metaVersion = useMetaVersion();
  // Yerli bilgisi TMDB'den de gelir; eşleşmeler tamamlandıkça şerit dolar.
  const lookupVersion = useTmdbLookupVersion();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const catalogRails = useMemo(() => buildRails(items), [items, metaVersion, lookupVersion]);
  // The user's own lists right under "Devam et": on a phone the sidebar with
  // "Listelerim" sits behind the menu button, so they would be easy to miss.
  const lists = useLists();
  const listRails = useMemo<Rail[]>(
    () =>
      lists
        .filter(l => l.entries.length > 0)
        .map(l => ({
          id: `list-${l.id}`,
          title: l.name,
          subtitle: `Listen • ${l.entries.length} içerik`,
          items: listItems(l, items).slice(0, RAIL_SIZE),
          onRemove: (item: MediaItem) => removeFromList(l.id, item),
          removeLabel: 'Listeden çıkar',
        })),
    [lists, items],
  );
  const genreRails = useGenreRails(items);
  const categories = useCategories(items);
  const finished = useFinishedEntries(RAIL_SIZE);
  const watchedRail = useMemo<Rail | null>(
    () =>
      finished.length > 0
        ? {
            id: 'watched',
            title: 'İzlediklerin',
            subtitle: `Son izlenen ${finished.length} içerik`,
            items: finished.map(e => e.item),
            onRemove: (item: MediaItem) => forgetEntry(historyKey(item)),
            removeLabel: 'Geçmişten sil',
          }
        : null,
    [finished],
  );
  const [editing, setEditing] = useState<string | null>(null);
  // Düzenleme modunda Esc ile çıkılır (odak bir metin alanındaysa dokunulmaz).
  useEffect(() => {
    if (!editing) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest('input, textarea, [contenteditable="true"]')) return;
      setEditing(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [editing]);
  const forYou = useForYou(items, RAIL_SIZE);
  const forYouRail = useMemo<Rail | null>(
    () =>
      forYou.length >= 4
        ? {id: 'for-you', title: 'Sana özel', subtitle: 'İzlediklerine ve beğendiklerine göre', items: forYou}
        : null,
    [forYou],
  );
  const rails = useMemo(
    () => [
      ...(newEpisodesRail ? [newEpisodesRail] : []),
      ...(continueRail ? [continueRail] : []),
      ...(forYouRail ? [forYouRail] : []),
      ...listRails,
      ...catalogRails.filter(rail => rail.id !== 'popular'),
      ...genreRails,
      ...(watchedRail ? [watchedRail] : []),
    ].map(rail => {
      // Aynı içerik bir rafta iki kez görünmesin (yinelenen React anahtarı da olur).
      const seen = new Set<string>();
      const items = rail.items.filter(item => !seen.has(item.url) && !!seen.add(item.url));
      return items.length === rail.items.length ? rail : {...rail, items};
    }),
    [newEpisodesRail, continueRail, forYouRail, listRails, catalogRails, genreRails, watchedRail],
  );
  // Düzenlenen raf boşalıp kaybolursa düzenleme modu kapanır; raf yeniden
  // dolduğunda "Kaldır" düğmeleriyle açılmaz.
  useEffect(() => {
    if (editing && !rails.some(rail => rail.id === editing)) setEditing(null);
  }, [editing, rails]);
  // İlk seçim gün boyunca sabit. Sonraki başlıklar elle değiştirilebilir.
  const featured = useMemo(() => {
    const popular = catalogRails.find(r => r.id === 'popular')?.items ?? items;
    const candidates = popular.filter(i => i.poster && !isSideCatalogItem(i));
    const pool = candidates.length > 0 ? candidates : popular.filter(i => i.poster);
    const top = (pool.length ? pool : popular).slice(0, 12);
    const offset = todaySeed() % Math.max(1, top.length);
    const ordered = [...top.slice(offset), ...top.slice(0, offset), ...popular];
    return Array.from(new Map(ordered.map(item => [item.url, item])).values()).slice(0, 5);
  }, [catalogRails, items]);

  // İlk 10: popüler rafın ilk on içeriği, büyük sıra numaralarıyla.
  const top10 = useMemo(() => {
    const popular = catalogRails.find(r => r.id === 'popular')?.items ?? [];
    return popular.slice(0, 10);
  }, [catalogRails]);
  // İlk 10, kişisel raflardan ("Devam et", "Sana özel"…) hemen sonra.
  const top10After = (newEpisodesRail ? 1 : 0) + (continueRail ? 1 : 0) + (forYouRail ? 1 : 0) - 1;
  const play = onPlay ?? onOpen;
  useBillboardShell(featured.length > 0 && !isLoading && items.length > 0);

  if (isLoading && items.length === 0) {
    return <HomeSkeleton />;
  }
  if (items.length === 0) {
    return <MediaGrid items={items} isLoading={isLoading} busyUrl={busyUrl} query="" onOpen={onOpen} onRetry={onRetry} />;
  }

  const top10Rail = top10.length > 0 && (
    <section className={`${cardStyles.rail} ${cardStyles.top10Rail}`}>
      <VStack gap={3}>
        <HStack gap={3} vAlign="center">
          <StackItem size="fill"><Heading level={3} accessibilityLevel={2}>Bugünün popülerleri</Heading></StackItem>
          <Button label="Tümünü gör" variant="ghost" size="sm" onClick={() => onShowAll('all')} />
        </HStack>
        <Rail gap={3} label="Bugünün popülerleri">
          {top10.map((item, i) => (
            <Top10Card key={item.url} item={item} rank={i + 1} width={CARD_WIDTH} onOpen={onOpen} />
          ))}
        </Rail>
      </VStack>
    </section>
  );

  // Kategoriler, ilk katalog rafından sonra.
  const categoriesAfter = Math.min(rails.length - 1, Math.max(0, top10After + listRails.length + 1));
  const categoryRail = onOpenGenre && categories.length >= 4 && (
    <VStack gap={3} className={cardStyles.rail}>
      <Heading level={3} accessibilityLevel={2}>Kategoriler</Heading>
      <Rail gap={3} label="Kategoriler">
        {categories.map(c => <CategoryTile key={c.genre} genre={c.genre} item={c.item} width={TILE_WIDTH} onOpen={onOpenGenre} />)}
      </Rail>
    </VStack>
  );

  return (
    <HoverPreviewProvider onPlay={play} onOpen={onOpen}>
    {featured.length > 0 && <FeaturedHero choices={featured} busyUrl={busyUrl} onOpen={play} onInfo={onOpen} />}
    <div ref={railsRef} className={featured.length ? cardStyles.overHero : undefined}>
    <VStack gap={10}>
      {top10After < 0 && top10Rail}
      {rails.map((rail, index) => (
        <Fragment key={rail.id}>
        {/* Ekran dışındaki raflar çizilmez (content-visibility): kaydırma hafifler. */}
        <div className={cardStyles.rail}>
        <VStack gap={2}>
          <HStack gap={3} vAlign="end">
            <StackItem size="fill">
              {/* v2: akış platformlarındaki gibi raf başlığı tek başına, açıklamasız. */}
              <Heading level={3} accessibilityLevel={2} maxLines={1}>{rail.title}</Heading>
            </StackItem>
            {rail.onRemove && (
              <Button
                label={editing === rail.id ? 'Bitti' : 'Düzenle'}
                variant={editing === rail.id ? 'primary' : 'ghost'}
                size="sm"
                onClick={() => setEditing(editing === rail.id ? null : rail.id)}
              />
            )}
            {rail.target && (
              <Button label="Tümünü gör" variant="ghost" size="sm" onClick={() => onShowAll(rail.target as RailTarget)} />
            )}
          </HStack>
          <Rail gap={3} label={rail.title}>
            {rail.items.map(item => {
              const isWide = WIDE_RAILS.has(rail.id);
              return (
              editing === rail.id && rail.onRemove ? (
                <VStack key={item.url} gap={2} width={isWide ? WIDE_WIDTH : CARD_WIDTH}>
                  <BackdropCard
                    item={item}
                    isWide={isWide}
                    width={isWide ? WIDE_WIDTH : CARD_WIDTH}
                    isBusy={busyUrl === item.url}
                    onOpen={onOpen}
                    caption={rail.captions?.[item.url]}
                    episode={rail.episodes?.[item.url]}
                  />
                  <Button
                    label={rail.removeLabel ?? 'Kaldır'}
                    variant="secondary"
                    size="sm"
                    onClick={() => rail.onRemove?.(item)}
                  />
                </VStack>
              ) : (
                <BackdropCard
                  key={item.url}
                  item={item}
                  isWide={isWide}
                  width={isWide ? WIDE_WIDTH : CARD_WIDTH}
                  isBusy={busyUrl === item.url}
                  onOpen={onOpen}
                  caption={rail.captions?.[item.url]}
                  episode={rail.episodes?.[item.url]}
                  isBare
                />
              ));
            })}
          </Rail>
        </VStack>
        </div>
        {index === top10After && top10Rail}
        {index === categoriesAfter && categoryRail}
        </Fragment>
      ))}
    </VStack>
    </div>
    </HoverPreviewProvider>
  );
});

/**
 * Raf kartı genişliği: akış platformlarındaki gibi ekran genişliğine göre
 * 8 / 7 / 5 / 4 / 3 / 2 kart sığar, bir sonrakinin ucu görünür. Ayarlardaki kart
 * boyu bir kart azaltır ya da artırır.
 */
function useRowCardWidth(): [(el: HTMLDivElement | null) => void, number] {
  // Callback ref: kapsayıcı yüklenme ekranından sonra bağlanır; gözlemci her
  // çizimde yeniden kurulmaz, yalnız öğe değişince kurulur.
  const [el, setEl] = useState<HTMLDivElement | null>(null);
  const {density} = useSettings();
  const [width, setWidth] = useState(0);
  useEffect(() => {
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.round(entry?.contentRect.width ?? 0)));
    observer.observe(el);
    return () => observer.disconnect();
  }, [el]);
  const base = width >= 1500 ? 8 : width >= 1180 ? 7 : width >= 960 ? 6 : width >= 760 ? 5 : width >= 560 ? 4 : width >= 330 ? 3 : 2;
  const count = Math.max(2, base + (density === 'compact' ? 1 : density === 'roomy' ? -1 : 0));
  const gap = 12;
  const peek = 0.22;
  const cardWidth = width > 0 ? Math.floor((width - gap * count) / (count + peek)) : 164;
  return [setEl, cardWidth];
}
