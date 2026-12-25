import {memo, useEffect, useState} from 'react';
import type {MouseEvent} from 'react';
import {Grid} from '@astryxdesign/core/Grid';
import {ClickableCard} from '@astryxdesign/core/ClickableCard';
import {Card} from '@astryxdesign/core/Card';
import {AspectRatio} from '@astryxdesign/core/AspectRatio';
import {Center} from '@astryxdesign/core/Center';
import {HStack, VStack} from '@astryxdesign/core/Stack';
import {Text} from '@astryxdesign/core/Text';
import {Icon} from '@astryxdesign/core/Icon';
import {Skeleton} from '@astryxdesign/core/Skeleton';
import {Spinner} from '@astryxdesign/core/Spinner';
import {EmptyState} from '@astryxdesign/core/EmptyState';
import {Button} from '@astryxdesign/core/Button';
import {ProgressBar} from '@astryxdesign/core/ProgressBar';
import {CheckCircle, MagnifyingGlass, Star} from '@phosphor-icons/react';

import type {MediaItem} from './api';
import {providerSummary} from './api';
import {continueEpisode, progressRatio, useHistoryEntry} from './history';
import {dragItemProps} from './dnd';
import {newEpisodeCount, useFollowState} from './follow';
import type {HistoryEntry, Progress} from './history';
import {cardBackdropSize, isUpcomingItem, tmdbImage, useArtwork, useArtworkState, useIsDarkLogo, useNearViewport} from './artwork';
import {useHoverPreview} from './HoverPreview';
import {useEpisodeStill} from './tmdbData';
import {useMetaGenres} from './meta';
import {isTvForced} from './tv';
import {getSettings, useCardSizes, useSettings} from './settings';
import {useMediaQuery} from '@astryxdesign/core/hooks';
import {CardFallback} from './CardFallback';
import {QuickDownloadButton} from './QuickDownloadButton';
import styles from './card.module.css';

const SKELETON_COUNT = 18;

interface MediaGridProps {
  items: MediaItem[];
  isLoading: boolean;
  busyUrl: string | null;
  query: string;
  onOpen: (item: MediaItem) => void;
  onRetry: () => void;
  /** Liste sayfası: her kartın altında "Listeden çıkar". */
  onRemove?: (item: MediaItem) => void;
  removeLabel?: string;
}

export function MediaGrid({items, isLoading, busyUrl, query, onOpen, onRetry, onRemove, removeLabel}: MediaGridProps) {
  const isPhone = useMediaQuery('(max-width: 45rem)', false);
  const fitsPair = useMediaQuery('(min-width: 22rem)', false);
  const {density} = useSettings();
  const sizes = useCardSizes();
  const GRID_COLUMNS = isPhone && fitsPair && density !== 'roomy'
    ? 2
    : {minWidth: sizes.gridMin, max: sizes.gridMax};
  const pageSize = isPhone ? 60 : 180;
  const [visibleLimit, setVisibleLimit] = useState(pageSize);
  // Liste gerçekten değişince (yeni arama ya da başka bir liste) sayfalama başa döner.
  // Üst bileşen aynı içerikli yeni bir dizi verdiğinde "Daha fazla göster" ile açılanlar kaybolmasın.
  const listKey = `${query}\u0000${items[0]?.url ?? ''}`;
  useEffect(() => setVisibleLimit(pageSize), [pageSize, listKey]);

  if (isLoading && items.length === 0) {
    return (
      <Grid columns={GRID_COLUMNS} gap={4}>
        {Array.from({length: SKELETON_COUNT}, (_, i) => (
          <Card key={i} padding={0}>
            <VStack gap={0}>
              <AspectRatio ratio={2 / 3}>
                <Skeleton index={i} radius={0} />
              </AspectRatio>
              <VStack gap={1} padding={3}>
                <Skeleton index={i} height={12} width="60%" />
              </VStack>
            </VStack>
          </Card>
        ))}
      </Grid>
    );
  }

  if (items.length === 0) {
    return (
      <EmptyState
        icon={<Icon icon={MagnifyingGlass} size="lg" />}
        title={query ? 'Sonuç bulunamadı' : 'Gösterilecek içerik yok'}
        description={
          query
            ? `“${query}” için hiçbir sağlayıcıda eşleşme yok. Farklı bir yazım deneyin.`
            : 'Sağlayıcılara ulaşılamadı ya da filtre tüm içerikleri gizliyor.'
        }
        actions={<Button label="Tekrar dene" onClick={onRetry} />}
      />
    );
  }

  return (
    <VStack gap={4}>
      <Grid columns={GRID_COLUMNS} gap={4}>
        {items.slice(0, visibleLimit).map(item =>
          onRemove ? (
            <VStack key={item.url} gap={2}>
              <BackdropCard item={item} isBusy={busyUrl === item.url} onOpen={onOpen} />
              <Button label={removeLabel ?? 'Kaldır'} variant="secondary" size="sm" onClick={() => onRemove(item)} />
            </VStack>
          ) : (
            <BackdropCard key={item.url} item={item} isBusy={busyUrl === item.url} onOpen={onOpen} />
          ),
        )}
      </Grid>
      {visibleLimit < items.length && (
        <Center>
          <Button
            label={`Daha fazla göster (${items.length - visibleLimit > pageSize ? `${pageSize}+` : items.length - visibleLimit})`}
            variant="secondary"
            onClick={() => setVisibleLimit(limit => limit + pageSize)}
          />
        </Center>
      )}
    </VStack>
  );
}

export const MediaCard = memo(function MediaCard({
  item,
  isBusy,
  onOpen,
  width,
  onFocusItem,
  caption,
}: {
  item: MediaItem;
  /** Replaces the year/type line ("Devam et" rail: episode and time left). */
  caption?: string;
  isBusy: boolean;
  onOpen: (item: MediaItem) => void;
  /** TV: tells the hero which card the remote is on. */
  onFocusItem?: (item: MediaItem) => void;
  /** Fixed card width for carousels; grid cards size to their column. */
  width?: number;
}) {
  const meta = caption ?? [item.year, item.mediaType === 'series' ? 'Dizi' : 'Film'].filter(Boolean).join(' • ');
  const watch = watchState(useHistoryEntry(item));
  const newEpisodes = newEpisodeCount(useFollowState(item.mediaType === 'series' ? item : null));
  const [failedPoster, setFailedPoster] = useState<string | null>(null);
  const poster = item.poster && failedPoster !== item.poster ? item.poster : null;

  return (
    <ClickableCard
      data-card=""
      label={item.title}
      padding={0}
      width={width}
      onClick={() => onOpen(item)}
      {...dragItemProps(item)}
      data-media-url={item.url}
      aria-busy={isBusy || undefined}
      onFocus={onFocusItem ? () => onFocusItem(item) : undefined}>
      <VStack gap={0}>
        {/* No Overlay here: it registers as a nested pressable container,
            and ClickableCard ignores clicks that land inside one. */}
        <AspectRatio ratio={2 / 3} fit="cover">
          {poster ? (
            <img
              src={poster}
              alt={item.title}
              loading="lazy"
              decoding="async"
              onError={() => setFailedPoster(poster)}
            />
          ) : (
            <CardFallback title={item.title} isFilling />
          )}
        </AspectRatio>
        <QuickDownloadButton item={item} />
        {watch.progress && (
          <ProgressBar
            label="İzlenen kısım"
            isLabelHidden
            value={Math.round(progressRatio(watch.progress) * 100)}
            max={100}
          />
        )}
        <VStack gap={1} padding={3}>
          <Text weight="semibold" maxLines={1}>
            {item.title}
          </Text>
          <HStack gap={2} vAlign="center" justify="between">
            <Text type="supporting" color="secondary" maxLines={1}>
              {meta}
            </Text>
            {item.rating && (
              <HStack gap={0.5} vAlign="center">
                <Icon icon={Star} size="xsm" color="warning" />
                <Text type="supporting" color="secondary" hasTabularNumbers>
                  {item.rating}
                </Text>
              </HStack>
            )}
          </HStack>
          {isBusy ? (
            <HStack gap={2} vAlign="center">
              <Spinner size="sm" />
              <Text type="supporting" color="accent" maxLines={1}>
                Kaynaklar hazırlanıyor…
              </Text>
            </HStack>
          ) : newEpisodes > 0 ? (
            <Text type="supporting" color="accent" weight="semibold" maxLines={1}>
              {newEpisodes === 1 ? 'Yeni bölüm' : `${newEpisodes} yeni bölüm`}
            </Text>
          ) : watch.isWatched ? (
            <HStack gap={1} vAlign="center">
              <Icon icon={CheckCircle} size="xsm" color="success" />
              <Text type="supporting" color="secondary" maxLines={1}>
                İzlendi
              </Text>
            </HStack>
          ) : isUpcomingItem(item) ? (
            <Text type="supporting" color="accent" weight="semibold" maxLines={1}>
              Yakında
            </Text>
          ) : (
            <Text type="supporting" color="accent" maxLines={1}>
              {providerSummary(item)}
            </Text>
          )}
        </VStack>
      </VStack>
    </ClickableCard>
  );
});

/**
 * Standart düzende afiş, TV'de sahne görüntüsü. Eksik afişler yalnız
 * kart ekrana yaklaştığında TMDB'den istenir.
 */
export const BackdropCard = memo(function BackdropCard({
  item,
  isBusy,
  onOpen,
  width,
  caption,
  episode,
  onFocusItem,
  isBare = false,
}: {
  item: MediaItem;
  isBusy: boolean;
  onOpen: (item: MediaItem) => void;
  /** Fixed card width for carousels; grid cards size to their column. */
  width?: number;
  /**
   * Akış platformu kartı: yalnız görsel ve üstünde logo (yoksa ad); künye
   * satırı yok, künye üzerine gelince açılan önizlemede.
   */
  isBare?: boolean;
  /** Replaces the year/type line ("Devam et" rail: episode and time left). */
  caption?: string;
  /** "Devam et": kalınan bölüm; varsa o bölümün TMDB görseli gösterilir. */
  episode?: {season: number; episode: number};
  /** TV: vitrine kumandanın hangi kartta olduğunu söyler. */
  onFocusItem?: (item: MediaItem) => void;
}) {
  const [frameRef, isNear, frameWidth] = useNearViewport<HTMLDivElement>();
  // TV kutularında bellek dar: kart ~280 px, küçük görsel yeter (780 px'lik görselin sekizde biri).
  // Masaüstünde de kart ekranda küçük görsele sığıyorsa o istenir.
  const wide = isTvForced || getSettings().tvLayout;
  const [failedPosters, setFailedPosters] = useState<string[]>([]);
  const sourcePoster = item.poster && !failedPosters.includes(item.poster) ? item.poster : null;
  const artSize = wide ? 'small' : cardBackdropSize(frameWidth, window.devicePixelRatio);
  const art = useArtwork(item, isNear && (wide || !sourcePoster), artSize);
  const still = tmdbImage(
    useEpisodeStill(wide && episode ? item : null, episode?.season ?? null, episode?.episode ?? null, isNear),
    artSize === 'small' ? 'w300' : 'w780',
  );
  const [failedBackdrop, setFailedBackdrop] = useState<string | null>(null);
  const poster = sourcePoster ?? (art?.poster && !failedPosters.includes(art.poster) ? art.poster : null);
  const wantedBackdrop = wide || !poster ? still ?? art?.backdrop ?? null : null;
  const backdrop = wantedBackdrop && failedBackdrop !== wantedBackdrop ? wantedBackdrop : null;
  // Tür etiketi: sitelerin sayfalarından okunan türlerin ilk ikisi (okundukça gelir).
  const genres = useMetaGenres(item);
  const watch = watchState(useHistoryEntry(item));
  const newEpisodes = newEpisodeCount(useFollowState(item.mediaType === 'series' ? item : null));
  const meta = caption ?? [item.year, item.mediaType === 'series' ? 'Dizi' : 'Film', genres].filter(Boolean).join(' • ');
  const hover = useHoverPreview();
  const [failedLogo, setFailedLogo] = useState<string | null>(null);
  const logo = isBare && !still && art?.logo && failedLogo !== art.logo ? art.logo : null;
  const isDarkLogo = useIsDarkLogo(logo);

  return (
    <ClickableCard
      data-card=""
      label={item.title}
      padding={0}
      width={width}
      onClick={() => {
        hover?.leave();
        onOpen(item);
      }}
      {...dragItemProps(item)}
      data-media-url={item.url}
      aria-busy={isBusy || undefined}
      onFocus={onFocusItem ? () => onFocusItem(item) : undefined}
      onMouseEnter={hover && isBare ? (event: MouseEvent<HTMLElement>) => hover.enter(item, event.currentTarget) : undefined}
      onMouseLeave={hover && isBare ? hover.leave : undefined}>
      <VStack gap={0}>
        <div ref={frameRef} className={`${styles.frame} ${isBare ? styles.bare : ''}`}>
          {backdrop ? (
            <img
              className={styles.image}
              src={backdrop}
              alt=""
              loading="lazy"
              decoding="async"
              onError={() => setFailedBackdrop(backdrop)}
            />
          ) : poster ? (
            <img
              className={`${styles.image} ${styles.poster}`}
              src={poster}
              alt=""
              loading="lazy"
              decoding="async"
              onError={() => setFailedPosters(old => [...old, poster])}
            />
          ) : (
            <CardFallback title={item.title} />
          )}
          {(wide || !poster) && (
            <>
              <div className={styles.shade} />
              <div className={styles.brand}>
                {logo ? (
                  <img
                    className={`${styles.logo} ${isDarkLogo ? styles.logoLight : ''}`}
                    src={logo}
                    alt={item.title}
                    loading="lazy"
                    decoding="async"
                    onError={() => setFailedLogo(logo)}
                  />
                ) : (
                  <span className={styles.title}>{item.title}</span>
                )}
              </div>
            </>
          )}
          {isBare && caption && <span className={styles.caption}>{caption}</span>}
          {isBare && newEpisodes > 0 && (
            <span className={styles.flag}>{newEpisodes === 1 ? 'Yeni bölüm' : `${newEpisodes} yeni bölüm`}</span>
          )}
          <QuickDownloadButton item={item} hasPreview={isBare} />
          {isBusy && (
            <div className={styles.busy}>
              <Spinner size="md" label="Kaynaklar hazırlanıyor…" />
            </div>
          )}
          {watch.progress && (
            <div className={styles.progress}>
              <ProgressBar
                label="İzlenen kısım"
                isLabelHidden
                value={Math.round(progressRatio(watch.progress) * 100)}
                max={100}
              />
            </div>
          )}
        </div>
        {!wide && !isBare && poster && (
          <VStack paddingInline={2} paddingBlockStart={2}>
            <Text weight="semibold" maxLines={1}>{item.title}</Text>
          </VStack>
        )}
        {!isBare && (
        <HStack gap={2} vAlign="center" justify="between" padding={2}>
          {art?.isUpcoming && (
            <Text type="supporting" color="accent" weight="semibold" maxLines={1}>
              Yakında
            </Text>
          )}
          {newEpisodes > 0 ? (
            <Text type="supporting" color="accent" weight="semibold" maxLines={1}>
              {newEpisodes === 1 ? 'Yeni bölüm' : `${newEpisodes} yeni bölüm`}
            </Text>
          ) : watch.isWatched && !caption ? (
            <HStack gap={1} vAlign="center">
              <Icon icon={CheckCircle} size="xsm" color="success" />
              <Text type="supporting" color="secondary" maxLines={1}>
                İzlendi
              </Text>
            </HStack>
          ) : (
            <Text type="supporting" color="secondary" maxLines={1}>
              {meta}
            </Text>
          )}
          {item.rating && (
            <HStack gap={0.5} vAlign="center">
              <Icon icon={Star} size="xsm" color="warning" />
              <Text type="supporting" color="secondary" hasTabularNumbers>
                {item.rating}
              </Text>
            </HStack>
          )}
        </HStack>
        )}
      </VStack>
    </ClickableCard>
  );
});

/** What the card shows from the watch history: a progress bar, or "İzlendi". */
function watchState(entry: HistoryEntry | null): {progress: Progress | null; isWatched: boolean} {
  if (!entry) return {progress: null, isWatched: false};
  if (entry.episode) {
    const next = continueEpisode(entry);
    return {progress: next?.progress && !next.progress.finished ? next.progress : null, isWatched: !next};
  }
  return {progress: entry.finished ? null : entry, isWatched: entry.finished};
}

/**
 * "İlk 10" rafının kartı: sıra numaralı dikey
 * afiş (akış platformlarındaki gibi). Üzerine gelince önizleme açılır.
 */
export const Top10Card = memo(function Top10Card({
  item,
  rank,
  width,
  onOpen,
}: {
  item: MediaItem;
  rank: number;
  width: number;
  onOpen: (item: MediaItem) => void;
}) {
  const hover = useHoverPreview();
  const [ref, near] = useNearViewport<HTMLElement>();
  const art = useArtwork(item, near, 'small');
  const [failed, setFailed] = useState<string[]>([]);
  const poster = [item.poster, art?.poster, art?.backdrop].find(url => url && !failed.includes(url));
  return (
    <ClickableCard
      data-card=""
      label={`${rank}. ${item.title}`}
      padding={0}
      width={width}
      onClick={() => {
        hover?.leave();
        onOpen(item);
      }}
      {...dragItemProps(item)}
      data-media-url={item.url}
      onMouseEnter={hover ? (event: MouseEvent<HTMLElement>) => hover.enter(item, event.currentTarget) : undefined}
      onMouseLeave={hover ? hover.leave : undefined}>
      <VStack gap={2}>
        <figure ref={ref} className={styles.top10Poster}>
          {poster ? (
            <img src={poster} alt="" loading="lazy" decoding="async" onError={() => setFailed(old => (old.includes(poster) ? old : [...old, poster]))} />
          ) : (
            <CardFallback title={item.title} isFilling />
          )}
          <strong className={styles.rank} aria-hidden="true">{rank}</strong>
          <QuickDownloadButton item={item} hasPreview />
        </figure>
        <VStack gap={0.5}>
          <Text weight="semibold" maxLines={1}>{item.title}</Text>
          <Text type="supporting" color="secondary" maxLines={1}>
            {[item.year, item.mediaType === 'series' ? 'Dizi' : 'Film', item.rating && `★ ${item.rating}`].filter(Boolean).join('  ·  ')}
          </Text>
        </VStack>
      </VStack>
    </ClickableCard>
  );
});
