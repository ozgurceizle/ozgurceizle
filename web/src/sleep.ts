/**
 * Uyku zamanlayıcısı: belli bir süre sonra ya da bu film/bölüm bitince
 * oynatmayı durdurur. Oynatıcı her bölümde yeniden kurulduğu için durum
 * burada, modül düzeyinde tutulur.
 */
import {useSyncExternalStore} from 'react';

export type SleepTimer = {mode: 'off'} | {mode: 'time'; until: number; minutes: number} | {mode: 'end'};

let timer: SleepTimer = {mode: 'off'};
const listeners = new Set<() => void>();

export function getSleepTimer(): SleepTimer {
  return timer;
}

export function setSleepTimer(next: SleepTimer) {
  timer = next;
  listeners.forEach(fn => fn());
}

export function useSleepTimer(): SleepTimer {
  return useSyncExternalStore(
    fn => {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    () => timer,
  );
}

export const SLEEP_MINUTES = [15, 30, 45, 60, 90];

/** "23 dk kaldı" for the header; null when off. */
export function sleepLabel(t: SleepTimer, now = Date.now()): string | null {
  if (t.mode === 'off') return null;
  if (t.mode === 'end') return 'Uyku: bitince durur';
  const left = Math.max(0, Math.ceil((t.until - now) / 60_000));
  return `Uyku: ${left} dk`;
}
