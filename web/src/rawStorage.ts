/**
 * Kaybolmaması gereken kaydın yazılması. Tarayıcı deposu ~5 milyon karakterle sınırlı ve büyük kısmını
 * yeniden indirilebilen önbellekler doldurur: yer kalmayınca onlar sırayla boşaltılıp yeniden denenir.
 * Profiller ve silme kuyruğu da kullandığı için bu dosya hiçbir modüle bağlı değildir.
 */

/** Silinince yalnız yeniden indirilen kayıtlar, büyükten küçüğe. */
const CACHES = [
  'ozgurceizle.meta.v2',
  'ozgurceizle:tmdb-artwork:v3',
  'ozgurceizle.avatarCache.v1',
  'ozgurceizle.certs.v1',
];

/** Hazır anahtara yazar; yazabildiyse true. */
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
