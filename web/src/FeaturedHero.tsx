import {isLight} from './hafif';
import {useEffect, useRef, useState} from 'react';
import type {KeyboardEvent} from 'react';
import {HStack, StackItem, VStack} from '@astryxdesign/core/Stack';
import {Heading, Text} from '@astryxdesign/core/Text';
import {Button} from '@astryxdesign/core/Button';
import {Icon} from '@astryxdesign/core/Icon';
import {Spinner} from '@astryxdesign/core/Spinner';
import {useToast} from '@astryxdesign/core/Toast';
import {useMediaQuery} from '@astryxdesign/core/hooks';
import {BookmarkSimple, Check, Heart, Info, ListBullets, Play} from '@phosphor-icons/react';

import type {MediaItem} from './api';
import {providerSummary} from './api';
import {continueEpisode, progressRatio, useHistoryEntry} from './history';
import {FAVORITES_ID, WATCH_LATER_ID, toggleInList, useListIdsFor} from './lists';
import {useArtwork, useIsDarkLogo} from './artwork';
import {useSettings} from './settings';
import {useMetaGenres} from './meta';
import styles from './hero.module.css';

/**
 * Büyük vitrin: içeriğin TMDB arka plan görseli kenardan kenara yayılır,
 * üstünde logosu (yoksa adı), etiketler, açıklama ve Oynat, İzlemek
 * istediklerim, Favori düğmeleri. Görsel bulunamazsa afiş bulanık zemin olur.
 *
 * TV'de düğmeler gösterilmez: odaklanan kart vitrini günceller, OK oynatır.
 */
/** Vitrindeki tek satırlık künye: "Dizi • 2025 • IMDb 8.1"; Gelişmiş modda kaynak da ("• Vega +2"). */
function heroMeta(item: MediaItem, withSource: boolean): string {
  return [
    item.mediaType === 'series' ? 'Dizi' : 'Film',
    item.year,
    item.rating ? `IMDb ${item.rating}` : null,
    withSource ? providerSummary(item) : null,
  ]
    .filter(Boolean)
    .join(' • ');
}

/** Vitrin bu aralıkla kendiliğinden sıradakine geçer; kullanıcı seçim yapınca durur. */
const ADVANCE_MS = 10_000;

export function FeaturedHero({choices, busyUrl, onOpen, onInfo}: {
  choices: MediaItem[];
  busyUrl: string | null;
  onOpen: (item: MediaItem) => void;
  onInfo: (item: MediaItem) => void;
}) {
  const [chosen, setChosen] = useState('');
  /** Kullanıcı bir başlık seçti: vitrin artık kendiliğinden değişmez. */
  const [isPinned, setIsPinned] = useState(false);
  const [isHeld, setIsHeld] = useState(false);
  const isStill = useMediaQuery('(prefers-reduced-motion: reduce)', false) || isLight();
  const isAutomatic = !isPinned && !isStill && choices.length > 1;
  const choose = (url: string) => {
    setIsPinned(true);
    setChosen(url);
  };
  const index = Math.max(0, choices.findIndex(item => item.url === chosen));
  const item = choices[index];
  const start = useRef<{x: number; y: number} | null>(null);
  const next = choices[(index + 1) % Math.max(1, choices.length)];
  useEffect(() => {
    if (!isAutomatic || isHeld || !next) return undefined;
    const timer = window.setInterval(() => {
      // Üstte bir pencere açıkken, sayfa kaymışken ya da sekme arkadayken yerinde kalır.
      const main = document.getElementById('astryx-app-shell-main');
      if (document.hidden || document.querySelector('dialog[open]') || (main?.scrollTop ?? 0) > 200) return;
      setChosen(next.url);
    }, ADVANCE_MS);
    return () => window.clearInterval(timer);
  }, [isAutomatic, isHeld, next]);
  if (!item) return null;
  return (
    <section className={styles.showcase} aria-label="Öne çıkanlar"
      onMouseEnter={() => setIsHeld(true)}
      onMouseLeave={() => setIsHeld(false)}
      onFocus={() => setIsHeld(true)}
      onBlur={() => setIsHeld(false)}
      onTouchStart={event => {
        const point = event.touches[0];
        start.current = event.touches.length === 1 ? {x: point.clientX, y: point.clientY} : null;
      }}
      onTouchCancel={() => { start.current = null; }}
      onTouchEnd={event => {
        const origin = start.current;
        start.current = null;
        if (!origin || !event.changedTouches.length) return;
        const dx = event.changedTouches[0].clientX - origin.x;
        const dy = event.changedTouches[0].clientY - origin.y;
        if (Math.abs(dx) > Math.max(46, Math.abs(dy) * 1.6)) {
          choose(choices[(index + (dx < 0 ? 1 : -1) + choices.length) % choices.length].url);
        }
      }}>
      <HeroSlide key={item.url} item={item} isBusy={busyUrl === item.url} onOpen={onOpen} onInfo={onInfo} />
      {choices.length > 1 && (
        <nav className={styles.choices} aria-label="Vitrin seçimi" onKeyDown={(event: KeyboardEvent<HTMLElement>) => {
          // Sol/sağ ok, Home/End: vitrindeki başlıklar arasında klavyeyle gezinme.
          const last = choices.length - 1;
          const next = event.key === 'ArrowRight' ? (index === last ? 0 : index + 1)
            : event.key === 'ArrowLeft' ? (index === 0 ? last : index - 1)
              : event.key === 'Home' ? 0
                : event.key === 'End' ? last
                  : -1;
          if (next < 0) return;
          event.preventDefault();
          choose(choices[next].url);
          event.currentTarget.querySelectorAll<HTMLButtonElement>('button')[next]?.focus();
        }}>
          {choices.map((choice, i) => (
            // Gezgin odak: Tab ile yalnız seçili çizgiye gelinir, oklar aralarında gezdirir.
            <button key={choice.url} type="button" className={styles.choice} aria-pressed={index === i}
              aria-label={choice.title} title={choice.title} tabIndex={index === i ? 0 : -1}
              onClick={() => choose(choice.url)} />
          ))}
        </nav>
      )}
    </section>
  );
}

function HeroSlide({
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
  // Sade modda vitrinde yalnız Oynat ve Daha fazla bilgi; liste ve favori Gelişmiş modda.
  const {advancedMode: advanced} = useSettings();
  const isCompact = useMediaQuery('(max-width: 720px)', false) && variant !== 'tv';
  const art = useArtwork(item, true, 'hero');
  const [failed, setFailed] = useState<{backdrop?: string | null; logo?: string | null}>({});
  const backdrop = art?.backdrop && failed.backdrop !== art.backdrop ? art.backdrop : null;
  const logo = art?.logo && failed.logo !== art.logo ? art.logo : null;
  const isDarkLogo = useIsDarkLogo(logo);
  const listIds = useListIdsFor(item);
  const history = useHistoryEntry(item);
  const isSeries = item.mediaType === 'series';
  const genres = useMetaGenres(item, 2);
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
    <div
      className={`${styles.hero} ${variant === 'tv' ? styles.tv : ''} ${backdrop ? styles.hasBackdrop : ''} ${
        variant === 'desktop' && !isCompact ? styles.billboard : ''
      }`}>
      {backdrop || (item.poster && failed.backdrop !== item.poster) ? (
        <img
          key={backdrop}
          data-morph="scene"
          className={styles.backdropImage}
          src={backdrop || item.poster}
          alt=""
          decoding="async"
          fetchPriority="high"
          onError={() => setFailed(f => ({...f, backdrop: backdrop || item.poster}))}
        />
      ) : (
        item.poster && <div className={styles.backdrop} style={{backgroundImage: `url("${item.poster}")`}} />
      )}
      <div className={styles.shade} />
      {isCompact ? (
        <VStack gap={3} padding={4} className={styles.mobileBody}>
          <VStack gap={3} hAlign="center">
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
              <Heading level={1} type="display-3" maxLines={2}>
                {item.title}
              </Heading>
            )}
            <Text type="supporting" weight="semibold" maxLines={1}>
              {[heroMeta(item, false), genres].filter(Boolean).join(' • ')}
            </Text>
            {isBusy ? (
              <HStack gap={2} vAlign="center">
                <Spinner size="sm" />
                <Text type="body" color="secondary">
                  Kaynaklar hazırlanıyor…
                </Text>
              </HStack>
            ) : (
              <VStack gap={2} width="100%" className={advanced || resumeEpisode || progress > 0 ? undefined : styles.mobileActions}>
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
                  {advanced && (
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
                  )}
                  {advanced && (
                  <Button
                    label={inFavorites ? 'Favorilerden çıkar' : 'Favorilere ekle'}
                    tooltip={inFavorites ? 'Favorilerden çıkar' : 'Favorilere ekle'}
                    variant={inFavorites ? 'primary' : 'secondary'}
                    size="md"
                    isIconOnly
                    icon={<Heart weight={inFavorites ? 'fill' : 'regular'} />}
                    onClick={() => toggle(FAVORITES_ID, 'Favorilerim', inFavorites)}
                  />
                  )}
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
              <Text type="body" weight="semibold" maxLines={1}>
                {[heroMeta(item, advanced), genres].filter(Boolean).join(' • ')}
              </Text>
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
                <HStack gap={3} wrap="wrap" vAlign="center" className={styles.actions}>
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
                  {advanced && (
                  <Button
                    label={inWatchlist ? 'Listende' : 'İzlemek istiyorum'}
                    variant="secondary"
                    size="lg"
                    icon={<Icon icon={inWatchlist ? Check : BookmarkSimple} />}
                    onClick={() => toggle(WATCH_LATER_ID, 'İzlemek istediklerim', inWatchlist)}
                  />
                  )}
                  {advanced && (
                  <Button
                    label={inFavorites ? 'Favorilerden çıkar' : 'Favorilere ekle'}
                    tooltip={inFavorites ? 'Favorilerden çıkar' : 'Favorilere ekle'}
                    variant={inFavorites ? 'primary' : 'ghost'}
                    size="lg"
                    isIconOnly
                    icon={<Heart weight={inFavorites ? 'fill' : 'regular'} />}
                    onClick={() => toggle(FAVORITES_ID, 'Favorilerim', inFavorites)}
                  />
                  )}
                </HStack>
              )}
            </VStack>
          </StackItem>
        </HStack>
      )}
    </div>
  );
}
