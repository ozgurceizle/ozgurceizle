import {memo} from 'react';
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

const GRID_COLUMNS = {minWidth: 168, max: 10} as const;
const SKELETON_COUNT = 18;

interface MediaGridProps {
  items: MediaItem[];
  isLoading: boolean;
  busyUrl: string | null;
  query: string;
  onOpen: (item: MediaItem) => void;
  onRetry: () => void;
}

export function MediaGrid({items, isLoading, busyUrl, query, onOpen, onRetry}: MediaGridProps) {
  if (isLoading && items.length === 0) {
    return (
      <Grid columns={GRID_COLUMNS} gap={4}>
        {Array.from({length: SKELETON_COUNT}, (_, i) => (
          <Card key={i} padding={0}>
            <VStack gap={2}>
              <AspectRatio ratio={2 / 3}>
                <Skeleton index={i} radius={0} />
              </AspectRatio>
              <VStack gap={1} padding={3}>
                <Skeleton index={i} height={16} width="80%" />
                <Skeleton index={i} height={12} width="50%" />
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
    <Grid columns={GRID_COLUMNS} gap={4}>
      {items.map(item => (
        <MediaCard key={item.url} item={item} isBusy={busyUrl === item.url} onOpen={onOpen} />
      ))}
    </Grid>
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
      label={item.title}
      padding={0}
      width={width}
      onClick={() => onOpen(item)}
      {...dragItemProps(item)}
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

/** What the card shows from the watch history: a progress bar, or "İzlendi". */
function watchState(entry: HistoryEntry | null): {progress: Progress | null; isWatched: boolean} {
  if (!entry) return {progress: null, isWatched: false};
  if (entry.episode) {
    const next = continueEpisode(entry);
    return {progress: next?.progress && !next.progress.finished ? next.progress : null, isWatched: !next};
  }
  return {progress: entry.finished ? null : entry, isWatched: entry.finished};
}
