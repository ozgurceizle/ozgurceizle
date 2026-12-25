//! TV8: yasal, ücretsiz yerli diziler, yarışmalar ve programlar.
//!
//! - Popüler / katalog: `/diziler` ve `/programlar` sayfalarındaki
//!   `article.now-program-thumb` kartları birleştirilir (öncelik dizilerde).
//! - Arama: `/arama?q={sorgu}` sayfasındaki `PROGRAMLAR` kartları okunur;
//!   program eşleşmesi yoksa `VİDEOLAR & BÖLÜMLER` kartlarından ilgili yapımlar çıkarılır.
//! - Dizi / program ayrıntısı ve bölümler: `/{slug}` (meta veriler ve en güncel tam bölümler)
//!   ile `/{slug}/tum-bolumler` (`?page=1..N`) birleştirilir; tanıtım/fragman ve engelsiz
//!   kopyalar tam bölümler varsa elenir.
//! - Oynatma: bölüm HTML'indeki `playerSettings.src` (`hls` / `mp4`), `meta[property="og:video"]`,
//!   `<noscript><video><source>` ve JSON-LD `VideoObject.contentUrl` kaynaklarından imzalı
//!   `video-cdn.tv8.com.tr` HLS (`playlist.m3u8?st=...`) ve MP4 bağlantıları çıkarılır
//!   (`Referer: https://www.tv8.com.tr/`).

use std::collections::HashSet;

use futures::stream::{self, StreamExt};
use once_cell::sync::Lazy;
use regex::Regex;
use scraper::Html;
use serde_json::Value;
use url::Url;

use super::common::*;
use super::trait_def::MediaProvider;
use crate::models::{
    EpisodeItem, MediaItem, MediaType, StreamResult, StreamVariant, SubtitleTrack,
};
use crate::net;

const BASE: &str = "https://www.tv8.com.tr";
const REFERER: &str = "https://www.tv8.com.tr/";
const NAME: &str = "TV8";
const FETCH_CONCURRENCY: usize = 6;
const MAX_EPISODE_PAGES: u32 = 40;
const MIN_FULL_EPISODE_SECS: u32 = 20 * 60;
const SHORT_CLIP_MAX_SECS: u32 = 10 * 60;

const RESERVED_SLUGS: &[&str] = &[
    "ana-sayfa",
    "ara",
    "arama",
    "canli-yayin",
    "cerez-politikasi",
    "diziler",
    "frekans",
    "gizlilik-politikasi",
    "hakkimizda",
    "iletisim",
    "kunye",
    "programlar",
    "russell-crowe",
    "sinemalar",
    "videolar",
    "yarismalar",
    "yayin-akisi",
];

static RE_PAGE_NUM: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)(?:^|[?&])page=(\d+)").unwrap());
static RE_EP_TITLE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?i)(\d+)\s*\.?\s*b[oö]l[uü]m").unwrap());
static RE_EP_URL: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?i)(?:^|[-/])(\d+)-bolum(?:-|/|$)").unwrap());
static RE_SEASON_TITLE: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)(\d+)\s*\.?\s*sezon").unwrap());
static RE_SEASON_URL: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?i)(?:^|[-/])(\d+)-sezon(?:-|/|$)").unwrap());
static RE_QUALITY_P: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)(?:^|[-_/])(\d{3,4}p)").unwrap());
static RE_PLAYER_HLS: Lazy<Regex> =
    Lazy::new(|| Regex::new(r#"(?i)\bhls\s*:\s*["']([^"']+\.m3u8[^"']*)["']"#).unwrap());
static RE_PLAYER_MP4_BLOCK: Lazy<Regex> =
    Lazy::new(|| Regex::new(r#"(?is)\bmp4\s*:\s*\[([^\]]+)\]"#).unwrap());
static RE_QUOTED_URL: Lazy<Regex> =
    Lazy::new(|| Regex::new(r#"["'](https?:\\?/\\?/[^"']+)["']"#).unwrap());
static RE_CDN_MEDIA: Lazy<Regex> = Lazy::new(|| {
    Regex::new(
        r#"(?i)https?:\\?/\\?/video-cdn\.tv8\.com\.tr[^"'<>\s\\]*(?:\\.[^"'<>\s\\]*)*\.(?:m3u8|mp4)[^"'<>\s]*"#,
    )
    .unwrap()
});
static RE_FALLBACK_MP4: Lazy<Regex> =
    Lazy::new(|| Regex::new(r#"(?i)fallbackMp4\s*=\s*["']([^"']+\.mp4[^"']*)["']"#).unwrap());

pub struct Tv8Provider;

#[derive(Debug, Clone)]
struct RawEpisodeCard {
    url: String,
    title: String,
    duration_secs: Option<u32>,
}

fn collapse_ws(s: &str) -> String {
    net::decode_entities(s)
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn fold_tr(s: &str) -> String {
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

fn is_tv8_host(host: &str) -> bool {
    let h = host.to_ascii_lowercase();
    h == "www.tv8.com.tr" || h == "tv8.com.tr"
}

fn canonical_show_url(raw: &str) -> Option<String> {
    let abs = net::absolute_url(raw, BASE);
    let parsed = Url::parse(&abs).ok()?;
    if !is_tv8_host(parsed.host_str()?) {
        return None;
    }
    let path = parsed.path().trim_matches('/');
    if path.is_empty() || path.contains('/') || path.contains('.') {
        return None;
    }
    let slug = path.to_ascii_lowercase();
    if RESERVED_SLUGS.contains(&slug.as_str()) {
        return None;
    }
    Some(format!("{BASE}/{path}"))
}

fn show_slug_from_url(raw: &str) -> Option<String> {
    let abs = net::absolute_url(raw, BASE);
    let parsed = Url::parse(&abs).ok()?;
    if !is_tv8_host(parsed.host_str()?) {
        return None;
    }
    let first = parsed.path().trim_matches('/').split('/').next()?.trim();
    if first.is_empty()
        || first.contains('.')
        || RESERVED_SLUGS.contains(&first.to_ascii_lowercase().as_str())
    {
        return None;
    }
    Some(first.to_string())
}

fn canonical_episode_url(raw: &str) -> Option<String> {
    let abs = net::absolute_url(raw, BASE);
    let parsed = Url::parse(&abs).ok()?;
    if !is_tv8_host(parsed.host_str()?) {
        return None;
    }
    let path = parsed.path().trim_end_matches('/');
    if !path.to_ascii_lowercase().ends_with("-video.htm") {
        return None;
    }
    Some(format!("{BASE}{path}"))
}

fn clean_poster(raw: String) -> String {
    if raw.is_empty() || raw.contains("/assets/images/hero_slide") || raw.contains("tv8-logo") {
        String::new()
    } else {
        raw
    }
}

fn clean_og_title(raw: &str) -> String {
    let decoded = collapse_ws(raw);
    for suffix in [" - TV8", " | TV8", " - tv8", " | tv8"] {
        if let Some(stripped) = decoded.strip_suffix(suffix) {
            return stripped.trim().to_string();
        }
    }
    decoded
}

fn meta_content(d: &Html, css: &str) -> Option<String> {
    doc_first(d, css)
        .map(|el| collapse_ws(&attr(&el, "content")))
        .filter(|s| !s.is_empty())
}

fn parse_duration_secs(raw: &str) -> Option<u32> {
    let parts: Vec<u32> = raw
        .trim()
        .split(':')
        .map(|p| p.trim().parse::<u32>().ok())
        .collect::<Option<Vec<_>>>()?;
    match parts.as_slice() {
        [m, s] => Some(m * 60 + s),
        [h, m, s] => Some(h * 3600 + m * 60 + s),
        _ => None,
    }
}

fn is_trailer_or_clip(title: &str, url: &str, duration_secs: Option<u32>) -> bool {
    if let Some(secs) = duration_secs {
        if secs < SHORT_CLIP_MAX_SECS {
            return true;
        }
    }
    let t = fold_tr(title);
    let u = url.to_ascii_lowercase();
    for kw in [
        "tanitim",
        "fragman",
        "engelsiz",
        "kamera arkasi",
        "kisa video",
    ] {
        if t.contains(kw) || u.contains(&kw.replace(' ', "-")) {
            return true;
        }
    }
    false
}

fn parse_catalog_html(html: &str) -> Vec<MediaItem> {
    let d = doc(html);
    let mut items = Vec::new();
    let mut seen = HashSet::new();

    let scope_articles: Vec<_> = match doc_first(&d, "main") {
        Some(main) => main.select(&sel("article.now-program-thumb")).collect(),
        None => d.select(&sel("article.now-program-thumb")).collect(),
    };

    for article in scope_articles {
        let raw_href = first(&article, "a.now-thumb-prog[href]")
            .or_else(|| first(&article, "a.now-thumb-img[href]"))
            .or_else(|| first(&article, "a[href]"))
            .map(|a| attr(&a, "href"))
            .unwrap_or_default();
        let Some(url) = canonical_show_url(&raw_href) else {
            continue;
        };
        if !seen.insert(url.to_ascii_lowercase()) {
            continue;
        }

        let img = first(&article, "img");
        let poster = clean_poster(image_of(img, BASE));

        let title = first(&article, "a.now-thumb-prog")
            .map(|el| collapse_ws(&text_of(&el)))
            .filter(|s| !s.is_empty())
            .or_else(|| {
                img.map(|i| collapse_ws(&attr(&i, "alt")))
                    .filter(|s| !s.is_empty())
            })
            .or_else(|| {
                first(&article, "a[title]")
                    .map(|a| collapse_ws(&attr(&a, "title")))
                    .filter(|s| !s.is_empty())
            })
            .unwrap_or_default();
        if title.is_empty() {
            continue;
        }

        let description = first(&article, ".now-thumb-desc")
            .map(|el| collapse_ws(&text_of(&el)))
            .filter(|s| !s.is_empty());

        items.push(MediaItem {
            title,
            url,
            poster,
            description,
            media_type: MediaType::Series,
            provider_name: NAME.into(),
            ..Default::default()
        });
    }

    items
}

fn parse_search_html(html: &str) -> Vec<MediaItem> {
    let d = doc(html);
    let mut items = Vec::new();
    let mut seen = HashSet::new();

    let main_opt = doc_first(&d, "main");
    let anchors: Vec<_> = match main_opt {
        Some(main) => main.select(&sel("a[href]")).collect(),
        None => d.select(&sel("a[href]")).collect(),
    };

    // 1) "PROGRAMLAR" bölümündeki doğrudan dizi/program kartları.
    for a in anchors {
        let cls = attr(&a, "class");
        if cls.contains("now-mega-card") || cls.contains("now-notif-item") {
            continue;
        }
        let Some(img) = first(&a, "img") else {
            continue;
        };
        let Some(url) = canonical_show_url(&attr(&a, "href")) else {
            continue;
        };
        if !seen.insert(url.to_ascii_lowercase()) {
            continue;
        }
        let poster = clean_poster(image_of(Some(img), BASE));
        let title = first(&a, ".text-truncate, .now-thumb-prog")
            .map(|el| collapse_ws(&text_of(&el)))
            .filter(|s| !s.is_empty())
            .or_else(|| {
                let alt = collapse_ws(&attr(&img, "alt"));
                (!alt.is_empty()).then_some(alt)
            })
            .unwrap_or_default();
        if title.is_empty() {
            continue;
        }
        let description = first(&a, ".badge")
            .map(|b| collapse_ws(&text_of(&b)))
            .filter(|s| !s.is_empty());

        items.push(MediaItem {
            title,
            url,
            poster,
            description,
            media_type: MediaType::Series,
            provider_name: NAME.into(),
            ..Default::default()
        });
    }

    if !items.is_empty() {
        return items;
    }

    // 2) Yedek: program kartı dönmezse video kartlarından yapımları çıkar.
    let articles: Vec<_> = match main_opt {
        Some(main) => main.select(&sel("article.now-thumb")).collect(),
        None => d.select(&sel("article.now-thumb")).collect(),
    };
    for article in articles {
        let prog_link = first(&article, "a.now-thumb-prog[href]");
        let raw_href = prog_link
            .map(|a| attr(&a, "href"))
            .or_else(|| {
                first(&article, r#"a[href*="-video.htm"]"#)
                    .map(|a| attr(&a, "href"))
                    .and_then(|h| show_slug_from_url(&h).map(|slug| format!("/{slug}")))
            })
            .unwrap_or_default();
        let Some(url) = canonical_show_url(&raw_href) else {
            continue;
        };
        if !seen.insert(url.to_ascii_lowercase()) {
            continue;
        }
        let title = prog_link
            .map(|a| collapse_ws(&text_of(&a)))
            .filter(|s| !s.is_empty())
            .or_else(|| {
                first(&article, ".now-thumb-desc a")
                    .map(|a| collapse_ws(&text_of(&a)))
                    .filter(|s| !s.is_empty())
            })
            .unwrap_or_default();
        if title.is_empty() {
            continue;
        }
        let poster = clean_poster(image_of(first(&article, "img"), BASE));
        items.push(MediaItem {
            title,
            url,
            poster,
            media_type: MediaType::Series,
            provider_name: NAME.into(),
            ..Default::default()
        });
    }

    items
}

fn parse_detail_meta(html: &str, show_url: &str) -> Option<MediaItem> {
    let d = doc(html);
    let og_title = meta_content(&d, r#"meta[property="og:title"]"#)
        .map(|s| clean_og_title(&s))
        .filter(|s| !s.is_empty());
    let h1_title = doc_first(&d, "main h1, h1")
        .map(|el| collapse_ws(&text_of(&el)))
        .filter(|s| !s.is_empty());
    let title = og_title.or(h1_title)?;

    let poster = meta_content(&d, r#"meta[property="og:image"]"#)
        .map(|u| clean_poster(net::absolute_url(&u, BASE)))
        .filter(|u| !u.is_empty())
        .or_else(|| {
            let p = clean_poster(image_of(doc_first(&d, "main article.now-thumb img"), BASE));
            (!p.is_empty()).then_some(p)
        })
        .unwrap_or_default();

    let tab_desc = doc_first(&d, "#tabHakkinda p")
        .map(|el| collapse_ws(&text_of(&el)))
        .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case(&title));
    let meta_desc =
        meta_content(&d, r#"meta[name="description"]"#).filter(|s| !s.eq_ignore_ascii_case(&title));
    let description = tab_desc.or(meta_desc);

    Some(MediaItem {
        title,
        url: show_url.to_string(),
        poster,
        description,
        media_type: MediaType::Series,
        provider_name: NAME.into(),
        ..Default::default()
    })
}

fn parse_episode_cards(html: &str, expected_slug: Option<&str>) -> Vec<RawEpisodeCard> {
    let d = doc(html);
    let mut out = Vec::new();
    let mut seen = HashSet::new();

    let articles: Vec<_> = match doc_first(&d, "main") {
        Some(main) => main.select(&sel("article.now-thumb")).collect(),
        None => d.select(&sel("article.now-thumb")).collect(),
    };

    for article in articles {
        let cls = attr(&article, "class");
        if cls.contains("now-program-thumb") || cls.contains("now-mega-card") {
            continue;
        }
        let Some(ep_link) = first(&article, r#"a[href*="-video.htm"]"#) else {
            continue;
        };
        let Some(url) = canonical_episode_url(&attr(&ep_link, "href")) else {
            continue;
        };
        if let Some(slug) = expected_slug {
            if !show_slug_from_url(&url)
                .map(|s| s.eq_ignore_ascii_case(slug))
                .unwrap_or(false)
            {
                continue;
            }
        }
        if !seen.insert(url.to_ascii_lowercase()) {
            continue;
        }

        let title = first(&article, ".now-thumb-desc a")
            .map(|el| collapse_ws(&text_of(&el)))
            .filter(|s| !s.is_empty())
            .or_else(|| {
                let t = collapse_ws(&attr(&ep_link, "title"));
                (!t.is_empty()).then_some(t)
            })
            .or_else(|| {
                first(&article, "img")
                    .map(|i| collapse_ws(&attr(&i, "alt")))
                    .filter(|s| !s.is_empty())
            })
            .unwrap_or_default();
        if title.is_empty() {
            continue;
        }

        let duration_secs =
            first(&article, ".now-thumb-dur").and_then(|el| parse_duration_secs(&text_of(&el)));

        out.push(RawEpisodeCard {
            url,
            title,
            duration_secs,
        });
    }

    out
}

fn parse_max_page(html: &str) -> u32 {
    let d = doc(html);
    let mut max_page = 1u32;
    for a in d.select(&sel(r#"ul.pagination a.page-link[href*="page="]"#)) {
        let href = attr(&a, "href");
        if let Some(cap) = RE_PAGE_NUM.captures(&href) {
            if let Ok(p) = cap[1].parse::<u32>() {
                max_page = max_page.max(p);
            }
        }
    }
    max_page
}

fn extract_season_and_episode(title: &str, url: &str) -> (u32, Option<u32>) {
    let season = RE_SEASON_TITLE
        .captures(title)
        .or_else(|| RE_SEASON_URL.captures(url))
        .and_then(|c| c[1].parse::<u32>().ok())
        .filter(|&n| n >= 1)
        .unwrap_or(1);

    let episode = RE_EP_TITLE
        .captures(title)
        .or_else(|| RE_EP_URL.captures(url))
        .and_then(|c| c[1].parse::<u32>().ok())
        .filter(|&n| n >= 1);

    (season, episode)
}

fn build_episodes(
    tum_bolumler_pages: Vec<Vec<RawEpisodeCard>>,
    main_page_cards: Vec<RawEpisodeCard>,
) -> Vec<EpisodeItem> {
    let tb_flat: Vec<RawEpisodeCard> = tum_bolumler_pages.into_iter().flatten().collect();

    // TV8 ana sayfadaki yeni tam bölümleri (henüz tum-bolumler'e düşmemiş olabilecekleri)
    // başa ekle; tanıtım/engelsiz videoları tam bölüm varsa dışla.
    let mut combined_newest_first: Vec<RawEpisodeCard> = Vec::new();
    let mut seen_urls = HashSet::new();

    let tb_has_full = tb_flat
        .iter()
        .any(|c| !is_trailer_or_clip(&c.title, &c.url, c.duration_secs));

    for card in &main_page_cards {
        let is_long_full = !is_trailer_or_clip(&card.title, &card.url, card.duration_secs)
            && card
                .duration_secs
                .map(|s| s >= MIN_FULL_EPISODE_SECS)
                .unwrap_or(!tb_has_full);
        if is_long_full && seen_urls.insert(card.url.to_ascii_lowercase()) {
            combined_newest_first.push(card.clone());
        }
    }

    for card in &tb_flat {
        if !is_trailer_or_clip(&card.title, &card.url, card.duration_secs)
            && seen_urls.insert(card.url.to_ascii_lowercase())
        {
            combined_newest_first.push(card.clone());
        }
    }

    // Hiç tam bölüm bulunamazsa (yalnız kısa klip / tanıtım içeren yapımlar) tüm videoları koru.
    if combined_newest_first.is_empty() {
        for card in tb_flat.into_iter().chain(main_page_cards) {
            if seen_urls.insert(card.url.to_ascii_lowercase()) {
                combined_newest_first.push(card);
            }
        }
    }

    // TV8 listeleri en yeniden en eskiye gider; eskiden yeniye çevir.
    combined_newest_first.reverse();

    let mut used_keys: HashSet<(u32, u32)> = HashSet::new();
    let mut next_ep_for_season: std::collections::HashMap<u32, u32> =
        std::collections::HashMap::new();
    let mut episodes = Vec::with_capacity(combined_newest_first.len());

    for card in combined_newest_first {
        let (season, parsed_ep) = extract_season_and_episode(&card.title, &card.url);
        let next_fallback = next_ep_for_season.entry(season).or_insert(1);
        let episode = match parsed_ep {
            Some(n) if used_keys.insert((season, n)) => {
                *next_fallback = (*next_fallback).max(n + 1);
                n
            }
            _ => {
                while !used_keys.insert((season, *next_fallback)) {
                    *next_fallback += 1;
                }
                let n = *next_fallback;
                *next_fallback += 1;
                n
            }
        };
        episodes.push(EpisodeItem {
            title: card.title,
            url: card.url,
            season,
            episode,
        });
    }

    episodes.sort_by_key(|e| (e.season, e.episode));
    episodes
}

fn clean_media_url(raw: &str) -> String {
    let unescaped = raw.replace("\\/", "/");
    let decoded = net::decode_entities(unescaped.trim());
    net::absolute_url(decoded.trim(), BASE)
}

fn quality_rank(label: &str) -> u32 {
    RE_QUALITY_P
        .captures(label)
        .and_then(|c| c[1].trim_end_matches(['p', 'P']).parse::<u32>().ok())
        .unwrap_or(0)
}

fn mp4_quality_label(url: &str) -> String {
    RE_QUALITY_P
        .captures(url)
        .map(|c| c[1].to_ascii_lowercase())
        .unwrap_or_else(|| "MP4".to_string())
}

fn collect_subtitles(d: &Html) -> Vec<SubtitleTrack> {
    let raw: Vec<SubtitleTrack> = d
        .select(&sel("track[src]"))
        .filter_map(|tr| {
            let file = clean_media_url(&attr(&tr, "src"));
            if file.is_empty() {
                return None;
            }
            let label = {
                let l = collapse_ws(&attr(&tr, "label"));
                if l.is_empty() {
                    "Türkçe".to_string()
                } else {
                    l
                }
            };
            let srclang = attr(&tr, "srclang");
            let language = if srclang.is_empty() {
                net::guess_language_code(&label)
            } else {
                net::guess_language_code(&srclang)
            };
            let default = tr.value().attr("default").is_some();
            Some(SubtitleTrack {
                file,
                label,
                language,
                default,
            })
        })
        .collect();
    net::normalize_subtitles(raw)
}

fn push_media_url(
    hls_urls: &mut Vec<String>,
    mp4_urls: &mut Vec<String>,
    seen: &mut HashSet<String>,
    raw: &str,
) {
    let cleaned = clean_media_url(raw);
    if !(cleaned.starts_with("http://") || cleaned.starts_with("https://")) {
        return;
    }
    if !seen.insert(cleaned.to_ascii_lowercase()) {
        return;
    }
    let path_lower = cleaned
        .split(['?', '#'])
        .next()
        .unwrap_or(&cleaned)
        .to_ascii_lowercase();
    if path_lower.ends_with(".m3u8") {
        hls_urls.push(cleaned);
    } else if path_lower.ends_with(".mp4") {
        mp4_urls.push(cleaned);
    }
}

fn parse_video_sources(html: &str) -> Option<StreamResult> {
    let d = doc(html);
    let subtitles = collect_subtitles(&d);

    let mut hls_urls: Vec<String> = Vec::new();
    let mut mp4_urls: Vec<String> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();

    // 1) Radiant Media Player `playerSettings.src`
    for cap in RE_PLAYER_HLS.captures_iter(html) {
        push_media_url(&mut hls_urls, &mut mp4_urls, &mut seen, &cap[1]);
    }
    for block in RE_PLAYER_MP4_BLOCK.captures_iter(html) {
        for u in RE_QUOTED_URL.captures_iter(&block[1]) {
            push_media_url(&mut hls_urls, &mut mp4_urls, &mut seen, &u[1]);
        }
    }

    // 2) OpenGraph `og:video`
    if let Some(og_video) = meta_content(&d, r#"meta[property="og:video"]"#) {
        push_media_url(&mut hls_urls, &mut mp4_urls, &mut seen, &og_video);
    }

    // 3) `<source src="...">` ve `<noscript>` içindeki `<video><source>`
    for src in d.select(&sel("source[src]")) {
        push_media_url(&mut hls_urls, &mut mp4_urls, &mut seen, &attr(&src, "src"));
    }
    for ns in d.select(&sel("noscript")) {
        let inner: String = ns.text().collect();
        if inner.contains("<source") {
            let frag = Html::parse_fragment(&inner);
            for src in frag.select(&sel("source[src]")) {
                push_media_url(&mut hls_urls, &mut mp4_urls, &mut seen, &attr(&src, "src"));
            }
        }
    }

    // 4) JSON-LD `VideoObject.contentUrl`
    for script in d.select(&sel(r#"script[type="application/ld+json"]"#)) {
        let raw: String = script.text().collect();
        let Ok(val) = serde_json::from_str::<Value>(raw.trim()) else {
            continue;
        };
        if let Some(u) = val.get("contentUrl").and_then(Value::as_str) {
            push_media_url(&mut hls_urls, &mut mp4_urls, &mut seen, u);
        }
    }

    // 5) `fallbackMp4` ve genel `video-cdn.tv8.com.tr` taraması
    for cap in RE_FALLBACK_MP4.captures_iter(html) {
        push_media_url(&mut hls_urls, &mut mp4_urls, &mut seen, &cap[1]);
    }
    for m in RE_CDN_MEDIA.find_iter(html) {
        push_media_url(&mut hls_urls, &mut mp4_urls, &mut seen, m.as_str());
    }

    let mut variants: Vec<StreamVariant> = Vec::new();
    for stream_url in hls_urls {
        variants.push(StreamVariant {
            label: format!("{NAME} · HLS"),
            stream_url,
            referer: REFERER.to_string(),
            quality: "HLS".to_string(),
            is_hls: true,
            subtitles: subtitles.clone(),
        });
    }

    let mut mp4_ranked: Vec<(u32, StreamVariant)> = mp4_urls
        .into_iter()
        .map(|stream_url| {
            let quality = mp4_quality_label(&stream_url);
            let rank = quality_rank(&quality);
            (
                rank,
                StreamVariant {
                    label: format!("{NAME} · {quality}"),
                    stream_url,
                    referer: REFERER.to_string(),
                    quality,
                    is_hls: false,
                    subtitles: subtitles.clone(),
                },
            )
        })
        .collect();
    mp4_ranked.sort_by_key(|(rank, _)| std::cmp::Reverse(*rank));
    variants.extend(mp4_ranked.into_iter().map(|(_, v)| v));

    build_result(variants)
}

#[async_trait::async_trait]
impl MediaProvider for Tv8Provider {
    fn id(&self) -> &'static str {
        "tv8"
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
        let trimmed = query.trim();
        if trimmed.is_empty() {
            return Vec::new();
        }
        let url = format!("{BASE}/arama?q={}", enc(trimmed));
        match net::get_html(&url, Some(BASE)).await {
            Some(html) => parse_search_html(&html),
            None => Vec::new(),
        }
    }

    async fn get_popular(&self) -> Vec<MediaItem> {
        let diziler_url = format!("{BASE}/diziler");
        let programlar_url = format!("{BASE}/programlar");
        let (diziler_html, programlar_html) = tokio::join!(
            net::get_html(&diziler_url, Some(BASE)),
            net::get_html(&programlar_url, Some(BASE))
        );

        let mut out = Vec::new();
        let mut seen = HashSet::new();
        for html in [diziler_html, programlar_html].into_iter().flatten() {
            for item in parse_catalog_html(&html) {
                if seen.insert(item.url.to_ascii_lowercase()) {
                    out.push(item);
                }
            }
        }
        out
    }

    async fn get_details(&self, url: &str) -> Option<MediaItem> {
        let slug = show_slug_from_url(url)?;
        let show_url = format!("{BASE}/{slug}");
        let tb_url = format!("{show_url}/tum-bolumler");

        let (detail_html, tb_html) = tokio::join!(
            net::get_html(&show_url, Some(BASE)),
            net::get_html(&tb_url, Some(&show_url))
        );

        let meta_html = detail_html.as_deref().or(tb_html.as_deref())?;
        let mut item = parse_detail_meta(meta_html, &show_url)?;

        let main_cards = detail_html
            .as_deref()
            .map(|h| parse_episode_cards(h, Some(&slug)))
            .unwrap_or_default();

        let mut tb_pages: Vec<Vec<RawEpisodeCard>> = Vec::new();
        if let Some(first_tb) = tb_html {
            let page1 = parse_episode_cards(&first_tb, Some(&slug));
            let mut max_page = parse_max_page(&first_tb).min(MAX_EPISODE_PAGES);
            tb_pages.push(page1);

            // Sayfalama yalnız bir pencere gösterebilir; son sayfalar daha
            // büyük numara bildirirse devam edilir.
            let mut next_page = 2;
            while next_page <= max_page {
                let extra_urls: Vec<(u32, String)> = (next_page..=max_page)
                    .map(|p| (p, format!("{tb_url}?page={p}")))
                    .collect();
                let mut fetched: Vec<(u32, Vec<RawEpisodeCard>, u32)> = stream::iter(extra_urls)
                    .map(|(p, page_url)| {
                        let slug_owned = slug.clone();
                        let ref_url = tb_url.clone();
                        async move {
                            match net::get_html(&page_url, Some(&ref_url)).await {
                                Some(h) => (
                                    p,
                                    parse_episode_cards(&h, Some(&slug_owned)),
                                    parse_max_page(&h),
                                ),
                                None => (p, Vec::new(), 1),
                            }
                        }
                    })
                    .buffer_unordered(FETCH_CONCURRENCY)
                    .collect()
                    .await;
                fetched.sort_by_key(|(p, _, _)| *p);
                next_page = max_page + 1;
                for (_, cards, seen_max) in fetched {
                    max_page = max_page.max(seen_max.min(MAX_EPISODE_PAGES));
                    tb_pages.push(cards);
                }
            }
        }

        item.episodes = build_episodes(tb_pages, main_cards);
        Some(item)
    }

    async fn extract_stream(&self, url: &str) -> Option<StreamResult> {
        let html = net::get_html(url, Some(BASE)).await?;
        if let Some(res) = parse_video_sources(&html) {
            return Some(res);
        }
        // Doğrudan dizi/program kök sayfası verildiyse en güncel bölüme geç.
        if canonical_episode_url(url).is_none() {
            let details = self.get_details(url).await?;
            let latest = details.episodes.last()?;
            let ep_html = net::get_html(&latest.url, Some(url)).await?;
            return parse_video_sources(&ep_html);
        }
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::providers::common::fixture_support::*;

    #[test]
    fn provider_metadata() {
        assert_eq!(Tv8Provider.id(), "tv8");
        assert_eq!(Tv8Provider.name(), "TV8");
        assert_eq!(Tv8Provider.priority(), 4);
        assert!(Tv8Provider.supports_series());
    }

    #[test]
    fn catalog_parses_programs_and_filters_reserved() {
        let html = r#"
        <html><body><main>
          <div class="row">
            <div class="col">
              <article class="now-thumb now-program-thumb">
                <a href="/tuzak" class="now-thumb-img">
                  <img src="https://img.tv8.com.tr/uploads/kategoriler/tuzak.jpg" alt="Tuzak" />
                </a>
                <div class="now-thumb-meta">
                  <a href="/tuzak" class="now-thumb-prog">Tuzak</a>
                  <div class="now-thumb-desc">Dizi · TV8</div>
                </div>
              </article>
            </div>
            <div class="col">
              <article class="now-thumb now-program-thumb">
                <a href="/8-de-bugun" class="now-thumb-img">
                  <img src="https://img.tv8.com.tr/uploads/kategoriler/8debugun.png" alt="8&#039;de Bugün" />
                </a>
                <div class="now-thumb-meta">
                  <a href="/8-de-bugun" class="now-thumb-prog">8&#039;de Bugün</a>
                  <div class="now-thumb-desc">Program · TV8</div>
                </div>
              </article>
            </div>
            <div class="col">
              <article class="now-thumb now-program-thumb">
                <a href="/ana-sayfa" class="now-thumb-img">
                  <img src="/assets/images/hero_slide_1.jpg" alt="Ana Manşet" />
                </a>
                <div class="now-thumb-meta">
                  <a href="/ana-sayfa" class="now-thumb-prog">Ana Manşet</a>
                </div>
              </article>
            </div>
            <div class="col">
              <article class="now-thumb now-program-thumb">
                <a href="/frekans" class="now-thumb-img">
                  <img src="/assets/images/hero_slide_1.jpg" alt="Frekans" />
                </a>
                <div class="now-thumb-meta">
                  <a href="/frekans" class="now-thumb-prog">Frekans</a>
                </div>
              </article>
            </div>
          </div>
        </main></body></html>
        "#;

        let items = parse_catalog_html(html);
        assert_cards(&items, 2);
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].title, "Tuzak");
        assert_eq!(items[0].url, "https://www.tv8.com.tr/tuzak");
        assert_eq!(items[0].description.as_deref(), Some("Dizi · TV8"));
        assert_eq!(items[0].media_type, MediaType::Series);
        assert_eq!(items[1].title, "8'de Bugün");
        assert_eq!(items[1].url, "https://www.tv8.com.tr/8-de-bugun");
    }

    #[test]
    fn search_parses_program_cards_and_video_fallback() {
        let html = r#"
        <html><body>
          <header>
            <a href="/survivor" class="now-mega-card">
              <img src="https://img.tv8.com.tr/mega.jpg" alt="Survivor" />
            </a>
          </header>
          <main>
            <div class="mb-4">
              <a href="/kirmizi-oda" class="d-flex align-items-center gap-3 p-3">
                <img src="https://img.tv8.com.tr/uploads/i/300x452/kirmizi-oda.png" alt="Kırmızı Oda">
                <div>
                  <span class="badge bg-danger">Program</span>
                  <div class="text-truncate">Kırmızı Oda</div>
                </div>
              </a>
            </div>
          </main>
        </body></html>
        "#;
        let items = parse_search_html(html);
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].title, "Kırmızı Oda");
        assert_eq!(items[0].url, "https://www.tv8.com.tr/kirmizi-oda");
        assert_eq!(
            items[0].poster,
            "https://img.tv8.com.tr/uploads/i/300x452/kirmizi-oda.png"
        );

        let fallback_html = r#"
        <html><body><main>
          <article class="now-thumb">
            <a href="/aska-dusman/aska-dusman-3-bolum-19-ocak-2024-145467-video.htm">
              <img src="https://img.tv8.com.tr/uploads/icerikler/aska.jpg" alt="Aşka Düşman 3. Bölüm">
            </a>
            <div class="now-thumb-meta">
              <a href="/aska-dusman" class="now-thumb-prog">Aşka Düşman</a>
              <div class="now-thumb-desc">
                <a href="/aska-dusman/aska-dusman-3-bolum-19-ocak-2024-145467-video.htm">Aşka Düşman 3. Bölüm</a>
              </div>
            </div>
          </article>
        </main></body></html>
        "#;
        let fallback_items = parse_search_html(fallback_html);
        assert_eq!(fallback_items.len(), 1);
        assert_eq!(fallback_items[0].title, "Aşka Düşman");
        assert_eq!(fallback_items[0].url, "https://www.tv8.com.tr/aska-dusman");
    }

    #[test]
    fn details_and_episodes_filter_trailers_and_order() {
        let detail_html = r#"
        <html><head>
          <meta property="og:title" content="Tuzak - TV8">
          <meta property="og:image" content="https://img.tv8.com.tr/uploads/tuzak.jpg">
          <meta name="description" content="Tuzak dizisi bölümleri TV8'de.">
        </head><body>
          <header>
            <a href="/survivor/survivor-177305-video.htm" class="now-notif-item">Survivor</a>
          </header>
          <main>
            <h1>TUZAK</h1>
            <article class="now-thumb">
              <a href="/tuzak/tuzak-dizisi-engelsiz-izle-25-bolum-139384-video.htm">
                <span class="now-thumb-dur">02:20:25</span>
              </a>
              <div class="now-thumb-desc">
                <a href="/tuzak/tuzak-dizisi-engelsiz-izle-25-bolum-139384-video.htm">Tuzak Dizisi Engelsiz İzle - 25. Bölüm</a>
              </div>
            </article>
            <article class="now-thumb">
              <a href="/tuzak/tuzak-26-bolum-tanitimi-139144-video.htm">
                <span class="now-thumb-dur">00:39</span>
              </a>
              <div class="now-thumb-desc">
                <a href="/tuzak/tuzak-26-bolum-tanitimi-139144-video.htm">Tuzak 26. Bölüm Tanıtımı</a>
              </div>
            </article>
          </main>
        </body></html>
        "#;

        let tb_page1 = r#"
        <html><body><main>
          <article class="now-thumb">
            <a href="/tuzak/tuzak-26-bolum-final-28-nisan-2023-139243-video.htm">
              <span class="now-thumb-dur">02:24:37</span>
            </a>
            <div class="now-thumb-desc">
              <a href="/tuzak/tuzak-26-bolum-final-28-nisan-2023-139243-video.htm">Tuzak 26. Bölüm (FİNAL) - 28 Nisan 2023</a>
            </div>
          </article>
          <ul class="pagination">
            <li class="page-item active"><a class="page-link" href="/tuzak/tum-bolumler?page=1">1</a></li>
            <li class="page-item"><a class="page-link" href="/tuzak/tum-bolumler?page=2">2</a></li>
          </ul>
        </main></body></html>
        "#;

        let tb_page2 = r#"
        <html><body><main>
          <article class="now-thumb">
            <a href="/tuzak/tuzak-2-bolum-26-ekim-2022-130510-video.htm">
              <span class="now-thumb-dur">02:22:20</span>
            </a>
            <div class="now-thumb-desc">
              <a href="/tuzak/tuzak-2-bolum-26-ekim-2022-130510-video.htm">Tuzak 2. Bölüm - 26 Ekim 2022</a>
            </div>
          </article>
          <article class="now-thumb">
            <a href="/tuzak/tuzak-1-bolum-19-ekim-2022-130096-video.htm">
              <span class="now-thumb-dur">02:28:53</span>
            </a>
            <div class="now-thumb-desc">
              <a href="/tuzak/tuzak-1-bolum-19-ekim-2022-130096-video.htm">Tuzak 1. Bölüm - 19 Ekim 2022</a>
            </div>
          </article>
        </main></body></html>
        "#;

        let meta = parse_detail_meta(detail_html, "https://www.tv8.com.tr/tuzak").unwrap();
        assert_eq!(meta.title, "Tuzak");
        assert_eq!(meta.poster, "https://img.tv8.com.tr/uploads/tuzak.jpg");
        assert_eq!(
            meta.description.as_deref(),
            Some("Tuzak dizisi bölümleri TV8'de.")
        );
        assert_eq!(parse_max_page(tb_page1), 2);

        let main_cards = parse_episode_cards(detail_html, Some("tuzak"));
        let p1 = parse_episode_cards(tb_page1, Some("tuzak"));
        let p2 = parse_episode_cards(tb_page2, Some("tuzak"));
        let eps = build_episodes(vec![p1, p2], main_cards);

        assert_episodes(&eps);
        assert_eq!(eps.len(), 3);
        assert_eq!((eps[0].season, eps[0].episode), (1, 1));
        assert_eq!((eps[1].season, eps[1].episode), (1, 2));
        assert_eq!((eps[2].season, eps[2].episode), (1, 26));
    }

    #[test]
    fn stream_extraction_parses_hls_and_mp4_variants() {
        let ep_html = r#"
        <html><head>
          <meta property="og:video" content="https://video-cdn.tv8.com.tr/2024/01/19/1f4423cf.smil/playlist.m3u8?st=abc&amp;e=1796897217">
          <script type="application/ld+json">
          {
            "@context": "https://schema.org",
            "@type": "VideoObject",
            "contentUrl": "https://video-cdn.tv8.com.tr/2024/01/19/1f4423cf-480p.mp4?st=def&e=1796897217"
          }
          </script>
        </head><body>
          <noscript>
            <video>
              <source src="https://video-cdn.tv8.com.tr/2024/01/19/1f4423cf-720p.mp4?st=ghi&amp;e=1796897217" type="video/mp4">
            </video>
          </noscript>
          <script>
            var playerSettings = {
              src: {
                hls: "https:\/\/video-cdn.tv8.com.tr\/2024\/01\/19\/1f4423cf.smil\/playlist.m3u8?st=abc&e=1796897217",
                mp4: ["https:\/\/video-cdn.tv8.com.tr\/2024\/01\/19\/1f4423cf-480p.mp4?st=def&e=1796897217"]
              }
            };
          </script>
        </body></html>
        "#;

        let res = parse_video_sources(ep_html).unwrap();
        assert!(res.is_hls);
        assert_eq!(
            res.stream_url,
            "https://video-cdn.tv8.com.tr/2024/01/19/1f4423cf.smil/playlist.m3u8?st=abc&e=1796897217"
        );
        assert_eq!(res.referer, REFERER);
        assert_eq!(res.sources.len(), 3);
        assert_eq!(res.sources[0].quality, "HLS");
        assert!(res.sources[0].is_hls);
        assert_eq!(res.sources[1].quality, "720p");
        assert!(!res.sources[1].is_hls);
        assert_eq!(res.sources[2].quality, "480p");
        assert!(!res.sources[2].is_hls);
    }

    #[tokio::test]
    #[ignore = "canlı TV8 sitesi"]
    async fn live_tv8_flow() {
        let popular = Tv8Provider.get_popular().await;
        assert_cards(&popular, 10);

        let found = Tv8Provider.search("tuzak").await;
        assert!(!found.is_empty(), "TV8 arama sonucu boş");
        let target = found[0].clone();
        assert!(!target.poster.is_empty(), "arama kartı afişi boş");

        let details = Tv8Provider
            .get_details(&target.url)
            .await
            .expect("TV8 ayrıntı sayfası alınamadı");
        assert!(!details.title.is_empty(), "başlık boş");
        assert_episodes(&details.episodes);

        let latest = details.episodes.last().unwrap();
        let stream = Tv8Provider
            .extract_stream(&latest.url)
            .await
            .expect("TV8 akışı çıkarılamadı");
        assert!(stream.is_hls, "birincil akış HLS değil");
        assert!(
            stream.stream_url.contains(".m3u8"),
            "beklenmeyen akış URL: {}",
            stream.stream_url
        );
        assert!(!stream.sources.is_empty(), "akış kaynak listesi boş");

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
        let playlist = resp.text().await.expect("HLS gövdesi okunamadı");
        assert!(
            playlist.trim_start().starts_with("#EXTM3U"),
            "HLS yanıtı #EXTM3U ile başlamıyor: {}",
            &playlist[..playlist.len().min(200)]
        );

        // Uzun yapım: 6. sayfadan sonraki bölümler de gelmeli.
        let long = Tv8Provider
            .get_details("https://www.tv8.com.tr/masterchef-turkiye")
            .await
            .expect("MasterChef ayrıntısı alınamadı");
        assert!(
            long.episodes.len() > 150,
            "sayfalama eksik: {} bölüm",
            long.episodes.len()
        );
        println!("TV8: MasterChef Türkiye {} bölüm", long.episodes.len());

        println!(
            "TV8: {} popüler, arama='{}', '{}' ({} bölüm), akış={} ({} kaynak), HLS=200 #EXTM3U",
            popular.len(),
            target.title,
            details.title,
            details.episodes.len(),
            stream.stream_url,
            stream.sources.len()
        );
    }
}
