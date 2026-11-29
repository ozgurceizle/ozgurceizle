import {memo, useCallback, useEffect, useMemo, useState} from 'react';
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
import {Broadcast, Star, WarningCircle} from '@phosphor-icons/react';

import {api, errorText} from './api';
import type {LiveChannel} from './api';
import {toggleFavorite, useFavoriteIds} from './liveFavorites';

/** Plays a channel; `list` is what the remote's channel up / down steps through. */
export type PlayChannel = (channel: LiveChannel, list: LiveChannel[]) => void;

/** Order of the category tabs; anything else falls under "Genel". */
const GROUP_ORDER = ['Genel', 'Haber', 'Spor', 'Film ve dizi', 'Çocuk', 'Belgesel', 'Müzik', 'Ekonomi', 'Dini', 'Eğitim', 'Meclis'];

let cache: LiveChannel[] | null = null;

/** Channel list, loaded once per session (the backend caches it for an hour). */
export function useLiveChannels() {
  const [channels, setChannels] = useState<LiveChannel[]>(cache ?? []);
  const [isLoading, setIsLoading] = useState(cache === null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (forceRefresh: boolean) => {
    setIsLoading(true);
    setError(null);
    try {
      const list = await api.liveChannels(forceRefresh);
      cache = list;
      setChannels(list);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (cache === null) void load(false);
  }, [load]);

  return {channels, isLoading, error, reload: () => void load(true)};
}

export const ChannelCard = memo(function ChannelCard({
  channel,
  width,
  isFavorite,
  onPlay,
}: {
  channel: LiveChannel;
  width?: number;
  isFavorite: boolean;
  onPlay: (channel: LiveChannel) => void;
}) {
  const [logoFailed, setLogoFailed] = useState(false);
  return (
    <ClickableCard label={`${channel.name} canlı izle`} padding={0} width={width} onClick={() => onPlay(channel)}>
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
        <VStack gap={1} padding={3}>
          <Text weight="semibold" maxLines={1}>
            {channel.name}
          </Text>
          <HStack gap={2} vAlign="center" justify="between">
            <Text type="supporting" color="secondary" maxLines={1}>
              {[channel.group, channel.quality].filter(Boolean).join(' • ')}
            </Text>
            <HStack gap={1} vAlign="center">
              {channel.isPartTime && <Token label="Saatli" size="sm" />}
              <IconButton
                label={isFavorite ? 'Favorilerden çıkar' : 'Favorilere ekle'}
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

/** Desktop "Canlı TV" page: category tabs, a name filter and the channel grid. */
export function LiveTv({onPlay}: {onPlay: PlayChannel}) {
  const {channels, isLoading, error, reload} = useLiveChannels();
  const favoriteIds = useFavoriteIds();
  const favorites = useMemo(() => channels.filter(c => favoriteIds.includes(c.id)), [channels, favoriteIds]);
  const [group, setGroup] = useState(() => (favoriteIds.length > 0 ? 'fav' : 'all'));
  const [filter, setFilter] = useState('');

  const groups = useMemo(() => {
    const present = new Set(channels.map(c => c.group));
    return GROUP_ORDER.filter(g => present.has(g));
  }, [channels]);

  const visible = useMemo(() => {
    const needle = filter.trim().toLocaleLowerCase('tr-TR');
    return channels.filter(
      c =>
        (group === 'all' || (group === 'fav' ? favoriteIds.includes(c.id) : c.group === group)) &&
        (!needle || c.name.toLocaleLowerCase('tr-TR').includes(needle)),
    );
  }, [channels, group, filter, favoriteIds]);

  if (isLoading && channels.length === 0) {
    return (
      <Center padding={10}>
        <Spinner size="lg" label="Kanallar getiriliyor ve yayında olanlar denetleniyor (yarım dakika sürebilir)…" />
      </Center>
    );
  }

  if (error && channels.length === 0) {
    return (
      <EmptyState
        icon={<Icon icon={WarningCircle} size="lg" />}
        title="Kanal listesi alınamadı"
        description={error}
        actions={<Button label="Tekrar dene" onClick={reload} />}
      />
    );
  }

  return (
    <VStack gap={5}>
      <HStack gap={3} vAlign="center">
        <StackItem size="fill">
          <TextInput
            label="Kanal ara"
            isLabelHidden
            type="search"
            placeholder="Kanal adı…"
            value={filter}
            onChange={setFilter}
            startIcon="search"
            hasClear
          />
        </StackItem>
        <Button label="Listeyi yenile" variant="ghost" isLoading={isLoading} onClick={reload} />
      </HStack>
      <TabList value={group} onChange={setGroup} hasDivider>
        {favorites.length > 0 && <Tab value="fav" label={`Favoriler (${favorites.length})`} />}
        <Tab value="all" label={`Tümü (${channels.length})`} />
        {groups.map(g => (
          <Tab key={g} value={g} label={g} />
        ))}
      </TabList>
      {visible.length === 0 ? (
        <EmptyState
          isCompact
          title="Kanal yok"
          description={group === 'fav' ? 'Kanal kartındaki yıldızla favori ekleyebilirsin.' : 'Bu filtreye uyan kanal bulunamadı.'}
        />
      ) : (
        <Grid columns={{minWidth: 200, max: 8}} gap={4}>
          {visible.map(c => (
            <ChannelCard
              key={c.id + c.url}
              channel={c}
              isFavorite={favoriteIds.includes(c.id)}
              onPlay={ch => onPlay(ch, visible)}
            />
          ))}
        </Grid>
      )}
      <Text type="supporting" color="secondary">
        Kanallar iptv-org'un herkese açık listesinden gelir; yalnızca şifresiz yayın yapan ve şu an açılabilenler gösterilir. Bazı
        yayınlar zaman zaman kapanabilir. “Saatli” kanallar günün her saati yayında olmayabilir.
      </Text>
    </VStack>
  );
}

/** TV layout: one row per category. */
export function LiveTvRows({onPlay, cardWidth}: {onPlay: PlayChannel; cardWidth: number}) {
  const {channels, isLoading, error, reload} = useLiveChannels();
  const favoriteIds = useFavoriteIds();
  const rows = useMemo(
    () =>
      [
        {group: 'Favoriler', items: channels.filter(c => favoriteIds.includes(c.id))},
        ...GROUP_ORDER.map(g => ({group: g, items: channels.filter(c => c.group === g)})),
      ].filter(r => r.items.length > 0),
    [channels, favoriteIds],
  );

  if (isLoading && channels.length === 0) {
    return (
      <Center padding={10}>
        <Spinner size="xl" label="Kanallar denetleniyor…" />
      </Center>
    );
  }
  if (error && channels.length === 0) {
    return (
      <EmptyState
        icon={<Icon icon={WarningCircle} size="lg" />}
        title="Kanal listesi alınamadı"
        description={error}
        actions={<Button label="Tekrar dene" onClick={reload} />}
      />
    );
  }
  return (
    <VStack gap={6}>
      {rows.map(row => (
        <VStack key={row.group} gap={3}>
          <Heading level={2}>{row.group}</Heading>
          <Grid columns={{minWidth: cardWidth, max: 10}} gap={3}>
            {row.items.map(c => (
              <ChannelCard
                key={c.id + c.url}
                channel={c}
                isFavorite={favoriteIds.includes(c.id)}
                onPlay={ch => onPlay(ch, row.items)}
              />
            ))}
          </Grid>
        </VStack>
      ))}
    </VStack>
  );
}
