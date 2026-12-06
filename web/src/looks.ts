/**
 * Görünümler (Astryx temaları). Varsayılan tema uygulamayla birlikte gelir;
 * ötekiler yalnızca seçildiklerinde indirilir, açılışı ağırlaştırmazlar.
 */
import {themes} from './astryx-themes';

import type {Look} from './settings';

export type AppTheme = (typeof themes)['neutral'];

export const DEFAULT_THEME: AppTheme = themes.neutral;

const LOADERS: Record<Exclude<Look, 'neutral'>, () => Promise<AppTheme>> = {
  butter: () =>
    Promise.all([
      import('@astryxdesign/theme-butter/built'),
      import('@astryxdesign/theme-butter/theme.css'),
      import('@astryxdesign/theme-butter/fonts.css'),
    ]).then(([m]) => m.butterTheme),
  stone: () =>
    Promise.all([
      import('@astryxdesign/theme-stone/built'),
      import('@astryxdesign/theme-stone/theme.css'),
      import('@astryxdesign/theme-stone/fonts.css'),
    ]).then(([m]) => m.stoneTheme),
  gothic: () =>
    Promise.all([
      import('@astryxdesign/theme-gothic/built'),
      import('@astryxdesign/theme-gothic/theme.css'),
      import('@astryxdesign/theme-gothic/fonts.css'),
    ]).then(([m]) => m.gothicTheme),
  y2k: () =>
    Promise.all([
      import('@astryxdesign/theme-y2k/built'),
      import('@astryxdesign/theme-y2k/theme.css'),
      import('@astryxdesign/theme-y2k/fonts.css'),
    ]).then(([m]) => m.y2kTheme),
  matcha: () =>
    Promise.all([
      import('@astryxdesign/theme-matcha/built'),
      import('@astryxdesign/theme-matcha/theme.css'),
      import('@astryxdesign/theme-matcha/fonts.css'),
    ]).then(([m]) => m.matchaTheme),
};

const loaded = new Map<Look, AppTheme>([['neutral', DEFAULT_THEME]]);

/** Daha önce indirilmiş görünüm; indirilmemişse `undefined`. */
export function loadedLook(look: Look): AppTheme | undefined {
  return loaded.get(look);
}

/** Görünümü indirir. İndirilemezse (çevrimdışı, bozuk paket) varsayılan temayı verir. */
export async function loadLook(look: Look): Promise<AppTheme> {
  const ready = loaded.get(look);
  if (ready) return ready;
  if (look === 'neutral') return DEFAULT_THEME;
  try {
    const theme = await LOADERS[look]();
    loaded.set(look, theme);
    return theme;
  } catch {
    return DEFAULT_THEME;
  }
}
