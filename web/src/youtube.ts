import {invoke} from '@tauri-apps/api/core';

import {ozellikVar} from './kopruModu';
import type {MediaItem} from './api';
import {isWebApiEnabled} from './webApi';

/** Resmî YouTube kanalları kaynağının kimliği (arka uçtaki `providers/youtube.rs`). */
export const YOUTUBE_PROVIDER = 'youtube';

const KEY_STORAGE = 'ozgurceizle:youtube-key';

/** YouTube'un kendi oynatıcısında açılacak video. */
export interface YoutubeVideo {
  id: string;
  title: string;
}

/**
 * Başlık resmî YouTube kanalları kaynağındansa videosunu verir. Bu başlıklar için akış
 * çözümlenmez; video YouTube'un gömülü oynatıcısında açılır.
 */
export function youtubeVideoOf(item: MediaItem): YoutubeVideo | null {
  if (item.providerId !== YOUTUBE_PROVIDER) return null;
  try {
    const id = new URL(item.url).searchParams.get('v');
    return id && /^[\w-]{6,20}$/.test(id) ? {id, title: item.title} : null;
  } catch {
    return null;
  }
}

/** Depoya yazılamayan anahtar bu oturumda buradan okunur. */
let sessionKey: string | null = null;

export function youtubeKey(): string {
  if (sessionKey !== null) return sessionKey;
  try {
    return localStorage.getItem(KEY_STORAGE) ?? '';
  } catch {
    return '';
  }
}

/** Ayarlardaki YouTube Data API anahtarını arka uca bildirir (boşsa yerleşik olana dönülür). */
export async function syncYoutubeKey(): Promise<void> {
  if (isWebApiEnabled() || !ozellikVar('anahtarlar')) return;
  try {
    await invoke('set_youtube_key', {key: youtubeKey()});
  } catch {
    /* eski arka uç ya da tarayıcı: anahtarsız liste kullanılır */
  }
}

export async function setYoutubeKey(key: string): Promise<void> {
  try {
    if (key) localStorage.setItem(KEY_STORAGE, key);
    else localStorage.removeItem(KEY_STORAGE);
    sessionKey = null;
  } catch {
    // Depo kapalı ya da dolu: girilen anahtar bu oturumda geçerli olur.
    sessionKey = key;
  }
  await syncYoutubeKey();
}

/** Anahtarı YouTube'a sorar: kanal listesi isteği kabul ediliyor mu. */
export async function testYoutubeKey(key: string): Promise<boolean> {
  try {
    const url = new URL('https://www.googleapis.com/youtube/v3/playlistItems');
    url.searchParams.set('part', 'id');
    url.searchParams.set('maxResults', '1');
    url.searchParams.set('playlistId', 'UULPUALYmnkEmx8vlxIbpr2gmw');
    const response = await fetch(url, {headers: {'X-Goog-Api-Key': key}});
    return response.ok;
  } catch {
    return false;
  }
}
