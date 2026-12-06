/**
 * Ebeveyn denetimi: profil başına yaş sınırı, günlük izleme süresi ve yatma
 * saati. Yaş sınırı TMDB'nin yaş işaretinden (certification) okunur; işareti
 * henüz bilinmeyen içerikte sitelerden okunan türlere bakılır. İşaretler
 * cihazda saklanır ve çocuk profili açıkken katalog arka planda taranır.
 */
import {useSyncExternalStore} from 'react';

import type {MediaItem} from './api';
import {resolveTmdbRef, tmdbKey} from './artwork';
import {historyKey} from './history';
import {backgroundTurn} from './background';
import {metaOf} from './meta';
import {activeProfile} from './profiles';
import {todaySeconds} from './stats';
import {fetchDetails} from './tmdbData';

const CERT_KEY = 'ozgurceizle.certs.v1';
const MAX_ENTRIES = 6000;
const MAX_CRAWL_PER_RUN = 400;
/** Yatma saatinden bu saate kadar izlenemez. */
const MORNING = '06:00';

/** TMDB yaş işareti → en küçük yaş; tanınmayan işaret null. */
export function certAge(cert: string | null | undefined): number | null {
  const value = (cert ?? '').trim().toUpperCase();
  if (!value) return null;
  // Harfli işaretler; sayılı olanlar ("7+", "10", "13A", "16") olduğu gibi okunur.
  const named: Record<string, number> = {
    G: 0, 'TV-G': 0, 'TV-Y': 0, U: 0, AL: 0,
    'TV-Y7': 7,
    PG: 8, 'TV-PG': 8,
    'PG-13': 13,
    'TV-14': 14,
    R: 17, 'TV-MA': 17,
    'NC-17': 18, X: 18,
  };
  if (value in named) return named[value]!;
  // Türkiye: "Genel İzleyici", "Genel İzleyici Kitlesi". Harf çevrimi "i"yi "I" yaptığı için
  // tam eşleşme aranmaz.
  if (value.startsWith('GENEL')) return 0;
  const number = parseInt(value, 10);
  return Number.isFinite(number) ? number : null;
}

/** İçerik anahtarı → en küçük yaş; −1 = TMDB'de işaret yok. */
type Store = Record<string, number>;

function load(): Store {
  try {
    const raw = window.localStorage.getItem(CERT_KEY);
    return raw ? (JSON.parse(raw) as Store) : {};
  } catch {
    return {};
  }
}

let store: Store = typeof window === 'undefined' ? {} : load();
let version = 0;
const listeners = new Set<() => void>();
let saveTimer: number | undefined;

let notifyTimer: number | undefined;

function publish() {
  // Tarama yüzlerce başlığı art arda işaretler; her birinde bütün listeyi yeniden süzmek
  // arayüzü kilitliyordu. Duyurular saniyede bire toplanır. Oynatma anındaki denetim
  // (isAgeBlocked) depoyu doğrudan okur, bu gecikmeden etkilenmez.
  if (notifyTimer === undefined) {
    notifyTimer = window.setTimeout(() => {
      notifyTimer = undefined;
      version++;
      listeners.forEach(fn => fn());
    }, 1000);
  }
  window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    try {
      const keys = Object.keys(store);
      for (const key of keys.slice(0, Math.max(0, keys.length - MAX_ENTRIES))) delete store[key];
      window.localStorage.setItem(CERT_KEY, JSON.stringify(store));
    } catch {
      /* depolama dolu ya da kapalı */
    }
  }, 1500);
}

/** Yaş işaretleri geldikçe artar; filtrelenen listeler yeniden hesaplanır. */
export function useAgeVersion(): number {
  return useSyncExternalStore(
    fn => {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    () => version,
  );
}

export function rememberCertification(item: MediaItem, cert: string | null) {
  const key = historyKey(item);
  const age = certAge(cert) ?? -1;
  if (store[key] === age) return;
  store = {...store, [key]: age};
  publish();
}

/** Seçili profilin yaş sınırı; yoksa 0. */
export function ageLimit(): number {
  return activeProfile()?.maxAge ?? 0;
}

const SCARY = ['Korku', 'Gerilim', 'Suç', 'Savaş'];
const KID_SAFE = ['Aile', 'Animasyon', 'Anime'];

/** İçerik seçili profilin yaş sınırını aşıyor mu? */
export function isAgeBlocked(item: MediaItem, limit = ageLimit()): boolean {
  if (!limit) return false;
  const age = store[historyKey(item)];
  if (age !== undefined && age >= 0) return age > limit;
  // İşaret bilinmiyor: türe bak. En küçükler için yalnızca aile / animasyon açık.
  const genres = metaOf(item)?.genres ?? [];
  if (genres.some(g => SCARY.includes(g))) return limit < 16;
  if (limit <= 7) return !genres.some(g => KID_SAFE.includes(g));
  return false;
}

let crawling = false;
/** Çocuk profilinde: işareti bilinmeyen içerikleri TMDB'den okur (bir oturumda sınırlı sayıda). */
export async function crawlCertifications(catalog: MediaItem[]) {
  if (crawling || !ageLimit() || !tmdbKey()) return;
  crawling = true;
  try {
    const todo = catalog.filter(item => store[historyKey(item)] === undefined).slice(0, MAX_CRAWL_PER_RUN);
    for (const item of todo) {
      await backgroundTurn();
      try {
        const ref = await resolveTmdbRef(item);
        rememberCertification(item, ref ? (await fetchDetails(ref)).certification : null);
      } catch {
        /* ağ hatası: bir dahaki açılışta */
      }
    }
  } finally {
    crawling = false;
  }
}

export type WatchLimit = {kind: 'ok'} | {kind: 'time'; minutes: number} | {kind: 'bedtime'; bedtime: string};

/** Günlük süre doldu mu, yatma saati geçti mi? */
export function watchLimit(now = new Date()): WatchLimit {
  const profile = activeProfile();
  if (!profile) return {kind: 'ok'};
  if (profile.bedtime) {
    const clock = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    if (clock >= profile.bedtime || clock < MORNING) return {kind: 'bedtime', bedtime: profile.bedtime};
  }
  if (profile.dailyMinutes && todaySeconds() >= profile.dailyMinutes * 60) {
    return {kind: 'time', minutes: profile.dailyMinutes};
  }
  return {kind: 'ok'};
}

export function limitMessage(limit: WatchLimit): {title: string; description: string} | null {
  if (limit.kind === 'time') {
    return {
      title: 'Bugünlük izleme süren doldu',
      description: `Bu profil için günlük sınır ${limit.minutes} dakika. Yarın devam edebilirsin.`,
    };
  }
  if (limit.kind === 'bedtime') {
    return {
      title: 'Yatma saati geldi',
      description: `Bu profilde ${limit.bedtime} ile ${MORNING} arasında izlenemiyor.`,
    };
  }
  return null;
}
