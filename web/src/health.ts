/**
 * Kaynak sağlık puanı: her sitenin son 7 gündeki açılma sonuçları tutulur.
 * Sık açılmayan sitelerin kaynakları listenin sonuna iner. Cihaz başına.
 */
import type {StreamResult} from './api';

const KEY = 'ozgurceizle.sourceHealth.v1';
const WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_EVENTS = 40;

type Events = Record<string, {at: number; ok: boolean}[]>;

function load(): Events {
  try {
    const raw = window.localStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as Events) : {};
  } catch {
    return {};
  }
}

/** "[HDFilm VIP] Türkçe Dublaj" → "HDFilm VIP"; etiketsizse tüm etiket. */
export function siteOf(label: string): string {
  const m = /^\[([^\]]+)\]/.exec(label);
  return (m ? m[1] : label).trim();
}

export function recordSourceResult(label: string, ok: boolean) {
  const site = siteOf(label);
  if (!site) return;
  const events = load();
  const now = Date.now();
  const list = (events[site] ?? []).filter(e => now - e.at < WINDOW_MS);
  list.push({at: now, ok});
  events[site] = list.slice(-MAX_EVENTS);
  try {
    window.localStorage.setItem(KEY, JSON.stringify(events));
  } catch {
    /* kota */
  }
}

/** 0–1 başarı oranı ve deneme sayısı (son 7 gün). */
export function siteHealth(site: string): {rate: number; tries: number} {
  const now = Date.now();
  const list = (load()[site] ?? []).filter(e => now - e.at < WINDOW_MS);
  if (list.length === 0) return {rate: 1, tries: 0};
  return {rate: list.filter(e => e.ok).length / list.length, tries: list.length};
}

/** Son haftada çoğunlukla açılmayan sitelerin kaynakları sona; diğer sıra korunur. */
export function sortByHealth(stream: StreamResult | null): StreamResult | null {
  if (!stream || stream.sources.length < 2) return stream;
  const weak = (label: string) => {
    const h = siteHealth(siteOf(label));
    return h.tries >= 3 && h.rate < 0.34;
  };
  const good = stream.sources.filter(s => !weak(s.label));
  if (good.length === 0 || good.length === stream.sources.length) return stream;
  return {...stream, sources: [...good, ...stream.sources.filter(s => weak(s.label))]};
}
