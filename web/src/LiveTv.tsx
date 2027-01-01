import {Suspense, lazy, memo, useCallback, useDeferredValue, useEffect, useMemo, useState} from 'react';
import {hasNoHover} from './tv';
import {ozellikVar} from './kopruModu';
import {channelLogo, MATCH_GROUP, isMatchChannel} from './liveMatches';
import {Grid} from '@astryxdesign/core/Grid';
import {ClickableCard} from '@astryxdesign/core/ClickableCard';
import {AspectRatio} from '@astryxdesign/core/AspectRatio';
import {Center} from '@astryxdesign/core/Center';
import {HStack, StackItem, VStack} from '@astryxdesign/core/Stack';
import {Heading, Text} from '@astryxdesign/core/Text';
import {Token} from '@astryxdesign/core/Token';
import {Icon} from '@astryxdesign/core/Icon';
import {Spinner} from '@astryxdesign/core/Spinner';
import {EmptyState} from '@astryxdesign/core/EmptyState';
import {Button} from '@astryxdesign/core/Button';
import {TextInput} from '@astryxdesign/core/TextInput';
import {TabList, Tab} from '@astryxdesign/core/TabList';
import {IconButton} from '@astryxdesign/core/IconButton';
import {Selector} from '@astryxdesign/core/Selector';
import {ProgressBar} from '@astryxdesign/core/ProgressBar';
import {Banner} from '@astryxdesign/core/Banner';
import {ArrowCounterClockwise, Bell, BellRinging, Broadcast, CalendarBlank, SquaresFour, CaretLeft, CaretRight, Eye, EyeSlash, ListPlus, Star, WarningCircle} from '@phosphor-icons/react';
import {useToast} from '@astryxdesign/core/Toast';
import {moveFavorite} from './liveFavorites';
import {hasReminder, toggleHiddenChannel, toggleReminder, useHiddenChannelIds, useRecentChannelIds, useReminders} from './liveExtras';

import {fold} from './robot';
import type {LiveChannel} from './api';
import {toggleFavorite, useFavoriteIds} from './liveFavorites';
import {PUBLIC_SOURCE, clockLabel, useLastPlayed, useLiveChannels, useLiveState, useNowNext} from './liveChannels';
import {setGroupHidden, useIptvConfig} from './iptvStore';
import {IptvSettingsDialog} from './IptvSettingsDialog';
import {useGuide} from './liveChannels';

const GuideDialog = lazy(() => import('./LiveExtrasDialogs').then(m => ({default: m.GuideDialog})));
const MultiViewDialog = lazy(() => import('./LiveExtrasDialogs').then(m => ({default: m.MultiViewDialog})));

export {useLiveChannels} from './liveChannels';

/** Plays a channel; `list` is what the remote's channel up / down steps through. */
export type PlayChannel = (channel: LiveChannel, list: LiveChannel[]) => void;

/** Order of the public list's categories; the user's own groups follow alphabetically. */
const GROUP_ORDER = [MATCH_GROUP, 'Genel', 'Haber', 'Spor', 'Film ve dizi', 'Çocuk', 'Belgesel', 'Müzik', 'Ekonomi', 'Dini', 'Eğitim', 'Meclis'];
const BOS_ACIKLAMA = ozellikVar('iptv')
  ? 'Kendi IPTV listeni ekleyebilir ya da herkese açık kanalları açabilirsin.'
  : 'Şu an yayında olan kanal bulunamadı. Biraz sonra yeniden dene.';
/** Cards drawn at once; big subscription lists have thousands of channels. */
const PAGE = 120;

/** Son seçilen liste ve grup bu cihazda hatırlanır (sayfaya dönünce aynı süzgeç). */
const FILTER_KEY = 'ozgurce.live.filter';
function readSavedFilter(): {source: string; group: string} {
  try {
    const raw = JSON.parse(localStorage.getItem(FILTER_KEY) ?? 'null') as {source?: unknown; group?: unknown} | null;
    return {
      source: typeof raw?.source === 'string' ? raw.source : 'all',
      group: typeof raw?.group === 'string' ? raw.group : 'all',
    };
  } catch {
    return {source: 'all', group: 'all'};
  }
}

/** Kimlikten kanala hızlı erişim (favoriler / son izlenenler her çizimde tüm listeyi taramasın). */
function useChannelIndex(channels: LiveChannel[]): Map<string, LiveChannel> {
  return useMemo(() => new Map(channels.map(c => [c.id, c])), [channels]);
}

function pickChannels(ids: readonly string[], index: Map<string, LiveChannel>): LiveChannel[] {
  return ids.map(id => index.get(id)).filter((c): c is LiveChannel => Boolean(c));
}

function sortedGroups(channels: LiveChannel[], hidden: string[]): string[] {
  const present = new Set(channels.map(c => c.group));
  if (channels.some(c => !hidden.includes(c.group) && isMatchChannel(c))) present.add(MATCH_GROUP);
  hidden.forEach(g => present.delete(g));
  const known = GROUP_ORDER.filter(g => present.has(g));
  const rest = [...present].filter(g => !GROUP_ORDER.includes(g)).sort((a, b) => a.localeCompare(b, 'tr'));
  return [...known, ...rest];
}

/** "Şimdi / sonra" from the guide, when the channel has one. */
function NowNextInfo({channelId, channelName}: {channelId: string; channelName: string}) {
  const info = useNowNext(channelId);
  const reminders = useReminders();
  const showToast = useToast();
  if (!info) return null;
  const next = info.next;
  const isSet = next ? hasReminder(reminders, channelId, next.start) : false;
  return (
    <VStack gap={1}>
      {info.now && (
        <>
          <Text type="supporting" maxLines={1}>
            {info.now.title || 'Program'}
          </Text>
          <ProgressBar label={`${info.now.title} ne kadar ilerledi`} isLabelHidden value={info.progress} max={100} />
        </>
      )}
      {next && (
        <HStack gap={1} vAlign="center" justify="between">
          <Text type="supporting" color="secondary" maxLines={1}>
            {`Sonra ${clockLabel(next.start)} · ${next.title}`}
          </Text>
          <IconButton
            label={isSet ? 'Hatırlatıcıyı kaldır' : 'Başlamadan 5 dakika önce hatırlat'}
            tooltip={isSet ? 'Hatırlatıcıyı kaldır' : 'Başlamadan 5 dk önce hatırlat'}
            variant="ghost"
            size="sm"
            icon={isSet ? <BellRinging weight="fill" /> : <Bell />}
            onClick={() => {
              const on = toggleReminder({channelId, channelName, title: next.title || 'Program', start: next.start});
              showToast({
                body: on ? `${clockLabel(next.start)} · ${next.title}: 5 dakika önce hatırlatılacak` : 'Hatırlatıcı kaldırıldı',
                uniqueID: 'live-reminder',
              });
            }}
          />
        </HStack>
      )}
    </VStack>
  );
}

export const ChannelCard = memo(function ChannelCard({
  channel,
  width,
  isFavorite,
  isHidden = false,
  canMove = false,
  onPlay,
}: {
  channel: LiveChannel;
  width?: number;
  isFavorite: boolean;
  /** Gizlenmiş kanal ("Gizlenenler" açıkken görünür). */
  isHidden?: boolean;
  /** Favoriler sekmesi: kanalı sola / sağa taşıma düğmeleri. */
  canMove?: boolean;
  onPlay: (channel: LiveChannel) => void;
}) {
  const logo = channelLogo(channel);
  const [logoFailed, setLogoFailed] = useState(false);
  return (
    <ClickableCard
      data-card=""
      label={`${channel.name} canlı izle`}
      padding={0}
      width={width}
      onClick={() => onPlay(channel)}>
      <VStack gap={0}>
        <AspectRatio ratio={16 / 9} fit="contain">
          {logo && !logoFailed ? (
            <img src={logo} alt="" loading="lazy" decoding="async" onError={() => setLogoFailed(true)} />
          ) : (
            <Center>
              <Icon icon={Broadcast} size="lg" color="tertiary" />
            </Center>
          )}
        </AspectRatio>
        <VStack gap={2} padding={3}>
          <Text weight="semibold" maxLines={1}>
            {channel.name}
          </Text>
          <NowNextInfo channelId={channel.id} channelName={channel.name} />
          <HStack gap={2} vAlign="center" justify="between">
            <Text type="supporting" color="secondary" maxLines={1}>
              {[channel.chno != null ? String(channel.chno) : null, channel.group, channel.quality].filter(Boolean).join(' • ')}
            </Text>
            <HStack gap={1} vAlign="center">
              {channel.isPartTime && <Token label="Saatli" size="sm" />}
              {canMove && (
                <>
                  <IconButton label="Sola taşı" tooltip="Sola taşı" variant="ghost" size="sm" icon={<CaretLeft />} onClick={() => moveFavorite(channel.id, -1)} />
                  <IconButton label="Sağa taşı" tooltip="Sağa taşı" variant="ghost" size="sm" icon={<CaretRight />} onClick={() => moveFavorite(channel.id, 1)} />
                </>
              )}
              {!canMove && (
                <IconButton
                  label={isHidden ? 'Kanalı yeniden göster' : 'Kanalı gizle'}
                  tooltip={isHidden ? 'Yeniden göster' : 'Gizle'}
                  variant="ghost"
                  size="sm"
                  icon={isHidden ? <Eye /> : <EyeSlash />}
                  onClick={() => toggleHiddenChannel(channel.id)}
                />
              )}
              <IconButton
                label={isFavorite ? 'Favorilerden çıkar' : 'Favorilere ekle'}
                tooltip={isFavorite ? 'Favorilerden çıkar' : 'Favorilere ekle'}
                variant="ghost"
                size="sm"
                icon={<Star weight={isFavorite ? 'fill' : 'regular'} />}
                onClick={() => toggleFavorite(channel.id)}
              />
            </HStack>
          </HStack>
        </VStack>
      </VStack>
    </ClickableCard>
  );
});

/** Lists that failed while others loaded. */
function ListErrors() {
  const config = useIptvConfig();
  const {errors} = useLiveState();
  const entries = Object.entries(errors);
  if (entries.length === 0) return null;
  const name = (id: string) => (id === PUBLIC_SOURCE ? 'Herkese açık liste' : config.lists.find(l => l.id === id)?.name ?? 'Liste');
  return (
    <VStack gap={2}>
      {entries.map(([id, msg]) => (
        <Banner key={id} status="warning" title={`${name(id)} açılmadı`} description={msg} collapsible={false} />
      ))}
    </VStack>
  );
}

/** Desktop "Canlı TV" page: search, list and group filters, the channel grid. */
export function LiveTv({onPlay, matches, onMatchesChange}: {onPlay: PlayChannel; matches: boolean; onMatchesChange: (value: boolean) => void}) {
  const {channels, isLoading, error, reload} = useLiveChannels();
  const config = useIptvConfig();
  const favoriteIds = useFavoriteIds();
  const last = useLastPlayed();
  const [tab, setTab] = useState(() => (favoriteIds.length > 0 ? 'fav' : 'all'));
  const [saved] = useState(readSavedFilter);
  const [group, setGroup] = useState(saved.group === MATCH_GROUP ? 'all' : saved.group);
  const [source, setSource] = useState(saved.source);
  const [filter, setFilter] = useState('');
  // Binlerce kanalda yazarken giriş takılmasın: süzme bir sonraki boş karede yapılır.
  const deferredFilter = useDeferredValue(filter);
  useEffect(() => {
    try {
      localStorage.setItem(FILTER_KEY, JSON.stringify({source, group}));
    } catch {
      /* depolama kapalıysa hatırlanmaz */
    }
  }, [source, group]);
  const [shown, setShown] = useState(PAGE);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [isGuideOpen, setIsGuideOpen] = useState(false);
  const [isMultiOpen, setIsMultiOpen] = useState(false);
  const hasGuide = Object.keys(useGuide()).length > 0;
  const hiddenIds = useHiddenChannelIds();
  const [showHidden, setShowHidden] = useState(false);
  useEffect(() => {
    if (matches) {
      setFilter('');
      setShowHidden(false);
      setGroup('all');
      setShown(PAGE);
    }
  }, [matches]);
  useEffect(() => {
    if (hiddenIds.length === 0) setShowHidden(false);
  }, [hiddenIds.length]);
  const recentIds = useRecentChannelIds();
  const channelIndex = useChannelIndex(channels);
  const recent = useMemo(() => pickChannels([...recentIds].reverse(), channelIndex).slice(0, 8), [recentIds, channelIndex]);

  const hidden = config.hiddenGroups;
  // Kaldırılmış bir liste hatırlanmışsa "Tüm listeler"e düş (yoksa ekran boş kalırdı).
  const sourceExists =
    source === 'all' || (source === PUBLIC_SOURCE ? config.showPublic : config.lists.some(l => l.id === source));
  const activeSource = sourceExists && !matches ? source : 'all';
  const inSource = useMemo(
    () => (activeSource === 'all' ? channels : channels.filter(c => (c.source || PUBLIC_SOURCE) === activeSource)),
    [channels, activeSource],
  );
  const groups = useMemo(() => sortedGroups(inSource, hidden), [inSource, hidden]);
  // Favoriler kullanıcının sırasıyla (yıldızlanma sırası; oklarla değiştirilir).
  const favorites = useMemo(() => pickChannels(favoriteIds, channelIndex), [channelIndex, favoriteIds]);
  const favoriteSet = useMemo(() => new Set(favoriteIds), [favoriteIds]);
  const hiddenSet = useMemo(() => new Set(hiddenIds), [hiddenIds]);

  // Son favori çıkarılınca (ya da favoriler henüz yüklenmemişken) "Favoriler" sekmesi kaybolur: "Tümü"ne düş.
  const activeTab = matches || (tab === 'fav' && favorites.length === 0) ? 'all' : tab;
  useEffect(() => {
    if (tab === 'fav' && favorites.length === 0 && channels.length > 0 && !isLoading) setTab('all');
  }, [tab, favorites.length, channels.length, isLoading]);

  // Hatırlanan grup artık yoksa (liste değişti / grup gizlendi) "Tüm gruplar" geçerli olsun.
  const activeGroup = matches ? MATCH_GROUP : groups.includes(group) ? group : 'all';
  const matchesSelected = activeGroup === MATCH_GROUP && activeTab === 'all';
  const visible = useMemo(() => {
    const needle = fold(deferredFilter.trim());
    const hiddenGroupSet = new Set(hidden);
    const pool =
      activeTab === 'fav'
        ? favorites.filter(c => activeSource === 'all' || (c.source || PUBLIC_SOURCE) === activeSource)
        : inSource;
    return pool.filter(
      c =>
        (activeTab === 'fav' || (!hiddenGroupSet.has(c.group) && hiddenSet.has(c.id) === showHidden)) &&
        (activeGroup === 'all' || (activeGroup === MATCH_GROUP ? isMatchChannel(c) : c.group === activeGroup)) &&
        (!needle || fold(c.name).includes(needle) || (c.chno != null && String(c.chno) === needle)),
    );
  }, [inSource, favorites, activeSource, activeTab, activeGroup, deferredFilter, hidden, hiddenSet, showHidden]);
  // Sabit geri çağrı: memo'lu kanal kartları her tuş vuruşunda yeniden çizilmesin.
  const playFromVisible = useCallback((channel: LiveChannel) => onPlay(channel, visible), [onPlay, visible]);

  const sourceOptions = [
    {value: 'all', label: 'Tüm listeler'},
    ...config.lists.map(l => ({value: l.id, label: l.name})),
    ...(config.showPublic ? [{value: PUBLIC_SOURCE, label: 'Herkese açık'}] : []),
  ];
  const settings = isSettingsOpen && <IptvSettingsDialog onClose={() => setIsSettingsOpen(false)} />;

  if (isLoading && channels.length === 0) {
    return (
      <Center padding={10}>
        <Spinner
          size="lg"
          label={
            config.showPublic
              ? 'Kanallar getiriliyor ve yayında olanlar denetleniyor (yarım dakika sürebilir)…'
              : 'Kanallar getiriliyor…'
          }
        />
      </Center>
    );
  }

  if (channels.length === 0) {
    return (
      <>
        <EmptyState
          icon={<Icon icon={error ? WarningCircle : Broadcast} size="lg" />}
          title={error ? 'Kanal listesi alınamadı' : 'Henüz kanal yok'}
          description={error ?? BOS_ACIKLAMA}
          actions={
            <HStack gap={2}>
              {ozellikVar('iptv') && <Button label="Listeleri yönet" variant="primary" onClick={() => setIsSettingsOpen(true)} />}
              {(error || !ozellikVar('iptv')) && <Button label="Tekrar dene" onClick={reload} />}
            </HStack>
          }
        />
        {settings}
      </>
    );
  }

  return (
    <VStack gap={5}>
      <HStack gap={3} vAlign="center" wrap="wrap">
        <StackItem size="fill">
          <TextInput
            label="Kanal ara"
            isLabelHidden
            type="search"
            placeholder="Kanal adı ya da numarası…"
            value={filter}
            onChange={v => {
              setFilter(v);
              setShown(PAGE);
            }}
            startIcon="search"
            hasClear
          />
        </StackItem>
        {!matches && sourceOptions.length > 2 && (
          <Selector
            label="Liste"
            isLabelHidden
            width={190}
            options={sourceOptions}
            value={activeSource}
            onChange={v => {
              setSource(v ?? 'all');
              setGroup('all');
              setShown(PAGE);
            }}
          />
        )}
        {!matches && <Selector
          label="Grup"
          isLabelHidden
          width={200}
          hasSearch={groups.length > 12}
          options={[{value: 'all', label: 'Tüm gruplar'}, ...groups.filter(g => g !== MATCH_GROUP).map(g => ({value: g, label: g}))]}
          value={activeGroup}
          onChange={v => {
            setGroup(v ?? 'all');
            setShown(PAGE);
          }}
        />}
        {/* Gizlenen grup yalnız “Listeler”den geri açılır. */}
        {ozellikVar('iptv') && activeGroup !== 'all' && activeGroup !== MATCH_GROUP && (
          <Button
            label="Bu grubu gizle"
            variant="ghost"
            onClick={() => {
              setGroupHidden(activeGroup, true);
              setGroup('all');
            }}
          />
        )}
        {hiddenIds.length > 0 && activeTab !== 'fav' && (
          <Button
            label={showHidden ? 'Gizlenenleri kapat' : `Gizlenenler (${hiddenIds.length})`}
            variant={showHidden ? 'secondary' : 'ghost'}
            icon={<Icon icon={showHidden ? Eye : EyeSlash} />}
            onClick={() => setShowHidden(v => !v)}
          />
        )}
        {last && (
          <Button
            label={`Son kanal: ${last.channel.name}`}
            variant="ghost"
            icon={<Icon icon={ArrowCounterClockwise} />}
            onClick={() => onPlay(last.channel, last.list)}
          />
        )}
        {hasGuide && <Button label="Rehber" variant="ghost" icon={<Icon icon={CalendarBlank} />} onClick={() => setIsGuideOpen(true)} />}
        {channels.length >= 2 && (
          <Button label="Çoklu ekran" variant="ghost" icon={<Icon icon={SquaresFour} />} onClick={() => setIsMultiOpen(true)} />
        )}
        {ozellikVar('iptv') && (
          <Button label="Listeler" variant="secondary" icon={<Icon icon={ListPlus} />} onClick={() => setIsSettingsOpen(true)} />
        )}
        <Suspense fallback={null}>
          {isGuideOpen && (
            <GuideDialog
              channels={visible}
              onPlay={channel => {
                setIsGuideOpen(false);
                onPlay(channel, visible);
              }}
              onClose={() => setIsGuideOpen(false)}
            />
          )}
          {isMultiOpen && (
            <MultiViewDialog
              channels={channels}
              initial={(favorites.length >= 2 ? favorites : visible).slice(0, 4)}
              onOpenChannel={channel => {
                setIsMultiOpen(false);
                onPlay(channel, channels);
              }}
              onClose={() => setIsMultiOpen(false)}
            />
          )}
        </Suspense>
        <Button label="Yenile" variant="ghost" isLoading={isLoading} onClick={reload} />
      </HStack>
      <TabList
        value={matchesSelected ? 'matches' : activeTab}
        onChange={v => {
          if (v === 'matches') {
            setTab('all');
            setSource('all');
            onMatchesChange(true);
            setShowHidden(false);
            setFilter('');
          } else {
            setTab(v);
            if (matches) onMatchesChange(false);
          }
          setShown(PAGE);
        }}
        hasDivider>
        {favorites.length > 0 && <Tab value="fav" label={`Favoriler (${favorites.length})`} />}
        <Tab value="all" label={`Tümü (${channels.length})`} />
        <Tab value="matches" label="Canlı Maç İzle" />
      </TabList>
      <ListErrors />
      {!matchesSelected && recent.length > 1 && (
        <HStack gap={2} vAlign="center" wrap="wrap">
          <Text type="supporting" color="secondary">
            Son izlenenler:
          </Text>
          {recent.map(c => (
            <Button key={c.id} label={c.name} variant="secondary" size="sm" onClick={() => onPlay(c, channels)} />
          ))}
        </HStack>
      )}
      {visible.length === 0 ? (
        <EmptyState
          isCompact
          title="Kanal yok"
          description={activeTab === 'fav' ? 'Kanal kartındaki yıldızla favori ekleyebilirsin.' : 'Bu filtreye uyan kanal bulunamadı.'}
        />
      ) : (
        <VStack gap={4}>
          <Grid columns={{minWidth: 164, max: 6}} gap={3}>
            {visible.slice(0, shown).map(c => (
              <ChannelCard
                key={c.id + c.url}
                channel={c}
                isFavorite={favoriteSet.has(c.id)}
                isHidden={hiddenSet.has(c.id)}
                canMove={activeTab === 'fav' && !filter}
                onPlay={playFromVisible}
              />
            ))}
          </Grid>
          {visible.length > shown && (
            <HStack hAlign="center">
              <Button
                label={`Daha fazla göster (${visible.length - shown} kanal daha)`}
                variant="secondary"
                onClick={() => setShown(n => n + PAGE * 2)}
              />
            </HStack>
          )}
        </VStack>
      )}
      <Text type="supporting" color="secondary">
        Herkese açık kanallar iptv-org listesinden gelir; yalnızca şifresiz yayın yapan ve şu an açılabilenler gösterilir.
        {ozellikVar('iptv') && ' Kendi listen ancak senin aboneliğinle açılır.'}
        {!hasNoHover && ' Oynatıcıda rakamlarla kanal numarasına, Backspace ile son kanala geçebilirsin.'}
      </Text>
      {settings}
    </VStack>
  );
}

/** TV layout: one row per group. */
/** TV'de bir grup satırında çizilen kanal sayısı; arama sonuçlarında sınır daha yüksek. */
const ROW_LIMIT = 60;
const SEARCH_LIMIT = 400;
/** TV'de ilk çizilen grup satırı sayısı; büyük abonelik listelerinde yüzlerce grup olabilir. */
const GROUP_STEP = 8;

export function LiveTvRows({onPlay, cardWidth}: {onPlay: PlayChannel; cardWidth: number}) {
  const {channels, isLoading, error, reload} = useLiveChannels();
  const config = useIptvConfig();
  const favoriteIds = useFavoriteIds();
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [filter, setFilter] = useState('');
  const [groupLimit, setGroupLimit] = useState(GROUP_STEP);
  const [expanded, setExpanded] = useState<Record<string, true>>({});
  const settings = isSettingsOpen && <IptvSettingsDialog onClose={() => setIsSettingsOpen(false)} />;
  const channelIndex = useChannelIndex(channels);
  const favoriteSet = useMemo(() => new Set(favoriteIds), [favoriteIds]);
  const deferredFilter = useDeferredValue(filter);
  const rows = useMemo(() => {
    const hiddenGroupSet = new Set(config.hiddenGroups);
    const visible = channels.filter(c => !hiddenGroupSet.has(c.group));
    // Arama: ad ya da kanal numarası; sonuçlar tek satırda.
    const needle = fold(deferredFilter.trim());
    if (needle) {
      const found = visible.filter(c => fold(c.name).includes(needle) || (c.chno != null && String(c.chno) === needle));
      return found.length > 0 ? [{group: `“${deferredFilter.trim()}” için ${found.length} kanal`, items: found, limit: SEARCH_LIMIT}] : [];
    }
    // Kanalları tek geçişte gruplara ayır (grup başına tüm listeyi taramak yerine).
    const byGroup = new Map<string, LiveChannel[]>();
    for (const c of visible) {
      const list = byGroup.get(c.group);
      if (list) list.push(c);
      else byGroup.set(c.group, [c]);
    }
    return [
      // Favoriler kullanıcının sırasıyla (masaüstündeki gibi).
      {
        group: 'Favoriler',
        items: pickChannels(favoriteIds, channelIndex),
      },
      ...sortedGroups(visible, config.hiddenGroups).map(g => ({
        group: g,
        items: g === MATCH_GROUP ? visible.filter(isMatchChannel) : byGroup.get(g) ?? [],
      })),
    ].filter(r => r.items.length > 0);
  }, [channels, channelIndex, favoriteIds, config.hiddenGroups, deferredFilter]);
  // Satır başına sabit oynatma geri çağrısı: memo'lu kartlar arama dışı güncellemelerde yeniden çizilmesin.
  const rowPlayers = useMemo(
    () => new Map(rows.map(r => [r.items, (ch: LiveChannel) => onPlay(ch, r.items)] as const)),
    [rows, onPlay],
  );

  if (isLoading && channels.length === 0) {
    return (
      <Center padding={10}>
        <Spinner size="xl" label="Kanallar denetleniyor…" />
      </Center>
    );
  }
  if (channels.length === 0) {
    return (
      <>
        <EmptyState
          icon={<Icon icon={error ? WarningCircle : Broadcast} size="lg" />}
          title={error ? 'Kanal listesi alınamadı' : 'Henüz kanal yok'}
          description={error ?? BOS_ACIKLAMA}
          actions={
            <HStack gap={2}>
              {ozellikVar('iptv') && <Button label="Listeleri yönet" variant="primary" onClick={() => setIsSettingsOpen(true)} />}
              {(error || !ozellikVar('iptv')) && <Button label="Tekrar dene" onClick={reload} />}
            </HStack>
          }
        />
        {settings}
      </>
    );
  }
  const shownRows = rows.slice(0, groupLimit);
  const playRow = (items: LiveChannel[]) => rowPlayers.get(items) ?? ((ch: LiveChannel) => onPlay(ch, items));
  return (
    <VStack gap={6}>
      <HStack gap={3} vAlign="center" wrap="wrap">
        <StackItem size="fill">
          <TextInput
            label="Kanal ara"
            isLabelHidden
            type="search"
            size="lg"
            placeholder="Kanal adı ya da numarası…"
            value={filter}
            onChange={v => {
              setFilter(v);
              setGroupLimit(GROUP_STEP);
            }}
            startIcon="search"
            hasClear
          />
        </StackItem>
        {ozellikVar('iptv') && <Button label="IPTV listeleri" variant="secondary" icon={<Icon icon={ListPlus} />} onClick={() => setIsSettingsOpen(true)} />}
        <Button label="Yenile" variant="ghost" isLoading={isLoading} onClick={reload} />
      </HStack>
      <ListErrors />
      {settings}
      {rows.length === 0 && <EmptyState isCompact title="Kanal yok" description="Bu aramaya uyan kanal bulunamadı." />}
      {shownRows.map(row => {
        const limit = 'limit' in row && typeof row.limit === 'number' ? row.limit : ROW_LIMIT;
        const isExpanded = Boolean(expanded[row.group]);
        const items = isExpanded ? row.items : row.items.slice(0, limit);
        const rest = row.items.length - items.length;
        return (
          <VStack key={row.group} gap={3}>
            <Heading level={2}>{row.group}</Heading>
            <Grid columns={{minWidth: cardWidth, max: 10}} gap={3}>
              {items.map(c => (
                <ChannelCard
                  key={c.id + c.url}
                  channel={c}
                  isFavorite={favoriteSet.has(c.id)}
                  onPlay={playRow(row.items)}
                />
              ))}
            </Grid>
            {/* Sınırın ötesindeki kanallar kumandayla da açılabilsin (yalnız arama değil). */}
            {rest > 0 && (
              <HStack hAlign="center">
                <Button
                  label={`Tümünü göster (${rest} kanal daha)`}
                  variant="secondary"
                  size="lg"
                  onClick={() => setExpanded(e => ({...e, [row.group]: true}))}
                />
              </HStack>
            )}
          </VStack>
        );
      })}
      {rows.length > shownRows.length && (
        <HStack hAlign="center">
          <Button
            label={`Daha fazla grup göster (${rows.length - shownRows.length} grup daha)`}
            variant="secondary"
            size="lg"
            onClick={() => setGroupLimit(n => n + GROUP_STEP)}
          />
        </HStack>
      )}
    </VStack>
  );
}
