/**
 * Uygulama ayarları (cihaz başına, profil başına değil): tema, dublaj /
 * altyazı tercihi, gizlenen kaynaklar, bildirimler, oynatıcının ses ve
 * görüntü ayarları.
 * localStorage'da tek bir kayıt olarak durur.
 */
import {useSyncExternalStore} from 'react';

import {scopedKey} from './profiles';
import {isLight, refreshLight, type Performance} from './hafif';
import {BRAND_LOOKS, DEFAULT_BRAND_LOOK} from './brandLooks';
import {ozellikVar} from './kopruModu';

import type {MediaItem} from './api';
import type {VideoFit} from './player/aspectFit';

export type ThemeChoice = 'dark' | 'light' | 'system';
/** Görünüm: renkleri, yazı tipini ve köşeleri belirleyen Astryx teması. */
/** Uygulamanın kendi görünümleri (Host Grotesk yazı tipiyle), sonra Astryx'in hazır temaları. */
export const LOOKS = [...BRAND_LOOKS, 'neutral', 'butter', 'stone', 'gothic', 'y2k', 'matcha'] as const;
export type Look = (typeof LOOKS)[number];
/** Açık hali olmayan görünümler; seçiliyken tema ayarı ne olursa olsun koyu çizilir. */
const DARK_ONLY_LOOKS: readonly Look[] = ['gothic'];
export type AudioChoice = 'any' | 'dub' | 'sub';
export type Density = 'compact' | 'normal' | 'roomy';
export type Language = 'tr' | 'en';

export interface Settings {
  theme: ThemeChoice;
  look: Look;
  /** Görünüm kullanıcı tarafından seçildi mi; seçilmediyse varsayılan görünüm değişince o da değişir. */
  lookPicked: boolean;
  /** Hafif mod: otomatikte cihazın gücüne göre açılır (bkz. hafif.ts). */
  performance: Performance;
  /** Telefonda ve masaüstünde de kumandayla gezilen TV düzenini kullan. */
  tvLayout: boolean;
  /** Arayüz dili: Türkçe veya İngilizce. */
  language: Language;
  /** Kaynak listesinde önce gelen ses türü. */
  audio: AudioChoice;
  /** Oynatmadan önce kaynak seçici penceresini aç (kapalıyken en iyi kaynak doğrudan başlar). */
  askSourceBeforePlay: boolean;
  /** Hiç gösterilmeyecek sağlayıcı kimlikleri. */
  hiddenProviders: string[];
  /** Kaynak listelerinde ve kartlarda sitelerin gerçek adı (kapalıyken platform adları: Vega, Orion…). */
  showSiteNames: boolean;
  /**
   * Gelişmiş mod. Kapalıyken (varsayılan) arayüz sade: üst menüde yalnız Ana sayfa,
   * Diziler, Filmler ve listeler; vitrinde Oynat ve Daha fazla bilgi. Açıkken
   * bütün araçlar (canlı TV, robot, rastgele, ayrıntılı süzgeçler…) görünür.
   */
  advancedMode: boolean;
  /** Takip edilen diziye yeni bölüm gelince sistem bildirimi. */
  notifyNewEpisodes: boolean;
  /** Kaynaklar arasındaki ses seviyesi farkını yumuşatır (web oynatıcı). */
  normalizeVolume: boolean;
  /** Gece modu: konuşmayı öne çıkarır, patlama seslerini bastırır (web oynatıcı). */
  nightMode: boolean;
  /** Sesi bu kadar geciktirir (ms, 0–500); ses görüntüden önce geliyorsa. */
  audioDelayMs: number;
  /** Stereo sesi tek kanala indirir (tek kulaklık). */
  monoAudio: boolean;
  /** Sol/sağ denge: -1 yalnız sol, 0 orta, 1 yalnız sağ. */
  audioBalance: number;
  /** Görüntü ayarları (yüzde; 100 = değişmemiş). */
  picture: PictureSettings;
  /** Görüntü yerleşimi: akıllı (siyah bantları keser, 21:9 ekranlar), sığdır, doldur. */
  videoFit: VideoFit;
  /** Kart boyutu: sıkı (küçük ekran), normal, geniş (uzaktan bakılan ekran). */
  density: Density;
  /** Masaüstünde Discord'da izlenen içeriği göster (Rich Presence). */
  discordPresence: boolean;
  /** İsteğe bağlı özel Discord Application ID (boşsa derlemedeki kimlik kullanılır). */
  discordClientId: string;
  /** Yan menüde gizlenen düğmeler (gelişmiş mod; `BOTTOM_NAV_ITEMS` kimlikleri). */
  bottomNavHidden: string[];
}

/** Yan menüde açılıp kapatılabilen düğmeler, çubuktaki sırasıyla. */
export const BOTTOM_NAV_ITEMS = ['anime', 'docs', 'downloads', 'live', 'iptv', 'all', 'random'] as const;
export type BottomNavItemId = (typeof BOTTOM_NAV_ITEMS)[number];

export interface PictureSettings {
  brightness: number;
  contrast: number;
  saturation: number;
  /** 0 kapalı, 1 hafif, 2 güçlü. */
  sharpness: number;
}

export const DEFAULT_PICTURE: PictureSettings = {brightness: 100, contrast: 100, saturation: 100, sharpness: 0};

const KEY = 'ozgurceizle.settings.v1';
/**
 * Dublaj / altyazı tercihi, bildirim ve ses dengeleme profil başına tutulur
 * (profile göre `@kimlik` ekli anahtarda); ek profiller kendi değerini
 * seçene kadar cihazdaki değeri kullanır. Geri kalan ayarlar cihaz geneli.
 */
const PROFILE_KEY = 'ozgurceizle.profileSettings.v1';
const PROFILE_FIELDS = ['audio', 'notifyNewEpisodes', 'normalizeVolume'] as const;
type ProfileSettings = Pick<Settings, (typeof PROFILE_FIELDS)[number]>;

const DEFAULTS: Settings = {
  theme: 'dark',
  look: DEFAULT_BRAND_LOOK,
  lookPicked: false,
  performance: 'auto',
  tvLayout: false,
  language: 'tr',
  audio: 'any',
  askSourceBeforePlay: false,
  hiddenProviders: [],
  showSiteNames: false,
  advancedMode: false,
  notifyNewEpisodes: true,
  normalizeVolume: false,
  nightMode: false,
  audioDelayMs: 0,
  monoAudio: false,
  audioBalance: 0,
  picture: DEFAULT_PICTURE,
  videoFit: 'smart',
  density: 'normal',
  discordPresence: true,
  discordClientId: '',
  // İndirilenler, Belgesel & NASA'nın yerinde gelir.
  bottomNavHidden: ['docs'],
};

const CARD_SIZES: Record<Density, {gridMin: number; gridMax: number; rail: number}> = {
  compact: {gridMin: 125, gridMax: 12, rail: 136},
  normal: {gridMin: 155, gridMax: 10, rail: 164},
  roomy: {gridMin: 195, gridMax: 8, rail: 204},
};

function numberIn(value: unknown, min: number, max: number, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
}

/** Görünüm seçmemiş olanın görünümü: zayıf cihazda gölgesiz, sistem yazı tipli "Hafif". */
const automaticLook = (): Look => (isLight() ? 'hafif' : DEFAULT_BRAND_LOOK);

function load(): Settings {
  try {
    const raw = window.localStorage.getItem(KEY);
    const shared = raw ? (JSON.parse(raw) as Partial<Settings>) : {};
    const ownRaw = window.localStorage.getItem(scopedKey(PROFILE_KEY));
    const own = ownRaw ? (JSON.parse(ownRaw) as Partial<ProfileSettings>) : {};
    const saved: Partial<Settings> = {...shared, ...own};
    const picture: Partial<PictureSettings> = saved.picture && typeof saved.picture === 'object' ? saved.picture : {};
    return {
      ...DEFAULTS,
      ...saved,
      // Görünümü kendisi seçmemiş olanlar her zaman güncel varsayılanı (v2: Özgürce) kullanır;
      // bir görünümü seçmiş olanınki korunur.
      look: LOOKS.includes(saved.look as Look) && saved.lookPicked === true ? (saved.look as Look) : automaticLook(),
      lookPicked: saved.lookPicked === true,
      performance: saved.performance === 'full' || saved.performance === 'light' ? saved.performance : 'auto',
      tvLayout: saved.tvLayout === true && ozellikVar('tvDuzeni'),
      askSourceBeforePlay: saved.askSourceBeforePlay === true,
      advancedMode: saved.advancedMode === true,
      videoFit: saved.videoFit === 'fit' || saved.videoFit === 'fill' ? saved.videoFit : 'smart',
      language: saved.language === 'en' ? 'en' : 'tr',
      hiddenProviders: Array.isArray(saved.hiddenProviders) ? saved.hiddenProviders : [],
      discordPresence: typeof saved.discordPresence === 'boolean' ? saved.discordPresence : true,
      discordClientId: typeof saved.discordClientId === 'string' ? saved.discordClientId : '',
      bottomNavHidden: Array.isArray(saved.bottomNavHidden) ? saved.bottomNavHidden.filter(id => typeof id === 'string') : DEFAULTS.bottomNavHidden,
      audioDelayMs: numberIn(saved.audioDelayMs, 0, 500, 0),
      audioBalance: numberIn(saved.audioBalance, -1, 1, 0),
      picture: {
        brightness: numberIn(picture.brightness, 50, 200, 100),
        contrast: numberIn(picture.contrast, 50, 200, 100),
        saturation: numberIn(picture.saturation, 0, 200, 100),
        sharpness: numberIn(picture.sharpness, 0, 2, 0),
      },
    };
  } catch {
    return DEFAULTS;
  }
}

let current: Settings = typeof window === 'undefined' ? DEFAULTS : load();
const listeners = new Set<() => void>();

function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export function getSettings(): Settings {
  return current;
}

export function useSettings(): Settings {
  return useSyncExternalStore(subscribe, () => current);
}

export function updateSettings(patch: Partial<Settings>) {
  current = {...current, ...patch};
  try {
    const profileKey = scopedKey(PROFILE_KEY);
    const own = Object.fromEntries(PROFILE_FIELDS.map(field => [field, current[field]]));
    window.localStorage.setItem(profileKey, JSON.stringify(own));
    // Ek profilin kişisel alanları cihaz geneli kayda (ana profilin gördüğüne) yazılmaz.
    const previous = JSON.parse(window.localStorage.getItem(KEY) ?? '{}') as Partial<Settings>;
    const shared: Settings = {...current};
    if (profileKey !== PROFILE_KEY) {
      for (const field of PROFILE_FIELDS) Object.assign(shared, {[field]: previous[field] ?? DEFAULTS[field]});
    }
    window.localStorage.setItem(KEY, JSON.stringify(shared));
    if (patch.performance) {
      refreshLight();
      if (!current.lookPicked) current = {...current, look: automaticLook()};
    }
  } catch {
    /* gizli mod / kota */
  }
  listeners.forEach(fn => fn());
}

/** Profil seçildikten sonra çağrılır: o profilin kişisel ayarları okunur. */
export function reloadSettings() {
  current = load();
  listeners.forEach(fn => fn());
}

/** Sistem teması (açık/koyu) değişince yeniden çizilsin. */
function subscribeScheme(fn: () => void) {
  const mq = window.matchMedia('(prefers-color-scheme: light)');
  mq.addEventListener('change', fn);
  return () => mq.removeEventListener('change', fn);
}

export function useThemeMode(): 'dark' | 'light' {
  const {theme, look} = useSettings();
  const prefersLight = useSyncExternalStore(subscribeScheme, () => window.matchMedia('(prefers-color-scheme: light)').matches);
  if (DARK_ONLY_LOOKS.includes(look)) return 'dark';
  if (theme === 'system') return prefersLight ? 'light' : 'dark';
  return theme;
}

/**
 * Gizlenen sağlayıcıları içerikten çıkarır: yalnızca gizli sitelerde olan
 * içerik düşer, birden çok sitede olanın gizli eşleşmeleri silinir (kaynak
 * çözerken onlara gidilmez).
 */
export function withoutHiddenProviders(items: MediaItem[], hidden: string[]): MediaItem[] {
  if (hidden.length === 0) return items;
  const out: MediaItem[] = [];
  for (const item of items) {
    const alternates = item.alternateMatches.filter(a => !hidden.includes(a.providerId));
    if (!hidden.includes(item.providerId)) {
      out.push(alternates.length === item.alternateMatches.length ? item : {...item, alternateMatches: alternates});
      continue;
    }
    const [first, ...rest] = alternates;
    if (!first) continue;
    out.push({
      ...item,
      url: first.url,
      providerId: first.providerId,
      providerName: first.providerName,
      episodes: [],
      alternateMatches: rest,
    });
  }
  return out;
}

/** Yoğunluk ayarına göre ızgara sütun genişliği ve şerit kartı genişliği. */
export function useCardSizes(): {gridMin: number; gridMax: number; rail: number} {
  return CARD_SIZES[useSettings().density] ?? CARD_SIZES.normal;
}
