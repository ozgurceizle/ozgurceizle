// Uygulamanın kendi görünümlerini Astryx tema düzenleyicisiyle üretir ve bağlar.
//
//   node scripts/themes/build.mjs            değişen ya da yeni temaları üretir
//   node scripts/themes/build.mjs --force    hepsini baştan üretir
//
// 1. scripts/themes/themes.mjs içindeki her tema için `theme editor new` (kaynak: themes/<slug>/)
// 2. Varsayılan temayı `theme add` ile tema modülüne ekler (Astryx CLI modülü kökteki src/ altına yazar)
// 3. Modülü ve bütün temaların derlenmiş kopyalarını uygulamanın kaynağına, web/src/ altına taşır
// 4. web/src/brandLooks.ts: görünüm adları ve öteki temaları seçilince indiren yükleyiciler

import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {THEMES, STYLES, FONT, DEFAULT_THEME} from './themes.mjs';

const ROOT = path.resolve(import.meta.dirname, '../..');
const CLI = path.join(ROOT, 'node_modules/@astryxdesign/cli/clients/cli/bin/astryx.mjs');
const FORCE = process.argv.includes('--force');
const at = (...p) => path.join(ROOT, ...p);

function astryx(args) {
  const r = spawnSync(process.execPath, [CLI, ...args], {cwd: ROOT, encoding: 'utf8'});
  if (r.status !== 0) {
    console.error(r.stdout, r.stderr);
    throw new Error(`astryx ${args.join(' ')} başarısız`);
  }
  return r.stdout;
}

const styleOf = t => {
  const s = STYLES[t.style];
  if (!s) throw new Error(`${t.slug}: bilinmeyen arayüz karakteri ${t.style}`);
  return s;
};
const flagsOf = t => ({...styleOf(t).flags, ...(t.extra ?? {})});
const afterOf = t => [...(styleOf(t).after ?? []), ...(t.after ?? [])];
const desired = t => JSON.stringify({accent: t.accent, neutral: t.neutral, font: t.font ?? FONT, flags: flagsOf(t), after: afterOf(t)});
/** Derlenmiş modülün dışa aktardığı ad: mor-kanat → morKanatTheme */
const exportName = slug => slug.replace(/-([a-z0-9])/g, (_, c) => c.toUpperCase()) + 'Theme';

// CLI'nin beklediği yerleşim: uygulama kopyaları src/themes/ altında.
// Önceki çalıştırmadan web/src/themes varsa geri koy, ki değişmeyen temalar yeniden üretilmesin.
fs.rmSync(at('src'), {recursive: true, force: true});
if (fs.existsSync(at('web/src/themes'))) {
  fs.mkdirSync(at('src'), {recursive: true});
  fs.cpSync(at('web/src/themes'), at('src/themes'), {recursive: true});
}

const slugs = new Set(THEMES.map(t => t.slug));
for (const base of ['themes', 'src/themes']) {
  for (const dir of fs.existsSync(at(base)) ? fs.readdirSync(at(base)) : []) {
    if (!slugs.has(dir)) {
      fs.rmSync(at(base, dir), {recursive: true, force: true});
      console.log(`- ${base}/${dir} kaldırıldı`);
    }
  }
}

for (const t of THEMES) {
  const stamp = at('themes', t.slug, '.definition.json');
  const isSame = !FORCE && fs.existsSync(stamp) && fs.readFileSync(stamp, 'utf8') === desired(t) && fs.existsSync(at('src/themes', t.slug));
  if (isSame) {
    console.log(`= ${t.slug}`);
    continue;
  }
  fs.rmSync(at('themes', t.slug), {recursive: true, force: true});
  fs.rmSync(at('src/themes', t.slug), {recursive: true, force: true});
  const flags = Object.entries(flagsOf(t)).flatMap(([k, v]) => [`--${k}`, String(v)]);
  astryx(['experimental', 'theme', 'editor', 'new', t.slug, '--like', 'neutral',
    '--accent', t.accent, '--neutral', t.neutral, '--font', t.font ?? FONT, ...flags]);
  // Her satır: [şey, değer, ...bayraklar] (ör. '--on', 'top-nav-item', '--mode', 'dark').
  for (const line of afterOf(t)) {
    astryx(['experimental', 'theme', 'editor', 'set', t.slug, ...line]);
  }
  fs.writeFileSync(stamp, desired(t));
  console.log(`+ ${t.slug}`);
}

// Tema modülü yalnız varsayılan temayı taşır (hemen yüklenir).
fs.rmSync(at('src/astryx-themes.ts'), {force: true});
astryx(['theme', 'add', DEFAULT_THEME]);

// Uygulamanın kaynağına taşı.
fs.rmSync(at('web/src/themes'), {recursive: true, force: true});
fs.cpSync(at('src/themes'), at('web/src/themes'), {recursive: true});
fs.copyFileSync(at('src/astryx-themes.ts'), at('web/src/astryx-themes.ts'));
fs.rmSync(at('web/src/astryx-themes.js'), {force: true});
fs.rmSync(at('src'), {recursive: true, force: true});

const others = THEMES.filter(t => t.slug !== DEFAULT_THEME);
const q = JSON.stringify;
const out = `// scripts/themes/build.mjs üretir; temaları scripts/themes/themes.mjs içinde değiştir.
import type {themes} from './astryx-themes';

type AppTheme = (typeof themes)[${q(DEFAULT_THEME)}];

/** Uygulamanın kendi görünümleri; ilki varsayılan ve uygulamayla gelir. */
export const BRAND_LOOKS = ${q(THEMES.map(t => t.slug))} as const;
export type BrandLook = (typeof BRAND_LOOKS)[number];
export const DEFAULT_BRAND_LOOK = ${q(DEFAULT_THEME)} as const;

export const BRAND_LOOK_NAMES: Record<BrandLook, {tr: string; en: string}> = {
${THEMES.map(t => `  ${q(t.slug)}: {tr: ${q(`${t.tr} · ${styleOf(t).tr}`)}, en: ${q(`${t.en} · ${styleOf(t).en}`)}},`).join('\n')}
};

/** Öteki görünümler yalnızca seçildiklerinde indirilir. */
export const BRAND_LOADERS: Record<Exclude<BrandLook, typeof DEFAULT_BRAND_LOOK>, () => Promise<AppTheme>> = {
${others.map(t => `  ${q(t.slug)}: () =>
    Promise.all([
      import('./themes/${t.slug}/${t.slug}.js'),
      import('./themes/${t.slug}/${t.slug}.css'),
      import('./themes/${t.slug}/${t.slug}.fonts.css'),
    ]).then(([m]) => m.${exportName(t.slug)} as AppTheme),`).join('\n')}
};
`;
fs.writeFileSync(at('web/src/brandLooks.ts'), out);
console.log(`${THEMES.length} tema hazır: web/src/astryx-themes.ts, web/src/themes/, web/src/brandLooks.ts`);
