/**
 * ÖzgürceStream: bütün siteler tek bir kaynak gibi görünür. Arka uç her
 * kaynağa "[Site] Türkçe Dublaj" gibi bir etiket verir (sağlık kaydı site adına
 * göre tutulur); arayüz bunu "Kaynak 2 · Türkçe Dublaj" diye gösterir. Ayarlarda
 * "Site adlarını göster" açıksa sitenin adı da görünür.
 */
import {getSettings} from './settings';

export const BRAND = 'ÖzgürceStream';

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

/** Listede gösterilecek ad: "Kaynak 1 · Türkçe Dublaj" (site adları açıksa sonuna site eklenir). */
export function sourceDisplayName(label: string, index: number, showSites = getSettings().showSiteNames): string {
  const {site, name} = splitSourceLabel(label);
  const base = `Kaynak ${index + 1}`;
  const detail = meaningful(name, site);
  const text = detail ? `${base} · ${detail}` : base;
  return showSites && site ? `${text} (${site})` : text;
}

/** Kaynağın sitesi; site adları kapalıysa null (arayüzde gösterilmez). */
export function visibleSite(label: string, showSites = getSettings().showSiteNames): string | null {
  return showSites ? splitSourceLabel(label).site : null;
}
