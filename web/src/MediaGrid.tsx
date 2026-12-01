import {memo, useEffect, useState} from 'react';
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
import {CheckCircle, FilmSlate, MagnifyingGlass, Star, Television} from '@phosphor-icons/react';

import type {MediaItem} from './api';
import {providerSummary} from './api';
import {continueEpisode, progressRatio, useHistoryEntry} from './history';
import {dragItemProps} from './dnd';
import {newEpisodeCount, useFollowState} from './follow';
import type {HistoryEntry, Progress} from './history';
import {isUpcomingItem, tmdbImage, useArtwork, useIsDarkLogo, useNearViewport} from './artwork';
import {useEpisodeStill} from './tmdbData';
import {metaOf, useMetaVersion} from './meta';
import {useCardSizes} from './settings';
import {useMediaQuery} from '@astryxdesign/core/hooks';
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
  const isPhone = useMediaQuery('(max-width: 560px)', false);
  const sizes = useCardSizes();
  const GRID_COLUMNS = {minWidth: sizes.gridMin, max: sizes.gridMax};
  const [visibleLimit, setVisibleLimit] = useState(isPhone ? 60 : 180);
  useEffect(() => setVisibleLimit(isPhone ? 60 : 180), [isPhone, items]);

  if (isLoading && items.length === 0) {
    return (
      <Grid columns={GRID_COLUMNS} gap={4}>
        {Array.from({length: SKELETON_COUNT}, (_, i) => (
          <Card key={i} padding={0}>
            <VStack gap={0}>
              <AspectRatio ratio={16 / 9}>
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
            label={`Daha fazla göster (${Math.min(isPhone ? 60 : 180, items.length - visibleLimit)}+)`}
            variant="secondary"
            onClick={() => setVisibleLimit(limit => limit + (isPhone ? 60 : 180))}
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

  return (
    <ClickableCard
      data-card=""
      label={item.title}
      padding={0}
      width={width}
      onClick={() => onOpen(item)}
      {...dragItemProps(item)}
      data-media-url={item.url}
      onFocus={onFocusItem ? () => onFocusItem(item) : undefined}>
      <VStack gap={0}>
        {/* No Overlay here: it registers as a nested pressable container,
            and ClickableCard ignores clicks that land inside one. */}
        <AspectRatio ratio={2 / 3} fit="cover">
          {item.poster ? (
            <img src={item.poster} alt={item.title} loading="lazy" decoding="async" />
          ) : (
            <Center>
              <Icon icon={item.mediaType === 'series' ? Television : FilmSlate} size="lg" color="tertiary" />
            </Center>
          )}
        </AspectRatio>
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
 * Yatay kart: içeriğin arka plan görseli, üstünde logosu (yoksa adı).
 * Görsel bulunamazsa afiş kırpılarak kullanılır. Görsel, kart ekrana
 * yaklaşınca aranır.
 */
export const BackdropCard = memo(function BackdropCard({
  item,
  isBusy,
  onOpen,
  width,
  caption,
  episode,
  onFocusItem,
}: {
  item: MediaItem;
  isBusy: boolean;
  onOpen: (item: MediaItem) => void;
  /** Fixed card width for carousels; grid cards size to their column. */
  width?: number;
  /** Replaces the year/type line ("Devam et" rail: episode and time left). */
  caption?: string;
  /** "Devam et": kalınan bölüm; varsa o bölümün TMDB görseli gösterilir. */
  episode?: {season: number; episode: number};
  /** TV: vitrine kumandanın hangi kartta olduğunu söyler. */
  onFocusItem?: (item: MediaItem) => void;
}) {
  const [frameRef, isNear] = useNearViewport<HTMLDivElement>();
  const art = useArtwork(item, isNear);
  const still = tmdbImage(useEpisodeStill(episode ? item : null, episode?.season ?? null, episode?.episode ?? null, isNear), 'w780');
  const [failed, setFailed] = useState<{backdrop?: string; logo?: string}>({});
  const wantedBackdrop = still ?? art?.backdrop ?? null;
  const backdrop = wantedBackdrop && failed.backdrop !== wantedBackdrop ? wantedBackdrop : null;
  const logo = art && failed.logo !== art.logo ? art.logo : null;
  const isDarkLogo = useIsDarkLogo(logo);
  // Tür etiketi: sitelerin sayfalarından okunan türlerin ilk ikisi (okundukça gelir).
  useMetaVersion();
  const genres = metaOf(item)?.genres.slice(0, 2).join(', ');
  const watch = watchState(useHistoryEntry(item));
  const newEpisodes = newEpisodeCount(useFollowState(item.mediaType === 'series' ? item : null));
  const meta = caption ?? [item.year, item.mediaType === 'series' ? 'Dizi' : 'Film', genres].filter(Boolean).join(' • ');

  return (
    <ClickableCard
      data-card=""
      label={item.title}
      padding={0}
      width={width}
      onClick={() => onOpen(item)}
      {...dragItemProps(item)}
      data-media-url={item.url}
      onFocus={onFocusItem ? () => onFocusItem(item) : undefined}>
      <VStack gap={0}>
        <div ref={frameRef} className={styles.frame}>
          {backdrop ? (
            <img
              className={styles.image}
              src={backdrop}
              alt=""
              loading="lazy"
              decoding="async"
              onError={() => setFailed(f => ({...f, backdrop}))}
            />
          ) : item.poster ? (
            <img className={`${styles.image} ${styles.poster}`} src={item.poster} alt="" loading="lazy" decoding="async" />
          ) : (
            <Center>
              <Icon icon={item.mediaType === 'series' ? Television : FilmSlate} size="lg" color="tertiary" />
            </Center>
          )}
          <div className={styles.shade} />
          <div className={styles.brand}>
            {logo ? (
              <img
                className={`${styles.logo} ${isDarkLogo ? styles.logoLight : ''}`}
                src={logo}
                alt={item.title}
                loading="lazy"
                decoding="async"
                onError={() => setFailed(f => ({...f, logo}))}
              />
            ) : (
              <span className={styles.title}>{item.title}</span>
            )}
          </div>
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
