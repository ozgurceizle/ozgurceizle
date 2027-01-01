/**
 * Panik tuşu: masaüstünde sistem genelinde bir kısayol (Rust tarafı,
 * varsayılan F9) pencereyi gizler ve tekrar basınca geri getirir. Rust önce
 * `panic` olayını yollar; burada video durdurulur, pencere geri gelince
 * oynuyorsa sürer. Kullanıcının seçtiği kısayol cihazda saklanır ve her
 * açılışta Rust'a yeniden bildirilir.
 */
import {useEffect, useSyncExternalStore} from 'react';
import type {RefObject} from 'react';
import {listen} from '@tauri-apps/api/event';

import {api} from './api';
import {clearDiscordPresence} from './discordPresence';
import {ozellikVar} from './kopruModu';
import type {PlayerHandle} from './player/player.types';
import {readStorage, writeStorage} from './player/playerUtils';
import {isAndroid} from './tv';

/** Saved choice: a shortcut ("Ctrl+Shift+H"), "" for off; missing = default (F9). */
const STORAGE_KEY = 'ozgurceizle.panicShortcut';
export const DEFAULT_PANIC_SHORTCUT = 'F9';

export function usePanicPause(playerRef: RefObject<PlayerHandle | null>) {
  useEffect(() => {
    let wasPlaying = false;
    let unlisten: (() => void) | null = null;
    let disposed = false;
    listen<boolean>('panic', event => {
      if (event.payload) clearDiscordPresence();
      const player = playerRef.current;
      if (!player) return;
      if (event.payload) {
        wasPlaying = player.isPlaying?.() ?? true;
        player.pause();
        // The mini window (picture-in-picture) is its own window: hiding the
        // app does not hide it, so close it too. It cannot be reopened
        // without a click, so on return playback continues in the app.
        if (document.pictureInPictureElement) void document.exitPictureInPicture().catch(() => {});
      } else if (wasPlaying) {
        player.play();
      }
    })
      .then(fn => {
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch(() => {
        /* not running inside Tauri */
      });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [playerRef]);
}

/* ------------------------------------------------- active shortcut store */

interface PanicState {
  /** Shortcut in use, pretty-printed ("Ctrl+Shift+H"); null when off. */
  shortcut: string | null;
  /** False on Android or outside Tauri: the feature does not exist there. */
  isAvailable: boolean;
}

let state: PanicState = {shortcut: null, isAvailable: false};
const listeners = new Set<() => void>();
function publish(next: PanicState) {
  state = next;
  listeners.forEach(fn => fn());
}
function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export function usePanicShortcut(): PanicState {
  return useSyncExternalStore(subscribe, () => state);
}

let started = false;
/** Once per app start: re-apply the saved choice (Rust registers F9 by default). */
export function initPanicShortcut() {
  if (started) return;
  started = true;
  // Android has no global shortcuts (and no window to hide): the feature stays off there.
  if (isAndroid || !ozellikVar('panik')) return;
  const saved = readStorage<string | null>(STORAGE_KEY, raw => raw, null);
  const apply = saved === null ? api.panicShortcut() : api.setPanicShortcut(saved);
  apply
    .then(current => publish({shortcut: current ? prettyShortcut(current) : null, isAvailable: true}))
    .catch(() =>
      // Saved shortcut taken by another program: keep whatever Rust registered.
      api
        .panicShortcut()
        .then(current => publish({shortcut: current ? prettyShortcut(current) : null, isAvailable: true}))
        .catch(() => publish({shortcut: null, isAvailable: false})),
    );
}

/** Applies and saves a new shortcut ("" = off). Throws with a readable message if it is taken. */
export async function changePanicShortcut(shortcut: string): Promise<void> {
  const current = await api.setPanicShortcut(shortcut);
  writeStorage(STORAGE_KEY, shortcut);
  publish({shortcut: current ? prettyShortcut(current) : null, isAvailable: true});
}

/** "control+shift+KeyH" → "Ctrl+Shift+H". */
export function prettyShortcut(raw: string): string {
  return raw
    .split('+')
    .map(part => {
      const lower = part.toLowerCase();
      if (lower === 'control' || lower === 'ctrl') return 'Ctrl';
      if (lower === 'shift') return 'Shift';
      if (lower === 'alt' || lower === 'option') return 'Alt';
      if (lower === 'super' || lower === 'meta' || lower === 'command') return 'Win';
      return part.replace(/^Key/, '').replace(/^Digit/, '');
    })
    .join('+');
}

/**
 * A key press as a shortcut string Rust can parse, or null while only
 * modifiers are held. Letters and digits need Ctrl or Alt so typing never
 * triggers it; F1–F12 can stand alone.
 */
export function shortcutFromEvent(e: KeyboardEvent): {shortcut: string | null; hint?: string} {
  const code = e.code;
  if (/^(Control|Shift|Alt|Meta|OS)/.test(code) || /^(Control|Shift|Alt|Meta)$/.test(e.key)) return {shortcut: null};
  let key: string | null = null;
  if (/^F([1-9]|1[0-2])$/.test(code)) key = code;
  else if (/^Key[A-Z]$/.test(code)) key = code.slice(3);
  else if (/^Digit[0-9]$/.test(code)) key = code.slice(5);
  else if (code === 'Space') key = 'Space';
  else if (code === 'Backquote') key = 'Backquote';
  if (!key) return {shortcut: null, hint: 'Bu tuş kullanılamıyor; bir harf, rakam ya da F1–F12 seç.'};
  const mods = [e.ctrlKey && 'Ctrl', e.altKey && 'Alt', e.shiftKey && 'Shift'].filter(Boolean) as string[];
  const isFunctionKey = key.startsWith('F') && key.length > 1;
  if (!isFunctionKey && !e.ctrlKey && !e.altKey) {
    return {shortcut: null, hint: 'Harf ve rakamlar Ctrl ya da Alt ile birlikte olmalı (yazarken yanlışlıkla basılmasın).'};
  }
  return {shortcut: [...mods, key].join('+')};
}
