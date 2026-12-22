/**
 * Çevrimdışı indirmeler ve IPTV kayıtları için Tauri köprüsü + ayarlar.
 */
import {useSyncExternalStore} from 'react';
import {invoke} from '@tauri-apps/api/core';

import {isTauriRuntime} from './webApi';

const SETTINGS_KEY = 'ozgurceizle.downloads.settings.v1';

export interface DownloadItem {
  id: string;
  title: string;
  kind: 'offline' | 'recording';
  status: 'queued' | 'downloading' | 'converting' | 'completed' | 'cancelled' | 'failed';
  filePath: string;
  subtitlePath?: string | null;
  bytesDownloaded: number;
  totalSegments: number;
  completedSegments: number;
  progress: number;
  deleteAfterWatch: boolean;
  error?: string | null;
  createdAt: number;
  subtitles?: Array<{path: string; label: string; language: string}>;
  audioLabels?: string[];
  quality?: string | null;
  note?: string | null;
  /** İndirme hızı (bayt/sn), indirilirken. */
  speedBps?: number;
  /** Tahmini kalan süre (sn), indirilirken. */
  etaSec?: number | null;
  /** Varsa yarım kalan indirme "Devam et" ile yeniden başlatılabilir. */
  request?: unknown;
}

export function formatEta(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return '';
  if (sec < 60) return `${Math.round(sec)} sn kaldı`;
  const m = Math.round(sec / 60);
  return m < 60 ? `~${m} dk kaldı` : `~${Math.floor(m / 60)} sa ${m % 60} dk kaldı`;
}

/* ------------------------------------------- indirme öncesi seçenekler */

export interface DownloadVariant {
  url: string;
  label: string;
  height?: number | null;
  bandwidth: number;
}

export interface DownloadTrack {
  url: string;
  name: string;
  language: string;
  isDefault: boolean;
}

export interface DownloadOptions {
  /** "hls": kalite / ses / altyazı seçilebilir; "file": doğrudan video. */
  kind: 'hls' | 'file';
  variants: DownloadVariant[];
  audio: DownloadTrack[];
  subtitles: DownloadTrack[];
}

export interface DownloadChoice {
  variantUrl?: string;
  quality?: string;
  audio: Array<{url: string; name: string; language: string}>;
  subtitles: Array<{url: string; name: string; language: string}>;
}

export async function getDownloadOptions(url: string, referer?: string): Promise<DownloadOptions> {
  return invoke<DownloadOptions>('download_options', {url, referer: referer || undefined});
}

export interface OfflinePlayback {
  videoUrl: string;
  subtitles: Array<{url: string; label: string; language: string}>;
}

/** İndirilmiş dosyayı yerel vekil üzerinden (Range destekli) oynatmak için adresler. */
export async function playDownload(id: string): Promise<OfflinePlayback> {
  return invoke<OfflinePlayback>('download_play', {id});
}

export interface DownloadSettings {
  /** Maksimum indirme depolama sınırı (MB). 0 = sınırsız. */
  maxMb: number;
  /** İzlendikten sonra indirilen dosyayı otomatik silme tercihi. */
  deleteAfterWatch: boolean;
}

const DEFAULTS: DownloadSettings = {
  maxMb: 4096,
  deleteAfterWatch: false,
};

function readSettings(): DownloadSettings {
  try {
    const raw = window.localStorage.getItem(SETTINGS_KEY);
    if (!raw) return DEFAULTS;
    const parsed = JSON.parse(raw) as Partial<DownloadSettings>;
    const maxMb =
      typeof parsed.maxMb === 'number' && Number.isFinite(parsed.maxMb) && parsed.maxMb >= 0
        ? Math.round(parsed.maxMb)
        : DEFAULTS.maxMb;
    const deleteAfterWatch =
      typeof parsed.deleteAfterWatch === 'boolean' ? parsed.deleteAfterWatch : DEFAULTS.deleteAfterWatch;
    return {maxMb, deleteAfterWatch};
  } catch {
    return DEFAULTS;
  }
}

let currentSettings: DownloadSettings = typeof window !== 'undefined' ? readSettings() : DEFAULTS;
const listeners = new Set<() => void>();

export function getDownloadSettings(): DownloadSettings {
  return currentSettings;
}

export function updateDownloadSettings(patch: Partial<DownloadSettings>) {
  const next: DownloadSettings = {
    maxMb:
      patch.maxMb !== undefined && Number.isFinite(patch.maxMb) && patch.maxMb >= 0
        ? Math.round(patch.maxMb)
        : currentSettings.maxMb,
    deleteAfterWatch: patch.deleteAfterWatch ?? currentSettings.deleteAfterWatch,
  };
  currentSettings = next;
  try {
    window.localStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
  } catch {
    // Depolama kapalı.
  }
  listeners.forEach(fn => fn());
}

export function useDownloadSettings(): DownloadSettings {
  return useSyncExternalStore(
    fn => {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    () => currentSettings,
  );
}

export async function listDownloads(): Promise<DownloadItem[]> {
  if (!isTauriRuntime()) return [];
  return invoke<DownloadItem[]>('download_list');
}

/** Yarım kalan / iptal edilen indirmeyi aynı ayarlarla yeniden başlatır. */
export async function retryDownload(id: string): Promise<DownloadItem> {
  return invoke<DownloadItem>('download_retry', {id});
}

/** İndirme klasörünü ya da `id` verilen dosyayı Finder/Gezgin'de gösterir. */
export async function revealDownload(id?: string): Promise<string> {
  return invoke<string>('download_reveal', {id: id ?? null});
}

export async function downloadFolder(): Promise<string> {
  return invoke<string>('download_folder');
}

export async function cancelDownload(id: string): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  return invoke<boolean>('download_cancel', {id});
}

export async function deleteDownload(id: string): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  return invoke<boolean>('download_delete', {id});
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

/**
 * İndirmenin afişi (menü çubuğu paneli için). Profil dışı tek anahtarda tutulur ki
 * profil seçmeyen menü çubuğu penceresi de okuyabilsin.
 * shortcut: afiş indirme kaydında değil localStorage'da; İndirilenler de afiş gösterecekse DownloadItem'a taşı.
 */
const POSTERS_KEY = 'ozgurceizle.downloadPosters';

export function rememberDownloadPoster(id: string, poster: string | undefined) {
  if (!poster) return;
  try {
    const map = JSON.parse(window.localStorage.getItem(POSTERS_KEY) ?? '{}') as Record<string, string>;
    map[id] = poster;
    // Eski kayıtlar birikmesin: son 50 indirme.
    const trimmed = Object.fromEntries(Object.entries(map).slice(-50));
    window.localStorage.setItem(POSTERS_KEY, JSON.stringify(trimmed));
  } catch {
    // Depolama kapalıysa panel afişsiz gösterir.
  }
}

export function downloadPosters(): Record<string, string> {
  try {
    return JSON.parse(window.localStorage.getItem(POSTERS_KEY) ?? '{}') as Record<string, string>;
  } catch {
    return {};
  }
}
