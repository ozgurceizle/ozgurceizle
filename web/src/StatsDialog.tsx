import {useMemo} from 'react';
import {Dialog, DialogHeader} from '@astryxdesign/core/Dialog';
import {Layout, LayoutContent, LayoutFooter} from '@astryxdesign/core/Layout';
import {HStack, StackItem, VStack} from '@astryxdesign/core/Stack';
import {Grid} from '@astryxdesign/core/Grid';
import {Card} from '@astryxdesign/core/Card';
import {Heading, Text} from '@astryxdesign/core/Text';
import {Button} from '@astryxdesign/core/Button';
import {ProgressBar} from '@astryxdesign/core/ProgressBar';
import {List, ListItem} from '@astryxdesign/core/List';
import {EmptyState} from '@astryxdesign/core/EmptyState';
import {Icon} from '@astryxdesign/core/Icon';
import {ChartBar} from '@phosphor-icons/react';

import {durationLabel, summarize, useStats} from './stats';

const KIND_LABELS = {movie: 'Film', series: 'Dizi', live: 'Canlı TV'} as const;

function Tile({label, seconds}: {label: string; seconds: number}) {
  return (
    <Card padding={4}>
      <VStack gap={1}>
        <Text type="supporting" color="secondary">
          {label}
        </Text>
        <Heading level={2}>{durationLabel(seconds)}</Heading>
      </VStack>
    </Card>
  );
}

/** "Bu ay 23 saat izledin": totals, film / dizi / canlı split and the most watched titles. */
export function StatsDialog({onClose}: {onClose: () => void}) {
  const stats = useStats();
  const s = useMemo(() => summarize(stats), [stats]);
  const kindTotal = s.byKind.movie + s.byKind.series + s.byKind.live;
  const busiest = Math.max(1, ...s.recent.map(d => d.seconds));
  const recentDays = useMemo(() => s.recent.filter(d => d.seconds > 0), [s]);
  const favoriteKind = (Object.keys(s.byKind) as (keyof typeof s.byKind)[]).sort((a, b) => s.byKind[b] - s.byKind[a])[0];

  return (
    <Dialog isOpen onOpenChange={open => !open && onClose()} width={640} maxHeight="88dvh">
      <Layout
        header={
          <DialogHeader
            title="İzleme istatistikleri"
            subtitle={
              s.total > 0
                ? `Bu ay ${durationLabel(s.month)} izledin; en çok ${KIND_LABELS[favoriteKind].toLocaleLowerCase('tr-TR')}`
                : undefined
            }
            onOpenChange={open => !open && onClose()}
          />
        }
        content={
          <LayoutContent>
            {s.total === 0 ? (
              <EmptyState
                icon={<Icon icon={ChartBar} size="lg" />}
                title="Henüz veri yok"
                description="Bir şeyler izledikçe burada ne kadar ve en çok neyi izlediğin görünür."
              />
            ) : (
              <VStack gap={6}>
                <Grid columns={{minWidth: 130, max: 4}} gap={3}>
                  <Tile label="Bugün" seconds={s.today} />
                  <Tile label="Son 7 gün" seconds={s.week} />
                  <Tile label="Bu ay" seconds={s.month} />
                  <Tile label="Toplam" seconds={s.total} />
                </Grid>

                <VStack gap={3}>
                  <Heading level={3}>Neyi izliyorsun</Heading>
                  {(Object.keys(KIND_LABELS) as (keyof typeof KIND_LABELS)[]).map(kind => (
                    <ProgressBar
                      key={kind}
                      label={`${KIND_LABELS[kind]} · ${durationLabel(s.byKind[kind])}`}
                      value={kindTotal ? Math.round((s.byKind[kind] / kindTotal) * 100) : 0}
                      max={100}
                      hasValueLabel
                    />
                  ))}
                </VStack>

                <VStack gap={3}>
                  <Heading level={3}>Son 14 gün</Heading>
                  {recentDays.length === 0 && (
                    <Text type="supporting" color="secondary">
                      Son 14 günde izleme yok.
                    </Text>
                  )}
                  {recentDays.map(d => (
                    <HStack key={d.day} gap={3} vAlign="center">
                      <StackItem size="fill">
                        <ProgressBar
                          label={new Date(`${d.day}T12:00:00`).toLocaleDateString('tr-TR', {
                            weekday: 'short',
                            day: 'numeric',
                            month: 'short',
                          })}
                          value={Math.round((d.seconds / busiest) * 100)}
                          max={100}
                        />
                      </StackItem>
                      <Text type="supporting" color="secondary" hasTabularNumbers>
                        {durationLabel(d.seconds)}
                      </Text>
                    </HStack>
                  ))}
                </VStack>

                {s.top.length > 0 && (
                <VStack gap={2}>
                  <Heading level={3}>En çok izlediklerin</Heading>
                  <List hasDividers density="compact">
                    {s.top.map((t, i) => (
                      <ListItem
                        key={`${t.kind}-${t.title}`}
                        label={`${i + 1}. ${t.title}`}
                        description={KIND_LABELS[t.kind]}
                        endContent={
                          <Text type="supporting" color="secondary" hasTabularNumbers>
                            {durationLabel(t.seconds)}
                          </Text>
                        }
                      />
                    ))}
                  </List>
                </VStack>
                )}

                <Text type="supporting" color="secondary">
                  Yalnızca oynayan süre sayılır, ileri sarılan kısımlar sayılmaz. Veriler yalnızca bu cihazda tutulur.
                </Text>
              </VStack>
            )}
          </LayoutContent>
        }
        footer={
          <LayoutFooter>
            <HStack gap={2} hAlign="end">
              <Button label="Tamam" variant="primary" onClick={onClose} />
            </HStack>
          </LayoutFooter>
        }
      />
    </Dialog>
  );
}
