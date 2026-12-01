/**
 * Canlı TV'nin kişisel küçük kayıtları (profil başına): gizlenen kanallar,
 * son izlenen kanallar ve program hatırlatıcıları.
 */
import {useSyncExternalStore} from 'react';

import {readStorage, writeStorage} from './player/playerUtils';

function listStore<T>(key: string, isValid: (value: unknown) => value is T) {
  let items: T[] = readStorage<T[]>(
    key,
    raw => {
      const value: unknown = JSON.parse(raw);
      return Array.isArray(value) ? value.filter(isValid) : undefined;
    },
    [],
  );
  const listeners = new Set<() => void>();
  return {
    get: () => items,
    set(next: T[]) {
      items = next;
      writeStorage(key, JSON.stringify(next));
      listeners.forEach(fn => fn());
    },
    use: () =>
      useSyncExternalStore(
        fn => {
          listeners.add(fn);
          return () => {
            listeners.delete(fn);
          };
        },
        () => items,
      ),
  };
}

const isString = (value: unknown): value is string => typeof value === 'string';

/* ───────── gizlenen kanallar ───────── */

export const LIVE_HIDDEN_KEY = 'ozgurceizle.liveHidden.v1';
const hidden = listStore<string>(LIVE_HIDDEN_KEY, isString);

export const useHiddenChannelIds = hidden.use;
export function toggleHiddenChannel(id: string) {
  const ids = hidden.get();
  hidden.set(ids.includes(id) ? ids.filter(x => x !== id) : [...ids, id]);
}

/* ───────── son izlenen kanallar (yeniden açılışta da hatırlanır) ───────── */

export const LIVE_RECENT_KEY = 'ozgurceizle.liveRecent.v1';
const MAX_RECENT = 10;
const recent = listStore<string>(LIVE_RECENT_KEY, isString);

/** En son izlenen sonda. */
export const useRecentChannelIds = recent.use;
export const recentChannelIds = recent.get;
export function recordRecentChannel(id: string) {
  const ids = recent.get();
  if (ids[ids.length - 1] === id) return;
  recent.set([...ids.filter(x => x !== id), id].slice(-MAX_RECENT));
}

/* ───────── program hatırlatıcıları ───────── */

export interface Reminder {
  channelId: string;
  channelName: string;
  title: string;
  /** Unix saniye. */
  start: number;
}

export const LIVE_REMINDERS_KEY = 'ozgurceizle.liveReminders.v1';
/** Program başlamadan bu kadar önce haber verilir (saniye). */
const LEAD_SECONDS = 5 * 60;

const reminders = listStore<Reminder>(
  LIVE_REMINDERS_KEY,
  (value): value is Reminder =>
    Boolean(value) && typeof (value as Reminder).channelId === 'string' && typeof (value as Reminder).start === 'number',
);

export const useReminders = reminders.use;

const same = (a: Reminder, b: {channelId: string; start: number}) => a.channelId === b.channelId && a.start === b.start;

export function hasReminder(list: Reminder[], channelId: string, start: number): boolean {
  return list.some(r => same(r, {channelId, start}));
}

/** Hatırlatıcıyı kurar ya da kaldırır; kurulduysa true. */
export function toggleReminder(reminder: Reminder): boolean {
  const list = reminders.get();
  if (list.some(r => same(r, reminder))) {
    reminders.set(list.filter(r => !same(r, reminder)));
    return false;
  }
  reminders.set([...list, reminder].sort((a, b) => a.start - b.start).slice(-50));
  return true;
}

/** Vakti gelen hatırlatıcılar (listeden düşer); geçmişte kalanlar sessizce silinir. */
export function takeDueReminders(now = Date.now() / 1000): Reminder[] {
  const list = reminders.get();
  const due = list.filter(r => now >= r.start - LEAD_SECONDS && now < r.start + 120);
  const upcoming = list.filter(r => now < r.start - LEAD_SECONDS);
  if (upcoming.length !== list.length) reminders.set(upcoming);
  return due;
}
