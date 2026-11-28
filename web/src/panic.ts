/**
 * Panik tuşu: masaüstünde sistem genelinde bir kısayol (Rust tarafı, F9)
 * pencereyi gizler ve tekrar basınca geri getirir. Rust önce `panic` olayını
 * yollar; burada video durdurulur ve pencere geri gelince, oynuyorsa sürer.
 */
import {useEffect, useState} from 'react';
import type {RefObject} from 'react';
import {listen} from '@tauri-apps/api/event';

import {api} from './api';
import type {PlayerHandle} from './player/player.types';

export function usePanicPause(playerRef: RefObject<PlayerHandle | null>) {
  useEffect(() => {
    let wasPlaying = false;
    let unlisten: (() => void) | null = null;
    let disposed = false;
    listen<boolean>('panic', event => {
      const player = playerRef.current;
      if (!player) return;
      if (event.payload) {
        wasPlaying = player.isPlaying?.() ?? true;
        player.pause();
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

let cached: Promise<string | null> | null = null;

/** The registered panic shortcut, for hints in the UI. */
export function usePanicShortcut(): string | null {
  const [shortcut, setShortcut] = useState<string | null>(null);
  useEffect(() => {
    cached ??= api.panicShortcut().catch(() => null);
    let alive = true;
    void cached.then(value => alive && setShortcut(value ? prettyShortcut(value) : null));
    return () => {
      alive = false;
    };
  }, []);
  return shortcut;
}

/** "control+shift+F9" → "Ctrl+Shift+F9". */
function prettyShortcut(raw: string): string {
  return raw
    .split('+')
    .map(part => {
      const lower = part.toLowerCase();
      if (lower === 'control') return 'Ctrl';
      if (lower === 'shift') return 'Shift';
      if (lower === 'alt') return 'Alt';
      return part.replace(/^Key/, '');
    })
    .join('+');
}
