/**
 * Hata günlüğü: çökme ve oynatma hataları cihazda küçük bir halkada tutulur
 * ve "Sorun bildir" ile tek dosya olarak kaydedilir. Kişisel veri yazılmaz:
 * içerik adı, arama metni, profil adı ve tam adresler günlüğe girmez; yalnızca
 * hata metni, kaynağın adı ve video sunucusunun alan adı tutulur.
 */
import {invoke} from '@tauri-apps/api/core';
import {getVersion} from '@tauri-apps/api/app';

import {kopruModu} from './kopruModu';

export interface LogEntry {
  /** ISO zaman. */
  at: string;
  kind: 'playback' | 'error' | 'promise';
  message: string;
  detail?: string;
}

const KEY = 'ozgurceizle.errorLog.v1';
const MAX_ENTRIES = 200;
const MAX_TEXT = 400;

function read(): LogEntry[] {
  try {
    const raw = window.localStorage.getItem(KEY);
    const value: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(value) ? (value as LogEntry[]) : [];
  } catch {
    return [];
  }
}

let entries: LogEntry[] = typeof window === 'undefined' ? [] : read();
let saveTimer: number | undefined;

/** Adreslerdeki yol ve sorgu atılır (imzalı bağlantı, içerik adı taşıyabilir). */
function scrub(text: string): string {
  return text
    .replace(/https?:\/\/([^/\s"')]+)[^\s"')]*/g, 'http://$1/…')
    .replace(/[A-Za-z]:\\[^\s"')]+/g, '…')
    .slice(0, MAX_TEXT);
}

export function hostOf(url: string): string {
  try {
    const parsed = new URL(url);
    // Yerel vekil adresinde asıl sunucu `u` parametresindedir.
    const inner = parsed.searchParams.get('u');
    return inner ? new URL(inner).host : parsed.host;
  } catch {
    return '';
  }
}

export function logError(kind: LogEntry['kind'], message: string, detail?: string) {
  const entry: LogEntry = {at: new Date().toISOString(), kind, message: scrub(message), detail: detail ? scrub(detail) : undefined};
  const last = entries[entries.length - 1];
  // Aynı hata art arda yağıyorsa günlüğü doldurmasın.
  if (last && last.kind === entry.kind && last.message === entry.message && last.detail === entry.detail) return;
  entries = [...entries, entry].slice(-MAX_ENTRIES);
  window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    try {
      window.localStorage.setItem(KEY, JSON.stringify(entries));
    } catch {
      /* depolama dolu ya da kapalı */
    }
  }, 800);
}

/** Yakalanmamış hataları günlüğe yazar (uygulama açılırken bir kez). */
export function installErrorLog() {
  window.addEventListener('error', event => {
    const where = event.filename ? `${event.filename.split('/').pop() ?? ''}:${event.lineno}` : '';
    logError('error', event.message || 'Bilinmeyen hata', where);
  });
  window.addEventListener('unhandledrejection', event => {
    const reason: unknown = event.reason;
    logError('promise', reason instanceof Error ? reason.message : String(reason));
  });
}

export function errorLogCount(): number {
  return entries.length;
}

export function clearErrorLog() {
  entries = [];
  try {
    window.localStorage.removeItem(KEY);
  } catch {
    /* noop */
  }
}

async function report(): Promise<string> {
  let version = 'bilinmiyor';
  try {
    version = await getVersion();
  } catch {
    /* tarayıcıda önizleme */
  }
  return JSON.stringify(
    {
      uygulama: 'Özgürce İzle',
      surum: version,
      olusturuldu: new Date().toISOString(),
      ortam: navigator.userAgent,
      ekran: `${window.innerWidth}x${window.innerHeight}`,
      not: 'İçerik adı, arama, profil ve tam adres içermez.',
      kayitlar: entries,
    },
    null,
    2,
  );
}

/**
 * Günlüğü İndirilenler klasörüne tek dosya olarak yazar ve yolunu döndürür;
 * dosya yazılamazsa (tarayıcıda önizleme) metni panoya kopyalar. Köprünün sayfasında tarayıcı indirir.
 */
export async function saveErrorLog(): Promise<{path: string | null}> {
  const contents = await report();
  const day = new Date().toISOString().slice(0, 10);
  const ad = `ozgurceizle-hata-gunlugu-${day}.json`;
  if (kopruModu()) {
    const adres = URL.createObjectURL(new Blob([contents], {type: 'application/json'}));
    Object.assign(document.createElement('a'), {href: adres, download: ad}).click();
    window.setTimeout(() => URL.revokeObjectURL(adres), 60_000);
    return {path: ad};
  }
  try {
    const path = await invoke<string>('save_backup', {name: ad, contents});
    return {path};
  } catch {
    await navigator.clipboard.writeText(contents);
    return {path: null};
  }
}
