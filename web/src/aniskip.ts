/**
 * Anime için topluluğun işaretlediği jenerik zamanları (AniSkip).
 *
 * Dizinin MyAnimeList kimliği AniList'ten bulunur (anahtarsız), bölümün açılış
 * (op) ve kapanış (ed) jeneriği AniSkip'ten gelir. Gönderilen tek şey dizinin
 * adı, sezonu, bölüm numarası ve süresidir. AniSkip süreyi bölümün gerçek
 * süresiyle karşılaştırır; tutmayan (başka sürüm, yanlış sezon) zamanlar dönmez.
 */
import type {MediaItem} from './api';
import type {IntroMark} from './intro';
import {metaOf} from './meta';

const ANILIST = 'https://graphql.anilist.co';
const ANISKIP = 'https://api.aniskip.com/v2/skip-times';
const MAL_KEY = 'ozgurceizle.malIds.v1';
const ANIME_PROVIDERS = new Set(['tranimeizle', 'anizm', 'animeizle', 'turkceanime']);
const TIMEOUT_MS = 8000;

export interface AnimeSkip {
  intro: IntroMark | null;
  /** Kapanış jeneriğinin başı (sn). */
  creditsAt: number | null;
}

/** Anime sitesinden ya da üst bilgisinde "Anime" türü olan dizi. */
export function isAnimeSeries(item: MediaItem): boolean {
  if (ANIME_PROVIDERS.has(item.providerId)) return true;
  if (item.alternateMatches.some(m => ANIME_PROVIDERS.has(m.providerId))) return true;
  return (metaOf(item)?.genres ?? []).some(g => /^anime$/i.test(g));
}

/** "Frieren (2023)" → "Frieren"; sezon ekleri ve parantezler atılır. */
export function searchTitle(title: string): string {
  return title
    .replace(/\(.*?\)|\[.*?\]/g, ' ')
    .replace(/\b\d+\.?\s*sezon\b/gi, ' ')
    .replace(/\bseason\s*\d+\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function loadIds(): Record<string, number | null> {
  try {
    return JSON.parse(window.localStorage.getItem(MAL_KEY) || '{}') as Record<string, number | null>;
  } catch {
    return {};
  }
}

function saveId(key: string, id: number | null) {
  const ids = loadIds();
  ids[key] = id;
  const entries = Object.entries(ids).slice(-300);
  try {
    window.localStorage.setItem(MAL_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    /* kota */
  }
}

async function fetchJson(url: string, init: RequestInit, signal: AbortSignal): Promise<unknown> {
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  const res = await fetch(url, {...init, signal: AbortSignal.any([signal, timeout])});
  if (!res.ok) throw new Error(String(res.status));
  return res.json();
}

/** MyAnimeList kimliği; bulunamazsa null (sonuç cihazda saklanır). */
async function malId(title: string, season: number, signal: AbortSignal): Promise<number | null> {
  const base = searchTitle(title);
  if (!base) return null;
  const search = season > 1 ? `${base} season ${season}` : base;
  const key = search.toLowerCase();
  const known = loadIds();
  if (key in known) return known[key];
  const body = JSON.stringify({
    query: 'query($s:String){Media(search:$s,type:ANIME){idMal}}',
    variables: {s: search},
  });
  try {
    const data = (await fetchJson(
      ANILIST,
      {method: 'POST', headers: {'Content-Type': 'application/json', Accept: 'application/json'}, body},
      signal,
    )) as {data?: {Media?: {idMal?: number | null} | null}};
    const id = data.data?.Media?.idMal ?? null;
    saveId(key, id);
    return id;
  } catch (e) {
    // "Bulunamadı" (404) saklanır; ağ hatası saklanmaz, sonra yeniden denenir.
    if (e instanceof Error && e.message === '404') saveId(key, null);
    return null;
  }
}

interface SkipResult {
  skipType: string;
  interval: {startTime: number; endTime: number};
}

export function pickSkips(results: SkipResult[], duration: number): AnimeSkip {
  const op = results.find(r => r.skipType === 'op');
  const ed = results.find(r => r.skipType === 'ed');
  const intro =
    op && op.interval.endTime - op.interval.startTime >= 5 && op.interval.endTime < duration
      ? {start: Math.max(0, op.interval.startTime), end: op.interval.endTime}
      : null;
  const creditsAt = ed && ed.interval.startTime > duration / 2 && ed.interval.startTime < duration ? ed.interval.startTime : null;
  return {intro, creditsAt};
}

/** Bölümün jenerik zamanları; bilinmiyorsa null. */
export async function animeSkipTimes(
  title: string,
  season: number,
  episode: number,
  duration: number,
  signal: AbortSignal,
): Promise<AnimeSkip | null> {
  if (episode < 1 || duration < 120) return null;
  const id = await malId(title, Math.max(1, season), signal);
  if (!id) return null;
  const url = `${ANISKIP}/${id}/${episode}?types[]=op&types[]=ed&episodeLength=${Math.round(duration)}`;
  try {
    const data = (await fetchJson(url, {headers: {Accept: 'application/json'}}, signal)) as {
      found?: boolean;
      results?: SkipResult[];
    };
    if (!data.found || !data.results?.length) return null;
    const skips = pickSkips(data.results, duration);
    return skips.intro || skips.creditsAt ? skips : null;
  } catch {
    return null;
  }
}
