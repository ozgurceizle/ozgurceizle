import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import type {ReactNode} from 'react';
import {Dialog, DialogHeader} from '@astryxdesign/core/Dialog';
import {Layout, LayoutContent} from '@astryxdesign/core/Layout';
import {HStack, StackItem, VStack} from '@astryxdesign/core/Stack';
import {Text} from '@astryxdesign/core/Text';
import {Button} from '@astryxdesign/core/Button';
import {Spinner} from '@astryxdesign/core/Spinner';
import {Center} from '@astryxdesign/core/Center';
import {Icon} from '@astryxdesign/core/Icon';
import {EmptyState} from '@astryxdesign/core/EmptyState';
import {Banner} from '@astryxdesign/core/Banner';
import {Selector} from '@astryxdesign/core/Selector';
import {Switch} from '@astryxdesign/core/Switch';
import {
  ArrowClockwise,
  CheckCircle,
  DownloadSimple,
  FolderOpen,
  HardDrives,
  Play,
  Trash,
  WarningCircle,
  X,
} from '@phosphor-icons/react';

import {errorText} from './api';
import {
  cancelDownload,
  deleteDownload,
  downloadFolder,
  downloadPosters,
  formatBytes,
  formatEta,
  listDownloads,
  retryDownload,
  revealDownload,
  updateDownloadSettings,
  useDownloadSettings,
} from './downloads';
import type {DownloadItem} from './downloads';
import {isTauriRuntime} from './webApi';
import styles from './downloadsPanel.module.css';

const STORAGE_LIMIT_OPTIONS = [
  {value: '0', label: 'Sınırsız'},
  {value: '1024', label: '1 GB'},
  {value: '2048', label: '2 GB'},
  {value: '4096', label: '4 GB'},
  {value: '8192', label: '8 GB'},
  {value: '16384', label: '16 GB'},
];

const isActive = (d: DownloadItem) => d.status === 'queued' || d.status === 'downloading' || d.status === 'converting';
const isUnfinished = (d: DownloadItem) => d.status === 'failed' || d.status === 'cancelled';
const pctOf = (d: DownloadItem) => Math.max(0, Math.min(100, d.progress));
const isMac = /Mac/i.test(navigator.userAgent);

/** Satırın ikinci satırı: duruma göre kısa ve okunur. */
function metaLine(d: DownloadItem): string {
  if (d.status === 'queued') return 'Sırada bekliyor';
  if (d.status === 'converting') return 'MP4 dosyası hazırlanıyor…';
  if (d.status === 'downloading') {
    const pct = pctOf(d);
    const total = pct >= 1 ? (d.bytesDownloaded * 100) / pct : 0;
    const speed = d.speedBps && d.speedBps > 0 ? `${formatBytes(d.speedBps)}/sn` : null;
    const eta = d.etaSec ? formatEta(d.etaSec) : null;
    return [total ? `${formatBytes(d.bytesDownloaded)} / ≈ ${formatBytes(total)}` : formatBytes(d.bytesDownloaded), speed, eta]
      .filter(Boolean)
      .join(' · ');
  }
  if (d.status === 'completed') {
    const type = d.filePath.toLowerCase().endsWith('.mp4') ? 'MP4' : d.filePath ? 'TS' : null;
    const audio = (d.audioLabels?.length ?? 0) > 1 ? `${d.audioLabels!.length} ses` : null;
    const subs = (d.subtitles?.length ?? 0) > 0 ? `${d.subtitles!.length} altyazı` : null;
    return [formatBytes(d.bytesDownloaded), d.quality, type, audio, subs, d.kind === 'recording' ? 'IPTV kaydı' : null]
      .filter(Boolean)
      .join(' · ');
  }
  const reason = d.status === 'cancelled' ? 'İptal edildi' : d.error || 'İndirilemedi';
  return d.bytesDownloaded > 0 ? `${reason} · ${formatBytes(d.bytesDownloaded)} indi` : reason;
}

function Poster({src, status}: {src?: string; status: DownloadItem['status']}) {
  const [failed, setFailed] = useState(false);
  if (src && !failed) return <img className={styles.posterLarge} src={src} alt="" onError={() => setFailed(true)} />;
  const icon = status === 'completed' ? CheckCircle : isUnfinished({status} as DownloadItem) ? WarningCircle : DownloadSimple;
  return (
    <figure className={`${styles.posterLarge} ${styles.posterEmpty}`}>
      <Icon icon={icon} size="md" color="secondary" />
    </figure>
  );
}

function Row({item, poster, actions}: {item: DownloadItem; poster?: string; actions: ReactNode}) {
  const active = isActive(item);
  const pct = Math.round(pctOf(item));
  return (
    <HStack gap={3} vAlign="center">
      <Poster src={poster} status={item.status} />
      <StackItem size="fill">
        <VStack gap={1.5}>
          <Text weight="semibold" maxLines={1}>{item.title}</Text>
          {active && item.status !== 'queued' && (
            <figure className={styles.miniTrack} aria-hidden="true">
              <i className={item.status === 'converting' ? styles.indeterminate : undefined} style={{width: `${pct}%`}} />
            </figure>
          )}
          <HStack gap={2} justify="between">
            <Text type="supporting" color="secondary" hasTabularNumbers maxLines={1}>
              {metaLine(item)}
            </Text>
            {item.status === 'downloading' && <Text type="supporting" weight="semibold" hasTabularNumbers>%{pct}</Text>}
          </HStack>
          {item.note && <Text type="supporting" color="secondary" maxLines={1}>{item.note}</Text>}
        </VStack>
      </StackItem>
      <HStack gap={1} vAlign="center">{actions}</HStack>
    </HStack>
  );
}

function Group({title, count, action, children}: {title: string; count: number; action?: ReactNode; children: ReactNode}) {
  return (
    <section className={styles.card}>
      <VStack gap={3}>
        <HStack gap={2} vAlign="center">
          <StackItem size="fill">
            <HStack gap={2} vAlign="center">
              <Text weight="semibold">{title}</Text>
              <mark className={styles.pill}>{count}</mark>
            </HStack>
          </StackItem>
          {action}
        </HStack>
        {children}
      </VStack>
    </section>
  );
}

/** Çevrimdışı indirmeler: depolama özeti, gruplanmış dosyalar ve indirme ayarları. */
export function DownloadsDialog({onClose, onPlay}: {onClose: () => void; onPlay?: (item: DownloadItem) => void}) {
  const settings = useDownloadSettings();
  const [items, setItems] = useState<DownloadItem[] | null>(null);
  const [posters, setPosters] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const supported = isTauriRuntime();
  const [folder, setFolder] = useState<string | null>(null);
  useEffect(() => {
    if (supported) downloadFolder().then(setFolder, () => {});
  }, [supported]);
  const reveal = (id?: string) => revealDownload(id).catch(err => setError(errorText(err)));
  // Üst üste binen yenilemelerde eski yanıt yenisinin üstüne yazmasın; kapandıktan sonra gelen yanıt da durumu değiştirmesin.
  const requestRef = useRef(0);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const refresh = useCallback(async () => {
    const id = ++requestRef.current;
    try {
      const list = await listDownloads();
      if (!mountedRef.current || id !== requestRef.current) return;
      setItems(list);
      setPosters(downloadPosters());
      setError(null);
    } catch (err) {
      if (!mountedRef.current || id !== requestRef.current) return;
      setError(errorText(err));
      setItems(prev => prev ?? []);
    }
  }, []);

  useEffect(() => {
    if (supported) void refresh();
    else setItems([]);
  }, [refresh, supported]);

  const all = useMemo(() => items ?? [], [items]);
  const active = all.filter(isActive);
  const ready = all.filter(d => d.status === 'completed');
  const unfinished = all.filter(isUnfinished);

  useEffect(() => {
    if (active.length === 0) return undefined;
    // Uygulama arka plandayken boşuna sorgulama yapılmasın.
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void refresh();
    }, 1500);
    return () => window.clearInterval(timer);
  }, [active.length, refresh]);

  const run = async (item: DownloadItem, action: () => Promise<unknown>) => {
    setBusyId(item.id);
    setError(null);
    try {
      await action();
      await refresh();
    } catch (err) {
      if (mountedRef.current) setError(errorText(err));
    } finally {
      if (mountedRef.current) setBusyId(null);
    }
  };
  const clearUnfinished = async () => {
    setBusyId('*');
    try {
      for (const item of unfinished) await deleteDownload(item.id);
      await refresh();
    } catch (err) {
      if (mountedRef.current) setError(errorText(err));
    } finally {
      if (mountedRef.current) setBusyId(null);
    }
  };

  const readyBytes = ready.reduce((sum, d) => sum + d.bytesDownloaded, 0);
  const otherBytes = [...active, ...unfinished].reduce((sum, d) => sum + d.bytesDownloaded, 0);
  const usedBytes = readyBytes + otherBytes;
  const limitBytes = settings.maxMb > 0 ? settings.maxMb * 1024 * 1024 : 0;
  const scale = Math.max(limitBytes, usedBytes, 1);

  const deleteButton = (item: DownloadItem, label = 'Sil') => (
    <Button label={label} tooltip={label} variant="ghost" size="sm" isIconOnly icon={<Icon icon={Trash} />}
      isLoading={busyId === item.id} onClick={() => void run(item, () => deleteDownload(item.id))} />
  );

  return (
    <Dialog isOpen width={640} maxHeight="88dvh" onOpenChange={open => !open && onClose()}>
      <Layout
        header={
          <DialogHeader
            title="İndirilenler"
            subtitle={all.length ? `${all.length} dosya · ${formatBytes(usedBytes)}` : undefined}
            onOpenChange={open => !open && onClose()}
          />
        }
        content={
          <LayoutContent padding={5}>
            <VStack gap={4}>
              {error && <Banner status="error" title="İndirme hatası" description={error} collapsible={false} />}
              {!supported ? (
                <EmptyState isCompact title="Masaüstü uygulaması gerekli" description="Çevrimdışı indirme yalnızca masaüstü uygulamasında çalışır." />
              ) : items === null ? (
                <Center padding={6}>
                  <Spinner size="md" label="İndirilenler yükleniyor" />
                </Center>
              ) : (
                <>
                  {/* Depolama özeti */}
                  <section className={styles.card}>
                    <VStack gap={3}>
                      <HStack gap={3} vAlign="center">
                        <figure className={styles.appTile}>
                          <Icon icon={HardDrives} size="sm" />
                        </figure>
                        <StackItem size="fill">
                          <HStack gap={1.5} vAlign="end">
                            <strong className={styles.bigNumber}>{formatBytes(usedBytes)}</strong>
                            <Text color="secondary" hasTabularNumbers>/ {limitBytes ? formatBytes(limitBytes) : 'sınırsız'}</Text>
                          </HStack>
                        </StackItem>
                        {limitBytes > 0 && (
                          <mark className={styles.pill}>
                            {usedBytes > limitBytes ? 'Sınır aşıldı' : `%${Math.round((usedBytes / limitBytes) * 100)}`}
                          </mark>
                        )}
                      </HStack>
                      <figure className={`${styles.track} ${styles.segments}`} aria-hidden="true">
                        <i style={{width: `${(readyBytes / scale) * 100}%`}} />
                        <i className={styles.segmentOther} style={{width: `${(otherBytes / scale) * 100}%`}} />
                      </figure>
                      <HStack gap={4} vAlign="center" wrap="wrap">
                        <VStack gap={0.5}>
                          <Text type="supporting" color="secondary"><b className={`${styles.dot} ${styles.dotDone}`} /> Hazır</Text>
                          <Text weight="semibold" hasTabularNumbers>{formatBytes(readyBytes)}</Text>
                        </VStack>
                        <VStack gap={0.5}>
                          <Text type="supporting" color="secondary"><b className={`${styles.dot} ${styles.dotOther}`} /> Süren / yarım</Text>
                          <Text weight="semibold" hasTabularNumbers>{formatBytes(otherBytes)}</Text>
                        </VStack>
                        {limitBytes > 0 && (
                          <VStack gap={0.5}>
                            <Text type="supporting" color="secondary"><b className={styles.dot} /> Boş</Text>
                            <Text weight="semibold" hasTabularNumbers>{formatBytes(Math.max(limitBytes - usedBytes, 0))}</Text>
                          </VStack>
                        )}
                        <StackItem size="fill" />
                        {folder && (
                          <Button label={isMac ? "Finder'da göster" : 'Klasörü aç'} tooltip={folder} variant="secondary" size="sm"
                            icon={<Icon icon={FolderOpen} />} onClick={() => void reveal()} />
                        )}
                      </HStack>
                    </VStack>
                  </section>

                  {all.length === 0 && (
                    <EmptyState
                      isCompact
                      title="Henüz indirilen içerik yok"
                      description="Film kartlarındaki indirme düğmesiyle ya da oynatırken “İndir” ile buraya ekleyebilirsin."
                    />
                  )}

                  {active.length > 0 && (
                    <Group title="Süren indirmeler" count={active.length}>
                      {active.map(item => (
                        <Row key={item.id} item={item} poster={posters[item.id]}
                          actions={
                            <Button label="İptal et" tooltip="İptal et" variant="ghost" size="sm" isIconOnly icon={<Icon icon={X} />}
                              isLoading={busyId === item.id} onClick={() => void run(item, () => cancelDownload(item.id))} />
                          } />
                      ))}
                    </Group>
                  )}

                  {ready.length > 0 && (
                    <Group title="İzlemeye hazır" count={ready.length}>
                      {ready.map(item => (
                        <Row key={item.id} item={item} poster={posters[item.id]}
                          actions={
                            <>
                              {onPlay && <Button label="Oynat" variant="primary" size="sm" icon={<Icon icon={Play} />} onClick={() => onPlay(item)} />}
                              {item.filePath && (
                                <Button label="Klasörde göster" tooltip="Klasörde göster" variant="ghost" size="sm" isIconOnly
                                  icon={<Icon icon={FolderOpen} />} onClick={() => void reveal(item.id)} />
                              )}
                              {deleteButton(item)}
                            </>
                          } />
                      ))}
                    </Group>
                  )}

                  {unfinished.length > 0 && (
                    <Group
                      title="Yarım kalanlar"
                      count={unfinished.length}
                      action={
                        unfinished.length > 1 && (
                          <Button label="Tümünü temizle" variant="ghost" size="sm" icon={<Icon icon={Trash} />}
                            isLoading={busyId === '*'} onClick={() => void clearUnfinished()} />
                        )
                      }>
                      {unfinished.map(item => (
                        <Row key={item.id} item={item} poster={posters[item.id]}
                          actions={
                            <>
                              {Boolean(item.request) && (
                                <Button label="Devam et" variant="secondary" size="sm" icon={<Icon icon={ArrowClockwise} />}
                                  isDisabled={busyId === item.id} onClick={() => void run(item, () => retryDownload(item.id))} />
                              )}
                              {deleteButton(item)}
                            </>
                          } />
                      ))}
                    </Group>
                  )}

                  {/* Ayarlar */}
                  <section className={styles.card}>
                    <VStack gap={3}>
                      <Text weight="semibold">İndirme ayarları</Text>
                      <Selector
                        label="Depolama sınırı"
                        description="Yeni indirmeler için toplam disk üst sınırı."
                        options={STORAGE_LIMIT_OPTIONS}
                        value={String(settings.maxMb)}
                        onChange={v => updateDownloadSettings({maxMb: Number(v ?? '4096') || 0})}
                      />
                      <Switch
                        label="İzlendikten sonra otomatik sil"
                        description="İndirilen içerik izlenip bitince yer açmak için silinir."
                        value={settings.deleteAfterWatch}
                        onChange={v => updateDownloadSettings({deleteAfterWatch: v})}
                      />
                    </VStack>
                  </section>
                </>
              )}
            </VStack>
          </LayoutContent>
        }
      />
    </Dialog>
  );
}
