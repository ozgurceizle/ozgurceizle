import {scopedKey} from '../profiles';

const KEY = 'ozgurceizle.scenes.v1';
const ITEM_LIMIT = 150;
export const SCENE_LIMIT = 12;
type Entry = {id: string; times: number[]};

function validTime(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function ordered(times: number[]) {
  return [...new Set(times)].sort((a, b) => a - b);
}

function read(key: string): Entry[] {
  const stored = localStorage.getItem(key);
  if (!stored) return [];
  let raw: unknown;
  try { raw = JSON.parse(stored); } catch { return []; }
  if (!Array.isArray(raw)) return [];
  const rows: Entry[] = [];
  const seen = new Set<string>();
  for (const row of raw) {
    if (typeof row?.id !== 'string' || !row.id.trim() || seen.has(row.id) || !Array.isArray(row.times)) continue;
    const times = ordered(row.times.filter(validTime)).slice(0, SCENE_LIMIT);
    if (!times.length) continue;
    seen.add(row.id);
    rows.push({id: row.id, times});
    if (rows.length === ITEM_LIMIT) break;
  }
  return rows;
}

export function savedScenes(id: string): number[] {
  try { return read(scopedKey(KEY)).find(row => row.id === id)?.times ?? []; }
  catch { return []; }
}

export function saveScenes(id: string, times: number[]) {
  if (!id.trim() || !times.every(validTime)) return false;
  const sorted = ordered(times);
  if (sorted.length > SCENE_LIMIT) return false;
  try {
    const key = scopedKey(KEY);
    // A failed read must not turn an update into an overwrite of the whole profile.
    const rows = read(key).filter(row => row.id !== id);
    if (sorted.length) rows.unshift({id, times: sorted});
    localStorage.setItem(key, JSON.stringify(rows.slice(0, ITEM_LIMIT)));
    return true;
  } catch { return false; }
}
