import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {AppShell} from '@astryxdesign/core/AppShell';
import {SideNav, SideNavHeading, SideNavItem, SideNavSection} from '@astryxdesign/core/SideNav';
import {Layout, LayoutContent, LayoutHeader, LayoutPanel} from '@astryxdesign/core/Layout';
import {HStack, StackItem, VStack} from '@astryxdesign/core/Stack';
import {Heading, Text} from '@astryxdesign/core/Text';
import {TextInput} from '@astryxdesign/core/TextInput';
import {Selector} from '@astryxdesign/core/Selector';
import {IconButton} from '@astryxdesign/core/IconButton';
import {Icon} from '@astryxdesign/core/Icon';
import {Banner} from '@astryxdesign/core/Banner';
import {Token} from '@astryxdesign/core/Token';
import {useMediaQuery} from '@astryxdesign/core/hooks';
import {ArrowsClockwise, Compass, FilmSlate, SquaresFour, Television} from '@phosphor-icons/react';

import type {MediaItem} from './api';
import {useOzgurceizle} from './useOzgurceizle';
import {MediaGrid} from './MediaGrid';
import {Discover} from './Discover';
import {ContentRobot} from './ContentRobot';
import {SeriesDialog} from './SeriesDialog';
import {Player} from './Player';
import {SourcePicker} from './SourcePicker';

type Section = 'discover' | 'all' | 'movie' | 'series';

const SECTION_TITLES: Record<Section, string> = {
  discover: 'Keşfet',
  all: 'Tüm içerikler',
  movie: 'Filmler',
  series: 'Diziler',
};

const SEARCH_DEBOUNCE_MS = 450;
const ROBOT_PANEL_WIDTH = 400;
/** Below this width (TV WebViews are ~960 CSS px) the robot moves into the page. */
const WIDE_QUERY = '(min-width: 1180px)';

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
  const [query, setQuery] = useState('');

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
      return byProvider(item);
    });
  }, [isSearchView, results, catalog, section, byProvider]);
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

  const showDiscover = section === 'discover' && !isSearchView;
  const heading = isSearchView ? `“${activeQuery}” sonuçları` : SECTION_TITLES[section];
  const count = showDiscover ? discoverItems.length : gridItems.length;
  const busy = isLoading || isSearching;
  const refresh = () => (isSearchView ? void runSearch(activeQuery) : void loadPopular(true));

  return (
    <AppShell
      sideNav={
        <SideNav
          collapsible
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
                    {!busy && <Token label={`${count} içerik`} size="sm" />}
                  </HStack>
                </StackItem>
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
              {showDiscover ? (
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
          loadingEpisodeUrl={loadingEpisodeUrl}
          onEpisodeSelect={ep => player.series && void playEpisode(player.series, ep, true)}
          onClose={() => setPlayer(null)}
        />
      )}
    </AppShell>
  );
}
