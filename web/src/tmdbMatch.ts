import type {MediaItem} from './api';
import type {TmdbType} from './artwork';

/** TMDB'deki bir yapım (benzer içerik ya da filmografi satırı). */
export interface TmdbTitle {
  id: number;
  type: TmdbType;
  title: string;
  originalTitle: string;
  year: string | null;
  backdropPath: string | null;
  posterPath: string | null;
  rating?: number;
}

// Aynı adlar raf, tür ve geçmiş hesaplarında binlerce kez sorulur; zayıf TV'de bu iş takılma yaratıyordu.
const normalized = new Map<string, string>();

export function normalize(text: string): string {
  let result = normalized.get(text);
  if (result === undefined) {
    if (normalized.size > 20_000) normalized.clear();
    result = compute(text);
    normalized.set(text, result);
  }
  return result;
}

function compute(text: string): string {
  return text
    .toLocaleLowerCase('tr-TR')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/ı/g, 'i')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

// Katalog öğelerinin normalleştirilmiş adları: kişi/benzerler sayfaları yüzlerce yapımı
// binlerce öğelik katalogda arar; her aramada tüm adları yeniden normalleştirmek pahalı.
const normalizedNames = new WeakMap<MediaItem, {title: string; original: string | null}>();

export function itemNames(item: MediaItem): {title: string; original: string | null} {
  let names = normalizedNames.get(item);
  if (!names) {
    names = {title: normalize(item.title), original: item.originalTitle ? normalize(item.originalTitle) : null};
    normalizedNames.set(item, names);
  }
  return names;
}

/**
 * Bir yapımın sitelerde yazılabileceği adlar: Türkçe, özgün ya da ikisi yan yana
 * ("Iron Man 2 – Demir Adam 2"). Latin harfi olmayan adlar boş metne iner, sayılmaz.
 */
export function namesOf(title: string, original: string | null | undefined): string[] {
  const own = normalize(title);
  const other = normalize(original ?? '');
  if (!own || !other || own === other) return [own || other].filter(Boolean);
  return [own, other, `${own} ${other}`, `${other} ${own}`];
}

/**
 * TMDB yapımını uygulamanın kataloğunda bulur: tür aynı, adlardan biri
 * birebir ve yıl ±1. Yılı bilinmeyen kayıt ancak yılı tutan yoksa ve aynı
 * adla başka yılda bir yapım da yoksa kabul edilir ("Dune" 1984 mü 2021 mi?).
 */
export function matchCatalog(catalog: MediaItem[], title: TmdbTitle): MediaItem | null {
  const names = new Set(namesOf(title.title, title.originalTitle));
  const year = parseInt(title.year ?? '', 10) || 0;
  const type = title.type === 'tv' ? 'series' : 'movie';
  const named = catalog.filter(item => {
    if (item.mediaType !== type) return false;
    const own = itemNames(item);
    return names.has(own.title) || Boolean(own.original && names.has(own.original));
  });
  if (!year) return named[0] ?? null;
  const yearOf = (item: MediaItem) => parseInt(item.year ?? '', 10) || 0;
  const sameYear =
    named.find(item => yearOf(item) === year) ??
    named.find(item => yearOf(item) && Math.abs(yearOf(item) - year) <= 1);
  if (sameYear) return sameYear;
  return named.some(yearOf) ? null : (named[0] ?? null);
}
