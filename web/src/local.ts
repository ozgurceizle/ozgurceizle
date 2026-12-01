/**
 * Yerli (Türk) yapım mı. İki kaynak: sitenin kendi sayfası (meta.ts: "Yerli"
 * kategorisi ya da "Ülke: Türkiye") ve TMDB'deki orijinal dil. İkisi de
 * bilmiyorsa yabancı sayılır.
 */
import type {MediaItem} from './api';
import {tmdbIsTurkish} from './artwork';
import {metaOf} from './meta';

export function isLocal(item: MediaItem): boolean {
  return Boolean(metaOf(item)?.local) || tmdbIsTurkish(item) === true;
}
