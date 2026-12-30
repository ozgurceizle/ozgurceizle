//! Star TV: yasal, ücretsiz (reklamlı) yerli diziler. Akışlar yalnız
//! Türkiye ve KKTC'den açılır (sitenin kendi coğrafi sınırı).
//!
//! - Katalog ve arama: `/dizi` Next.js SSR sayfası (ve gerekirse
//!   `/api/tv-series` JSON yedeği) bellekte TTL ile önbelleğe alınır;
//!   arama Türkçe karakter katlamasıyla yalnız diziler üzerinde çalışır.
//! - Ayrıntılar ve bölümler: `/dizi/{slug}` (başlık, afiş, açıklama,
//!   `tvSeriesId`) ve `/api/tv-series/{tvSeriesId}/episodes` JSON (tüm
//!   sezon ve bölümler tek istekte; başarısız olursa `/dizi/{slug}/bolumler`
//!   HTML yedeği).
//! - Oynatma: bölüm sayfasındaki `video.referenceId` değeri ile DYG
//!   `video_info` API (`PublisherId=1`, `ReferenceId=StarTv_{ref}`) → HLS.

use std::collections::HashSet;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use once_cell::sync::Lazy;
use regex::Regex;
use serde_json::Value;

use super::common::*;
use super::trait_def::MediaProvider;
use crate::models::{EpisodeItem, MediaItem, MediaType, StreamResult, StreamVariant};
use crate::net;

const BASE: &str = "https://www.startv.com.tr";
const MEDIA_BASE: &str = "https://media.startv.com.tr/star-tv";
const REFERER: &str = "https://www.startv.com.tr/";
const NAME: &str = "Star TV";
const VIDEO_INFO: &str = "https://dygvideo.dygdigital.com/api/video_info?akamai=true&PublisherId=1&SecretKey=NtvApiSecret2014*&ReferenceId=";
const CATALOG_TTL: Duration = Duration::from_secs(6 * 60 * 60);
const POPULAR_LIMIT: usize = 36;
const SEARCH_LIMIT: usize = 20;

static RE_OBJECT_ID: Lazy<Regex> = Lazy::new(|| Regex::new(r"^[a-fA-F0-9]{24}$").unwrap());
static RE_TV_SERIES_ID: Lazy<Regex> =
    Lazy::new(|| Regex::new(r#""tvSeriesId"\s*:\s*"([a-fA-F0-9]{24})""#).unwrap());
static RE_API_SERIES_ID: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"/api/tv-series/([a-fA-F0-9]{24})/episodes").unwrap());
static RE_SERIES_OBJ: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r#""_id"\s*:\s*"([a-fA-F0-9]{24})"\s*,\s*"name"\s*:\s*"[^"]+"\s*,\s*"slug"\s*:\s*"([^"]+)""#)
        .unwrap()
});
static RE_REF_WITH_SLUG: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r#""referenceId"\s*:\s*"([^"]+)"[^\}]{0,240}?"slug"\s*:\s*"([^"]+)""#).unwrap()
});
static RE_ANY_REF: Lazy<Regex> =
    Lazy::new(|| Regex::new(r#""referenceId"\s*:\s*"([^"]+)""#).unwrap());
static RE_RSC_BOUNDARY: Lazy<Regex> =
    Lazy::new(|| Regex::new(r#""\]\)</script><script>self\.__next_f\.push\(\[1,""#).unwrap());
static RE_EP_URL_NUM: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?i)(?:/|-)(\d+)-bolum(?:[/?#]|$)").unwrap());
static RE_EP_TEXT_NUM: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?i)(\d+)\s*\.?\s*b[oö]l[uü]m").unwrap());
static RE_TITLE_SUFFIX: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?i)\s*(?:izle\s*)?\|\s*star\s*tv\s*$").unwrap());
static RE_YEAR: Lazy<Regex> = Lazy::new(|| Regex::new(r"^(\d{4})").unwrap());

#[derive(Debug, Clone)]
struct CatalogEntry {
    item: MediaItem,
    series_id: Option<String>,
}

type CatalogCache = Option<(Instant, Vec<CatalogEntry>)>;
static CATALOG: Lazy<Mutex<CatalogCache>> = Lazy::new(|| Mutex::new(None));

pub struct StartvProvider;

fn normalize_url(url: &str) -> String {
    url.trim()
        .split(['?', '#'])
        .next()
        .unwrap_or("")
        .trim_end_matches('/')
        .to_ascii_lowercase()
}

fn canonical_path(raw: &str) -> String {
    let trimmed = raw.trim();
    let without_host = trimmed
        .strip_prefix(BASE)
        .or_else(|| trimmed.strip_prefix("http://www.startv.com.tr"))
        .or_else(|| trimmed.strip_prefix("https://startv.com.tr"))
        .or_else(|| trimmed.strip_prefix("http://startv.com.tr"))
        .unwrap_or(trimmed);
    without_host
        .split(['?', '#'])
        .next()
        .unwrap_or("")
        .trim_matches('/')
        .to_string()
}

fn series_slug(url: &str) -> Option<String> {
    let path = canonical_path(url);
    let mut parts = path.split('/');
    if !parts.next()?.eq_ignore_ascii_case("dizi") {
        return None;
    }
    let slug = parts.next()?.trim();
    if slug.is_empty() {
        None
    } else {
        Some(slug.to_string())
    }
}

fn episode_slug(url: &str) -> Option<String> {
    let path = canonical_path(url);
    let mut parts = path.split('/');
    if !parts.next()?.eq_ignore_ascii_case("dizi") {
        return None;
    }
    let _series = parts.next()?;
    if !parts.next()?.eq_ignore_ascii_case("bolumler") {
        return None;
    }
    let ep = parts.next()?.trim();
    if ep.is_empty() {
        None
    } else {
        Some(ep.to_string())
    }
}

fn fold(s: &str) -> String {
    net::decode_entities(s)
        .chars()
        .flat_map(|c| match c {
            'ç' | 'Ç' => vec!['c'],
            'ğ' | 'Ğ' => vec!['g'],
            'ı' | 'I' | 'İ' | 'i' => vec!['i'],
            'ö' | 'Ö' => vec!['o'],
            'ş' | 'Ş' => vec!['s'],
            'ü' | 'Ü' => vec!['u'],
            c if c.is_alphanumeric() => c.to_lowercase().collect(),
            _ => vec![' '],
        })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn normalize_rsc_payload(html: &str) -> String {
    let joined = RE_RSC_BOUNDARY.replace_all(html, "");
    joined.replace(r#"\""#, "\"")
}

fn extract_object_id_suffix(raw_id: &str) -> Option<String> {
    let candidate = raw_id.rsplit('_').next().unwrap_or(raw_id).trim();
    RE_OBJECT_ID
        .is_match(candidate)
        .then(|| candidate.to_string())
}

fn parse_catalog_html(html: &str) -> Vec<CatalogEntry> {
    let d = doc(html);
    let mut out = Vec::new();
    let mut seen = HashSet::new();

    for card in d.select(&sel("div.poster-card")) {
        let Some(a) = first(&card, "a[href^='/dizi/']") else {
            continue;
        };
        let raw_href = attr(&a, "href");
        let path = canonical_path(&raw_href);
        let mut parts = path.split('/');
        if parts.next() != Some("dizi") {
            continue;
        }
        let Some(slug) = parts.next().filter(|s| !s.is_empty()) else {
            continue;
        };
        if parts.next().is_some() {
            continue;
        }

        let abs_url = format!("{BASE}/dizi/{slug}");
        if !seen.insert(normalize_url(&abs_url)) {
            continue;
        }

        let img = first(&a, "img");
        let title = img
            .as_ref()
            .and_then(|im| {
                let alt = net::decode_entities(&attr(im, "alt")).trim().to_string();
                if !alt.is_empty() {
                    return Some(alt);
                }
                let t = net::decode_entities(&attr(im, "title")).trim().to_string();
                (!t.is_empty()).then_some(t)
            })
            .or_else(|| {
                let t = net::decode_entities(&text_of(&a)).trim().to_string();
                (!t.is_empty()).then_some(t)
            })
            .unwrap_or_default();
        if title.is_empty() {
            continue;
        }

        let poster = image_of(img, BASE);
        let series_id = extract_object_id_suffix(&attr(&card, "id"));

        out.push(CatalogEntry {
            item: MediaItem {
                url: abs_url,
                title,
                poster,
                media_type: MediaType::Series,
                provider_name: NAME.into(),
                ..Default::default()
            },
            series_id,
        });
    }

    out
}

fn parse_catalog_api(json: &str) -> Vec<CatalogEntry> {
    let Ok(v) = crate::net::parse_json(json) else {
        return Vec::new();
    };
    let mut rows: Vec<(u64, usize, CatalogEntry)> = Vec::new();
    let mut seen = HashSet::new();

    for (idx, item) in v["items"].as_array().into_iter().flatten().enumerate() {
        let Some(title) = item["name"]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        else {
            continue;
        };
        let raw_url = item["url"]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .or_else(|| {
                item["slug"]
                    .as_str()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(|s| format!("/dizi/{s}"))
            });
        let Some(raw_url) = raw_url else {
            continue;
        };
        let Some(slug) = series_slug(&raw_url) else {
            continue;
        };
        let abs_url = format!("{BASE}/dizi/{slug}");
        if !seen.insert(normalize_url(&abs_url)) {
            continue;
        }

        let poster = item["poster"]["fullPath"]
            .as_str()
            .or_else(|| item["coverPhoto"]["fullPath"].as_str())
            .map(str::trim)
            .filter(|p| !p.is_empty())
            .map(|p| {
                if p.starts_with("http://") || p.starts_with("https://") {
                    p.to_string()
                } else {
                    format!("{MEDIA_BASE}/{}", p.trim_start_matches('/'))
                }
            })
            .unwrap_or_default();

        let description = item["plain_summary"]
            .as_str()
            .or_else(|| item["description"].as_str())
            .map(|s| {
                net::decode_entities(s)
                    .split_whitespace()
                    .collect::<Vec<_>>()
                    .join(" ")
            })
            .filter(|s| !s.is_empty());

        let series_id = item["_id"]
            .as_str()
            .map(str::trim)
            .filter(|s| RE_OBJECT_ID.is_match(s))
            .map(str::to_string);

        let order = item["orderNo"].as_u64().unwrap_or(u64::MAX);

        rows.push((
            order,
            idx,
            CatalogEntry {
                item: MediaItem {
                    url: abs_url,
                    title: net::decode_entities(title).trim().to_string(),
                    poster,
                    description,
                    media_type: MediaType::Series,
                    provider_name: NAME.into(),
                    ..Default::default()
                },
                series_id,
            },
        ));
    }

    rows.sort_by_key(|(order, idx, _)| (*order, *idx));
    rows.into_iter().map(|(_, _, entry)| entry).collect()
}

fn search_catalog(entries: &[CatalogEntry], query: &str) -> Vec<MediaItem> {
    let q = fold(query);
    let words: Vec<&str> = q.split(' ').filter(|w| !w.is_empty()).collect();
    if words.is_empty() {
        return Vec::new();
    }

    let mut hits: Vec<(u8, usize, usize, &MediaItem)> = entries
        .iter()
        .enumerate()
        .filter_map(|(idx, entry)| {
            let item = &entry.item;
            let title_f = fold(&item.title);
            let slug_f = series_slug(&item.url)
                .map(|s| fold(&s.replace('-', " ")))
                .unwrap_or_default();
            let title_toks: Vec<&str> = title_f.split(' ').collect();
            let slug_toks: Vec<&str> = slug_f.split(' ').collect();

            let title_tok_match = words
                .iter()
                .all(|w| title_toks.iter().any(|t| t.starts_with(w)));
            let slug_tok_match = words
                .iter()
                .all(|w| slug_toks.iter().any(|t| t.starts_with(w)));
            let substr_match = title_f.contains(&q) || slug_f.contains(&q);

            if !title_tok_match && !slug_tok_match && !substr_match {
                return None;
            }

            let rank = if title_f == q || slug_f == q {
                0
            } else if title_f.starts_with(&q) || slug_f.starts_with(&q) {
                1
            } else if title_tok_match {
                2
            } else {
                3
            };
            Some((rank, title_f.len(), idx, item))
        })
        .collect();

    hits.sort_by_key(|(rank, len, idx, _)| (*rank, *len, *idx));
    hits.into_iter()
        .take(SEARCH_LIMIT)
        .map(|(_, _, _, item)| item.clone())
        .collect()
}

fn cached_catalog_only() -> Option<Vec<CatalogEntry>> {
    let g = CATALOG.lock().ok()?;
    let (at, list) = g.as_ref()?;
    (at.elapsed() < CATALOG_TTL).then(|| list.clone())
}

async fn get_catalog() -> Vec<CatalogEntry> {
    if let Some(list) = cached_catalog_only() {
        return list;
    }

    let mut entries = net::get_html(&format!("{BASE}/dizi"), Some(REFERER))
        .await
        .as_deref()
        .map(parse_catalog_html)
        .unwrap_or_default();

    if entries.is_empty() {
        entries = net::get_html(&format!("{BASE}/api/tv-series"), Some(REFERER))
            .await
            .as_deref()
            .map(parse_catalog_api)
            .unwrap_or_default();
    }

    if !entries.is_empty() {
        if let Ok(mut g) = CATALOG.lock() {
            *g = Some((Instant::now(), entries.clone()));
        }
    }
    entries
}

fn find_in_catalog(catalog: &[CatalogEntry], url: &str) -> Option<CatalogEntry> {
    let target = series_slug(url)?.to_ascii_lowercase();
    catalog
        .iter()
        .find(|entry| {
            series_slug(&entry.item.url)
                .map(|s| s.eq_ignore_ascii_case(&target))
                .unwrap_or(false)
        })
        .cloned()
}

fn extract_series_id(html: &str, slug: &str) -> Option<String> {
    let norm = normalize_rsc_payload(html);
    for cap in RE_SERIES_OBJ.captures_iter(&norm) {
        if cap[2].eq_ignore_ascii_case(slug) {
            return Some(cap[1].to_string());
        }
    }
    RE_API_SERIES_ID
        .captures(&norm)
        .or_else(|| RE_TV_SERIES_ID.captures(&norm))
        .map(|c| c[1].to_string())
}

fn is_placeholder_poster(url: &str) -> bool {
    let l = url.to_ascii_lowercase();
    l.is_empty() || l.contains("logopic")
}

fn parse_ld_year(html: &str) -> Option<String> {
    let d = doc(html);
    for script in d.select(&sel(r#"script[type="application/ld+json"]"#)) {
        let raw: String = script.text().collect();
        let Ok(v) = serde_json::from_str::<Value>(raw.trim()) else {
            continue;
        };
        let nodes = v["@graph"]
            .as_array()
            .cloned()
            .unwrap_or_else(|| vec![v.clone()]);
        for node in nodes {
            if node["@type"].as_str() == Some("TVSeries") {
                if let Some(date) = node["datePublished"].as_str() {
                    if let Some(cap) = RE_YEAR.captures(date.trim()) {
                        return Some(cap[1].to_string());
                    }
                }
            }
        }
    }
    None
}

fn parse_detail_meta(
    html: &str,
    detail_url: &str,
    slug: &str,
    cached: Option<&CatalogEntry>,
) -> (MediaItem, Option<String>) {
    let d = doc(html);

    let title = doc_first(&d, "h1")
        .map(|h| net::decode_entities(&text_of(&h)).trim().to_string())
        .filter(|t| !t.is_empty())
        .or_else(|| {
            cached
                .map(|c| c.item.title.trim().to_string())
                .filter(|t| !t.is_empty())
        })
        .or_else(|| {
            doc_first(&d, "meta[property='og:title']").map(|m| {
                let raw = net::decode_entities(&attr(&m, "content"));
                RE_TITLE_SUFFIX.replace(raw.trim(), "").trim().to_string()
            })
        })
        .filter(|t| !t.is_empty())
        .unwrap_or_else(|| slug.replace('-', " "));

    let catalog_poster = cached
        .map(|c| c.item.poster.trim().to_string())
        .filter(|p| !is_placeholder_poster(p));
    let og_poster = doc_first(&d, "meta[property='og:image']")
        .map(|m| net::absolute_url(&attr(&m, "content"), detail_url))
        .filter(|p| !is_placeholder_poster(p));
    let poster = catalog_poster.or(og_poster).unwrap_or_default();

    let description = doc_first(&d, "meta[name='description']")
        .or_else(|| doc_first(&d, "meta[property='og:description']"))
        .map(|m| {
            net::decode_entities(&attr(&m, "content"))
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ")
        })
        .filter(|s| !s.is_empty())
        .or_else(|| cached.and_then(|c| c.item.description.clone()));

    let year = parse_ld_year(html);
    let series_id = cached
        .and_then(|c| c.series_id.clone())
        .or_else(|| extract_series_id(html, slug));

    let item = MediaItem {
        url: detail_url.to_string(),
        title,
        poster,
        year,
        description,
        media_type: MediaType::Series,
        provider_name: NAME.into(),
        ..Default::default()
    };
    (item, series_id)
}

fn parse_episode_number(ep_url: &str, text: &str, fallback: u32) -> u32 {
    RE_EP_URL_NUM
        .captures(ep_url)
        .and_then(|c| c[1].parse::<u32>().ok())
        .or_else(|| {
            RE_EP_TEXT_NUM
                .captures(text)
                .and_then(|c| c[1].parse::<u32>().ok())
        })
        .filter(|&n| n > 0)
        .unwrap_or(fallback)
}

fn parse_episodes_api(json: &str, slug: &str) -> Vec<EpisodeItem> {
    let Ok(v) = crate::net::parse_json(json) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    let mut seen = HashSet::new();

    for (idx, item) in v["items"].as_array().into_iter().flatten().enumerate() {
        let raw_url = item["url"]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .or_else(|| {
                item["slug"]
                    .as_str()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(|ep| format!("/dizi/{slug}/bolumler/{ep}"))
            });
        let Some(raw_url) = raw_url else {
            continue;
        };
        let abs_url = net::absolute_url(&raw_url, BASE);
        if abs_url.is_empty() || !seen.insert(normalize_url(&abs_url)) {
            continue;
        }

        let season = item["seasonNo"].as_u64().filter(|&n| n > 0).unwrap_or(1) as u32;
        let raw_title = item["title"]
            .as_str()
            .map(|t| net::decode_entities(t).trim().to_string())
            .unwrap_or_default();
        let episode = item["episodeNo"]
            .as_u64()
            .filter(|&n| n > 0)
            .map(|n| n as u32)
            .unwrap_or_else(|| parse_episode_number(&abs_url, &raw_title, idx as u32 + 1));
        let title = if raw_title.is_empty() {
            format!("{episode}. Bölüm")
        } else {
            raw_title
        };

        out.push(EpisodeItem {
            title,
            url: abs_url,
            season,
            episode,
        });
    }

    out.sort_by_key(|e| (e.season, e.episode));
    out
}

fn parse_episodes_html(html: &str, slug: &str) -> Vec<EpisodeItem> {
    let d = doc(html);
    let prefix = format!("/dizi/{slug}/bolumler/");
    let mut out = Vec::new();
    let mut seen = HashSet::new();

    for a in d.select(&sel("a[href*='/bolumler/']")) {
        let raw_href = attr(&a, "href");
        let path = format!("/{}", canonical_path(&raw_href));
        if !path
            .to_ascii_lowercase()
            .starts_with(&prefix.to_ascii_lowercase())
        {
            continue;
        }
        let abs_url = net::absolute_url(&path, BASE);
        if abs_url.is_empty() || !seen.insert(normalize_url(&abs_url)) {
            continue;
        }
        let raw_title = first(&a, "h2, h3, .title")
            .map(|el| net::decode_entities(&text_of(&el)).trim().to_string())
            .filter(|t| !t.is_empty())
            .or_else(|| {
                let t = net::decode_entities(&text_of(&a)).trim().to_string();
                (!t.is_empty()).then_some(t)
            })
            .unwrap_or_default();
        let ep_num = parse_episode_number(&abs_url, &raw_title, out.len() as u32 + 1);
        let title = if raw_title.is_empty() {
            format!("{ep_num}. Bölüm")
        } else {
            raw_title
        };
        out.push(EpisodeItem {
            title,
            url: abs_url,
            season: 1,
            episode: ep_num,
        });
    }

    out.sort_by_key(|e| (e.season, e.episode));
    out
}

fn extract_reference_id(html: &str, target_ep_slug: Option<&str>) -> Option<String> {
    let norm = normalize_rsc_payload(html);

    if let Some(ep_slug) = target_ep_slug.filter(|s| !s.is_empty()) {
        for cap in RE_REF_WITH_SLUG.captures_iter(&norm) {
            if cap[2].eq_ignore_ascii_case(ep_slug) {
                let id = cap[1].trim();
                if !id.is_empty() {
                    return Some(id.to_string());
                }
            }
        }
    }

    RE_ANY_REF
        .captures(&norm)
        .map(|c| c[1].trim().to_string())
        .filter(|s| !s.is_empty())
}

fn format_dyg_reference_id(ref_id: &str) -> String {
    let trimmed = ref_id.trim();
    if trimmed
        .get(..7)
        .is_some_and(|p| p.eq_ignore_ascii_case("startv_"))
    {
        trimmed.to_string()
    } else {
        format!("StarTv_{trimmed}")
    }
}

fn parse_video_info(json: &str) -> Option<StreamResult> {
    let v: Value = crate::net::parse_json(json).ok()?;
    let data = &v["data"];
    let flavors = &data["flavors"];

    let hls = [
        flavors["hls"].as_str(),
        data["hls_link"].as_str(),
        flavors["0"]["file_url_1"].as_str(),
    ]
    .into_iter()
    .flatten()
    .map(str::trim)
    .find(|u| u.starts_with("http://") || u.starts_with("https://"))?
    .to_string();

    build_result(vec![StreamVariant {
        label: format!("{NAME} · HLS"),
        stream_url: hls,
        referer: REFERER.into(),
        quality: "HLS".into(),
        is_hls: true,
        subtitles: Vec::new(),
    }])
}

async fn fetch_episodes_api(series_id: &str, detail_url: &str, slug: &str) -> Vec<EpisodeItem> {
    let api_url = format!("{BASE}/api/tv-series/{series_id}/episodes");
    net::get_html(&api_url, Some(detail_url))
        .await
        .as_deref()
        .map(|j| parse_episodes_api(j, slug))
        .unwrap_or_default()
}

#[async_trait::async_trait]
impl MediaProvider for StartvProvider {
    fn id(&self) -> &'static str {
        "startv"
    }

    fn name(&self) -> &'static str {
        NAME
    }

    fn priority(&self) -> u8 {
        4
    }

    fn supports_series(&self) -> bool {
        true
    }

    async fn search(&self, query: &str) -> Vec<MediaItem> {
        let catalog = get_catalog().await;
        search_catalog(&catalog, query)
    }

    async fn get_popular(&self) -> Vec<MediaItem> {
        get_catalog()
            .await
            .into_iter()
            .take(POPULAR_LIMIT)
            .map(|entry| entry.item)
            .collect()
    }

    async fn get_details(&self, url: &str) -> Option<MediaItem> {
        let slug = series_slug(url)?;
        let detail_url = format!("{BASE}/dizi/{slug}");

        let cached = cached_catalog_only().and_then(|cat| find_in_catalog(&cat, &detail_url));
        let cached_id = cached.as_ref().and_then(|c| c.series_id.clone());
        // Kimlik katalogdan biliniyorsa bölümler ayrıntı sayfasıyla aynı anda istenir.
        let (detail_html, early_episodes) =
            tokio::join!(net::get_html(&detail_url, Some(REFERER)), async {
                match &cached_id {
                    Some(sid) => fetch_episodes_api(sid, &detail_url, &slug).await,
                    None => Vec::new(),
                }
            });
        let detail_html = detail_html?;
        let (mut item, mut series_id) =
            parse_detail_meta(&detail_html, &detail_url, &slug, cached.as_ref());

        if item.poster.is_empty() || series_id.is_none() {
            let catalog = get_catalog().await;
            if let Some(entry) = find_in_catalog(&catalog, &detail_url) {
                if item.poster.is_empty() {
                    item.poster = entry.item.poster;
                }
                if series_id.is_none() {
                    series_id = entry.series_id;
                }
            }
        }

        let mut episodes = early_episodes;
        if episodes.is_empty() {
            if let Some(sid) = series_id.filter(|sid| cached_id.as_ref() != Some(sid)) {
                episodes = fetch_episodes_api(&sid, &detail_url, &slug).await;
            }
        }

        if episodes.is_empty() {
            let bolumler_url = format!("{detail_url}/bolumler");
            if let Some(ep_html) = net::get_html(&bolumler_url, Some(&detail_url)).await {
                episodes = parse_episodes_html(&ep_html, &slug);
            }
        }

        item.episodes = episodes;
        Some(item)
    }

    async fn extract_stream(&self, url: &str) -> Option<StreamResult> {
        let mut page = url.to_string();
        if episode_slug(&page).is_none() {
            let details = self.get_details(&page).await?;
            page = details.episodes.into_iter().next()?.url;
        }
        let ep_slug = episode_slug(&page);
        let html = net::get_html(&page, Some(REFERER)).await?;
        let ref_id = extract_reference_id(&html, ep_slug.as_deref())?;
        let dyg_ref = format_dyg_reference_id(&ref_id);
        let info_url = format!("{VIDEO_INFO}{}", enc(&dyg_ref));
        let info_json = net::get_html(&info_url, Some(REFERER)).await?;
        parse_video_info(&info_json)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::providers::common::fixture_support::*;

    const DIZI_HTML: &str = r#"<html><body>
        <div class="poster-card" id="undefined_66e4852f0a0e0bf4d45f8c60">
            <a href="/dizi/sahipsizler" target="_self">
                <figure>
                    <img alt="Sahipsizler" title="Sahipsizler" src="https://media.startv.com.tr/star-tv/images/sahipsizler.jpg?width=340&amp;height=470" />
                </figure>
            </a>
        </div>
        <div class="poster-card" id="undefined_6538d9e9f7378a107c205f93">
            <a href="/dizi/behzat-c" target="_self">
                <figure>
                    <img alt="Behzat &#199;." src="https://media.startv.com.tr/star-tv/images/behzat.jpg?width=340" />
                </figure>
            </a>
        </div>
        <div class="poster-card" id="undefined_69a046d6604a1fbc5d83e783">
            <a href="/dizi/cirkin" target="_self">
                <figure>
                    <img alt="Çirkin" src="https://media.startv.com.tr/star-tv/images/cirkin.jpg" />
                </figure>
            </a>
        </div>
        <div class="poster-card" id="undefined_66e4852f0a0e0bf4d45f8c60">
            <a href="/dizi/sahipsizler" target="_self">
                <figure>
                    <img alt="Sahipsizler" src="https://media.startv.com.tr/star-tv/images/sahipsizler.jpg" />
                </figure>
            </a>
        </div>
        <div class="poster-card" id="promo_bad">
            <a href="/dizi/sahipsizler/bolumler/1-bolum">
                <img alt="1. Bölüm" src="https://media.startv.com.tr/star-tv/images/ep1.jpg" />
            </a>
        </div>
    </body></html>"#;

    #[test]
    fn provider_metadata() {
        assert_eq!(StartvProvider.id(), "startv");
        assert_eq!(StartvProvider.name(), "Star TV");
        assert_eq!(StartvProvider.priority(), 4);
        assert!(StartvProvider.supports_series());
    }

    #[test]
    fn catalog_html_and_search() {
        let entries = parse_catalog_html(DIZI_HTML);
        assert_eq!(entries.len(), 3);
        assert_eq!(
            entries[0].series_id.as_deref(),
            Some("66e4852f0a0e0bf4d45f8c60")
        );
        assert_eq!(entries[1].item.title, "Behzat Ç.");

        let items: Vec<MediaItem> = entries.iter().map(|e| e.item.clone()).collect();
        assert_cards(&items, 3);
        assert_eq!(count_of(&items, MediaType::Series), 3);
        assert_has_title(&items, "Sahipsizler");

        let hits = search_catalog(&entries, "behzat c");
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].title, "Behzat Ç.");

        let hits_tr = search_catalog(&entries, "cirkin");
        assert_eq!(hits_tr.len(), 1);
        assert_eq!(hits_tr[0].title, "Çirkin");

        assert!(search_catalog(&entries, "   ").is_empty());
        assert!(search_catalog(&entries, "olmayan-dizi").is_empty());
    }

    #[test]
    fn catalog_api_fallback_orders_by_order_no() {
        let json = r#"{"count":0,"items":[
            {"_id":"6538d9e9f7378a107c205f93","name":"Behzat Ç.","slug":"behzat-c","url":"/dizi/behzat-c","orderNo":20,"poster":{"fullPath":"/images/behzat.jpg"}},
            {"_id":"66e4852f0a0e0bf4d45f8c60","name":"Sahipsizler","slug":"sahipsizler","url":"/dizi/sahipsizler","orderNo":8,"poster":{"fullPath":"/images/sahip.jpg"}}
        ]}"#;
        let entries = parse_catalog_api(json);
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[0].item.title, "Sahipsizler");
        assert_eq!(
            entries[0].item.poster,
            "https://media.startv.com.tr/star-tv/images/sahip.jpg"
        );
        assert_eq!(entries[1].item.title, "Behzat Ç.");
    }

    #[test]
    fn detail_meta_and_episodes_api_and_html_fallback() {
        let entries = parse_catalog_html(DIZI_HTML);
        let cached = find_in_catalog(&entries, "https://www.startv.com.tr/dizi/behzat-c");
        let detail_html = r#"<html><head>
            <meta property="og:title" content="Behzat Ç. İzle | Star TV" />
            <meta property="og:image" content="https://media.startv.com.tr/star-tv/images/logopic.jpg?height=160" />
            <meta name="description" content="Behzat Ç. dizisi &amp; bölümleri Star TV&#x27;de!" />
            <script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"TVSeries","datePublished":"2018-06-19T16:46:35.123Z"}]}</script>
        </head><body>
            <h1>Behzat Ç.</h1>
            <script>self.__next_f.push([1,"{\"tvSeriesId\":\"6538d9e9f7378a107c205f93\"}"])</script>
        </body></html>"#;

        let (item, sid) = parse_detail_meta(
            detail_html,
            "https://www.startv.com.tr/dizi/behzat-c",
            "behzat-c",
            cached.as_ref(),
        );
        assert_eq!(item.title, "Behzat Ç.");
        assert_eq!(
            item.poster,
            "https://media.startv.com.tr/star-tv/images/behzat.jpg?width=340"
        );
        assert_eq!(item.year.as_deref(), Some("2018"));
        assert_eq!(
            item.description.as_deref(),
            Some("Behzat Ç. dizisi & bölümleri Star TV'de!")
        );
        assert_eq!(sid.as_deref(), Some("6538d9e9f7378a107c205f93"));

        let api_json = r#"{"count":0,"items":[
            {"title":"39. Bölüm","slug":"39-bolum","url":"/dizi/behzat-c/bolumler/39-bolum","seasonNo":2,"episodeNo":39},
            {"title":"2. Bölüm","slug":"2-bolum","url":"/dizi/behzat-c/bolumler/2-bolum","seasonNo":1,"episodeNo":2},
            {"title":"1. Bölüm","slug":"1-bolum","url":"/dizi/behzat-c/bolumler/1-bolum","seasonNo":1,"episodeNo":1}
        ]}"#;
        let eps = parse_episodes_api(api_json, "behzat-c");
        assert_episodes(&eps);
        assert_eq!(eps.len(), 3);
        assert_eq!((eps[0].season, eps[0].episode), (1, 1));
        assert_eq!(
            eps[0].url,
            "https://www.startv.com.tr/dizi/behzat-c/bolumler/1-bolum"
        );
        assert_eq!((eps[2].season, eps[2].episode), (2, 39));

        let bolumler_html = r#"<html><body>
            <a href="/dizi/behzat-c/bolumler/2-bolum"><h3>2. Bölüm</h3></a>
            <a href="/dizi/behzat-c/bolumler/1-bolum"><h3>1. Bölüm</h3></a>
            <a href="/dizi/other/bolumler/9-bolum"><h3>9. Bölüm</h3></a>
        </body></html>"#;
        let fallback_eps = parse_episodes_html(bolumler_html, "behzat-c");
        assert_episodes(&fallback_eps);
        assert_eq!(fallback_eps.len(), 2);
        assert_eq!(fallback_eps[0].episode, 1);
        assert_eq!(fallback_eps[1].episode, 2);
    }

    #[test]
    fn reference_id_and_video_info_parsing() {
        let ep_html = r#"<html><body>
            <script>self.__next_f.push([1,"{\"referenceId\":\"99999\",\"title\":\"50. Bölüm\",\"slug\":\"50-bolum\"}"])</script>
            <script>self.__next_f.push([1,"{\"videoId\":\"1028974\",\"referenceId\":\"69a7ccbc604a1fbc5d83ea96\",\"title\":\"51. Bö"])</script><script>self.__next_f.push([1,"lüm\",\"slug\":\"51-bolum\"}"])</script>
        </body></html>"#;

        assert_eq!(
            extract_reference_id(ep_html, Some("51-bolum")).as_deref(),
            Some("69a7ccbc604a1fbc5d83ea96")
        );
        assert_eq!(
            extract_reference_id(ep_html, Some("missing")).as_deref(),
            Some("99999")
        );
        assert_eq!(
            format_dyg_reference_id("69a7ccbc604a1fbc5d83ea96"),
            "StarTv_69a7ccbc604a1fbc5d83ea96"
        );
        assert_eq!(format_dyg_reference_id("StarTv_30376"), "StarTv_30376");

        let info_json = r#"{"data":{"hls_link":null,"flavors":{
            "hls":"https://startv-p3.mncdn.com/smil:test.smil/playlist.m3u8?st=abc&e=123",
            "hds":"http://startv-p2.mncdn.com/delivery/playlist.m3u8?st=xyz",
            "0":{"file_url_1":"https://startv-p3.mncdn.com/smil:test.smil/playlist.m3u8?st=abc&e=123"}
        }}}"#;
        let res = parse_video_info(info_json).unwrap();
        assert!(res.is_hls);
        assert_eq!(
            res.stream_url,
            "https://startv-p3.mncdn.com/smil:test.smil/playlist.m3u8?st=abc&e=123"
        );
        assert_eq!(res.referer, "https://www.startv.com.tr/");
        assert_eq!(res.sources.len(), 1);
        assert!(parse_video_info(r#"{"data":{"flavors":{}}}"#).is_none());
    }

    #[tokio::test]
    #[ignore = "canlı site, yalnız Türkiye'den"]
    async fn live_startv_sahipsizler() {
        let popular = StartvProvider.get_popular().await;
        assert_cards(&popular, 10);

        let found = StartvProvider.search("sahipsizler").await;
        assert_has_title(&found, "Sahipsizler");
        let first = found.first().expect("arama boş").clone();
        assert!(is_abs_url(&first.poster), "katalog afişi boş");

        let details = StartvProvider
            .get_details(&first.url)
            .await
            .expect("ayrıntı yok");
        assert!(is_abs_url(&details.poster), "ayrıntı afişi boş");
        assert_episodes(&details.episodes);

        let last_ep = details.episodes.last().expect("bölüm yok");
        let stream = StartvProvider
            .extract_stream(&last_ep.url)
            .await
            .expect("akış yok");
        assert!(stream.is_hls, "HLS bekleniyor");
        assert!(is_abs_url(&stream.stream_url), "akış adresi geçersiz");

        let resp = net::client()
            .get(&stream.stream_url)
            .header(reqwest::header::REFERER, &stream.referer)
            .send()
            .await
            .expect("HLS isteği başarısız");
        assert_eq!(
            resp.status(),
            reqwest::StatusCode::OK,
            "HLS HTTP 200 dönmedi: {}",
            resp.status()
        );
        let body = resp.text().await.expect("HLS gövdesi okunamadı");
        assert!(
            body.trim_start().starts_with("#EXTM3U"),
            "HLS #EXTM3U ile başlamıyor: {:?}",
            &body[..body.len().min(120)]
        );

        println!(
            "Star TV: {} popüler, '{}' için {} bölüm; son bölüm ({}) HLS OK (#EXTM3U, {} bayt): {}",
            popular.len(),
            details.title,
            details.episodes.len(),
            last_ep.title,
            body.len(),
            stream.stream_url
        );
    }
}
