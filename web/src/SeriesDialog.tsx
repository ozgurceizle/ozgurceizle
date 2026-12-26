import {useEffect, useMemo, useState} from 'react';
import {Dialog, DialogHeader} from '@astryxdesign/core/Dialog';
import {HStack, StackItem, VStack} from '@astryxdesign/core/Stack';
import {Section} from '@astryxdesign/core/Section';
import {AspectRatio} from '@astryxdesign/core/AspectRatio';
import {Card} from '@astryxdesign/core/Card';
import {Center} from '@astryxdesign/core/Center';
import {Heading, Text} from '@astryxdesign/core/Text';
import {Token} from '@astryxdesign/core/Token';
import {Button} from '@astryxdesign/core/Button';
import {TabList, Tab} from '@astryxdesign/core/TabList';
import {List, ListItem} from '@astryxdesign/core/List';
import {Icon} from '@astryxdesign/core/Icon';
import {Spinner} from '@astryxdesign/core/Spinner';
import {Skeleton} from '@astryxdesign/core/Skeleton';
import {EmptyState} from '@astryxdesign/core/EmptyState';
import {useToast} from '@astryxdesign/core/Toast';
import {useMediaQuery} from '@astryxdesign/core/hooks';
import {CheckCircle, PlayCircle, Play, Star, Television} from '@phosphor-icons/react';

import {activeSources, api, episodeTitle, errorText, providerSummary} from './api';
import {useSettings} from './settings';
import type {EpisodeItem, MediaItem} from './api';
import {continueEpisode, episodeKey, remainingLabel, useHistoryEntry} from './history';
import {AddToListButton} from './ListMenu';
import {MetaInfo} from './MetaInfo';
import {markSeen} from './follow';

interface SeriesDialogProps {
  item: MediaItem;
  currentEpisodeUrl: string | null;
  onClose: () => void;
  onResolved: (item: MediaItem) => void;
  onPlayEpisode: (series: MediaItem, episode: EpisodeItem) => Promise<boolean>;
  onPlayWhole: (item: MediaItem) => Promise<void>;
}

export function SeriesDialog({
  item,
  currentEpisodeUrl,
  onClose,
  onResolved,
  onPlayEpisode,
  onPlayWhole,
}: SeriesDialogProps) {
  const showToast = useToast();
  const showSites = useSettings().showSiteNames;
  const sources = activeSources(item);
  const [isLoading, setIsLoading] = useState(item.episodes.length === 0);
  const [season, setSeason] = useState<string>('');
  const [pendingUrl, setPendingUrl] = useState<string | null>(null);
  // Telefonda afiş küçülür; yanındaki açıklama ve düğmeler dar sütuna sıkışmasın.
  const isNarrow = useMediaQuery('(max-width: 560px)', false);

  // Load seasons and episodes once per series URL.
  useEffect(() => {
    if (item.episodes.length > 0) return;
    let cancelled = false;
    setIsLoading(true);
    api
      .details(item)
      .then(details => {
        if (cancelled) return;
        const merged: MediaItem = details
          ? {
              ...details,
              poster: details.poster || item.poster,
              alternateMatches: details.alternateMatches.length ? details.alternateMatches : item.alternateMatches,
            }
          : {...item, episodes: []};
        onResolved(merged);
      })
      .catch(err => {
        if (!cancelled) showToast({body: `Bölümler alınamadı: ${errorText(err)}`, type: 'error'});
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item.url]);

  const episodes = useMemo(
    () => [...item.episodes].sort((a, b) => a.season - b.season || a.episode - b.episode),
    [item.episodes],
  );
  const seasons = useMemo(() => [...new Set(episodes.map(e => e.season))], [episodes]);

  // Opening the series page clears its "Yeni bölüm" mark.
  useEffect(() => {
    if (episodes.length > 0) markSeen(item, episodes);
  }, [item, episodes]);

  // Watch history: where to continue, matched against this provider's episode list.
  const history = useHistoryEntry(item);
  const resume = useMemo(() => {
    const target = continueEpisode(history);
    if (!target) return null;
    const episode = episodes.find(e => episodeKey(e) === episodeKey(target.episode));
    return episode ? {episode, progress: target.progress} : null;
  }, [history, episodes]);

  useEffect(() => {
    if (seasons.length === 0) return;
    const current = episodes.find(e => e.url === currentEpisodeUrl);
    const wanted = String(current?.season ?? resume?.episode.season ?? seasons[0]);
    setSeason(prev => (prev && seasons.includes(Number(prev)) ? prev : wanted));
  }, [seasons, episodes, currentEpisodeUrl, resume]);

  const seasonEpisodes = useMemo(() => episodes.filter(e => String(e.season) === season), [episodes, season]);

  const play = async (ep: EpisodeItem) => {
    if (pendingUrl === ep.url) return; // çift tıklamada aynı bölüm iki kez açılmasın
    setPendingUrl(ep.url);
    try {
      await onPlayEpisode(item, ep);
    } finally {
      setPendingUrl(prev => (prev === ep.url ? null : prev));
    }
  };

  const playFirst = async () => {
    if (episodes.length > 0) {
      await play(episodes[0]);
      return;
    }
    if (pendingUrl === item.url) return;
    setPendingUrl(item.url);
    try {
      await onPlayWhole(item);
    } finally {
      setPendingUrl(prev => (prev === item.url ? null : prev));
    }
  };

  const subtitle = isLoading
    ? 'Sezonlar yükleniyor…'
    : `${seasons.length} sezon • ${episodes.length} bölüm • ${providerSummary(item)}`;

  return (
    <Dialog isOpen onOpenChange={open => !open && onClose()} width={960} maxHeight="88dvh">
      <DialogHeader title={item.title} subtitle={subtitle} onOpenChange={open => !open && onClose()} />
      <Section variant="transparent" paddingInline={isNarrow ? 4 : 6} paddingBlockStart={5} paddingBlockEnd={6}>
        <VStack gap={6}>
          <HStack gap={isNarrow ? 4 : 6} vAlign="start">
            <VStack width={isNarrow ? 96 : 176}>
              <Card padding={0}>
                <AspectRatio ratio={2 / 3} fit="cover">
                  {item.poster ? (
                    <img src={item.poster} alt={item.title} />
                  ) : (
                    <Center>
                      <Icon icon={Television} size="lg" color="tertiary" />
                    </Center>
                  )}
                </AspectRatio>
              </Card>
            </VStack>
            <StackItem size="fill">
              <VStack gap={4}>
                <HStack gap={2} wrap="wrap">
                  <Token label="Dizi" size="sm" color="purple" />
                  {item.year && <Token label={item.year} size="sm" />}
                  {item.rating && <Token label={item.rating} size="sm" color="yellow" icon={<Icon icon={Star} />} />}
                  {showSites && sources.length > 0 ? (
                    <>
                      <Token label={sources[0].providerName} size="sm" color="blue" />
                      {sources.slice(1).map(m => (
                        <Token key={m.url} label={`+ ${m.providerName}`} size="sm" />
                      ))}
                    </>
                  ) : (
                    <Token label={providerSummary(item)} size="sm" color="blue" />
                  )}
                </HStack>
                {item.description ? (
                  <Text color="secondary" maxLines={5}>
                    {item.description}
                  </Text>
                ) : isLoading ? (
                  <VStack gap={2}>
                    <Skeleton height={14} />
                    <Skeleton height={14} width="85%" />
                    <Skeleton height={14} width="60%" />
                  </VStack>
                ) : null}
                <MetaInfo item={item} showDescription={!item.description && !isLoading} />
                <HStack gap={2} wrap="wrap">
                  {resume && (
                    <Button
                      label={`Devam et: ${episodeTitle(resume.episode)}`}
                      variant="primary"
                      size="lg"
                      icon={<Icon icon={Play} />}
                      isLoading={pendingUrl === resume.episode.url}
                      onClick={() => void play(resume.episode)}
                    />
                  )}
                  <Button
                    label={
                      episodes.length > 0
                        ? `${resume ? 'Baştan başla: ' : ''}${episodeTitle(episodes[0])}${resume ? '' : ' oynat'}`
                        : 'Oynat'
                    }
                    variant={resume ? 'secondary' : 'primary'}
                    size="lg"
                    icon={<Icon icon={Play} />}
                    isLoading={pendingUrl === (episodes[0]?.url ?? item.url)}
                    isDisabled={isLoading}
                    onClick={() => void playFirst()}
                  />
                  <AddToListButton item={item} />
                </HStack>
              </VStack>
            </StackItem>
          </HStack>

          {isLoading ? (
            <Center padding={8}>
              <Spinner size="lg" label="Sezon ve bölümler getiriliyor" />
            </Center>
          ) : episodes.length === 0 ? (
            <EmptyState
              isCompact
              title="Bölüm listesi bulunamadı"
              description="Bu kaynak bölüm listesi vermiyor; Oynat ile doğrudan açmayı deneyin."
            />
          ) : (
            <VStack gap={3}>
              <HStack gap={3} vAlign="center">
                <StackItem size="fill">
                  <Heading level={3}>Bölümler</Heading>
                </StackItem>
                <Text type="supporting" color="secondary">
                  {seasonEpisodes.length} bölüm
                </Text>
              </HStack>
              {seasons.length > 1 && (
                <TabList value={season} onChange={setSeason} hasDivider>
                  {seasons.map(s => (
                    <Tab key={s} value={String(s)} label={s === 0 ? 'Özel bölümler' : `${s}. Sezon`} />
                  ))}
                </TabList>
              )}
              <List hasDividers density="compact">
                {seasonEpisodes.map(ep => {
                  const isCurrent = ep.url === currentEpisodeUrl;
                  const progress = history?.episodes[episodeKey(ep)];
                  const watched = Boolean(progress?.finished);
                  const left = progress && !progress.finished ? remainingLabel(progress) : null;
                  return (
                    <ListItem
                      key={ep.url}
                      label={`${ep.episode}. Bölüm`}
                      description={ep.title && ep.title !== `${ep.season}. Sezon ${ep.episode}. Bölüm` ? ep.title : undefined}
                      startContent={
                        pendingUrl === ep.url ? (
                          <Spinner size="md" />
                        ) : (
                          <Icon icon={watched ? CheckCircle : PlayCircle} color={isCurrent ? 'accent' : 'secondary'} />
                        )
                      }
                      endContent={
                        isCurrent ? (
                          <Token label="İzleniyor" size="sm" color="blue" />
                        ) : watched ? (
                          <Token label="İzlendi" size="sm" color="green" icon={<Icon icon={CheckCircle} />} />
                        ) : left ? (
                          <Token label={left} size="sm" />
                        ) : undefined
                      }
                      isSelected={isCurrent}
                      onClick={() => void play(ep)}
                    />
                  );
                })}
              </List>
            </VStack>
          )}
        </VStack>
      </Section>
    </Dialog>
  );
}
