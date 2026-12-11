/** Oynatıcıların ortak, React'tan bağımsız yardımcıları. */
import {scopedKey} from '../profiles';

export const PLAYBACK_RATES = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2] as const;
export type PlaybackRate = (typeof PLAYBACK_RATES)[number];

/** Çift dokunma ve J/L ile sarma adımı (saniye). */
export const SEEK_STEP = 10;
/** Ok tuşlarıyla sarma adımı (saniye). */
export const ARROW_SEEK_STEP = 5;
/** App'e `onTimeUpdate` en sık bu aralıkla bildirilir (ms). Tolerans 1.8 s olduğundan güvenli. */
export const TIME_REPORT_INTERVAL = 500;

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
  /** İleri tamponun bayt sınırı (MB). */
  megabytes: number;
}

/**
 * hls.js tamponu, cihaza göre. Tampon web görünümünün belleğinde durur:
 * 1080p bir yayında her saniye yaklaşık 1 MB eder. Az bellekli cihazda
 * (TV kutusu, zayıf telefon) küçük tutulur.
 */
export function bufferProfile(isLowMemory: boolean): BufferProfile {
  if (isLowMemory) return {backSeconds: 15, aheadSeconds: 40, maxAheadSeconds: 60, megabytes: 60};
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
  if (!value) return Number.NaN;
  const parts = value.trim().replace(',', '.').split(':');
  if (parts.length === 3) {
    return Number.parseFloat(parts[0] ?? '') * 3600 + Number.parseFloat(parts[1] ?? '') * 60 + Number.parseFloat(parts[2] ?? '');
  }
  if (parts.length === 2) return Number.parseFloat(parts[0] ?? '') * 60 + Number.parseFloat(parts[1] ?? '');
  return Number.NaN;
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
      const end = parseVttTime(endPart?.trim().split(' ')[0]);
      i += 1;
      let text = '';
      while (i < lines.length && (lines[i] ?? '').trim() !== '') {
        text += (text ? '\n' : '') + (lines[i] ?? '').replace(/<[^>]*>/g, '').trim();
        i += 1;
      }
      if (Number.isFinite(start) && Number.isFinite(end) && text) cues.push({ start, end, text });
    }
    i += 1;
  }
  return cues;
}

/** Sıralı ipucu listesinde ikili arama: timeupdate başına O(log n). */
export function cueAt(cues: SubtitleCue[], time: number): string {
  let low = 0;
  let high = cues.length - 1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    const cue = cues[mid];
    if (!cue) break;
    if (time < cue.start) high = mid - 1;
    else if (time > cue.end) low = mid + 1;
    else return cue.text;
  }
  return '';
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

/** iOS'ta genel tam ekran yerine yerel video tam ekranını kullanmalı mı? */
export function needsVideoElementFullscreen(video: HTMLVideoElement | null): boolean {
  if (!video || typeof navigator === 'undefined') return false;
  const webkitVideo = video as HTMLVideoElement & { webkitEnterFullscreen?: () => void };
  const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent)
    || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  return isIOS && typeof webkitVideo.webkitEnterFullscreen === 'function';
}
