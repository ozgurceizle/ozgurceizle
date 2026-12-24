import {useEffect, useRef, useState} from 'react';
import {invoke} from '@tauri-apps/api/core';
import {getCurrentWindow, LogicalSize} from '@tauri-apps/api/window';
import {Button} from '@astryxdesign/core/Button';
import {Icon} from '@astryxdesign/core/Icon';
import {HStack, StackItem, VStack} from '@astryxdesign/core/Stack';
import {Text} from '@astryxdesign/core/Text';
import {ArrowSquareOut, CheckCircle, DownloadSimple, Gauge, Timer, X} from '@phosphor-icons/react';

import type {DownloadItem} from './downloads';
import {cancelDownload, downloadPosters, formatBytes, formatEta, listDownloads} from './downloads';
import styles from './downloadsPanel.module.css';

const WIDTH = 360;
const isActive = (d: DownloadItem) => d.status === 'queued' || d.status === 'downloading' || d.status === 'converting';
const pctOf = (d: DownloadItem) => Math.min(Math.max(d.progress, 0), 100);
/** Yüzde biliniyorsa dosyanın tahmini toplam boyutu. */
const totalOf = (d: DownloadItem) => (pctOf(d) >= 1 ? (d.bytesDownloaded * 100) / pctOf(d) : 0);

function rowStatus(d: DownloadItem): string {
  if (d.status === 'queued') return 'Sırada';
  if (d.status === 'converting') return 'MP4 hazırlanıyor…';
  if (d.status === 'completed') return `Tamamlandı · ${formatBytes(d.bytesDownloaded)}`;
  if (d.bytesDownloaded <= 0) return 'Bağlanıyor…';
  const total = totalOf(d);
  return total ? `${formatBytes(d.bytesDownloaded)} / ≈ ${formatBytes(total)}` : formatBytes(d.bytesDownloaded);
}

function Poster({src, isDone}: {src?: string; isDone?: boolean}) {
  const [failed, setFailed] = useState(false);
  if (src && !failed) return <img className={styles.poster} src={src} alt="" onError={() => setFailed(true)} />;
  return (
    <figure className={`${styles.poster} ${styles.posterEmpty}`}>
      <Icon icon={isDone ? CheckCircle : DownloadSimple} size="sm" color="secondary" />
    </figure>
  );
}

function Row({item, poster}: {item: DownloadItem; poster?: string}) {
  const active = isActive(item);
  const pct = Math.round(pctOf(item));
  return (
    <HStack gap={3} vAlign="center">
      <Poster src={poster} isDone={!active} />
      <StackItem size="fill">
        <VStack gap={1.5}>
          <Text weight="semibold" maxLines={1}>{item.title}</Text>
          {active && item.status !== 'queued' && (
            <figure className={styles.miniTrack} aria-hidden="true">
              <i className={item.status === 'converting' ? styles.indeterminate : undefined} style={{width: `${pct}%`}} />
            </figure>
          )}
          <HStack gap={2} justify="between">
            <Text type="supporting" color="secondary" hasTabularNumbers maxLines={1}>{rowStatus(item)}</Text>
            {item.status === 'downloading' && <Text type="supporting" color="secondary" hasTabularNumbers>%{pct}</Text>}
          </HStack>
        </VStack>
      </StackItem>
      {active && (
        <Button label="İndirmeyi iptal et" tooltip="İptal et" variant="ghost" size="sm" isIconOnly
          icon={<Icon icon={X} />} onClick={() => void cancelDownload(item.id)} />
      )}
    </HStack>
  );
}

/** Menü çubuğu simgesinin altında açılan indirme paneli (ayrı, kenarlıksız, bulanık pencere). */
export function DownloadsPanel() {
  const [items, setItems] = useState<DownloadItem[]>([]);
  const [posters, setPosters] = useState<Record<string, string>>({});
  const rootRef = useRef<HTMLElement>(null);

  useEffect(() => {
    let alive = true;
    const load = async () => {
      const list = await listDownloads().catch(() => []);
      if (!alive) return;
      setItems(list);
      setPosters(downloadPosters());
    };
    void load();
    const timer = window.setInterval(() => void load(), 1000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, []);

  // Pencere içeriğe göre uzar / kısalır.
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const observer = new ResizeObserver(() => {
      void getCurrentWindow().setSize(new LogicalSize(WIDTH, Math.ceil(el.getBoundingClientRect().height)));
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const active = items.filter(isActive);
  const recent = items.filter(d => d.status === 'completed').slice(0, 3);
  const done = active.reduce((sum, d) => sum + d.bytesDownloaded, 0);
  // Toplam yalnız her indirmenin boyutu tahmin edilebiliyorsa (yüzde ≥ 1) gösterilir;
  // yoksa inen miktar toplam sanılıp "%100" görünürdü.
  const total = active.every(d => totalOf(d) > 0) ? active.reduce((sum, d) => sum + totalOf(d), 0) : 0;
  const speed = active.reduce((sum, d) => sum + (d.status === 'downloading' ? d.speedBps ?? 0 : 0), 0);
  const pct = active.length ? Math.round(active.reduce((sum, d) => sum + pctOf(d), 0) / active.length) : 0;
  const eta = speed > 0 && total > done ? formatEta((total - done) / speed).replace(' kaldı', '') : '—';

  return (
    <main ref={rootRef} className={styles.panel}>
      <VStack gap={3}>
        <HStack gap={3} vAlign="center">
          <figure className={styles.appTile}>
            <Icon icon={DownloadSimple} size="sm" />
          </figure>
          <StackItem size="fill">
            <VStack gap={0}>
              <Text weight="bold" size="lg">İndirmeler</Text>
              <Text type="supporting" color="secondary">
                {active.length ? `${active.length} indirme sürüyor` : 'Şu an indirme yok'}
              </Text>
            </VStack>
          </StackItem>
          <Button label="İndirilenleri aç" tooltip="İndirilenleri aç" variant="ghost" size="sm" isIconOnly
            icon={<Icon icon={ArrowSquareOut} />} onClick={() => void invoke('tray_open_downloads')} />
        </HStack>

        {active.length > 0 && (
          <>
            <section className={styles.card}>
              <VStack gap={3}>
                <HStack gap={2} vAlign="center">
                  <StackItem size="fill">
                    <HStack gap={1.5} vAlign="end">
                      <strong className={styles.bigNumber}>{formatBytes(done)}</strong>
                      {total > done && <Text color="secondary" hasTabularNumbers>/ ≈ {formatBytes(total)}</Text>}
                    </HStack>
                  </StackItem>
                  <mark className={styles.pill}>%{pct}</mark>
                </HStack>
                <figure className={styles.track} aria-hidden="true">
                  <i style={{width: `${pct}%`}} />
                </figure>
                <HStack gap={4}>
                  <VStack gap={0.5}>
                    <Text type="supporting" color="secondary"><b className={`${styles.dot} ${styles.dotDone}`} /> İndirilen</Text>
                    <Text weight="semibold" hasTabularNumbers>{formatBytes(done)}</Text>
                  </VStack>
                  <VStack gap={0.5}>
                    <Text type="supporting" color="secondary"><b className={styles.dot} /> Kalan</Text>
                    <Text weight="semibold" hasTabularNumbers>{total > done ? `≈ ${formatBytes(total - done)}` : '—'}</Text>
                  </VStack>
                </HStack>
              </VStack>
            </section>

            <HStack gap={3}>
              <StackItem size="fill">
                <section className={`${styles.card} ${styles.tileAccent}`}>
                  <VStack gap={1}>
                    <HStack gap={1.5} vAlign="center">
                      <Icon icon={Gauge} size="xsm" color="accent" />
                      <Text type="supporting" color="secondary">Hız</Text>
                    </HStack>
                    <strong className={styles.tileNumber}>{speed > 0 ? `${formatBytes(speed)}/sn` : '—'}</strong>
                  </VStack>
                </section>
              </StackItem>
              <StackItem size="fill">
                <section className={styles.card}>
                  <VStack gap={1}>
                    <HStack gap={1.5} vAlign="center">
                      <Icon icon={Timer} size="xsm" color="warning" />
                      <Text type="supporting" color="secondary">Kalan süre</Text>
                    </HStack>
                    <strong className={styles.tileNumber}>{eta}</strong>
                  </VStack>
                </section>
              </StackItem>
            </HStack>
          </>
        )}

        {(active.length > 0 || recent.length > 0) && (
          <section className={styles.card}>
            <VStack gap={3}>
              <Text weight="semibold">{active.length ? 'Süren indirmeler' : 'Son tamamlananlar'}</Text>
              {(active.length ? active : recent).map(item => (
                <Row key={item.id} item={item} poster={posters[item.id]} />
              ))}
            </VStack>
          </section>
        )}
      </VStack>
    </main>
  );
}
