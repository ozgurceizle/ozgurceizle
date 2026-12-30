import {memo, useEffect, useRef, useState} from 'react';
import type {CSSProperties, MouseEvent} from 'react';
import {Grid} from '@astryxdesign/core/Grid';
import {ClickableCard} from '@astryxdesign/core/ClickableCard';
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
import {continueEpisode, progressRatio, useHistoryEntry} from './history';
import {dragItemProps} from './dnd';
import {newEpisodeCount, useFollowState} from './follow';
import type {HistoryEntry, Progress} from './history';
import {cardBackdropSize, isUpcomingItem, tmdbImage, useArtwork, useArtworkState, useIsDarkLogo, useNearViewport} from './artwork';
import {useHoverPreview} from './HoverPreview';
import {isUnresolved} from './library';
import {useEpisodeStill} from './tmdbData';
import {hasNoHover, isTvForced} from './tv';
import {getSettings, useCardSizes, useSettings} from './settings';
import {useMediaQuery} from '@astryxdesign/core/hooks';
import {CardFallback} from './CardFallback';
import {useGridWindow} from './gridWindow';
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
  /** Liste aşağı indikçe uzuyorsa. */
  feed?: {isDone: boolean; isLoading: boolean; hasFailed: boolean; more: () => void};
}

/** Listenin sonuna bu kadar kala yeni sayfa istenir; kaydıran kullanıcı listenin sonunu görmez. */
const AHEAD = '3200px';

export const MediaGrid = memo(function MediaGrid({items, isLoading, busyUrl, query, onOpen, onRetry, onRemove, removeLabel, feed}: MediaGridProps) {
  const isPhone = useMediaQuery('(max-width: 45rem)', false);
  const fitsPair = useMediaQuery('(min-width: 22rem)', false);
  const {density} = useSettings();
  const sizes = useCardSizes();
  const GRID_COLUMNS = isPhone && fitsPair && density !== 'roomy'
    ? 2
    : {minWidth: sizes.gridMin, max: sizes.gridMax};
  const grid = useRef<HTMLDivElement>(null);
  const {start, end, kept, style, placeOf} = useGridWindow(grid, items.length, isPhone ? 12 : 42, `${density}|${isPhone}|${!!onRemove}|${!items.length}`);
  const tail = useRef<HTMLDivElement>(null);
  const {more, hasFailed = false} = feed ?? {};
  const isWaiting = !!feed?.isLoading && end >= items.length;
  const wantsMore = !!feed && !feed.isDone && !feed.isLoading;
  /** Yüklenemeyen sayfa, sona yaklaşılınca bir kez daha kendiliğinden denenir. */
  const retriedAt = useRef(-1);
  useEffect(() => {
    const target = tail.current;
    if (!target || !wantsMore || (hasFailed && retriedAt.current === items.length)) return undefined;
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(e => e.isIntersecting)) return;
      if (hasFailed) retriedAt.current = items.length;
      more?.();
    }, {root: document.getElementById('astryx-app-shell-main'), rootMargin: `${hasFailed ? '800px' : AHEAD} 0px`});
    observer.observe(target);
    return () => observer.disconnect();
  }, [wantsMore, hasFailed, items.length, more]);

  if (items.length === 0 && (isLoading || (feed && !feed.isDone && !feed.hasFailed))) {
    return (
      <Grid columns={GRID_COLUMNS} gap={4}>
        {skeletons(SKELETON_COUNT)}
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
        actions={<Button label="Tekrar dene" onClick={() => (feed?.hasFailed ? feed.more() : onRetry())} />}
      />
    );
  }

  const shown = Array.from({length: Math.max(0, end - start)}, (_, i) => start + i);
  if (kept.length) {
    const wanted = new Set(kept);
    items.forEach((item, index) => {
      if ((index < start || index >= end) && wanted.has(item.url)) shown.push(index);
    });
    shown.sort((a, b) => a - b);
  }

  return (
    <VStack gap={4}>
      <Grid ref={grid} columns={GRID_COLUMNS} gap={4} style={style}>
        {shown.map(index => {
          const item = items[index]!;
          const place = index < start || index >= end ? placeOf(index) : undefined;
          return onRemove ? (
            <VStack key={item.url} gap={2} style={place}>
              <BackdropCard item={item} isBusy={busyUrl === item.url} onOpen={onOpen} />
              <Button label={removeLabel ?? 'Kaldır'} variant="secondary" size="sm" onClick={() => onRemove(item)} />
            </VStack>
          ) : (
            <BackdropCard key={item.url} item={item} isBusy={busyUrl === item.url} onOpen={onOpen} style={place} />
          );
        })}
        {isWaiting && skeletons(isPhone ? 4 : 12)}
      </Grid>
      <Center ref={tail}>
        {hasFailed && (
          <VStack gap={2} hAlign="center">
            <Text color="secondary">Listenin devamı yüklenemedi.</Text>
            <Button label="Tekrar dene" variant="secondary" onClick={more} />
          </VStack>
        )}
      </Center>
    </VStack>
  );
});

const skeletons = (count: number) => Array.from({length: count}, (_, i) => (
  <VStack key={`bekleyen-${i}`} gap={2}>
    <AspectRatio ratio={2 / 3}>
      <Skeleton index={i} />
    </AspectRatio>
    <Skeleton index={i} height={14} width="70%" />
    <Skeleton index={i} height={12} width="45%" />
  </VStack>
));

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
  isWide = false,
  style,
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
  /** Afiş yerine yatay sahne görseli; ad ve künye altında yazar ("Devam et"). */
  isWide?: boolean;
  /** Replaces the year/type line ("Devam et" rail: episode and time left). */
  caption?: string;
  /** "Devam et": kalınan bölüm; varsa o bölümün TMDB görseli gösterilir. */
  episode?: {season: number; episode: number};
  /** TV: vitrine kumandanın hangi kartta olduğunu söyler. */
  onFocusItem?: (item: MediaItem) => void;
  /** Izgara: pencerenin dışında tutulan kartın yeri. */
  style?: CSSProperties;
}) {
  // TV kutularında bellek dar: kart ~280 px, küçük görsel yeter (780 px'lik görselin sekizde biri).
  // Masaüstünde de kart ekranda küçük görsele sığıyorsa o istenir.
  const isTvCard = isTvForced || getSettings().tvLayout;
  const wide = isTvCard || isWide;
  const [failedPosters, setFailedPosters] = useState<string[]>([]);
  const sourcePoster = item.poster && !failedPosters.includes(item.poster) ? item.poster : null;
  // Afişi olan dikey kart TMDB'ye sormaz; ekrana yaklaşması izlenmez.
  const [frameRef, isNear, frameWidth] = useNearViewport<HTMLDivElement>(wide || !sourcePoster);
  const artSize = isTvCard ? 'small' : cardBackdropSize(frameWidth, window.devicePixelRatio);
  const art = useArtwork(item, isNear && (wide || !sourcePoster), artSize);
  const still = tmdbImage(
    useEpisodeStill(wide && episode ? item : null, episode?.season ?? null, episode?.episode ?? null, isNear),
    artSize === 'small' ? 'w300' : 'w780',
  );
  const [failedBackdrop, setFailedBackdrop] = useState<string | null>(null);
  const poster = sourcePoster ?? (art?.poster && !failedPosters.includes(art.poster) ? art.poster : null);
  const wantedBackdrop = wide || !poster ? still ?? art?.backdrop ?? null : null;
  const backdrop = wantedBackdrop && failedBackdrop !== wantedBackdrop ? wantedBackdrop : null;
  const watch = watchState(useHistoryEntry(item));
  const newEpisodes = newEpisodeCount(useFollowState(item.mediaType === 'series' ? item : null));
  // Dar raf afişinde yalnız yıl: tür ile birlikte satıra sığmaz.
  const kind = item.mediaType === 'series' ? 'Dizi' : 'Film';
  const meta = caption ?? (isBare && !isWide ? item.year || kind : [item.year, kind].filter(Boolean).join(' • '));
  // Dokunmatikte önizleme yok: raf kartının adı ve künyesi afişin altında yazar.
  const hasText = !isBare || (!isTvCard && (isWide || hasNoHover));
  const hover = useHoverPreview();
  const [failedLogo, setFailedLogo] = useState<string | null>(null);
  const logo = isBare && !still && art?.logo && failedLogo !== art.logo ? art.logo : null;
  const isDarkLogo = useIsDarkLogo(logo);

  return (
    <ClickableCard
      data-card=""
      data-plain=""
      label={item.title}
      padding={0}
      width={width}
      style={style}
      variant="transparent"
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
        <div ref={frameRef} data-morph="" className={styles.frame} data-wide={isWide || undefined}>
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
          {(isTvCard || (!poster && !hasText)) && (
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
          {isBare && !isWide && caption && <span className={styles.caption}>{caption}</span>}
          {isBare && !hasText && newEpisodes > 0 && (
            <span className={styles.flag}>{newEpisodes === 1 ? 'Yeni bölüm' : `${newEpisodes} yeni bölüm`}</span>
          )}
          {!isUnresolved(item) && <QuickDownloadButton item={item} hasPreview={isBare} />}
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
        {!isTvCard && hasText && (
          <VStack paddingBlockStart={2}>
            <Text weight="semibold" maxLines={1}>{item.title}</Text>
          </VStack>
        )}
        {hasText && (
        <HStack gap={2} vAlign="center" justify="between" paddingBlock={0.5}>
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
        <figure ref={ref} data-morph="" className={styles.top10Poster}>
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
          <HStack gap={2} vAlign="center" justify="between">
            <Text type="supporting" color="secondary" maxLines={1}>
              {item.year || (item.mediaType === 'series' ? 'Dizi' : 'Film')}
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
        </VStack>
      </VStack>
    </ClickableCard>
  );
});

/** Arama sonucu satırındaki küçük afiş; kaynakta yoksa TMDB'den tamamlanır. */
export function PosterThumb({item}: {item: MediaItem}) {
  const art = useArtwork(item, !item.poster, 'small');
  const [failed, setFailed] = useState<string | null>(null);
  const poster = item.poster || art?.poster;
  return (
    <figure data-morph="" className={styles.thumb}>
      {poster && failed !== poster ? (
        <img src={poster} alt="" loading="lazy" decoding="async" onError={() => setFailed(poster)} />
      ) : (
        <CardFallback title={item.title} isFilling />
      )}
    </figure>
  );
}
