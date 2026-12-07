/**
 * Görünümler (Astryx temaları). Varsayılan görünüm "Özgür" uygulamayla birlikte
 * gelir; ötekiler yalnızca seçildiklerinde indirilir, açılışı ağırlaştırmazlar.
 * Uygulamanın kendi görünümleri scripts/themes/ ile üretilir (brandLooks.ts),
 * Astryx'in hazır temaları paketlerinden gelir.
 */
import {themes} from './astryx-themes';
import {BRAND_LOADERS, DEFAULT_BRAND_LOOK} from './brandLooks';

import type {Look} from './settings';

export type AppTheme = (typeof themes)[typeof DEFAULT_BRAND_LOOK];

export const DEFAULT_THEME: AppTheme = themes[DEFAULT_BRAND_LOOK];

const LOADERS: Record<Exclude<Look, typeof DEFAULT_BRAND_LOOK>, () => Promise<AppTheme>> = {
  ...BRAND_LOADERS,
  neutral: () =>
    Promise.all([
      import('@astryxdesign/theme-neutral/built'),
      import('@astryxdesign/theme-neutral/theme.css'),
      import('@astryxdesign/theme-neutral/fonts.css'),
    ]).then(([m]) => m.neutralTheme as AppTheme),
  butter: () =>
    Promise.all([
      import('@astryxdesign/theme-butter/built'),
      import('@astryxdesign/theme-butter/theme.css'),
      import('@astryxdesign/theme-butter/fonts.css'),
    ]).then(([m]) => m.butterTheme as AppTheme),
  stone: () =>
    Promise.all([
      import('@astryxdesign/theme-stone/built'),
      import('@astryxdesign/theme-stone/theme.css'),
      import('@astryxdesign/theme-stone/fonts.css'),
    ]).then(([m]) => m.stoneTheme as AppTheme),
  gothic: () =>
    Promise.all([
      import('@astryxdesign/theme-gothic/built'),
      import('@astryxdesign/theme-gothic/theme.css'),
      import('@astryxdesign/theme-gothic/fonts.css'),
    ]).then(([m]) => m.gothicTheme as AppTheme),
  y2k: () =>
    Promise.all([
      import('@astryxdesign/theme-y2k/built'),
      import('@astryxdesign/theme-y2k/theme.css'),
      import('@astryxdesign/theme-y2k/fonts.css'),
    ]).then(([m]) => m.y2kTheme as AppTheme),
  matcha: () =>
    Promise.all([
      import('@astryxdesign/theme-matcha/built'),
      import('@astryxdesign/theme-matcha/theme.css'),
      import('@astryxdesign/theme-matcha/fonts.css'),
    ]).then(([m]) => m.matchaTheme as AppTheme),
};

const loaded = new Map<Look, AppTheme>([[DEFAULT_BRAND_LOOK, DEFAULT_THEME]]);

/** Daha önce indirilmiş görünüm; indirilmemişse `undefined`. */
export function loadedLook(look: Look): AppTheme | undefined {
  return loaded.get(look);
}

/** Görünümü indirir. İndirilemezse (çevrimdışı, bozuk paket) varsayılan temayı verir. */
export async function loadLook(look: Look): Promise<AppTheme> {
  const ready = loaded.get(look);
  if (ready) return ready;
  if (look === DEFAULT_BRAND_LOOK) return DEFAULT_THEME;
  try {
    const theme = await LOADERS[look]();
    loaded.set(look, theme);
    return theme;
  } catch {
    return DEFAULT_THEME;
  }
}
