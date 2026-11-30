import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {AppShell} from '@astryxdesign/core/AppShell';
import {SideNav, SideNavHeading, SideNavItem, SideNavSection} from '@astryxdesign/core/SideNav';
import {Layout, LayoutContent, LayoutHeader, LayoutPanel} from '@astryxdesign/core/Layout';
import {HStack, StackItem, VStack} from '@astryxdesign/core/Stack';
import {Heading, Text} from '@astryxdesign/core/Text';
import {TextInput} from '@astryxdesign/core/TextInput';
import {Selector} from '@astryxdesign/core/Selector';
import {Switch} from '@astryxdesign/core/Switch';
import {IconButton} from '@astryxdesign/core/IconButton';
import {Icon} from '@astryxdesign/core/Icon';
import {Banner} from '@astryxdesign/core/Banner';
import {Token} from '@astryxdesign/core/Token';
import {Button} from '@astryxdesign/core/Button';
import {EmptyState} from '@astryxdesign/core/EmptyState';
import {DropdownMenu} from '@astryxdesign/core/DropdownMenu';
import {useToast} from '@astryxdesign/core/Toast';
import {useMediaQuery} from '@astryxdesign/core/hooks';
import {
  ArrowsClockwise,
  ArrowsLeftRight,
  BookmarkSimple,
  Heart,
  ChartBar,
  Broadcast,
  Shuffle,
  Compass,
  EyeSlash,
  FilmReel,
  FilmSlate,
  ListBullets,
  Plus,
  SquaresFour,
  Television,
} from '@phosphor-icons/react';

import type {MediaItem} from './api';
import {useOzgurceizle} from './useOzgurceizle';
import {fold, ratingOf, yearOf} from './robot';
import {MediaGrid} from './MediaGrid';
import {Discover} from './Discover';
import {ProfileSwitcher} from './ProfileSwitcher';
import {ContentRobot} from './ContentRobot';
import {SeriesDialog} from './SeriesDialog';
import {Player} from './Player';
import {SourcePicker} from './SourcePicker';
import {ListNameDialog} from './ListMenu';
import {LiveTv} from './LiveTv';
import {PanicSettings} from './PanicSettings';
import {QualitySettings} from './QualitySettings';
import {StatsDialog} from './StatsDialog';
import {TransferDialog} from './TransferDialog';
import {qualityLabel, useMaxVideoHeight} from './quality';
import {hasNativePlayer} from './nativePlayer';
import {initPanicShortcut, usePanicShortcut} from './panic';
import {useDraggedItem, useDropTarget} from './dnd';
import type {UserList} from './lists';
import {FAVORITES_ID, WATCH_LATER_ID, addToList, createList, deleteList, isBuiltInList, listItems, renameList, useLists} from './lists';

type BrowseSection = 'discover' | 'all' | 'movie' | 'series' | 'live';
/** A browse section, or one of the user's lists (`list:<id>`). */
type Section = BrowseSection | `list:${string}`;

const SECTION_TITLES: Record<BrowseSection, string> = {
  discover: 'Keşfet',
  all: 'Tüm içerikler',
  movie: 'Filmler',
  series: 'Diziler',
  live: 'Canlı TV',
};

const SEARCH_DEBOUNCE_MS = 450;

/** Search / grid filters. Dub info is only known once a title's sources are resolved, so the closest filter is "several sources" (usually dub + subtitles). */
const YEAR_FILTERS = [
  {value: 'all', label: 'Her yıl'},
  {value: String(new Date().getFullYear() - 1), label: `${new Date().getFullYear() - 1} ve sonrası`},
  {value: '2020', label: '2020 ve sonrası'},
  {value: '2010', label: '2010 ve sonrası'},
  {value: '2000', label: '2000 ve sonrası'},
  {value: 'old', label: '2000 öncesi'},
];
const RATING_FILTERS = [
  {value: '0', label: 'Her puan'},
  {value: '6', label: 'IMDb 6+'},
  {value: '7', label: 'IMDb 7+'},
  {value: '8', label: 'IMDb 8+'},
];
const ROBOT_PANEL_WIDTH = 400;
/** Below this width (TV WebViews are ~960 CSS px) the robot moves into the page. */
const WIDE_QUERY = '(min-width: 1180px)';

/** A list in the sidebar; while a card is being dragged it is also a drop target. */
function ListNavItem({list, isSelected, onSelect}: {list: UserList; isSelected: boolean; onSelect: () => void}) {
  const showToast = useToast();
  const dragged = useDraggedItem();
  const {isOver, props} = useDropTarget(item => {
    addToList(list.id, item);
    showToast({body: `${item.title} → “${list.name}”`, uniqueID: 'list-toggle'});
  });
  return (
    <SideNavItem
      label={list.name}
      icon={list.id === WATCH_LATER_ID ? BookmarkSimple : list.id === FAVORITES_ID ? Heart : ListBullets}
      endContent={
        dragged ? (
          <Text type="supporting" color="accent">
            {isOver ? 'Bırak' : 'Buraya'}
          </Text>
        ) : list.entries.length > 0 ? (
          <Text type="supporting" color="secondary" hasTabularNumbers>
            {list.entries.length}
          </Text>
        ) : undefined
      }
      isSelected={isSelected || isOver}
      onClick={onSelect}
      {...props}
    />
  );
}

/** "Yeni liste": click to name one, or drop a card on it to make a list holding that card. */
function NewListNavItem({onCreate}: {onCreate: (withItem: MediaItem | null) => void}) {
  const dragged = useDraggedItem();
  const {isOver, props} = useDropTarget(item => onCreate(item));
  return (
    <SideNavItem
      label={dragged ? 'Yeni listeye bırak' : 'Yeni liste'}
      icon={Plus}
      isSelected={isOver}
      onClick={() => onCreate(null)}
      {...props}
    />
  );
}

export function App() {
  const isWide = useMediaQuery(WIDE_QUERY, true);
  const zs = useOzgurceizle();
  const {
    providers, catalog, results, isLoading, isSearching, error, status, activeQuery,
    loadPopular, runSearch, clearSearch, series, setSeries, busyUrl, loadingEpisodeUrl,
    player, setPlayer, openMovie, openItem, playEpisode,
  } = zs;

  const [section, setSection] = useState<Section>('discover');
  const [providerFilter, setProviderFilter] = useState('all');
  const [yearFilter, setYearFilter] = useState('all');
  const [ratingFilter, setRatingFilter] = useState('0');
  const [multiOnly, setMultiOnly] = useState(false);
  const hasFilters = yearFilter !== 'all' || ratingFilter !== '0' || multiOnly;
  const byFilters = useCallback(
    (item: MediaItem) => {
      const year = yearOf(item);
      if (yearFilter === 'old' && !(year > 0 && year < 2000)) return false;
      if (yearFilter !== 'all' && yearFilter !== 'old' && year < Number(yearFilter)) return false;
      if (ratingOf(item) < Number(ratingFilter)) return false;
      if (multiOnly && item.alternateMatches.length === 0) return false;
      return true;
    },
    [yearFilter, ratingFilter, multiOnly],
  );
  const [query, setQuery] = useState('');
  const lists = useLists();
  const panic = usePanicShortcut();
  const [isPanicOpen, setIsPanicOpen] = useState(false);
  const [isQualityOpen, setIsQualityOpen] = useState(false);
  const [isStatsOpen, setIsStatsOpen] = useState(false);
  const [isTransferOpen, setIsTransferOpen] = useState(false);
  const maxHeight = useMaxVideoHeight();
  // The quality cap applies to Android's native player.
  const hasQualitySetting = hasNativePlayer();
  useEffect(() => initPanicShortcut(), []);
  const [naming, setNaming] = useState<
    null | {mode: 'new'; withItem: MediaItem | null} | {mode: 'rename'; id: string; name: string}
  >(null);
  const activeList = section.startsWith('list:') ? lists.find(l => `list:${l.id}` === section) ?? null : null;
  // A deleted list falls back to Discover.
  useEffect(() => {
    if (section.startsWith('list:') && !activeList) setSection('discover');
  }, [section, activeList]);
  const activeListItems = useMemo(() => (activeList ? listItems(activeList, catalog) : []), [activeList, catalog]);

  // Debounced search as the user types.
  useEffect(() => {
    if (query.trim() === activeQuery) return;
    const t = window.setTimeout(() => void runSearch(query), SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(t);
  }, [query, activeQuery, runSearch]);

  const byProvider = useCallback(
    (item: MediaItem) =>
      providerFilter === 'all' ||
      item.providerId === providerFilter ||
      item.alternateMatches.some(m => m.providerId === providerFilter),
    [providerFilter],
  );

  const isSearchView = activeQuery.length > 0;
  const gridItems = useMemo(() => {
    const source = isSearchView ? results : catalog;
    return source.filter(item => {
      if (!isSearchView && (section === 'movie' || section === 'series') && item.mediaType !== section) return false;
      return byProvider(item) && byFilters(item);
    });
  }, [isSearchView, results, catalog, section, byProvider, byFilters]);
  const discoverItems = useMemo(() => catalog.filter(byProvider), [catalog, byProvider]);

  const providerOptions = useMemo(
    () => [
      {value: 'all', label: `Tüm kaynaklar (${providers.length})`},
      ...providers.map(p => ({value: p.id, label: p.name})),
    ],
    [providers],
  );

  const searchBox = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (player || series) return;
      const target = e.target as HTMLElement | null;
      if (e.key === '/' && target?.tagName !== 'INPUT' && target?.tagName !== 'TEXTAREA' && !target?.isContentEditable) {
        e.preventDefault();
        searchBox.current?.querySelector('input')?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [player, series]);

  const goTo = (next: Section) => {
    setSection(next);
    setQuery('');
    clearSearch();
  };

  // Sites search descriptions too, so a result may not carry the query in its
  // title at all. Say so instead of presenting it as a match.
  const noTitleMatch = useMemo(() => {
    if (!isSearchView || results.length === 0) return false;
    const words = fold(activeQuery).split(/[^a-z0-9]+/).filter(w => w.length >= 3);
    if (words.length === 0) return false;
    return !results.some(r => {
      const titles = [r.title, r.originalTitle ?? '', ...r.alternateMatches.map(a => a.title)].map(fold);
      return titles.some(t => words.some(w => t.includes(w)));
    });
  }, [isSearchView, results, activeQuery]);

  const showDiscover = section === 'discover' && !isSearchView;
  const showList = activeList !== null && !isSearchView;
  const showLive = section === 'live' && !isSearchView;
  const heading = isSearchView
    ? `“${activeQuery}” sonuçları`
    : activeList
      ? activeList.name
      : SECTION_TITLES[section as BrowseSection];
  const count = showDiscover ? discoverItems.length : showList ? activeListItems.length : gridItems.length;
  const busy = isLoading || isSearching;
  const refresh = () => (isSearchView ? void runSearch(activeQuery) : void loadPopular(true));

  return (
    <AppShell
      sideNav={
        <SideNav
          collapsible
          footer={<ProfileSwitcher />}
          header={
            <SideNavHeading
              heading="Özgürce İzle"
              subheading={`${providers.length || 12} kaynak`}
              icon={<img src="/logo.svg" alt="" width={24} height={24} />}
            />
          }>
          <SideNavSection title="Göz at">
            <SideNavItem label="Keşfet" icon={Compass} isSelected={section === 'discover'} onClick={() => goTo('discover')} />
            <SideNavItem label="Tüm içerikler" icon={SquaresFour} isSelected={section === 'all'} onClick={() => goTo('all')} />
            <SideNavItem label="Filmler" icon={FilmSlate} isSelected={section === 'movie'} onClick={() => goTo('movie')} />
            <SideNavItem label="Diziler" icon={Television} isSelected={section === 'series'} onClick={() => goTo('series')} />
            <SideNavItem label="Canlı TV" icon={Broadcast} isSelected={section === 'live'} onClick={() => goTo('live')} />
          </SideNavSection>
          <SideNavSection title="Listelerim">
            {lists.map(list => (
              <ListNavItem
                key={list.id}
                list={list}
                isSelected={section === `list:${list.id}`}
                onSelect={() => goTo(`list:${list.id}`)}
              />
            ))}
            <NewListNavItem onCreate={withItem => setNaming({mode: 'new', withItem})} />
          </SideNavSection>
          <SideNavSection title="Ayarlar">
            <SideNavItem label="İzleme istatistikleri" icon={ChartBar} onClick={() => setIsStatsOpen(true)} />
            <SideNavItem label="Cihazlar arası taşı" icon={ArrowsLeftRight} onClick={() => setIsTransferOpen(true)} />
            {hasQualitySetting && (
              <SideNavItem
                label="Video kalitesi"
                icon={FilmReel}
                endContent={
                  <Text type="supporting" color="secondary">
                    {qualityLabel(maxHeight)}
                  </Text>
                }
                onClick={() => setIsQualityOpen(true)}
              />
            )}
            {panic.isAvailable && (
              <SideNavItem
                label="Panik tuşu"
                icon={EyeSlash}
                endContent={
                  <Text type="supporting" color="secondary">
                    {panic.shortcut ?? 'Kapalı'}
                  </Text>
                }
                onClick={() => setIsPanicOpen(true)}
              />
            )}
          </SideNavSection>
        </SideNav>
      }>
      <Layout
        header={
          <LayoutHeader hasDivider padding={6}>
            <VStack gap={4}>
              <HStack gap={3} vAlign="center">
                <StackItem size="fill">
                  <HStack gap={3} vAlign="center">
                    <Heading level={1}>{heading}</Heading>
                    {!busy && !showLive && <Token label={`${count} içerik`} size="sm" />}
                  </HStack>
                </StackItem>
                {showList && !isBuiltInList(activeList.id) && (
                  <DropdownMenu
                    button={{label: 'Liste', variant: 'ghost'}}
                    alignment="end"
                    items={[
                      {
                        label: 'Yeniden adlandır',
                        onClick: () => setNaming({mode: 'rename', id: activeList.id, name: activeList.name}),
                      },
                      {
                        label: 'Listeyi sil',
                        variant: 'destructive',
                        onClick: () => {
                          deleteList(activeList.id);
                          goTo('discover');
                        },
                      },
                    ]}
                  />
                )}
                <Button
                  label="Rastgele film"
                  variant="secondary"
                  icon={<Icon icon={Shuffle} />}
                  tooltip="Rastgele bir filmi rastgele bir yerinden aç"
                  isLoading={zs.isRandomLoading}
                  isDisabled={catalog.length === 0}
                  onClick={() => void zs.playRandom()}
                />
                <IconButton
                  label="Yenile"
                  tooltip="Sağlayıcıları yenile"
                  icon={<Icon icon={ArrowsClockwise} />}
                  isLoading={busy}
                  onClick={refresh}
                />
              </HStack>
              <HStack gap={3} vAlign="center">
                <StackItem size="fill" ref={searchBox}>
                  <TextInput
                    label="Ara"
                    isLabelHidden
                    type="search"
                    placeholder="Film veya dizi ara…  ( / )"
                    value={query}
                    onChange={setQuery}
                    onEnter={() => void runSearch(query)}
                    startIcon="search"
                    hasClear
                    size="lg"
                  />
                </StackItem>
                <Selector
                  label="Kaynak"
                  isLabelHidden
                  size="lg"
                  width={240}
                  options={providerOptions}
                  value={providerFilter}
                  onChange={v => setProviderFilter(v ?? 'all')}
                />
              </HStack>
              {!showDiscover && !showLive && !showList && (
                <HStack gap={3} vAlign="center" wrap="wrap">
                  <Selector
                    label="Yıl"
                    isLabelHidden
                    width={190}
                    options={YEAR_FILTERS}
                    value={yearFilter}
                    onChange={v => setYearFilter(v ?? 'all')}
                  />
                  <Selector
                    label="IMDb puanı"
                    isLabelHidden
                    width={150}
                    options={RATING_FILTERS}
                    value={ratingFilter}
                    onChange={v => setRatingFilter(v ?? '0')}
                  />
                  <Switch
                    label="Dublaj ve altyazı seçenekli"
                    description="Birden çok sitede bulunanlar; çoğunda hem dublaj hem altyazı olur"
                    value={multiOnly}
                    onChange={setMultiOnly}
                  />
                  {hasFilters && (
                    <Button
                      label="Filtreleri temizle"
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        setYearFilter('all');
                        setRatingFilter('0');
                        setMultiOnly(false);
                      }}
                    />
                  )}
                </HStack>
              )}
              <Text type="supporting" color="secondary">
                {status}
              </Text>
            </VStack>
          </LayoutHeader>
        }
        content={
          <LayoutContent padding={6}>
            <VStack gap={6}>
              {error && <Banner status="error" title="İçerikler yüklenemedi" description={error} collapsible={false} />}
              {noTitleMatch && (
                <Banner
                  status="info"
                  title={`“${activeQuery}” için tam eşleşme bulunamadı`}
                  description="Aşağıdakiler sitelerin açıklamalarına göre benzer bulduğu sonuçlar; aradığın içerik olmayabilir."
                  collapsible={false}
                />
              )}
              {showLive ? (
                <LiveTv onPlay={zs.playLive} />
              ) : showList && activeListItems.length === 0 ? (
                <EmptyState
                  icon={<Icon icon={BookmarkSimple} size="lg" />}
                  title="Bu liste boş"
                  description="Bir filmin kaynak seçme penceresinde ya da dizi sayfasında “Listeye ekle” düğmesiyle ekleyebilirsin."
                />
              ) : showList ? (
                <MediaGrid
                  items={activeListItems}
                  isLoading={false}
                  busyUrl={busyUrl}
                  query=""
                  onOpen={openItem}
                  onRetry={refresh}
                />
              ) : showDiscover ? (
                <Discover
                  robot={isWide ? null : <ContentRobot catalog={catalog} busyUrl={busyUrl} onOpen={openItem} />}
                  items={discoverItems}
                  isLoading={isLoading}
                  busyUrl={busyUrl}
                  onOpen={openItem}
                  onRetry={refresh}
                  onShowAll={target => goTo(target)}
                />
              ) : (
                <MediaGrid
                  items={gridItems}
                  isLoading={isSearchView ? isSearching : isLoading}
                  busyUrl={busyUrl}
                  query={activeQuery}
                  onOpen={openItem}
                  onRetry={refresh}
                />
              )}
            </VStack>
          </LayoutContent>
        }
        end={
          showDiscover && isWide ? (
            <LayoutPanel hasDivider width={ROBOT_PANEL_WIDTH} isScrollable={false} label="İçerik robotu">
              <ContentRobot catalog={catalog} busyUrl={busyUrl} onOpen={openItem} />
            </LayoutPanel>
          ) : undefined
        }
      />

      {isPanicOpen && <PanicSettings onClose={() => setIsPanicOpen(false)} />}
      {isQualityOpen && <QualitySettings onClose={() => setIsQualityOpen(false)} />}
      {isStatsOpen && <StatsDialog onClose={() => setIsStatsOpen(false)} />}
      {isTransferOpen && <TransferDialog onClose={() => setIsTransferOpen(false)} />}

      {naming && (
        <ListNameDialog
          title={naming.mode === 'new' ? 'Yeni liste' : 'Listeyi yeniden adlandır'}
          initialName={naming.mode === 'rename' ? naming.name : ''}
          confirmLabel={naming.mode === 'new' ? 'Oluştur' : 'Kaydet'}
          onConfirm={name => {
            if (naming.mode === 'rename') {
              renameList(naming.id, name);
              return;
            }
            const id = createList(name);
            if (naming.withItem) addToList(id, naming.withItem);
            else goTo(`list:${id}`);
          }}
          onClose={() => setNaming(null)}
        />
      )}

      {series && (
        <SeriesDialog
          item={series}
          currentEpisodeUrl={player?.episode?.url ?? null}
          onClose={() => setSeries(null)}
          onPlayEpisode={playEpisode}
          onPlayWhole={openMovie}
          onResolved={resolved => setSeries(resolved)}
        />
      )}

      {zs.picker && (
        <SourcePicker
          title={zs.picker.title}
          stream={zs.picker.stream}
          isLoading={zs.picker.isLoading}
          item={zs.picker.item}
          onChoose={zs.chooseSource}
          onClose={zs.closePicker}
        />
      )}

      {player && (
        <Player
          key={`${player.episode?.url ?? player.title}|${player.stream.streamUrl}`}
          title={player.title}
          mediaUrl={player.mediaUrl}
          stream={player.stream}
          series={player.series}
          episode={player.episode}
          historyItem={player.item}
          initialIndex={player.startIndex}
          randomStart={player.randomStart}
          onShuffle={player.randomStart ? () => void zs.playRandom(player.item?.url) : undefined}
          isShuffling={zs.isRandomLoading}
          onChannelStep={player.isLive ? zs.stepChannel : undefined}
          loadingEpisodeUrl={loadingEpisodeUrl}
          onEpisodeSelect={ep => player.series && void playEpisode(player.series, ep, true)}
          onClose={() => setPlayer(null)}
        />
      )}
    </AppShell>
  );
}
