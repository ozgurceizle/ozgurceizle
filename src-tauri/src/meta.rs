//! Film / dizi bilgileri (tür, oyuncular, yönetmen, süre, açıklama, puan),
//! sitelerin kendi sayfalarından: çoğu sayfa bunları JSON-LD (`Movie`,
//! `TVSeries`) olarak verir, bazıları `itemprop` işaretleriyle. TMDB gerekmez.
//!
//! Türler sitelerin yazımından (ör. "Bilim kurgu", "bilim-kurgu",
//! "Bilim Kurgu & Fantastik") tek bir listeye eşlenir; uygulama bunlarla
//! kategori satırları ve filtreler kurar.

use std::collections::HashMap;
use std::time::Duration;

use futures::stream::{self, StreamExt};
use once_cell::sync::Lazy;
use regex::Regex;
use scraper::{Html, Selector};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::sync::Mutex;

use crate::net;

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MediaMeta {
    /// Canonical Turkish genre names ("Komedi", "Bilim Kurgu", …).
    pub genres: Vec<String>,
    pub cast: Vec<String>,
    pub directors: Vec<String>,
    pub duration_min: Option<u32>,
    pub description: Option<String>,
    pub rating: Option<f32>,
    /// Yerli (Türk) yapım: sitenin "Yerli" kategorisi ya da ülke bilgisi Türkiye.
    #[serde(default)]
    pub local: bool,
}

impl MediaMeta {
    fn is_empty(&self) -> bool {
        self.genres.is_empty() && self.cast.is_empty() && self.description.is_none()
    }

    /// Fills what `self` lacks from `other` (a second site's page of the same title).
    fn merge(&mut self, other: MediaMeta) {
        if self.genres.is_empty() {
            self.genres = other.genres;
        }
        if self.cast.is_empty() {
            self.cast = other.cast;
        }
        if self.directors.is_empty() {
            self.directors = other.directors;
        }
        self.duration_min = self.duration_min.or(other.duration_min);
        if self.description.is_none() {
            self.description = other.description;
        }
        self.rating = self.rating.or(other.rating);
        self.local |= other.local;
    }
}

/* ---------------------------------------------------------------- genres */

/// Site spelling (folded to lowercase ASCII) → canonical name. Order matters:
/// the first pattern that matches wins.
const GENRES: &[(&str, &str)] = &[
    ("bilim", "Bilim Kurgu"),
    ("sci", "Bilim Kurgu"),
    ("aksiyon", "Aksiyon"),
    ("action", "Aksiyon"),
    ("macera", "Macera"),
    ("adventure", "Macera"),
    ("komedi", "Komedi"),
    ("comedy", "Komedi"),
    ("dram", "Dram"),
    ("drama", "Dram"),
    ("korku", "Korku"),
    ("horror", "Korku"),
    ("gerilim", "Gerilim"),
    ("thriller", "Gerilim"),
    ("fantastik", "Fantastik"),
    ("fantasy", "Fantastik"),
    ("anime", "Anime"),
    ("animasyon", "Animasyon"),
    ("animation", "Animasyon"),
    ("cizgi", "Animasyon"),
    ("aile", "Aile"),
    ("family", "Aile"),
    ("romant", "Romantik"),
    ("romance", "Romantik"),
    ("suc", "Suç"),
    ("crime", "Suç"),
    ("gizem", "Gizem"),
    ("mystery", "Gizem"),
    ("belgesel", "Belgesel"),
    ("document", "Belgesel"),
    ("savas", "Savaş"),
    ("war", "Savaş"),
    ("tarih", "Tarih"),
    ("history", "Tarih"),
    ("biyografi", "Biyografi"),
    ("biography", "Biyografi"),
    ("muzik", "Müzik"),
    ("music", "Müzik"),
    ("western", "Western"),
    ("kovboy", "Western"),
    ("spor", "Spor"),
    ("sport", "Spor"),
];

fn fold(raw: &str) -> String {
    raw.to_lowercase()
        .chars()
        .map(|c| match c {
            'ı' | 'i' | 'İ' => 'i',
            'ğ' => 'g',
            'ü' => 'u',
            'ş' => 's',
            'ö' => 'o',
            'ç' => 'c',
            other => other,
        })
        .collect()
}

/// "Bilim Kurgu & Fantastik" → ["Bilim Kurgu", "Fantastik"]; unknown words are dropped.
pub fn canonical_genres(raw: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for part in raw.split([',', '&', '/', '|', ';', '\n']) {
        let f = fold(part.trim());
        if f.is_empty() {
            continue;
        }
        // "aksiyon-macera" → both.
        let mut hit = false;
        for token in f.split(['-', ' ']).filter(|t| t.len() >= 3) {
            if let Some((_, name)) = GENRES.iter().find(|(pat, _)| token.starts_with(pat)) {
                hit = true;
                if !out.iter().any(|g| g == name) {
                    out.push(name.to_string());
                }
            }
        }
        if !hit {
            if let Some((_, name)) = GENRES.iter().find(|(pat, _)| f.contains(pat)) {
                if !out.iter().any(|g| g == name) {
                    out.push(name.to_string());
                }
            }
        }
    }
    out
}

/* --------------------------------------------------------------- parsing */

fn strings(v: &Value) -> Vec<String> {
    match v {
        Value::String(s) => vec![s.clone()],
        Value::Array(a) => a.iter().flat_map(strings).collect(),
        Value::Object(o) => o.get("name").map(strings).unwrap_or_default(),
        _ => Vec::new(),
    }
}

/// ISO 8601 "PT1H47M" / "PT107M", or plain "107 dk".
fn minutes(raw: &str) -> Option<u32> {
    static ISO: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)PT(?:(\d+)H)?(?:(\d+)M)?").unwrap());
    static PLAIN: Lazy<Regex> = Lazy::new(|| Regex::new(r"(\d{2,3})\s*(?:dk|dakika|min)").unwrap());
    if let Some(c) = ISO.captures(raw) {
        let h: u32 = c.get(1).and_then(|m| m.as_str().parse().ok()).unwrap_or(0);
        let m: u32 = c.get(2).and_then(|m| m.as_str().parse().ok()).unwrap_or(0);
        let total = h * 60 + m;
        if total > 0 {
            return Some(total);
        }
    }
    PLAIN.captures(raw).and_then(|c| c[1].parse().ok())
}

fn clean_people(list: Vec<String>, max: usize) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for p in list {
        let p = net::decode_entities(p.trim());
        if p.len() >= 2 && !out.contains(&p) {
            out.push(p);
        }
        if out.len() >= max {
            break;
        }
    }
    out
}

fn from_jsonld(html: &str) -> MediaMeta {
    static SCRIPT: Lazy<Regex> = Lazy::new(|| {
        Regex::new(r#"(?is)<script[^>]+application/ld\+json[^>]*>(.*?)</script>"#).unwrap()
    });
    let mut meta = MediaMeta::default();
    for c in SCRIPT.captures_iter(html) {
        let Ok(v) = serde_json::from_str::<Value>(c[1].trim()) else {
            continue;
        };
        let mut nodes: Vec<Value> = match v {
            Value::Array(a) => a,
            Value::Object(ref o) if o.contains_key("@graph") => {
                o["@graph"].as_array().cloned().unwrap_or_default()
            }
            other => vec![other],
        };
        nodes.retain(|n| {
            let t = strings(&n["@type"]);
            t.iter().any(|t| {
                matches!(
                    t.as_str(),
                    "Movie" | "TVSeries" | "TVSeason" | "TVEpisode" | "VideoObject"
                )
            })
        });
        for n in nodes {
            let mut m = MediaMeta {
                genres: strings(&n["genre"])
                    .iter()
                    .flat_map(|g| canonical_genres(g))
                    .collect(),
                cast: clean_people(
                    strings(&n["actor"])
                        .into_iter()
                        .chain(strings(&n["actors"]))
                        .collect(),
                    8,
                ),
                directors: clean_people(strings(&n["director"]), 3),
                duration_min: n["duration"].as_str().and_then(minutes),
                description: n["description"]
                    .as_str()
                    .map(|d| net::decode_entities(d.trim()))
                    .filter(|d| d.chars().count() >= 30),
                rating: n["aggregateRating"]["ratingValue"]
                    .as_f64()
                    .or_else(|| {
                        n["aggregateRating"]["ratingValue"]
                            .as_str()
                            .and_then(|s| s.replace(',', ".").parse().ok())
                    })
                    .map(|r| r as f32)
                    .filter(|r| *r > 0.0 && *r <= 10.0),
                local: strings(&n["countryOfOrigin"])
                    .into_iter()
                    .chain(strings(&n["countryOfOrigin"]["name"]))
                    .any(|c| is_turkey(&c)),
            };
            m.genres.dedup();
            meta.merge(m);
        }
    }
    meta
}

fn from_itemprop(html: &str) -> MediaMeta {
    static GENRE: Lazy<Selector> = Lazy::new(|| Selector::parse(r#"[itemprop="genre"]"#).unwrap());
    static ACTOR: Lazy<Selector> = Lazy::new(|| Selector::parse(r#"[itemprop="actor"]"#).unwrap());
    static DIRECTOR: Lazy<Selector> =
        Lazy::new(|| Selector::parse(r#"[itemprop="director"]"#).unwrap());
    static DURATION: Lazy<Selector> =
        Lazy::new(|| Selector::parse(r#"[itemprop="duration"]"#).unwrap());
    static NAME: Lazy<Selector> = Lazy::new(|| Selector::parse(r#"[itemprop="name"]"#).unwrap());
    let doc = Html::parse_document(html);
    let text = |el: scraper::ElementRef| -> String {
        el.value()
            .attr("content")
            .map(str::to_string)
            .or_else(|| {
                el.select(&NAME)
                    .next()
                    .map(|n| n.text().collect::<String>())
            })
            .unwrap_or_else(|| el.text().collect::<String>())
            .trim()
            .to_string()
    };
    let mut genres = Vec::new();
    for g in doc.select(&GENRE) {
        for name in canonical_genres(&text(g)) {
            if !genres.contains(&name) {
                genres.push(name);
            }
        }
    }
    MediaMeta {
        genres,
        cast: clean_people(doc.select(&ACTOR).map(text).collect(), 8),
        directors: clean_people(doc.select(&DIRECTOR).map(text).collect(), 3),
        duration_min: doc
            .select(&DURATION)
            .next()
            .map(text)
            .as_deref()
            .and_then(minutes),
        description: None,
        rating: None,
        local: false,
    }
}

/// Genre links in the page's own info area: `rel="tag"` / `rel="category"`,
/// or genre-looking links inside an info box. Site-wide genre menus (nav,
/// sidebar, footer, `cat-item` lists) are skipped.
fn genres_from_links(html: &str) -> Vec<String> {
    static TAGGED: Lazy<Selector> =
        Lazy::new(|| Selector::parse(r#"a[rel~="tag"], a[rel~="category"]"#).unwrap());
    static ANY: Lazy<Selector> = Lazy::new(|| Selector::parse("a[href]").unwrap());
    static GENRE_HREF: Lazy<Regex> = Lazy::new(|| {
        Regex::new(r"(?i)/(?:tur|turler|kategori|category|genre|film-turu|dizi-turu)/").unwrap()
    });
    static MENU: Lazy<Regex> = Lazy::new(|| {
        Regex::new(r"(?i)menu|nav|footer|sidebar|widget|cat-item|scrollbar|dropdown").unwrap()
    });
    static INFO: Lazy<Regex> =
        Lazy::new(|| Regex::new(r"(?i)bilgi|info|meta|detail|genre|terms|tur").unwrap());

    let doc = Html::parse_document(html);
    let classes = |a: &scraper::ElementRef| -> Vec<String> {
        a.ancestors()
            .take(4)
            .filter_map(scraper::ElementRef::wrap)
            .map(|e| {
                format!(
                    "{} {}",
                    e.value().attr("class").unwrap_or(""),
                    e.value().attr("id").unwrap_or("")
                )
            })
            .collect()
    };
    fn add(out: &mut Vec<String>, text: String) {
        for g in canonical_genres(&text) {
            if !out.contains(&g) {
                out.push(g);
            }
        }
    }
    let mut out: Vec<String> = Vec::new();
    for a in doc.select(&TAGGED) {
        if !classes(&a).iter().any(|c| MENU.is_match(c)) {
            add(&mut out, a.text().collect());
        }
    }
    if out.is_empty() {
        for a in doc.select(&ANY) {
            if !GENRE_HREF.is_match(a.value().attr("href").unwrap_or("")) {
                continue;
            }
            let cls = classes(&a);
            if cls.iter().any(|c| INFO.is_match(c)) && !cls.iter().any(|c| MENU.is_match(c)) {
                add(&mut out, a.text().collect());
            }
        }
    }
    out
}

/// Last resort: a "Tür:" / "Türler" label followed by plain-text genres.
/// Title-case only, so the all-caps "TÜR" heading of a sidebar menu is ignored.
fn genres_from_label(html: &str) -> Vec<String> {
    static TAGS: Lazy<Regex> =
        Lazy::new(|| Regex::new(r"(?s)<script.*?</script>|<style.*?</style>|<[^>]+>").unwrap());
    static LABEL: Lazy<Regex> =
        Lazy::new(|| Regex::new(r"(?:^|\|)\s*(?:Tür|Türler|Türü)\s*:?\s*\|").unwrap());
    let text = TAGS.replace_all(html, "|");
    let Some(m) = LABEL.find(&text) else {
        return Vec::new();
    };
    let mut out: Vec<String> = Vec::new();
    let segments = text[m.end()..]
        .split('|')
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != ",");
    for seg in segments.take(6) {
        if seg.chars().count() > 30 || seg.contains(':') {
            break;
        }
        for g in canonical_genres(&net::decode_entities(seg)) {
            if !out.contains(&g) {
                out.push(g);
            }
        }
    }
    out
}

/// Everything a detail page tells about its title.
fn is_turkey(raw: &str) -> bool {
    matches!(
        fold(raw.trim()).as_str(),
        "turkiye" | "turkey" | "tr" | "tur"
    )
}

/// Yerli yapım mı: sayfanın kendi kategori/tür bağlantılarında "yerli" geçiyor
/// ya da "Ülke: Türkiye" yazıyor. Sitenin menüsündeki "Yerli Filmler"
/// bağlantısı her sayfada olduğu için menüler sayılmaz.
fn local_from_page(html: &str) -> bool {
    static TAGGED: Lazy<Selector> =
        Lazy::new(|| Selector::parse(r#"a[rel~="tag"], a[rel~="category"], a[href]"#).unwrap());
    static CATEGORY_HREF: Lazy<Regex> = Lazy::new(|| {
        Regex::new(r"(?i)/(?:tur|turler|kategori|category|genre|film-turu|dizi-turu|ulke|country)/")
            .unwrap()
    });
    static MENU: Lazy<Regex> = Lazy::new(|| {
        Regex::new(r"(?i)menu|nav|footer|sidebar|widget|cat-item|scrollbar|dropdown|header")
            .unwrap()
    });
    static COUNTRY: Lazy<Regex> = Lazy::new(|| {
        Regex::new(r"(?i)(?:ülke|ulke|yapım|country)\s*:?\s*(?:</[^>]+>\s*|<[^>]+>\s*){0,4}(?:türkiye|turkiye|turkey)\b")
            .unwrap()
    });
    if COUNTRY.is_match(html) {
        return true;
    }
    let doc = Html::parse_document(html);
    for a in doc.select(&TAGGED) {
        let href = a.value().attr("href").unwrap_or("");
        let rel = a.value().attr("rel").unwrap_or("");
        if !(rel.contains("tag") || rel.contains("category") || CATEGORY_HREF.is_match(href)) {
            continue;
        }
        let text = fold(&a.text().collect::<String>());
        if !(text.contains("yerli") || fold(href).contains("yerli")) {
            continue;
        }
        let in_menu = a
            .ancestors()
            .take(6)
            .filter_map(scraper::ElementRef::wrap)
            .any(|e| {
                let v = e.value();
                matches!(v.name(), "nav" | "header" | "footer")
                    || MENU.is_match(&format!(
                        "{} {}",
                        v.attr("class").unwrap_or(""),
                        v.attr("id").unwrap_or("")
                    ))
            });
        if !in_menu {
            return true;
        }
    }
    false
}

pub fn parse(html: &str) -> MediaMeta {
    let mut meta = from_jsonld(html);
    meta.local = meta.local || local_from_page(html);
    if meta.genres.is_empty() || meta.cast.is_empty() {
        meta.merge(from_itemprop(html));
    }
    if meta.genres.is_empty() {
        meta.genres = genres_from_links(html);
    }
    if meta.genres.is_empty() {
        meta.genres = genres_from_label(html);
    }
    if meta.description.is_none() {
        static DESC: Lazy<Regex> = Lazy::new(|| {
            Regex::new(r#"(?i)<meta[^>]+(?:name|property)=["'](?:og:)?description["'][^>]+content=["']([^"']{40,})"#).unwrap()
        });
        meta.description = DESC
            .captures(html)
            .map(|c| net::decode_entities(c[1].trim()))
            // "X izle filmini Full HD 1080p…" is the site advertising itself, not a plot.
            .filter(|d| !fold(d).contains(" izle"));
    }
    meta
}

/* ---------------------------------------------------------------- fetch */

static CACHE: Lazy<Mutex<HashMap<String, MediaMeta>>> = Lazy::new(|| Mutex::new(HashMap::new()));
const FETCH_TIMEOUT: Duration = Duration::from_secs(12);
const CACHE_MAX: usize = 3000;

async fn fetch_one(url: &str) -> Option<MediaMeta> {
    if let Some(hit) = CACHE.lock().await.get(url) {
        return Some(hit.clone());
    }
    let html = tokio::time::timeout(FETCH_TIMEOUT, net::get_html(url, None))
        .await
        .ok()
        .flatten()?;
    let meta = parse(&html);
    let mut cache = CACHE.lock().await;
    if cache.len() >= CACHE_MAX {
        cache.clear();
    }
    cache.insert(url.to_string(), meta.clone());
    Some(meta)
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MetaRequest {
    /// The app's key for the title (watch-history key).
    pub key: String,
    /// The title's pages on every site that has it, best first.
    pub urls: Vec<String>,
}

/// Reads the pages of several titles (a few at a time); for each title the
/// sites are tried in order until genres are found.
pub async fn fetch_many(requests: Vec<MetaRequest>) -> HashMap<String, MediaMeta> {
    stream::iter(requests)
        .map(|req| async move {
            let mut meta = MediaMeta::default();
            for url in req.urls.iter().take(3) {
                if let Some(m) = fetch_one(url).await {
                    meta.merge(m);
                }
                if !meta.genres.is_empty() && !meta.cast.is_empty() {
                    break;
                }
            }
            (req.key, meta)
        })
        .buffer_unordered(6)
        .filter(|(_, m)| futures::future::ready(!m.is_empty()))
        .collect()
        .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn genres_are_mapped() {
        assert_eq!(canonical_genres("Bilim kurgu"), ["Bilim Kurgu"]);
        assert_eq!(canonical_genres("aksiyon-macera"), ["Aksiyon", "Macera"]);
        assert_eq!(
            canonical_genres("Bilim Kurgu & Fantastik"),
            ["Bilim Kurgu", "Fantastik"]
        );
        assert_eq!(canonical_genres("Suç"), ["Suç"]);
        assert!(canonical_genres("Yerli").is_empty());
    }

    #[test]
    fn local_productions() {
        let menu_only = r#"<nav class="menu"><a href="/kategori/yerli-filmler/">Yerli Filmler</a></nav>
            <div class="film-info"><a href="/tur/komedi/" rel="tag">Komedi</a></div>"#;
        assert!(!parse(menu_only).local, "menu link is on every page");
        let tagged = r#"<nav><a href="/kategori/yerli/">Yerli</a></nav>
            <div class="film-info"><a href="/kategori/yerli-film/" rel="category tag">Yerli Film</a></div>"#;
        assert!(parse(tagged).local);
        let country =
            r#"<div class="info"><span>Ülke:</span> <a href="/ulke/turkiye/">Türkiye</a></div>"#;
        assert!(parse(country).local);
        let ld = r#"<script type="application/ld+json">{"@type":"Movie","name":"X","countryOfOrigin":{"@type":"Country","name":"Turkey"}}</script>"#;
        assert!(parse(ld).local);
    }

    #[test]
    fn jsonld_movie() {
        let html = r#"<script type="application/ld+json">{"@context":"https://schema.org","@type":"Movie",
            "genre":["Aksiyon","Bilim kurgu"],"actor":[{"@type":"Person","name":"Elle Fanning"}],
            "director":[{"@type":"Person","name":"Dan Trachtenberg"}],"duration":"PT1H47M",
            "description":"Sürüsünden kovulan genç bir Predator, vahşi topraklarda tek başına hayatta kalmaya çalışır.",
            "aggregateRating":{"@type":"AggregateRating","ratingValue":7.2}}</script>"#;
        let m = parse(html);
        assert_eq!(m.genres, ["Aksiyon", "Bilim Kurgu"]);
        assert_eq!(m.cast, ["Elle Fanning"]);
        assert_eq!(m.directors, ["Dan Trachtenberg"]);
        assert_eq!(m.duration_min, Some(107));
        assert_eq!(m.rating, Some(7.2));
        assert!(m.description.unwrap().starts_with("Sürüsünden"));
    }

    #[test]
    fn itemprop_fallback() {
        let html = r#"<div itemprop="genre">Dram</div><div itemprop="actor"><span itemprop="name">Tom Hanks</span></div>
            <meta itemprop="duration" content="PT142M">"#;
        let m = parse(html);
        assert_eq!(m.genres, ["Dram"]);
        assert_eq!(m.cast, ["Tom Hanks"]);
        assert_eq!(m.duration_min, Some(142));
    }
}
