/**
 * Altyazı görünümü: web oynatıcı, TV arayüzü ve Android'in yerel oynatıcısı aynı kaydı
 * (profil başına) okur ve yazar. Sınırlar PlayerPrefs.kt ile aynı tutulur.
 */
import {clamp, readStorage, writeStorage} from './playerUtils';

export const SUBTITLE_STYLE_KEY = 'ozgurceizle:subtitle-style';

export interface SubtitleStyle {
  /** Yüzde; 100 = normal. */
  size: number;
  color: string;
  /** Arka planın opaklığı (yüzde): 0 saydam, 100 tam koyu. */
  background: number;
  /** Alttan yükseklik (ekranın yüzdesi). */
  position: number;
  bold: boolean;
}

export const DEFAULT_SUBTITLE_STYLE: SubtitleStyle = {size: 100, color: 'white', background: 62, position: 18, bold: true};

export const SUBTITLE_LIMITS = {size: [50, 200], background: [0, 100], position: [0, 80]} as const;

/** Altyazı renkleri tema token'larına eşlenir; eski kayıtlı hex değerleri de tanınır. */
export const SUBTITLE_COLORS: Record<string, {label: string; css: string}> = {
  white: {label: 'Beyaz', css: 'var(--color-text-primary)'},
  yellow: {label: 'Sarı', css: 'var(--color-text-yellow)'},
  cyan: {label: 'Mavi', css: 'var(--color-text-cyan)'},
};
/** Tema token'larının olmadığı yerde (TV arayüzü) aynı renkler; PlayerPrefs.kt ile aynı. */
export const SUBTITLE_HEX: Record<string, string> = {white: '#ffffff', yellow: '#ffe66d', cyan: '#8de8ff'};
const LEGACY_COLORS: Record<string, string> = {'#ffffff': 'white', '#ffe66d': 'yellow', '#8de8ff': 'cyan'};

export const SUBTITLE_SIZES: ReadonlyArray<readonly [number, string]> = [[85, 'Küçük'], [100, 'Normal'], [125, 'Büyük'], [150, 'Çok büyük']];
export const SUBTITLE_BACKGROUNDS: ReadonlyArray<readonly [number, string]> = [[0, 'Yok'], [35, 'Hafif'], [62, 'Koyu'], [85, 'Çok koyu']];
export const SUBTITLE_POSITIONS: ReadonlyArray<readonly [number, string]> = [
  [4, 'En alt'], [10, 'Alt'], [18, 'Orta'], [28, 'Üst'], [42, 'Daha üst'], [60, 'Ekranın üstü'],
];

/** Hazır seçenekler; telefonda sürgüyle seçilmiş ara değer varsa o da listede görünür. */
export function withCurrent(presets: ReadonlyArray<readonly [number, string]>, value: number): Array<readonly [number, string]> {
  if (presets.some(([preset]) => preset === value)) return [...presets];
  return [...presets, [value, `%${value}`] as const].sort((a, b) => a[0] - b[0]);
}

/** Eksik ya da bozuk alanlar `base` değerini alır, sayılar sınırlara çekilir. */
export function normalizeSubtitleStyle(value: unknown, base: SubtitleStyle = DEFAULT_SUBTITLE_STYLE): SubtitleStyle {
  if (!value || typeof value !== 'object') return base;
  const raw = value as Partial<Record<keyof SubtitleStyle, unknown>>;
  const number = (key: keyof typeof SUBTITLE_LIMITS) => {
    const n = raw[key];
    const [min, max] = SUBTITLE_LIMITS[key];
    return typeof n === 'number' && Number.isFinite(n) ? clamp(Math.round(n), min, max) : base[key];
  };
  const named = typeof raw.color === 'string' ? (LEGACY_COLORS[raw.color] ?? raw.color) : base.color;
  return {
    size: number('size'),
    background: number('background'),
    position: number('position'),
    color: Object.prototype.hasOwnProperty.call(SUBTITLE_COLORS, named) ? named : base.color,
    bold: typeof raw.bold === 'boolean' ? raw.bold : base.bold,
  };
}

export function savedSubtitleStyle(): SubtitleStyle {
  return readStorage<SubtitleStyle>(SUBTITLE_STYLE_KEY, raw => normalizeSubtitleStyle(JSON.parse(raw)), DEFAULT_SUBTITLE_STYLE);
}

export function saveSubtitleStyle(patch: unknown): void {
  writeStorage(SUBTITLE_STYLE_KEY, JSON.stringify(normalizeSubtitleStyle(patch, savedSubtitleStyle())));
}
