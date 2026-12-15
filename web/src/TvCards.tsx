import {memo, useState} from 'react';
import {ClickableCard} from '@astryxdesign/core/ClickableCard';
import {Spinner} from '@astryxdesign/core/Spinner';
import {VStack} from '@astryxdesign/core/Stack';
import {Text} from '@astryxdesign/core/Text';

import type {MediaItem} from './api';
import {useArtwork, useIsDarkLogo} from './artwork';
import {CardFallback} from './CardFallback';
import {progressRatio, useHistoryEntry} from './history';
import {metaOf, useMetaGenres, useMetaVersion} from './meta';
import styles from './tvcard.module.css';

/**
 * Netflix'in 2025 TV düzenindeki kart: rafta dikey afiş; kumanda üstüne
 * gelince aynı yükseklikte yatay görsele (logolu) açılır. Raf, odaktaki
 * kartın künyesini ve açıklamasını altında gösterir (TvRowInfo).
 */
export const TvPosterCard = memo(function TvPosterCard({
  item,
  height,
  isActive,
  isBusy,
  caption,
  onOpen,
  onFocusItem,
}: {
  item: MediaItem;
  height: number;
  isActive: boolean;
  isBusy: boolean;
  caption?: string;
  onOpen: (item: MediaItem) => void;
  onFocusItem: (item: MediaItem) => void;
}) {
  // Afiş her zaman; yatay görsel yalnız odakta (TV kutularında bellek dar).
  // Hızlı geçilen kartlarda ağ isteği başlatma. Önbellekteki görsel hemen gelir.
  const art = useArtwork(item, isActive, 'card', 180);
  const [failed, setFailed] = useState<Record<string, true>>({});
  const poster = item.poster && !failed[item.poster] ? item.poster : null;
  const backdrop = isActive && art?.backdrop && !failed[art.backdrop] ? art.backdrop : null;
  const logo = isActive && art?.logo && !failed[art.logo] ? art.logo : null;
  const isDarkLogo = useIsDarkLogo(logo);
  const entry = useHistoryEntry(item);
  const progress = entry && !entry.finished && entry.position > 0 ? progressRatio(entry) : 0;
  const width = Math.round(isActive ? (height * 16) / 9 : (height * 2) / 3);
  const fail = (url: string) => setFailed(f => ({...f, [url]: true}));

  return (
    <ClickableCard
      data-card=""
      data-tv-card=""
      label={item.title}
      padding={0}
      width={width}
      onClick={() => onOpen(item)}
      data-media-url={item.url}
      onFocus={() => onFocusItem(item)}>
      <div className={styles.frame} style={{height}}>
        {backdrop ? (
          <img key={backdrop} className={styles.image} src={backdrop} alt="" decoding="async" onError={() => fail(backdrop)} />
        ) : poster ? (
          <img
            className={`${styles.image} ${isActive ? styles.posterWide : ''}`}
            src={poster}
            alt=""
            loading="lazy"
            decoding="async"
            onError={() => fail(poster)}
          />
        ) : (
          <CardFallback title={item.title} isFilling />
        )}
        {(isActive || !poster) && <div className={styles.shade} />}
        {isActive &&
          (logo ? (
            <img
              className={`${styles.logo} ${isDarkLogo ? styles.logoLight : ''}`}
              src={logo}
              alt={item.title}
              decoding="async"
              onError={() => fail(logo)}
            />
          ) : (
            <span className={styles.title}>{item.title}</span>
          ))}
        {!isActive && !poster && <span className={styles.title}>{item.title}</span>}
        {isActive && caption && <span className={styles.badge}>{caption}</span>}
        {isBusy && (
          <div className={styles.busy}>
            <Spinner size="md" label="Kaynaklar hazırlanıyor…" />
          </div>
        )}
        {progress > 0 && (
          <div className={styles.progress}>
            <div className={styles.progressFill} style={{width: `${Math.round(progress * 100)}%`}} />
          </div>
        )}
      </div>
    </ClickableCard>
  );
});

/** Odaktaki kartın altında: "Dizi • 2019 • IMDb 8.4 • Dram, Suç" ve iki satır açıklama. */
export function TvRowInfo({item, caption}: {item: MediaItem; caption?: string}) {
  useMetaVersion();
  const genres = useMetaGenres(item);
  const description = item.description ?? metaOf(item)?.description ?? null;
  const line = [
    item.mediaType === 'series' ? 'Dizi' : 'Film',
    item.year,
    item.rating ? `IMDb ${item.rating}` : null,
    genres || null,
  ]
    .filter(Boolean)
    .join(' • ');
  return (
    <VStack gap={1} className={styles.info}>
      <Text type="large" weight="semibold" maxLines={1}>
        {caption ?? line}
      </Text>
      {description && (
        <Text type="large" color="secondary" maxLines={2}>
          {description}
        </Text>
      )}
    </VStack>
  );
}
