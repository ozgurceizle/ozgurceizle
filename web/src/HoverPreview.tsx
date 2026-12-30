import {isLight} from './hafif';
import {createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react';
import type {ReactNode} from 'react';
import {HStack, StackItem, VStack} from '@astryxdesign/core/Stack';
import {Text} from '@astryxdesign/core/Text';
import {IconButton} from '@astryxdesign/core/IconButton';
import {Check, CaretDown, Play, Plus, SpeakerHigh, SpeakerSlash, ThumbsUp} from '@phosphor-icons/react';

import type {MediaItem} from './api';
import {isUpcomingItem, useArtwork, useIsDarkLogo} from './artwork';
import {continueEpisode, episodeKey, historyEntryFor} from './history';
import {WATCH_LATER_ID, toggleInList, useListIdsFor} from './lists';
import {isAgeBlocked} from './parental';
import {prefetchEpisode, prefetchMovie} from './streamPrefetch';
import {setTaste, useTaste} from './tastes';
import {useMetaGenres} from './meta';
import {useTmdbDetails} from './tmdbData';
import {useTrailer} from './useTrailer';
import {isTv} from './tv';
import {youtubeVideoOf} from './youtube';
import {isTauriRuntime} from './webApi';
import styles from './preview.module.css';

/**
 * Akış platformlarındaki gibi kart önizlemesi: fare bir kartın üstünde kısa
 * bir süre durunca kart, sayfanın üstünde 1,5 kat büyür; altında Oynat,
 * Listeme ekle, Beğendim, Daha fazla bilgi düğmeleri ve künye çıkar.
 * Raflardaki kaydırma alanı kırpmasın diye önizleme rafların dışında, sabit
 * konumda çizilir (temanın renkleri geçerli kalsın diye `body`'ye değil).
 * Dokunmatik ekranda ve TV düzeninde kapalıdır.
 */

const OPEN_DELAY_MS = 450;
const HOVER_PREFETCH_DELAY_MS = 1200;
const SCALE = 1.5;

interface PreviewActions {
  onPlay: (item: MediaItem) => void;
  onOpen: (item: MediaItem) => void;
}

interface HoverApi {
  /** Kartın `onMouseEnter`'ı: gecikmeden sonra önizlemeyi açar. */
  enter: (item: MediaItem, element: HTMLElement) => void;
  /** Kartın `onMouseLeave`'i: açılmamış önizlemeyi iptal eder. */
  leave: () => void;
}

const HoverContext = createContext<HoverApi | null>(null);

/** Kartlar için önizleme bağlantısı; sağlayıcı yoksa (ızgara, TV) `null`. */
export function useHoverPreview(): HoverApi | null {
  return useContext(HoverContext);
}

const canHover = () => !isTv && !isLight() && typeof window !== 'undefined' && window.matchMedia('(hover: hover) and (pointer: fine)').matches;

export function HoverPreviewProvider({children, onPlay, onOpen}: PreviewActions & {children: ReactNode}) {
  const [open, setOpen] = useState<{item: MediaItem; rect: DOMRect} | null>(null);
  const timer = useRef<number | null>(null);

  const clear = () => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
  };

  const api = useMemo<HoverApi | null>(
    () =>
      canHover()
        ? {
            enter: (item, element) => {
              clear();
              timer.current = window.setTimeout(() => {
                timer.current = null;
                // Kart bu arada tıklanıp sayfa değiştiyse (kart söküldüyse) önizleme açılmaz.
                if (element.isConnected) setOpen({item, rect: element.getBoundingClientRect()});
              }, OPEN_DELAY_MS);
            },
            leave: clear,
          }
        : null,
    [],
  );

  const close = useCallback(() => setOpen(null), []);

  // Sayfa kayarsa önizleme kartından kopar: kapat.
  useEffect(() => {
    if (!open) return;
    const onScroll = () => setOpen(null);
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(null);
    };
    // Pencereden çıkılınca (Alt+Tab, başka sekme) fare kartın dışında kalır ama
    // mouseleave gelmez; önizleme açık kalıp fragmanı arka planda oynatmasın.
    const onHidden = () => {
      if (document.hidden) setOpen(null);
    };
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onScroll);
    window.addEventListener('keydown', onKey);
    window.addEventListener('blur', onScroll);
    document.addEventListener('visibilitychange', onHidden);
    return () => {
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onScroll);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('blur', onScroll);
      document.removeEventListener('visibilitychange', onHidden);
    };
  }, [open]);

  useEffect(() => clear, []);

  return (
    <HoverContext.Provider value={api}>
      {children}
      {open && <PreviewCard key={open.item.url} item={open.item} rect={open.rect} onClose={close} onPlay={onPlay} onOpen={onOpen} />}
    </HoverContext.Provider>
  );
}

function PreviewCard({item, rect, onClose, onPlay, onOpen}: PreviewActions & {item: MediaItem; rect: DOMRect; onClose: () => void}) {
  const art = useArtwork(item, true, 'card');
  const listIds = useListIdsFor(item);
  const inList = listIds.has(WATCH_LATER_ID);
  const taste = useTaste(item);
  const genres = useMetaGenres(item);
  // Arka plan yüklenemezse afişe düşülür; ikisi de olmazsa yalnız ad/logo kalır.
  const [failed, setFailed] = useState<string[]>([]);
  const image = [art?.backdrop, item.poster].find(url => url && !failed.includes(url)) ?? null;
  const [failedLogo, setFailedLogo] = useState<string | null>(null);
  const logo = art?.logo && art.logo !== failedLogo ? art.logo : null;
  const isDarkLogo = useIsDarkLogo(logo);

  // Fragman: detaylar geldiyse sessiz, döngüde ve kontroller olmadan oynat.
  // Kısa gecikme, hızlı fare geçişlerinde boşuna yükleme yapılmasını önler.
  const details = useTmdbDetails(item);
  const trailer = details.status === 'ready' ? details.data.videos[0] : undefined;
  const [showTrailer, setShowTrailer] = useState(false);
  const preview = useTrailer(showTrailer ? trailer?.key : undefined);
  useEffect(() => {
    if (!trailer) return;
    const timer = window.setTimeout(() => setShowTrailer(true), 1200);
    return () => window.clearTimeout(timer);
  }, [trailer]);

  // Masaüstünde önizleme en az 1,2 sn açık kalınca akışı arka planda hazırla (`streamPrefetch` mistick'i atlar).
  useEffect(() => {
    // Web sürümünde paylaşılan sunucuyu yormamak için yalnız masaüstü uygulamasında.
    if (!isTauriRuntime() || isUpcomingItem(item) || isAgeBlocked(item) || youtubeVideoOf(item)) return undefined;
    const timer = window.setTimeout(() => {
      if (item.mediaType === 'movie') {
        prefetchMovie(item);
        return;
      }
      if (item.episodes.length === 0) return;
      const episodes = [...item.episodes].sort((a, b) => a.season - b.season || a.episode - b.episode);
      const target = continueEpisode(historyEntryFor(item));
      const episode = target ? episodes.find(e => episodeKey(e) === episodeKey(target.episode)) : episodes[0];
      if (episode) prefetchEpisode(item, episode);
    }, HOVER_PREFETCH_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [item]);

  // Kenardaki kart ekran dışına taşmasın: ilk kart sağa, son kart sola doğru büyür.
  const margin = 12;
  const width = Math.min(window.innerWidth - 2 * margin, Math.max(310, rect.width * SCALE));
  const centered = rect.left + rect.width / 2 - width / 2;
  const left = Math.min(Math.max(centered, margin), window.innerWidth - width - margin);
  const origin = left === margin ? 'left' : left + width >= window.innerWidth - margin ? 'right' : 'center';
  const top = Math.max(margin, rect.top);

  // Ekranın altındaki raflarda önizleme pencereden taşmasın: yüksekliği
  // ölçülüp gerekirse yukarı kaydırılır (künye satırları gelince yeniden).
  const box = useRef<HTMLDivElement>(null);
  const [lift, setLift] = useState(0);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const overflow = top + el.offsetHeight - (window.innerHeight - margin);
    setLift(overflow > 0 ? Math.min(overflow, top - margin) : 0);
  }, [top, genres, details.status]);

  const run = (action: () => void) => () => {
    onClose();
    action();
  };

  const meta = [
    item.rating ? `IMDb ${item.rating}` : null,
    item.year,
    item.mediaType === 'series' ? 'Dizi' : 'Film',
  ].filter(Boolean);

  return (
    <div
      ref={box}
      className={styles.preview}
      data-origin={origin}
      style={{left, top: top - lift, width}}
      onMouseLeave={onClose}
      role="dialog"
      aria-label={item.title}>
      <button type="button" data-morph="" className={styles.media} onClick={run(() => onOpen(item))} aria-label={`${item.title}: daha fazla bilgi`}>
        {trailer && showTrailer ? (
          <iframe
            className={styles.trailer}
            key={trailer.key}
            ref={preview.frame}
            src={preview.src}
            title={trailer.name}
            tabIndex={-1}
            allow="autoplay; encrypted-media; picture-in-picture"
            referrerPolicy="strict-origin-when-cross-origin"
          />
        ) : (
          <>
            {image && (
              <img
                className={styles.image}
                src={image}
                alt=""
                decoding="async"
                onError={() => setFailed(old => (old.includes(image) ? old : [...old, image]))}
              />
            )}
            <span className={styles.shade} />
            {logo ? (
              <img
                className={`${styles.logo} ${isDarkLogo ? styles.logoLight : ''}`}
                src={logo}
                alt={item.title}
                decoding="async"
                onError={() => setFailedLogo(logo)}
              />
            ) : (
              <span className={styles.title}>{item.title}</span>
            )}
          </>
        )}
      </button>
      <VStack gap={3} padding={4}>
        <HStack gap={2} vAlign="center" className={styles.actions}>
          <IconButton label="Oynat" variant="primary" icon={<Play weight="fill" />} onClick={run(() => onPlay(item))} />
          <IconButton
            label={inList ? 'Listemden çıkar' : 'Listeme ekle'}
            variant="secondary"
            icon={inList ? <Check /> : <Plus />}
            onClick={() => toggleInList(WATCH_LATER_ID, item)}
          />
          <IconButton
            label={taste === 'like' ? 'Beğenmekten vazgeç' : 'Beğendim'}
            variant="secondary"
            icon={<ThumbsUp weight={taste === 'like' ? 'fill' : 'regular'} />}
            onClick={() => setTaste(item, taste === 'like' ? null : 'like')}
          />
          <StackItem size="fill" />
          {trailer && showTrailer && (
            <IconButton
              label={preview.muted ? 'Fragman sesini aç' : 'Fragman sesini kapat'}
              variant="secondary"
              icon={preview.muted ? <SpeakerSlash /> : <SpeakerHigh />}
              onClick={() => preview.sound(preview.muted)}
            />
          )}
          <IconButton label="Daha fazla bilgi" variant="secondary" icon={<CaretDown />} onClick={run(() => onOpen(item))} />
        </HStack>
        <HStack gap={2} vAlign="center" wrap="wrap">
          {meta.map((part, i) => (
            <Text key={i} type="supporting" weight={i === 0 && item.rating ? 'bold' : 'semibold'} color={i === 0 && item.rating ? 'accent' : 'primary'}>
              {part}
            </Text>
          ))}
        </HStack>
        {genres && (
          <Text type="supporting" maxLines={1}>
            {genres.split(', ').join(' • ')}
          </Text>
        )}
      </VStack>
    </div>
  );
}
