//! teve2 (`tv2.com.tr`): yasal, ücretsiz yerli diziler.
//!
//! - Katalog / popüler / arama: `/diziler` (güncel + öne çıkan arşiv) ve
//!   `/diziler/arsiv?page=1..N` (`a.program-box`, `a.thumbnail`) bellekte TTL
//!   ile önbelleğe alınır; arama haber/klip gürültüsü olmadan yalnız diziler
//!   üzerinde çalışır.
//! - Dizi ayrıntısı ve bölümler: `/diziler/{guncel|arsiv}/{slug}` (başlık, afiş,
//!   özet) + `/diziler/guncel/{slug}/bolumler` (sayfalama `?page={P}`, gerekirse
//!   `activeSeasonNumber={S}`, bölüm kartları `a.thumbnail[href*='/bolumler/']`).
//! - Oynatma: bölüm sayfasındaki JSON-LD `contentUrl` (`tv2vod.duhnet.tv`
//!   sonrasında eksik `/` varsa düzeltilir veya görece yol `MediaCdnDomainUrl` /
//!   `https://tv2vod.duhnet.tv` ile tamamlanır), `Referer: https://www.tv2.com.tr/`.

use std::collections::{HashMap, HashSet};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use futures::stream::{self, StreamExt};
use once_cell::sync::Lazy;
use regex::Regex;
use url::Url;

use super::common::*;
use super::trait_def::MediaProvider;
use crate::models::{EpisodeItem, MediaItem, MediaType, StreamResult, StreamVariant};
use crate::net;

const BASE: &str = "https://www.tv2.com.tr";
const VOD_CDN: &str = "https://tv2vod.duhnet.tv";
const NAME: &str = "teve2";
const CATALOG_TTL: Duration = Duration::from_secs(6 * 60 * 60);
const FETCH_CONCURRENCY: usize = 8;
const MAX_ARCHIVE_PAGES: u32 = 20;
const MAX_PAGES_PER_SEASON: u32 = 50;
const POPULAR_LIMIT: usize = 40;
const SEARCH_LIMIT: usize = 20;

static RE_SEASON_NUM: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?i)(?:^|[?&])activeSeasonNumber=(\d+)").unwrap());
static RE_PAGE_NUM: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)(?:^|[?&])page=(\d+)").unwrap());
static RE_EP_TITLE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?i)(\d+)\s*\.?\s*b[oö]l[uü]m").unwrap());
static RE_EP_URL: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?i)(?:^|[-/])(\d+)-bolum(?:[/?#]|$)").unwrap());
static RE_CONTENT_URL: Lazy<Regex> =
    Lazy::new(|| Regex::new(r#"(?i)"contentUrl"\s*:\s*"([^"]+)""#).unwrap());
static RE_MEDIA_CDN: Lazy<Regex> =
    Lazy::new(|| Regex::new(r#"MediaCdnDomainUrl\s*[:=]\s*["']([^"']+)["']"#).unwrap());
static RE_DUHNET_MISSING_SLASH: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?i)^(https?://[a-z0-9.-]*duhnet\.tv)([^/:?#.].*)$").unwrap());
static RE_DIRECT_M3U8: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r#"(?i)(https?://[a-z0-9.-]*duhnet\.tv[^"'\s<>]+\.m3u8[^"'\s<>]*)"#).unwrap()
});
static RE_SITE_SUFFIX: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?i)\s*[-|]\s*(?:teve2|tv2)\s*$").unwrap());
static RE_BG_URL: Lazy<Regex> =
    Lazy::new(|| Regex::new(r#"(?i)url\(\s*['"]?([^'")\s]+)['"]?\s*\)"#).unwrap());

type CatalogCache = Option<(Instant, Vec<MediaItem>)>;
static CATALOG: Lazy<Mutex<CatalogCache>> = Lazy::new(|| Mutex::new(None));

pub struct Tv2Provider;

fn collapse_ws(s: &str) -> String {
    net::decode_entities(s)
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn is_tv2_host(host: &str) -> bool {
    matches!(
        host.to_ascii_lowercase().as_str(),
        "www.tv2.com.tr" | "tv2.com.tr" | "www.teve2.com.tr" | "teve2.com.tr"
    )
}

fn parse_series_segments(raw: &str) -> Option<(String, String, usize)> {
    let abs = net::absolute_url(raw, BASE);
    let parsed = Url::parse(&abs).ok()?;
    let host = parsed.host_str()?;
    if !is_tv2_host(host) {
        return None;
    }
    let segs: Vec<&str> = parsed
        .path()
        .trim_matches('/')
        .split('/')
        .filter(|s| !s.is_empty())
        .collect();
    if segs.len() < 3 || !segs[0].eq_ignore_ascii_case("diziler") {
        return None;
    }
    let section = segs[1].to_ascii_lowercase();
    if section != "guncel" && section != "arsiv" {
        return None;
    }
    let slug = segs[2];
    if slug.is_empty() || slug.contains('.') {
        return None;
    }
    Some((section, slug.to_string(), segs.len()))
}

fn canonical_series_url(raw: &str) -> Option<(String, String)> {
    let (section, slug, depth) = parse_series_segments(raw)?;
    if depth != 3 {
        return None;
    }
    Some((format!("{BASE}/diziler/{section}/{slug}"), slug))
}

fn series_root_from_any_url(raw: &str) -> Option<(String, String)> {
    let (section, slug, _) = parse_series_segments(raw)?;
    Some((format!("{BASE}/diziler/{section}/{slug}"), slug))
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

fn noscript_img_attr(el: &scraper::ElementRef<'_>) -> (String, String) {
    for ns in el.select(&sel("noscript")) {
        let inner = ns.text().collect::<String>();
        if inner.trim().is_empty() {
            continue;
        }
        let frag = scraper::Html::parse_fragment(&inner);
        for img in frag.select(&sel("img")) {
            let src = net::get_image_src(&img, BASE);
            let alt = collapse_ws(&attr(&img, "alt"));
            if !src.is_empty() || !alt.is_empty() {
                return (src, alt);
            }
        }
    }
    (String::new(), String::new())
}

fn bg_image_url(el: &scraper::ElementRef<'_>) -> String {
    for node in el.select(&sel("[style]")) {
        let style = attr(&node, "style");
        if let Some(cap) = RE_BG_URL.captures(&style) {
            let abs = net::absolute_url(&cap[1], BASE);
            if !abs.is_empty() {
                return abs;
            }
        }
    }
    String::new()
}

fn card_poster(el: &scraper::ElementRef<'_>) -> String {
    for img in el.select(&sel("img")) {
        let src = net::get_image_src(&img, BASE);
        if !src.is_empty() {
            return src;
        }
    }
    let ns = noscript_img_attr(el).0;
    if !ns.is_empty() {
        return ns;
    }
    bg_image_url(el)
}

fn card_title(el: &scraper::ElementRef<'_>) -> String {
    if let Some(title) = first(
        el,
        ".detail-title, .program-card-footer .title, h2.title, h3.title, .title, h2, h3, .caption",
    )
    .map(|n| collapse_ws(&text_of(&n)))
    .filter(|s| !s.is_empty())
    {
        return title;
    }
    for img in el.select(&sel("img")) {
        let alt = collapse_ws(&attr(&img, "alt"));
        if !alt.is_empty() {
            return alt;
        }
    }
    if let Some(title) = first(el, "span.desc-info")
        .map(|n| collapse_ws(&text_of(&n)))
        .filter(|s| !s.is_empty())
    {
        return title;
    }
    let a_title = collapse_ws(&attr(el, "title"));
    if !a_title.is_empty() {
        return a_title;
    }
    noscript_img_attr(el).1
}

fn extract_cards(html: &str, seen_slugs: &mut HashSet<String>) -> Vec<MediaItem> {
    let d = doc(html);
    let mut out = Vec::new();

    // Current series cards on `/diziler` (`.program-card` with CSS background-image).
    for card in d.select(&sel(".program-card")) {
        let Some((url, slug)) = card
            .select(&sel("a[href]"))
            .find_map(|a| canonical_series_url(&attr(&a, "href")))
        else {
            continue;
        };
        let title = card_title(&card);
        if title.is_empty() || !seen_slugs.insert(slug.to_ascii_lowercase()) {
            continue;
        }
        let description = first(&card, ".detail-description")
            .map(|n| collapse_ws(&text_of(&n)))
            .filter(|s| !s.is_empty());
        out.push(MediaItem {
            url,
            title,
            poster: card_poster(&card),
            description,
            media_type: MediaType::Series,
            provider_name: NAME.into(),
            ..Default::default()
        });
    }

    // Archive / thumbnail cards on `/diziler` and `/diziler/arsiv`.
    for a in d.select(&sel("a.thumbnail[href], a.program-box[href]")) {
        let Some((url, slug)) = canonical_series_url(&attr(&a, "href")) else {
            continue;
        };
        let title = card_title(&a);
        if title.is_empty() || !seen_slugs.insert(slug.to_ascii_lowercase()) {
            continue;
        }
        out.push(MediaItem {
            url,
            title,
            poster: card_poster(&a),
            media_type: MediaType::Series,
            provider_name: NAME.into(),
            ..Default::default()
        });
    }
    out
}

fn parse_catalog_pages(pages: &[&str]) -> Vec<MediaItem> {
    let mut seen_slugs = HashSet::new();
    let mut out = Vec::new();
    for html in pages {
        out.extend(extract_cards(html, &mut seen_slugs));
    }
    out
}

fn search_catalog(items: &[MediaItem], query: &str) -> Vec<MediaItem> {
    let q = fold(query);
    let words: Vec<&str> = q.split(' ').filter(|w| !w.is_empty()).collect();
    if words.is_empty() {
        return Vec::new();
    }
    let mut hits: Vec<(u8, usize, usize, &MediaItem)> = items
        .iter()
        .enumerate()
        .filter_map(|(idx, item)| {
            let title_f = fold(&item.title);
            let slug_f = series_root_from_any_url(&item.url)
                .map(|(_, s)| fold(&s.replace('-', " ")))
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

fn cached_catalog_only() -> Option<Vec<MediaItem>> {
    let g = CATALOG.lock().ok()?;
    let (at, list) = g.as_ref()?;
    (at.elapsed() < CATALOG_TTL).then(|| list.clone())
}

fn find_in_catalog(catalog: &[MediaItem], slug: &str) -> Option<MediaItem> {
    catalog
        .iter()
        .find(|item| {
            series_root_from_any_url(&item.url)
                .map(|(_, s)| s.eq_ignore_ascii_case(slug))
                .unwrap_or(false)
        })
        .cloned()
}

fn parse_max_page(html: &str, cap: u32) -> u32 {
    let d = doc(html);
    let mut max_page = 1u32;
    for a in d.select(&sel("a[href*='page=']")) {
        let href = net::decode_entities(&attr(&a, "href"));
        if let Some(cap_re) = RE_PAGE_NUM.captures(&href) {
            if let Ok(p) = cap_re[1].parse::<u32>() {
                if p > max_page {
                    max_page = p.min(cap);
                }
            }
        }
    }
    max_page
}

async fn get_catalog() -> Vec<MediaItem> {
    if let Some(list) = cached_catalog_only() {
        return list;
    }
    let u_main = format!("{BASE}/diziler");
    let u_arch1 = format!("{BASE}/diziler/arsiv");
    let (main_html, arch1_html) = tokio::join!(
        net::get_html(&u_main, Some(BASE)),
        net::get_html(&u_arch1, Some(BASE)),
    );

    let max_arch_page = arch1_html
        .as_deref()
        .map(|h| parse_max_page(h, MAX_ARCHIVE_PAGES))
        .unwrap_or(1);

    let mut extra_pages: Vec<(u32, String)> = if max_arch_page > 1 {
        stream::iter(2..=max_arch_page)
            .map(|p| async move {
                let url = format!("{BASE}/diziler/arsiv?page={p}");
                let html = net::get_html(&url, Some(BASE)).await.unwrap_or_default();
                (p, html)
            })
            .buffer_unordered(FETCH_CONCURRENCY)
            .collect()
            .await
    } else {
        Vec::new()
    };
    extra_pages.sort_by_key(|(p, _)| *p);

    let mut page_refs: Vec<&str> = Vec::new();
    if let Some(ref h) = main_html {
        page_refs.push(h.as_str());
    }
    if let Some(ref h) = arch1_html {
        page_refs.push(h.as_str());
    }
    for (_, h) in &extra_pages {
        if !h.is_empty() {
            page_refs.push(h.as_str());
        }
    }

    let merged = parse_catalog_pages(&page_refs);
    if !merged.is_empty() {
        if let Ok(mut g) = CATALOG.lock() {
            *g = Some((Instant::now(), merged.clone()));
        }
    }
    merged
}

fn clean_meta_title(raw: &str) -> String {
    let collapsed = collapse_ws(raw);
    RE_SITE_SUFFIX.replace(&collapsed, "").trim().to_string()
}

fn parse_series_meta(html: &str, url: &str, cached: Option<&MediaItem>) -> Option<MediaItem> {
    let d = doc(html);
    let title = doc_first(&d, "h1.program-title")
        .or_else(|| doc_first(&d, "h1"))
        .map(|n| clean_meta_title(&text_of(&n)))
        .filter(|s| !s.is_empty())
        .or_else(|| {
            doc_first(&d, "meta[property='og:title']")
                .map(|m| clean_meta_title(&attr(&m, "content")))
                .filter(|s| !s.is_empty())
        })
        .or_else(|| {
            cached
                .map(|c| c.title.trim().to_string())
                .filter(|s| !s.is_empty())
        })?;

    let mut poster = doc_first(&d, "meta[property='og:image']")
        .map(|m| net::absolute_url(&attr(&m, "content"), BASE))
        .unwrap_or_default();
    if poster.is_empty() {
        if let Some(c) = cached {
            poster = c.poster.clone();
        }
    }

    let description = doc_first(&d, "meta[name='description']")
        .or_else(|| doc_first(&d, "meta[property='og:description']"))
        .map(|m| collapse_ws(&attr(&m, "content")))
        .filter(|s| !s.is_empty());

    Some(MediaItem {
        url: url.to_string(),
        title,
        poster,
        description,
        media_type: MediaType::Series,
        provider_name: NAME.into(),
        ..Default::default()
    })
}

fn parse_season_links(html: &str, base_url: &str) -> Vec<(u32, String)> {
    let d = doc(html);
    let mut by_season: HashMap<u32, String> = HashMap::new();
    for a in d.select(&sel("a[href*='activeSeasonNumber=']")) {
        let abs = net::absolute_url(&attr(&a, "href"), base_url);
        if abs.is_empty() {
            continue;
        }
        if let Some(cap) = RE_SEASON_NUM.captures(&abs) {
            if let Ok(season) = cap[1].parse::<u32>() {
                if season >= 1 {
                    by_season.entry(season).or_insert(abs);
                }
            }
        }
    }
    let mut seasons: Vec<(u32, String)> = by_season.into_iter().collect();
    seasons.sort_by_key(|(s, _)| *s);
    seasons
}

fn with_page_param(base_url: &str, page: u32) -> String {
    if let Ok(mut parsed) = Url::parse(base_url) {
        let pairs: Vec<(String, String)> = parsed
            .query_pairs()
            .filter(|(k, _)| !k.eq_ignore_ascii_case("page"))
            .map(|(k, v)| (k.into_owned(), v.into_owned()))
            .collect();
        parsed.query_pairs_mut().clear();
        for (k, v) in pairs {
            parsed.query_pairs_mut().append_pair(&k, &v);
        }
        parsed
            .query_pairs_mut()
            .append_pair("page", &page.to_string());
        return parsed.into();
    }
    if base_url.contains('?') {
        format!("{base_url}&page={page}")
    } else {
        format!("{base_url}?page={page}")
    }
}

fn parse_episode_cards(html: &str) -> Vec<(String, String)> {
    let d = doc(html);
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    let mut cards: Vec<_> = d.select(&sel("a.thumbnail[href*='/bolumler/']")).collect();
    if cards.is_empty() {
        cards = d.select(&sel("a[href*='/bolumler/']")).collect();
    }
    for a in cards {
        let href = net::absolute_url(&attr(&a, "href"), BASE);
        if href.is_empty() || !href.contains("/bolumler/") {
            continue;
        }
        // Skip links pointing to the `/bolumler` listing root itself.
        let path = Url::parse(&href)
            .map(|u| u.path().trim_end_matches('/').to_string())
            .unwrap_or_default();
        if path.ends_with("/bolumler") {
            continue;
        }
        let title = first(&a, ".desc-info, h3.title, .caption .title, .title")
            .map(|n| collapse_ws(&text_of(&n)))
            .filter(|s| !s.is_empty())
            .or_else(|| {
                first(&a, "img")
                    .map(|img| collapse_ws(&attr(&img, "alt")))
                    .filter(|s| !s.is_empty())
            })
            .or_else(|| {
                let (_, alt) = noscript_img_attr(&a);
                (!alt.is_empty()).then_some(alt)
            })
            .unwrap_or_else(|| collapse_ws(&text_of(&a)));
        if title.is_empty() || !seen.insert(href.to_ascii_lowercase()) {
            continue;
        }
        out.push((href, title));
    }
    out
}

fn extract_episode_number(title: &str, url: &str) -> Option<u32> {
    if let Some(cap) = RE_EP_TITLE.captures(title) {
        if let Ok(n) = cap[1].parse::<u32>() {
            if n >= 1 {
                return Some(n);
            }
        }
    }
    let lower = title.to_lowercase();
    if lower.contains("ilk bölüm") || lower.contains("ilk bolum") || lower.contains("i̇lk bölüm")
    {
        return Some(1);
    }
    if let Some(cap) = RE_EP_URL.captures(url) {
        if let Ok(n) = cap[1].parse::<u32>() {
            if n >= 1 {
                return Some(n);
            }
        }
    }
    None
}

fn build_season_episodes(
    season: u32,
    pages: Vec<Vec<(String, String)>>,
    newest_first: bool,
) -> Vec<EpisodeItem> {
    let mut ordered: Vec<(String, String)> = pages.into_iter().flatten().collect();
    if newest_first {
        ordered.reverse();
    }

    let mut seen_urls = HashSet::new();
    let mut used_nums = HashSet::new();
    let mut next_fallback = 1u32;
    let mut episodes = Vec::new();

    for (url, title) in ordered {
        if !seen_urls.insert(url.to_ascii_lowercase()) {
            continue;
        }
        let parsed = extract_episode_number(&title, &url);
        let ep_num = match parsed {
            Some(n) if n >= 1 && used_nums.insert(n) => {
                next_fallback = next_fallback.max(n + 1);
                n
            }
            _ => {
                while !used_nums.insert(next_fallback) {
                    next_fallback += 1;
                }
                let n = next_fallback;
                next_fallback += 1;
                n
            }
        };
        episodes.push(EpisodeItem {
            title,
            url,
            season,
            episode: ep_num,
        });
    }
    episodes
}

fn normalize_stream_url(raw: &str, cdn_base: &str) -> Option<String> {
    let unescaped = raw.replace("\\/", "/");
    let trimmed = unescaped.trim();
    if trimmed.is_empty() {
        return None;
    }
    // teve2 JSON-LD frequently omits the `/` after `tv2vod.duhnet.tv`, e.g.
    // `https://tv2vod.duhnet.tvS1/HLS_VOD/f385_3157/index.m3u8`.
    let fixed = RE_DUHNET_MISSING_SLASH
        .replace(trimmed, "$1/$2")
        .into_owned();
    let resolved = if fixed.starts_with("http://") || fixed.starts_with("https://") {
        fixed
    } else {
        net::absolute_url(&fixed, cdn_base)
    };
    if resolved.starts_with("http://") || resolved.starts_with("https://") {
        Some(resolved)
    } else {
        None
    }
}

fn parse_stream_url(html: &str) -> Option<String> {
    let cdn_base = RE_MEDIA_CDN
        .captures(html)
        .map(|c| c[1].replace("\\/", "/"))
        .filter(|u| u.starts_with("http://") || u.starts_with("https://"))
        .unwrap_or_else(|| VOD_CDN.to_string());

    if let Some(raw) = RE_CONTENT_URL.captures(html).map(|c| c[1].to_string()) {
        if let Some(resolved) = normalize_stream_url(&raw, &cdn_base) {
            return Some(resolved);
        }
    }
    if let Some(raw) = RE_DIRECT_M3U8.captures(html).map(|c| c[1].to_string()) {
        return normalize_stream_url(&raw, &cdn_base);
    }
    None
}

async fn fetch_season_all_pages(season: u32, first_url: String) -> Vec<EpisodeItem> {
    let Some(first_html) = net::get_html(&first_url, Some(BASE)).await else {
        return Vec::new();
    };
    fetch_remaining_season_pages(season, &first_url, &first_html).await
}

async fn fetch_remaining_season_pages(
    season: u32,
    base_season_url: &str,
    first_html: &str,
) -> Vec<EpisodeItem> {
    let page1 = parse_episode_cards(first_html);
    let max_page = parse_max_page(first_html, MAX_PAGES_PER_SEASON);
    let newest_first = first_html.to_ascii_lowercase().contains("startdate desc");
    let mut pages = vec![page1];

    if max_page > 1 {
        let extra_urls: Vec<(u32, String)> = (2..=max_page)
            .map(|p| (p, with_page_param(base_season_url, p)))
            .collect();
        let mut fetched: Vec<(u32, Vec<(String, String)>)> = stream::iter(extra_urls)
            .map(|(p, url)| async move {
                let cards = net::get_html(&url, Some(BASE))
                    .await
                    .map(|h| parse_episode_cards(&h))
                    .unwrap_or_default();
                (p, cards)
            })
            .buffer_unordered(FETCH_CONCURRENCY)
            .collect()
            .await;
        fetched.sort_by_key(|(p, _)| *p);
        pages.extend(fetched.into_iter().map(|(_, cards)| cards));
    }

    build_season_episodes(season, pages, newest_first)
}

#[async_trait::async_trait]
impl MediaProvider for Tv2Provider {
    fn id(&self) -> &'static str {
        "tv2"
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
            .collect()
    }

    async fn get_details(&self, url: &str) -> Option<MediaItem> {
        let (series_url, slug) = series_root_from_any_url(url)?;
        let guncel_bolumler_url = format!("{BASE}/diziler/guncel/{slug}/bolumler");
        let cached = cached_catalog_only().and_then(|c| find_in_catalog(&c, &slug));

        let (detail_html, bolumler_html) = tokio::join!(
            net::get_html(&series_url, Some(BASE)),
            net::get_html(&guncel_bolumler_url, Some(BASE)),
        );

        let mut item = parse_series_meta(&detail_html?, &series_url, cached.as_ref())?;

        let mut chosen_bolumler = (guncel_bolumler_url, bolumler_html);
        let has_cards = chosen_bolumler
            .1
            .as_deref()
            .is_some_and(|h| !parse_episode_cards(h).is_empty());
        let alt_bolumler_url = format!("{series_url}/bolumler");
        if !has_cards && alt_bolumler_url != chosen_bolumler.0 {
            if let Some(alt_html) = net::get_html(&alt_bolumler_url, Some(BASE)).await {
                if !parse_episode_cards(&alt_html).is_empty() {
                    chosen_bolumler = (alt_bolumler_url, Some(alt_html));
                }
            }
        }

        if let (episodes_url, Some(b_html)) = chosen_bolumler {
            let seasons = parse_season_links(&b_html, &episodes_url);
            let mut episodes = if seasons.is_empty() {
                fetch_remaining_season_pages(1, &episodes_url, &b_html).await
            } else {
                stream::iter(seasons)
                    .map(|(s, s_url)| fetch_season_all_pages(s, s_url))
                    .buffer_unordered(FETCH_CONCURRENCY)
                    .collect::<Vec<_>>()
                    .await
                    .into_iter()
                    .flatten()
                    .collect()
            };
            episodes.sort_by_key(|e| (e.season, e.episode));
            item.episodes = episodes;
        }
        Some(item)
    }

    async fn extract_stream(&self, url: &str) -> Option<StreamResult> {
        let mut html = net::get_html(url, Some(BASE)).await?;
        if parse_stream_url(&html).is_none() && !url.contains("/bolumler/") {
            let (_, slug) = series_root_from_any_url(url)?;
            let bolumler_url = format!("{BASE}/diziler/guncel/{slug}/bolumler");
            let b_html = net::get_html(&bolumler_url, Some(BASE)).await?;
            let (first_ep, _) = parse_episode_cards(&b_html).into_iter().next()?;
            html = net::get_html(&first_ep, Some(&bolumler_url)).await?;
        }
        let stream_url = parse_stream_url(&html)?;
        build_result(vec![StreamVariant {
            label: NAME.into(),
            stream_url: stream_url.clone(),
            referer: format!("{BASE}/"),
            quality: "HLS".into(),
            is_hls: guess_is_hls(&stream_url),
            subtitles: Vec::new(),
        }])
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn catalog_parses_guncel_and_arsiv_and_dedupes_by_slug() {
        let diziler = r#"
        <html><body>
            <div class="col-md-3 program-card">
                <div class="program-image" style="background-image: url(https://image.tv2.com.tr/i/tv2/100/265x378/arka.jpg);">
                    <div class="program-detail">
                        <a href="/diziler/guncel/arka-sokaklar"><div class="detail-title">Arka Sokaklar</div></a>
                        <div class="detail-description">Yüzyıllara meydan okuyan bir şehir.</div>
                        <a href="/diziler/guncel/arka-sokaklar"><div class="detail-button">Detay</div></a>
                    </div>
                </div>
                <div class="program-card-footer">
                    <a href="/diziler/guncel/arka-sokaklar"><div class="title">Arka Sokaklar</div></a>
                </div>
            </div>
            <!-- <a href="/diziler/guncel/arka-sokaklar" class="program-box">commented out</a> -->
            <a href="/diziler/guncel/kanit" class="program-box">
                <div class="program-area">
                    <noscript><img src="https://image.tv2.com.tr/i/tv2/100/577x259/kanit.jpg" alt="Kan&#x131;t" /></noscript>
                </div>
            </a>
            <a href="/diziler/arsiv/yargi" class="swiper-slide item thumbnail">
                <div class="image-area">
                    <img data-src="https://image.tv2.com.tr/i/tv2/100/265x199/yargi.jpg" alt="Yarg&#x131;" />
                </div>
                <div class="desc-wrapper"><span class="desc-info">Yarg&#x131;</span></div>
            </a>
            <a href="/diziler/arsiv" class="thumbnail">
                <img src="https://image.tv2.com.tr/ignore.jpg" alt="Arşiv" />
            </a>
        </body></html>
        "#;
        let arsiv = r#"
        <html><body>
            <a href="/diziler/arsiv/yargi" class="thumbnail">
                <img data-src="https://image.tv2.com.tr/dup.jpg" alt="Yargı" />
                <span class="desc-info">Yargı</span>
            </a>
            <a href="/diziler/arsiv/asi" class="thumbnail">
                <div class="image-area">
                    <img data-src="https://image.tv2.com.tr/i/tv2/100/277x158/asi.jpg" alt="Asi" />
                </div>
                <div class="desc-wrapper"><span class="desc-info">Asi</span></div>
            </a>
        </body></html>
        "#;

        let items = parse_catalog_pages(&[diziler, arsiv]);
        assert_eq!(items.len(), 4);
        assert_eq!(items[0].title, "Arka Sokaklar");
        assert_eq!(
            items[0].url,
            "https://www.tv2.com.tr/diziler/guncel/arka-sokaklar"
        );
        assert_eq!(
            items[0].poster,
            "https://image.tv2.com.tr/i/tv2/100/265x378/arka.jpg"
        );
        assert_eq!(items[0].media_type, MediaType::Series);
        assert_eq!(items[0].provider_name, "teve2");
        assert_eq!(items[1].title, "Kanıt");
        assert_eq!(items[2].title, "Yargı");
        assert_eq!(items[3].title, "Asi");
        assert_eq!(items[3].url, "https://www.tv2.com.tr/diziler/arsiv/asi");
    }

    #[test]
    fn search_catalog_handles_turkish_folding_and_ranking() {
        let items = vec![
            MediaItem {
                title: "Arka Sokaklar".into(),
                url: "https://www.tv2.com.tr/diziler/guncel/arka-sokaklar".into(),
                media_type: MediaType::Series,
                provider_name: NAME.into(),
                ..Default::default()
            },
            MediaItem {
                title: "Kanıt".into(),
                url: "https://www.tv2.com.tr/diziler/guncel/kanit".into(),
                media_type: MediaType::Series,
                provider_name: NAME.into(),
                ..Default::default()
            },
            MediaItem {
                title: "Kanıt: Ateş Üstünde".into(),
                url: "https://www.tv2.com.tr/diziler/arsiv/kanit-ates-ustunde".into(),
                media_type: MediaType::Series,
                provider_name: NAME.into(),
                ..Default::default()
            },
            MediaItem {
                title: "Güneşi Beklerken".into(),
                url: "https://www.tv2.com.tr/diziler/arsiv/gunesi-beklerken".into(),
                media_type: MediaType::Series,
                provider_name: NAME.into(),
                ..Default::default()
            },
        ];

        let res = search_catalog(&items, "kanit");
        assert_eq!(res.len(), 2);
        assert_eq!(res[0].title, "Kanıt");
        assert_eq!(res[1].title, "Kanıt: Ateş Üstünde");

        let res_tr = search_catalog(&items, "GUNESI BEKLERKEN");
        assert_eq!(res_tr.len(), 1);
        assert_eq!(res_tr[0].title, "Güneşi Beklerken");

        assert!(search_catalog(&items, "   ").is_empty());
    }

    #[test]
    fn details_pagination_and_episode_ordering() {
        let detail_html = r#"
        <html>
        <head>
            <meta property="og:title" content="Arka Sokaklar" />
            <meta property="og:image" content="https://image.tv2.com.tr/i/tv2/100/1200x630/arka.jpg" />
            <meta name="description" content="&#x130;stanbul sokaklar&#x131;nda g&#xF6;rev yapan ekip." />
        </head>
        <body></body>
        </html>
        "#;
        let meta = parse_series_meta(
            detail_html,
            "https://www.tv2.com.tr/diziler/guncel/arka-sokaklar",
            None,
        )
        .unwrap();
        assert_eq!(meta.title, "Arka Sokaklar");
        assert_eq!(
            meta.poster,
            "https://image.tv2.com.tr/i/tv2/100/1200x630/arka.jpg"
        );
        assert_eq!(
            meta.description.as_deref(),
            Some("İstanbul sokaklarında görev yapan ekip.")
        );

        let page1 = r#"
        <html><body>
            <ul class="pagination-numbers">
                <li><a href="?page=1&amp;orderby=StartDate asc">1</a></li>
                <li><a href="?page=2&amp;orderby=StartDate asc">2</a></li>
                <li><a href="?page=16&amp;orderby=StartDate asc">16</a></li>
            </ul>
            <a href="/diziler/guncel/arka-sokaklar/bolumler" class="nav-link">Bölümler</a>
            <a href="/diziler/guncel/arka-sokaklar/bolumler/arka-sokaklar-1-bolum" class="thumbnail">
                <div class="image-area"><img data-src="https://image.tv2.com.tr/ep1.jpg" alt="Arka Sokaklar 1. Bölüm" /></div>
                <div class="desc-wrapper"><span class="desc-info"> Arka Sokaklar 1. B&#xF6;l&#xFC;m </span></div>
            </a>
            <a href="/diziler/guncel/arka-sokaklar/bolumler/arka-sokaklar-2-bolum" class="thumbnail">
                <div class="image-area"><img data-src="https://image.tv2.com.tr/ep2.jpg" alt="Arka Sokaklar 2. Bölüm" /></div>
                <div class="desc-wrapper"><span class="desc-info"> Arka Sokaklar 2. B&#xF6;l&#xFC;m </span></div>
            </a>
        </body></html>
        "#;
        let page2 = r#"
        <html><body>
            <a href="/diziler/guncel/arka-sokaklar/bolumler/174-bolum" class="thumbnail">
                <div class="image-area"><img data-src="https://image.tv2.com.tr/ep174.jpg" alt="174. Bölüm" /></div>
                <div class="desc-wrapper"><span class="desc-info">174. B&#xF6;l&#xFC;m</span></div>
            </a>
        </body></html>
        "#;

        assert_eq!(parse_max_page(page1, MAX_PAGES_PER_SEASON), 16);
        assert_eq!(
            with_page_param(
                "https://www.tv2.com.tr/diziler/guncel/arka-sokaklar/bolumler",
                2
            ),
            "https://www.tv2.com.tr/diziler/guncel/arka-sokaklar/bolumler?page=2"
        );

        let eps = build_season_episodes(
            1,
            vec![parse_episode_cards(page1), parse_episode_cards(page2)],
            false,
        );
        assert_eq!(eps.len(), 3);
        assert_eq!((eps[0].season, eps[0].episode), (1, 1));
        assert_eq!(eps[0].title, "Arka Sokaklar 1. Bölüm");
        assert_eq!((eps[1].season, eps[1].episode), (1, 2));
        assert_eq!((eps[2].season, eps[2].episode), (1, 174));
    }

    #[test]
    fn stream_extraction_fixes_missing_slash_and_handles_valid_and_relative_urls() {
        let missing_slash_ep = r#"
        <script type="application/ld+json">
        {
            "@type": "VideoObject",
            "contentUrl": "https://tv2vod.duhnet.tvS1/HLS_VOD/f385_3157/index.m3u8"
        }
        </script>
        "#;
        assert_eq!(
            parse_stream_url(missing_slash_ep).as_deref(),
            Some("https://tv2vod.duhnet.tv/S1/HLS_VOD/f385_3157/index.m3u8")
        );

        let valid_ep = r#"
        <script type="application/ld+json">
        {
            "@type": "VideoObject",
            "contentUrl": "https://tv2vod.duhnet.tv/S2/HLS_VOD/12921_ee72/index.m3u8"
        }
        </script>
        "#;
        assert_eq!(
            parse_stream_url(valid_ep).as_deref(),
            Some("https://tv2vod.duhnet.tv/S2/HLS_VOD/12921_ee72/index.m3u8")
        );

        let relative_ep = r#"
        <script>
        globals.Configuration = { MediaCdnDomainUrl: "https://tv2vod.duhnet.tv" };
        </script>
        <script type="application/ld+json">
        {
            "@type": "VideoObject",
            "contentUrl": "S2/HLS_VOD/10962_5b65/index.m3u8"
        }
        </script>
        "#;
        assert_eq!(
            parse_stream_url(relative_ep).as_deref(),
            Some("https://tv2vod.duhnet.tv/S2/HLS_VOD/10962_5b65/index.m3u8")
        );

        assert!(parse_stream_url("<html><body>no video</body></html>").is_none());
    }

    #[test]
    fn series_root_parses_guncel_arsiv_and_episode_urls() {
        assert_eq!(
            series_root_from_any_url(
                "https://www.tv2.com.tr/diziler/guncel/arka-sokaklar/bolumler/arka-sokaklar-1-bolum"
            ),
            Some((
                "https://www.tv2.com.tr/diziler/guncel/arka-sokaklar".to_string(),
                "arka-sokaklar".to_string(),
            ))
        );
        assert_eq!(
            series_root_from_any_url("https://teve2.com.tr/diziler/arsiv/asi"),
            Some((
                "https://www.tv2.com.tr/diziler/arsiv/asi".to_string(),
                "asi".to_string(),
            ))
        );
        assert!(series_root_from_any_url("https://www.tv2.com.tr/diziler/arsiv").is_none());
    }

    #[tokio::test]
    #[ignore = "canlı teve2 sitesi üzerinden doğrulama"]
    async fn live_tv2_popular_search_details_and_stream() {
        let popular = Tv2Provider.get_popular().await;
        println!(
            "popüler ({}): {:?}",
            popular.len(),
            popular
                .iter()
                .take(5)
                .map(|i| (&i.title, &i.url))
                .collect::<Vec<_>>()
        );
        assert!(!popular.is_empty(), "popüler dizi listesi boş");

        let found = Tv2Provider.search("arka sokaklar").await;
        let first = found
            .iter()
            .find(|i| i.url.ends_with("/arka-sokaklar"))
            .or_else(|| found.first())
            .expect("arama sonucu boş")
            .clone();

        let details = Tv2Provider
            .get_details(&first.url)
            .await
            .expect("dizi ayrıntısı yok");
        assert!(!details.episodes.is_empty(), "bölüm listesi boş");

        let ep = details.episodes.first().expect("ilk bölüm yok");
        let stream = Tv2Provider
            .extract_stream(&ep.url)
            .await
            .expect("akış çıkarılamadı");
        assert!(stream.is_hls);
        assert!(stream.stream_url.contains(".m3u8"));
        assert_eq!(stream.referer, "https://www.tv2.com.tr/");

        let resp = net::client()
            .get(&stream.stream_url)
            .header(reqwest::header::REFERER, &stream.referer)
            .send()
            .await
            .expect("HLS isteği başarısız");
        assert_eq!(resp.status(), reqwest::StatusCode::OK);
        let body = resp.text().await.expect("HLS gövdesi okunamadı");
        assert!(
            body.trim_start().starts_with("#EXTM3U"),
            "beklenen #EXTM3U yok: {}",
            &body[..body.len().min(120)]
        );

        println!(
            "popüler: {}, arama: {}, bulunan: {} ({} bölüm) -> {} (HTTP 200 #EXTM3U)",
            popular.len(),
            found.len(),
            details.title,
            details.episodes.len(),
            stream.stream_url
        );
    }
}
