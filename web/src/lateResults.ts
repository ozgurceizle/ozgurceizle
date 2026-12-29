import type {MediaItem} from './api';

/**
 * Arka uç aramayı ilk birkaç site yanıtlayınca döndürür; yavaş siteler arka planda
 * tamamlanıp önbelleğe yazılır. Aynı arama bu aralıklarla yeniden sorulur (önbellekten
 * gelir), geç gelen sonuçlar açık ekrana eklenir.
 */
const ASK_AGAIN_MS = [2000, 5000, 9500];

const key = (text: string) => text.toLocaleLowerCase('tr-TR').replace(/[^\p{L}\p{N}]+/gu, '');

/** Aranan adın ta kendisi. */
function isExact(item: MediaItem | undefined, query: string): boolean {
  const wanted = key(query);
  return !!item && !!wanted && (key(item.title) === wanted || (!!item.originalTitle && key(item.originalTitle) === wanted));
}

/**
 * Geç gelenleri ekler. Aranan içerik yeni bulunduysa öne geçer; onun dışında ekrandaki
 * sıra bozulmaz, yeniler sona eklenir (`keepOrder`: kullanıcı sonuçların içinde geziyor).
 */
export function mergeResults(shown: MediaItem[], fresh: MediaItem[], query: string, keepOrder = false): MediaItem[] {
  const known = new Set(shown.map(i => i.url));
  const added = fresh.filter(i => !known.has(i.url));
  if (!added.length) return shown;
  if (!keepOrder && isExact(fresh[0], query) && !isExact(shown[0], query)) return fresh;
  return [...shown, ...added];
}

/** Aramayı aralıklarla yeniden sorar; dönen işlev durdurur. */
export function followSearch(ask: () => Promise<MediaItem[]>, onResults: (items: MediaItem[]) => void): () => void {
  let isStopped = false;
  const timers = ASK_AGAIN_MS.map(delay => window.setTimeout(() => {
    ask().then(items => { if (!isStopped) onResults(items); }, () => undefined);
  }, delay));
  return () => {
    isStopped = true;
    timers.forEach(timer => window.clearTimeout(timer));
  };
}
