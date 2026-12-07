/**
 * İnternetten altyazı (OpenSubtitles). Kullanıcı opensubtitles.com'dan aldığı
 * ücretsiz API anahtarını ayarlara girer; anahtar yalnız bu cihazda durur ve
 * istek anında arka uca (`subtitles.rs`) verilir.
 */
import {invoke} from '@tauri-apps/api/core';

import {isTauriRuntime} from './webApi';

const KEY_STORAGE = 'ozgurceizle:opensubtitles-key';

export interface SubtitleHit {
  fileId: number;
  language: string;
  release: string;
  downloads: number;
  hearingImpaired: boolean;
}

export interface SubtitleQuery {
  imdbId?: string | null;
  title: string;
  year?: string | null;
  season?: number | null;
  episode?: number | null;
}

let sessionKey: string | null = null;

export function openSubtitlesKey(): string {
  if (sessionKey !== null) return sessionKey;
  try {
    return localStorage.getItem(KEY_STORAGE) ?? '';
  } catch {
    return '';
  }
}

export function setOpenSubtitlesKey(key: string) {
  try {
    if (key) localStorage.setItem(KEY_STORAGE, key);
    else localStorage.removeItem(KEY_STORAGE);
    sessionKey = null;
  } catch {
    sessionKey = key;
  }
}

/** Uygulamada (arka uç var) ve anahtar girilmişse arama yapılabilir. */
export function canSearchSubtitles(): boolean {
  return isTauriRuntime() && Boolean(openSubtitlesKey());
}

/** Anahtarın çalıştığını küçük bir aramayla dener; hata mesajı ya da null döner. */
export async function testOpenSubtitlesKey(key: string): Promise<string | null> {
  try {
    await invoke('subtitle_search', {key, query: {imdbId: 'tt0111161', title: '', languages: 'tr'}});
    return null;
  } catch (e) {
    return String(e);
  }
}

export async function searchSubtitles(query: SubtitleQuery, languages = 'tr,en'): Promise<SubtitleHit[]> {
  return invoke<SubtitleHit[]>('subtitle_search', {key: openSubtitlesKey(), query: {...query, languages}});
}

export async function downloadSubtitle(fileId: number): Promise<string> {
  return invoke<string>('subtitle_download', {key: openSubtitlesKey(), fileId});
}

/** Listedeki adı: "Türkçe · Release adı". */
export function hitLabel(hit: SubtitleHit): string {
  const lang = hit.language === 'tr' ? 'Türkçe' : hit.language === 'en' ? 'İngilizce' : hit.language.toUpperCase();
  const release = hit.release.length > 40 ? `${hit.release.slice(0, 40)}…` : hit.release;
  return release ? `${lang} · ${release}` : lang;
}
