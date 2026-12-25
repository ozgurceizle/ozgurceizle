//! Rarefilmm (`https://rarefilmm.com`) — curated archive of rare and classic cinema.
//!
//! WordPress (Tracks theme, Apache, no Cloudflare):
//! - listing: `/` and `/page/2/`
//! - search: `/?s=<query>`
//! - movie details: post pages (`div.type-post`) with featured image, synopsis and
//!   optional AKA subtitle
//! - streams: embedded `ok.ru/videoembed/...` (with HLS, MP4 and optional WebVTT
//!   `subtitleTracks`), `rumble.com/embed/...` (via `embedJS/u3`), `archive.org/embed/...`,
//!   or generic embeds via `net::resolve_embed`.

use std::collections::HashSet;

use futures::future::join_all;
use once_cell::sync::Lazy;
use regex::Regex;
use scraper::{ElementRef, Selector};
use url::Url;

use crate::models::{MediaItem, MediaType, StreamResult, StreamVariant, SubtitleTrack};
use crate::net;
use crate::providers::archive::ArchiveProvider;
use crate::providers::common::{
    attr, build_result, doc, doc_first, enc, first, guess_is_hls, iframe_src, text_of, variant_from,
};
use crate::providers::trait_def::MediaProvider;

pub struct RarefilmmProvider;

const BASE_URL: &str = "https://rarefilmm.com";
const ID: &str = "rarefilmm";
const NAME: &str = "Rarefilmm";

static SEL_POST_CARD: Lazy<Selector> =
    Lazy::new(|| Selector::parse("div.type-post.excerpt").unwrap());
static SEL_EXCERPT_TITLE_LINK: Lazy<Selector> =
    Lazy::new(|| Selector::parse("h2.excerpt-title a[href]").unwrap());
static SEL_FEATURED_LINK: Lazy<Selector> =
    Lazy::new(|| Selector::parse("a.featured-image-link[href]").unwrap());
static SEL_FEATURED_BG: Lazy<Selector> = Lazy::new(|| Selector::parse(".featured-image").unwrap());
static SEL_IMG: Lazy<Selector> = Lazy::new(|| Selector::parse("img").unwrap());
static SEL_TITLE_PRIMARY: Lazy<Selector> =
    Lazy::new(|| Selector::parse(".entry-title-primary").unwrap());
static SEL_TITLE_SUBTITLE: Lazy<Selector> =
    Lazy::new(|| Selector::parse(".entry-subtitle").unwrap());
static SEL_EXCERPT_P: Lazy<Selector> =
    Lazy::new(|| Selector::parse(".excerpt-content article p, .excerpt-content p").unwrap());
static SEL_ENTRY_H1: Lazy<Selector> =
    Lazy::new(|| Selector::parse("h1.entry-title, article h1, h1").unwrap());
static SEL_ENTRY_P: Lazy<Selector> =
    Lazy::new(|| Selector::parse(".entry-content article p, .entry-content p").unwrap());
static SEL_ENTRY_IFRAME: Lazy<Selector> =
    Lazy::new(|| Selector::parse(".entry-content iframe").unwrap());
static SEL_ANY_IFRAME: Lazy<Selector> = Lazy::new(|| Selector::parse("iframe").unwrap());
static SEL_VIDEO_SRC: Lazy<Selector> = Lazy::new(|| {
    Selector::parse(".entry-content video source[src], .entry-content video[src]").unwrap()
});
static SEL_OG_IMG: Lazy<Selector> =
    Lazy::new(|| Selector::parse(r#"meta[property="og:image"]"#).unwrap());
static SEL_OG_TITLE: Lazy<Selector> =
    Lazy::new(|| Selector::parse(r#"meta[property="og:title"]"#).unwrap());
static SEL_OG_DESC: Lazy<Selector> =
    Lazy::new(|| Selector::parse(r#"meta[property="og:description"]"#).unwrap());

static BG_URL_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r#"(?i)url\(\s*['"]?([^'")]+)['"]?\s*\)"#).unwrap());
static PAREN_YEAR_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"\s*\(((?:18|19|20)\d{2})\)\s*$").unwrap());
static ANY_YEAR_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"\b((?:18|19|20)\d{2})\b").unwrap());
static AKA_PREFIX_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)^a\.?k\.?a\.?:?\s+").unwrap());
static SKIP_PATH_RE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(
        r"(?i)^/(?:category|tag|page|author|wp-[a-z-]+|feed|comments|browse|film-index|wanted-2|donate|dmca|chat-room|ask-for-reuploads-here)(?:/|$)",
    )
    .unwrap()
});
static OKRU_DATA_OPT_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r#"(?i)data-options\s*=\s*(?:"([^"]*)"|'([^']*)')"#).unwrap());
static OKRU_ID_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)/video(?:embed)?/(\d+)").unwrap());
static RUMBLE_EMBED_ID_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?i)/embed/([A-Za-z0-9_-]+)").unwrap());

/// A video embed or direct media source discovered on a movie page.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EmbedCandidate {
    Iframe { url: String, label: String },
    Direct { url: String, label: String },
}

fn extract_bg_image_url(style: &str, base: &str) -> String {
    let Some(caps) = BG_URL_RE.captures(style) else {
        return String::new();
    };
    let raw = net::decode_entities(caps[1].trim());
    net::absolute_url(&raw, base)
}

fn extract_featured_poster(root: &ElementRef<'_>, base: &str) -> String {
    if let Some(bg) = root.select(&SEL_FEATURED_BG).next() {
        let style = attr(&bg, "style");
        let url = extract_bg_image_url(&style, base);
        if !url.is_empty() {
            return url;
        }
        if let Some(img) = bg.select(&SEL_IMG).next() {
            let src = net::get_image_src(&img, base);
            if !src.is_empty() {
                return src;
            }
        }
    }
    if let Some(link) = root.select(&SEL_FEATURED_LINK).next() {
        if let Some(img) = link.select(&SEL_IMG).next() {
            let src = net::get_image_src(&img, base);
            if !src.is_empty() {
                return src;
            }
        }
    }
    String::new()
}

fn split_title_and_year(raw: &str) -> (String, Option<String>) {
    let cleaned = net::clean_title(raw);
    if let Some(caps) = PAREN_YEAR_RE.captures(&cleaned) {
        let year = caps[1].to_string();
        let stripped = PAREN_YEAR_RE.replace(&cleaned, "").trim().to_string();
        if !stripped.is_empty() {
            return (stripped, Some(year));
        }
        return (cleaned, Some(year));
    }
    let year = ANY_YEAR_RE.captures(&cleaned).map(|c| c[1].to_string());
    (cleaned, year)
}

fn parse_title_parts(el: &ElementRef<'_>) -> (String, Option<String>, Option<String>) {
    let primary_raw = el
        .select(&SEL_TITLE_PRIMARY)
        .next()
        .map(|n| text_of(&n))
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| text_of(el));

    let original_title = el
        .select(&SEL_TITLE_SUBTITLE)
        .next()
        .map(|n| text_of(&n))
        .map(|s| AKA_PREFIX_RE.replace(s.trim(), "").trim().to_string())
        .map(|s| net::clean_title(&s))
        .filter(|s| !s.is_empty());

    let (title, year) = split_title_and_year(&primary_raw);
    (title, original_title, year)
}

fn is_valid_post_url(url: &str) -> bool {
    let Ok(parsed) = Url::parse(url) else {
        return false;
    };
    let Some(host) = parsed.host_str() else {
        return false;
    };
    if !(host.eq_ignore_ascii_case("rarefilmm.com")
        || host.eq_ignore_ascii_case("www.rarefilmm.com"))
    {
        return false;
    }
    let path = parsed.path();
    path.len() > 1 && !SKIP_PATH_RE.is_match(path)
}

fn is_synopsis_paragraph(text: &str) -> bool {
    let t = text.trim();
    if t.len() < 15 {
        return false;
    }
    let lower = t.to_ascii_lowercase();
    !(lower.starts_with("watch here")
        || lower.contains("download options")
        || lower.starts_with("dl via")
        || lower.starts_with("encode:")
        || lower.starts_with("source file:")
        || lower.starts_with("director:")
        || lower.starts_with("directors:")
        || lower.starts_with("optional english subtitles"))
}

fn clean_og_description(raw: &str) -> Option<String> {
    let decoded = net::decode_entities(raw);
    let trimmed = decoded
        .split("WATCH HERE")
        .next()
        .unwrap_or(&decoded)
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    (!trimmed.is_empty()).then_some(trimmed)
}

/// Parses movie cards from rarefilmm listing or search HTML.
pub fn parse_cards(html: &str) -> Vec<MediaItem> {
    let mut results = Vec::new();
    if html.trim().is_empty() {
        return results;
    }

    let document = doc(html);
    let mut seen = HashSet::new();

    for card in document.select(&SEL_POST_CARD) {
        let title_link = card.select(&SEL_EXCERPT_TITLE_LINK).next();
        let raw_href = title_link
            .as_ref()
            .map(|a| attr(a, "href"))
            .filter(|h| !h.is_empty())
            .or_else(|| {
                card.select(&SEL_FEATURED_LINK)
                    .next()
                    .map(|a| attr(&a, "href"))
            })
            .unwrap_or_default();

        let href = net::absolute_url(&raw_href, BASE_URL);
        if !is_valid_post_url(&href) || !seen.insert(href.to_ascii_lowercase()) {
            continue;
        }

        let Some(link_el) = title_link.or_else(|| first(&card, "h2.excerpt-title")) else {
            continue;
        };
        let (title, original_title, mut year) = parse_title_parts(&link_el);
        if title.is_empty() {
            continue;
        }
        if year.is_none() {
            year = ANY_YEAR_RE.captures(&href).map(|c| c[1].to_string());
        }

        let poster = extract_featured_poster(&card, BASE_URL);
        let description = card
            .select(&SEL_EXCERPT_P)
            .map(|p| text_of(&p))
            .find(|t| is_synopsis_paragraph(t));

        results.push(MediaItem {
            title,
            original_title,
            url: href,
            poster,
            year,
            rating: None,
            description,
            media_type: MediaType::Movie,
            provider_id: ID.to_string(),
            provider_name: NAME.to_string(),
            episodes: Vec::new(),
            alternate_matches: Vec::new(),
            tmdb_id: None,
        });
    }

    results
}

/// Parses a single rarefilmm movie detail page.
pub fn parse_details(html: &str, url: &str) -> Option<MediaItem> {
    if html.trim().is_empty() {
        return None;
    }

    let document = doc(html);
    let (mut title, original_title, mut year) = document
        .select(&SEL_ENTRY_H1)
        .next()
        .map(|h1| parse_title_parts(&h1))
        .unwrap_or_else(|| (String::new(), None, None));

    if title.is_empty() {
        if let Some(og_title) = document
            .select(&SEL_OG_TITLE)
            .next()
            .map(|m| attr(&m, "content"))
        {
            let (t, y) = split_title_and_year(&og_title);
            title = t;
            if year.is_none() {
                year = y;
            }
        }
    }
    if title.is_empty() {
        return None;
    }
    if year.is_none() {
        year = ANY_YEAR_RE.captures(url).map(|c| c[1].to_string());
    }

    let mut poster = doc_first(&document, ".featured-image")
        .map(|el| extract_bg_image_url(&attr(&el, "style"), url))
        .unwrap_or_default();
    if poster.is_empty() {
        poster = document
            .select(&SEL_OG_IMG)
            .next()
            .map(|m| net::absolute_url(&attr(&m, "content"), url))
            .unwrap_or_default();
    }

    let description = document
        .select(&SEL_ENTRY_P)
        .map(|p| text_of(&p))
        .find(|t| is_synopsis_paragraph(t))
        .or_else(|| {
            document
                .select(&SEL_OG_DESC)
                .next()
                .and_then(|m| clean_og_description(&attr(&m, "content")))
        });

    Some(MediaItem {
        title,
        original_title,
        url: url.to_string(),
        poster,
        year,
        rating: None,
        description,
        media_type: MediaType::Movie,
        provider_id: ID.to_string(),
        provider_name: NAME.to_string(),
        episodes: Vec::new(),
        alternate_matches: Vec::new(),
        tmdb_id: None,
    })
}

fn is_ignored_embed(url: &str) -> bool {
    let lower = url.to_ascii_lowercase();
    net::is_youtube_url(&lower)
        || [
            "facebook.com",
            "twitter.com",
            "platform.twitter",
            "disqus.com",
            "googletagmanager.com",
            "doubleclick.net",
            "googlesyndication.com",
            "paypal.com",
            "patreon.com",
            "instagram.com",
            "addtoany.com",
            "gravatar.com",
        ]
        .iter()
        .any(|host| lower.contains(host))
}

fn normalize_embed_url(url: &str) -> String {
    if let Some(rest) = url
        .strip_prefix("https://odnoklassniki.ru/")
        .or_else(|| url.strip_prefix("https://www.odnoklassniki.ru/"))
        .or_else(|| url.strip_prefix("http://odnoklassniki.ru/"))
        .or_else(|| url.strip_prefix("http://www.odnoklassniki.ru/"))
    {
        return format!("https://ok.ru/{rest}");
    }
    url.to_string()
}

/// Canonical deduplication key so duplicate embeds like
/// `//ok.ru/videoembed/123` and `//ok.ru/videoembed/123?nochat=1` collapse to one.
fn embed_dedup_key(url: &str) -> String {
    let lower = url.to_ascii_lowercase();
    if is_okru_url(&lower) {
        if let Some(caps) = OKRU_ID_RE.captures(&lower) {
            return format!("okru:{}", &caps[1]);
        }
    }
    if let Some(id) = rumble_embed_id(&lower) {
        return format!("rumble:{id}");
    }
    lower
}

fn is_okru_url(url: &str) -> bool {
    let Ok(parsed) = Url::parse(url) else {
        return false;
    };
    let Some(host) = parsed.host_str() else {
        return false;
    };
    let h = host.to_ascii_lowercase();
    h == "ok.ru"
        || h.ends_with(".ok.ru")
        || h == "odnoklassniki.ru"
        || h.ends_with(".odnoklassniki.ru")
}

fn rumble_embed_id(url: &str) -> Option<String> {
    let parsed = Url::parse(url).ok()?;
    let host = parsed.host_str()?.to_ascii_lowercase();
    if !(host == "rumble.com" || host.ends_with(".rumble.com")) {
        return None;
    }
    RUMBLE_EMBED_ID_RE
        .captures(parsed.path())
        .map(|c| c[1].to_string())
}

fn is_archive_url(url: &str) -> bool {
    Url::parse(url)
        .ok()
        .and_then(|u| u.host_str().map(|h| h.to_ascii_lowercase()))
        .is_some_and(|h| h == "archive.org" || h.ends_with(".archive.org"))
}

fn embed_host_label(url: &str, index: usize) -> String {
    let base = if is_okru_url(url) {
        "OkRu"
    } else if rumble_embed_id(url).is_some() {
        "Rumble"
    } else if is_archive_url(url) {
        "Archive.org"
    } else {
        "Oynatıcı"
    };
    if index == 1 {
        base.to_string()
    } else {
        format!("{base} #{index}")
    }
}

/// Collects deduplicated iframe embeds and direct video sources from a movie page.
pub fn parse_embed_candidates(html: &str, page_url: &str) -> Vec<EmbedCandidate> {
    if html.trim().is_empty() {
        return Vec::new();
    }

    let document = doc(html);
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    let mut idx = 0usize;

    let entry_iframes: Vec<ElementRef<'_>> = document.select(&SEL_ENTRY_IFRAME).collect();
    let iframes: Vec<ElementRef<'_>> = if !entry_iframes.is_empty() {
        entry_iframes
    } else {
        document.select(&SEL_ANY_IFRAME).collect()
    };

    for ifr in iframes {
        let raw = iframe_src(&ifr);
        if raw.is_empty() {
            continue;
        }
        let abs = normalize_embed_url(&net::absolute_url(&raw, page_url));
        if abs.is_empty() || is_ignored_embed(&abs) {
            continue;
        }
        if !seen.insert(embed_dedup_key(&abs)) {
            continue;
        }
        idx += 1;
        let label = embed_host_label(&abs, idx);
        out.push(EmbedCandidate::Iframe { url: abs, label });
    }

    for node in document.select(&SEL_VIDEO_SRC) {
        let raw = attr(&node, "src");
        if raw.is_empty() {
            continue;
        }
        let abs = net::absolute_url(&raw, page_url);
        if abs.is_empty() || !seen.insert(abs.to_ascii_lowercase()) {
            continue;
        }
        idx += 1;
        let label = if idx == 1 {
            "Doğrudan".to_string()
        } else {
            format!("Doğrudan #{idx}")
        };
        out.push(EmbedCandidate::Direct { url: abs, label });
    }

    out
}

fn language_label(code: &str) -> String {
    match code {
        "tr" => "Türkçe".into(),
        "en" => "İngilizce".into(),
        "de" => "Almanca".into(),
        "fr" => "Fransızca".into(),
        "es" => "İspanyolca".into(),
        "it" => "İtalyanca".into(),
        "ru" => "Rusça".into(),
        "ja" => "Japonca".into(),
        "pt" => "Portekizce".into(),
        "pl" => "Lehçe".into(),
        "cs" => "Çekçe".into(),
        other => other.to_uppercase(),
    }
}

fn clean_json_url(raw: &str, base: &str) -> String {
    let cleaned = raw
        .replace("\\/", "/")
        .replace("\\u0026", "&")
        .trim()
        .to_string();
    net::absolute_url(&cleaned, base)
}

fn okru_quality_rank(name: &str) -> (u8, &'static str) {
    match name.to_ascii_lowercase().as_str() {
        "ultra" => (0, "2160p"),
        "full" => (1, "1080p"),
        "hd" => (2, "720p"),
        "sd" => (3, "480p"),
        "low" => (4, "360p"),
        "lowest" => (5, "240p"),
        "mobile" => (6, "144p"),
        _ => (7, "MP4"),
    }
}

fn parse_okru_subtitles(meta_obj: &serde_json::Value, embed_url: &str) -> Vec<SubtitleTrack> {
    let tracks_arr = meta_obj
        .get("movie")
        .and_then(|m| m.get("subtitleTracks"))
        .and_then(|v| v.as_array())
        .or_else(|| meta_obj.get("subtitleTracks").and_then(|v| v.as_array()));

    let Some(arr) = tracks_arr else {
        return Vec::new();
    };

    let tracks: Vec<SubtitleTrack> = arr
        .iter()
        .filter_map(|t| {
            let raw_url = t.get("url").and_then(|v| v.as_str())?;
            let file = clean_json_url(raw_url, embed_url);
            if file.is_empty() {
                return None;
            }
            let raw_lang = t.get("language").and_then(|v| v.as_str()).unwrap_or("en");
            let lang = net::guess_language_code(raw_lang);
            let lang = if lang.is_empty() {
                "en".to_string()
            } else {
                lang
            };
            let label = language_label(&lang);
            let default = t
                .get("isDefault")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            Some(SubtitleTrack {
                file,
                label,
                language: lang,
                default,
            })
        })
        .collect();

    net::normalize_subtitles(tracks)
}

/// Parses an `ok.ru/videoembed/<id>` HTML page into HLS + MP4 variants and soft subtitles.
pub fn parse_okru_html(html: &str, embed_url: &str, label_prefix: &str) -> Vec<StreamVariant> {
    let mut variants = Vec::new();
    if html.trim().is_empty() {
        return variants;
    }

    for caps in OKRU_DATA_OPT_RE.captures_iter(html) {
        let raw_opt = caps
            .get(1)
            .or_else(|| caps.get(2))
            .map(|m| m.as_str())
            .unwrap_or("");
        let unescaped = net::decode_entities(raw_opt);
        let Ok(root) = serde_json::from_str::<serde_json::Value>(&unescaped) else {
            continue;
        };

        let meta_val = root
            .get("flashvars")
            .and_then(|fv| fv.get("metadata"))
            .or_else(|| root.get("metadata"));

        let Some(meta_el) = meta_val else {
            continue;
        };

        let meta_obj: Option<serde_json::Value> = if let Some(s) = meta_el.as_str() {
            serde_json::from_str(s).ok()
        } else if meta_el.is_object() {
            Some(meta_el.clone())
        } else {
            None
        };

        let Some(meta_obj) = meta_obj else {
            continue;
        };

        let subtitles = parse_okru_subtitles(&meta_obj, embed_url);

        let mut mp4s: Vec<(u8, String, String)> = meta_obj
            .get("videos")
            .and_then(|v| v.as_array())
            .into_iter()
            .flatten()
            .filter(|v| {
                !v.get("disallowed")
                    .and_then(|d| d.as_bool())
                    .unwrap_or(false)
            })
            .filter_map(|v| {
                let raw_u = v.get("url").and_then(|u| u.as_str())?;
                let stream_url = clean_json_url(raw_u, embed_url);
                if stream_url.is_empty() {
                    return None;
                }
                let name = v.get("name").and_then(|n| n.as_str()).unwrap_or("");
                let (rank, quality) = okru_quality_rank(name);
                Some((rank, quality.to_string(), stream_url))
            })
            .collect();
        mp4s.sort_by_key(|(rank, _, _)| *rank);
        let best = mp4s.into_iter().next();

        for hls_key in ["hlsManifestUrl", "ondemandHls"] {
            if let Some(raw_hls) = meta_obj.get(hls_key).and_then(|v| v.as_str()) {
                let hls_url = clean_json_url(raw_hls, embed_url);
                if !hls_url.is_empty() {
                    // HLS'in en üst basamağı, listedeki en iyi MP4 ile aynı çözünürlükte.
                    let quality = match &best {
                        Some((rank, q, _)) if *rank < 7 => format!("{q} HLS"),
                        _ => "HLS".to_string(),
                    };
                    variants.push(StreamVariant {
                        label: format!("{label_prefix} HLS"),
                        stream_url: hls_url,
                        referer: embed_url.to_string(),
                        quality,
                        is_hls: true,
                        subtitles: subtitles.clone(),
                    });
                    break;
                }
            }
        }

        if let Some((_, quality, stream_url)) = best {
            variants.push(StreamVariant {
                label: format!("{label_prefix} MP4 ({quality})"),
                stream_url,
                referer: embed_url.to_string(),
                quality,
                is_hls: false,
                subtitles: subtitles.clone(),
            });
        }

        if !variants.is_empty() {
            return variants;
        }
    }

    if let Some(fallback) = net::extract_okru(html, embed_url) {
        variants.push(variant_from(fallback, label_prefix));
    }
    variants
}

/// Parses a `rumble.com/embedJS/u3/?request=video&ver=2&v=<id>` JSON payload.
pub fn parse_rumble_json(json: &str, label_prefix: &str) -> Vec<StreamVariant> {
    let mut variants = Vec::new();
    let Ok(root) = serde_json::from_str::<serde_json::Value>(json) else {
        return variants;
    };
    let referer = "https://rumble.com/".to_string();

    if let Some(hls_url) = root
        .pointer("/u/hls/url")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|u| u.starts_with("http://") || u.starts_with("https://"))
    {
        variants.push(StreamVariant {
            label: format!("{label_prefix} HLS"),
            stream_url: hls_url.to_string(),
            referer: referer.clone(),
            quality: "HLS".to_string(),
            is_hls: true,
            subtitles: Vec::new(),
        });
    }

    if let Some(mp4_map) = root.pointer("/ua/mp4").and_then(|v| v.as_object()) {
        let mut mp4s: Vec<(u32, String)> = mp4_map
            .iter()
            .filter_map(|(k, v)| {
                let u = v.get("url").and_then(|x| x.as_str())?.trim();
                if !(u.starts_with("http://") || u.starts_with("https://")) {
                    return None;
                }
                let height = k.parse::<u32>().unwrap_or(0);
                Some((height, u.to_string()))
            })
            .collect();
        mp4s.sort_by_key(|a| std::cmp::Reverse(a.0));
        if let Some((height, stream_url)) = mp4s.into_iter().next() {
            let quality = if height > 0 {
                format!("{height}p")
            } else {
                "MP4".to_string()
            };
            variants.push(StreamVariant {
                label: format!("{label_prefix} MP4 ({quality})"),
                stream_url,
                referer: referer.clone(),
                quality,
                is_hls: false,
                subtitles: Vec::new(),
            });
        }
    } else if let Some(mp4_url) = root
        .pointer("/u/mp4/url")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|u| u.starts_with("http://") || u.starts_with("https://"))
    {
        variants.push(StreamVariant {
            label: format!("{label_prefix} MP4"),
            stream_url: mp4_url.to_string(),
            referer,
            quality: "MP4".to_string(),
            is_hls: false,
            subtitles: Vec::new(),
        });
    }

    variants
}

async fn resolve_candidate(candidate: EmbedCandidate, page_url: &str) -> Vec<StreamVariant> {
    match candidate {
        EmbedCandidate::Direct { url, label } => {
            let is_hls = guess_is_hls(&url);
            vec![StreamVariant {
                label,
                stream_url: url,
                referer: page_url.to_string(),
                quality: if is_hls { "HLS" } else { "MP4" }.to_string(),
                is_hls,
                subtitles: Vec::new(),
            }]
        }
        EmbedCandidate::Iframe { url, label } => {
            if is_okru_url(&url) {
                let Some(html) = net::get_html(&url, Some(page_url)).await else {
                    return Vec::new();
                };
                return parse_okru_html(&html, &url, &label);
            }

            if let Some(embed_id) = rumble_embed_id(&url) {
                let api_url = format!(
                    "https://rumble.com/embedJS/u3/?request=video&ver=2&v={}",
                    enc(&embed_id)
                );
                if let Some(json) = net::get_html(&api_url, Some("https://rumble.com/")).await {
                    let variants = parse_rumble_json(&json, &label);
                    if !variants.is_empty() {
                        return variants;
                    }
                }
            }

            if is_archive_url(&url) {
                if let Some(res) = ArchiveProvider.extract_stream(&url).await {
                    if !res.sources.is_empty() {
                        return res
                            .sources
                            .into_iter()
                            .map(|mut v| {
                                v.label = format!("{label} {}", v.label);
                                v
                            })
                            .collect();
                    }
                    return vec![variant_from(res, &label)];
                }
            }

            net::resolve_embed(&url, page_url)
                .await
                .map(|r| vec![variant_from(r, &label)])
                .unwrap_or_default()
        }
    }
}

/// Liste sayfalarının kartlarını sırayla, yinelenenleri atarak birleştirir.
fn merge_pages(pages: [Option<String>; 2]) -> Vec<MediaItem> {
    let mut items = Vec::new();
    let mut seen = HashSet::new();
    for html in pages.into_iter().flatten() {
        for item in parse_cards(&html) {
            if seen.insert(item.url.to_ascii_lowercase()) {
                items.push(item);
            }
        }
    }
    items
}

#[async_trait::async_trait]
impl MediaProvider for RarefilmmProvider {
    fn id(&self) -> &'static str {
        ID
    }

    fn name(&self) -> &'static str {
        NAME
    }

    fn priority(&self) -> u8 {
        5
    }

    fn supports_series(&self) -> bool {
        false
    }

    async fn search(&self, query: &str) -> Vec<MediaItem> {
        let q = query.trim();
        if q.is_empty() {
            return Vec::new();
        }
        // Sayfa başına 8 sonuç var; ilk iki sayfa birlikte istenir.
        let url1 = format!("{BASE_URL}/?s={}", enc(q));
        let url2 = format!("{BASE_URL}/page/2/?s={}", enc(q));
        let (h1, h2) = tokio::join!(
            net::get_html(&url1, Some(BASE_URL)),
            net::get_html(&url2, Some(&url1)),
        );
        merge_pages([h1, h2])
    }

    async fn get_popular(&self) -> Vec<MediaItem> {
        let url1 = format!("{BASE_URL}/");
        let url2 = format!("{BASE_URL}/page/2/");
        let (h1, h2) = tokio::join!(
            net::get_html(&url1, None),
            net::get_html(&url2, Some(BASE_URL)),
        );

        merge_pages([h1, h2])
    }

    async fn get_details(&self, url: &str) -> Option<MediaItem> {
        let html = net::get_html(url, Some(BASE_URL)).await?;
        parse_details(&html, url)
    }

    async fn extract_stream(&self, url: &str) -> Option<StreamResult> {
        let html = net::get_html(url, Some(BASE_URL)).await?;
        let candidates = parse_embed_candidates(&html, url);
        if candidates.is_empty() {
            return None;
        }

        let tasks = candidates
            .into_iter()
            .take(6)
            .map(|c| resolve_candidate(c, url));
        let variants: Vec<StreamVariant> = join_all(tasks).await.into_iter().flatten().collect();
        build_result(variants)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::providers::common::fixture_support::assert_cards;

    const LISTING_HTML: &str = r#"<!DOCTYPE html>
<html><body>
<div id="loop-container" class="loop-container">
  <div class="post-38005 post type-post status-publish has-post-thumbnail hentry excerpt odd">
    <a class="featured-image-link" href="https://rarefilmm.com/2026/12/dita-saxova-1968/">
      <div class='featured-image' style='background-image: url(https://rarefilmm.com/wp-content/uploads/2026/12/ditasaxova.jpeg)'></div>
    </a>
    <div class="excerpt-container">
      <div class='excerpt-header'>
        <h2 class='excerpt-title'>
          <a href="https://rarefilmm.com/2026/12/dita-saxova-1968/">DITA SAXOVÁ (1968)</a>
        </h2>
      </div>
      <div class='excerpt-content'>
        <article>
          <p>Dita, beautiful 18-year-old girl in communist Prague lives in a hostel with her friends.</p>
          <div class="more-link-wrapper"><a class="more-link" href="https://rarefilmm.com/2026/12/dita-saxova-1968/">WATCH HERE</a></div>
        </article>
      </div>
    </div>
  </div>
  <div class="post-36508 post type-post status-publish has-post-thumbnail hentry excerpt even">
    <a class="featured-image-link" href="https://rarefilmm.com/2026/06/loeuvre-au-noir-1988/">
      <div class='featured-image' style="background-image: url('https://rarefilmm.com/wp-content/uploads/2026/06/L_oeuvre-au-noirr.jpg')"></div>
    </a>
    <div class="excerpt-container">
      <div class='excerpt-header'>
        <h2 class='excerpt-title'>
          <a href="https://rarefilmm.com/2026/06/loeuvre-au-noir-1988/"><span class="entry-title-primary">L&#8217;OEUVRE AU NOIR (1988)</span> <span class="entry-subtitle">AKA THE ABYSS</span></a>
        </h2>
      </div>
      <div class='excerpt-content'>
        <article>
          <p>André Delvaux&#8217;s final feature film based on the novel by Marguerite Yourcenar.</p>
        </article>
      </div>
    </div>
  </div>
  <div class="post-13314 page type-page status-publish hentry excerpt odd">
    <div class="excerpt-container">
      <div class='excerpt-header'>
        <h2 class='excerpt-title'>
          <a href="https://rarefilmm.com/browse/">BROWSE</a>
        </h2>
      </div>
    </div>
  </div>
</div>
</body></html>"#;

    const DETAIL_HTML: &str = r#"<!DOCTYPE html>
<html>
<head>
  <meta property="og:title" content="L&#8217;oeuvre au noir (1988)" />
  <meta property="og:image" content="https://rarefilmm.com/wp-content/uploads/2026/06/L_oeuvre-au-noirr.jpg" />
  <meta property="og:description" content="Fallback descWATCH HEREL&#8217;oeuvre au noir (1988)" />
</head>
<body>
  <div class='featured-image' style='background-image: url(https://rarefilmm.com/wp-content/uploads/2026/06/L_oeuvre-au-noirr.jpg)'></div>
  <h1 class='entry-title'><span class="entry-title-primary">L&#8217;oeuvre au noir (1988)</span> <span class="entry-subtitle">AKA The Abyss</span></h1>
  <div class="entry-content">
    <article>
      <p>André Delvaux&#8217;s final feature film tells the story of Zeno, a doctor and alchemist in 16th-century Europe.</p>
      <p><strong><u>Director:</u></strong> André Delvaux.</p>
      <p><iframe src="//ok.ru/videoembed/17206774467238?nochat=1" width="640" height="400"></iframe></p>
      <p><iframe src="//ok.ru/videoembed/17206774467238" width="640" height="400"></iframe></p>
      <p><iframe class="rumble" src="https://rumble.com/embed/v776n4a/?pub=1o4z2s" width="640" height="400"></iframe></p>
      <p><iframe src="https://www.youtube.com/embed/dQw4w9WgXcQ"></iframe></p>
      <p><iframe src="https://archive.org/embed/nosferatu_1922"></iframe></p>
    </article>
  </div>
</body></html>"#;

    #[test]
    fn parses_listing_and_skips_static_pages() {
        let items = parse_cards(LISTING_HTML);
        assert_cards(&items, 2);
        assert_eq!(items.len(), 2, "static type-page must be filtered out");

        assert_eq!(items[0].title, "DITA SAXOVÁ");
        assert_eq!(items[0].original_title, None);
        assert_eq!(items[0].year.as_deref(), Some("1968"));
        assert_eq!(
            items[0].poster,
            "https://rarefilmm.com/wp-content/uploads/2026/12/ditasaxova.jpeg"
        );
        assert_eq!(items[0].provider_id, "rarefilmm");
        assert_eq!(items[0].provider_name, "Rarefilmm");
        assert_eq!(items[0].media_type, MediaType::Movie);
        assert!(items[0]
            .description
            .as_deref()
            .unwrap_or("")
            .contains("communist Prague"));

        assert_eq!(items[1].title, "L’OEUVRE AU NOIR");
        assert_eq!(items[1].original_title.as_deref(), Some("THE ABYSS"));
        assert_eq!(items[1].year.as_deref(), Some("1988"));
        assert_eq!(
            items[1].poster,
            "https://rarefilmm.com/wp-content/uploads/2026/06/L_oeuvre-au-noirr.jpg"
        );
    }

    #[test]
    fn parses_movie_details_and_dedupes_embeds() {
        let url = "https://rarefilmm.com/2026/06/loeuvre-au-noir-1988/";
        let item = parse_details(DETAIL_HTML, url).expect("details should parse");
        assert_eq!(item.title, "L’oeuvre au noir");
        assert_eq!(item.original_title.as_deref(), Some("The Abyss"));
        assert_eq!(item.year.as_deref(), Some("1988"));
        assert_eq!(
            item.poster,
            "https://rarefilmm.com/wp-content/uploads/2026/06/L_oeuvre-au-noirr.jpg"
        );
        assert!(item
            .description
            .as_deref()
            .unwrap_or("")
            .contains("16th-century Europe"));

        let embeds = parse_embed_candidates(DETAIL_HTML, url);
        assert_eq!(
            embeds.len(),
            3,
            "duplicate ok.ru and youtube must be dropped: {embeds:?}"
        );
        assert_eq!(
            embeds[0],
            EmbedCandidate::Iframe {
                url: "https://ok.ru/videoembed/17206774467238?nochat=1".into(),
                label: "OkRu".into(),
            }
        );
        assert_eq!(
            embeds[1],
            EmbedCandidate::Iframe {
                url: "https://rumble.com/embed/v776n4a/?pub=1o4z2s".into(),
                label: "Rumble #2".into(),
            }
        );
        assert_eq!(
            embeds[2],
            EmbedCandidate::Iframe {
                url: "https://archive.org/embed/nosferatu_1922".into(),
                label: "Archive.org #3".into(),
            }
        );
    }

    #[test]
    fn parses_okru_hls_mp4_and_subtitles() {
        let html = r#"<div data-options="{&quot;flashvars&quot;:{&quot;metadata&quot;:{&quot;movie&quot;:{&quot;subtitleTracks&quot;:[{&quot;url&quot;:&quot;//vd1.okcdn.ru/sub.vtt&quot;,&quot;language&quot;:&quot;en&quot;,&quot;isDefault&quot;:false}]},&quot;hlsManifestUrl&quot;:&quot;https:\/\/ok6.vkuser.net\/video.m3u8?id=1\u0026ct=8&quot;,&quot;videos&quot;:[{&quot;name&quot;:&quot;sd&quot;,&quot;url&quot;:&quot;https:\/\/ok6.vkuser.net\/sd.mp4&quot;,&quot;disallowed&quot;:false},{&quot;name&quot;:&quot;hd&quot;,&quot;url&quot;:&quot;https:\/\/ok6.vkuser.net\/hd.mp4&quot;,&quot;disallowed&quot;:false}]}}}"></div>"#;
        let variants = parse_okru_html(html, "https://ok.ru/videoembed/12345", "OkRu");
        assert_eq!(variants.len(), 2);
        assert!(variants[0].is_hls);
        assert_eq!(variants[0].quality, "720p HLS");
        assert_eq!(
            variants[0].stream_url,
            "https://ok6.vkuser.net/video.m3u8?id=1&ct=8"
        );
        assert_eq!(variants[0].subtitles.len(), 1);
        assert_eq!(
            variants[0].subtitles[0].file,
            "https://vd1.okcdn.ru/sub.vtt"
        );
        assert_eq!(variants[0].subtitles[0].language, "en");

        assert!(!variants[1].is_hls);
        assert_eq!(variants[1].quality, "720p");
        assert_eq!(variants[1].stream_url, "https://ok6.vkuser.net/hd.mp4");
    }

    #[test]
    fn parses_rumble_embed_json() {
        let json = r#"{
            "u": {
                "hls": {"url": "https://rumble.com/hls-vod/abc123/playlist.m3u8"},
                "timeline": {"url": "https://cdn.rumble.cloud/preview.mp4"}
            },
            "ua": {
                "mp4": {
                    "360": {"url": "https://cdn.rumble.cloud/360.mp4"},
                    "720": {"url": "https://cdn.rumble.cloud/720.mp4"}
                }
            }
        }"#;
        let variants = parse_rumble_json(json, "Rumble");
        assert_eq!(variants.len(), 2);
        assert!(variants[0].is_hls);
        assert_eq!(
            variants[0].stream_url,
            "https://rumble.com/hls-vod/abc123/playlist.m3u8"
        );
        assert!(!variants[1].is_hls);
        assert_eq!(variants[1].quality, "720p");
        assert_eq!(variants[1].stream_url, "https://cdn.rumble.cloud/720.mp4");
    }

    #[tokio::test]
    #[ignore = "canlı site"]
    async fn live_popular_search_and_stream_plays() {
        let provider = RarefilmmProvider;

        let popular = provider.get_popular().await;
        assert_cards(&popular, 8);
        println!(
            "popular count: {}, first: {} ({})",
            popular.len(),
            popular[0].title,
            popular[0].url
        );

        let search = provider.search("night").await;
        assert!(search.len() > 8, "ikinci sayfa gelmedi: {}", search.len());
        let search = provider.search("noir").await;
        assert!(!search.is_empty(), "search('noir') returned no results");
        println!(
            "search('noir') count: {}, first: {}",
            search.len(),
            search[0].title
        );

        let target = &popular[0];
        let details = provider
            .get_details(&target.url)
            .await
            .expect("get_details failed");
        assert!(!details.title.is_empty());
        assert!(!details.poster.is_empty());
        println!("details: {} ({:?})", details.title, details.year);

        let stream = provider
            .extract_stream(&target.url)
            .await
            .expect("extract_stream returned None");
        assert!(!stream.stream_url.is_empty());
        assert!(!stream.sources.is_empty());
        println!(
            "stream primary: {} (hls={})",
            stream.stream_url, stream.is_hls
        );
        for v in &stream.sources {
            println!(
                "  variant: {} | hls={} | quality={} | subs={}",
                v.label,
                v.is_hls,
                v.quality,
                v.subtitles.len()
            );
        }

        // Verify the extracted stream URL is actually reachable and playable (HTTP 200).
        let resp = net::client()
            .get(&stream.stream_url)
            .header("Referer", &stream.referer)
            .header("Range", "bytes=0-2047")
            .send()
            .await
            .expect("stream HTTP request failed");
        let status = resp.status();
        let ct = resp
            .headers()
            .get("content-type")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .to_string();
        assert!(
            status.is_success() || status.as_u16() == 206,
            "unexpected stream HTTP status {status} for {}",
            stream.stream_url
        );
        if stream.is_hls {
            let body = resp.text().await.expect("failed to read m3u8 body");
            assert!(
                body.contains("#EXTM3U"),
                "HLS stream did not return #EXTM3U (ct={ct}): {}",
                &body[..body.len().min(200)]
            );
        }
        println!("verified playable: HTTP {status}, content-type={ct}");
    }
}
