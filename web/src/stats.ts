/**
 * İzleme istatistikleri: oynatıcıda gerçekten oynayan süre (ileri sarma
 * sayılmaz) gün gün ve başlık başlık cihazda tutulur. Tür bilgisi henüz
 * olmadığından film / dizi / canlı TV ayrımı ve en çok izlenenler gösterilir.
 */
import {useSyncExternalStore} from 'react';

import {readStorage} from './player/playerUtils';
import {writeStorage} from './storage';

const STORAGE_KEY = 'ozgurceizle.stats.v1';
const FLUSH_MS = 10_000;
const MAX_DAYS = 400;
const MAX_TITLES = 200;

export type WatchKind = 'movie' | 'series' | 'live';

interface DayTotals {
  movie: number;
  series: number;
  live: number;
}

export interface StatsStore {
  /** "2026-11-29" → seconds by kind. */
  days: Record<string, DayTotals>;
  /** Title → seconds and kind. */
  titles: Record<string, {seconds: number; kind: WatchKind; lastAt: number}>;
}

let store: StatsStore = readStorage<StatsStore>(
  STORAGE_KEY,
  raw => {
    const v = JSON.parse(raw) as Partial<StatsStore> | null;
    return v && typeof v === 'object' ? {days: v.days ?? {}, titles: v.titles ?? {}} : undefined;
  },
  {days: {}, titles: {}},
);
const listeners = new Set<() => void>();

function dayKey(d = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/* Small amounts arrive several times a second; they are buffered and written every few seconds. */
let pending: {kind: WatchKind; title: string; seconds: number}[] = [];
let flushTimer: number | null = null;

function flush() {
  flushTimer = null;
  if (pending.length === 0) return;
  const days = {...store.days};
  const titles = {...store.titles};
  const today = dayKey();
  for (const p of pending) {
    const day = {...(days[today] ?? {movie: 0, series: 0, live: 0})};
    day[p.kind] += p.seconds;
    days[today] = day;
    const prev = titles[p.title];
    titles[p.title] = {seconds: (prev?.seconds ?? 0) + p.seconds, kind: p.kind, lastAt: Date.now()};
  }
  pending = [];
  const dayKeys = Object.keys(days).sort();
  dayKeys.slice(0, Math.max(0, dayKeys.length - MAX_DAYS)).forEach(k => delete days[k]);
  const titleKeys = Object.keys(titles);
  if (titleKeys.length > MAX_TITLES) {
    titleKeys
      .sort((a, b) => titles[a].seconds - titles[b].seconds)
      .slice(0, titleKeys.length - MAX_TITLES)
      .forEach(k => delete titles[k]);
  }
  store = {days, titles};
  writeStorage(STORAGE_KEY, JSON.stringify(store));
  listeners.forEach(fn => fn());
}

if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', flush);
  document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && flush());
}

/** Adds actually-played seconds (call with small deltas; jumps are the caller's to skip). */
export function addWatchTime(seconds: number, kind: WatchKind, title: string) {
  if (!(seconds > 0) || seconds > 30 || !title) return;
  pending.push({kind, title, seconds});
  flushTimer ??= window.setTimeout(flush, FLUSH_MS);
}

export function useStats(): StatsStore {
  return useSyncExternalStore(
    fn => {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    () => store,
  );
}

export interface StatsSummary {
  today: number;
  week: number;
  month: number;
  total: number;
  byKind: DayTotals;
  /** Last 14 days, oldest first. */
  recent: {day: string; seconds: number}[];
  top: {title: string; seconds: number; kind: WatchKind}[];
}

export function summarize(s: StatsStore, now = new Date()): StatsSummary {
  const sum = (d: DayTotals) => d.movie + d.series + d.live;
  const today = dayKey(now);
  const weekAgo = dayKey(new Date(now.getTime() - 6 * 86_400_000));
  const monthPrefix = today.slice(0, 7);
  let week = 0;
  let month = 0;
  let total = 0;
  const byKind: DayTotals = {movie: 0, series: 0, live: 0};
  for (const [day, totals] of Object.entries(s.days)) {
    const seconds = sum(totals);
    total += seconds;
    if (day >= weekAgo) week += seconds;
    if (day.startsWith(monthPrefix)) month += seconds;
    byKind.movie += totals.movie;
    byKind.series += totals.series;
    byKind.live += totals.live;
  }
  const recent = Array.from({length: 14}, (_, i) => {
    const day = dayKey(new Date(now.getTime() - (13 - i) * 86_400_000));
    return {day, seconds: s.days[day] ? sum(s.days[day]) : 0};
  });
  const top = Object.entries(s.titles)
    .map(([title, v]) => ({title, seconds: v.seconds, kind: v.kind}))
    .sort((a, b) => b.seconds - a.seconds)
    .slice(0, 5);
  return {today: s.days[today] ? sum(s.days[today]) : 0, week, month, total, byKind, recent, top};
}

/** 5400 → "1 sa 30 dk", 900 → "15 dk". */
export function durationLabel(seconds: number): string {
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} dk`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m ? `${h} sa ${m} dk` : `${h} sa`;
}

/** Bugün izlenen toplam süre (saniye); henüz yazılmamış son birkaç saniye dahil. */
export function todaySeconds(): number {
  const day = store.days[dayKey()];
  const saved = day ? day.movie + day.series + day.live : 0;
  return saved + pending.reduce((sum, p) => sum + p.seconds, 0);
}
