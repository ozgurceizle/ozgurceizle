/**
 * Arka uç her kaynağa "[Site] Türkçe Dublaj" gibi bir etiket verir (sağlık
 * kaydı site adına göre tutulur); arayüz siteyi platformdaki adıyla gösterir:
 * "Vega · Türkçe Dublaj" (bkz. sourceNames.ts). Ayarlarda "Site adlarını göster"
 * açıksa sitenin gerçek adı da parantez içinde görünür.
 */
import {getSettings} from './settings';
import {sourceAlias} from './sourceNames';

/** "[HDFilm VIP] Türkçe Dublaj" → site + ad; köşeli parantez yoksa site null. */
export function splitSourceLabel(label: string): {site: string | null; name: string} {
  const m = /^\[([^\]]+)\]\s*(.*)$/.exec(label.trim());
  return m ? {site: m[1], name: m[2].trim()} : {site: null, name: label.trim()};
}

/** Kaynak adı yalnızca site adı ya da boşsa ("Kaynak", "Varsayılan") anlamlı ad yok sayılır. */
function meaningful(name: string, site: string | null): string | null {
  if (!name) return null;
  if (site && name.toLowerCase() === site.toLowerCase()) return null;
  if (/^(kaynak|varsayılan|source|default)$/i.test(name)) return null;
  return name;
}

/**
 * Listede gösterilecek ad: "Vega · Türkçe Dublaj"; anlamlı ad yoksa "Vega · Kaynak 3".
 * Sitesiz etikette "Kaynak 1 · 1080p". Site adları açıksa sonuna gerçek site eklenir.
 */
export function sourceDisplayName(label: string, index: number, showSites = getSettings().showSiteNames): string {
  const {site, name} = splitSourceLabel(label);
  const detail = meaningful(name, site);
  if (!site) {
    const base = `Kaynak ${index + 1}`;
    return detail ? `${base} · ${detail}` : base;
  }
  const alias = sourceAlias(site);
  const text = `${alias} · ${detail ?? `Kaynak ${index + 1}`}`;
  return showSites && alias !== site ? `${text} (${site})` : text;
}

/** Kaynağın gerçek sitesi; site adları kapalıysa null (platform adı zaten başlıkta). */
export function visibleSite(label: string, showSites = getSettings().showSiteNames): string | null {
  return showSites ? splitSourceLabel(label).site : null;
}
