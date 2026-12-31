import type {ReactNode} from 'react';
import {lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {isTauriRuntime} from './webApi';
import {AppShell} from '@astryxdesign/core/AppShell';
import {Divider} from '@astryxdesign/core/Divider';
import {NavItem, Navigation} from './Navigation';
import {Kbd} from '@astryxdesign/core/Kbd';
import {glide} from './glide';
import {feedFor, isUnresolved, mergeTitles, titleOf, LIBRARY_LIMIT, type LibraryQuery, type LibrarySort} from './library';
import {useFeed} from './useFeed';
import {Sidebar} from './Sidebar';
import type {SidebarItem} from './Sidebar';
import {CategoryGrid, GenreStrip} from './Categories';
import {ProfileNavItem} from './ProfileSwitcher';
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
import {Dialog, DialogHeader} from '@astryxdesign/core/Dialog';
import {Layout, LayoutContent} from '@astryxdesign/core/Layout';
import {List, ListItem} from '@astryxdesign/core/List';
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
  SlidersHorizontal,
  GearSix,
  Keyboard,
  House,
  ImageSquare,
  ListBullets,
  MagnifyingGlass,
  Plus,
  SquaresFour,
  Television,
  DotsThreeOutline,
  CaretRight,
  ClockCounterClockwise,
} from '@phosphor-icons/react';

import type {MediaItem} from './api';
import {errorText} from './api';
import {useIptvConfig} from './iptvStore';
import {playDownload} from './downloads';
import {openWatchTogether} from './watchTogether';
import {useActiveProfile} from './profiles';
import {baglantiDinle} from './esitle/baslat';
import {HESAP_BOLUMU, LAST_TAB_KEY} from './settingsTab';
import type {DownloadItem} from './downloads';
import {isLocal} from './local';
import {RandomDialog} from './RandomDialog';
import {ensureTmdbLanguage, tmdbLanguage} from './artwork';
import {ErrorBoundary} from './ErrorBoundary';
import {useOzgurceizle} from './useOzgurceizle';
import {hideSplash} from './splash';
import {reloadSettings, useSettings} from './settings';
import type {BottomNavItemId} from './settings';
import {useT} from './i18n';
import {fold, ratingOf, yearOf} from './robot';
import {GENRES, metaOf, useMetaVersion} from './meta';
import {MediaGrid, PosterThumb} from './MediaGrid';
import {Discover, isAnime, isAnimeOnly, isArchiveItem, isDocumentaryOrArchive} from './Discover';
import {AppContextMenu} from './ContextMenu';
import {SeriesDialog} from './SeriesDialog';
import {SourcePicker} from './SourcePicker';
import {CastBar} from './CastDialog';
import {resumePosition} from './history';
import {ListNameDialog} from './ListMenu';
import {providerDisplayName} from './sourceNames';
// Oynatıcı ve canlı TV ilk açılışta gerekmez; kullanılınca yüklenir.
const Player = lazy(() => import('./Player').then(m => ({default: m.Player})));
const LiveTv = lazy(() => import('./LiveTv').then(m => ({default: m.LiveTv})));
const IptvLibrary = lazy(() => import('./IptvLibrary').then(m => ({default: m.IptvLibrary})));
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
import {Rail} from './Rail';
import type {TmdbTitle} from './TmdbCards';
import type {TmdbRef, TmdbType} from './artwork';
import {useTmdbKey} from './artwork';
const TvPageDialog = lazy(() => import('./TvPageDialog').then(m => ({default: m.TvPageDialog})));
const SettingsDialog = lazy(() => import('./SettingsDialog').then(m => ({default: m.SettingsDialog})));
const ShortcutsDialog = lazy(() => import('./ShortcutsDialog').then(m => ({default: m.ShortcutsDialog})));
const WizardDialog = lazy(() => import('./DiscoveryDialogs').then(m => ({default: m.WizardDialog})));
const CalendarDialog = lazy(() => import('./DiscoveryDialogs').then(m => ({default: m.CalendarDialog})));
const WhatsNew = lazy(() => import('./DiscoveryDialogs').then(m => ({default: m.WhatsNew})));
const DownloadsDialog = lazy(() => import('./DiscoveryDialogs').then(m => ({default: m.DownloadsDialog})));
const ActiveDownloads = lazy(() => import('./DiscoveryDialogs').then(m => ({default: m.ActiveDownloads})));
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

type BrowseSection = 'discover' | 'all' | 'movie' | 'series' | 'anime' | 'docs' | 'live' | 'matches' | 'iptv';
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
  {value: 'default', label: 'Önerilen'},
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
  {value: 'all', label: 'Her dil'},
  {value: 'tr', label: 'Türkçe'},
  {value: 'en', label: 'İngilizce'},
  {value: 'ko', label: 'Korece'},
  {value: 'ja', label: 'Japonca'},
  {value: 'es', label: 'İspanyolca'},
  {value: 'fr', label: 'Fransızca'},
];
/** Tam katalogla süren bölümler ve içlerindeki yapım tipleri. */
const SECTION_TYPES: Partial<Record<Section, TmdbType[]>> = {
  all: ['movie', 'tv'], movie: ['movie'], series: ['tv'], anime: ['tv', 'movie'], docs: ['movie', 'tv'],
};
/** Ekrandaki sırayı korur; yeniler sona eklenir, listeden düşenler çıkar. */
function keepOrder(shown: MediaItem[], next: MediaItem[]): MediaItem[] {
  const left = new Map(next.map(item => [item.url, item]));
  const kept = shown.flatMap(old => {
    const item = left.get(old.url);
    left.delete(old.url);
    return item ? [item] : [];
  });
  return [...kept, ...left.values()];
}
const GENRE_OPTIONS = [{value: 'all', label: 'Tümü'}, ...GENRES.map(g => ({value: g, label: g}))];
const ORIGIN_OPTIONS = [
  {value: 'all', label: 'Yerli ve yabancı'},
  {value: 'local', label: 'Yerli'},
  {value: 'foreign', label: 'Yabancı'},
];
/** Son seçilen sıralama cihazda hatırlanır. */
const SORT_KEY = 'ozgurceizle.sortOrder';
function readSortOrder(): string {
  try {
    const saved = window.localStorage.getItem(SORT_KEY);
    return saved && SORT_OPTIONS.some(o => o.value === saved) ? saved : 'default';
  } catch {
    return 'default';
  }
}
/** Üst üste açılan sayfalar: içerik, kataloğda olmayan yapım, kişi. */
type PageTarget =
  | {kind: 'item'; item: MediaItem; /** TMDB listesinden bulunduysa kimliği baştan bellidir. */ ref?: TmdbRef}
  | {kind: 'title'; title: TmdbTitle}
  | {kind: 'person'; id: number};
/** `key` sayfa boyunca sabittir: içerik başka siteden çözülünce sayfa baştan kurulmaz. */
type Page = PageTarget & {key: number};
let pageCount = 0;

/** Dar ekranlarda içerik kenar boşluğu, telefonda gezinme düzeni değişir. */
const NARROW_QUERY = '(max-width: 900px)';
const PHONE_QUERY = '(max-width: 45rem)';

export function App() {
  const t = useT();
  const isNarrow = useMediaQuery(NARROW_QUERY, false);
  const isPhone = useMediaQuery(PHONE_QUERY, false);
  // Sade mod (varsayılan): akış platformu kadar az düğme. Araçlar Gelişmiş modda.
  const {advancedMode: advanced, bottomNavHidden} = useSettings();
  /** Yan menüde görünen düğme mi (Ayarlar → Görünüm → Yan menüdeki düğmeler). İndirilenler yalnız uygulamada. */
  const navShown = (id: BottomNavItemId) => !bottomNavHidden.includes(id) && (id !== 'downloads' || isTauriRuntime());
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const [isTmdbOpen, setIsTmdbOpen] = useState(false);
  const [pages, setPages] = useState<Page[]>([]);
  const zs = useOzgurceizle();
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
  const hasIptv = useIptvConfig().lists.length > 0;
  const [providerFilter, setProviderFilter] = useState('all');
  const [filtersOpen, setFiltersOpen] = useState(false);
  const compactFilters = advanced;
  const filterWidth = (width: number) => isPhone ? 'calc(50% - var(--spacing-2))' : width;
  const [yearFilter, setYearFilter] = useState('all');
  const [ratingFilter, setRatingFilter] = useState('0');
  const [sortOrder, setSortOrder] = useState(readSortOrder);
  useEffect(() => {
    try {
      if (sortOrder === 'default') window.localStorage.removeItem(SORT_KEY);
      else window.localStorage.setItem(SORT_KEY, sortOrder);
    } catch {
      /* gizli mod / kota */
    }
  }, [sortOrder]);
  const [multiOnly, setMultiOnly] = useState(false);
  const [genreFilter, setGenreFilter] = useState('all');
  const [durationFilter, setDurationFilter] = useState('all');
  const [originFilter, setOriginFilter] = useState<'all' | 'local' | 'foreign'>('all');
  const [languageFilter, setLanguageFilter] = useState('all');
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
  // Siteden okunan bilgi (tür, süre, ülke) birkaç saniyede bir gelir; liste yalnız ona bakan
  // bir süzgeç ya da bölüm açıkken yeniden süzülür.
  const metaVersion = useMetaVersion(
    genreFilter !== 'all' || durationFilter !== 'all' || originFilter !== 'all' || languageFilter !== 'all'
    || section === 'anime' || section === 'docs',
  );
  const hasFilters =
    providerFilter !== 'all' ||
    sortOrder !== 'default' ||
    yearFilter !== 'all' ||
    ratingFilter !== '0' ||
    multiOnly ||
    genreFilter !== 'all' ||
    originFilter !== 'all' ||
    durationFilter !== 'all' ||
    languageFilter !== 'all';
  /** "Filtreler" düğmesinin arkasındaki bir süzgeç açık mı (tür ve sıralama zaten görünür). */
  const hasExtraFilters =
    providerFilter !== 'all' || yearFilter !== 'all' || ratingFilter !== '0' || multiOnly ||
    originFilter !== 'all' || durationFilter !== 'all' || languageFilter !== 'all';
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
        const lang = tmdbLanguage(item) ?? (isLocal(item) ? 'tr' : null);
        if (lang !== languageFilter) return false;
      }
      return true;
    },
    // metaVersion / langVersion: re-filter as genres and TMDB languages arrive.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [yearFilter, ratingFilter, multiOnly, genreFilter, originFilter, durationFilter, languageFilter, metaVersion, langVersion],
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
  const activeProfile = useActiveProfile();
  const [linkCount, setLinkCount] = useState(0);
  // Başka cihazın karekodu telefonun kamerasıyla okutuldu: kod, hesap ayarında hazır gelir.
  useEffect(() => baglantiDinle(() => {
    localStorage.setItem(LAST_TAB_KEY, HESAP_BOLUMU);
    setLinkCount(n => n + 1);
    setIsSettingsOpen(true);
  }), []);
  const [isShortcutsOpen, setIsShortcutsOpen] = useState(false);
  const [isRandomOpen, setIsRandomOpen] = useState(false);
  const [isWizardOpen, setIsWizardOpen] = useState(false);
  const [isCalendarOpen, setIsCalendarOpen] = useState(false);
  const [isImportOpen, setIsImportOpen] = useState(false);
  const [isDownloadsOpen, setIsDownloadsOpen] = useState(false);
  // Menü çubuğu panelindeki "Tümünü gör" (tray.rs → "open-downloads").
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let stop: (() => void) | undefined;
    let isGone = false;
    void import('@tauri-apps/api/event').then(({listen}) =>
      listen('open-downloads', () => setIsDownloadsOpen(true)).then(un => {
        // Dinleyici kurulana kadar ekran değiştiyse arkada kalmasın.
        if (isGone) un();
        else stop = un;
      }),
    ).catch(() => undefined);
    return () => {
      isGone = true;
      stop?.();
    };
  }, []);
  const [isRemoteOpen, setIsRemoteOpen] = useState(false);
  const showToast = useToast();
  // Android TV sesli arama (`ozgurceizle:voice`) ve LAN telefon kumandasından gelen arama komutları.
  useEffect(() => {
    const applySpokenQuery = (spoken: string) => {
      setPages([]);
      setIsSearchOpen(false);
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
    let isCurrent = true;
    const timer = window.setTimeout(() => {
      void checkFollowedPeople(catalog).then(found => {
        // Profil değişip uygulama kapandıysa eski sonuç bildirilmesin.
        if (!isCurrent) return;
        for (const hit of found.slice(0, 3)) {
          const body = `${hit.person}: “${hit.item.title}” artık kaynaklarda`;
          showToast({body, uniqueID: `person-${hit.item.url}`});
          void notifyNewEpisodes(body);
        }
      });
    }, 12_000);
    return () => {
      isCurrent = false;
      window.clearTimeout(timer);
    };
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

  // Debounced search as the user types on the results page.
  useEffect(() => {
    // Popup açıkken yazarken ağ araması başlatma; popup Enter'da arar.
    if (isSearchOpen) return;
    if (query.trim() === activeQuery) return;
    const t = window.setTimeout(() => void runSearch(query), SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(t);
  }, [query, activeQuery, runSearch, isSearchOpen]);

  const byProvider = useCallback(
    (item: MediaItem) =>
      providerFilter === 'all' ||
      item.providerId === providerFilter ||
      item.alternateMatches.some(m => m.providerId === providerFilter),
    [providerFilter],
  );

  const isSearchView = activeQuery.length > 0;
  const tmdbApiKey = useTmdbKey();
  // Sitelerin ana sayfası birkaç yüz içerik gösterir; bölüm ve tür listeleri tam katalogla sürer.
  // Kaynağa ya da dublaja göre süzerken yalnız kaynağı bilinen içerik gösterilebilir.
  const feed = useMemo(() => {
    const types = SECTION_TYPES[section];
    if (!types || isSearchView || providerFilter !== 'all' || multiOnly) return null;
    const genres = [section === 'anime' ? 'Anime' : section === 'docs' ? 'Belgesel' : null, genreFilter === 'all' ? null : genreFilter]
      .filter((g): g is string => !!g);
    return feedFor({
      types,
      genres,
      sort: sortOrder as LibrarySort,
      year: yearFilter === 'all' ? undefined : yearFilter,
      rating: Number(ratingFilter) || undefined,
      origin: originFilter === 'all' ? undefined : originFilter,
      duration: durationFilter === 'all' ? undefined : (durationFilter as LibraryQuery['duration']),
      language: languageFilter === 'all' ? undefined : languageFilter,
    });
  }, [section, isSearchView, providerFilter, multiOnly, genreFilter, sortOrder, yearFilter, ratingFilter, originFilter, durationFilter, languageFilter, tmdbApiKey, activeProfile]);
  const library = useFeed(feed);
  const {items: feedItems, isDone: isFeedDone} = library;
  /** Gösterilen listenin kimliği: değişince ızgara baştan başlar. */
  const listId = [section, activeQuery, providerFilter, multiOnly, genreFilter, sortOrder, yearFilter, ratingFilter, originFilter, durationFilter, languageFilter].join('|');
  const shownList = useRef<{id: string; items: MediaItem[]}>({id: '', items: []});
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
    if (sortOrder === 'default') {
      const merged = mergeTitles(filtered, feedItems);
      const shown = shownList.current;
      // Kaydırırken türü yeni öğrenilen içerik araya girip kartları kaydırmasın: sona eklenir.
      const isReading = shown.id === listId && (document.getElementById('astryx-app-shell-main')?.scrollTop ?? 0) > 200;
      const next = isReading ? keepOrder(shown.items, merged) : merged;
      shownList.current = {id: listId, items: next};
      return next;
    }
    // Ada göre sıralamada her başlık bir kez katlanır (karşılaştırma başına değil).
    const folded = sortOrder === 'title' ? new Map(filtered.map(item => [item, fold(item.title)])) : null;
    const compare = (a: MediaItem, b: MediaItem) => {
      if (sortOrder === 'newest') return (yearOf(b) || 0) - (yearOf(a) || 0);
      if (sortOrder === 'oldest') return (yearOf(a) || 9999) - (yearOf(b) || 9999);
      if (sortOrder === 'rating') return ratingOf(b) - ratingOf(a);
      return (folded!.get(a) ?? fold(a.title)).localeCompare(folded!.get(b) ?? fold(b.title), 'tr');
    };
    return mergeTitles(filtered.sort(compare), feedItems, compare, isFeedDone);
  }, [isSearchView, results, catalog, section, byProvider, byFilters, sortOrder, feedItems, isFeedDone, listId]);
  const discoverItems = useMemo(() => catalog.filter(byProvider), [catalog, byProvider]);

  const providerOptions = useMemo(
    () => [
      {value: 'all', label: `Tüm kaynaklar (${providers.length})`},
      ...providers.map(p => ({value: p.id, label: providerDisplayName(p, false)})),
    ],
    [providers],
  );

  const openSettings = useCallback(() => setIsSettingsOpen(true), []);
  const openSearch = useCallback(() => setIsSearchOpen(true), []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (player || series) return;
      // Ctrl/Cmd kısayolları ve başka bileşenin işlediği tuşlar karışmasın (AltGr ile yazılan karakterler serbest).
      if (e.defaultPrevented || e.metaKey || (e.ctrlKey && !e.getModifierState('AltGraph'))) return;
      const target = e.target as HTMLElement | null;
      const typing = target?.tagName === 'INPUT' || target?.tagName === 'TEXTAREA' || target?.tagName === 'SELECT' || Boolean(target?.isContentEditable);
      if (e.key === '?' && !typing) {
        e.preventDefault();
        setIsShortcutsOpen(true);
        return;
      }
      if (e.key === '/' && !typing) {
        e.preventDefault();
        openSearch();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [player, series, openSearch]);

  const goTo = useCallback((next: Section) => glide(() => {
    document.getElementById('astryx-app-shell-main')?.scrollTo({top: 0, behavior: 'instant'});
    setIsSearchOpen(false);
    setFiltersOpen(false);
    setSection(next);
    setQuery('');
    clearSearch();
  }), [clearSearch]);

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
  const openDetail = useCallback((item: MediaItem) => {
    const page: PageTarget = isUnresolved(item) ? {kind: 'title', title: titleOf(item)} : {kind: 'item', item};
    setPages([{...page, key: ++pageCount}]);
  }, []);
  const pushPage = (page: PageTarget) => {
    const key = ++pageCount;
    setPages(stack => [...stack, {...page, key}].slice(-12));
  };
  // İlk karta basıldığında sayfanın kodu beklenmesin: açılış geçişi hemen başlar.
  useEffect(() => {
    const timer = window.setTimeout(() => void import('./DetailPage'), 1500);
    return () => window.clearTimeout(timer);
  }, []);
  const openTitle = (title: TmdbTitle) => {
    const match = matchCatalog(catalog, title);
    pushPage(match ? {kind: 'item', item: match} : {kind: 'title', title});
  };
  const searchFor = (text: string) => {
    setPages([]);
    setQuery(text);
    void runSearch(text);
  };
  // Arama popup'ı: yazarken katalogda anında eşleşme; Enter tüm sitelerde arar.
  // Katalog başlıkları bir kez katlanır; her tuş vuruşunda yeniden hesaplanmaz.
  const foldedCatalog = useMemo(
    () => (isSearchOpen ? catalog.map(item => ({item, text: fold(`${item.title} ${item.originalTitle ?? ''}`)})) : []),
    [catalog, isSearchOpen],
  );
  const quickResults = useMemo(() => {
    const needle = fold(query.trim());
    if (!needle) return [];
    const out: MediaItem[] = [];
    for (const entry of foldedCatalog) {
      if (entry.text.includes(needle)) out.push(entry.item);
      if (out.length >= 6) break;
    }
    return out;
  }, [foldedCatalog, query]);
  const submitSearch = (text: string) => {
    if (!text.trim()) return;
    setIsSearchOpen(false);
    searchFor(text);
  };
  const quickPick = (item: MediaItem) => {
    setIsSearchOpen(false);
    openDetail(item);
  };
  /** Vitrindeki Oynat: film doğrudan oynatılır (ayar açıksa kaynak seçici), dizi kendi sayfasına. */
  const playOrOpen = useCallback(
    (item: MediaItem) => (item.mediaType === 'series' ? openDetail(item) : void openMovie(item)),
    [openDetail, openMovie],
  );
  const topPage = pages[pages.length - 1] ?? null;
  const tellBroken = (what: string) => showToast({body: `${what} beklenmeyen bir hata yüzünden kapandı.`, type: 'error', uniqueID: 'broken-screen'});
  /** Çizilemeyen sayfa kapanır; altındaki ekran çalışmaya devam eder. */
  const dropPage = (key: number) => {
    setPages(stack => stack.filter(p => p.key !== key));
    tellBroken('Sayfa');
  };
  const openWindows = [
    isPanicOpen, isQualityOpen, isStatsOpen, isTransferOpen, isTmdbOpen, isTvPageOpen, isRandomOpen, isShortcutsOpen,
    isSettingsOpen, isDownloadsOpen, isRemoteOpen, isWizardOpen, isCalendarOpen, isImportOpen,
  ].join();
  const closeWindows = () => {
    for (const close of [
      setIsPanicOpen, setIsQualityOpen, setIsStatsOpen, setIsTransferOpen, setIsTmdbOpen, setIsTvPageOpen, setIsRandomOpen, setIsShortcutsOpen,
      setIsSettingsOpen, setIsDownloadsOpen, setIsRemoteOpen, setIsWizardOpen, setIsCalendarOpen, setIsImportOpen,
    ]) close(false);
    tellBroken('Pencere');
  };
  /** İçerik sayfasındaki tür etiketi: o türün bütün içerikleri. */
  const openGenre = useCallback((genre: string) => {
    setPages([]);
    setQuery('');
    clearSearch();
    setSection('all');
    setGenreFilter(genre);
  }, [clearSearch]);
  /** Arama penceresindeki ve ana sayfadaki tür karosu. */
  const openCategory = useCallback((genre: string, tile?: HTMLElement | null) => glide(() => {
    document.getElementById('astryx-app-shell-main')?.scrollTo({top: 0, behavior: 'instant'});
    setIsSearchOpen(false);
    openGenre(genre);
  }, tile), [openGenre]);
  const people = usePeopleSearch(activeQuery);

  const showDiscover = section === 'discover' && !isSearchView;
  const showList = activeList !== null && !isSearchView;
  const showLive = (section === 'live' || section === 'matches') && !isSearchView;
  const showIptv = section === 'iptv' && !isSearchView;
  /** Pages with their own toolbar (no catalog filters or count). */
  const isOwnPage = showLive || showIptv;
  const sectionTitles: Record<BrowseSection, string> = {
    discover: t('nav.home'),
    all: t('nav.allTitles'),
    movie: t('nav.movies'),
    series: t('nav.series'),
    anime: 'Anime',
    docs: 'Belgesel & NASA',
    live: t('nav.live'),
    matches: 'Canlı Maç İzle',
    iptv: 'IPTV Arşivi',
  };
  const heading = isSearchView
    ? `“${activeQuery}” ${t('search.resultsSuffix')}`
    : activeList
      ? activeList.name
      : sectionTitles[section as BrowseSection];
  const count = showDiscover ? discoverItems.length : showList ? activeListItems.length : Math.max(gridItems.length, library.total);
  const busy = isLoading || isSearching;
  const refresh = useCallback(() => (isSearchView ? void runSearch(activeQuery) : void loadPopular(true)), [isSearchView, activeQuery, runSearch, loadPopular]);

  const isSearchVisible = isSearchOpen || query.length > 0;
  const recentSearches = useRecentSearches();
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
      label: 'Telefon Kumandası',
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

  const searching = isSearchView || isSearchVisible;
  const navSection = (target: BrowseSection, icon: typeof House) => (
    <NavItem label={sectionTitles[target]} icon={icon}
      isSelected={section === target && !searching} onClick={() => goTo(target)} />
  );
  const listIcon = (id: string) => (id === WATCH_LATER_ID ? BookmarkSimple : id === FAVORITES_ID ? Heart : ListBullets);
  /** Telefonun alt sekmeleri. */
  const phoneTabs = (
    <>
      {navSection('discover', House)}
      {navSection('series', Television)}
      <NavItem label={t('search.label')} title={t('search.tooltip')} icon={MagnifyingGlass} isSelected={searching} onClick={openSearch} />
      {navSection('movie', FilmSlate)}
      <DropdownMenu
        items={listMenuItems}
        placement="above"
        alignment="end"
        menuWidth={240}
        renderTrigger={props => (
          <NavItem {...props} label={t('nav.lists')} icon={ListBullets} isSelected={Boolean(activeList) && !searching} />
        )}
      />
    </>
  );
  const sidebarSection = (target: BrowseSection, icon: typeof House): SidebarItem => ({
    id: target, label: sectionTitles[target], icon, isSelected: section === target && !searching, onClick: () => goTo(target),
  });
  const sidebar = (
    <Sidebar
      settingsLabel={t('action.settings')}
      onSettings={openSettings}
      groups={[
        {
          title: t('nav.menu'),
          isTitleHidden: true,
          items: [
            {id: 'search', label: t('search.label'), icon: MagnifyingGlass, isSelected: searching, end: <Kbd keys="/" />, onClick: openSearch},
            sidebarSection('discover', House),
            sidebarSection('series', Television),
            sidebarSection('movie', FilmSlate),
            ...(advanced && navShown('live') ? [{...sidebarSection('live', Broadcast), isSelected: showLive}] : []),
          ],
        },
        {
          title: 'Keşfet',
          items: advanced ? [
            ...(navShown('anime') ? [sidebarSection('anime', Sparkle)] : []),
            ...(navShown('docs') ? [sidebarSection('docs', Planet)] : []),
            ...(hasIptv && navShown('iptv') ? [sidebarSection('iptv', FilmReel)] : []),
            ...(navShown('all') ? [sidebarSection('all', SquaresFour)] : []),
            ...(navShown('random') ? [{id: 'random', label: t('action.random'), icon: Shuffle, isDisabled: catalog.length === 0, onClick: () => setIsRandomOpen(true)}] : []),
            ...(navShown('party') ? [{id: 'party', label: t('nav.party'), icon: UsersThree, onClick: () => openWatchTogether()}] : []),
            ...(navShown('downloads') ? [{id: 'downloads', label: 'İndirilenler', icon: DownloadSimple, isSelected: isDownloadsOpen, onClick: () => setIsDownloadsOpen(true)}] : []),
          ] : [],
        },
        {
          title: t('nav.lists'),
          items: [
            ...lists.map(list => ({
              id: `list:${list.id}`,
              label: list.name,
              icon: listIcon(list.id),
              isSelected: activeList?.id === list.id && !searching,
              end: list.entries.length > 0 ? <Text type="supporting" color="secondary" hasTabularNumbers>{list.entries.length}</Text> : undefined,
              onClick: () => goTo(`list:${list.id}`),
            })),
            {id: 'new-list', label: t('nav.newList'), icon: Plus, onClick: () => setNaming({mode: 'new' as const, withItem: null})},
          ],
        },
      ]}
    />
  );
  const moreItems: DropdownMenuOption[] = [
    {id: 'anime', label: 'Anime', icon: <Icon icon={Sparkle} />, onClick: () => goTo('anime')},
    {id: 'docs', label: sectionTitles.docs, icon: <Icon icon={Planet} />, onClick: () => goTo('docs')},
    {id: 'live', label: t('nav.live'), icon: <Icon icon={Broadcast} />, onClick: () => goTo('live')},
    ...(hasIptv ? [{id: 'iptv', label: sectionTitles.iptv, icon: <Icon icon={FilmReel} />, onClick: () => goTo('iptv')}] : []),
    {id: 'all', label: t('nav.allTitles'), icon: <Icon icon={SquaresFour} />, onClick: () => goTo('all')},
    {type: 'divider'},
    {id: 'random', label: t('action.random'), icon: <Icon icon={Shuffle} />, isDisabled: catalog.length === 0, onClick: () => setIsRandomOpen(true)},
    {id: 'party', label: t('nav.party'), icon: <Icon icon={UsersThree} />, onClick: () => openWatchTogether()},
  ];
  const more = advanced && (
    <DropdownMenu items={moreItems} alignment="end" menuWidth={248} menuMaxHeight={440}
      renderTrigger={props => (
        <NavItem {...props} label={t('nav.more')} icon={DotsThreeOutline}
          iconOnly isSelected={!searching && moreItems.some(item => 'id' in item && item.id === section)} />
      )}
    />
  );

  return (
    <AppShell contentPadding={isPhone ? 4 : isNarrow ? 6 : 8} variant="wash"
      mobileNav={{breakpoint: 'none', hasToggle: false}}
      sideNav={!player && !isPhone && sidebar}
      topNav={!player && isPhone && (
        <Navigation label={t('nav.tools')} onHome={() => goTo('discover')}
          actions={<>
            <NavItem iconOnly label={sectionTitles.matches} icon={Broadcast} isSelected={section === 'matches' && !searching} onClick={() => goTo('matches')} />
            {more}
            <NavItem iconOnly label={t('action.settings')} icon={GearSix} onClick={openSettings} />
            <ProfileNavItem />
          </>} />
      )}>
      <ErrorBoundary resetKey={`${section}|${activeQuery}`}>
      <VStack gap={6}>
        <CastBar />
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
                  <Heading level={1} maxLines={2} wordBreak="break-word">{heading}</Heading>
                  {!isPhone && !busy && !isOwnPage && count > 0 && <Token label={`${count.toLocaleString('tr-TR')}${library.total >= LIBRARY_LIMIT ? '+' : ''} ${t('action.itemsCount')}`} size="sm" />}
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
              {!isOwnPage && !showList && (
                <Selector
                  label="Sıralama"
                  isLabelHidden
                  width={isPhone ? 152 : 190}
                  options={SORT_OPTIONS}
                  value={sortOrder}
                  onChange={v => setSortOrder(v ?? 'default')}
                />
              )}
              {compactFilters && !isOwnPage && !showList && (
                <Button
                  label={filtersOpen ? t('action.done') : t('action.filters')}
                  aria-expanded={filtersOpen}
                  variant={hasExtraFilters ? 'primary' : 'secondary'}
                  icon={<Icon icon={SlidersHorizontal} />}
                  isIconOnly={isPhone}
                  onClick={() => setFiltersOpen(open => !open)}
                />
              )}
              {advanced && !isOwnPage && (filtersOpen || showList) && (
                <Selector
                  label="Kaynak"
                  isLabelHidden
                  width={isPhone ? '100%' : 220}
                  options={providerOptions}
                  value={providerFilter}
                  onChange={v => setProviderFilter(v ?? 'all')}
                />
              )}
            </HStack>
            {!isOwnPage && !showList && !isSearchView && <GenreStrip options={GENRE_OPTIONS} value={genreFilter} onChange={genre => glide(() => setGenreFilter(genre))} />}
            {!isOwnPage && !showList && (filtersOpen || hasFilters) && (
              <HStack gap={3} vAlign="center" wrap="wrap">
                {advanced && filtersOpen && (
                  <Selector
                    label="Yıl"
                    isLabelHidden
                    width={filterWidth(190)}
                    options={YEAR_FILTERS}
                    value={yearFilter}
                    onChange={v => setYearFilter(v ?? 'all')}
                  />
                )}
                {advanced && filtersOpen && (
                  <Selector
                    label="Yapım"
                    isLabelHidden
                    width={filterWidth(150)}
                    options={ORIGIN_OPTIONS}
                    value={originFilter}
                    onChange={v => setOriginFilter((v as 'all' | 'local' | 'foreign' | null) ?? 'all')}
                  />
                )}
                {advanced && filtersOpen && (
                  <Selector
                    label="Orijinal dil"
                    isLabelHidden
                    width={filterWidth(150)}
                    options={LANGUAGE_FILTERS}
                    value={languageFilter}
                    onChange={v => setLanguageFilter(v ?? 'all')}
                  />
                )}
                {advanced && filtersOpen && (
                  <Selector
                    label="Süre"
                    isLabelHidden
                    width={filterWidth(160)}
                    options={DURATION_FILTERS}
                    value={durationFilter}
                    onChange={v => setDurationFilter(v ?? 'all')}
                  />
                )}
                {advanced && filtersOpen && (
                  <Selector
                    label="IMDb puanı"
                    isLabelHidden
                    width={filterWidth(150)}
                    options={RATING_FILTERS}
                    value={ratingFilter}
                    onChange={v => setRatingFilter(v ?? '0')}
                  />
                )}
                {advanced && filtersOpen && (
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
                      setProviderFilter('all');
                      setSortOrder('default');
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
        {showIptv ? (
          <Suspense fallback={null}>
            <IptvLibrary busyUrl={busyUrl} onOpen={openDetail} />
          </Suspense>
        ) : showLive ? (
          <Suspense fallback={null}>
            <LiveTv onPlay={zs.playLive} matches={section === 'matches'} onMatchesChange={v => goTo(v ? 'matches' : 'live')} />
          </Suspense>
        ) : showList && activeListItems.length === 0 ? (
          <EmptyState
            icon={<Icon icon={BookmarkSimple} size="lg" />}
            title="Bu liste boş"
            description="Bir film ya da dizinin sayfasındaki “Listeye ekle” düğmesiyle buraya eklersin."
            actions={<Button label="Filmlere göz at" onClick={() => goTo('movie')} />}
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
          <>
          <Suspense fallback={null}>
            <ActiveDownloads onOpen={() => setIsDownloadsOpen(true)} />
          </Suspense>
          <Discover
            items={discoverItems}
            isLoading={isLoading}
            busyUrl={busyUrl}
            onOpen={openDetail}
            onPlay={playOrOpen}
            onRetry={refresh}
            onShowAll={goTo}
            onOpenGenre={openCategory}
          />
          </>
        ) : (
          <>
            {isSearchView && people.length > 0 && (
              <VStack gap={3}>
                <Heading level={3}>Kişiler</Heading>
                <Rail gap={3} label="Kişiler">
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
                </Rail>
              </VStack>
            )}
            <MediaGrid
              items={gridItems}
              feed={feed ? library : undefined}
              isLoading={isSearchView ? isSearching : isLoading}
              busyUrl={busyUrl}
              query={activeQuery}
              onOpen={openDetail}
              onRetry={refresh}
            />
          </>
        )}
      </VStack>
      </ErrorBoundary>

      {/* Arama popup'ı: yazarken katalogda anında eşleşme, Enter'da tüm sitelerde arama. */}
      {isSearchOpen && (
        // Üstte sabit: sonuçlar gelirken kutu kaymaz, telefonda klavyenin altında kalmaz.
        <Dialog isOpen aria-label={t('search.label')} onOpenChange={open => !open && setIsSearchOpen(false)}
          variant={isPhone ? 'fullscreen' : 'standard'} width={720} maxHeight="80dvh"
          position={isPhone ? undefined : {top: '10dvh', start: 'calc(50vw - 360px)'}}>
          <Layout
            content={
              <LayoutContent padding={4}>
                <VStack gap={4}>
                  <HStack gap={2} vAlign="center">
                  <StackItem size="fill">
                  <TextInput
                    label={t('search.label')}
                    isLabelHidden
                    type="search"
                    size="lg"
                    placeholder={t('search.placeholder')}
                    value={query}
                    onChange={setQuery}
                    onEnter={() => submitSearch(query)}
                    startIcon="search"
                    hasClear
                    hasAutoFocus
                    width="100%"
                  />
                  </StackItem>
                  {isPhone && <Button label="Vazgeç" variant="ghost" onClick={() => setIsSearchOpen(false)} />}
                  </HStack>
                  {query.trim() ? (
                    <List hasDividers>
                      <ListItem
                        label={`“${query.trim()}” için tüm sitelerde ara`}
                        startContent={<Icon icon={MagnifyingGlass} />}
                        endContent={isPhone ? undefined : <Kbd keys="Enter" />}
                        onClick={() => submitSearch(query)}
                      />
                      {quickResults.map(item => (
                        <ListItem
                          key={item.url}
                          label={item.title}
                          description={[item.year, item.mediaType === 'series' ? 'Dizi' : 'Film'].filter(Boolean).join(' · ')}
                          startContent={<PosterThumb item={item} />}
                          endContent={<Icon icon={CaretRight} color="secondary" />}
                          onClick={() => quickPick(item)}
                        />
                      ))}
                    </List>
                  ) : (
                    <VStack gap={6}>
                    {recentSearches.length > 0 && (
                    <VStack gap={2}>
                      <HStack gap={2} vAlign="center" justify="between">
                        <Text type="supporting" color="secondary" weight="bold">
                          {t('search.recent').replace(/:$/, '')}
                        </Text>
                        <Button label={t('search.clear')} variant="ghost" size="sm" onClick={clearRecentSearches} />
                      </HStack>
                      <List density="compact">
                        {recentSearches.map(q => (
                          <ListItem
                            key={q}
                            label={q}
                            aria-label={`${t('search.label')}: ${q}`}
                            startContent={<Icon icon={ClockCounterClockwise} color="secondary" />}
                            onClick={() => submitSearch(q)}
                          />
                        ))}
                      </List>
                    </VStack>
                    )}
                    <VStack gap={3}>
                      <Heading level={3} accessibilityLevel={2}>Kategoriler</Heading>
                      <CategoryGrid catalog={catalog} onOpen={openCategory} />
                    </VStack>
                    </VStack>
                  )}
                  {!isPhone && query.trim() && <HStack gap={3} vAlign="center">
                    <HStack gap={1} vAlign="center">
                      <Kbd keys="Enter" />
                      <Text type="supporting" color="secondary">tüm sitelerde ara</Text>
                    </HStack>
                    <HStack gap={1} vAlign="center">
                      <Kbd keys="Escape" />
                      <Text type="supporting" color="secondary">kapat</Text>
                    </HStack>
                  </HStack>}
                </VStack>
              </LayoutContent>
            }
          />
        </Dialog>
      )}

      <ErrorBoundary onError={closeWindows} resetKey={openWindows}>
      <Suspense fallback={null}>
        {isPanicOpen && <PanicSettings onClose={() => setIsPanicOpen(false)} />}
        {isQualityOpen && <QualitySettings onClose={() => setIsQualityOpen(false)} />}
        {isStatsOpen && <StatsDialog onClose={() => setIsStatsOpen(false)} />}
        {isTransferOpen && <TransferDialog onClose={() => setIsTransferOpen(false)} />}
        {isTmdbOpen && <TmdbSettings onClose={() => setIsTmdbOpen(false)} />}
        {isTvPageOpen && <TvPageDialog onClose={() => setIsTvPageOpen(false)} />}
      </Suspense>
      </ErrorBoundary>

      {/* Oynatıcı açıkken sayfalar gizlenir, kapanınca kaldığı yerden döner. */}
      {/* Alttaki sayfalar yerinde kalır: geri dönünce üstteki sayfa açıldığı karta küçülür. */}
      {!player && pages.map((page, index) => page.kind !== 'person' ? (
        <ErrorBoundary key={page.key} onError={() => dropPage(page.key)}>
        <Suspense fallback={null}>
          <DetailPage
          pageKey={page.key}
          isCovered={index < pages.length - 1}
          item={page.kind === 'item' ? page.item : null}
          tmdbRef={page.kind === 'title' ? page.title : page.ref ?? null}
          wanted={page.kind === 'title' ? page.title : null}
          onFound={item =>
            setPages(stack => stack.map(p => (p.key === page.key && p.kind === 'title' ? {kind: 'item', item, ref: {id: p.title.id, type: p.title.type}, key: p.key} : p)))
          }
          catalog={catalog}
          busyUrl={busyUrl}
          loadingEpisodeUrl={loadingEpisodeUrl}
          canGoBack={index > 0}
          onBack={() => setPages(stack => stack.slice(0, -1))}
          onClose={() => setPages([])}
          onResolved={(resolved, url) =>
            setPages(stack =>
              stack.map(p => (p.kind === 'item' && p.item.url === url ? {...p, item: resolved} : p)),
            )
          }
          onPlayMovie={openMovie}
          onPlayEpisode={playEpisode}
          onPickMovieSource={zs.pickMovieSource}
          onPickEpisodeSource={zs.pickEpisodeSource}
          onOpenPerson={id => pushPage({kind: 'person', id})}
          onOpenTitle={openTitle}
          onSearch={searchFor}
          onOpenGenre={openGenre}
          />
        </Suspense>
        </ErrorBoundary>
      ) : (
        <ErrorBoundary key={page.key} onError={() => dropPage(page.key)}>
        <Suspense fallback={null}>
          <PersonPage
          pageKey={page.key}
          id={page.id}
          catalog={catalog}
          canGoBack={index > 0}
          onBack={() => setPages(stack => stack.slice(0, -1))}
          onClose={() => setPages([])}
          onOpenTitle={openTitle}
          />
        </Suspense>
        </ErrorBoundary>
      ))}
      {!player && <ListDropDrawer onNewList={item => setNaming({mode: 'new', withItem: item})} />}
      <ErrorBoundary onError={closeWindows} resetKey={openWindows}>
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
        <AppContextMenu onSearch={player ? undefined : openSearch} onSettings={openSettings} />
        {isSettingsOpen && (
          <SettingsDialog
            key={linkCount}
            providers={zs.providers}
            catalog={catalog}
            tools={settingsTools}
            onOpenParty={() => openWatchTogether()}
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
      </ErrorBoundary>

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
        <ErrorBoundary key={`${player.mediaUrl}|${player.stream.streamUrl}`} onError={() => {
          setPlayer(null);
          tellBroken('Oynatıcı');
        }}>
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
        </ErrorBoundary>
      )}
      {!player && isPhone && <Navigation mobile label={t('nav.menu')}>{phoneTabs}</Navigation>}
    </AppShell>
  );
}
