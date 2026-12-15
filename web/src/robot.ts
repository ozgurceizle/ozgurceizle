/**
 * Ortak yardımcılar: metin katlama, puan/yıl okuma ve günlük kararlı
 * karıştırma (günün seçkisi aynı gün içinde değişmez).
 */
import type {MediaItem} from './api';

export const fold = (raw: string) =>
  raw
    .toLocaleLowerCase('tr-TR')
    .replace(/ı/g, 'i')
    .replace(/ğ/g, 'g')
    .replace(/ü/g, 'u')
    .replace(/ş/g, 's')
    .replace(/ö/g, 'o')
    .replace(/ç/g, 'c');

export function ratingOf(item: MediaItem): number {
  const value = parseFloat(String(item.rating ?? '').replace(',', '.'));
  return Number.isFinite(value) && value <= 10 ? value : 0;
}

export function yearOf(item: MediaItem): number {
  const value = parseInt(String(item.year ?? ''), 10);
  return Number.isFinite(value) ? value : 0;
}

/** Deterministic shuffle so "today's pick" stays stable for the day. */
export function seededShuffle<T>(list: T[], seed: number): T[] {
  const out = [...list];
  let state = seed || 1;
  for (let i = out.length - 1; i > 0; i -= 1) {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    const j = state % (i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

export function todaySeed(): number {
  const d = new Date();
  return d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate();
}
