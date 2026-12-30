import {Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {AppShell} from '@astryxdesign/core/AppShell';
import {Layout, LayoutContent, LayoutHeader} from '@astryxdesign/core/Layout';
import {HStack, StackItem, VStack} from '@astryxdesign/core/Stack';
import {Center} from '@astryxdesign/core/Center';
import {Carousel} from '@astryxdesign/core/Carousel';
import {Grid} from '@astryxdesign/core/Grid';
import {Heading, Text} from '@astryxdesign/core/Text';
import {TabList, Tab} from '@astryxdesign/core/TabList';
import {DropdownMenu} from '@astryxdesign/core/DropdownMenu';
import {TextInput} from '@astryxdesign/core/TextInput';
import {Icon} from '@astryxdesign/core/Icon';
import {Spinner} from '@astryxdesign/core/Spinner';
import {EmptyState} from '@astryxdesign/core/EmptyState';
import {Banner} from '@astryxdesign/core/Banner';
import {Button} from '@astryxdesign/core/Button';
import {
  ArrowsLeftRight,
  DeviceMobile,
  DotsThreeOutline,
  Shuffle,
  MagnifyingGlass,
  Desktop,
} from '@phosphor-icons/react';

import type {MediaItem} from './api';
import {BackdropCard} from './MediaGrid';
import {TvPosterCard, TvRowInfo} from './TvCards';
import {PhoneRemoteDialog, shouldOfferPhoneRemote} from './PhoneRemote';
import {matchCatalog} from './TmdbCards';
import type {TmdbTitle} from './TmdbCards';
import type {TmdbRef} from './artwork';
import {reloadSettings, updateSettings, useSettings} from './settings';
import {useMetaVersion} from './meta';
import {useTmdbLookupVersion} from './artwork';
import {useT} from './i18n';

const DetailPage = lazy(() => import('./DetailPage').then(m => ({default: m.DetailPage})));
const PersonPage = lazy(() => import('./PersonPage').then(m => ({default: m.PersonPage})));

// Bu modül profil seçildikten sonra yüklenir: o profilin kişisel ayarlarını oku.
reloadSettings();

/** OK ile açılan sayfalar: içerik, katalogda olmayan yapım, kişi. */
type TvPage = {kind: 'item'; item: MediaItem} | {kind: 'title'; title: TmdbTitle} | {kind: 'person'; id: number};
import cardStyles from './card.module.css';
import tvStyles from './tvcard.module.css';
import {buildRails, isAnime, isAnimeOnly, useContinueRail, useGenreRails, useNewEpisodesRail} from './Discover';
import {SeriesDialog} from './SeriesDialog';
const Player = lazy(() => import('./Player').then(m => ({default: m.Player})));
import {SourcePicker} from './SourcePicker';
import {CastBar} from './CastDialog';
import {resumePosition} from './history';
import {YoutubeDialog} from './YoutubeDialog';
import {useOzgurceizle} from './useOzgurceizle';
import {hideSplash} from './splash';
import {isTv, isTvForced, remoteNavigated, resetRemoteNavigated} from './tv';
import {listItems, useLists} from './lists';
import {LiveTvRows} from './LiveTv';
import {TransferDialog} from './TransferDialog';
import {ProfileSwitcher} from './ProfileSwitcher';
import {AppContextMenu} from './ContextMenu';
import {indexTvItemsByUrl} from './tvItems';

/** Listeler ve robotun seçkisi ana sayfada şerit; ayrı sekmeleri yok. */
type View = 'home' | 'movie' | 'series' | 'anime' | 'live' | 'search';

/** Yatay (arka plan görselli) kart genişliği. */
const CARD_WIDTH = 220;
const SEARCH_DEBOUNCE_MS = 600;
/** Bu süreden uzun basılan OK, doğrudan oynatır. */
const LONG_PRESS_MS = 550;

/** TV rafında odak değişse de kart genişliği ve komşu kartların yeri sabit kalır. */
const ROW_CARD_HEIGHT = 162;

function TvRow({
  title,
  items,
  captions,
  busyUrl,
  onOpen,
  onApproach,
}: {
  onApproach?: () => void;
  title: string;
  subtitle?: string;
  items: MediaItem[];
  captions?: Record<string, string>;
  busyUrl: string | null;
  onOpen: (item: MediaItem) => void;
}) {
  // Kumanda bu raftayken odaktaki kart yatay açılır, künyesi altında görünür.
  const [activeUrl, setActiveUrl] = useState<string | null>(null);
  const rowRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const row = rowRef.current;
    if (!onApproach || !row || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) onApproach();
    });
    observer.observe(row);
    return () => observer.disconnect();
  }, [onApproach]);
  const focusItem = useCallback((item: MediaItem) => {
    setActiveUrl(item.url);
    onApproach?.();
  }, [onApproach]);
  const active = activeUrl ? items.find(i => i.url === activeUrl) ?? null : null;
  return (
    <section
      className={cardStyles.rail}
      ref={rowRef}
      data-tv-row=""
      data-active={active ? '' : undefined}
      onBlur={event => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setActiveUrl(null);
      }}>
      <VStack gap={2}>
        <HStack gap={4} vAlign="center">
          <Heading level={3}>{title}</Heading>
          {active && <Text>OK · Ayrıntılar  •  Basılı tut · Oynat</Text>}
        </HStack>
        <Carousel gap={2} hasButtons={false} hasEdgeFade={false} aria-label={title}>
          {items.map(item => (
            <TvPosterCard
              key={item.url}
              item={item}
              height={ROW_CARD_HEIGHT}
              isActive={item.url === activeUrl}
              isBusy={busyUrl === item.url}
              caption={captions?.[item.url]}
              onOpen={onOpen}
              onFocusItem={focusItem}
            />
          ))}
        </Carousel>
        {active && <TvRowInfo item={active} caption={captions?.[active.url]} />}
      </VStack>
    </section>
  );
}

const RAIL_STEP = 5;
const GRID_STEP = 36;

function TvGrid({
  items,
  busyUrl,
  onOpen,
}: {
  items: MediaItem[];
  busyUrl: string | null;
  onOpen: (item: MediaItem) => void;
}) {
  // Yüzlerce kart birden TV'yi yorar: önce bir kısmı, imleç sona yaklaştıkça devamı.
  const [limit, setLimit] = useState(GRID_STEP);
  // Aynı başlıklar yeni bir dizi nesnesiyle gelebilir (yaş süzgeci, yenileme); o zaman
  // sayfa ve kumanda odağı korunur.
  const itemsKey = useMemo(() => items.map(item => item.url).join('\n'), [items]);
  useEffect(() => setLimit(GRID_STEP), [itemsKey]);
  const visible = useMemo(() => items.slice(0, limit), [items, limit]);
  // Kararlı odak işleyicisi: her çizimde yeni fonksiyon memo'lu kartların hepsini yeniden çizdiriyordu.
  const paging = useRef({visible, total: items.length});
  paging.current = {visible, total: items.length};
  const onFocus = useCallback((item: MediaItem) => {
    const {visible: shown, total} = paging.current;
    if (shown.indexOf(item) >= shown.length - 12 && shown.length < total) {
      setLimit(l => Math.min(total, Math.max(l, shown.length + GRID_STEP)));
    }
  }, []);
  return (
    <Grid columns={{minWidth: CARD_WIDTH, max: 6}} gap={4}>
      {visible.map(item => (
        <BackdropCard key={item.url} item={item} isBusy={busyUrl === item.url} onOpen={onOpen} onFocusItem={onFocus} />
      ))}
    </Grid>
  );
}

/**
 * Android TV layout: simple top navigation and content rows, driven by D-pad.
 */
export function TvApp() {
  const zs = useOzgurceizle(true);
  const {catalog, results, isLoading, isSearching, error, activeQuery, busyUrl, playDirect} = zs;
  // Vitrinin ilk içerikleri gelince (ya da hata çıkınca) açılış ekranı kalkar.
  useEffect(() => {
    if (!isLoading || catalog.length > 0) hideSplash();
  }, [isLoading, catalog.length]);
  // OK ile: içerik sayfası (arka plan, "Devam et", bölümler, oyuncular).
  const [pages, setPages] = useState<TvPage[]>([]);
  const topPage = pages[pages.length - 1] ?? null;
  const pushPage = (page: TvPage) => setPages(stack => [...stack, page].slice(-8));
  // Sayfa kapanınca kumanda odağı açıldığı karta dönsün (fullscreen sayfa odağı kaybettiriyordu).
  const openerUrl = useRef<string | null>(null);
  const openItem = useCallback((item: MediaItem) => {
    openerUrl.current = item.url;
    setPages([{kind: 'item', item}]);
  }, []);
  const openTitle = (title: TmdbTitle) => {
    const match = matchCatalog(catalog, title);
    pushPage(match ? {kind: 'item', item: match} : {kind: 'title', title});
  };
  /** Kartta uzun OK: kaynak seçici olmadan doğrudan oynat (kaldığı yerden / sıradaki bölüm). */
  const play = useCallback((item: MediaItem) => void playDirect(item), [playDirect]);
  const {tvLayout} = useSettings();
  const translate = useT();
  // Olağan düzende ok tuşlarıyla gezilmişse bayrak açık kalır ve aşağıdaki ilk karta odaklama
  // atlanır; masaüstünde odaksız ekranda ok tuşları da çalışmaz. Düzen her açıldığında sıfırlanır.
  useEffect(() => resetRemoteNavigated(), []);

  const [view, setView] = useState<View>('home');
  const [query, setQuery] = useState('');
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

  // Kumanda veya kaydırma sondan ikinci rafa yaklaşınca yeni rafları bağla.
  const [railLimit, setRailLimit] = useState(RAIL_STEP);
  const moreRails = useCallback(() => setRailLimit(n => Math.max(n, railLimit + RAIL_STEP)), [railLimit]);
  const visibleRails = useMemo(() => rails.slice(0, railLimit), [rails, railLimit]);

  // Kısa OK ayrıntıları açar, uzun OK doğrudan oynatır.
  const itemsByUrl = useMemo(
    () => indexTvItemsByUrl(view === 'search' ? results : catalog, ...visibleRails.map(rail => rail.items)),
    [visibleRails, catalog, results, view],
  );
  const actions = useRef({itemsByUrl, play});
  actions.current = {itemsByUrl, play};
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
      if (pressedUrl || e.repeat) return; // basılı tutarken gelen tekrarlar
      pressedUrl = url;
      longFired = false;
      timer = window.setTimeout(() => {
        longFired = true;
        const item = actions.current.itemsByUrl.get(url);
        if (item && cardUrl() === url) actions.current.play(item);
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
      const item = actions.current.itemsByUrl.get(url);
      if (item && cardUrl() === url) openItem(item);
    };
    const cancel = () => {
      window.clearTimeout(timer);
      pressedUrl = null;
    };
    window.addEventListener('blur', cancel);
    window.addEventListener('keydown', onDown, true);
    window.addEventListener('keyup', onUp, true);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('blur', cancel);
      window.removeEventListener('keydown', onDown, true);
      window.removeEventListener('keyup', onUp, true);
    };
  }, [openItem]);

  // Like a TV launcher, start on the first poster. The Android WebView focuses
  // its first element (the "Ana sayfa" tab) by itself when the view gains
  // focus; until the remote has moved focus, such a jump is undone.
  // Yalnız ilk içerik gelince: katalog her yenilendiğinde 3 sn'lik odak denemesi yeniden başlamasın.
  const catalogReady = catalog.length > 0;
  useEffect(() => {
    if (!catalogReady) return;
    let touched = false;
    const toFirstCard = () => {
      if (touched || remoteNavigated) return;
      const card = document.querySelector<HTMLElement>('[data-tv-card] button[aria-label], [data-card] button[aria-label]');
      card?.focus({preventScroll: true, focusVisible: true} as FocusOptions);
    };
    const onPointer = () => {
      touched = true;
    };
    const onFocusIn = (e: FocusEvent) => {
      if ((e.target as Element | null)?.closest('[data-tv-tabs]')) window.setTimeout(toFirstCard, 0);
    };
    window.addEventListener('pointerdown', onPointer, true);
    document.addEventListener('focusin', onFocusIn);
    // Kartlar raflar çizilince gelir: odak boşta kaldıkça 3 sn boyunca yeniden dene.
    let tries = 0;
    const t = window.setInterval(() => {
      tries += 1;
      const active = document.activeElement;
      const idle = !active || active === document.body || active.closest('[data-tv-tabs]');
      if (idle) toFirstCard();
      const settled = document.activeElement?.closest('[data-tv-card], [data-pressable-container]');
      if (settled || touched || remoteNavigated || tries >= 12) window.clearInterval(t);
    }, 250);
    return () => {
      window.clearInterval(t);
      window.removeEventListener('pointerdown', onPointer, true);
      document.removeEventListener('focusin', onFocusIn);
    };
  }, [catalogReady]);
  const hasOverlay = pages.length > 0 || Boolean(zs.player);
  useEffect(() => {
    if (hasOverlay || !openerUrl.current) return;
    const url = openerUrl.current;
    const frame = requestAnimationFrame(() => {
      const active = document.activeElement;
      if (active && active !== document.body && active.isConnected) return;
      const card = document.querySelector<HTMLElement>(`[data-media-url="${CSS.escape(url)}"] button, [data-media-url="${CSS.escape(url)}"]`);
      if (!card) return;
      card.focus({preventScroll: true, focusVisible: true} as FocusOptions);
      (card.closest('[data-pressable-container]') ?? card).scrollIntoView({block: 'center', inline: 'nearest', behavior: 'instant'});
    });
    return () => cancelAnimationFrame(frame);
  }, [hasOverlay]);

  const movies = useMemo(() => catalog.filter(i => i.mediaType === 'movie' && !isAnimeOnly(i)), [catalog]);
  const series = useMemo(() => catalog.filter(i => i.mediaType === 'series' && !isAnimeOnly(i)), [catalog]);
  const anime = useMemo(() => catalog.filter(isAnime), [catalog]);

  // Search as the user types on the TV keyboard.
  useEffect(() => {
    if (view !== 'search' || query.trim() === activeQuery) return;
    const t = window.setTimeout(() => void zs.runSearch(query), SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(t);
  }, [view, query, activeQuery, zs.runSearch]);

  // Gerçek TV'de açılışta, içerikler gelince: "Kontrolleri elinde tutmak ister misin?" (telefon kumandası QR'ı).
  // Bilgisayarda TV düzeni açıkken otomatik çıkmaz; üst menüdeki telefon düğmesiyle açılır.
  const [isPhoneRemoteOpen, setIsPhoneRemoteOpen] = useState(false);
  const hasCatalog = catalog.length > 0;
  useEffect(() => {
    if (isTv && hasCatalog && shouldOfferPhoneRemote()) setIsPhoneRemoteOpen(true);
  }, [hasCatalog]);

  const changeView = (next: string) => {
    setView(next as View);
  };

  // Kumandanın Geri tuşu (Escape): açık pencere yoksa ve başka sekmedeysen önce ana sayfaya dön,
  // uygulamadan çıkma. Pencereler Escape'i kendileri işler (defaultPrevented).
  const backState = useRef({view, blocked: false});
  backState.current = {
    view,
    blocked:
      pages.length > 0 ||
      Boolean(zs.player || zs.picker || zs.series || zs.youtube) ||
      isTransferOpen ||
      isPhoneRemoteOpen,
  };
  useEffect(() => {
    // Odak/hedef bu kapların içindeyse Escape onlarındır (pencere, açılır menü, liste, oynatıcı).
    const OWNED_BY =
      'dialog[open], [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], ' +
      '[aria-modal="true"], [data-player-stage], [data-player-controls], video';
    // Sayfada görünür biçimde açık duran katmanlar; odak dışarıda olsa bile Geri'yi onlara bırak.
    const OPEN_OVERLAYS =
      'dialog[open], [role="dialog"], [role="alertdialog"], [role="menu"], [aria-modal="true"], [data-player-stage]';
    const isVisible = (el: Element) => el.getClientRects().length > 0 || el.matches('dialog[open]');
    const insideOwner = (node: EventTarget | Element | null) => {
      if (!(node instanceof Element)) return false;
      if (node.closest(OWNED_BY)) return true;
      try {
        if (node.closest(':popover-open')) return true;
      } catch {
        // :popover-open desteklenmiyor; yok say.
      }
      return false;
    };
    const anyOverlayOpen = () => {
      if (Array.from(document.querySelectorAll(OPEN_OVERLAYS)).some(isVisible)) return true;
      try {
        if (document.querySelector(':popover-open')) return true;
      } catch {
        // :popover-open desteklenmiyor; yok say.
      }
      return Boolean(document.fullscreenElement);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      // Basılı tutunca tekrar eden olaylar ve IME/kısayol birleşimleri sekme değiştirmesin.
      if (e.repeat || e.isComposing || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      const {view: current, blocked} = backState.current;
      if (blocked || current === 'home') return;
      const field = document.activeElement;
      // Arama kutusunda yazı varken Geri önce kutuyu temizlesin; sekmeden atma.
      if (field instanceof HTMLInputElement && field.value) return;
      // Çok satırlı alan, seçim kutusu ve düzenlenebilir içerik Escape'i kendisi kullanabilir.
      if (
        field instanceof HTMLTextAreaElement ||
        field instanceof HTMLSelectElement ||
        (field instanceof HTMLElement && field.isContentEditable)
      ) {
        return;
      }
      if (insideOwner(e.target) || insideOwner(field)) return;
      if (anyOverlayOpen()) return;
      e.preventDefault();
      setView('home');
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          const active = document.activeElement;
          if (active && active !== document.body && active.isConnected && !active.closest('[data-tv-tabs]')) return;
          document
            .querySelector<HTMLElement>('[data-tv-card] button[aria-label], [data-card] button[aria-label]')
            ?.focus({preventScroll: true, focusVisible: true} as FocusOptions);
        }),
      );
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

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
        {visibleRails.map((rail, index) => (
          <TvRow
            key={rail.id}
            onApproach={index === railLimit - 2 && rails.length > railLimit ? moreRails : undefined}
            title={rail.title}
            subtitle={rail.subtitle}
            items={rail.items}
            captions={rail.captions}
            busyUrl={busyUrl}
            onOpen={openItem}
          />
        ))}
      </VStack>
    );
  } else if (view === 'movie' || view === 'series' || view === 'anime') {
    const gridItems = view === 'movie' ? movies : view === 'series' ? series : anime;
    body =
      gridItems.length === 0 ? (
        <EmptyState
          icon={<Icon icon={MagnifyingGlass} size="lg" />}
          title="Burada henüz içerik yok"
          description="Kaynaklardan yeni içerikler geldikçe bu bölüm dolacak. Arama sekmesinden de bulabilirsin."
        />
      ) : (
        <TvGrid items={gridItems} busyUrl={busyUrl} onOpen={openItem} />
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
          <TvGrid items={results} busyUrl={busyUrl} onOpen={openItem} />
        )}
      </VStack>
    );
  }

  // AppShell fills the screen; the header stays put while content scrolls.
  return (
    <AppShell>
      <AppContextMenu />
      <Layout
        header={
          <LayoutHeader padding={3}>
            {/* Sade TV üst menüsü: solda logo, ortada sekmeler, sağda araçlar menüsü ve profil. */}
            <HStack gap={2} vAlign="center" data-tv-header="">
              <StackItem size="fill">
                <img src="./logo.svg" alt="Özgürce İzle" width={36} height={36} />
              </StackItem>
              <div className={tvStyles.tabs} data-tv-tabs="">
                <TabList value={view} onChange={changeView} size="md">
                  <Tab value="search" label="Ara" icon={<Icon icon={MagnifyingGlass} />} />
                  <Tab value="home" label="Ana sayfa" />
                  <Tab value="series" label="Diziler" />
                  <Tab value="movie" label="Filmler" />
                  <Tab value="anime" label="Anime" />
                  <Tab value="live" label="Canlı TV" />
                </TabList>
              </div>
              <StackItem size="fill">
                <HStack gap={1} vAlign="center" justify="end">
                  <DropdownMenu
                    button={{label: 'Daha fazla', variant: 'ghost', size: 'md', isIconOnly: true, icon: <Icon icon={DotsThreeOutline} />}}
                    hasChevron={false}
                    alignment="end"
                    menuWidth={280}
                    items={[
                      {
                        id: 'random',
                        label: 'Rastgele oynat',
                        icon: <Icon icon={Shuffle} />,
                        isDisabled: catalog.length === 0,
                        onClick: () => void zs.playRandom(),
                      },
                      {id: 'phone', label: 'Telefonla kumanda et', icon: <Icon icon={DeviceMobile} />, onClick: () => setIsPhoneRemoteOpen(true)},
                      {id: 'transfer', label: 'Cihazlar arası taşı', icon: <Icon icon={ArrowsLeftRight} />, onClick: () => setIsTransferOpen(true)},
                      ...(tvLayout && !isTvForced
                        ? [
                            {
                              id: 'exit',
                              label: translate('settings.tvLayoutExit'),
                              icon: <Icon icon={Desktop} />,
                              onClick: () => updateSettings({tvLayout: false}),
                            },
                          ]
                        : []),
                    ]}
                  />
                  <ProfileSwitcher size="md" />
                </HStack>
              </StackItem>
            </HStack>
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
      {isPhoneRemoteOpen && <PhoneRemoteDialog onClose={() => setIsPhoneRemoteOpen(false)} />}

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
              key={pages.length + (topPage.kind === 'item' ? topPage.item.url : `${topPage.title.type}:${topPage.title.id}`)}
              item={topPage.kind === 'item' ? topPage.item : null}
              tmdbRef={topPage.kind === 'title' ? topPage.title : null}
              wanted={topPage.kind === 'title' ? topPage.title : null}
              onFound={item => setPages(stack => stack.map(p => (p === topPage ? {kind: 'item', item} : p)))}
              catalog={catalog}
              busyUrl={busyUrl}
              loadingEpisodeUrl={zs.loadingEpisodeUrl}
              canGoBack={pages.length > 1}
              hasPlayFocus
              onBack={() => setPages(stack => stack.slice(0, -1))}
              onClose={() => setPages([])}
              onResolved={(resolved, url) =>
                setPages(stack =>
                  stack.map(p => (p.kind === 'item' && p.item.url === url ? {kind: 'item', item: resolved} : p)),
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
        <Suspense fallback={<Spinner label="Oynatıcı hazırlanıyor…" />}>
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
        </Suspense>
      )}
    </AppShell>
  );
}
