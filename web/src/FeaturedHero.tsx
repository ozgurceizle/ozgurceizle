import {useState} from 'react';
import {HStack, StackItem, VStack} from '@astryxdesign/core/Stack';
import {Heading, Text} from '@astryxdesign/core/Text';
import {Token} from '@astryxdesign/core/Token';
import {Button} from '@astryxdesign/core/Button';
import {Icon} from '@astryxdesign/core/Icon';
import {Spinner} from '@astryxdesign/core/Spinner';
import {useToast} from '@astryxdesign/core/Toast';
import {useMediaQuery} from '@astryxdesign/core/hooks';
import {BookmarkSimple, Check, Heart, Info, ListBullets, Play, Star} from '@phosphor-icons/react';

import type {MediaItem} from './api';
import {providerSummary} from './api';
import {continueEpisode, progressRatio, useHistoryEntry} from './history';
import {FAVORITES_ID, WATCH_LATER_ID, toggleInList, useListIdsFor} from './lists';
import {useArtwork, useIsDarkLogo} from './artwork';
import styles from './hero.module.css';

/**
 * Büyük vitrin: içeriğin TMDB arka plan görseli kenardan kenara yayılır,
 * üstünde logosu (yoksa adı), etiketler, açıklama ve Oynat, İzlemek
 * istediklerim, Favori düğmeleri. Görsel bulunamazsa afiş bulanık zemin olur.
 *
 * TV'de düğmeler gösterilmez: odaklanan kart vitrini günceller, OK oynatır.
 */
export function FeaturedHero({
  item,
  isBusy,
  onOpen,
  onInfo,
  variant = 'desktop',
}: {
  item: MediaItem;
  isBusy: boolean;
  onOpen?: (item: MediaItem) => void;
  /** "Daha fazla bilgi": içerik sayfasını açar. */
  onInfo?: (item: MediaItem) => void;
  variant?: 'desktop' | 'tv';
}) {
  const showToast = useToast();
  const isCompact = useMediaQuery('(max-width: 720px)', false) && variant !== 'tv';
  const art = useArtwork(item, true, 'hero');
  const [failed, setFailed] = useState<{backdrop?: string | null; logo?: string | null}>({});
  const backdrop = art?.backdrop && failed.backdrop !== art.backdrop ? art.backdrop : null;
  const logo = art?.logo && failed.logo !== art.logo ? art.logo : null;
  const isDarkLogo = useIsDarkLogo(logo);
  const listIds = useListIdsFor(item);
  const history = useHistoryEntry(item);
  const isSeries = item.mediaType === 'series';
  const inWatchlist = listIds.has(WATCH_LATER_ID);
  const inFavorites = listIds.has(FAVORITES_ID);

  const progress = history && !history.finished && history.position > 0 ? progressRatio(history) : 0;
  const resumeEpisode = isSeries ? continueEpisode(history) : null;
  const playLabel = progress > 0 || resumeEpisode
    ? resumeEpisode
      ? `Devam et: ${resumeEpisode.episode.season}. Sezon ${resumeEpisode.episode.episode}. Bölüm`
      : 'İzlemeye devam et'
    : isSeries
      ? 'Bölümler'
      : 'Oynat';

  const toggle = (listId: string, name: string, isIn: boolean) => {
    toggleInList(listId, item);
    showToast({body: isIn ? `${item.title}, “${name}” listesinden çıkarıldı` : `${item.title} → “${name}”`, uniqueID: 'hero-list'});
  };

  return (
    <div className={`${styles.hero} ${variant === 'tv' ? styles.tv : ''} ${backdrop ? styles.hasBackdrop : ''}`}>
      {backdrop ? (
        <img
          key={backdrop}
          className={styles.backdropImage}
          src={backdrop}
          alt=""
          decoding="async"
          onError={() => setFailed(f => ({...f, backdrop}))}
        />
      ) : (
        item.poster && <div className={styles.backdrop} style={{backgroundImage: `url("${item.poster}")`}} />
      )}
      <div className={styles.shade} />
      {isCompact ? (
        <VStack gap={3} padding={4} className={styles.mobileBody}>
          {item.poster && !backdrop && (
            <div className={styles.posterMobile}>
              <img src={item.poster} alt={item.title} />
            </div>
          )}
          <VStack gap={2.5}>
            {logo ? (
              <img
                key={logo}
                className={`${styles.logo} ${isDarkLogo ? styles.logoLight : ''}`}
                src={logo}
                alt={item.title}
                decoding="async"
                onError={() => setFailed(f => ({...f, logo}))}
              />
            ) : (
              <Heading level={1} type="heading-1" maxLines={2}>
                {item.title}
              </Heading>
            )}
            <HStack gap={1.5} wrap="wrap" vAlign="center">
              <Token label={isSeries ? 'Dizi' : 'Film'} color={isSeries ? 'purple' : 'blue'} size="sm" />
              {item.year && <Token label={item.year} size="sm" />}
              {item.rating && <Token label={`IMDb ${item.rating}`} color="yellow" size="sm" icon={<Icon icon={Star} />} />}
              <Token label={providerSummary(item)} size="sm" />
            </HStack>
            {item.description && (
              <div className={styles.description}>
                <Text type="body" color="secondary" maxLines={2}>
                  {item.description}
                </Text>
              </div>
            )}
            {isBusy ? (
              <HStack gap={2} vAlign="center">
                <Spinner size="sm" />
                <Text type="body" color="secondary">
                  Kaynaklar hazırlanıyor…
                </Text>
              </HStack>
            ) : (
              <VStack gap={2}>
                <Button
                  label={playLabel}
                  variant="primary"
                  size="md"
                  width="100%"
                  icon={<Icon icon={isSeries && !resumeEpisode ? ListBullets : Play} />}
                  onClick={() => onOpen?.(item)}
                />
                <HStack gap={2} vAlign="center">
                  {onInfo && (
                    <StackItem size="fill">
                      <Button
                        label="Bilgi"
                        variant="secondary"
                        size="md"
                        width="100%"
                        icon={<Icon icon={Info} />}
                        onClick={() => onInfo(item)}
                      />
                    </StackItem>
                  )}
                  <StackItem size="fill">
                    <Button
                      label={inWatchlist ? 'Listende' : 'Listem'}
                      variant="secondary"
                      size="md"
                      width="100%"
                      icon={<Icon icon={inWatchlist ? Check : BookmarkSimple} />}
                      onClick={() => toggle(WATCH_LATER_ID, 'İzlemek istediklerim', inWatchlist)}
                    />
                  </StackItem>
                  <Button
                    label={inFavorites ? 'Favorilerden çıkar' : 'Favorilere ekle'}
                    variant={inFavorites ? 'primary' : 'secondary'}
                    size="md"
                    isIconOnly
                    icon={<Heart weight={inFavorites ? 'fill' : 'regular'} />}
                    onClick={() => toggle(FAVORITES_ID, 'Favorilerim', inFavorites)}
                  />
                </HStack>
              </VStack>
            )}
          </VStack>
        </VStack>
      ) : (
        <HStack gap={variant === 'tv' ? 6 : 8} vAlign={backdrop ? 'end' : 'center'} padding={variant === 'tv' ? 4 : 8}>
          {item.poster && !backdrop && (
            <div className={styles.poster}>
              <img src={item.poster} alt={item.title} />
            </div>
          )}
          <StackItem size="fill">
            <VStack gap={variant === 'tv' ? 2 : 4}>
              {logo ? (
                <img
                  key={logo}
                  className={`${styles.logo} ${isDarkLogo ? styles.logoLight : ''}`}
                  src={logo}
                  alt={item.title}
                  decoding="async"
                  onError={() => setFailed(f => ({...f, logo}))}
                />
              ) : (
                <Heading level={1} type={variant === 'tv' ? 'display-3' : 'display-1'} maxLines={variant === 'tv' ? 1 : 2}>
                  {item.title}
                </Heading>
              )}
              <HStack gap={2} wrap="wrap" vAlign="center">
                <Token label={isSeries ? 'Dizi' : 'Film'} color={isSeries ? 'purple' : 'blue'} />
                {item.year && <Token label={item.year} />}
                {item.rating && <Token label={`IMDb ${item.rating}`} color="yellow" icon={<Icon icon={Star} />} />}
                <Token label={providerSummary(item)} />
              </HStack>
              {item.description && (
                <div className={styles.description}>
                  <Text type="large" color="secondary" maxLines={variant === 'tv' ? 2 : 3}>
                    {item.description}
                  </Text>
                </div>
              )}
              {isBusy ? (
                <HStack gap={2} vAlign="center">
                  <Spinner size="md" />
                  <Text type="large" color="secondary">
                    Kaynaklar hazırlanıyor…
                  </Text>
                </HStack>
              ) : variant === 'tv' ? (
                <HStack gap={2} vAlign="center">
                  <Icon icon={Play} color="secondary" />
                  <Text type="large" color="secondary" maxLines={1}>
                    {resumeEpisode
                      ? `OK: ${resumeEpisode.episode.season}. Sezon ${resumeEpisode.episode.episode}. Bölüm • Basılı tut: bölümler`
                      : progress > 0
                        ? `OK: kaldığın yerden devam (%${Math.round(progress * 100)}) • Basılı tut: kaynaklar`
                        : isSeries
                          ? 'OK: ilk bölümü oynat • Basılı tut: bölümler'
                          : 'OK: oynat • Basılı tut: kaynaklar'}
                  </Text>
                </HStack>
              ) : (
                <HStack gap={3} wrap="wrap" vAlign="center">
                  <Button
                    label={playLabel}
                    variant="primary"
                    size="lg"
                    icon={<Icon icon={isSeries && !resumeEpisode ? ListBullets : Play} />}
                    onClick={() => onOpen?.(item)}
                  />
                  {onInfo && (
                    <Button
                      label="Daha fazla bilgi"
                      variant="secondary"
                      size="lg"
                      icon={<Icon icon={Info} />}
                      onClick={() => onInfo(item)}
                    />
                  )}
                  <Button
                    label={inWatchlist ? 'Listende' : 'İzlemek istiyorum'}
                    variant="secondary"
                    size="lg"
                    icon={<Icon icon={inWatchlist ? Check : BookmarkSimple} />}
                    onClick={() => toggle(WATCH_LATER_ID, 'İzlemek istediklerim', inWatchlist)}
                  />
                  <Button
                    label={inFavorites ? 'Favorilerden çıkar' : 'Favorilere ekle'}
                    variant={inFavorites ? 'primary' : 'ghost'}
                    size="lg"
                    isIconOnly
                    icon={<Heart weight={inFavorites ? 'fill' : 'regular'} />}
                    onClick={() => toggle(FAVORITES_ID, 'Favorilerim', inFavorites)}
                  />
                </HStack>
              )}
            </VStack>
          </StackItem>
        </HStack>
      )}
    </div>
  );
}
