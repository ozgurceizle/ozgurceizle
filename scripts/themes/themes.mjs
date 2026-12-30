// Uygulamanın kendi görünümleri (Ayarlar → Görünüm). Yeni tema eklemek ya da
// birini değiştirmek için buraya yaz ve `node scripts/themes/build.mjs` çalıştır.
//
// accent: vurgu rengi (düğmeler, seçili öğe), neutral: yüzeylerin ve yazının grisi.
// Her tema açık ve koyu modu birlikte taşır; hangisinin çizileceğini Ayarlar → Tema seçer.
// style: arayüz karakteri (STYLES). extra: karakterin üstüne yazılan ek ayarlar
// (vibrancy…: `npx astryx experimental theme editor new --help`). after: temaya özel `editor set`
// satırları, [şey, değer, ...bayraklar].

export const FONT = 'Host Grotesk Variable';
/** Uygulamayla birlikte gelen (hemen yüklenen) görünüm; ötekiler seçilince indirilir. */
export const DEFAULT_THEME = 'ozgurce';

/**
 * Arayüz karakterleri: renk dışında panellerin, düğmelerin, başlıkların, köşelerin
 * ve boşlukların nasıl göründüğü. Her tema birini seçer. flags: `editor new` bayrakları,
 * after: ardından `editor set` ile verilenler (ör. başlık harf aralığı, ağırlıktan ayrı bir ayar).
 */
export const STYLES = {
  // v2 varsayılanı: akış platformu düzeni (düz yüzeyler, dolu düğmeler, kalın başlıklar).
  akis: {tr: 'akış', en: 'streaming', flags: {corners: 'medium', surfaces: 'flat', buttons: 'solid', type: 'standard', headings: 'heavy'}, after: [['headings', 'tight']]},
  marka: {tr: 'marka', en: 'brand', flags: {corners: 'large', surfaces: 'raised', buttons: 'solid', type: 'display', headings: 'bold'}, after: [['headings', 'tight']]},
  sinematik: {tr: 'sinematik', en: 'cinematic', flags: {corners: 'small', surfaces: 'flat', buttons: 'caps', type: 'display', headings: 'heavy'}, after: [['headings', 'tighter']]},
  cam: {tr: 'cam', en: 'glass', flags: {corners: 'round', surfaces: 'glass', buttons: 'soft', type: 'standard', headings: 'semibold'}},
  cizgi: {tr: 'çizgi', en: 'outline', flags: {corners: 'medium', surfaces: 'outlined', buttons: 'outline', type: 'editorial', headings: 'semibold'}},
  yumusak: {tr: 'yumuşak', en: 'soft', flags: {corners: 'pill', surfaces: 'raised', buttons: 'soft', type: 'standard', headings: 'medium', spacing: 'roomy'}},
  siki: {tr: 'sıkı', en: 'compact', flags: {corners: 'small', surfaces: 'outlined', buttons: 'solid', type: 'compact', spacing: 'compact', 'text-size': 'small'}},
  dergi: {tr: 'dergi', en: 'editorial', flags: {corners: 'medium', surfaces: 'flat', buttons: 'outline', type: 'editorial', headings: 'light', spacing: 'roomy'}, after: [['headings', 'tight']]},
  retro: {tr: 'retro', en: 'retro', flags: {corners: 'square', surfaces: 'outlined', buttons: 'caps', type: 'display', headings: 'heavy'}, after: [['headings', 'wide']]},
  // Zayıf cihazlar: gölge, cam ve ağ yazı tipi yok; düz yüzey, az köşe.
  hafif: {tr: 'zayıf cihaz', en: 'low-end devices', flags: {corners: 'small', surfaces: 'flat', buttons: 'solid', type: 'standard', headings: 'bold'}},
  ferah: {tr: 'ferah', en: 'airy', flags: {corners: 'large', surfaces: 'raised', buttons: 'solid', type: 'standard', spacing: 'spacious', 'text-size': 'larger'}},
};

export const THEMES = [
  // Bilet işaretiyle aynı yeşil, siyah zemin.
  {
    slug: 'ozgurce', style: 'akis', tr: 'Özgürce', en: 'Özgürce', accent: '#A3F635', neutral: '#5c5c5c',
    after: [
      ['--color-background-body', '#000000', '--mode', 'dark'],
      ['background-color', '#000000', '--on', 'app-shell', '--mode', 'dark'],
      ['background-color', '#000000', '--on', 'layout-content', '--mode', 'dark'],
      ['corners', 'pill', '--on', 'top-nav-item'],
      ['background-color', '#ffffff', '--on', 'top-nav-item', '--state', 'selected', '--mode', 'dark'],
      ['color', '#000000', '--on', 'top-nav-item', '--state', 'selected', '--mode', 'dark'],
      ['background-color', '#141414', '--on', 'top-nav-item', '--state', 'selected', '--mode', 'light'],
      ['color', '#ffffff', '--on', 'top-nav-item', '--state', 'selected', '--mode', 'light'],
    ],
  },
  // Hafif modda görünüm seçmemiş olanlara kendiliğinden gelir (web/src/hafif.ts). Yazı tipi cihazınki.
  {
    slug: 'hafif', style: 'hafif', tr: 'Hafif', en: 'Light', accent: '#A3F635', neutral: '#5c5c5c', font: 'system-ui, Roboto, "Segoe UI", sans-serif',
    after: [
      ['--color-background-body', '#000000', '--mode', 'dark'],
      ['background-color', '#000000', '--on', 'app-shell', '--mode', 'dark'],
      ['background-color', '#000000', '--on', 'layout-content', '--mode', 'dark'],
      // Açık modda aynı yeşil beyazda okunmuyor: bir ton koyusu.
      ['--color-accent', '#4d7a16', '--mode', 'light'],
      ['--color-on-accent', '#ffffff', '--mode', 'light'],
    ],
  },
  {slug: 'ozgur', style: 'marka', tr: 'Özgür', en: 'Özgür', accent: '#2A4BFF', neutral: '#6b6e86'},
  {slug: 'mor-kanat', style: 'cam', tr: 'Mor Kanat', en: 'Violet Wing', accent: '#7B3FF2', neutral: '#6e6680'},
  {slug: 'camgobegi', style: 'cizgi', tr: 'Camgöbeği', en: 'Cyan', accent: '#00B8E6', neutral: '#5f7480'},
  {slug: 'sinema', style: 'sinematik', tr: 'Sinema', en: 'Cinema', accent: '#E50914', neutral: '#6b6b6b'},
  {slug: 'gece-yarisi', style: 'cam', tr: 'Gece Yarısı', en: 'Midnight', accent: '#4F7BFF', neutral: '#4b5578', extra: {vibrancy: 65}},
  {slug: 'komur', style: 'siki', tr: 'Kömür', en: 'Charcoal', accent: '#71717A', neutral: '#666666'},
  {slug: 'kagit', style: 'dergi', tr: 'Kağıt', en: 'Paper', accent: '#8B6F4E', neutral: '#78716c'},
  {slug: 'safir', style: 'ferah', tr: 'Safir', en: 'Sapphire', accent: '#2563EB', neutral: '#5f6880'},
  {slug: 'indigo', style: 'cizgi', tr: 'İndigo', en: 'Indigo', accent: '#6366F1', neutral: '#676a80'},
  {slug: 'lavanta', style: 'yumusak', tr: 'Lavanta', en: 'Lavender', accent: '#A78BFA', neutral: '#6d6a7d'},
  {slug: 'leylak', style: 'cam', tr: 'Leylak', en: 'Lilac', accent: '#C084FC', neutral: '#726a7a'},
  {slug: 'erik', style: 'sinematik', tr: 'Erik', en: 'Plum', accent: '#C026D3', neutral: '#706276'},
  {slug: 'gul', style: 'yumusak', tr: 'Gül', en: 'Rose', accent: '#EC4899', neutral: '#776470'},
  {slug: 'yakut', style: 'sinematik', tr: 'Yakut', en: 'Ruby', accent: '#E11D48', neutral: '#74646a'},
  {slug: 'bordo', style: 'dergi', tr: 'Bordo', en: 'Burgundy', accent: '#BE123C', neutral: '#6d5f63'},
  {slug: 'mercan', style: 'yumusak', tr: 'Mercan', en: 'Coral', accent: '#FF6B6B', neutral: '#766866'},
  {slug: 'gunbatimi', style: 'ferah', tr: 'Gün Batımı', en: 'Sunset', accent: '#F97316', neutral: '#75685f'},
  {slug: 'bakir', style: 'dergi', tr: 'Bakır', en: 'Copper', accent: '#C2703D', neutral: '#736760'},
  {slug: 'kehribar', style: 'siki', tr: 'Kehribar', en: 'Amber', accent: '#F59E0B', neutral: '#6f6a62'},
  {slug: 'altin', style: 'sinematik', tr: 'Altın', en: 'Gold', accent: '#EAB308', neutral: '#706c5c'},
  {slug: 'kum', style: 'dergi', tr: 'Kum', en: 'Sand', accent: '#D6A461', neutral: '#746d63'},
  {slug: 'zeytin', style: 'cizgi', tr: 'Zeytin', en: 'Olive', accent: '#84A23A', neutral: '#6a6c5e'},
  {slug: 'neon', style: 'retro', tr: 'Neon', en: 'Neon', accent: '#A3E635', neutral: '#60685a', extra: {vibrancy: 70}},
  {slug: 'orman', style: 'ferah', tr: 'Orman', en: 'Forest', accent: '#22C55E', neutral: '#5d6b5f'},
  {slug: 'zumrut', style: 'cizgi', tr: 'Zümrüt', en: 'Emerald', accent: '#10B981', neutral: '#5f6f69'},
  {slug: 'nane', style: 'yumusak', tr: 'Nane', en: 'Mint', accent: '#2DD4BF', neutral: '#5e706d'},
  {slug: 'turkuaz', style: 'cam', tr: 'Turkuaz', en: 'Turquoise', accent: '#06B6D4', neutral: '#5d7175'},
  {slug: 'okyanus', style: 'ferah', tr: 'Okyanus', en: 'Ocean', accent: '#0EA5E9', neutral: '#5c6b78'},
  {slug: 'buz', style: 'cam', tr: 'Buz', en: 'Ice', accent: '#38BDF8', neutral: '#64707a'},
  {slug: 'retro', style: 'retro', tr: 'Retro', en: 'Retro', accent: '#F59E0B', neutral: '#5e5a52'},
];
