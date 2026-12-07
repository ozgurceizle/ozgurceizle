// Uygulamanın kendi görünümleri (Ayarlar → Görünüm). Yeni tema eklemek ya da
// birini değiştirmek için buraya yaz ve `node scripts/themes/build.mjs` çalıştır.
//
// accent: vurgu rengi (düğmeler, seçili öğe), neutral: yüzeylerin ve yazının grisi.
// Her tema açık ve koyu modu birlikte taşır; hangisinin çizileceğini Ayarlar → Tema seçer.
// extra: tema düzenleyicisine giden diğer ayarlar (corners, vibrancy…:
// `npx astryx experimental theme editor new --help`).

export const FONT = 'Host Grotesk Variable';
/** Uygulamayla birlikte gelen (hemen yüklenen) görünüm; ötekiler seçilince indirilir. */
export const DEFAULT_THEME = 'ozgur';

export const THEMES = [
  {slug: 'ozgur', tr: 'Özgür (marka mavisi)', en: 'Özgür (brand blue)', accent: '#2A4BFF', neutral: '#6b6e86'},
  {slug: 'mor-kanat', tr: 'Mor Kanat', en: 'Violet Wing', accent: '#7B3FF2', neutral: '#6e6680'},
  {slug: 'camgobegi', tr: 'Camgöbeği', en: 'Cyan', accent: '#00B8E6', neutral: '#5f7480'},
  {slug: 'sinema', tr: 'Sinema', en: 'Cinema', accent: '#E50914', neutral: '#6b6b6b'},
  {slug: 'gece-yarisi', tr: 'Gece Yarısı', en: 'Midnight', accent: '#4F7BFF', neutral: '#4b5578', extra: {vibrancy: 65}},
  {slug: 'komur', tr: 'Kömür', en: 'Charcoal', accent: '#71717A', neutral: '#666666'},
  {slug: 'kagit', tr: 'Kağıt', en: 'Paper', accent: '#8B6F4E', neutral: '#78716c'},
  {slug: 'safir', tr: 'Safir', en: 'Sapphire', accent: '#2563EB', neutral: '#5f6880'},
  {slug: 'indigo', tr: 'İndigo', en: 'Indigo', accent: '#6366F1', neutral: '#676a80'},
  {slug: 'lavanta', tr: 'Lavanta', en: 'Lavender', accent: '#A78BFA', neutral: '#6d6a7d', extra: {corners: 'large'}},
  {slug: 'leylak', tr: 'Leylak', en: 'Lilac', accent: '#C084FC', neutral: '#726a7a'},
  {slug: 'erik', tr: 'Erik', en: 'Plum', accent: '#C026D3', neutral: '#706276'},
  {slug: 'gul', tr: 'Gül', en: 'Rose', accent: '#EC4899', neutral: '#776470'},
  {slug: 'yakut', tr: 'Yakut', en: 'Ruby', accent: '#E11D48', neutral: '#74646a'},
  {slug: 'bordo', tr: 'Bordo', en: 'Burgundy', accent: '#BE123C', neutral: '#6d5f63'},
  {slug: 'mercan', tr: 'Mercan', en: 'Coral', accent: '#FF6B6B', neutral: '#766866'},
  {slug: 'gunbatimi', tr: 'Gün Batımı', en: 'Sunset', accent: '#F97316', neutral: '#75685f'},
  {slug: 'bakir', tr: 'Bakır', en: 'Copper', accent: '#C2703D', neutral: '#736760'},
  {slug: 'kehribar', tr: 'Kehribar', en: 'Amber', accent: '#F59E0B', neutral: '#6f6a62'},
  {slug: 'altin', tr: 'Altın', en: 'Gold', accent: '#EAB308', neutral: '#706c5c'},
  {slug: 'kum', tr: 'Kum', en: 'Sand', accent: '#D6A461', neutral: '#746d63'},
  {slug: 'zeytin', tr: 'Zeytin', en: 'Olive', accent: '#84A23A', neutral: '#6a6c5e'},
  {slug: 'neon', tr: 'Neon', en: 'Neon', accent: '#A3E635', neutral: '#60685a', extra: {vibrancy: 70}},
  {slug: 'orman', tr: 'Orman', en: 'Forest', accent: '#22C55E', neutral: '#5d6b5f'},
  {slug: 'zumrut', tr: 'Zümrüt', en: 'Emerald', accent: '#10B981', neutral: '#5f6f69'},
  {slug: 'nane', tr: 'Nane', en: 'Mint', accent: '#2DD4BF', neutral: '#5e706d'},
  {slug: 'turkuaz', tr: 'Turkuaz', en: 'Turquoise', accent: '#06B6D4', neutral: '#5d7175'},
  {slug: 'okyanus', tr: 'Okyanus', en: 'Ocean', accent: '#0EA5E9', neutral: '#5c6b78'},
  {slug: 'buz', tr: 'Buz', en: 'Ice', accent: '#38BDF8', neutral: '#64707a', extra: {corners: 'small'}},
  {slug: 'retro', tr: 'Retro (köşeli)', en: 'Retro (square)', accent: '#F59E0B', neutral: '#5e5a52', extra: {corners: 'square'}},
];
