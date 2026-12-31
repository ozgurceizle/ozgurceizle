/**
 * Kişisel verinin yazılması (geçmiş, listeler, takip…). Tarayıcı deposu ~5 milyon
 * karakterle sınırlı ve büyük kısmını yeniden indirilebilen önbellekler doldurur. Yer
 * kalmayınca kayıt sessizce kaybolmasın: önbellekler sırayla boşaltılıp yeniden denenir.
 */
import {scopedKey} from './profiles';

/** Silinince yalnız yeniden indirilen kayıtlar, büyükten küçüğe. */
const CACHES = [
  'ozgurceizle.meta.v2',
  'ozgurceizle:tmdb-artwork:v3',
  'ozgurceizle.avatarCache.v1',
  'ozgurceizle.certs.v1',
];

let onWrite: ((key: string) => void) | undefined;
/** Kişisel veri her yazıldığında çağrılır (eşitleme). */
export function watchWrites(listener: ((key: string) => void) | undefined) {
  onWrite = listener;
}

/** Yazabildiyse true. */
export function writeStorage(key: string, value: string): boolean {
  const written = writeRaw(scopedKey(key), value);
  onWrite?.(key);
  return written;
}

/** Profil eki verilmiş hazır anahtara yazar. */
export function writeRaw(target: string, value: string): boolean {
  for (const cache of [null, ...CACHES]) {
    try {
      if (cache) window.localStorage.removeItem(cache);
      window.localStorage.setItem(target, value);
      return true;
    } catch {
      /* gizli mod ya da kota: sıradaki önbellek boşaltılır */
    }
  }
  return false;
}

/** Önbelleği yazar; sığmıyorsa eski yarısı atılıp bir kez daha denenir. Kayıtlar eskiden yeniye sıralı olmalı. */
export function writeCacheMap<T>(key: string, entries: Record<string, T>) {
  try {
    window.localStorage.setItem(key, JSON.stringify(entries));
  } catch {
    try {
      const all = Object.entries(entries);
      window.localStorage.setItem(key, JSON.stringify(Object.fromEntries(all.slice(Math.ceil(all.length / 2)))));
    } catch {
      /* depolama kapalı: önbellek yalnız bu oturumda kalır */
    }
  }
}

/** Bozuk kayıt (dizi, null, düz metin) açılışı çökertmesin: nesne değilse boş döner. */
export function parseMap<T>(raw: string | null): Record<string, T> {
  try {
    const value: unknown = raw ? JSON.parse(raw) : null;
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== null && entry !== undefined)) as Record<string, T>;
  } catch {
    return {};
  }
}
