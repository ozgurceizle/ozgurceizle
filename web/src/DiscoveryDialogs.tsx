import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {invoke} from '@tauri-apps/api/core';
import {getVersion} from '@tauri-apps/api/app';
import {Dialog, DialogHeader} from '@astryxdesign/core/Dialog';
import {Layout, LayoutContent, LayoutFooter} from '@astryxdesign/core/Layout';
import {HStack, StackItem, VStack} from '@astryxdesign/core/Stack';
import {Grid} from '@astryxdesign/core/Grid';
import {Heading, Text} from '@astryxdesign/core/Text';
import {Button} from '@astryxdesign/core/Button';
import {List, ListItem} from '@astryxdesign/core/List';
import {Spinner} from '@astryxdesign/core/Spinner';
import {Center} from '@astryxdesign/core/Center';
import {Icon} from '@astryxdesign/core/Icon';
import {DownloadSimple, FolderOpen, Play} from '@phosphor-icons/react';
import {IconButton} from '@astryxdesign/core/IconButton';
import {EmptyState} from '@astryxdesign/core/EmptyState';
import {Link} from '@astryxdesign/core/Link';
import {Banner} from '@astryxdesign/core/Banner';
import {Divider} from '@astryxdesign/core/Divider';
import {Selector} from '@astryxdesign/core/Selector';
import {Switch} from '@astryxdesign/core/Switch';
import {Token} from '@astryxdesign/core/Token';
import {ProgressBar} from '@astryxdesign/core/ProgressBar';
import {useMediaQuery} from '@astryxdesign/core/hooks';

import type {MediaItem} from './api';
import {errorText} from './api';
import {resolveTmdbRef, useTmdbKey} from './artwork';
import {
  cancelDownload,
  deleteDownload,
  downloadFolder,
  formatBytes,
  formatEta,
  listDownloads,
  retryDownload,
  revealDownload,
  updateDownloadSettings,
  useDownloadSettings,
} from './downloads';
import type {DownloadItem} from './downloads';
import {followedSeries} from './follow';
import {isWatched} from './history';
import {BackdropCard} from './MediaGrid';
import {metaOf, useMetaVersion} from './meta';
import {ReleaseNotesView} from './ReleaseNotesView';
import {remoteStart, remoteStatus, remoteStop} from './remoteControl';
import type {RemoteInfo} from './remoteControl';
import {ratingOf} from './robot';
import {fetchDetails, formatDate} from './tmdbData';
import {isTauriRuntime} from './webApi';

/* ───────────────────────── Bugün ne izlesem? ───────────────────────── */

type Mood = 'laugh' | 'tense' | 'thrill' | 'feel' | 'think' | 'any';
type Length = 'short' | 'normal' | 'long' | 'episode';
type Company = 'solo' | 'partner' | 'family' | 'friends';

const MOODS: Array<{value: Mood; label: string; genres: string[]}> = [
  {value: 'laugh', label: 'Güldürsün', genres: ['Komedi', 'Animasyon', 'Aile']},
  {value: 'tense', label: 'Gersin', genres: ['Gerilim', 'Korku', 'Suç', 'Gizem']},
  {value: 'thrill', label: 'Heyecanlandırsın', genres: ['Aksiyon', 'Macera', 'Bilim Kurgu', 'Fantastik']},
  {value: 'feel', label: 'Duygulandırsın', genres: ['Dram', 'Romantik', 'Biyografi', 'Müzik']},
  {value: 'think', label: 'Düşündürsün', genres: ['Belgesel', 'Tarih', 'Gizem', 'Dram']},
  {value: 'any', label: 'Fark etmez', genres: []},
];
const LENGTHS: Array<{value: Length; label: string}> = [
  {value: 'episode', label: 'Bir dizi bölümü kadar'},
  {value: 'short', label: 'Bir buçuk saat'},
  {value: 'normal', label: 'İki saat'},
  {value: 'long', label: 'Vaktim bol'},
];
const COMPANIES: Array<{value: Company; label: string}> = [
  {value: 'solo', label: 'Tek başıma'},
  {value: 'partner', label: 'Sevdiğimle'},
  {value: 'family', label: 'Çocuklarla'},
  {value: 'friends', label: 'Arkadaşlarla'},
];
const FAMILY_SAFE = ['Aile', 'Animasyon', 'Komedi', 'Macera', 'Fantastik', 'Müzik', 'Belgesel'];
const FAMILY_BLOCKED = ['Korku', 'Gerilim', 'Suç', 'Savaş'];
const COMPANY_BONUS: Record<Company, string[]> = {
  solo: [],
  partner: ['Romantik', 'Dram', 'Komedi'],
  family: FAMILY_SAFE,
  friends: ['Komedi', 'Aksiyon', 'Korku'],
};

function pickFor(catalog: MediaItem[], mood: Mood, length: Length, company: Company, seed: number): MediaItem[] {
  const wanted = MOODS.find(m => m.value === mood)?.genres ?? [];
  const scored: Array<{item: MediaItem; score: number}> = [];
  let state = seed || 1;
  const random = () => {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    return state / 0x7fffffff;
  };
  for (const item of catalog) {
    if (length === 'episode' ? item.mediaType !== 'series' : item.mediaType !== 'movie') continue;
    if (isWatched(item)) continue;
    const meta = metaOf(item);
    const genres = meta?.genres ?? [];
    if (company === 'family') {
      if (genres.some(g => FAMILY_BLOCKED.includes(g))) continue;
      if (genres.length > 0 && !genres.some(g => FAMILY_SAFE.includes(g))) continue;
    }
    const minutes = meta?.durationMin ?? 0;
    if (length === 'short' && minutes > 100) continue;
    if (length === 'normal' && minutes > 135) continue;
    const overlap = genres.filter(g => wanted.includes(g)).length;
    // Ruh hali seçildiyse ve türü biliniyorsa, hiç uymayan içerik önerilmez.
    if (wanted.length > 0 && genres.length > 0 && overlap === 0) continue;
    const bonus = genres.filter(g => COMPANY_BONUS[company].includes(g)).length;
    scored.push({item, score: overlap * 3 + bonus + ratingOf(item) / 2 + random() * 2.5});
  }
  return scored
    .sort((a, b) => b.score - a.score)
    .slice(0, 3)
    .map(s => s.item);
}

function Choices<T extends string>({
  title,
  options,
  value,
  onChange,
}: {
  title: string;
  options: Array<{value: T; label: string}>;
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <VStack gap={2}>
      <Heading level={3}>{title}</Heading>
      <HStack gap={2} wrap="wrap">
        {options.map(option => (
          <Button
            key={option.value}
            label={option.label}
            variant={option.value === value ? 'primary' : 'secondary'}
            aria-pressed={option.value === value}
            onClick={() => onChange(option.value)}
          />
        ))}
      </HStack>
    </VStack>
  );
}

const WIZARD_KEY = 'ozgurceizle.wizardChoices.v1';

interface WizardChoices {
  mood: Mood;
  length: Length;
  company: Company;
}

/** Son seçilen cevaplar: sihirbaz bir dahaki açılışta aynı sorularla başlamasın. */
function loadWizardChoices(): WizardChoices {
  const fallback: WizardChoices = {mood: 'any', length: 'normal', company: 'solo'};
  try {
    const raw = JSON.parse(window.localStorage.getItem(WIZARD_KEY) ?? 'null') as Partial<WizardChoices> | null;
    if (!raw || typeof raw !== 'object') return fallback;
    return {
      mood: MOODS.some(m => m.value === raw.mood) ? (raw.mood as Mood) : fallback.mood,
      length: LENGTHS.some(l => l.value === raw.length) ? (raw.length as Length) : fallback.length,
      company: COMPANIES.some(c => c.value === raw.company) ? (raw.company as Company) : fallback.company,
    };
  } catch {
    return fallback;
  }
}

/** "Bugün ne izlesem?": üç soru, üç öneri. */
export function WizardDialog({
  catalog,
  busyUrl,
  onOpen,
  onClose,
}: {
  catalog: MediaItem[];
  busyUrl: string | null;
  onOpen: (item: MediaItem) => void;
  onClose: () => void;
}) {
  const [initial] = useState(loadWizardChoices);
  const [mood, setMood] = useState<Mood>(initial.mood);
  const [length, setLength] = useState<Length>(initial.length);
  const [company, setCompany] = useState<Company>(initial.company);
  useEffect(() => {
    try {
      window.localStorage.setItem(WIZARD_KEY, JSON.stringify({mood, length, company}));
    } catch {
      // Depolama kapalı: seçimler yalnızca bu açılışta geçerli.
    }
  }, [mood, length, company]);
  const [seed, setSeed] = useState(() => Date.now() % 2147483647);
  // Türler ve süreler okundukça öneriler iyileşir.
  const metaVersion = useMetaVersion();
  const picks = useMemo(
    () => pickFor(catalog, mood, length, company, seed),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [catalog, mood, length, company, seed, metaVersion],
  );

  return (
    <Dialog isOpen width={860} maxHeight="92dvh" onOpenChange={open => !open && onClose()}>
      <Layout
        header={<DialogHeader title="Bugün ne izlesem?" onOpenChange={open => !open && onClose()} />}
        content={
          <LayoutContent>
            <VStack gap={5}>
              <Choices title="Nasıl bir şey olsun?" options={MOODS} value={mood} onChange={setMood} />
              <Choices title="Ne kadar vaktin var?" options={LENGTHS} value={length} onChange={setLength} />
              <Choices title="Kiminle izliyorsun?" options={COMPANIES} value={company} onChange={setCompany} />
              <VStack gap={3}>
                <Heading level={3}>Robotun önerisi</Heading>
                {picks.length === 0 ? (
                  <EmptyState
                    isCompact
                    title="Bu seçimlere uyan içerik bulunamadı"
                    description="Ruh halini “Fark etmez” yapmayı ya da süreyi uzatmayı dene."
                  />
                ) : (
                  <Grid columns={{minWidth: 220, max: 3}} gap={3}>
                    {picks.map(item => (
                      <BackdropCard key={item.url} item={item} isBusy={busyUrl === item.url} onOpen={onOpen} />
                    ))}
                  </Grid>
                )}
              </VStack>
            </VStack>
          </LayoutContent>
        }
        footer={
          <LayoutFooter>
            <HStack gap={2} hAlign="end">
              <Button label="Başka öneriler" variant="secondary" onClick={() => setSeed(s => (s * 7 + 13) % 2147483647)} />
              <Button label="Kapat" variant="ghost" onClick={onClose} />
            </HStack>
          </LayoutFooter>
        }
      />
    </Dialog>
  );
}

/* ───────────────────────── Yayın takvimi ───────────────────────── */

interface Airing {
  item: MediaItem;
  season: number;
  episode: number;
  name: string;
  airDate: string;
}

const MAX_SERIES = 40;

/** Takip edilen dizilerin önümüzdeki bölümleri, günlere göre. */
export function CalendarDialog({onOpen, onClose}: {onOpen: (item: MediaItem) => void; onClose: () => void}) {
  const key = useTmdbKey();
  const [airings, setAirings] = useState<Airing[] | null>(null);
  const [total, setTotal] = useState(0);

  useEffect(() => {
    let cancelled = false;
    const series = followedSeries().slice(0, MAX_SERIES);
    setTotal(series.length);
    if (!key || series.length === 0) {
      setAirings([]);
      return;
    }
    void Promise.all(
      series.map(async item => {
        try {
          const ref = await resolveTmdbRef(item);
          if (!ref || ref.type !== 'tv') return null;
          const next = (await fetchDetails(ref)).nextEpisode;
          return next?.airDate ? {item, season: next.season, episode: next.episode, name: next.name, airDate: next.airDate} : null;
        } catch {
          return null;
        }
      }),
    ).then(list => {
      if (cancelled) return;
      setAirings(list.filter((a): a is Airing => a !== null).sort((a, b) => a.airDate.localeCompare(b.airDate)));
    });
    return () => {
      cancelled = true;
    };
  }, [key]);

  const days = useMemo(() => {
    const groups = new Map<string, Airing[]>();
    for (const airing of airings ?? []) groups.set(airing.airDate, [...(groups.get(airing.airDate) ?? []), airing]);
    return [...groups.entries()];
  }, [airings]);
  // Yerel tarih: toISOString UTC verir, gece yarısından sonra "Bugün" bir gün kayardı.
  const now = new Date();
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const dayLabel = (date: string) => {
    const diff = Math.round((new Date(`${date}T00:00:00`).getTime() - new Date(`${today}T00:00:00`).getTime()) / 86_400_000);
    const weekdayRaw = new Date(`${date}T00:00:00`).toLocaleDateString('tr-TR', {weekday: 'long'});
    // "Bugün" / "Yarın" ile tutarlı olsun: "perşembe" → "Perşembe".
    const weekday = weekdayRaw.charAt(0).toLocaleUpperCase('tr-TR') + weekdayRaw.slice(1);
    const prefix = diff === 0 ? 'Bugün' : diff === 1 ? 'Yarın' : diff > 1 && diff < 7 ? weekday : null;
    return [prefix, formatDate(date)].filter(Boolean).join(' • ');
  };

  return (
    <Dialog isOpen width={620} maxHeight="88dvh" onOpenChange={open => !open && onClose()}>
      <Layout
        header={<DialogHeader title="Yayın takvimi" onOpenChange={open => !open && onClose()} />}
        content={
          <LayoutContent>
            {airings === null ? (
              <Center padding={8}>
                <Spinner size="lg" label="Takip ettiğin dizilerin yayın tarihleri getiriliyor" />
              </Center>
            ) : !key ? (
              <EmptyState
                isCompact
                title="TMDB anahtarı gerekli"
                description="Yayın tarihleri TMDB’den gelir: Ayarlar → Görseller (TMDB)."
              />
            ) : total === 0 ? (
              <EmptyState
                isCompact
                title="Takip edilen dizi yok"
                description="Bir diziyi izlemeye başladığında kendiliğinden takibe alınır."
              />
            ) : days.length === 0 ? (
              <EmptyState
                isCompact
                title="Yakında yayınlanacak bölüm yok"
                description={`Takip ettiğin ${total} dizinin hiçbiri için duyurulmuş yeni bölüm bulunamadı.`}
              />
            ) : (
              <VStack gap={5}>
                {days.map(([date, list]) => (
                  <VStack key={date} gap={2}>
                    <Heading level={3}>{dayLabel(date)}</Heading>
                    <List hasDividers density="compact">
                      {list.map(airing => (
                        <ListItem
                          key={airing.item.url}
                          label={airing.item.title}
                          description={[`${airing.season}. Sezon ${airing.episode}. Bölüm`, airing.name].filter(Boolean).join(' • ')}
                          onClick={() => onOpen(airing.item)}
                        />
                      ))}
                    </List>
                  </VStack>
                ))}
              </VStack>
            )}
          </LayoutContent>
        }
      />
    </Dialog>
  );
}

/* ───────────────────────── Yenilikler ───────────────────────── */

const LAST_VERSION_KEY = 'ozgurceizle.lastVersion';

interface LatestRelease {
  version: string;
  notes: string;
  pageUrl: string;
}

/** Güncellemeden sonraki ilk açılışta o sürümün notlarını gösterir. */
export function WhatsNew() {
  const [release, setRelease] = useState<LatestRelease | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      let current: string;
      try {
        current = await getVersion();
      } catch {
        return;
      }
      let previous: string | null = null;
      try {
        previous = window.localStorage.getItem(LAST_VERSION_KEY);
        window.localStorage.setItem(LAST_VERSION_KEY, current);
      } catch {
        return;
      }
      // İlk kurulumda gösterilecek "yenilik" yok.
      if (!previous || previous === current) return;
      try {
        const latest = await invoke<LatestRelease>('latest_release');
        if (cancelled || latest.version.replace(/^v/, '') !== current || !latest.notes.trim()) return;
        setRelease(latest);
      } catch {
        /* çevrimdışı: notlar bir dahaki güncellemede */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  if (!release) return null;
  const close = () => setRelease(null);
  return (
    <Dialog isOpen width={600} maxHeight="88dvh" onOpenChange={open => !open && close()}>
      <Layout
        header={<DialogHeader title={`Yenilikler • ${release.version}`} onOpenChange={open => !open && close()} />}
        content={
          <LayoutContent>
            <VStack gap={3}>
              <ReleaseNotesView notes={release.notes} />
              {release.pageUrl && (
                <Text type="supporting">
                  <Link href={release.pageUrl} isExternalLink target="_blank">
                    Sürüm sayfası
                  </Link>
                </Text>
              )}
            </VStack>
          </LayoutContent>
        }
        footer={
          <LayoutFooter>
            <HStack gap={2} hAlign="end">
              <Button label="Tamam" variant="primary" onClick={close} />
            </HStack>
          </LayoutFooter>
        }
      />
    </Dialog>
  );
}

/* ───────────────────────── İndirilenler ───────────────────────── */

const STORAGE_LIMIT_OPTIONS = [
  {value: '0', label: 'Sınırsız'},
  {value: '1024', label: '1 GB'},
  {value: '2048', label: '2 GB'},
  {value: '4096', label: '4 GB'},
  {value: '8192', label: '8 GB'},
  {value: '16384', label: '16 GB'},
];

function downloadStatusLabel(item: DownloadItem): string {
  switch (item.status) {
    case 'queued':
      return 'Sırada';
    case 'downloading': {
      // progress arka uçtan zaten 0–100 gelir.
      const pct = Math.max(0, Math.min(100, Math.round(item.progress)));
      const speed = item.speedBps && item.speedBps > 0 ? `${formatBytes(item.speedBps)}/sn` : null;
      const eta = item.etaSec ? formatEta(item.etaSec) : null;
      return [
        item.totalSegments > 0 ? `İndiriliyor • %${pct} (${item.completedSegments}/${item.totalSegments})` : `İndiriliyor • %${pct}`,
        speed,
        eta,
      ]
        .filter(Boolean)
        .join(' • ');
    }
    case 'converting':
      return "MP4'e dönüştürülüyor…";
    case 'completed':
      return 'Tamamlandı';
    case 'cancelled':
      return 'İptal edildi';
    case 'failed':
      return item.error ? `Hata: ${item.error}` : 'Başarısız';
  }
}

function isActiveDownload(item: DownloadItem): boolean {
  return item.status === 'queued' || item.status === 'downloading' || item.status === 'converting';
}

/** Ana sayfada süren indirmeler: kaç parça indi, kaçı kaldı. Yoksa hiçbir şey göstermez. */
export function ActiveDownloads({onOpen}: {onOpen: () => void}) {
  const [items, setItems] = useState<DownloadItem[]>([]);
  // Telefonda alt gezinme çubuğu (3.75rem) var; düğme onun üstünde durur.
  const isPhone = useMediaQuery('(max-width: 45rem)', false);
  useEffect(() => {
    if (!isTauriRuntime()) return undefined;
    let alive = true;
    const load = () => {
      if (document.visibilityState !== 'visible') return;
      listDownloads()
        .then(list => {
          if (alive) setItems(list.filter(isActiveDownload));
        })
        .catch(() => {});
    };
    load();
    const timer = window.setInterval(load, 2500);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, []);

  if (items.length === 0) return null;
  const percent = Math.round(items.reduce((sum, item) => sum + Math.max(0, Math.min(100, item.progress)), 0) / items.length);
  const done = items.reduce((sum, item) => sum + item.bytesDownloaded, 0);
  // Toplam boyut bilinmiyor: indirilen bayt ve yüzdeden tahmin edilir (yüzde 0 iken tahmin yok).
  const total = items.every(item => item.progress > 0) ? items.reduce((sum, item) => sum + (item.bytesDownloaded * 100) / item.progress, 0) : 0;
  const size = total > 0 ? `${formatBytes(done)} / ~${formatBytes(total)}` : formatBytes(done);
  const label = `${items.length === 1 ? 'İndiriliyor' : `${items.length} indirme`} · %${percent} · ${size}`;
  /* Yüzen düğme: başlığı kaplamadan sağ altta durur; ayrıntı İndirilenler penceresinde. */
  return (
    <VStack style={{position: 'fixed', insetBlockEnd: isPhone ? 'calc(3.75rem + env(safe-area-inset-bottom) + var(--spacing-4))' : 'var(--spacing-6)', insetInlineEnd: 'var(--spacing-6)', zIndex: 10}}>
      <Button label={label} variant="primary" elevation="high" icon={<Icon icon={DownloadSimple} />} onClick={onOpen} />
    </VStack>
  );
}

/** Çevrimdışı indirmeler listesi, depolama sınırı ve izlendikten sonra silme ayarı. */
export function DownloadsDialog({onClose, onPlay}: {onClose: () => void; onPlay?: (item: DownloadItem) => void}) {
  const settings = useDownloadSettings();
  const [items, setItems] = useState<DownloadItem[] | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const supported = isTauriRuntime();
  const [folder, setFolder] = useState<string | null>(null);
  useEffect(() => {
    if (supported) downloadFolder().then(setFolder, () => {});
  }, [supported]);
  const reveal = (id?: string) => revealDownload(id).catch(err => setError(errorText(err)));
  // Üst üste binen yenilemelerde (zamanlayıcı + düğme) eski yanıt yenisinin üstüne yazmasın;
  // pencere kapandıktan sonra gelen yanıt da durumu değiştirmesin.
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

  const hasActive = useMemo(
    () => Boolean(items?.some(i => i.status === 'queued' || i.status === 'downloading' || i.status === 'converting')),
    [items],
  );

  useEffect(() => {
    if (!hasActive) return undefined;
    // Uygulama arka plandayken boşuna sorgulama yapılmasın.
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void refresh();
    }, 2500);
    return () => window.clearInterval(timer);
  }, [hasActive, refresh]);

  const totalBytes = useMemo(
    () => (items ?? []).reduce((sum, i) => sum + (Number.isFinite(i.bytesDownloaded) ? i.bytesDownloaded : 0), 0),
    [items],
  );

  const handleAction = async (item: DownloadItem, retry = false) => {
    setBusyId(item.id);
    setError(null);
    try {
      if (retry) {
        await retryDownload(item.id);
      } else if (item.status === 'queued' || item.status === 'downloading') {
        await cancelDownload(item.id);
      } else {
        await deleteDownload(item.id);
      }
      await refresh();
    } catch (err) {
      if (mountedRef.current) setError(errorText(err));
    } finally {
      if (mountedRef.current) setBusyId(null);
    }
  };

  return (
    <Dialog isOpen width={640} maxHeight="88dvh" onOpenChange={open => !open && onClose()}>
      <Layout
        header={<DialogHeader title="İndirilenler" onOpenChange={open => !open && onClose()} />}
        content={
          <LayoutContent padding={5}>
            <VStack gap={5}>
              <HStack gap={2} vAlign="center">
                <StackItem size="fill">
                  <HStack gap={2} vAlign="center">
                    <Heading level={3}>Dosyalar</Heading>
                    {items && items.length > 0 && <Token label={`${items.length} • ${formatBytes(totalBytes)}`} size="sm" />}
                  </HStack>
                </StackItem>
                <Button label="Yenile" variant="ghost" size="sm" isDisabled={!supported} onClick={() => void refresh()} />
              </HStack>
              {folder && (
                <HStack gap={2} vAlign="center">
                  <StackItem size="fill">
                    <Text type="supporting" maxLines={1}>
                      {folder}
                    </Text>
                  </StackItem>
                  <Button
                    label={/Mac/i.test(navigator.userAgent) ? "Finder'da göster" : 'Klasörü aç'}
                    variant="secondary"
                    size="sm"
                    icon={<Icon icon={FolderOpen} />}
                    onClick={() => void reveal()}
                  />
                </HStack>
              )}
              {error && <Banner status="error" title="İndirme hatası" description={error} collapsible={false} />}
              {!supported ? (
                <EmptyState
                  isCompact
                  title="Masaüstü uygulaması gerekli"
                  description="Çevrimdışı indirme özelliği yalnızca masaüstü uygulamasında çalışır."
                />
              ) : items === null ? (
                <Center padding={6}>
                  <Spinner size="md" label="İndirilenler yükleniyor" />
                </Center>
              ) : items.length === 0 ? (
                <EmptyState
                  isCompact
                  title="Henüz indirilen içerik yok"
                  description="Bir film, bölüm veya IPTV yayınını oynatırken “İndir” ya da “Kaydet” düğmesiyle buraya ekleyebilirsin."
                />
              ) : (
                <List hasDividers density="compact">
                  {items.map(item => {
                    const active = item.status === 'queued' || item.status === 'downloading' || item.status === 'converting';
                    const canResume = Boolean(item.request) && (item.status === 'failed' || item.status === 'cancelled');
                    const kindLabel = item.kind === 'recording' ? 'IPTV Kaydı' : 'Çevrimdışı';
                    const fileType = item.filePath.toLowerCase().endsWith('.mp4') ? 'MP4' : item.filePath ? 'TS' : null;
                    const extras = item.status === 'completed'
                      ? [
                          fileType,
                          item.quality,
                          (item.audioLabels?.length ?? 0) > 1 ? `${item.audioLabels!.length} ses: ${item.audioLabels!.join(', ')}` : null,
                          (item.subtitles?.length ?? 0) > 0 ? `${item.subtitles!.length} altyazı` : null,
                        ]
                      : [];
                    const desc = [kindLabel, downloadStatusLabel(item), formatBytes(item.bytesDownloaded), ...extras, item.note]
                      .filter(Boolean)
                      .join(' • ');
                    return (
                      <ListItem
                        key={item.id}
                        label={item.title}
                        description={
                          active ? (
                            <VStack gap={1}>
                              <ProgressBar
                                label={`${item.title} indirme ilerlemesi`}
                                isLabelHidden
                                value={Math.max(0, Math.min(100, item.progress))}
                                isIndeterminate={item.status !== 'downloading'}
                              />
                              <Text type="supporting">{desc}</Text>
                            </VStack>
                          ) : (
                            desc
                          )
                        }
                        endContent={
                          <HStack gap={1} vAlign="center">
                            {item.status === 'completed' && onPlay && (
                              <Button
                                label="Oynat"
                                variant="primary"
                                size="sm"
                                icon={<Icon icon={Play} />}
                                onClick={() => onPlay(item)}
                              />
                            )}
                            {item.status === 'completed' && item.filePath && (
                              <IconButton
                                label="Dosyayı klasörde göster"
                                variant="ghost"
                                size="sm"
                                icon={<Icon icon={FolderOpen} />}
                                onClick={() => void reveal(item.id)}
                              />
                            )}
                            {canResume && (
                              <Button
                                label="Devam et"
                                variant="primary"
                                size="sm"
                                icon={<Icon icon={Play} />}
                                isDisabled={busyId === item.id}
                                onClick={() => void handleAction(item, true)}
                              />
                            )}
                            <Button
                              label={active ? 'İptal et' : 'Sil'}
                              variant={active ? 'secondary' : 'ghost'}
                              size="sm"
                              isLoading={busyId === item.id}
                              onClick={() => void handleAction(item)}
                            />
                          </HStack>
                        }
                      />
                    );
                  })}
                </List>
              )}
              <Divider />
              <VStack gap={3}>
                <Heading level={3}>Ayarlar</Heading>
                <Selector
                  label="Depolama sınırı"
                  description="Yeni çevrimdışı indirmeler için toplam disk üst sınırı."
                  options={STORAGE_LIMIT_OPTIONS}
                  value={String(settings.maxMb)}
                  onChange={v => updateDownloadSettings({maxMb: Number(v ?? '4096') || 0})}
                />
                <Switch
                  label="İzlendikten sonra otomatik sil"
                  description="İndirilen içerik izlenip bitince depolama alanı açmak için işaretlenir."
                  value={settings.deleteAfterWatch}
                  onChange={v => updateDownloadSettings({deleteAfterWatch: v})}
                />
              </VStack>
            </VStack>
          </LayoutContent>
        }
      />
    </Dialog>
  );
}

/* ──────────── Telefon Kumandası ──────────── */

/** Aynı Wi-Fi ağındaki telefondan uzaktan kumanda sunucusu. */
export function RemoteControlDialog({onClose}: {onClose: () => void}) {
  const [info, setInfo] = useState<RemoteInfo | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const supported = isTauriRuntime();
  const copiedTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(copiedTimer.current), []);

  useEffect(() => {
    let cancelled = false;
    void remoteStatus()
      .then(status => {
        if (!cancelled) setInfo(status);
      })
      .catch(err => {
        if (cancelled) return;
        setError(errorText(err));
        // Durum okunamazsa sonsuz yükleme yerine "Sunucuyu başlat" düğmesi görünsün.
        setInfo({running: false, url: '', address: '', pin: '', port: 0});
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleStart = async () => {
    setBusy(true);
    setError(null);
    setCopied(false);
    try {
      const started = await remoteStart();
      setInfo(started);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const handleStop = async () => {
    setBusy(true);
    setError(null);
    setCopied(false);
    try {
      await remoteStop();
      setInfo({running: false, url: '', address: '', pin: '', port: 0});
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const copyUrl = async () => {
    if (!info?.url) return;
    try {
      await navigator.clipboard.writeText(info.url);
      setCopied(true);
      window.clearTimeout(copiedTimer.current);
      copiedTimer.current = window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };

  return (
    <Dialog isOpen width={560} maxHeight="88dvh" onOpenChange={open => !open && onClose()}>
      <Layout
        header={<DialogHeader title="Telefon Kumandası" onOpenChange={open => !open && onClose()} />}
        content={
          <LayoutContent>
            <VStack gap={4}>
              <Text color="secondary">
                Aynı Wi-Fi ağındaki telefonundan oynatıcıyı yönet, ses ve arama gönder.
              </Text>
              {error && <Banner status="error" title="Bağlantı hatası" description={error} collapsible={false} />}
              {!supported ? (
                <EmptyState
                  isCompact
                  title="Masaüstü uygulaması gerekli"
                  description="Yerel ağ kumanda sunucusu yalnızca masaüstü / uygulama sürümünde başlatılabilir."
                />
              ) : info === null ? (
                <Center padding={6}>
                  <Spinner size="md" label="Sunucu durumu kontrol ediliyor" />
                </Center>
              ) : info.running ? (
                <VStack gap={3}>
                  <Banner
                    status="success"
                    title="LAN sunucusu aktif"
                    description="Telefonunun tarayıcısında aşağıdaki adresi açıp 6 haneli PIN kodunu gir."
                    collapsible={false}
                  />
                  <VStack gap={2}>
                    <Text type="supporting" color="secondary">
                      Adres
                    </Text>
                    <HStack gap={2} vAlign="center" wrap="wrap">
                      <Token label={info.url} />
                      <Button label={copied ? 'Kopyalandı' : 'Adresi kopyala'} variant="secondary" size="sm" onClick={() => void copyUrl()} />
                    </HStack>
                  </VStack>
                  <VStack gap={2}>
                    <Text type="supporting" color="secondary">
                      PIN Kodu
                    </Text>
                    <HStack gap={2} vAlign="center">
                      <Heading level={2}>{info.pin}</Heading>
                      {info.port > 0 && <Token label={`Port ${info.port}`} size="sm" />}
                    </HStack>
                  </VStack>
                  <HStack gap={2}>
                    <Button label="Sunucuyu durdur" variant="secondary" isLoading={busy} onClick={() => void handleStop()} />
                  </HStack>
                </VStack>
              ) : (
                <HStack gap={2}>
                  <Button label="Sunucuyu başlat" variant="primary" isLoading={busy} onClick={() => void handleStart()} />
                </HStack>
              )}
            </VStack>
          </LayoutContent>
        }
        footer={
          <LayoutFooter>
            <HStack hAlign="end">
              <Button label="Kapat" variant="secondary" onClick={onClose} />
            </HStack>
          </LayoutFooter>
        }
      />
    </Dialog>
  );
}
