import {useTrailer} from './useTrailer';
import {useMorph} from './useMorph';
import {useEffect, useMemo, useState} from 'react';
import type {ReactNode} from 'react';
import {Dialog, DialogHeader} from '@astryxdesign/core/Dialog';
import {Layout, LayoutContent, LayoutFooter} from '@astryxdesign/core/Layout';
import {TextInput} from '@astryxdesign/core/TextInput';
import {HStack, StackItem, VStack} from '@astryxdesign/core/Stack';
import {Grid} from '@astryxdesign/core/Grid';
import {Rail as ContentRail} from './Rail';
import {Heading, Text} from '@astryxdesign/core/Text';
import {Token} from '@astryxdesign/core/Token';
import {Button} from '@astryxdesign/core/Button';
import {IconButton} from '@astryxdesign/core/IconButton';
import {Icon} from '@astryxdesign/core/Icon';
import {Selector} from '@astryxdesign/core/Selector';
import {List, ListItem} from '@astryxdesign/core/List';
import {Spinner} from '@astryxdesign/core/Spinner';
import {Skeleton} from '@astryxdesign/core/Skeleton';
import {Center} from '@astryxdesign/core/Center';
import {ProgressBar} from '@astryxdesign/core/ProgressBar';
import {EmptyState} from '@astryxdesign/core/EmptyState';
import {Link} from '@astryxdesign/core/Link';
import {useToast} from '@astryxdesign/core/Toast';
import {useMediaQuery} from '@astryxdesign/core/hooks';
import {
  ArrowLeft,
  CalendarBlank,
  CheckCircle,
  Clock,
  Heart,
  ListBullets,
  MagnifyingGlass,
  Play,
  PlayCircle,
  SpeakerHigh,
  SpeakerSlash,
  Stack as StackIcon,
  Star,
  Television,
  UsersThree,
  X,
  YoutubeLogo,
} from '@phosphor-icons/react';

import {api, episodeTitle, errorText, providerSummary} from './api';
import {useSettings} from './settings';
import {isTvForced} from './tv';
import type {EpisodeItem, MediaItem} from './api';
import {useT} from './i18n';
import {currentTmdbId, isManualMatch, isUpcomingItem, searchTmdbCandidates, setTmdbMatch, tmdbImage, useArtwork, useIsDarkLogo} from './artwork';
import type {TmdbCandidate, TmdbRef} from './artwork';
import {continueEpisode, episodeKey, markWatched, progressRatio, remainingLabel, useHistoryEntry} from './history';
import {TasteButtons, WatchedMenu} from './WatchedMenu';
import {AddToListButton} from './ListMenu';
import {FAVORITES_ID, toggleInList, useListIdsFor} from './lists';
import {markSeen} from './follow';
import {
  formatDate,
  formatRuntime,
  isFuture,
  useTmdbCollection,
  useTmdbDetails,
  useTmdbDetailsByRef,
  useTmdbSeason,
} from './tmdbData';
import type {TmdbDetails, TmdbEpisode, Video} from './tmdbData';
import {GENRES} from './meta';
import {isAgeBlocked, rememberCertification} from './parental';
import {PersonCard, TmdbTitleCard, matchCatalog} from './TmdbCards';
import type {TmdbTitle} from './TmdbCards';
import styles from './detail.module.css';
import {findPlayable} from './library';
import {prefetchEpisode, prefetchMovie} from './streamPrefetch';
import {youtubeVideoOf} from './youtube';
import {openWatchTogether} from './watchTogether';

export interface DetailPageProps {
  /** Uygulamadaki içerik; oyuncu sayfasından gelen ve kataloğda olmayan yapımda null. */
  item: MediaItem | null;
  /** Kataloğda olmayan yapım için TMDB kimliği ve adı. */
  tmdbRef?: TmdbRef | null;
  /** Kaynaklarda henüz aranmamış yapım: sayfa açılınca aranır. */
  wanted?: TmdbTitle | null;
  onFound?: (item: MediaItem) => void;
  catalog: MediaItem[];
  busyUrl: string | null;
  loadingEpisodeUrl: string | null;
  canGoBack: boolean;
  onBack: () => void;
  onClose: () => void;
  /** `url`: sorulan öğenin adresi; bölümler başka siteden geldiyse `item.url` ondan farklıdır. */
  onResolved: (item: MediaItem, url: string) => void;
  onPlayMovie: (item: MediaItem) => Promise<void>;
  onPlayEpisode: (series: MediaItem, episode: EpisodeItem) => Promise<boolean>;
  /** Ayardan bağımsız olarak film/dizi için kaynak seçici penceresini açar. */
  onPickMovieSource?: (item: MediaItem) => Promise<void>;
  onPickEpisodeSource?: (series: MediaItem, episode: EpisodeItem) => Promise<boolean>;
  onOpenPerson: (id: number) => void;
  onOpenTitle: (title: TmdbTitle) => void;
  onSearch: (query: string) => void;
  /** Tür etiketine basılınca o türdeki içerikler (uygulamanın tür adıyla). */
  onOpenGenre?: (genre: string) => void;
  /** Sayfanın yığındaki kimliği. */
  pageKey?: number;
  /** Üstünde başka bir sayfa açık: fragman susar, sayfa yerini korur. */
  isCovered?: boolean;
  /** TV: sayfa açılınca odak "Oynat / Devam et" düğmesine gelir. */
  hasPlayFocus?: boolean;
}

/** TMDB'nin Türkçe tür adı → uygulamadaki tür filtresi (sitelerden gelen adlar). */
const GENRE_ALIASES: Record<string, string> = {
  'Bilim-Kurgu': 'Bilim Kurgu',
  'Bilim Kurgu & Fantazi': 'Bilim Kurgu',
  'Aksiyon & Macera': 'Aksiyon',
  'Savaş & Politik': 'Savaş',
  'Vahşi Batı': 'Western',
  Çocuklar: 'Aile',
  Suç: 'Suç',
};

function catalogGenre(tmdbName: string): string | null {
  const name = GENRE_ALIASES[tmdbName] ?? tmdbName;
  return GENRES.includes(name) ? name : null;
}

/**
 * İçerik sayfası (bilgisayarda pop-up, telefonda ve TV'de tam ekran): TMDB arka planı ve logosu, türler, süre, yaş
 * sınırı, puan, açıklama, oyuncular, fragman, benzer içerikler. Dizilerde
 * sezon seçici ve bölüm görselleri/açıklamalarıyla bölüm listesi; bölümler
 * sağlayıcının bölüm listesiyle sezon/bölüm numarasından eşleşir.
 */
/** Sayfada bu kadar kalınca kaynaklar önceden çözülür. */
const PREFETCH_AFTER_MS = 1500;

export function DetailPage(props: DetailPageProps) {
  const {item, tmdbRef, wanted, onClose} = props;
  const fromItem = useTmdbDetails(tmdbRef ? null : item);
  const fromRef = useTmdbDetailsByRef(tmdbRef ?? null);
  const details = tmdbRef ? fromRef : fromItem;
  const tmdb = details.status === 'ready' ? details.data : null;
  const title = item?.title ?? tmdb?.title ?? wanted?.title ?? '';

  const morph = useMorph({
    pageKey: props.pageKey,
    mediaUrl: item?.url ?? (tmdbRef ? `tmdb:${tmdbRef.type}/${tmdbRef.id}` : undefined),
    hero: `.${styles.hero}`,
    scroller: `.${styles.page}`,
    onPull: () => (props.canGoBack ? morph.close(props.onBack) : close()),
    isPullWhole: !props.canGoBack,
  });
  const close = () => morph.close(onClose, true);

  return (
    <Dialog
      ref={morph.ref}
      isOpen
      variant="fullscreen"
      padding={0}
      aria-label={title}
      onOpenChange={open => !open && close()}>
      <DetailBody {...props} onClose={close} onBack={() => morph.close(props.onBack)} isSettled={morph.isSettled} tmdb={tmdb} isTmdbLoading={details.status === 'loading'} title={title} />
    </Dialog>
  );
}

function DetailBody({
  item,
  wanted,
  onFound,
  tmdb,
  isTmdbLoading,
  title,
  catalog,
  busyUrl,
  loadingEpisodeUrl,
  canGoBack,
  onBack,
  onClose,
  onResolved,
  onPlayMovie,
  onPlayEpisode,
  onPickMovieSource,
  onPickEpisodeSource,
  onOpenPerson,
  onOpenTitle,
  onSearch,
  onOpenGenre,
  hasPlayFocus = false,
  isCovered = false,
  isSettled,
}: DetailPageProps & {isSettled: boolean; tmdb: TmdbDetails | null; isTmdbLoading: boolean; title: string}) {
  const showToast = useToast();
  // Sade modda yalnız izlemek için gerekenler; eşleşme düzeltme, birlikte izle, izleme durumu ve favori Gelişmiş modda.
  const {advancedMode: advanced} = useSettings();
  const t = useT();
  const isSeries = item ? item.mediaType === 'series' : tmdb?.ref.type === 'tv';
  const art = useArtwork(item, true, 'hero');
  const [failedImages, setFailedImages] = useState<string[]>([]);
  const backdropCandidate = art?.backdrop ?? tmdbImage(tmdb?.backdropPath, 'w1280');
  const backdrop = backdropCandidate && !failedImages.includes(backdropCandidate) ? backdropCandidate : null;
  const logo = art?.logo && !failedImages.includes(art.logo) ? art.logo : null;
  const fail = (url: string | null) => url && setFailedImages(list => (list.includes(url) ? list : [...list, url]));
  const isDarkLogo = useIsDarkLogo(logo);
  const [trailer, setTrailer] = useState<Video | null>(null);
  const heroTrailer = isTvForced || !isSettled || isCovered ? undefined : tmdb?.videos[0];
  const {frame: trailerFrame, src, muted: isTrailerMuted, isPlaying: isTrailerPlaying, sound} = useTrailer(heroTrailer?.key);
  const muteHeroTrailer = () => sound(false);
  const isNarrow = useMediaQuery('(max-width: 720px)', false);
  const pagePadding = isNarrow ? 4 : 8;
  const [isMatchOpen, setIsMatchOpen] = useState(false);
  // Tam listeden açılan yapım: sayfa bilgileriyle açıkken kaynaklarda aranır, bulununca oynatma düğmeleri gelir.
  const [search, setSearch] = useState<{round: number; state: 'searching' | 'missing' | 'failed'}>({round: 0, state: 'searching'});
  useEffect(() => {
    if (!wanted || item) return undefined;
    let isCurrent = true;
    findPlayable(wanted, catalog).then(
      hit => {
        if (!isCurrent) return;
        if (hit) onFound?.(hit);
        else setSearch(old => ({...old, state: 'missing'}));
      },
      () => isCurrent && setSearch(old => ({...old, state: 'failed'})),
    );
    return () => { isCurrent = false; };
    // Katalog her yenilendiğinde arama baştan başlamasın.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wanted?.type, wanted?.id, item === null, search.round]);
  // Yaş işareti bir kez öğrenilince çocuk profillerinde süzmek için saklanır.
  useEffect(() => {
    if (item && tmdb) rememberCertification(item, tmdb.certification);
  }, [item, tmdb]);
  const collectionState = useTmdbCollection(tmdb?.collection?.id ?? null);
  const collection = collectionState.status === 'ready' ? collectionState.data : null;

  // Dizinin bölüm listesi sağlayıcıdan (bir kez).
  const [isLoadingEpisodes, setIsLoadingEpisodes] = useState(!!item && isSeries && item.episodes.length === 0);
  useEffect(() => {
    if (!item || item.mediaType !== 'series' || item.episodes.length > 0) return;
    let cancelled = false;
    setIsLoadingEpisodes(true);
    api
      .details(item)
      .then(resolved => {
        if (cancelled) return;
        onResolved(
          resolved
            ? {
                ...resolved,
                poster: resolved.poster || item.poster,
                alternateMatches: resolved.alternateMatches.length ? resolved.alternateMatches : item.alternateMatches,
              }
            : {...item, episodes: []},
          item.url,
        );
      })
      .catch(err => !cancelled && showToast({body: `Bölümler alınamadı: ${errorText(err)}`, type: 'error'}))
      .finally(() => !cancelled && setIsLoadingEpisodes(false));
    return () => {
      cancelled = true;
    };
  }, [item?.url]);

  const episodes = useMemo(
    () => [...(item?.episodes ?? [])].sort((a, b) => a.season - b.season || a.episode - b.episode),
    [item?.episodes],
  );
  useEffect(() => {
    if (item && episodes.length > 0) markSeen(item, episodes);
  }, [item, episodes]);

  const history = useHistoryEntry(item);
  const resume = useMemo(() => {
    const target = continueEpisode(history);
    if (!target) return null;
    const episode = episodes.find(e => episodeKey(e) === episodeKey(target.episode));
    return episode ? {episode, progress: target.progress} : null;
  }, [history, episodes]);
  const movieProgress = !isSeries && history && !history.finished && history.position > 0 ? progressRatio(history) : 0;

  const listIds = useListIdsFor(item);
  const inFavorites = listIds.has(FAVORITES_ID);
  const [pendingUrl, setPendingUrl] = useState<string | null>(null);
  const targetEpisode = isSeries ? (resume?.episode ?? episodes[0] ?? null) : null;
  const isUpcoming = !isSeries && isFuture(tmdb?.releaseDate);

  // Anında başlama: sayfada kısa bir süre kalınca film, dizide ise kalınan/ilk bölüm
  // arka planda çözülür; hızlı gezinmede boşuna istek atılmaz (`streamPrefetch` düşük bellekli TV'yi atlar).
  const targetEpisodeUrl = targetEpisode?.url ?? null;
  useEffect(() => {
    if (!item || isUpcoming || isUpcomingItem(item) || isAgeBlocked(item) || youtubeVideoOf(item)) return undefined;
    if (isSeries && !targetEpisode) return undefined;
    const episode = targetEpisode;
    const timer = window.setTimeout(() => {
      if (!isSeries) prefetchMovie(item);
      else if (episode) prefetchEpisode(item, episode);
    }, PREFETCH_AFTER_MS);
    return () => window.clearTimeout(timer);
    // targetEpisode nesnesi her çizimde yenilenebilir; adresi yeterli.
  }, [item, isSeries, isUpcoming, targetEpisodeUrl]);

  const playEpisode = async (ep: EpisodeItem) => {
    if (!item || pendingUrl === ep.url || loadingEpisodeUrl === ep.url) return;
    muteHeroTrailer();
    setPendingUrl(ep.url);
    try {
      await onPlayEpisode(item, ep);
    } finally {
      // Oynatma hata verse de düğme sonsuza dek "yükleniyor"da kalmasın.
      setPendingUrl(prev => (prev === ep.url ? null : prev));
    }
  };
  const play = async () => {
    if (!item || isUpcoming) return;
    if (isSeries && targetEpisode) {
      return playEpisode(targetEpisode);
    }
    if (pendingUrl === item.url || busyUrl === item.url) return;
    muteHeroTrailer();
    setPendingUrl(item.url);
    try {
      await onPlayMovie(item);
    } finally {
      setPendingUrl(prev => (prev === item.url ? null : prev));
    }
  };
  const canPickSource = Boolean(
    item && !isUpcoming && (isSeries ? (targetEpisode ? onPickEpisodeSource : onPickMovieSource) : onPickMovieSource),
  );
  const pickSource = async () => {
    if (!item || isUpcoming) return;
    muteHeroTrailer();
    if (isSeries && targetEpisode && onPickEpisodeSource) {
      await onPickEpisodeSource(item, targetEpisode);
      return;
    }
    if (onPickMovieSource) {
      await onPickMovieSource(item);
    }
  };

  const playLabel = !item
    ? ''
    : isSeries
      ? resume
        ? `Devam et: ${resume.episode.season}. Sezon ${resume.episode.episode}. Bölüm`
        : episodes[0]
          ? `${episodes[0].season}. Sezon ${episodes[0].episode}. Bölüm oynat`
          : t('detail.play')
      : movieProgress > 0
        ? `İzlemeye devam et (%${Math.round(movieProgress * 100)})`
        : t('detail.play');
  // Bölümler beklenirken kullanıcı yön tuşuna bastıysa odağı geri alma.
  useEffect(() => {
    if (!hasPlayFocus) return;
    const target = document.querySelector<HTMLElement>(`.${styles.actions} button`);
    if (!target) return;
    const focus = () => {
      if (target.matches(':disabled, [aria-disabled="true"]')) return;
      target.focus({preventScroll: true, focusVisible: true} as FocusOptions);
      observer.disconnect();
    };
    const observer = new MutationObserver(focus);
    observer.observe(target, {attributeFilter: ['disabled', 'aria-disabled']});
    const frame = requestAnimationFrame(focus);
    const cancel = () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
    window.addEventListener('keydown', cancel, {once: true, capture: true});
    return () => {
      cancel();
      window.removeEventListener('keydown', cancel, true);
    };
  }, [hasPlayFocus]);
  const isPlayBusy =
    (pendingUrl !== null && (pendingUrl === item?.url || pendingUrl === targetEpisode?.url)) ||
    (item !== null && busyUrl === item.url) ||
    (targetEpisode !== null && loadingEpisodeUrl === targetEpisode.url);

  const year = item?.year ?? tmdb?.releaseDate?.slice(0, 4) ?? null;
  const rating = item?.rating ? `IMDb ${item.rating}` : tmdb && tmdb.voteCount > 20 ? `TMDB ${tmdb.rating.toFixed(1)}` : null;
  const lengthLabel = isSeries
    ? tmdb?.numberOfSeasons
      ? `${tmdb.numberOfSeasons} sezon`
      : null
    : formatRuntime(tmdb?.runtime);
  const overview = tmdb?.overview || item?.description || '';
  // Dizide yaratıcılar (bölüm yönetmenleri çok), filmde yönetmenler.
  const people = isSeries && tmdb?.creators.length ? tmdb.creators : tmdb?.directors ?? [];
  const related = useMemo(() => (tmdb?.recommendations ?? []).map(r => ({...r, match: matchCatalog(catalog, r)}))
    .sort((a, b) => Number(!!b.match) - Number(!!a.match)), [tmdb, catalog]);

  return (
    <VStack gap={0} className={styles.page}>
      {/* ── Vitrin ── */}
      <div className={styles.hero}>
        {backdrop ? (
          <img key={backdrop} data-morph="" className={styles.heroImage} src={backdrop} alt=""
            onLoad={event => { if (isSettled) event.currentTarget.animate({opacity: [0, 1]}, 400); }}
            onError={() => fail(backdrop)} />
        ) : (
          item?.poster && <div className={styles.heroBlur} style={{backgroundImage: `url("${item.poster}")`}} />
        )}
        {/* Fragman oynamaya başlayınca görselin üstünde belirir. */}
        {heroTrailer && (
          <section className={styles.trailerViewport} data-playing={isTrailerPlaying || undefined} aria-hidden="true">
            <iframe
              ref={trailerFrame}
              className={styles.heroTrailer}
              key={heroTrailer.key}
              src={src}
              title={heroTrailer.name}
              tabIndex={-1}
              allow="autoplay; encrypted-media"
              referrerPolicy="strict-origin-when-cross-origin"
            />
          </section>
        )}
        <div className={styles.heroShade} />
        <div className={styles.topBar}>
          {canGoBack ? (
            <IconButton
              label={t('action.back')}
              tooltip={t('action.back')}
              aria-label={t('action.back')}
              variant="secondary"
              icon={<Icon icon={ArrowLeft} />}
              onClick={onBack}
            />
          ) : (
            <span />
          )}
          <HStack gap={2}>
            {heroTrailer && (
              <IconButton
                label={isTrailerMuted ? 'Fragman sesini aç' : 'Fragman sesini kapat'}
                tooltip={isTrailerMuted ? 'Fragman sesini aç' : 'Fragman sesini kapat'}
                variant="secondary"
                icon={<Icon icon={isTrailerMuted ? SpeakerSlash : SpeakerHigh} />}
                onClick={() => sound(isTrailerMuted)}
              />
            )}
            <IconButton
              label={t('action.close')}
              aria-label={t('action.close')}
              variant="secondary"
              icon={<Icon icon={X} />}
              onClick={onClose}
            />
          </HStack>
        </div>
        <VStack gap={4} className={styles.heroBody} paddingInline={pagePadding} paddingBlockEnd={isNarrow ? 4 : 8} paddingBlockStart={10}>
          {logo ? (
            <img key={logo} className={`${styles.logo} ${isDarkLogo ? styles.logoLight : ''}`} src={logo} alt={title} onError={() => fail(logo)} />
          ) : (
            <Heading level={1} type="display-1" maxLines={2}>
              {title}
            </Heading>
          )}
          <HStack gap={3} wrap="wrap" vAlign="center">
            <Text weight="semibold">
              {[isSeries ? t('detail.series') : t('detail.movie'), year, lengthLabel, tmdb?.certification].filter(Boolean).join(' • ')}
            </Text>
            {rating && (
              <HStack gap={1} vAlign="center">
                <Icon icon={Star} size="sm" color="warning" />
                <Text weight="semibold" hasTabularNumbers>{rating}</Text>
              </HStack>
            )}
          </HStack>
          {!!tmdb?.genres.length && <HStack gap={2} wrap="wrap" vAlign="center">
            {tmdb.genres.slice(0, 4).map(g => {
              const target = onOpenGenre ? catalogGenre(g.name) : null;
              return (
                <Token
                  key={g.id}
                  label={g.name}
                  description={target ? `${target} türündeki içerikleri göster` : undefined}
                  aria-label={target ? `${g.name} — ${target} türündeki içerikleri göster` : undefined}
                  onClick={target ? () => onOpenGenre?.(target) : undefined}
                />
              );
            })}
          </HStack>}
          <VStack gap={2} className={styles.heroText}>
            {tmdb?.tagline && (
              <Text type="large" weight="semibold" className={styles.tagline}>
                {tmdb.tagline}
              </Text>
            )}
            {overview ? (
              <Text type="large" color="secondary" maxLines={4}>
                {overview}
              </Text>
            ) : isTmdbLoading ? (
              <VStack gap={2}>
                <Skeleton height={16} width="90%" />
                <Skeleton height={16} width="70%" />
              </VStack>
            ) : null}
          </VStack>
          <HStack className={styles.actions} gap={2} wrap="wrap" vAlign="center">
            {item ? (
              <HStack gap={2} wrap="wrap" vAlign="center">
                <Button
                  label={isUpcoming ? t('detail.upcoming') : playLabel}
                  aria-label={isUpcoming ? `${title} — ${t('detail.upcoming')}` : `${playLabel} — ${title}`}
                  variant="primary"
                  size="lg"
                  width={isNarrow ? '100%' : undefined}
                  icon={<Icon icon={Play} />}
                  isLoading={isPlayBusy}
                  isDisabled={isUpcoming || (isSeries && isLoadingEpisodes)}
                  onClick={() => void play()}
                />
                {canPickSource && (
                  <Button
                    label="Kaynak seç"
                    aria-label={`Kaynak seç — ${title}`}
                    variant="secondary"
                    size="lg"
                    icon={<Icon icon={StackIcon} />}
                    isDisabled={isUpcoming || (isSeries && isLoadingEpisodes)}
                    onClick={() => void pickSource()}
                  />
                )}
                {hasPlayFocus && isSeries && episodes.length > 0 && (
                  <Button
                    label="Bölümler"
                    variant="secondary"
                    size="lg"
                    icon={<Icon icon={ListBullets} />}
                    onClick={() => {
                      const section = document.querySelector<HTMLElement>(`.${styles.episodes}`);
                      section?.querySelector<HTMLElement>('button:enabled, [role="combobox"]')?.focus({preventScroll: true, focusVisible: true} as FocusOptions);
                      section?.scrollIntoView({block: 'start', behavior: 'instant'});
                    }}
                  />
                )}
              </HStack>
            ) : (
              <HStack gap={2} wrap="wrap" vAlign="center">
                <Button
                  label={search.state === 'searching' ? t('detail.searching') : t('detail.searchAgain')}
                  aria-label={`${search.state === 'searching' ? t('detail.searching') : t('detail.searchAgain')} — ${title}`}
                  variant="primary"
                  size="lg"
                  width={isNarrow ? '100%' : undefined}
                  icon={<Icon icon={MagnifyingGlass} />}
                  isLoading={search.state === 'searching'}
                  onClick={() => setSearch(old => ({round: old.round + 1, state: 'searching'}))}
                />
                {search.state !== 'searching' && (
                  <Button
                    label={t('detail.searchInApp')}
                    aria-label={`${t('detail.searchInApp')}: ${title}`}
                    variant="secondary"
                    size="lg"
                    icon={<Icon icon={MagnifyingGlass} />}
                    onClick={() => onSearch(title)}
                  />
                )}
              </HStack>
            )}
            {advanced && title && (
              <Button
                label={t('detail.watchTogether')}
                aria-label={`${t('detail.watchTogether')}: ${title}`}
                variant="secondary"
                size="lg"
                icon={<Icon icon={UsersThree} />}
                onClick={() => openWatchTogether(title)}
              />
            )}
            {tmdb && tmdb.videos.length > 0 && (
              <Button
                label={t('detail.trailer')}
                aria-label={`${t('detail.trailer')}: ${title}`}
                variant="secondary"
                size="lg"
                icon={<Icon icon={YoutubeLogo} />}
                onClick={() => {
                  muteHeroTrailer();
                  setTrailer(tmdb.videos[0]);
                }}
              />
            )}
            {item && <AddToListButton item={item} />}
            {advanced && item && <WatchedMenu item={item} />}
            {item && <TasteButtons item={item} />}
            {advanced && item && (
              <Button
                label={inFavorites ? t('detail.removeFavorite') : t('detail.addFavorite')}
                aria-label={`${inFavorites ? t('detail.removeFavorite') : t('detail.addFavorite')}: ${item.title}`}
                aria-pressed={inFavorites}
                variant={inFavorites ? 'primary' : 'secondary'}
                size="lg"
                isIconOnly
                icon={<Heart weight={inFavorites ? 'fill' : 'regular'} />}
                onClick={() => {
                  toggleInList(FAVORITES_ID, item);
                  showToast({body: inFavorites ? `${item.title} favorilerden çıkarıldı` : `${item.title} → “Favorilerim”`, uniqueID: 'fav'});
                }}
              />
            )}
            {/* En sonda: günlük kullanılan düğmeleri itmez. */}
            {advanced && item && tmdb && (
              <Button
                label={t('detail.wrongMatch')}
                aria-label={`${t('detail.wrongMatch')} (${title})`}
                variant="ghost"
                size="sm"
                onClick={() => setIsMatchOpen(true)}
              />
            )}
          </HStack>
          {!item && search.state !== 'searching' && (
            <Text color="secondary" role="status">{t(search.state === 'failed' ? 'detail.searchFailed' : 'detail.notFound')}</Text>
          )}
          {isSeries && tmdb?.nextEpisode && (
            <HStack gap={2} vAlign="center">
              <Icon icon={CalendarBlank} color="accent" />
              <Text color="accent" weight="semibold">
                Yeni bölüm: {tmdb.nextEpisode.season}. Sezon {tmdb.nextEpisode.episode}. Bölüm •{' '}
                {formatDate(tmdb.nextEpisode.airDate)}
              </Text>
            </HStack>
          )}
        </VStack>
      </div>

      {isSettled && (
      <VStack gap={10} className={styles.sections} paddingInline={pagePadding} paddingBlockEnd={10} paddingBlockStart={6}>
        {/* ── Kısa bilgiler ── */}
        {(tmdb?.cast.length || people.length || item) && (
          <Grid columns={{minWidth: 260, max: 3}} gap={6}>
            {tmdb && tmdb.cast.length > 0 && (
              <Facts title={t('detail.cast')}>
                <PeopleLinks people={tmdb.cast.slice(0, 5)} onOpen={onOpenPerson} />
              </Facts>
            )}
            {people.length > 0 && (
              <Facts title={isSeries && tmdb?.creators.length ? t('detail.creator') : t('detail.director')}>
                <PeopleLinks people={people.slice(0, 3)} onOpen={onOpenPerson} />
              </Facts>
            )}
            {advanced && item && (
              <Facts title={t('detail.sources')}>
                <Text color="secondary">{providerSummary(item)}</Text>
              </Facts>
            )}
          </Grid>
        )}

        {/* ── Bölümler ── */}
        {isSeries && item && (
          <Episodes
            item={item}
            tmdb={tmdb}
            isTv={hasPlayFocus}
            episodes={episodes}
            isLoading={isLoadingEpisodes}
            resumeEpisode={resume?.episode ?? null}
            pendingUrl={pendingUrl ?? loadingEpisodeUrl}
            onPlay={ep => void playEpisode(ep)}
          />
        )}

        {/* ── Seri (koleksiyon), izleme sırasıyla ── */}
        {collection && collection.parts.length > 1 && (
          <Rail title={collection.name} subtitle={`${collection.parts.length} film • çıkış sırasıyla`}>
            {collection.parts.map((part, index) => (
              <TmdbTitleCard
                key={part.id}
                title={part}
                caption={[`${index + 1}. film`, part.year, part.id === tmdb?.ref.id ? 'bu film' : null].filter(Boolean).join(' • ')}
                isAvailable={!!matchCatalog(catalog, part)}
                width={280}
                onOpen={onOpenTitle}
              />
            ))}
          </Rail>
        )}

        {/* ── Oyuncu kadrosu ── */}
        {tmdb && tmdb.cast.length > 0 && (
          <Rail title={t('detail.castFull')} subtitle={`${tmdb.cast.length} kişi`}>
            {tmdb.cast.map(c => (
              <PersonCard key={c.id} id={c.id} name={c.name} role={c.character} profilePath={c.profilePath} onOpen={onOpenPerson} />
            ))}
          </Rail>
        )}

        {/* ── Benzer içerikler ── */}
        {related.length > 0 && (
          <Rail title={t('detail.similar')} subtitle="Uygulamada olanlar önce">
            {related.map(r => (
              <TmdbTitleCard key={`${r.type}:${r.id}`} title={r} isAvailable={!!r.match} width={280} onOpen={onOpenTitle} />
            ))}
          </Rail>
        )}

        {/* ── Hakkında ── */}
        {tmdb && <About tmdb={tmdb} isSeries={isSeries} />}
        {!tmdb && !isTmdbLoading && item && (
          <Text type="supporting" color="secondary">
            Ek bilgi bulunamadı. Oyuncular, bölüm görselleri ve fragmanlar için Ayarlar → Görseller (TMDB) bölümünden
            anahtar ekleyebilirsin.
          </Text>
        )}
      </VStack>
      )}

      {trailer && <TrailerDialog video={trailer} onClose={() => setTrailer(null)} />}
      {isMatchOpen && item && (
        <MatchDialog item={item} onSearch={onSearch} onClose={() => setIsMatchOpen(false)} />
      )}
    </VStack>
  );
}

function Rail({title, subtitle, children}: {title: string; subtitle?: string; children: ReactNode}) {
  return (
    <VStack gap={3}>
      <HStack gap={3} vAlign="end" wrap="wrap">
        <Heading level={2}>{title}</Heading>
        {subtitle && (
          <Text type="supporting" color="secondary">
            {subtitle}
          </Text>
        )}
      </HStack>
      <ContentRail gap={3} label={title}>
        {children}
      </ContentRail>
    </VStack>
  );
}

function Facts({title, children}: {title: string; children: ReactNode}) {
  return (
    <VStack gap={1}>
      <Text type="supporting" color="secondary" weight="semibold">
        {title}
      </Text>
      {children}
    </VStack>
  );
}

function PeopleLinks({people, onOpen}: {people: Array<{id: number; name: string}>; onOpen: (id: number) => void}) {
  return (
    <HStack gap={1} wrap="wrap">
      {people.map((p, i) => (
        <Text key={p.id}>
          <Link
            href="#"
            aria-label={p.name}
            onClick={e => {
              e.preventDefault();
              onOpen(p.id);
            }}>
            {p.name}
          </Link>
          {i < people.length - 1 ? ',' : ''}
        </Text>
      ))}
    </HStack>
  );
}

function About({tmdb, isSeries}: {tmdb: TmdbDetails; isSeries: boolean}) {
  const rows: Array<[string, string | null]> = [
    ['Özgün adı', tmdb.originalTitle !== tmdb.title ? tmdb.originalTitle : null],
    [isSeries ? 'İlk yayın' : 'Çıkış tarihi', formatDate(tmdb.releaseDate)],
    ['Son yayın', isSeries ? formatDate(tmdb.lastAirDate) : null],
    ['Durum', tmdb.status || null],
    ['Süre', formatRuntime(tmdb.runtime) ? `${formatRuntime(tmdb.runtime)}${isSeries ? ' (bölüm başına)' : ''}` : null],
    ['Bölüm sayısı', isSeries && tmdb.numberOfEpisodes ? String(tmdb.numberOfEpisodes) : null],
    ['Tür', tmdb.genres.map(g => g.name).join(', ') || null],
    ['Yaş sınırı', tmdb.certification],
    ['Senaryo', tmdb.writers.map(w => w.name).join(', ') || null],
    ['Kanal', tmdb.networks.join(', ') || null],
    ['Yapım', tmdb.companies.slice(0, 4).join(', ') || null],
    ['Ülke', tmdb.countries.join(', ') || null],
    ['Dil', tmdb.languages.slice(0, 4).join(', ') || null],
    ['Seri', tmdb.collection?.name ?? null],
    ['TMDB puanı', tmdb.voteCount ? `${tmdb.rating.toFixed(1)} (${tmdb.voteCount.toLocaleString('tr-TR')} oy)` : null],
    ['Anahtar kelimeler', tmdb.keywords.join(', ') || null],
  ];
  return (
    <VStack gap={3}>
      <Heading level={2}>Hakkında</Heading>
      <Grid columns={{minWidth: 280, max: 3}} gap={4}>
        {rows
          .filter((row): row is [string, string] => !!row[1])
          .map(([label, value]) => (
            <Facts key={label} title={label}>
              <Text>{value}</Text>
            </Facts>
          ))}
      </Grid>
    </VStack>
  );
}

/** Sezon seçici ve bölümler: TMDB görseli/açıklaması + sağlayıcının oynatılabilir bölümü. */
function Episodes({
  isTv,
  item,
  tmdb,
  episodes,
  isLoading,
  resumeEpisode,
  pendingUrl,
  onPlay,
}: {
  item: MediaItem;
  tmdb: TmdbDetails | null;
  isTv: boolean;
  episodes: EpisodeItem[];
  isLoading: boolean;
  resumeEpisode: EpisodeItem | null;
  pendingUrl: string | null;
  onPlay: (ep: EpisodeItem) => void;
}) {
  const showToast = useToast();
  const history = useHistoryEntry(item);
  const providerSeasons = useMemo(() => [...new Set(episodes.map(e => e.season))], [episodes]);
  const seasons = useMemo(() => {
    const fromTmdb = (tmdb?.seasons ?? []).filter(s => s.number > 0 || providerSeasons.includes(0)).map(s => s.number);
    return [...new Set([...providerSeasons, ...fromTmdb])].sort((a, b) => (a === 0 ? 1 : b === 0 ? -1 : a - b));
  }, [tmdb, providerSeasons]);
  const [season, setSeason] = useState<number | null>(null);
  useEffect(() => {
    if (seasons.length === 0) return;
    setSeason(prev => (prev !== null && seasons.includes(prev) ? prev : resumeEpisode?.season ?? providerSeasons[0] ?? seasons[0]));
  }, [seasons, resumeEpisode, providerSeasons]);

  const tmdbSeason = useTmdbSeason(tmdb ? tmdb.ref.id : null, season);
  const rows = useMemo(() => {
    if (season === null) return [];
    const tmdbEpisodes = tmdbSeason.status === 'ready' ? tmdbSeason.data.episodes : [];
    const own = new Map<number, EpisodeItem>();
    for (const ep of episodes) {
      if (ep.season === season && !own.has(ep.episode)) own.set(ep.episode, ep);
    }
    const metadata = new Map(tmdbEpisodes.map(ep => [ep.episode, ep]));
    const numbers = [...new Set([...own.keys(), ...metadata.keys()])].sort((a, b) => a - b);
    return numbers.map(number => ({
      number,
      episode: own.get(number) ?? null,
      meta: metadata.get(number) ?? null,
    }));
  }, [season, episodes, tmdbSeason]);

  // Uzun anime sezonlarında D-pad taramasına yüzlerce satır ekleme.
  const [selectedPage, setSelectedPage] = useState<number | null>(null);
  const pageSize = 20;
  const pageCount = Math.ceil(rows.length / pageSize);
  const resumeIndex = resumeEpisode ? rows.findIndex(row => row.episode?.url === resumeEpisode.url) : -1;
  const page = Math.max(0, Math.min(pageCount - 1, selectedPage ?? Math.floor(resumeIndex / pageSize)));
  const visibleRows = isTv ? rows.slice(page * pageSize, (page + 1) * pageSize) : rows;

  const seasonInfo = tmdb?.seasons.find(s => s.number === season);
  const options = useMemo(() => {
    const counts = new Map<number, number>();
    for (const e of episodes) counts.set(e.season, (counts.get(e.season) ?? 0) + 1);
    return seasons.map(s => {
      const info = tmdb?.seasons.find(x => x.number === s);
      const count = counts.get(s) || info?.episodeCount || 0;
      return {value: String(s), label: `${info?.name && s === 0 ? info.name : `${s}. Sezon`}${count ? ` (${count} bölüm)` : ''}`};
    });
  }, [seasons, episodes, tmdb]);
  const rangeOptions = useMemo(
    () =>
      Array.from({length: pageCount}, (_, index) => ({
        value: String(index),
        label: `Bölüm ${rows[index * pageSize].number}–${rows[Math.min(rows.length, (index + 1) * pageSize) - 1].number}`,
      })),
    [rows, pageCount],
  );

  if (isLoading && seasons.length === 0) {
    return (
      <Center padding={8}>
        <Spinner size="lg" label="Sezon ve bölümler getiriliyor" />
      </Center>
    );
  }
  if (seasons.length === 0) {
    return (
      <EmptyState
        isCompact
        title="Bölüm listesi bulunamadı"
        description="Bu kaynak bölüm listesi vermiyor; Oynat ile doğrudan açmayı deneyin."
      />
    );
  }

  return (
    <VStack gap={4} className={styles.episodes}>
      <HStack gap={4} vAlign="center" wrap="wrap">
        <StackItem size="fill">
          <Heading level={2}>Bölümler</Heading>
        </StackItem>
        {isLoading && <Spinner size="sm" label="Kaynaktaki bölümler getiriliyor" />}
        <Selector
          label="Sezon"
          isLabelHidden
          width={220}
          options={options}
          value={season !== null ? String(season) : undefined}
          onChange={v => {
            if (v) {
              setSelectedPage(null);
              setSeason(Number(v));
            }
          }}
        />
        {isTv && pageCount > 1 && (
          <Selector
            label="Bölüm aralığı"
            isLabelHidden
            value={String(page)}
            options={rangeOptions}
            onChange={value => value && setSelectedPage(Number(value))}
          />
        )}
        {rows.some(r => r.episode) && (
          <Button
            label="Bu sezonu izlendi işaretle"
            variant="ghost"
            size="sm"
            onClick={() => {
              const list = rows.flatMap(r => (r.episode ? [r.episode] : []));
              markWatched(item, list);
              showToast({body: `${season === 0 ? 'Özel bölümler' : `${season}. Sezon`}: ${list.length} bölüm izlendi işaretlendi`, uniqueID: 'season-watched'});
            }}
          />
        )}
      </HStack>
      {seasonInfo?.overview && (
        <Text color="secondary" maxLines={3}>
          {seasonInfo.overview}
        </Text>
      )}
      <List hasDividers>
        {visibleRows.map(({number, episode, meta}) => {
          const progress = episode ? history?.episodes[episodeKey(episode)] : undefined;
          const watched = Boolean(progress?.finished);
          const left = progress && !progress.finished ? remainingLabel(progress) : null;
          const isUpcoming = !episode && isFuture(meta?.airDate);
          return (
            <ListItem
              key={number}
              align="start"
              isDisabled={!episode}
              aria-label={episode ? `${number}. ${meta?.name || episode.title || 'Bölüm'}` : undefined}
              onClick={episode ? () => onPlay(episode) : undefined}
              startContent={
                <EpisodeStill
                  meta={meta}
                  isBusy={!!episode && pendingUrl === episode.url}
                  progress={progress && !progress.finished && progress.duration ? progress.position / progress.duration : 0}
                  isPlayable={!!episode}
                />
              }
              label={
                <Text weight="semibold" maxLines={1}>
                  {number}. {meta?.name || episode?.title || 'Bölüm'}
                </Text>
              }
              description={
                <VStack gap={1}>
                  <Text type="supporting" color="secondary">
                    {[formatDate(meta?.airDate), formatRuntime(meta?.runtime), meta?.rating ? `★ ${meta.rating.toFixed(1)}` : null]
                      .filter(Boolean)
                      .join(' • ') || (episode ? episodeTitle(episode) : '')}
                  </Text>
                  {meta?.overview && (
                    <Text color="secondary" maxLines={3}>
                      {meta.overview}
                    </Text>
                  )}
                </VStack>
              }
              endContent={
                watched ? (
                  <Token label="İzlendi" size="sm" color="green" icon={<Icon icon={CheckCircle} />} />
                ) : left ? (
                  <Token label={left} size="sm" />
                ) : resumeEpisode && episode?.url === resumeEpisode.url ? (
                  <Token label="Sıradaki" size="sm" color="blue" />
                ) : isUpcoming ? (
                  <Token label="Yakında" size="sm" color="yellow" />
                ) : !episode ? (
                  <Token label="Kaynakta yok" size="sm" />
                ) : undefined
              }
            />
          );
        })}
      </List>
    </VStack>
  );
}

function EpisodeStill({
  meta,
  isBusy,
  progress,
  isPlayable,
}: {
  meta: TmdbEpisode | null;
  isBusy: boolean;
  progress: number;
  isPlayable: boolean;
}) {
  const image = tmdbImage(meta?.stillPath, 'w300');
  return (
    <div className={`${styles.still} ${isPlayable ? '' : styles.dimmed}`}>
      {image ? (
        <img src={image} alt="" loading="lazy" decoding="async" />
      ) : (
        <Center height="100%">
          <Icon icon={Television} size="lg" color="tertiary" />
        </Center>
      )}
      {isPlayable && (
        <div className={styles.stillOverlay} data-visible={isBusy}>
          {isBusy ? <Spinner size="md" /> : <Icon icon={PlayCircle} size="lg" />}
        </div>
      )}
      {progress > 0 && (
        <div className={styles.stillProgress}>
          <ProgressBar label="İzlenen kısım" isLabelHidden value={Math.round(progress * 100)} max={100} />
        </div>
      )}
    </div>
  );
}

function TrailerDialog({video, onClose}: {video: Video; onClose: () => void}) {
  const {frame, src} = useTrailer(video.key, true);
  return (
    <Dialog isOpen width={1100} maxHeight="92dvh" onOpenChange={open => !open && onClose()}>
      <DialogHeader title={video.name} onOpenChange={open => !open && onClose()} />
      <iframe
        className={styles.trailer}
        ref={frame}
        src={src}
        title={video.name}
        allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
        referrerPolicy="strict-origin-when-cross-origin"
        allowFullScreen
      />
      <HStack gap={2} padding={2} hAlign="end">
        <Text type="supporting" color="secondary">
          Video açılmıyorsa:{' '}
          <Link href={`https://www.youtube.com/watch?v=${video.key}`} isExternalLink target="_blank">
            YouTube’da aç
          </Link>
        </Text>
      </HStack>
    </Dialog>
  );
}


function MatchDialog({item, onSearch, onClose}: {item: MediaItem; onSearch: (query: string) => void; onClose: () => void}) {
  const showToast = useToast();
  const [query, setQuery] = useState(item.originalTitle || item.title);
  const [results, setResults] = useState<TmdbCandidate[] | null>(null);
  const [savingId, setSavingId] = useState<number | null>(null);
  const currentId = currentTmdbId(item);

  useEffect(() => {
    const text = query.trim();
    if (!text) {
      setResults([]);
      return;
    }
    let cancelled = false;
    setResults(null);
    const timer = window.setTimeout(() => {
      searchTmdbCandidates(item, text)
        .then(list => !cancelled && setResults(list))
        .catch(() => !cancelled && setResults([]));
    }, 350);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [item, query]);

  const choose = async (candidate: TmdbCandidate | null) => {
    setSavingId(candidate?.id ?? -1);
    try {
      await setTmdbMatch(item, candidate);
      showToast({
        body: candidate ? `Eşleşme değişti: ${candidate.title}${candidate.year ? ` (${candidate.year})` : ''}` : 'Otomatik eşleşmeye dönüldü',
        uniqueID: 'tmdb-match',
      });
      onClose();
    } catch (err) {
      showToast({body: `Eşleşme kaydedilemedi: ${errorText(err)}`, type: 'error'});
      setSavingId(null);
    }
  };

  return (
    <Dialog isOpen width={640} maxHeight="88dvh" onOpenChange={open => !open && onClose()}>
      <Layout
        header={<DialogHeader title="Doğru yapımı seç" onOpenChange={open => !open && onClose()} />}
        content={
          <LayoutContent>
            <VStack gap={4}>
              <Text color="secondary">
                Açıklama, oyuncular ve görseller TMDB’de adı ve yılı tutan kayıttan gelir. Yanlış yapım gösteriliyorsa
                doğrusunu seç; aynı adı ve yılı taşıyan kartlar da bu kaydı kullanır.
              </Text>
              <TextInput label="TMDB’de ara" value={query} onChange={setQuery} hasClear />
              {results === null ? (
                <Center padding={6}>
                  <Spinner size="md" label="Aranıyor" />
                </Center>
              ) : results.length === 0 ? (
                <EmptyState isCompact title="Sonuç yok" description="Özgün (İngilizce) adıyla aramayı dene." />
              ) : (
                <List hasDividers>
                  {results.map(candidate => {
                    const poster = tmdbImage(candidate.posterPath, 'w92');
                    return (
                      <ListItem
                        key={candidate.id}
                        align="start"
                        isDisabled={savingId !== null}
                        onClick={() => void choose(candidate)}
                        startContent={
                          <div className={styles.matchPoster}>{poster && <img src={poster} alt="" loading="lazy" />}</div>
                        }
                        label={`${candidate.title}${candidate.year ? ` (${candidate.year})` : ''}`}
                        description={
                          <VStack gap={1}>
                            {candidate.originalTitle && candidate.originalTitle !== candidate.title && (
                              <Text type="supporting" color="secondary">
                                {candidate.originalTitle}
                              </Text>
                            )}
                            <Text type="supporting" color="secondary" maxLines={2}>
                              {candidate.overview || 'Açıklama yok.'}
                            </Text>
                          </VStack>
                        }
                        endContent={
                          savingId === candidate.id ? (
                            <Spinner size="sm" />
                          ) : candidate.id === currentId ? (
                            <Token label="Şu anki" size="sm" color="green" />
                          ) : undefined
                        }
                      />
                    );
                  })}
                </List>
              )}
            </VStack>
          </LayoutContent>
        }
        footer={
          <LayoutFooter>
            <HStack gap={2} hAlign="end" wrap="wrap">
              <Button
                label="Uygulamada ara"
                variant="ghost"
                icon={<Icon icon={MagnifyingGlass} />}
                onClick={() => onSearch(item.title)}
              />
              {isManualMatch(item) && (
                <Button
                  label="Otomatik eşleşmeye dön"
                  variant="ghost"
                  isLoading={savingId === -1}
                  onClick={() => void choose(null)}
                />
              )}
              <Button label="Kapat" variant="secondary" onClick={onClose} />
            </HStack>
          </LayoutFooter>
        }
      />
    </Dialog>
  );
}
