/**
 * TMDB yaş işaretinden yaş sınırı denetimi. Mağaza içe aktarmaz: profil
 * seçilmeden önce (avatar seçici) de kullanılır.
 */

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

/** TMDB tür kimlikleri: korku, gerilim, suç, savaş (film ve dizi). */
const SCARY_GENRES = [27, 53, 80, 10752, 10768];
/** Aile, animasyon, çocuk. */
export const FAMILY_GENRES = [10751, 16, 10762];

/**
 * parental.ts'teki `isAgeBlocked` kuralının TMDB kayıtlarına uygulanan, biraz daha
 * sıkı hâli: işareti bilinmeyen yapım 16 yaş altında yalnızca aile / animasyonsa geçer.
 */
export function isTmdbAgeBlocked(cert: string | null, genreIds: number[], limit: number): boolean {
  if (!limit) return false;
  const age = certAge(cert);
  if (age !== null) return age > limit;
  if (limit >= 16) return false;
  return genreIds.some(id => SCARY_GENRES.includes(id)) || !genreIds.some(id => FAMILY_GENRES.includes(id));
}
