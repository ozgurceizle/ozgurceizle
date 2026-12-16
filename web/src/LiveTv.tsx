import {Suspense, lazy, memo, useEffect, useMemo, useState} from 'react';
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
const GROUP_ORDER = ['Genel', 'Haber', 'Spor', 'Film ve dizi', 'Çocuk', 'Belgesel', 'Müzik', 'Ekonomi', 'Dini', 'Eğitim', 'Meclis'];
/** Cards drawn at once; big subscription lists have thousands of channels. */
const PAGE = 120;

function sortedGroups(channels: LiveChannel[], hidden: string[]): string[] {
  const present = new Set(channels.map(c => c.group));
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
  onMove,
  onPlay,
}: {
  channel: LiveChannel;
  width?: number;
  isFavorite: boolean;
  /** Gizlenmiş kanal ("Gizlenenler" açıkken görünür). */
  isHidden?: boolean;
  /** Favoriler sekmesi: kanalı sola / sağa taşı. */
  onMove?: (delta: -1 | 1) => void;
  onPlay: (channel: LiveChannel) => void;
}) {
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
          {channel.logo && !logoFailed ? (
            <img src={channel.logo} alt="" loading="lazy" decoding="async" onError={() => setLogoFailed(true)} />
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
              {onMove && (
                <>
                  <IconButton label="Sola taşı" tooltip="Sola taşı" variant="ghost" size="sm" icon={<CaretLeft />} onClick={() => onMove(-1)} />
                  <IconButton label="Sağa taşı" tooltip="Sağa taşı" variant="ghost" size="sm" icon={<CaretRight />} onClick={() => onMove(1)} />
                </>
              )}
              {!onMove && (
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
export function LiveTv({onPlay}: {onPlay: PlayChannel}) {
  const {channels, isLoading, error, reload} = useLiveChannels();
  const config = useIptvConfig();
  const favoriteIds = useFavoriteIds();
  const last = useLastPlayed();
  const [tab, setTab] = useState(() => (favoriteIds.length > 0 ? 'fav' : 'all'));
  const [group, setGroup] = useState('all');
  const [source, setSource] = useState('all');
  const [filter, setFilter] = useState('');
  const [shown, setShown] = useState(PAGE);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [isGuideOpen, setIsGuideOpen] = useState(false);
  const [isMultiOpen, setIsMultiOpen] = useState(false);
  const hasGuide = Object.keys(useGuide()).length > 0;
  const hiddenIds = useHiddenChannelIds();
  const [showHidden, setShowHidden] = useState(false);
  useEffect(() => {
    if (hiddenIds.length === 0) setShowHidden(false);
  }, [hiddenIds.length]);
  const recentIds = useRecentChannelIds();
  const recent = useMemo(
    () =>
      [...recentIds]
        .reverse()
        .map(id => channels.find(c => c.id === id))
        .filter((c): c is LiveChannel => Boolean(c))
        .slice(0, 8),
    [recentIds, channels],
  );

  const hidden = config.hiddenGroups;
  const inSource = useMemo(
    () => (source === 'all' ? channels : channels.filter(c => (c.source || PUBLIC_SOURCE) === source)),
    [channels, source],
  );
  const groups = useMemo(() => sortedGroups(inSource, hidden), [inSource, hidden]);
  // Favoriler kullanıcının sırasıyla (yıldızlanma sırası; oklarla değiştirilir).
  const favorites = useMemo(
    () => favoriteIds.map(id => channels.find(c => c.id === id)).filter((c): c is LiveChannel => Boolean(c)),
    [channels, favoriteIds],
  );

  // Son favori çıkarılınca (ya da favoriler henüz yüklenmemişken) "Favoriler" sekmesi kaybolur: "Tümü"ne düş.
  const activeTab = tab === 'fav' && favorites.length === 0 ? 'all' : tab;
  useEffect(() => {
    if (tab === 'fav' && favorites.length === 0 && channels.length > 0 && !isLoading) setTab('all');
  }, [tab, favorites.length, channels.length, isLoading]);

  const visible = useMemo(() => {
    const needle = fold(filter.trim());
    const pool = activeTab === 'fav' ? favorites.filter(c => source === 'all' || (c.source || PUBLIC_SOURCE) === source) : inSource;
    return pool.filter(
      c =>
        (activeTab === 'fav' || (!hidden.includes(c.group) && (showHidden ? hiddenIds.includes(c.id) : !hiddenIds.includes(c.id)))) &&
        (group === 'all' || c.group === group) &&
        (!needle || fold(c.name).includes(needle) || (c.chno != null && String(c.chno) === needle)),
    );
  }, [inSource, favorites, source, activeTab, group, filter, hidden, hiddenIds, showHidden]);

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
          description={error ?? 'Kendi IPTV listeni ekleyebilir ya da herkese açık kanalları açabilirsin.'}
          actions={
            <HStack gap={2}>
              <Button label="Listeleri yönet" variant="primary" onClick={() => setIsSettingsOpen(true)} />
              {error && <Button label="Tekrar dene" onClick={reload} />}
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
        {sourceOptions.length > 2 && (
          <Selector
            label="Liste"
            isLabelHidden
            width={190}
            options={sourceOptions}
            value={source}
            onChange={v => {
              setSource(v ?? 'all');
              setGroup('all');
              setShown(PAGE);
            }}
          />
        )}
        <Selector
          label="Grup"
          isLabelHidden
          width={200}
          hasSearch={groups.length > 12}
          options={[{value: 'all', label: 'Tüm gruplar'}, ...groups.map(g => ({value: g, label: g}))]}
          value={groups.includes(group) ? group : 'all'}
          onChange={v => {
            setGroup(v ?? 'all');
            setShown(PAGE);
          }}
        />
        {group !== 'all' && groups.includes(group) && (
          <Button
            label="Bu grubu gizle"
            variant="ghost"
            onClick={() => {
              setGroupHidden(group, true);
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
        <Button
          label="Listeler"
          variant="secondary"
          icon={<Icon icon={ListPlus} />}
          onClick={() => setIsSettingsOpen(true)}
        />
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
        value={activeTab}
        onChange={v => {
          setTab(v);
          setShown(PAGE);
        }}
        hasDivider>
        {favorites.length > 0 && <Tab value="fav" label={`Favoriler (${favorites.length})`} />}
        <Tab value="all" label={`Tümü (${channels.length})`} />
      </TabList>
      <ListErrors />
      {recent.length > 1 && (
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
          <Grid columns={{minWidth: 200, max: 8}} gap={4}>
            {visible.slice(0, shown).map(c => (
              <ChannelCard
                key={c.id + c.url}
                channel={c}
                isFavorite={favoriteIds.includes(c.id)}
                isHidden={hiddenIds.includes(c.id)}
                onMove={activeTab === 'fav' && !filter ? delta => moveFavorite(c.id, delta) : undefined}
                onPlay={ch => onPlay(ch, visible)}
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
        Kendi listen ancak senin aboneliğinle açılır. Oynatıcıda rakamlarla kanal numarasına, Backspace ile son kanala
        geçebilirsin.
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
  const rows = useMemo(() => {
    const visible = channels.filter(c => !config.hiddenGroups.includes(c.group));
    // Arama: ad ya da kanal numarası; sonuçlar tek satırda.
    const needle = fold(filter.trim());
    if (needle) {
      const found = visible.filter(c => fold(c.name).includes(needle) || (c.chno != null && String(c.chno) === needle));
      return found.length > 0 ? [{group: `“${filter.trim()}” için ${found.length} kanal`, items: found, limit: SEARCH_LIMIT}] : [];
    }
    return [
      // Favoriler kullanıcının sırasıyla (masaüstündeki gibi).
      {
        group: 'Favoriler',
        items: favoriteIds.map(id => channels.find(c => c.id === id)).filter((c): c is LiveChannel => Boolean(c)),
      },
      ...sortedGroups(visible, config.hiddenGroups).map(g => ({group: g, items: visible.filter(c => c.group === g)})),
    ].filter(r => r.items.length > 0);
  }, [channels, favoriteIds, config.hiddenGroups, filter]);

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
          description={error ?? 'Kendi IPTV listeni ekleyebilir ya da herkese açık kanalları açabilirsin.'}
          actions={
            <HStack gap={2}>
              <Button label="Listeleri yönet" variant="primary" onClick={() => setIsSettingsOpen(true)} />
              {error && <Button label="Tekrar dene" onClick={reload} />}
            </HStack>
          }
        />
        {settings}
      </>
    );
  }
  const shownRows = rows.slice(0, groupLimit);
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
        <Button label="IPTV listeleri" variant="secondary" icon={<Icon icon={ListPlus} />} onClick={() => setIsSettingsOpen(true)} />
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
                  isFavorite={favoriteIds.includes(c.id)}
                  onPlay={ch => onPlay(ch, row.items)}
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
