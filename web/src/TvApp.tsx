import {Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {AppShell} from '@astryxdesign/core/AppShell';
import {Layout, LayoutContent, LayoutHeader} from '@astryxdesign/core/Layout';
import {HStack, StackItem, VStack} from '@astryxdesign/core/Stack';
import {Card} from '@astryxdesign/core/Card';
import {AspectRatio} from '@astryxdesign/core/AspectRatio';
import {Center} from '@astryxdesign/core/Center';
import {Carousel} from '@astryxdesign/core/Carousel';
import {Grid} from '@astryxdesign/core/Grid';
import {Heading, Text} from '@astryxdesign/core/Text';
import {Token} from '@astryxdesign/core/Token';
import {TabList, Tab} from '@astryxdesign/core/TabList';
import {TextInput} from '@astryxdesign/core/TextInput';
import {Icon} from '@astryxdesign/core/Icon';
import {Spinner} from '@astryxdesign/core/Spinner';
import {Skeleton} from '@astryxdesign/core/Skeleton';
import {EmptyState} from '@astryxdesign/core/EmptyState';
import {Banner} from '@astryxdesign/core/Banner';
import {Button} from '@astryxdesign/core/Button';
import {
  ArrowsLeftRight,
  Broadcast,
  FilmSlate,
  House,
  Shuffle,
  ListBullets,
  MagnifyingGlass,
  Play,
  Star,
  Sparkle,
  Television,
  Desktop,
} from '@phosphor-icons/react';

import type {MediaItem} from './api';
import {providerSummary} from './api';
import {BackdropCard} from './MediaGrid';
import {matchCatalog} from './TmdbCards';
import type {TmdbTitle} from './TmdbCards';
import type {TmdbRef} from './artwork';
import {reloadSettings, updateSettings, useSettings} from './settings';
import {useMetaVersion} from './meta';
import {useTmdbLookupVersion} from './artwork';

const DetailPage = lazy(() => import('./DetailPage').then(m => ({default: m.DetailPage})));
const PersonPage = lazy(() => import('./PersonPage').then(m => ({default: m.PersonPage})));

// Bu modül profil seçildikten sonra yüklenir: o profilin kişisel ayarlarını oku.
reloadSettings();

/** OK basılı tutulunca açılan sayfalar: içerik, kataloğda olmayan yapım, kişi. */
type TvPage = {kind: 'item'; item: MediaItem} | {kind: 'title'; ref: TmdbRef; title: string} | {kind: 'person'; id: number};
import cardStyles from './card.module.css';
import {buildRails, isAnime, isAnimeOnly, useContinueRail, useGenreRails, useNewEpisodesRail} from './Discover';
import {SeriesDialog} from './SeriesDialog';
import {Player} from './Player';
import {SourcePicker} from './SourcePicker';
import {CastBar} from './CastDialog';
import {resumePosition} from './history';
import {YoutubeDialog} from './YoutubeDialog';
import {useOzgurceizle} from './useOzgurceizle';
import {remoteNavigated} from './tv';
import {listItems, useLists} from './lists';
import {LiveTvRows} from './LiveTv';
import {TransferDialog} from './TransferDialog';
import {FeaturedHero} from './FeaturedHero';
import {ProfileSwitcher} from './ProfileSwitcher';

/** Listeler ve robotun seçkisi ana sayfada şerit; ayrı sekmeleri yok. */
type View = 'home' | 'movie' | 'series' | 'anime' | 'live' | 'search';

/** Yatay (arka plan görselli) kart genişliği. */
const CARD_WIDTH = 280;
const HERO_POSTER_WIDTH = 92;
const SEARCH_DEBOUNCE_MS = 600;
/** Bu süreden uzun basılan OK, oynatmak yerine seçenekleri açar. */
const LONG_PRESS_MS = 550;

function useClock(): string {
  const format = () => new Date().toLocaleTimeString('tr-TR', {hour: '2-digit', minute: '2-digit'});
  const [time, setTime] = useState(format);
  useEffect(() => {
    const t = window.setInterval(() => setTime(format()), 15_000);
    return () => window.clearInterval(t);
  }, []);
  return time;
}

/**
 * The "now selected" strip pinned above the rows, like a TV launcher: it
 * follows the focused card, so OK on that card is the only action needed.
 */
function TvHero({item, isBusy}: {item: MediaItem | null; isBusy: boolean}) {
  if (!item) {
    return (
      <HStack gap={6} vAlign="center">
        <VStack width={HERO_POSTER_WIDTH}>
          <AspectRatio ratio={2 / 3}>
            <Skeleton radius={3} />
          </AspectRatio>
        </VStack>
        <StackItem size="fill">
          <VStack gap={3}>
            <Skeleton height={40} width="50%" />
            <Skeleton height={20} width="35%" />
            <Skeleton height={20} width="70%" />
          </VStack>
        </StackItem>
      </HStack>
    );
  }

  const isSeries = item.mediaType === 'series';
  return (
    <HStack gap={6} vAlign="center">
      <VStack width={HERO_POSTER_WIDTH}>
        <Card padding={0} elevation="med">
          <AspectRatio ratio={2 / 3} fit="cover">
            {item.poster ? (
              <img src={item.poster} alt={item.title} />
            ) : (
              <Center>
                <Icon icon={isSeries ? Television : FilmSlate} size="lg" color="tertiary" />
              </Center>
            )}
          </AspectRatio>
        </Card>
      </VStack>
      <StackItem size="fill">
        <VStack gap={3}>
          <Heading level={1} type="display-3" maxLines={1}>
            {item.title}
          </Heading>
          <HStack gap={2} wrap="wrap" vAlign="center">
            <Token label={isSeries ? 'Dizi' : 'Film'} color={isSeries ? 'purple' : 'blue'} />
            {item.year && <Token label={item.year} />}
            {item.rating && <Token label={item.rating} color="yellow" icon={<Icon icon={Star} />} />}
            <Token label={providerSummary(item)} />
          </HStack>
          {isBusy ? (
            <HStack gap={2} vAlign="center">
              <Spinner size="md" />
              <Text type="large" color="secondary">
                Kaynaklar hazırlanıyor…
              </Text>
            </HStack>
          ) : (
            <HStack gap={2} vAlign="center">
              <Icon icon={isSeries ? ListBullets : Play} color="secondary" />
              <Text type="large" color="secondary" maxLines={1}>
                {item.description ||
                  (isSeries
                    ? 'OK: bölümleri aç'
                    : item.alternateMatches.length > 0
                      ? `OK: oynat • ${item.alternateMatches.length + 1} kaynak, dublaj/altyazı seçenekli`
                      : 'OK: oynat')}
              </Text>
            </HStack>
          )}
        </VStack>
      </StackItem>
    </HStack>
  );
}

function TvRow({
  title,
  subtitle,
  items,
  captions,
  busyUrl,
  onOpen,
  onFocusItem,
}: {
  title: string;
  subtitle?: string;
  items: MediaItem[];
  captions?: Record<string, string>;
  busyUrl: string | null;
  onOpen: (item: MediaItem) => void;
  onFocusItem: (item: MediaItem) => void;
}) {
  return (
    <div className={cardStyles.rail}>
    <VStack gap={3}>
      <VStack gap={0.5}>
        <Heading level={2}>{title}</Heading>
        {subtitle && (
          <Text type="supporting" color="secondary">
            {subtitle}
          </Text>
        )}
      </VStack>
      <Carousel gap={3} hasButtons={false} aria-label={title}>
        {items.map(item => (
          <BackdropCard
            key={item.url}
            item={item}
            width={CARD_WIDTH}
            isBusy={busyUrl === item.url}
            onOpen={onOpen}
            onFocusItem={onFocusItem}
            caption={captions?.[item.url]}
          />
        ))}
      </Carousel>
    </VStack>
    </div>
  );
}

const GRID_STEP = 36;
const FOCUS_SETTLE_MS = 220;

function TvGrid({
  items,
  busyUrl,
  onOpen,
  onFocusItem,
}: {
  items: MediaItem[];
  busyUrl: string | null;
  onOpen: (item: MediaItem) => void;
  onFocusItem: (item: MediaItem) => void;
}) {
  // Yüzlerce kart birden TV'yi yorar: önce bir kısmı, imleç sona yaklaştıkça devamı.
  const [limit, setLimit] = useState(GRID_STEP);
  // Aynı başlıklar yeni bir dizi nesnesiyle gelebilir (yaş süzgeci, yenileme); o zaman
  // sayfa ve kumanda odağı korunur.
  const itemsKey = useMemo(() => items.map(item => item.url).join('\n'), [items]);
  useEffect(() => setLimit(GRID_STEP), [itemsKey]);
  const visible = items.slice(0, limit);
  const onFocus = (item: MediaItem) => {
    onFocusItem(item);
    if (visible.indexOf(item) >= visible.length - 12 && limit < items.length) setLimit(l => l + GRID_STEP);
  };
  return (
    <Grid columns={{minWidth: CARD_WIDTH, max: 6}} gap={4}>
      {visible.map(item => (
        <BackdropCard key={item.url} item={item} isBusy={busyUrl === item.url} onOpen={onOpen} onFocusItem={onFocus} />
      ))}
    </Grid>
  );
}

/**
 * Android TV layout: top tabs, a large hero for the focused title and
 * horizontally scrolling rows, all driven by the remote's D-pad (see tv.ts).
 */
export function TvApp() {
  const zs = useOzgurceizle();
  const {catalog, results, isLoading, isSearching, error, activeQuery, busyUrl, playDirect} = zs;
  // OK basılı tutulunca: içerik sayfası (arka plan, "Devam et", bölümler, oyuncular).
  const [pages, setPages] = useState<TvPage[]>([]);
  const topPage = pages[pages.length - 1] ?? null;
  const pushPage = (page: TvPage) => setPages(stack => [...stack, page].slice(-8));
  const openItem = useCallback((item: MediaItem) => setPages([{kind: 'item', item}]), []);
  const openTitle = (title: TmdbTitle) => {
    const match = matchCatalog(catalog, title);
    pushPage(match ? {kind: 'item', item: match} : {kind: 'title', ref: {id: title.id, type: title.type}, title: title.title});
  };
  /** Kartta OK: kaynak seçici olmadan doğrudan oynat (kaldığı yerden / sıradaki bölüm). */
  const play = useCallback((item: MediaItem) => void playDirect(item), [playDirect]);
  const clock = useClock();
  // Ayardan açılan TV düzeninden çıkış; gerçek TV'de ayar hiç açılmadığı için görünmez.
  const {tvLayout} = useSettings();

  const [view, setView] = useState<View>('home');
  const [query, setQuery] = useState('');
  const [focused, setFocusedNow] = useState<MediaItem | null>(null);
  // Kumanda her kartta durdukça bütün ekran yeniden çizilmesin: vitrin, imleç
  // durunca güncellenir (zayıf TV işlemcilerinde gezinme akıcı kalır).
  const focusTimer = useRef<number | undefined>(undefined);
  const setFocused = useCallback((item: MediaItem | null) => {
    window.clearTimeout(focusTimer.current);
    focusTimer.current = window.setTimeout(() => setFocusedNow(item), FOCUS_SETTLE_MS);
  }, []);
  useEffect(() => () => window.clearTimeout(focusTimer.current), []);
  const [isTransferOpen, setIsTransferOpen] = useState(false);
  const lists = useLists();
  const filledLists = useMemo(
    () => lists.filter(l => l.entries.length > 0).map(l => ({list: l, items: listItems(l, catalog)})),
    [lists, catalog],
  );

  const continueRail = useContinueRail(catalog);
  const newEpisodesRail = useNewEpisodesRail(catalog);
  // Süre ve yerli bilgisi sonradan gelir; geldikçe hazır listeler dolar.
  const railMetaVersion = useMetaVersion();
  const railLookupVersion = useTmdbLookupVersion();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const catalogRails = useMemo(() => buildRails(catalog), [catalog, railMetaVersion, railLookupVersion]);
  const genreRails = useGenreRails(catalog);
  const listRails = useMemo(
    () =>
      filledLists.map(({list, items}) => ({
        id: `list-${list.id}`,
        title: list.name,
        subtitle: `${items.length} içerik`,
        items,
        captions: undefined as Record<string, string> | undefined,
      })),
    [filledLists],
  );
  const rails = useMemo(
    () => [
      ...(continueRail ? [continueRail] : []),
      ...(newEpisodesRail ? [newEpisodesRail] : []),
      ...listRails,
      ...catalogRails,
      ...genreRails,
    ],
    [newEpisodesRail, continueRail, listRails, catalogRails, genreRails],
  );

  // OK'u basılı tutmak (kartta): dizide bölüm penceresi, filmde kaynak seçici.
  // Kısa basış oynatır. Tarayıcı Enter'da tıklamayı keydown'da ürettiği için
  // tuş burada yakalanır ve karar tuş bırakılınca (ya da süre dolunca) verilir.
  const itemsByUrl = useRef(new Map<string, MediaItem>());
  itemsByUrl.current = new Map([...catalog, ...results].map(i => [i.url, i]));
  useEffect(() => {
    let pressedUrl: string | null = null;
    let longFired = false;
    let timer: number | undefined;
    const isOk = (e: KeyboardEvent) => e.key === 'Enter' || e.key === 'Select' || e.key === 'NumpadEnter';
    const cardUrl = () =>
      (document.activeElement as HTMLElement | null)?.closest('[data-media-url]')?.getAttribute('data-media-url') ?? null;
    const onDown = (e: KeyboardEvent) => {
      if (!isOk(e)) return;
      const url = cardUrl();
      if (!url) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (pressedUrl) return; // basılı tutarken gelen tekrarlar
      pressedUrl = url;
      longFired = false;
      timer = window.setTimeout(() => {
        longFired = true;
        const item = itemsByUrl.current.get(url);
        if (item) openItem(item);
      }, LONG_PRESS_MS);
    };
    const onUp = (e: KeyboardEvent) => {
      if (!isOk(e) || !pressedUrl) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      window.clearTimeout(timer);
      const url = pressedUrl;
      pressedUrl = null;
      if (longFired) return;
      const item = itemsByUrl.current.get(url);
      if (item) play(item);
    };
    window.addEventListener('keydown', onDown, true);
    window.addEventListener('keyup', onUp, true);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('keydown', onDown, true);
      window.removeEventListener('keyup', onUp, true);
    };
  }, [openItem, play]);

  // Like a TV launcher, start on the first poster. The Android WebView focuses
  // its first element (the "Ana sayfa" tab) by itself when the view gains
  // focus; until the remote has moved focus, such a jump is undone.
  useEffect(() => {
    if (catalog.length === 0) return;
    let touched = false;
    const toFirstCard = () => {
      if (touched || remoteNavigated) return;
      const card = document.querySelector<HTMLElement>('[data-pressable-container] button[aria-label]');
      card?.focus({preventScroll: true, focusVisible: true} as FocusOptions);
    };
    const onPointer = () => {
      touched = true;
    };
    const onFocusIn = (e: FocusEvent) => {
      if ((e.target as Element | null)?.closest('[role="tablist"]')) window.setTimeout(toFirstCard, 0);
    };
    window.addEventListener('pointerdown', onPointer, true);
    document.addEventListener('focusin', onFocusIn);
    const t = window.setTimeout(() => {
      const active = document.activeElement;
      if (!active || active === document.body || active.closest('[role="tablist"]')) toFirstCard();
    }, 300);
    return () => {
      window.clearTimeout(t);
      window.removeEventListener('pointerdown', onPointer, true);
      document.removeEventListener('focusin', onFocusIn);
    };
  }, [catalog]);
  const movies = useMemo(() => catalog.filter(i => i.mediaType === 'movie' && !isAnimeOnly(i)), [catalog]);
  const series = useMemo(() => catalog.filter(i => i.mediaType === 'series' && !isAnimeOnly(i)), [catalog]);
  const anime = useMemo(() => catalog.filter(isAnime), [catalog]);

  // Search as the user types on the TV keyboard.
  useEffect(() => {
    if (view !== 'search' || query.trim() === activeQuery) return;
    const t = window.setTimeout(() => void zs.runSearch(query), SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(t);
  }, [view, query, activeQuery, zs]);

  const heroItem =
    focused ??
    (view === 'movie'
      ? movies[0]
      : view === 'series'
        ? series[0]
        : view === 'anime'
          ? anime[0]
        : view === 'search'
          ? results[0]
          : rails[0]?.items[0]) ??
    null;

  const changeView = (next: string) => {
    setView(next as View);
    setFocused(null);
  };

  const showHero = view !== 'live' && !(view === 'search' && results.length === 0);

  let body;
  if (isLoading && catalog.length === 0) {
    body = (
      <Center padding={10}>
        <Spinner size="xl" label="İçerikler 12 kaynaktan toplanıyor…" />
      </Center>
    );
  } else if (view === 'home') {
    body = (
      <VStack gap={6}>
        {rails.map(rail => (
          <TvRow
            key={rail.id}
            title={rail.title}
            subtitle={rail.subtitle}
            items={rail.items}
            captions={rail.captions}
            busyUrl={busyUrl}
            onOpen={play}
            onFocusItem={setFocused}
          />
        ))}
      </VStack>
    );
  } else if (view === 'movie' || view === 'series' || view === 'anime') {
    body = (
      <TvGrid
        items={view === 'movie' ? movies : view === 'series' ? series : anime}
        busyUrl={busyUrl}
        onOpen={play}
        onFocusItem={setFocused}
      />
    );
  } else if (view === 'live') {
    body = <LiveTvRows onPlay={zs.playLive} cardWidth={CARD_WIDTH + 60} />;
  } else {
    body = (
      <VStack gap={6}>
        <TextInput
          label="Ara"
          isLabelHidden
          type="search"
          size="lg"
          placeholder="Film veya dizi adı yaz…"
          value={query}
          onChange={setQuery}
          onEnter={() => void zs.runSearch(query)}
          startIcon="search"
          hasClear
          isLoading={isSearching}
        />
        {activeQuery && !isSearching && results.length === 0 ? (
          <EmptyState
            icon={<Icon icon={MagnifyingGlass} size="lg" />}
            title="Sonuç bulunamadı"
            description={`“${activeQuery}” için hiçbir kaynakta eşleşme yok.`}
          />
        ) : (
          <TvGrid items={results} busyUrl={busyUrl} onOpen={play} onFocusItem={setFocused} />
        )}
      </VStack>
    );
  }

  // AppShell fills the screen, so only the rows scroll and the header + hero stay put.
  return (
    <AppShell>
      <Layout
        header={
          <LayoutHeader hasDivider padding={6}>
            <VStack gap={5}>
              <HStack gap={8} vAlign="center">
                <Heading level={2}>Özgürce İzle</Heading>
                <StackItem size="fill">
                  <TabList value={view} onChange={changeView} size="lg">
                    <Tab value="home" label="Ana sayfa" icon={<Icon icon={House} />} />
                    <Tab value="movie" label="Filmler" icon={<Icon icon={FilmSlate} />} />
                    <Tab value="series" label="Diziler" icon={<Icon icon={Television} />} />
                    <Tab value="anime" label="Anime" icon={<Icon icon={Sparkle} />} />
                    <Tab value="live" label="Canlı TV" icon={<Icon icon={Broadcast} />} />
                    <Tab value="search" label="Ara" icon={<Icon icon={MagnifyingGlass} />} />
                  </TabList>
                </StackItem>
                <Button
                  label="Rastgele"
                  variant="secondary"
                  size="lg"
                  icon={<Icon icon={Shuffle} />}
                  isLoading={zs.isRandomLoading}
                  isDisabled={catalog.length === 0}
                  onClick={() => void zs.playRandom()}
                />
                <Button
                  label="Taşı"
                  variant="ghost"
                  size="lg"
                  icon={<Icon icon={ArrowsLeftRight} />}
                  onClick={() => setIsTransferOpen(true)}
                />
                {tvLayout && (
                  <Button
                    label="Normal görünüm"
                    variant="ghost"
                    size="lg"
                    icon={<Icon icon={Desktop} />}
                    onClick={() => updateSettings({tvLayout: false})}
                  />
                )}
                <ProfileSwitcher size="lg" />
                <Text type="large" color="secondary" hasTabularNumbers>
                  {clock}
                </Text>
              </HStack>
              {showHero &&
                (heroItem ? (
                  <FeaturedHero item={heroItem} isBusy={busyUrl === heroItem.url} variant="tv" />
                ) : (
                  <TvHero item={null} isBusy={false} />
                ))}
            </VStack>
          </LayoutHeader>
        }
        content={
          <LayoutContent padding={6}>
            <VStack gap={6}>
              <CastBar />
              {error && <Banner status="error" title="İçerikler yüklenemedi" description={error} collapsible={false} />}
              {body}
            </VStack>
          </LayoutContent>
        }
      />

      {isTransferOpen && <TransferDialog onClose={() => setIsTransferOpen(false)} />}

      {/* Oynatıcı açıkken sayfa gizlenir, kapanınca kaldığı yerden döner. */}
      {topPage && !zs.player && (
        <Suspense fallback={null}>
          {topPage.kind === 'person' ? (
            <PersonPage
              key={`${pages.length}:${topPage.id}`}
              id={topPage.id}
              catalog={catalog}
              canGoBack={pages.length > 1}
              onBack={() => setPages(stack => stack.slice(0, -1))}
              onClose={() => setPages([])}
              onOpenTitle={openTitle}
            />
          ) : (
            <DetailPage
              key={pages.length + (topPage.kind === 'item' ? topPage.item.url : `${topPage.ref.type}:${topPage.ref.id}`)}
              item={topPage.kind === 'item' ? topPage.item : null}
              tmdbRef={topPage.kind === 'title' ? topPage.ref : null}
              fallbackTitle={topPage.kind === 'title' ? topPage.title : undefined}
              catalog={catalog}
              busyUrl={busyUrl}
              loadingEpisodeUrl={zs.loadingEpisodeUrl}
              canGoBack={pages.length > 1}
              hasPlayFocus
              onBack={() => setPages(stack => stack.slice(0, -1))}
              onClose={() => setPages([])}
              onResolved={resolved =>
                setPages(stack =>
                  stack.map(p => (p.kind === 'item' && p.item.url === resolved.url ? {kind: 'item', item: resolved} : p)),
                )
              }
              // TV'de kaynak seçici atlanır: ilk kaynak başlar, açılmazsa oynatıcı sıradakine geçer.
              onPlayMovie={playDirect}
              onPlayEpisode={(show, ep) => zs.playEpisode(show, ep, true)}
              onOpenPerson={id => pushPage({kind: 'person', id})}
              onOpenTitle={openTitle}
              onSearch={text => {
                setPages([]);
                setView('search');
                setQuery(text);
                void zs.runSearch(text);
              }}
            />
          )}
        </Suspense>
      )}

      {zs.series && (
        <SeriesDialog
          item={zs.series}
          currentEpisodeUrl={zs.player?.episode?.url ?? null}
          onClose={() => zs.setSeries(null)}
          onPlayEpisode={zs.playEpisode}
          onPlayWhole={zs.openMovie}
          onResolved={resolved => zs.setSeries(resolved)}
        />
      )}

      {zs.youtube && <YoutubeDialog video={zs.youtube} onClose={zs.closeYoutube} />}

      {zs.picker && (
        <SourcePicker
          title={zs.picker.title}
          stream={zs.picker.stream}
          isLoading={zs.picker.isLoading}
          item={zs.picker.item}
          castStartAt={resumePosition(zs.picker.item, zs.picker.episode)}
          onChoose={zs.chooseSource}
          onClose={zs.closePicker}
        />
      )}

      {zs.player && (
        <Player
          key={`${zs.player.episode?.url ?? zs.player.title}|${zs.player.stream.streamUrl}`}
          title={zs.player.title}
          mediaUrl={zs.player.mediaUrl}
          stream={zs.player.stream}
          series={zs.player.series}
          episode={zs.player.episode}
          historyItem={zs.player.item}
          initialIndex={zs.player.startIndex}
          randomStart={zs.player.randomStart}
          onShuffle={zs.player.randomStart ? () => void zs.playRandom(zs.player?.item?.url) : undefined}
          isShuffling={zs.isRandomLoading}
          onChannelStep={zs.player.isLive ? zs.stepChannel : undefined}
          isLive={zs.player.isLive}
          loadingEpisodeUrl={zs.loadingEpisodeUrl}
          onEpisodeSelect={ep => zs.player?.series && void zs.playEpisode(zs.player.series, ep, true)}
          onClose={() => zs.setPlayer(null)}
        />
      )}
    </AppShell>
  );
}
