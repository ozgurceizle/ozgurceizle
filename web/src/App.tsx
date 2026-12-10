import type {ReactNode} from 'react';
import {lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {AppShell} from '@astryxdesign/core/AppShell';
import {MobileNav} from '@astryxdesign/core/MobileNav';
import {SideNavItem, SideNavSection} from '@astryxdesign/core/SideNav';
import {Divider} from '@astryxdesign/core/Divider';
import {TopNav, TopNavHeading, TopNavItem} from '@astryxdesign/core/TopNav';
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
import type {DropdownMenuOption} from '@astryxdesign/core/DropdownMenu';
import {useMediaQuery} from '@astryxdesign/core/hooks';
import {
  UsersThree,
  ArrowsClockwise,
  ArrowsLeftRight,
  CalendarBlank,
  DeviceMobile,
  DownloadSimple,
  UploadSimple,
  MagicWand,
  Screencast,
  BookmarkSimple,
  Heart,
  ChartBar,
  Broadcast,
  Planet,
  Sparkle,
  Shuffle,
  EyeSlash,
  FilmReel,
  FilmSlate,
  GearSix,
  Keyboard,
  House,
  ImageSquare,
  ListBullets,
  MagnifyingGlass,
  Plus,
  SquaresFour,
  Television,
} from '@phosphor-icons/react';

import type {MediaItem} from './api';
import {errorText} from './api';
import {playDownload} from './downloads';
import {PartyDialog} from './party/PartyDialog';
import {usePartyState} from './party/party';
import {usePartyMedia} from './party/usePartyMedia';
import {useActiveProfile} from './profiles';
import type {DownloadItem} from './downloads';
import {isLocal} from './local';
import {RandomDialog} from './RandomDialog';
import {ensureTmdbLanguage} from './artwork';
import {useOzgurceizle} from './useOzgurceizle';
import {hideSplash} from './splash';
import {reloadSettings, useSettings} from './settings';
import {useT} from './i18n';
import {fold, ratingOf, yearOf} from './robot';
import {GENRES, metaOf, useMetaVersion} from './meta';
import {MediaGrid} from './MediaGrid';
import {Discover, isAnime, isAnimeOnly, isArchiveItem, isDocumentaryOrArchive} from './Discover';
import {ProfileSwitcher} from './ProfileSwitcher';
import {ContentRobot} from './ContentRobot';
import {SeriesDialog} from './SeriesDialog';
import {SourcePicker} from './SourcePicker';
import {CastBar} from './CastDialog';
import {resumePosition} from './history';
import {ListNameDialog} from './ListMenu';
import {providerDisplayName} from './sourceNames';
// Oynatıcı ve canlı TV ilk açılışta gerekmez; kullanılınca yüklenir.
const Player = lazy(() => import('./Player').then(m => ({default: m.Player})));
const LiveTv = lazy(() => import('./LiveTv').then(m => ({default: m.LiveTv})));
const PanicSettings = lazy(() => import('./PanicSettings').then(m => ({default: m.PanicSettings})));
const QualitySettings = lazy(() => import('./QualitySettings').then(m => ({default: m.QualitySettings})));
const StatsDialog = lazy(() => import('./StatsDialog').then(m => ({default: m.StatsDialog})));
const TransferDialog = lazy(() => import('./TransferDialog').then(m => ({default: m.TransferDialog})));
const YoutubeDialog = lazy(() => import('./YoutubeDialog').then(m => ({default: m.YoutubeDialog})));
const TmdbSettings = lazy(() => import('./TmdbSettings').then(m => ({default: m.TmdbSettings})));
const DetailPage = lazy(() => import('./DetailPage').then(m => ({default: m.DetailPage})));
const PersonPage = lazy(() => import('./PersonPage').then(m => ({default: m.PersonPage})));
import {PersonCard, matchCatalog} from './TmdbCards';
import {usePeopleSearch} from './tmdbData';
import {Carousel} from '@astryxdesign/core/Carousel';
import type {TmdbTitle} from './TmdbCards';
import type {TmdbRef} from './artwork';
const TvPageDialog = lazy(() => import('./TvPageDialog').then(m => ({default: m.TvPageDialog})));
const SettingsDialog = lazy(() => import('./SettingsDialog').then(m => ({default: m.SettingsDialog})));
const ShortcutsDialog = lazy(() => import('./ShortcutsDialog').then(m => ({default: m.ShortcutsDialog})));
const WizardDialog = lazy(() => import('./DiscoveryDialogs').then(m => ({default: m.WizardDialog})));
const CalendarDialog = lazy(() => import('./DiscoveryDialogs').then(m => ({default: m.CalendarDialog})));
const WhatsNew = lazy(() => import('./DiscoveryDialogs').then(m => ({default: m.WhatsNew})));
const DownloadsDialog = lazy(() => import('./DiscoveryDialogs').then(m => ({default: m.DownloadsDialog})));
const RemoteControlDialog = lazy(() => import('./DiscoveryDialogs').then(m => ({default: m.RemoteControlDialog})));
const CsvImportDialog = lazy(() => import('./CsvImport').then(m => ({default: m.CsvImportDialog})));
import {listenRemoteSearch, listenVoiceSearch} from './remoteControl';
import {checkFollowedPeople} from './personFollow';
import {notifyNewEpisodes, notifyNow} from './notify';
import {takeDueReminders} from './liveExtras';
import {useToast} from '@astryxdesign/core/Toast';
import {ListDropDrawer} from './ListDropDrawer';
import {clearRecentSearches, useRecentSearches} from './recentSearches';
import {initTvPage} from './cast';
import {qualityLabel, useMaxVideoHeight} from './quality';
import {hasNativePlayer} from './nativePlayer';
import {initPanicShortcut, usePanicShortcut} from './panic';
import {FAVORITES_ID, WATCH_LATER_ID, addToList, createList, deleteList, isBuiltInList, listItems, removeFromList, renameList, useLists} from './lists';

type BrowseSection = 'discover' | 'all' | 'movie' | 'series' | 'anime' | 'docs' | 'live';
/** A browse section, or one of the user's lists (`list:<id>`). */
type Section = BrowseSection | `list:${string}`;

// Bu modül profil seçildikten sonra yüklenir: o profilin kişisel ayarlarını oku.
reloadSettings();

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
const SORT_OPTIONS = [
  {value: 'default', label: 'Önerilen sıralama'},
  {value: 'newest', label: 'Yeni çıkanlar'},
  {value: 'rating', label: 'En yüksek puan'},
  {value: 'oldest', label: 'En eskiler'},
  {value: 'title', label: 'Ada göre'},
];
/** Süre sitelerin sayfalarından okunur; henüz okunmamış içerik süre filtresinde görünmez. */
const DURATION_FILTERS = [
  {value: 'all', label: 'Her süre'},
  {value: 'short', label: '90 dk altı'},
  {value: 'mid', label: '90–120 dk'},
  {value: 'long', label: '2 saatten uzun'},
];
const LANGUAGE_FILTERS = [
  {value: 'all', label: 'Tümü'},
  {value: 'tr', label: 'Türkçe'},
  {value: 'en', label: 'İngilizce'},
  {value: 'ko', label: 'Korece'},
  {value: 'ja', label: 'Japonca'},
  {value: 'es', label: 'İspanyolca'},
  {value: 'fr', label: 'Fransızca'},
];
const TMDB_ARTWORK_CACHE_KEY = 'ozgurceizle:tmdb-artwork:v3';

function normalizeArtworkKey(text: string): string {
  return text
    .toLocaleLowerCase('tr-TR')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/ı/g, 'i')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function readOriginalLanguages(): Record<string, string> {
  try {
    const raw = window.localStorage.getItem(TMDB_ARTWORK_CACHE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, {o?: string}>;
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (v && typeof v.o === 'string' && v.o) out[k] = v.o.toLowerCase();
    }
    return out;
  } catch {
    return {};
  }
}
/** Üst üste açılan sayfalar: içerik, kataloğda olmayan yapım, kişi. */
type Page =
  | {kind: 'item'; item: MediaItem}
  | {kind: 'title'; ref: TmdbRef; title: string}
  | {kind: 'person'; id: number};

/** Below this width the top menu shows icons only. */
const NARROW_QUERY = '(max-width: 900px)';
const PHONE_QUERY = '(max-width: 560px)';

export function App() {
  const t = useT();
  const isNarrow = useMediaQuery(NARROW_QUERY, false);
  const isPhone = useMediaQuery(PHONE_QUERY, false);
  // Sade mod (varsayılan): akış platformu kadar az düğme. Araçlar Gelişmiş modda.
  const {advancedMode: advanced} = useSettings();
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const [isMobileNavOpen, setIsMobileNavOpen] = useState(false);
  const [isTmdbOpen, setIsTmdbOpen] = useState(false);
  const [pages, setPages] = useState<Page[]>([]);
  const zs = useOzgurceizle();
  usePartyMedia(zs);
  const {
    providers, catalog, results, isLoading, isSearching, error, activeQuery,
    loadPopular, runSearch, clearSearch, series, setSeries, busyUrl, loadingEpisodeUrl,
    player, setPlayer, openMovie, playEpisode,
  } = zs;
  // Vitrinin ilk içerikleri gelince (ya da hata çıkınca) açılış ekranı kalkar.
  useEffect(() => {
    if (!isLoading || catalog.length > 0) hideSplash();
  }, [isLoading, catalog.length]);

  const [section, setSection] = useState<Section>('discover');
  const [providerFilter, setProviderFilter] = useState('all');
  const [yearFilter, setYearFilter] = useState('all');
  const [ratingFilter, setRatingFilter] = useState('0');
  const [sortOrder, setSortOrder] = useState('default');
  const [multiOnly, setMultiOnly] = useState(false);
  const [genreFilter, setGenreFilter] = useState('all');
  const [durationFilter, setDurationFilter] = useState('all');
  const [originFilter, setOriginFilter] = useState<'all' | 'local' | 'foreign'>('all');
  const [languageFilter, setLanguageFilter] = useState('all');
  const metaVersion = useMetaVersion();
  // "Yerli" veya orijinal dil seçilince TMDB'de dil bilgisi olmayan içeriklere bakılır; geldikçe liste yenilenir.
  const [langVersion, setLangVersion] = useState(0);
  useEffect(() => {
    if (originFilter === 'all' && languageFilter === 'all') return undefined;
    let timer: number | undefined;
    const stop = ensureTmdbLanguage(catalog, () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setLangVersion(v => v + 1), 400);
    });
    return () => {
      stop();
      window.clearTimeout(timer);
    };
  }, [originFilter, languageFilter, catalog]);
  const originalLanguages = useMemo(
    () => (languageFilter === 'all' ? {} : readOriginalLanguages()),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [languageFilter, langVersion],
  );
  // Sade moda dönünce yalnız Gelişmiş modda görünen süzgeçler sıfırlanır; görünmeyen bir süzgeç listeyi daraltmasın.
  useEffect(() => {
    if (advanced) return;
    setProviderFilter('all');
    setYearFilter('all');
    setRatingFilter('0');
    setMultiOnly(false);
    setOriginFilter('all');
    setDurationFilter('all');
    setLanguageFilter('all');
  }, [advanced]);
  const hasFilters =
    yearFilter !== 'all' ||
    ratingFilter !== '0' ||
    multiOnly ||
    genreFilter !== 'all' ||
    originFilter !== 'all' ||
    durationFilter !== 'all' ||
    languageFilter !== 'all';
  const byFilters = useCallback(
    (item: MediaItem) => {
      const year = yearOf(item);
      if (yearFilter === 'old' && !(year > 0 && year < 2000)) return false;
      if (yearFilter !== 'all' && yearFilter !== 'old' && year < Number(yearFilter)) return false;
      if (ratingOf(item) < Number(ratingFilter)) return false;
      if (multiOnly && item.alternateMatches.length === 0) return false;
      if (genreFilter !== 'all' && !metaOf(item)?.genres.includes(genreFilter)) return false;
      if (durationFilter !== 'all') {
        const minutes = metaOf(item)?.durationMin ?? 0;
        if (!minutes) return false;
        if (durationFilter === 'short' && minutes > 90) return false;
        if (durationFilter === 'mid' && (minutes <= 90 || minutes > 120)) return false;
        if (durationFilter === 'long' && minutes <= 120) return false;
      }
      if (originFilter !== 'all' && isLocal(item) !== (originFilter === 'local')) return false;
      if (languageFilter !== 'all') {
        const key = `${item.mediaType}|${normalizeArtworkKey(item.originalTitle || item.title)}|${item.year ?? ''}`;
        const lang = originalLanguages[key] ?? (isLocal(item) ? 'tr' : null);
        if (lang !== languageFilter) return false;
      }
      return true;
    },
    // metaVersion / langVersion: re-filter as genres and TMDB languages arrive.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [yearFilter, ratingFilter, multiOnly, genreFilter, originFilter, durationFilter, languageFilter, originalLanguages, metaVersion, langVersion],
  );
  const [query, setQuery] = useState('');
  const lists = useLists();
  const panic = usePanicShortcut();
  const [isPanicOpen, setIsPanicOpen] = useState(false);
  const [isQualityOpen, setIsQualityOpen] = useState(false);
  const [isStatsOpen, setIsStatsOpen] = useState(false);
  const [isTransferOpen, setIsTransferOpen] = useState(false);
  const [isTvPageOpen, setIsTvPageOpen] = useState(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [isPartyOpen, setIsPartyOpen] = useState(false);
  const party = usePartyState();
  const activeProfile = useActiveProfile();
  const [isShortcutsOpen, setIsShortcutsOpen] = useState(false);
  const [isRandomOpen, setIsRandomOpen] = useState(false);
  const [isWizardOpen, setIsWizardOpen] = useState(false);
  const [isCalendarOpen, setIsCalendarOpen] = useState(false);
  const [isImportOpen, setIsImportOpen] = useState(false);
  const [isDownloadsOpen, setIsDownloadsOpen] = useState(false);
  const [isRemoteOpen, setIsRemoteOpen] = useState(false);
  const showToast = useToast();
  // Android TV sesli arama (`ozgurceizle:voice`) ve LAN telefon kumandasından gelen arama komutları.
  useEffect(() => {
    const applySpokenQuery = (spoken: string) => {
      setPages([]);
      setIsSearchOpen(true);
      setQuery(spoken);
      void runSearch(spoken);
    };
    const stopVoice = listenVoiceSearch(applySpokenQuery);
    const stopRemote = listenRemoteSearch(applySpokenQuery);
    return () => {
      stopVoice();
      stopRemote();
    };
  }, [runSearch]);
  // Takip edilen oyuncu / yönetmenlerin kataloğa yeni düşen yapımları (açılıştan biraz sonra).
  const hasCatalog = catalog.length > 0;
  useEffect(() => {
    if (!hasCatalog) return undefined;
    const timer = window.setTimeout(() => {
      void checkFollowedPeople(catalog).then(found => {
        for (const hit of found.slice(0, 3)) {
          const body = `${hit.person}: “${hit.item.title}” artık kaynaklarda`;
          showToast({body, uniqueID: `person-${hit.item.url}`});
          void notifyNewEpisodes(body);
        }
      });
    }, 12_000);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasCatalog]);
  // Program hatırlatıcıları: başlamadan 5 dakika önce (uygulama açıkken).
  useEffect(() => {
    const check = () => {
      for (const reminder of takeDueReminders()) {
        const minutes = Math.max(0, Math.round((reminder.start - Date.now() / 1000) / 60));
        const body = `${reminder.channelName}: “${reminder.title}” ${minutes > 0 ? `${minutes} dakika sonra başlıyor` : 'başlıyor'}`;
        showToast({body, uniqueID: `reminder-${reminder.channelId}-${reminder.start}`});
        void notifyNow(body);
      }
    };
    check();
    const timer = window.setInterval(check, 30_000);
    return () => window.clearInterval(timer);
  }, [showToast]);
  useEffect(() => initTvPage(), []);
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
  const [isEditingList, setIsEditingList] = useState(false);
  useEffect(() => setIsEditingList(false), [section]);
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
    const filtered = source.filter(item => {
      if (!isSearchView && section === 'docs') return isDocumentaryOrArchive(item) && byProvider(item) && byFilters(item);
      if (!isSearchView && section === 'anime') return isAnime(item) && byProvider(item) && byFilters(item);
      if (!isSearchView && (section === 'movie' || section === 'series')) {
        if (item.mediaType !== section || isArchiveItem(item) || isAnimeOnly(item)) return false;
      }
      return byProvider(item) && byFilters(item);
    });
    if (sortOrder === 'default') return filtered;
    return [...filtered].sort((a, b) => {
      if (sortOrder === 'newest') return (yearOf(b) || 0) - (yearOf(a) || 0);
      if (sortOrder === 'oldest') return (yearOf(a) || 9999) - (yearOf(b) || 9999);
      if (sortOrder === 'rating') return ratingOf(b) - ratingOf(a);
      return fold(a.title).localeCompare(fold(b.title), 'tr');
    });
  }, [isSearchView, results, catalog, section, byProvider, byFilters, sortOrder]);
  const discoverItems = useMemo(() => catalog.filter(byProvider), [catalog, byProvider]);

  const providerOptions = useMemo(
    () => [
      {value: 'all', label: `Tüm kaynaklar (${providers.length})`},
      ...providers.map(p => ({value: p.id, label: providerDisplayName(p, false)})),
    ],
    [providers],
  );

  const searchBox = useRef<HTMLElement | null>(null);
  // Telefonda üst çubuğun ortası menüye katlanır; arama kutusu menünün içindedir.
  const mobileSearchBox = useRef<HTMLElement | null>(null);
  const openMobileSearch = useCallback(() => {
    setIsMobileNavOpen(true);
    // Menü açılıp kutu yerleşince imleç kutuya girer.
    window.setTimeout(() => mobileSearchBox.current?.querySelector('input')?.focus(), 150);
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (player || series) return;
      const target = e.target as HTMLElement | null;
      const typing = target?.tagName === 'INPUT' || target?.tagName === 'TEXTAREA' || Boolean(target?.isContentEditable);
      if (e.key === '?' && !typing) {
        e.preventDefault();
        setIsShortcutsOpen(true);
        return;
      }
      if (e.key === '/' && !typing) {
        e.preventDefault();
        setIsSearchOpen(true);
        window.setTimeout(() => searchBox.current?.querySelector('input')?.focus(), 0);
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
  const openDetail = useCallback((item: MediaItem) => setPages([{kind: 'item', item}]), []);
  const pushPage = (page: Page) => setPages(stack => [...stack, page].slice(-12));
  const openTitle = (title: TmdbTitle) => {
    const match = matchCatalog(catalog, title);
    pushPage(match ? {kind: 'item', item: match} : {kind: 'title', ref: {id: title.id, type: title.type}, title: title.title});
  };
  const searchFor = (text: string) => {
    setPages([]);
    setQuery(text);
    void runSearch(text);
  };
  /** Vitrindeki Oynat: film doğrudan kaynak seçimine, dizi kendi sayfasına. */
  const playOrOpen = (item: MediaItem) => (item.mediaType === 'series' ? openDetail(item) : void openMovie(item));
  const topPage = pages[pages.length - 1] ?? null;
  /** İçerik sayfasındaki tür etiketi: o türün bütün içerikleri. */
  const openGenre = (genre: string) => {
    setPages([]);
    setQuery('');
    clearSearch();
    setSection('all');
    setGenreFilter(genre);
  };
  const people = usePeopleSearch(activeQuery);

  const showDiscover = section === 'discover' && !isSearchView;
  const showList = activeList !== null && !isSearchView;
  const showLive = section === 'live' && !isSearchView;
  const sectionTitles: Record<BrowseSection, string> = {
    discover: t('nav.home'),
    all: t('nav.allTitles'),
    movie: t('nav.movies'),
    series: t('nav.series'),
    anime: 'Anime',
    docs: 'Belgesel & NASA',
    live: t('nav.live'),
  };
  const heading = isSearchView
    ? `“${activeQuery}” ${t('search.resultsSuffix')}`
    : activeList
      ? activeList.name
      : sectionTitles[section as BrowseSection];
  const count = showDiscover ? discoverItems.length : showList ? activeListItems.length : gridItems.length;
  const busy = isLoading || isSearching;
  const refresh = () => (isSearchView ? void runSearch(activeQuery) : void loadPopular(true));

  const isSearchVisible = isSearchOpen || query.length > 0;
  const recentSearches = useRecentSearches();
  const navItem = (target: BrowseSection, label: string, icon: typeof House) => {
    const selected = section === target && !isSearchView;
    return (
      <TopNavItem
        label={label}
        aria-label={label}
        aria-current={selected ? 'page' : undefined}
        icon={isNarrow ? <Icon icon={icon} /> : undefined}
        isIconOnly={isNarrow}
        isSelected={selected}
        onClick={event => {
          event.preventDefault();
          goTo(target);
        }}
      />
    );
  };
  const mobileNavItem = (target: BrowseSection, label: string, icon: typeof House) => {
    const selected = section === target && !isSearchView;
    return (
      <SideNavItem
        label={label}
        icon={<Icon icon={icon} />}
        isSelected={selected}
        onClick={event => {
          event.preventDefault();
          setIsMobileNavOpen(false);
          goTo(target);
        }}
      />
    );
  };
  const listMenuItems: DropdownMenuOption[] = [
    ...lists.map(list => ({
      id: list.id,
      label: list.name,
      icon: <Icon icon={list.id === WATCH_LATER_ID ? BookmarkSimple : list.id === FAVORITES_ID ? Heart : ListBullets} />,
      endContent: list.entries.length > 0 ? String(list.entries.length) : undefined,
      onClick: () => goTo(`list:${list.id}`),
    })),
    {type: 'divider'},
    {id: 'new', label: t('nav.newList'), icon: <Icon icon={Plus} />, onClick: () => setNaming({mode: 'new', withItem: null})},
  ];
  const settingsItems: DropdownMenuOption[] = [
    {id: 'settings', label: t('action.settings'), icon: <Icon icon={GearSix} />, onClick: () => setIsSettingsOpen(true)},
    {id: 'shortcuts', label: t('action.shortcuts'), icon: <Icon icon={Keyboard} />, endContent: '?', onClick: () => setIsShortcutsOpen(true)},
    {id: 'wizard', label: t('action.wizard'), icon: <Icon icon={MagicWand} />, onClick: () => setIsWizardOpen(true)},
    {id: 'calendar', label: t('action.calendar'), icon: <Icon icon={CalendarBlank} />, onClick: () => setIsCalendarOpen(true)},
    {id: 'stats', label: t('action.stats'), icon: <Icon icon={ChartBar} />, onClick: () => setIsStatsOpen(true)},
    {id: 'transfer', label: t('action.transfer'), icon: <Icon icon={ArrowsLeftRight} />, onClick: () => setIsTransferOpen(true)},
    {id: 'import', label: t('action.import'), icon: <Icon icon={UploadSimple} />, onClick: () => setIsImportOpen(true)},
    {id: 'downloads', label: 'İndirilenler', icon: <Icon icon={DownloadSimple} />, onClick: () => setIsDownloadsOpen(true)},
    {
      id: 'remote',
      label: 'Telefon Kumandası / Birlikte İzle (LAN)',
      icon: <Icon icon={DeviceMobile} />,
      onClick: () => setIsRemoteOpen(true),
    },
    {id: 'tvpage', label: t('action.tvPage'), icon: <Icon icon={Screencast} />, onClick: () => setIsTvPageOpen(true)},
    {id: 'tmdb', label: t('action.tmdb'), icon: <Icon icon={ImageSquare} />, onClick: () => setIsTmdbOpen(true)},
    ...(hasQualitySetting
      ? [{id: 'quality', label: t('action.quality'), icon: <Icon icon={FilmReel} />, endContent: qualityLabel(maxHeight), onClick: () => setIsQualityOpen(true)}]
      : []),
    ...(panic.isAvailable
      ? [{id: 'panic', label: t('action.panic'), icon: <Icon icon={EyeSlash} />, endContent: panic.shortcut ?? t('action.panicOff'), onClick: () => setIsPanicOpen(true)}]
      : []),
    {type: 'divider'},
    {id: 'refresh', label: t('action.refresh'), icon: <Icon icon={ArrowsClockwise} />, onClick: refresh},
  ];

  /** İndirilenlerden oynat: dosya yerel vekilden (Range destekli) açılır, internet gerekmez. */
  const playOffline = async (item: DownloadItem) => {
    try {
      const {videoUrl, subtitles} = await playDownload(item.id);
      const subs = subtitles.map((s, i) => ({
        file: s.url,
        label: s.label,
        language: s.language,
        default: i === subtitles.findIndex(x => /^tr|türk/i.test(`${x.language} ${x.label}`)),
      }));
      const variant = {label: 'İndirilen dosya', streamUrl: videoUrl, referer: '', quality: item.quality ?? '', isHls: false, subtitles: subs};
      setIsDownloadsOpen(false);
      setIsSettingsOpen(false);
      setPlayer({title: item.title, mediaUrl: videoUrl, stream: {...variant, sources: [variant]}, item: null, series: null, episode: null, startIndex: 0});
    } catch (err) {
      showToast({body: `Oynatılamadı: ${errorText(err)}`, type: 'error', uniqueID: 'offline-play'});
    }
  };

  // Eski dişli menüsündeki araçlar artık Ayarlar sayfasında ("Araçlar").
  const settingsTools = settingsItems.flatMap(item =>
    'id' in item && item.id !== 'settings' && 'onClick' in item && item.onClick
      ? [{
          id: String(item.id),
          label: String(item.label),
          icon: item.icon as ReactNode,
          endContent: typeof item.endContent === 'string' ? item.endContent : undefined,
          onClick: item.onClick as () => void,
        }]
      : [],
  );

  return (
    <AppShell
      contentPadding={isNarrow ? 3 : 6}
      mobileNav={{
        isOpen: isMobileNavOpen,
        onOpenChange: setIsMobileNavOpen,
        content: (
          <MobileNav
            header={
              <TopNavHeading heading="Özgürce İzle" />
            }
            label={t('nav.menu')}
          >
            <VStack gap={3}>
              <StackItem ref={mobileSearchBox}>
                <TextInput
                  label={t('search.label')}
                  isLabelHidden
                  type="search"
                  placeholder={t('search.placeholder')}
                  value={query}
                  onChange={setQuery}
                  onEnter={() => {
                    setIsMobileNavOpen(false);
                    void runSearch(query);
                  }}
                  startIcon="search"
                  hasClear
                  width="100%"
                />
              </StackItem>
              <SideNavSection title={t('nav.menu')} isHeaderHidden>
                {mobileNavItem('discover', t('nav.home'), House)}
                {mobileNavItem('series', t('nav.series'), Television)}
                {mobileNavItem('movie', t('nav.movies'), FilmSlate)}
                {advanced && mobileNavItem('anime', 'Anime', Sparkle)}
                {advanced && mobileNavItem('docs', 'Belgesel & NASA', Planet)}
                {advanced && mobileNavItem('live', t('nav.live'), Broadcast)}
                {advanced && mobileNavItem('all', t('nav.all'), SquaresFour)}
              </SideNavSection>
              <Divider />
              <SideNavSection title={t('nav.lists')}>
                {lists.map(list => (
                  <SideNavItem
                    key={list.id}
                    label={list.name}
                    icon={<Icon icon={list.id === WATCH_LATER_ID ? BookmarkSimple : list.id === FAVORITES_ID ? Heart : ListBullets} />}
                    isSelected={activeList?.id === list.id && !isSearchView}
                    endContent={list.entries.length > 0 ? <Token label={String(list.entries.length)} size="sm" /> : undefined}
                    onClick={event => {
                      event.preventDefault();
                      setIsMobileNavOpen(false);
                      goTo(`list:${list.id}`);
                    }}
                  />
                ))}
                <SideNavItem
                  label={t('nav.newList')}
                  icon={<Icon icon={Plus} />}
                  onClick={event => {
                    event.preventDefault();
                    setIsMobileNavOpen(false);
                    setNaming({mode: 'new', withItem: null});
                  }}
                />
              </SideNavSection>
              <Divider />
              <SideNavSection title={t('action.settings')}>
                {advanced && (
                  <>
                    <SideNavItem
                      label={t('action.wizard')}
                      icon={<Icon icon={MagicWand} />}
                      isDisabled={catalog.length === 0}
                      onClick={event => {
                        event.preventDefault();
                        setIsMobileNavOpen(false);
                        setIsWizardOpen(true);
                      }}
                    />
                    <SideNavItem
                      label={t('action.random')}
                      icon={<Icon icon={Shuffle} />}
                      isDisabled={catalog.length === 0}
                      onClick={event => {
                        event.preventDefault();
                        setIsMobileNavOpen(false);
                        setIsRandomOpen(true);
                      }}
                    />
                    <SideNavItem
                      label={party.status === 'connected' ? party.peerName || 'Birlikte İzle' : 'Birlikte İzle'}
                      icon={<Icon icon={UsersThree} />}
                      onClick={event => {
                        event.preventDefault();
                        setIsMobileNavOpen(false);
                        setIsPartyOpen(true);
                      }}
                    />
                    <SideNavItem
                      label="İndirilenler"
                      icon={<Icon icon={DownloadSimple} />}
                      onClick={event => {
                        event.preventDefault();
                        setIsMobileNavOpen(false);
                        setIsDownloadsOpen(true);
                      }}
                    />
                  </>
                )}
                <SideNavItem
                  label={t('action.settings')}
                  icon={<Icon icon={GearSix} />}
                  onClick={event => {
                    event.preventDefault();
                    setIsMobileNavOpen(false);
                    setIsSettingsOpen(true);
                  }}
                />
              </SideNavSection>
            </VStack>
          </MobileNav>
        ),
      }}
      topNav={
        <TopNav
          label={t('nav.menu')}
          heading={
            <TopNavHeading
              logo={<img src="./logo.svg" alt="" width={28} height={28} />}
              heading={isNarrow ? undefined : 'Özgürce İzle'}
            />
          }
          startContent={
            <HStack gap={1} vAlign="center">
              {!isPhone && navItem('discover', t('nav.home'), House)}
              {!isPhone && navItem('series', t('nav.series'), Television)}
              {!isPhone && navItem('movie', t('nav.movies'), FilmSlate)}
              {advanced && !isPhone && navItem('anime', 'Anime', Sparkle)}
              {advanced && !isPhone && navItem('docs', 'Belgesel & NASA', Planet)}
              {advanced && !isPhone && navItem('live', t('nav.live'), Broadcast)}
              {advanced && !isNarrow && !isPhone && navItem('all', t('nav.all'), SquaresFour)}
              <DropdownMenu
                button={{
                  label: t('nav.lists'),
                  variant: activeList && !isSearchView ? 'secondary' : 'ghost',
                  isIconOnly: isNarrow,
                  icon: isNarrow ? <Icon icon={ListBullets} /> : undefined,
                }}
                hasChevron={!isNarrow}
                menuWidth={240}
                items={listMenuItems}
              />
            </HStack>
          }
          endContent={
            <HStack gap={1} vAlign="center">
              {!isPhone && (isSearchVisible ? (
                  <StackItem ref={searchBox}>
                    <TextInput
                      label={t('search.label')}
                      isLabelHidden
                      type="search"
                      placeholder={t('search.placeholder')}
                      value={query}
                      onChange={setQuery}
                      onEnter={() => void runSearch(query)}
                      onBlur={() => query.length === 0 && setIsSearchOpen(false)}
                      startIcon="search"
                      hasClear
                      width={isPhone ? 140 : isNarrow ? 180 : 260}
                    />
                  </StackItem>
                ) : (
                  <IconButton
                    label={t('search.label')}
                    aria-label={t('search.label')}
                    tooltip={t('search.tooltip')}
                    variant="ghost"
                    icon={<Icon icon={MagnifyingGlass} />}
                    onClick={() => {
                      setIsSearchOpen(true);
                      window.setTimeout(() => searchBox.current?.querySelector('input')?.focus(), 0);
                    }}
                  />
                ))}
              {isPhone && (
                <IconButton
                  label={t('search.label')}
                  aria-label={t('search.label')}
                  variant="ghost"
                  icon={<Icon icon={MagnifyingGlass} />}
                  onClick={openMobileSearch}
                />
              )}
              {advanced && !isPhone && (
                <IconButton
                  label={t('action.wizard')}
                  aria-label={t('action.wizard')}
                  tooltip={t('action.wizardTooltip')}
                  variant="ghost"
                  icon={<Icon icon={MagicWand} />}
                  isDisabled={catalog.length === 0}
                  onClick={() => setIsWizardOpen(true)}
                />
              )}
              {advanced && !isPhone && (
                <IconButton
                  label={t('action.random')}
                  aria-label={t('action.random')}
                  tooltip={t('action.randomTooltip')}
                  variant="ghost"
                  icon={<Icon icon={Shuffle} />}
                  isLoading={zs.isRandomLoading}
                  isDisabled={catalog.length === 0}
                  onClick={() => setIsRandomOpen(true)}
                />
              )}
              {(advanced || party.status === 'connected') && (
              <Button
                label={party.status === 'connected' ? party.peerName || 'Birlikte İzle' : 'Birlikte İzle'}
                tooltip="Birlikte İzle (sunucusuz, cihazdan cihaza)"
                variant={party.status === 'connected' ? 'primary' : 'ghost'}
                isIconOnly={party.status !== 'connected'}
                icon={<Icon icon={UsersThree} />}
                onClick={() => setIsPartyOpen(true)}
              />
              )}
              <Button
                label={t('action.settings')}
                tooltip={t('action.settings')}
                variant="ghost"
                isIconOnly
                icon={<Icon icon={GearSix} />}
                onClick={() => setIsSettingsOpen(true)}
              />
              {advanced && (
                <IconButton
                  label="İndirilenler"
                  aria-label="İndirilenler"
                  tooltip="İndirilenler"
                  variant="ghost"
                  icon={<Icon icon={DownloadSimple} />}
                  onClick={() => setIsDownloadsOpen(true)}
                />
              )}
              <ProfileSwitcher />
            </HStack>
          }
        />
      }>
      <VStack gap={6}>
        <CastBar />
        {isSearchOpen && query.length === 0 && recentSearches.length > 0 && (
          <HStack gap={2} wrap="wrap" vAlign="center">
            <Text type="supporting" color="secondary">
              {t('search.recent')}
            </Text>
            {recentSearches.map(q => (
              <Button
                key={q}
                label={q}
                aria-label={`${t('search.label')}: ${q}`}
                variant="secondary"
                size="sm"
                onMouseDown={e => e.preventDefault()}
                onClick={() => {
                  setQuery(q);
                  void runSearch(q);
                }}
              />
            ))}
            <Button label={t('search.clear')} variant="ghost" size="sm" onMouseDown={e => e.preventDefault()} onClick={clearRecentSearches} />
          </HStack>
        )}
        {error && <Banner status="error" title="İçerikler yüklenemedi" description={error} collapsible={false} />}
        {zs.offlineSince !== null && (
          <Banner
            status="warning"
            title="İnternet bağlantısı yok"
            description={`${new Date(zs.offlineSince).toLocaleDateString('tr-TR')} tarihinde kaydedilen liste gösteriliyor. Bağlantı gelince kendiliğinden yenilenir.`}
            collapsible={false}
          />
        )}
        {noTitleMatch && (
          <Banner
            status="info"
            title={`“${activeQuery}” için tam eşleşme bulunamadı`}
            description="Aşağıdakiler sitelerin açıklamalarına göre benzer bulduğu sonuçlar; aradığın içerik olmayabilir."
            collapsible={false}
          />
        )}
        {!showDiscover && (
          <VStack gap={4}>
            <HStack gap={3} vAlign="center" wrap="wrap">
              <StackItem size="fill">
                <HStack gap={3} vAlign="center">
                  <Heading level={1}>{heading}</Heading>
                  {!busy && !showLive && <Token label={`${count} ${t('action.itemsCount')}`} size="sm" />}
                </HStack>
              </StackItem>
              {showList && activeListItems.length > 0 && (
                <Button
                  label={isEditingList ? t('action.done') : t('action.edit')}
                  variant={isEditingList ? 'primary' : 'ghost'}
                  onClick={() => setIsEditingList(v => !v)}
                />
              )}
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
              {advanced && !showLive && (
                <Selector
                  label="Kaynak"
                  isLabelHidden
                  width={220}
                  options={providerOptions}
                  value={providerFilter}
                  onChange={v => setProviderFilter(v ?? 'all')}
                />
              )}
            </HStack>
            {!showLive && !showList && (
              <HStack gap={3} vAlign="center" wrap="wrap">
                {advanced && (
                  <Selector
                    label="Yıl"
                    isLabelHidden
                    width={190}
                    options={YEAR_FILTERS}
                    value={yearFilter}
                    onChange={v => setYearFilter(v ?? 'all')}
                  />
                )}
                <Selector
                  label="Tür"
                  isLabelHidden
                  width={170}
                  options={[{value: 'all', label: 'Her tür'}, ...GENRES.map(g => ({value: g, label: g}))]}
                  value={genreFilter}
                  onChange={v => setGenreFilter(v ?? 'all')}
                />
                {advanced && (
                  <Selector
                    label="Yapım"
                    isLabelHidden
                    width={150}
                    options={[
                      {value: 'all', label: 'Yerli ve yabancı'},
                      {value: 'local', label: 'Yerli'},
                      {value: 'foreign', label: 'Yabancı'},
                    ]}
                    value={originFilter}
                    onChange={v => setOriginFilter((v as 'all' | 'local' | 'foreign' | null) ?? 'all')}
                  />
                )}
                {advanced && (
                  <Selector
                    label="Orijinal dil"
                    isLabelHidden
                    width={150}
                    options={LANGUAGE_FILTERS}
                    value={languageFilter}
                    onChange={v => setLanguageFilter(v ?? 'all')}
                  />
                )}
                {advanced && (
                  <Selector
                    label="Süre"
                    isLabelHidden
                    width={160}
                    options={DURATION_FILTERS}
                    value={durationFilter}
                    onChange={v => setDurationFilter(v ?? 'all')}
                  />
                )}
                {advanced && (
                  <Selector
                    label="IMDb puanı"
                    isLabelHidden
                    width={150}
                    options={RATING_FILTERS}
                    value={ratingFilter}
                    onChange={v => setRatingFilter(v ?? '0')}
                  />
                )}
                <Selector
                  label="Sıralama"
                  isLabelHidden
                  width={180}
                  options={SORT_OPTIONS}
                  value={sortOrder}
                  onChange={v => setSortOrder(v ?? 'default')}
                />
                {advanced && (
                  <Switch
                    label="Dublaj ve altyazı seçenekli"
                    value={multiOnly}
                    onChange={setMultiOnly}
                  />
                )}
                {hasFilters && (
                  <Button
                    label={t('action.clearFilters')}
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      setYearFilter('all');
                      setRatingFilter('0');
                      setMultiOnly(false);
                      setGenreFilter('all');
                      setDurationFilter('all');
                      setOriginFilter('all');
                      setLanguageFilter('all');
                    }}
                  />
                )}
              </HStack>
            )}
          </VStack>
        )}
        {showLive ? (
          <Suspense fallback={null}>
            <LiveTv onPlay={zs.playLive} />
          </Suspense>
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
            onOpen={openDetail}
            onRetry={refresh}
            onRemove={isEditingList ? item => removeFromList(activeList.id, item) : undefined}
            removeLabel="Listeden çıkar"
          />
        ) : showDiscover ? (
          <Discover
            robot={advanced ? <ContentRobot catalog={catalog} busyUrl={busyUrl} onOpen={openDetail} /> : undefined}
            items={discoverItems}
            isLoading={isLoading}
            busyUrl={busyUrl}
            onOpen={openDetail}
            onPlay={playOrOpen}
            onRetry={refresh}
            onShowAll={target => goTo(target)}
          />
        ) : (
          <>
            {isSearchView && people.length > 0 && (
              <VStack gap={3}>
                <Heading level={3}>Kişiler</Heading>
                <Carousel gap={3} aria-label="Kişiler">
                  {people.map(person => (
                    <PersonCard
                      key={person.id}
                      id={person.id}
                      name={person.name}
                      role={[person.knownFor, ...person.titles].filter(Boolean).join(' • ')}
                      profilePath={person.profilePath}
                      onOpen={id => pushPage({kind: 'person', id})}
                    />
                  ))}
                </Carousel>
              </VStack>
            )}
            <MediaGrid
              items={gridItems}
              isLoading={isSearchView ? isSearching : isLoading}
              busyUrl={busyUrl}
              query={activeQuery}
              onOpen={openDetail}
              onRetry={refresh}
            />
          </>
        )}
      </VStack>

      <Suspense fallback={null}>
        {isPanicOpen && <PanicSettings onClose={() => setIsPanicOpen(false)} />}
        {isQualityOpen && <QualitySettings onClose={() => setIsQualityOpen(false)} />}
        {isStatsOpen && <StatsDialog onClose={() => setIsStatsOpen(false)} />}
        {isTransferOpen && <TransferDialog onClose={() => setIsTransferOpen(false)} />}
        {isTmdbOpen && <TmdbSettings onClose={() => setIsTmdbOpen(false)} />}
      </Suspense>

      {/* Oynatıcı açıkken sayfalar gizlenir, kapanınca kaldığı yerden döner. */}
      {topPage && !player && topPage.kind !== 'person' && (
        <Suspense fallback={null}>
          <DetailPage
          key={pages.length + (topPage.kind === 'item' ? topPage.item.url : `${topPage.ref.type}:${topPage.ref.id}`)}
          item={topPage.kind === 'item' ? topPage.item : null}
          tmdbRef={topPage.kind === 'title' ? topPage.ref : null}
          fallbackTitle={topPage.kind === 'title' ? topPage.title : undefined}
          catalog={catalog}
          busyUrl={busyUrl}
          loadingEpisodeUrl={loadingEpisodeUrl}
          canGoBack={pages.length > 1}
          onBack={() => setPages(stack => stack.slice(0, -1))}
          onClose={() => setPages([])}
          onResolved={resolved =>
            setPages(stack =>
              stack.map(p => (p.kind === 'item' && p.item.url === resolved.url ? {kind: 'item', item: resolved} : p)),
            )
          }
          onPlayMovie={openMovie}
          onPlayEpisode={playEpisode}
          onOpenPerson={id => pushPage({kind: 'person', id})}
          onOpenTitle={openTitle}
          onSearch={searchFor}
          onOpenGenre={openGenre}
          />
        </Suspense>
      )}
      {topPage && !player && topPage.kind === 'person' && (
        <Suspense fallback={null}>
          <PersonPage
          key={`${pages.length}:${topPage.id}`}
          id={topPage.id}
          catalog={catalog}
          canGoBack={pages.length > 1}
          onBack={() => setPages(stack => stack.slice(0, -1))}
          onClose={() => setPages([])}
          onOpenTitle={openTitle}
          />
        </Suspense>
      )}
      <Suspense fallback={null}>
        {isTvPageOpen && <TvPageDialog onClose={() => setIsTvPageOpen(false)} />}
      </Suspense>
      {!player && <ListDropDrawer onNewList={item => setNaming({mode: 'new', withItem: item})} />}
      <Suspense fallback={null}>
        {isRandomOpen && (
        <RandomDialog
          catalog={catalog}
          isLoading={zs.isRandomLoading}
          onPlay={() => {
            setIsRandomOpen(false);
            void zs.playRandom();
          }}
          onClose={() => setIsRandomOpen(false)}
        />
      )}
      {isShortcutsOpen && <ShortcutsDialog onClose={() => setIsShortcutsOpen(false)} />}
        {isPartyOpen && <PartyDialog myName={activeProfile?.name ?? 'Ben'} onClose={() => setIsPartyOpen(false)} />}
        {isSettingsOpen && (
          <SettingsDialog
            providers={zs.providers}
            catalog={catalog}
            tools={settingsTools}
            onClose={() => setIsSettingsOpen(false)}
          />
        )}
        {isDownloadsOpen && (
          <DownloadsDialog onClose={() => setIsDownloadsOpen(false)} onPlay={item => void playOffline(item)} />
        )}
        {isRemoteOpen && <RemoteControlDialog onClose={() => setIsRemoteOpen(false)} />}
        {isWizardOpen && !player && !topPage && (
          <WizardDialog catalog={catalog} busyUrl={busyUrl} onOpen={openDetail} onClose={() => setIsWizardOpen(false)} />
        )}
        {isCalendarOpen && !topPage && (
          <CalendarDialog
            onOpen={item => {
              setIsCalendarOpen(false);
              openDetail(catalog.find(c => c.url === item.url) ?? item);
            }}
            onClose={() => setIsCalendarOpen(false)}
          />
        )}
        {isImportOpen && <CsvImportDialog catalog={catalog} onClose={() => setIsImportOpen(false)} />}
        <WhatsNew />
      </Suspense>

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

      {zs.youtube && <YoutubeDialog video={zs.youtube} onClose={zs.closeYoutube} />}

      {zs.picker && (
        <SourcePicker
          title={zs.picker.title}
          stream={zs.picker.stream}
          isLoading={zs.picker.isLoading}
          item={zs.picker.item}
          castStartAt={resumePosition(zs.picker.item, zs.picker.episode)}
          onChoose={zs.chooseSource}
          onClose={zs.closePicker}
        />
      )}

      {player && (
        <Suspense fallback={null}>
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
          isLive={player.isLive}
          liveList={player.liveList}
          liveIndex={player.liveIndex}
          onLiveSelect={player.isLive ? channel => zs.playLive(channel, player.liveList ?? [channel]) : undefined}
          loadingEpisodeUrl={loadingEpisodeUrl}
          onEpisodeSelect={ep => player.series && void playEpisode(player.series, ep, true)}
          onClose={() => setPlayer(null)}
        />
        </Suspense>
      )}
    </AppShell>
  );
}
