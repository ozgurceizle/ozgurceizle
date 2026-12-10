/**
 * Yerel ağ (LAN) telefon kumandası / birlikte izle köprüsü ve
 * Android TV sesli arama (`ozgurceizle:voice`) olay dinleyicisi.
 */
import {invoke} from '@tauri-apps/api/core';
import {listen} from '@tauri-apps/api/event';

import {isTauriRuntime} from './webApi';

export interface RemoteInfo {
  running: boolean;
  url: string;
  address: string;
  pin: string;
  port: number;
}

export interface RemoteCommandPayload {
  action: 'play' | 'pause' | 'seek' | 'volume' | 'search' | 'key';
  value?: number;
  query?: string;
}

const STOPPED_INFO: RemoteInfo = {
  running: false,
  url: '',
  address: '',
  pin: '',
  port: 0,
};

export async function remoteStart(): Promise<RemoteInfo> {
  if (!isTauriRuntime()) {
    throw new Error('LAN kumanda sunucusu yalnızca masaüstü / uygulama sürümünde kullanılabilir.');
  }
  return invoke<RemoteInfo>('remote_start');
}

export async function remoteStop(): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke<void>('remote_stop');
}

export async function remoteStatus(): Promise<RemoteInfo> {
  if (!isTauriRuntime()) return STOPPED_INFO;
  return invoke<RemoteInfo>('remote_status');
}

/**
 * Android TV WebView sesli arama köprüsünden gelen `ozgurceizle:voice`
 * CustomEvent'ini dinler ve konuşulan metni arama kutusuna aktarır.
 */
export function listenVoiceSearch(onQuery: (text: string) => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const handler = (event: Event) => {
    const detail = (event as CustomEvent<unknown>).detail;
    const text = typeof detail === 'string' ? detail.trim() : '';
    if (text) onQuery(text);
  };
  window.addEventListener('ozgurceizle:voice', handler);
  return () => {
    window.removeEventListener('ozgurceizle:voice', handler);
  };
}

/** LAN telefon kumandasından gelen `search` komutunu dinler. */
export function listenRemoteSearch(onQuery: (text: string) => void): () => void {
  if (!isTauriRuntime()) return () => {};
  let disposed = false;
  let unlisten: (() => void) | null = null;

  void listen<RemoteCommandPayload>('remote-command', event => {
    if (disposed) return;
    if (event.payload?.action === 'search' && typeof event.payload.query === 'string') {
      const q = event.payload.query.trim();
      if (q) onQuery(q);
    }
  }).then(fn => {
    if (disposed) fn();
    else unlisten = fn;
  });

  return () => {
    disposed = true;
    unlisten?.();
  };
}

interface VoiceBridgeWindow extends Window {
  OzgurceizleVoice?: {
    start?: () => void;
  };
}

export function hasVoiceSearch(): boolean {
  return typeof window !== 'undefined' && typeof (window as VoiceBridgeWindow).OzgurceizleVoice?.start === 'function';
}

export function startVoiceSearch(): boolean {
  if (!hasVoiceSearch()) return false;
  try {
    (window as VoiceBridgeWindow).OzgurceizleVoice?.start?.();
    return true;
  } catch {
    return false;
  }
}

/** Telefondaki kumanda tuşu → uygulamadaki klavye / kumanda tuşu. */
const PHONE_KEYS: Record<string, string> = {
  up: 'ArrowUp',
  down: 'ArrowDown',
  left: 'ArrowLeft',
  right: 'ArrowRight',
  back: 'Escape',
  playpause: 'MediaPlayPause',
};

function pressKey(target: EventTarget, key: string, type: 'keydown' | 'keyup' = 'keydown'): KeyboardEvent {
  const event = new KeyboardEvent(type, {key, code: key, bubbles: true, cancelable: true});
  target.dispatchEvent(event);
  return event;
}

/**
 * Telefon kumandasının tuşlarını uygulamaya iletir: yön tuşları odağı taşır
 * (tv.ts'teki uzamsal gezinme), OK odaktaki öğeyi seçer, Geri açık pencereyi
 * kapatır, oynat/duraklat videoyu yönetir. Odak hiçbir yerde değilse ilk
 * içerik kartına konur.
 */
export function installPhoneRemoteKeys(): () => void {
  if (!isTauriRuntime()) return () => {};
  let disposed = false;
  let unlisten: (() => void) | null = null;

  const handle = (name: string) => {
    let active = document.activeElement as HTMLElement | null;
    if (!active || active === document.body) {
      const first = document.querySelector<HTMLElement>('[data-card] button, [data-card] [tabindex], [role="tab"]');
      if (first && name !== 'back' && name !== 'playpause') {
        first.focus();
        return;
      }
      active = document.body;
    }
    if (name === 'ok') {
      // Kartlarda OK'un kısa / uzun basışını TvApp tuş olaylarından okur.
      if (active.closest('[data-media-url]')) {
        pressKey(active, 'Enter');
        pressKey(active, 'Enter', 'keyup');
      } else {
        active.click();
      }
      return;
    }
    const key = PHONE_KEYS[name];
    if (key) pressKey(active, key);
  };

  void listen<RemoteCommandPayload>('remote-command', event => {
    if (disposed) return;
    if (event.payload?.action === 'key' && typeof event.payload.query === 'string') handle(event.payload.query.trim());
  }).then(fn => {
    if (disposed) fn();
    else unlisten = fn;
  });

  return () => {
    disposed = true;
    unlisten?.();
  };
}
