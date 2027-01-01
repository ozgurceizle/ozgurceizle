/** Oynatıcıların ortak, React'tan bağımsız yardımcıları. */
import {isIos} from '../ios';
import {scopedKey} from '../profiles';
import type {DeviceTier} from './deviceProfile';

export const PLAYBACK_RATES = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2] as const;
export type PlaybackRate = (typeof PLAYBACK_RATES)[number];

/** Çift dokunma ve J/L ile sarma adımı (saniye). */
export const SEEK_STEP = 10;
/** Ok tuşlarıyla sarma adımı (saniye). */
export const ARROW_SEEK_STEP = 5;
/** App'e `onTimeUpdate` en sık bu aralıkla bildirilir (ms). Tolerans 1.8 s olduğundan güvenli. */
export const TIME_REPORT_INTERVAL = 500;

/** HLS kurtarmasında kaynak yeniden bağlanınca video.error temizlenir.
 * Yalnızca aynı hatanın kaldığı, oynatıcının yanıt vermediği durumu bildir. */
export function watchMediaError(video: HTMLVideoElement, onPersistentError: () => void) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const check = () => {
    const error = video.error;
    clearTimeout(timer);
    if (!error) return;
    timer = setTimeout(() => {
      if (video.error === error) onPersistentError();
    }, 2500);
  };
  video.addEventListener('error', check);
  return () => {
    clearTimeout(timer);
    video.removeEventListener('error', check);
  };
}

/** Sarma sonrası geride kalan kopuk parçalar ileri tampon olarak gösterilmez. */
export function bufferedUntil(ranges: TimeRanges, time: number): number {
  let end = time;
  for (let i = 0; i < ranges.length; i++) {
    if (ranges.start(i) > end + 0.05) break;
    end = Math.max(end, ranges.end(i));
  }
  return end;
}

/** Yalnızca hemen önümüzdeki boşluğu geç. Kısa parçanın sonunu aşma. */
export function gapTarget(ranges: TimeRanges, time: number): number | null {
  for (let i = 0; i < ranges.length; i++) {
    if (ranges.end(i) <= time) continue;
    const start = ranges.start(i);
    if (start <= time || start - time >= 3) return null;
    return start + Math.min(0.1, (ranges.end(i) - start) / 2);
  }
  return null;
}

/** Yükleme ağdan veri almayı sürdürüyor mu: süren parçaların şimdiye kadar inen baytı. */
export function receivedBytes(frags: Iterable<{stats: {loaded: number}} | undefined>): number {
  let total = 0;
  for (const frag of frags) total += frag?.stats.loaded ?? 0;
  return total;
}

/**
 * Ağ hatası hls.js'in kendi denemelerini de tükettiyse kaç kez daha denenir.
 * Ana liste hiç gelmediyse izlenen bir şey yoktur: beklemek yerine sıradaki
 * kaynağa geçilir. Yalnız geçici olabilecek hata (5xx, kopan bağlantı) yinelenir.
 */
export function networkRetryLimit(details: string, httpStatus?: number): number {
  if (!details.startsWith('manifest')) return 5;
  if (details !== 'manifestLoadError') return 0;
  const refused = httpStatus !== undefined && httpStatus >= 400 && httpStatus < 500 && httpStatus !== 408 && httpStatus !== 429;
  return refused ? 0 : 2;
}

/**
 * Dosya (MP4/WebM) oynatmasında yanıt vermeyen sunucuyu yakalar: tarayıcı böyle bir
 * bağlantıda hata olayı üretmez, oynatıcı sonsuza dek "yükleniyor"da kalırdı.
 */
export function watchFileStall(video: HTMLVideoElement, onStall: () => void, limitMs = 20_000) {
  const tick = 2_000;
  let stuckFor = 0;
  let lastTime = video.currentTime;
  const alive = () => { stuckFor = 0; };
  const timer = setInterval(() => {
    // NETWORK_IDLE (1): iPhone dokunuş beklerken hiç yüklemez; bu, sunucunun sustuğu anlamına gelmez.
    const waitsForTap = video.paused && video.networkState === 1;
    const starved = video.readyState < 3 && !waitsForTap && (!video.paused || video.readyState === 0);
    if (!starved || video.error || video.ended || video.currentTime !== lastTime || navigator.onLine === false) {
      lastTime = video.currentTime;
      stuckFor = 0;
      return;
    }
    stuckFor += tick;
    if (stuckFor < limitMs) return;
    clearInterval(timer);
    onStall();
  }, tick);
  video.addEventListener('progress', alive);
  return () => {
    clearInterval(timer);
    video.removeEventListener('progress', alive);
  };
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export interface BufferProfile {
  /** Oynatılmış kısımdan bellekte tutulan saniye. */
  backSeconds: number;
  /** İleriye doğru her zaman doldurulan saniye. */
  aheadSeconds: number;
  /** Bayt sınırı izin verdikçe çıkılabilen en fazla saniye. */
  maxAheadSeconds: number;
  /** hls.js için hedef MB. Asgari süre ve tam segmentler bu hedefi aşabilir. */
  megabytes: number;
}

/**
 * hls.js tamponu, cihaza göre. Tampon web görünümünün belleğinde durur:
 * 1080p bir yayında her saniye yaklaşık 1 MB eder. Az bellekli cihazda
 * (TV kutusu, zayıf telefon) küçük tutulur.
 */
export function bufferProfile(tier: DeviceTier, kind: 'vod' | 'live'): BufferProfile;
export function bufferProfile(isLowMemory: boolean): BufferProfile;
export function bufferProfile(tier: DeviceTier | boolean, kind: 'vod' | 'live' = 'vod'): BufferProfile {
  if (tier === true) return {backSeconds: 15, aheadSeconds: 40, maxAheadSeconds: 60, megabytes: 60};
  if (tier === 'mistick') return {backSeconds: 5, aheadSeconds: 15, maxAheadSeconds: 30, megabytes: 20};
  if (tier === 'androidtv') return {backSeconds: 10, aheadSeconds: 30, maxAheadSeconds: 50, megabytes: 40};
  if (tier === 'mobile') return {backSeconds: 10, aheadSeconds: 25, maxAheadSeconds: 50, megabytes: 35};
  if (kind === 'live') return {backSeconds: 30, aheadSeconds: 30, maxAheadSeconds: 60, megabytes: 60};
  return {backSeconds: 30, aheadSeconds: 60, maxAheadSeconds: 120, megabytes: 100};
}

export function finiteOr(value: number | undefined | null, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/** 75 → "1:15", 3725 → "1:02:05". `src/lib/youtube.js` ile aynı çıktı. */
export function formatTime(seconds: number): string {
  if (!seconds || Number.isNaN(seconds) || !Number.isFinite(seconds)) return '0:00';
  const total = Math.max(0, seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = Math.floor(total % 60);
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}

/** Ekran okuyucu için: "1 dakika 15 saniye". */
export function spokenTime(seconds: number): string {
  const total = Math.max(0, Math.floor(finiteOr(seconds)));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const parts: string[] = [];
  if (h) parts.push(`${h} saat`);
  if (m) parts.push(`${m} dakika`);
  parts.push(`${s} saniye`);
  return parts.join(' ');
}

/* -------------------------------------------------------------- WebVTT */

export interface SubtitleCue { start: number; end: number; text: string }

function parseVttTime(value: string | undefined): number {
  if (!value || !/^(?:\d+:)?\d{1,2}:[0-5]?\d(?:[.,]\d+)?$/.test(value.trim())) return Number.NaN;
  const parts = value.trim().replace(',', '.').split(':');
  if (parts.length === 3) {
    return Number.parseFloat(parts[0] ?? '') * 3600 + Number.parseFloat(parts[1] ?? '') * 60 + Number.parseFloat(parts[2] ?? '');
  }
  if (parts.length === 2) return Number.parseFloat(parts[0] ?? '') * 60 + Number.parseFloat(parts[1] ?? '');
  return Number.NaN;
}

const entities: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  ccedil: 'ç', Ccedil: 'Ç', uuml: 'ü', Uuml: 'Ü', ouml: 'ö', Ouml: 'Ö',
  Scedil: 'Ş', scedil: 'ş', Gbreve: 'Ğ', gbreve: 'ğ', Idot: 'İ', inodot: 'ı',
};

function subtitleText(line: string) {
  return line.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]*>/g, '')
    .replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (original, name: string) => {
      if (!name.startsWith('#')) return Object.prototype.hasOwnProperty.call(entities, name) ? entities[name] : original;
      const point = Number(name.slice(1).replace(/^x/i, '0x'));
      return point > 0 && point <= 0x10ffff && !(point >= 0xd800 && point <= 0xdfff)
        ? String.fromCodePoint(point) : original;
    }).trim();
}

export function parseWebVTT(vttText: string): SubtitleCue[] {
  const cues: SubtitleCue[] = [];
  const lines = String(vttText || '').replace(/\r\n|\r/g, '\n').split('\n');
  let i = 0;
  while (i < lines.length && !(lines[i] ?? '').includes('-->')) i += 1;

  while (i < lines.length) {
    const line = (lines[i] ?? '').trim();
    if (line.includes('-->')) {
      const [startPart, endPart] = line.split('-->');
      const start = parseVttTime(startPart);
      const end = parseVttTime(endPart?.trim().split(/\s+/)[0]);
      i += 1;
      let text = '';
      while (i < lines.length && (lines[i] ?? '').trim() !== '') {
        text += (text ? '\n' : '') + subtitleText(lines[i] ?? '');
        i += 1;
      }
      if (Number.isFinite(start) && Number.isFinite(end) && end > start && text) cues.push({ start, end, text });
    }
    i += 1;
  }
  return cues.sort((a, b) => a.start - b.start);
}

// Aynı anda konuşan kişilerin satırları farklı anlarda bitebilir.
// Her sabit altyazı listesinde en geç bitişleri yalnızca bir kez hesapla.
const endIndex = new WeakMap<SubtitleCue[], Float64Array>();

export function cueAt(cues: SubtitleCue[], time: number): string {
  if (!cues.length || !Number.isFinite(time)) return '';
  let ends = endIndex.get(cues);
  if (!ends || ends.length !== cues.length) {
    ends = new Float64Array(cues.length);
    for (let i = 0; i < cues.length; i++) ends[i] = Math.max(ends[i - 1] ?? 0, cues[i].end);
    endIndex.set(cues, ends);
  }
  let low = 0;
  let high = cues.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (ends[mid] <= time) low = mid + 1;
    else high = mid;
  }
  let text = '';
  for (let i = low; i < cues.length && cues[i].start <= time; i++) {
    if (time < cues[i].end) text += (text ? '\n' : '') + cues[i].text;
  }
  return text;
}

/* ------------------------------------------------------------- etiketler */

const ISO_NAMES: Record<string, string> = {
  tr: 'Türkçe', en: 'İngilizce', de: 'Almanca', fr: 'Fransızca', es: 'İspanyolca',
  it: 'İtalyanca', pt: 'Portekizce', nl: 'Felemenkçe', ja: 'Japonca', pl: 'Lehçe',
  tur: 'Türkçe', eng: 'İngilizce', ger: 'Almanca', fre: 'Fransızca', spa: 'İspanyolca',
};

const LANGUAGES: Array<[string, string]> = [
  ['turkish', 'Türkçe'], ['türkçe', 'Türkçe'], ['english', 'İngilizce'], ['german', 'Almanca'],
  ['french', 'Fransızca'], ['spanish', 'İspanyolca'], ['italian', 'İtalyanca'],
  ['portuguese', 'Portekizce'], ['dutch', 'Felemenkçe'], ['greek', 'Yunanca'],
  ['japanese', 'Japonca'], ['polish', 'Lehçe'], ['ukrainian', 'Ukraynaca'],
  ['norwegian', 'Norveççe'], ['swedish', 'İsveççe'], ['finnish', 'Fince'],
  ['danish', 'Danca'], ['bulgarian', 'Bulgarca'], ['romanian', 'Rumence'],
  ['arabic', 'Arapça'], ['russian', 'Rusça'], ['chinese', 'Çince'],
  ['korean', 'Korece'], ['czech', 'Çekçe'], ['hungarian', 'Macarca'], ['hebrew', 'İbranice'],
];

/** "English [Forced]" → "İngilizce · Zorunlu"; "tr" → "Türkçe". */
export function languageLabel(value: string | undefined): string {
  const raw = String(value || '').trim();
  const lower = raw.toLocaleLowerCase('tr-TR');
  const iso = ISO_NAMES[lower];
  if (iso) return iso;
  const forced = lower.includes('forced');
  const match = LANGUAGES.find(([key]) => lower.includes(key));
  if (match) return `${match[1]}${forced ? ' · Zorunlu' : ''}`;
  if (lower.includes('original')) return 'Orijinal dil';
  if (forced) return 'Zorunlu altyazı';
  return raw || 'Bilinmeyen';
}

export function rateLabel(rate: number): string {
  return rate === 1 ? 'Normal' : `${String(rate).replace('.', ',')}×`;
}

/* ------------------------------------------------------------ yerel ayar */

export function readStorage<T>(key: string, parse: (raw: string) => T | undefined, fallback: T): T {
  try {
    // Kişisel veriler (geçmiş, listeler…) seçili profilin anahtarında durur.
    const raw = window.localStorage.getItem(scopedKey(key));
    if (raw == null) return fallback;
    return parse(raw) ?? fallback;
  } catch { return fallback; }
}

export function writeStorage(key: string, value: string): void {
  try { window.localStorage.setItem(scopedKey(key), value); } catch { /* gizli mod / kota */ }
}

/* --------------------------------------------------------- ortam tespiti */

/** Kullanıcı bir yazı alanında ya da başka bir kontrolde mi? Kısayollar o zaman çalışmaz. */
export function isTypingTarget(target: EventTarget | null): boolean {
  const element = target as Element | null;
  return Boolean(element?.closest?.('input, textarea, select, [contenteditable="true"], [contenteditable=""], [role="dialog"], [role="menu"], [role="listbox"]'));
}

/** iPhone'da sayfa öğesi tam ekran olamaz, yalnız video olur. iPad'de olur: kendi kontrollerimiz ve altyazımız kalır. */
export function needsVideoElementFullscreen(video: HTMLVideoElement | null): boolean {
  if (!video || typeof navigator === 'undefined') return false;
  const webkitVideo = video as HTMLVideoElement & { webkitEnterFullscreen?: () => void };
  if (document.fullscreenEnabled || (document as Document & { webkitFullscreenEnabled?: boolean }).webkitFullscreenEnabled) return false;
  return isIos && typeof webkitVideo.webkitEnterFullscreen === 'function';
}
