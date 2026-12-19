/**
 * "Girişi atla": dizi başına jenerik başlangıcı ve bitişi (saniye). Kullanıcı
 * bir bölümde işaretler, aynı dizinin diğer bölümlerinde düğme çıkar.
 */
import {scopedKey} from './profiles';

const KEY = 'ozgurceizle.intros.v1';

export interface IntroMark {
  start: number;
  end: number;
}

function load(): Record<string, Partial<IntroMark>> {
  try {
    const raw = window.localStorage.getItem(scopedKey(KEY));
    const v: unknown = raw ? JSON.parse(raw) : null;
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, Partial<IntroMark>>) : {};
  } catch {
    return {};
  }
}

function save(map: Record<string, Partial<IntroMark>>) {
  try {
    window.localStorage.setItem(scopedKey(KEY), JSON.stringify(map));
  } catch {
    /* kota */
  }
}

/** Tamamlanmış (başı ve sonu belli, en az 5 sn) işaret; yoksa null. */
export function introFor(seriesUrl: string): IntroMark | null {
  const m = load()[seriesUrl];
  if (m?.start === undefined || m.end === undefined || m.end - m.start < 5) return null;
  return {start: m.start, end: m.end};
}

export function markIntro(seriesUrl: string, part: 'start' | 'end', seconds: number) {
  const map = load();
  map[seriesUrl] = {...map[seriesUrl], [part]: Math.max(0, Math.round(seconds))};
  save(map);
}

export function clearIntro(seriesUrl: string) {
  const map = load();
  delete map[seriesUrl];
  save(map);
}
