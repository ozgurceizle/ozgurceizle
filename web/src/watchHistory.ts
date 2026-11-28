import type {EpisodeItem} from './api';

const STORAGE_KEY = 'ozgurceizle:watch-history';
const MAX_ENTRIES = 500;
const MIN_SAVE_SECONDS = 5;
const MIN_RESUME_SECONDS = 10;
const MIN_REMAINING_SECONDS = 15;

export interface WatchEntry {
  time: number;
  duration: number;
  watched: boolean;
  updatedAt: number;
}

type HistoryMap = Record<string, WatchEntry>;

function readHistory(): HistoryMap {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as HistoryMap) : {};
  } catch {
    return {};
  }
}

function writeHistory(map: HistoryMap): void {
  try {
    const entries = Object.entries(map);
    if (entries.length > MAX_ENTRIES) {
      entries.sort((a, b) => b[1].updatedAt - a[1].updatedAt);
      map = Object.fromEntries(entries.slice(0, MAX_ENTRIES));
    }
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
  } catch {
    /* localStorage unavailable or full */
  }
}

function isFinished(time: number, duration: number): boolean {
  if (duration <= 0) return false;
  return time / duration >= 0.9 || (duration >= 300 && duration - time <= 60);
}

export function getWatchEntry(url: string): WatchEntry | null {
  if (!url) return null;
  const entry = readHistory()[url];
  return entry && typeof entry.time === 'number' ? entry : null;
}

/** Returns the saved position in seconds if the item is mid-way through, else 0. */
export function getResumeTime(url: string): number {
  const entry = getWatchEntry(url);
  if (!entry || entry.watched || entry.time < MIN_RESUME_SECONDS) return 0;
  if (entry.duration > 0 && entry.duration - entry.time <= MIN_REMAINING_SECONDS) return 0;
  return Math.floor(entry.time);
}

export function saveWatchProgress(url: string, time: number, duration: number): void {
  if (!url || !Number.isFinite(time) || time < 0) return;
  const map = readHistory();
  const prev = map[url];
  if (!prev && time < MIN_SAVE_SECONDS) return;
  const safeDuration = Number.isFinite(duration) && duration > 0 ? duration : prev?.duration ?? 0;
  const watched = prev?.watched || isFinished(time, safeDuration);
  map[url] = {
    time: Math.floor(time),
    duration: Math.floor(safeDuration),
    watched,
    updatedAt: Date.now(),
  };
  writeHistory(map);
}

export function markWatched(url: string, duration = 0): void {
  if (!url) return;
  const map = readHistory();
  const prev = map[url];
  const safeDuration = Number.isFinite(duration) && duration > 0 ? duration : prev?.duration ?? 0;
  map[url] = {
    time: Math.floor(safeDuration || prev?.time || 0),
    duration: Math.floor(safeDuration),
    watched: true,
    updatedAt: Date.now(),
  };
  writeHistory(map);
}

/** Finds the most recently watched or started episode in a sorted episode list. */
export function findLastEpisode(episodes: EpisodeItem[]): {episode: EpisodeItem; entry: WatchEntry} | null {
  if (episodes.length === 0) return null;
  const map = readHistory();
  let best: {episode: EpisodeItem; entry: WatchEntry} | null = null;
  for (const episode of episodes) {
    const entry = map[episode.url];
    if (!entry) continue;
    if (!best || entry.updatedAt > best.entry.updatedAt) {
      best = {episode, entry};
    }
  }
  return best;
}
