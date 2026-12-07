// scripts/themes/build.mjs üretir; temaları scripts/themes/themes.mjs içinde değiştir.
import type {themes} from './astryx-themes';

type AppTheme = (typeof themes)["ozgur"];

/** Uygulamanın kendi görünümleri; ilki varsayılan ve uygulamayla gelir. */
export const BRAND_LOOKS = ["ozgur","mor-kanat","camgobegi","sinema","gece-yarisi","komur","kagit","safir","indigo","lavanta","leylak","erik","gul","yakut","bordo","mercan","gunbatimi","bakir","kehribar","altin","kum","zeytin","neon","orman","zumrut","nane","turkuaz","okyanus","buz","retro"] as const;
export type BrandLook = (typeof BRAND_LOOKS)[number];
export const DEFAULT_BRAND_LOOK = "ozgur" as const;

export const BRAND_LOOK_NAMES: Record<BrandLook, {tr: string; en: string}> = {
  "ozgur": {tr: "Özgür (marka mavisi)", en: "Özgür (brand blue)"},
  "mor-kanat": {tr: "Mor Kanat", en: "Violet Wing"},
  "camgobegi": {tr: "Camgöbeği", en: "Cyan"},
  "sinema": {tr: "Sinema", en: "Cinema"},
  "gece-yarisi": {tr: "Gece Yarısı", en: "Midnight"},
  "komur": {tr: "Kömür", en: "Charcoal"},
  "kagit": {tr: "Kağıt", en: "Paper"},
  "safir": {tr: "Safir", en: "Sapphire"},
  "indigo": {tr: "İndigo", en: "Indigo"},
  "lavanta": {tr: "Lavanta", en: "Lavender"},
  "leylak": {tr: "Leylak", en: "Lilac"},
  "erik": {tr: "Erik", en: "Plum"},
  "gul": {tr: "Gül", en: "Rose"},
  "yakut": {tr: "Yakut", en: "Ruby"},
  "bordo": {tr: "Bordo", en: "Burgundy"},
  "mercan": {tr: "Mercan", en: "Coral"},
  "gunbatimi": {tr: "Gün Batımı", en: "Sunset"},
  "bakir": {tr: "Bakır", en: "Copper"},
  "kehribar": {tr: "Kehribar", en: "Amber"},
  "altin": {tr: "Altın", en: "Gold"},
  "kum": {tr: "Kum", en: "Sand"},
  "zeytin": {tr: "Zeytin", en: "Olive"},
  "neon": {tr: "Neon", en: "Neon"},
  "orman": {tr: "Orman", en: "Forest"},
  "zumrut": {tr: "Zümrüt", en: "Emerald"},
  "nane": {tr: "Nane", en: "Mint"},
  "turkuaz": {tr: "Turkuaz", en: "Turquoise"},
  "okyanus": {tr: "Okyanus", en: "Ocean"},
  "buz": {tr: "Buz", en: "Ice"},
  "retro": {tr: "Retro (köşeli)", en: "Retro (square)"},
};

/** Öteki görünümler yalnızca seçildiklerinde indirilir. */
export const BRAND_LOADERS: Record<Exclude<BrandLook, typeof DEFAULT_BRAND_LOOK>, () => Promise<AppTheme>> = {
  "mor-kanat": () =>
    Promise.all([
      import('./themes/mor-kanat/mor-kanat.js'),
      import('./themes/mor-kanat/mor-kanat.css'),
      import('./themes/mor-kanat/mor-kanat.fonts.css'),
    ]).then(([m]) => m.morKanatTheme as AppTheme),
  "camgobegi": () =>
    Promise.all([
      import('./themes/camgobegi/camgobegi.js'),
      import('./themes/camgobegi/camgobegi.css'),
      import('./themes/camgobegi/camgobegi.fonts.css'),
    ]).then(([m]) => m.camgobegiTheme as AppTheme),
  "sinema": () =>
    Promise.all([
      import('./themes/sinema/sinema.js'),
      import('./themes/sinema/sinema.css'),
      import('./themes/sinema/sinema.fonts.css'),
    ]).then(([m]) => m.sinemaTheme as AppTheme),
  "gece-yarisi": () =>
    Promise.all([
      import('./themes/gece-yarisi/gece-yarisi.js'),
      import('./themes/gece-yarisi/gece-yarisi.css'),
      import('./themes/gece-yarisi/gece-yarisi.fonts.css'),
    ]).then(([m]) => m.geceYarisiTheme as AppTheme),
  "komur": () =>
    Promise.all([
      import('./themes/komur/komur.js'),
      import('./themes/komur/komur.css'),
      import('./themes/komur/komur.fonts.css'),
    ]).then(([m]) => m.komurTheme as AppTheme),
  "kagit": () =>
    Promise.all([
      import('./themes/kagit/kagit.js'),
      import('./themes/kagit/kagit.css'),
      import('./themes/kagit/kagit.fonts.css'),
    ]).then(([m]) => m.kagitTheme as AppTheme),
  "safir": () =>
    Promise.all([
      import('./themes/safir/safir.js'),
      import('./themes/safir/safir.css'),
      import('./themes/safir/safir.fonts.css'),
    ]).then(([m]) => m.safirTheme as AppTheme),
  "indigo": () =>
    Promise.all([
      import('./themes/indigo/indigo.js'),
      import('./themes/indigo/indigo.css'),
      import('./themes/indigo/indigo.fonts.css'),
    ]).then(([m]) => m.indigoTheme as AppTheme),
  "lavanta": () =>
    Promise.all([
      import('./themes/lavanta/lavanta.js'),
      import('./themes/lavanta/lavanta.css'),
      import('./themes/lavanta/lavanta.fonts.css'),
    ]).then(([m]) => m.lavantaTheme as AppTheme),
  "leylak": () =>
    Promise.all([
      import('./themes/leylak/leylak.js'),
      import('./themes/leylak/leylak.css'),
      import('./themes/leylak/leylak.fonts.css'),
    ]).then(([m]) => m.leylakTheme as AppTheme),
  "erik": () =>
    Promise.all([
      import('./themes/erik/erik.js'),
      import('./themes/erik/erik.css'),
      import('./themes/erik/erik.fonts.css'),
    ]).then(([m]) => m.erikTheme as AppTheme),
  "gul": () =>
    Promise.all([
      import('./themes/gul/gul.js'),
      import('./themes/gul/gul.css'),
      import('./themes/gul/gul.fonts.css'),
    ]).then(([m]) => m.gulTheme as AppTheme),
  "yakut": () =>
    Promise.all([
      import('./themes/yakut/yakut.js'),
      import('./themes/yakut/yakut.css'),
      import('./themes/yakut/yakut.fonts.css'),
    ]).then(([m]) => m.yakutTheme as AppTheme),
  "bordo": () =>
    Promise.all([
      import('./themes/bordo/bordo.js'),
      import('./themes/bordo/bordo.css'),
      import('./themes/bordo/bordo.fonts.css'),
    ]).then(([m]) => m.bordoTheme as AppTheme),
  "mercan": () =>
    Promise.all([
      import('./themes/mercan/mercan.js'),
      import('./themes/mercan/mercan.css'),
      import('./themes/mercan/mercan.fonts.css'),
    ]).then(([m]) => m.mercanTheme as AppTheme),
  "gunbatimi": () =>
    Promise.all([
      import('./themes/gunbatimi/gunbatimi.js'),
      import('./themes/gunbatimi/gunbatimi.css'),
      import('./themes/gunbatimi/gunbatimi.fonts.css'),
    ]).then(([m]) => m.gunbatimiTheme as AppTheme),
  "bakir": () =>
    Promise.all([
      import('./themes/bakir/bakir.js'),
      import('./themes/bakir/bakir.css'),
      import('./themes/bakir/bakir.fonts.css'),
    ]).then(([m]) => m.bakirTheme as AppTheme),
  "kehribar": () =>
    Promise.all([
      import('./themes/kehribar/kehribar.js'),
      import('./themes/kehribar/kehribar.css'),
      import('./themes/kehribar/kehribar.fonts.css'),
    ]).then(([m]) => m.kehribarTheme as AppTheme),
  "altin": () =>
    Promise.all([
      import('./themes/altin/altin.js'),
      import('./themes/altin/altin.css'),
      import('./themes/altin/altin.fonts.css'),
    ]).then(([m]) => m.altinTheme as AppTheme),
  "kum": () =>
    Promise.all([
      import('./themes/kum/kum.js'),
      import('./themes/kum/kum.css'),
      import('./themes/kum/kum.fonts.css'),
    ]).then(([m]) => m.kumTheme as AppTheme),
  "zeytin": () =>
    Promise.all([
      import('./themes/zeytin/zeytin.js'),
      import('./themes/zeytin/zeytin.css'),
      import('./themes/zeytin/zeytin.fonts.css'),
    ]).then(([m]) => m.zeytinTheme as AppTheme),
  "neon": () =>
    Promise.all([
      import('./themes/neon/neon.js'),
      import('./themes/neon/neon.css'),
      import('./themes/neon/neon.fonts.css'),
    ]).then(([m]) => m.neonTheme as AppTheme),
  "orman": () =>
    Promise.all([
      import('./themes/orman/orman.js'),
      import('./themes/orman/orman.css'),
      import('./themes/orman/orman.fonts.css'),
    ]).then(([m]) => m.ormanTheme as AppTheme),
  "zumrut": () =>
    Promise.all([
      import('./themes/zumrut/zumrut.js'),
      import('./themes/zumrut/zumrut.css'),
      import('./themes/zumrut/zumrut.fonts.css'),
    ]).then(([m]) => m.zumrutTheme as AppTheme),
  "nane": () =>
    Promise.all([
      import('./themes/nane/nane.js'),
      import('./themes/nane/nane.css'),
      import('./themes/nane/nane.fonts.css'),
    ]).then(([m]) => m.naneTheme as AppTheme),
  "turkuaz": () =>
    Promise.all([
      import('./themes/turkuaz/turkuaz.js'),
      import('./themes/turkuaz/turkuaz.css'),
      import('./themes/turkuaz/turkuaz.fonts.css'),
    ]).then(([m]) => m.turkuazTheme as AppTheme),
  "okyanus": () =>
    Promise.all([
      import('./themes/okyanus/okyanus.js'),
      import('./themes/okyanus/okyanus.css'),
      import('./themes/okyanus/okyanus.fonts.css'),
    ]).then(([m]) => m.okyanusTheme as AppTheme),
  "buz": () =>
    Promise.all([
      import('./themes/buz/buz.js'),
      import('./themes/buz/buz.css'),
      import('./themes/buz/buz.fonts.css'),
    ]).then(([m]) => m.buzTheme as AppTheme),
  "retro": () =>
    Promise.all([
      import('./themes/retro/retro.js'),
      import('./themes/retro/retro.css'),
      import('./themes/retro/retro.fonts.css'),
    ]).then(([m]) => m.retroTheme as AppTheme),
};
