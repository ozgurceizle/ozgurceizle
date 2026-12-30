// scripts/themes/build.mjs üretir; temaları scripts/themes/themes.mjs içinde değiştir.
import type {themes} from './astryx-themes';

type AppTheme = (typeof themes)["ozgurce"];

/** Uygulamanın kendi görünümleri; ilki varsayılan ve uygulamayla gelir. */
export const BRAND_LOOKS = ["ozgurce","hafif","ozgur","mor-kanat","camgobegi","sinema","gece-yarisi","komur","kagit","safir","indigo","lavanta","leylak","erik","gul","yakut","bordo","mercan","gunbatimi","bakir","kehribar","altin","kum","zeytin","neon","orman","zumrut","nane","turkuaz","okyanus","buz","retro"] as const;
export type BrandLook = (typeof BRAND_LOOKS)[number];
export const DEFAULT_BRAND_LOOK = "ozgurce" as const;

export const BRAND_LOOK_NAMES: Record<BrandLook, {tr: string; en: string}> = {
  "ozgurce": {tr: "Özgürce · akış", en: "Özgürce · streaming"},
  "hafif": {tr: "Hafif · zayıf cihaz", en: "Light · low-end devices"},
  "ozgur": {tr: "Özgür · marka", en: "Özgür · brand"},
  "mor-kanat": {tr: "Mor Kanat · cam", en: "Violet Wing · glass"},
  "camgobegi": {tr: "Camgöbeği · çizgi", en: "Cyan · outline"},
  "sinema": {tr: "Sinema · sinematik", en: "Cinema · cinematic"},
  "gece-yarisi": {tr: "Gece Yarısı · cam", en: "Midnight · glass"},
  "komur": {tr: "Kömür · sıkı", en: "Charcoal · compact"},
  "kagit": {tr: "Kağıt · dergi", en: "Paper · editorial"},
  "safir": {tr: "Safir · ferah", en: "Sapphire · airy"},
  "indigo": {tr: "İndigo · çizgi", en: "Indigo · outline"},
  "lavanta": {tr: "Lavanta · yumuşak", en: "Lavender · soft"},
  "leylak": {tr: "Leylak · cam", en: "Lilac · glass"},
  "erik": {tr: "Erik · sinematik", en: "Plum · cinematic"},
  "gul": {tr: "Gül · yumuşak", en: "Rose · soft"},
  "yakut": {tr: "Yakut · sinematik", en: "Ruby · cinematic"},
  "bordo": {tr: "Bordo · dergi", en: "Burgundy · editorial"},
  "mercan": {tr: "Mercan · yumuşak", en: "Coral · soft"},
  "gunbatimi": {tr: "Gün Batımı · ferah", en: "Sunset · airy"},
  "bakir": {tr: "Bakır · dergi", en: "Copper · editorial"},
  "kehribar": {tr: "Kehribar · sıkı", en: "Amber · compact"},
  "altin": {tr: "Altın · sinematik", en: "Gold · cinematic"},
  "kum": {tr: "Kum · dergi", en: "Sand · editorial"},
  "zeytin": {tr: "Zeytin · çizgi", en: "Olive · outline"},
  "neon": {tr: "Neon · retro", en: "Neon · retro"},
  "orman": {tr: "Orman · ferah", en: "Forest · airy"},
  "zumrut": {tr: "Zümrüt · çizgi", en: "Emerald · outline"},
  "nane": {tr: "Nane · yumuşak", en: "Mint · soft"},
  "turkuaz": {tr: "Turkuaz · cam", en: "Turquoise · glass"},
  "okyanus": {tr: "Okyanus · ferah", en: "Ocean · airy"},
  "buz": {tr: "Buz · cam", en: "Ice · glass"},
  "retro": {tr: "Retro · retro", en: "Retro · retro"},
};

/** Öteki görünümler yalnızca seçildiklerinde indirilir. */
export const BRAND_LOADERS: Record<Exclude<BrandLook, typeof DEFAULT_BRAND_LOOK>, () => Promise<AppTheme>> = {
  "hafif": () =>
    Promise.all([
      import('./themes/hafif/hafif.js'),
      import('./themes/hafif/hafif.css'),
      import('./themes/hafif/hafif.fonts.css'),
    ]).then(([m]) => m.hafifTheme as AppTheme),
  "ozgur": () =>
    Promise.all([
      import('./themes/ozgur/ozgur.js'),
      import('./themes/ozgur/ozgur.css'),
      import('./themes/ozgur/ozgur.fonts.css'),
    ]).then(([m]) => m.ozgurTheme as AppTheme),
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
