/**
 * Rastgele mod filtreleri: tür, yerli/yabancı, yıl, Türkçe dublaj ve
 * "yalnızca izlemediklerim". Son seçim hatırlanır; oynatıcıdaki
 * "Başka bir tane" de aynı filtrelerle seçer. Profil başına.
 */
import type {MediaItem} from './api';
import {isWatched} from './history';
import {isLocal} from './local';
import {metaOf} from './meta';
import {scopedKey} from './profiles';
import {yearOf} from './robot';

export interface RandomFilters {
  /** Tür adı ya da "all". */
  genre: string;
  origin: 'all' | 'local' | 'foreign';
  /** "all", "2020", "2010", "2000" (o yıldan beri) ya da "old" (2000 öncesi). */
  years: string;
  /** Türkçe dublajlı kaynağı olanlar (kaynaklar çözülünce denetlenir). */
  dubOnly: boolean;
  unwatchedOnly: boolean;
}

export const DEFAULT_RANDOM_FILTERS: RandomFilters = {
  genre: 'all',
  origin: 'all',
  years: 'all',
  dubOnly: false,
  unwatchedOnly: true,
};

const KEY = 'ozgurceizle.randomFilters.v1';

export function getRandomFilters(): RandomFilters {
  try {
    const raw = window.localStorage.getItem(scopedKey(KEY));
    return raw ? {...DEFAULT_RANDOM_FILTERS, ...(JSON.parse(raw) as Partial<RandomFilters>)} : DEFAULT_RANDOM_FILTERS;
  } catch {
    return DEFAULT_RANDOM_FILTERS;
  }
}

export function setRandomFilters(filters: RandomFilters) {
  try {
    window.localStorage.setItem(scopedKey(KEY), JSON.stringify(filters));
  } catch {
    /* kota */
  }
}

export function hasRandomFilters(f: RandomFilters): boolean {
  return f.genre !== 'all' || f.origin !== 'all' || f.years !== 'all' || f.dubOnly || !f.unwatchedOnly;
}

/** Katalogdaki filmlerden filtreye uyanlar (dublaj denetimi hariç; o kaynak çözülünce). */
export function randomPool(catalog: MediaItem[], f: RandomFilters, excludeUrl?: string): MediaItem[] {
  return catalog.filter(item => {
    if (item.mediaType !== 'movie' || item.url === excludeUrl) return false;
    if (f.unwatchedOnly && isWatched(item)) return false;
    if (f.genre !== 'all' && !metaOf(item)?.genres.includes(f.genre)) return false;
    if (f.origin !== 'all' && isLocal(item) !== (f.origin === 'local')) return false;
    if (f.years !== 'all') {
      const year = yearOf(item);
      if (f.years === 'old' ? !(year > 0 && year < 2000) : year < Number(f.years)) return false;
    }
    return true;
  });
}
