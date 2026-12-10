//! DiziAsya: Kore, Çin, Japon dizileri, filmleri ve animeleri.
//!
//! Site Next.js App Router kullanır ve verilerini herkese açık `api.diziasya.com/v2`
//! JSON uçlarından çeker:
//! - Popüler / Son Eklenenler: `/contents/top-contents` + `/contents/new-contents`
//!   (yedek: `/diziler` SSR HTML).
//! - Arama: `/contents/instant-search?q=<sorgu>` (yedek: `/arama?q=<sorgu>` HTML).
//! - Ayrıntı: `/contents/<slug>` (tüm sezonlar ve bölümler, filmlerde `movie_content.sources`;
//!   yedek: sayfa HTML'i).
//! - Akış: `/chapters/show?contentSlug=<slug>&chapterNo=<E>&seasonNo=<S>&contentType=<T>`
//!   (yedek: bölüm sayfasındaki Next.js RSC `chapterContent.sources` ve `<iframe>` etiketleri).
//!   `vidmoly.org` ve `ok.ru` gömmeleri önceliklendirilip `net::resolve_embed` ile çözülür.

use std::collections::HashSet;
use std::time::Duration;

use futures::future::join_all;
use once_cell::sync::Lazy;
use regex::Regex;
use serde_json::Value;
use url::Url;

use super::common::*;
use super::trait_def::MediaProvider;
use crate::models::{EpisodeItem, MediaItem, MediaType, StreamResult, StreamVariant};
use crate::net;

const ID: &str = "diziasya";
const NAME: &str = "DiziAsya";
const BASE: &str = "https://diziasya.com";
const API_BASE: &str = "https://api.diziasya.com/v2";

const API_HEADERS: &[(&str, &str)] = &[("Accept", "application/json"), ("Origin", BASE)];

static CONTENT_PATH_RE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"^/(dizi|anime|film|program)/([^/?#]+?)(?:/(?:sezon-(\d+)-)?bolum-(\d+))?/?$")
        .unwrap()
});
static YEAR_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"\b((?:19|20)\d{2})\b").unwrap());
static SITE_SUFFIX_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?i)\s*(?:[-–|]\s*Diziasya.*|\bizle\b.*)$").unwrap());
static RSC_SOURCE_RE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(
        r#"\\?"name\\?"\s*:\s*\\?"([^"\\]+)\\?"\s*,\s*\\?"url\\?"\s*:\s*\\?"((?:https?:)?//[^"\\]+)\\?""#,
    )
    .unwrap()
});
static RSC_SOURCE_URL_FIRST_RE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(
        r#"\\?"url\\?"\s*:\s*\\?"((?:https?:)?//[^"\\]+)\\?"\s*,\s*\\?"host\\?"\s*:\s*\\?"([^"\\]+)\\?""#,
    )
    .unwrap()
});

pub struct DiziasyaProvider;

#[derive(Debug, Clone, PartialEq, Eq)]
struct ParsedUrl {
    kind_path: String,
    slug: String,
    episode: Option<(u32, u32)>,
}

fn is_diziasya_host(url: &str) -> bool {
    Url::parse(url)
        .ok()
        .and_then(|u| {
            u.host_str().map(|h| {
                h.eq_ignore_ascii_case("diziasya.com") || h.eq_ignore_ascii_case("www.diziasya.com")
            })
        })
        .unwrap_or(false)
}

fn content_type_to_path(kind: &str) -> &'static str {
    match kind.trim().to_ascii_uppercase().as_str() {
        "ANIME" => "anime",
        "MOVIE" | "FILM" => "film",
        "SHOW" | "PROGRAM" => "program",
        _ => "dizi",
    }
}

fn path_to_api_type(kind_path: &str) -> &'static str {
    match kind_path.trim().to_ascii_lowercase().as_str() {
        "anime" => "ANIME",
        "film" | "movie" => "MOVIE",
        "program" | "show" => "SHOW",
        _ => "SERIES",
    }
}

fn content_type_to_media_type(kind: &str) -> MediaType {
    if kind.trim().eq_ignore_ascii_case("MOVIE") || kind.trim().eq_ignore_ascii_case("FILM") {
        MediaType::Movie
    } else {
        MediaType::Series
    }
}

fn item_url(kind: &str, slug: &str) -> String {
    format!(
        "{BASE}/{}/{}",
        content_type_to_path(kind),
        slug.trim().trim_matches('/')
    )
}

fn episode_url(kind: &str, slug: &str, season_no: u32, chapter_no: u32) -> String {
    let base = item_url(kind, slug);
    if season_no > 0 {
        format!("{base}/sezon-{season_no}-bolum-{chapter_no}")
    } else {
        format!("{base}/bolum-{chapter_no}")
    }
}

fn parse_content_url(url: &str) -> Option<ParsedUrl> {
    let parsed = Url::parse(url).ok()?;
    let host = parsed.host_str()?;
    if !(host.eq_ignore_ascii_case("diziasya.com") || host.eq_ignore_ascii_case("www.diziasya.com"))
    {
        return None;
    }
    let caps = CONTENT_PATH_RE.captures(parsed.path())?;
    let kind_path = caps[1].to_ascii_lowercase();
    let slug = caps[2].to_string();
    let episode = match caps.get(4) {
        Some(ch) => {
            let chapter_no = ch.as_str().parse::<u32>().ok()?;
            let season_no = caps
                .get(3)
                .and_then(|s| s.as_str().parse::<u32>().ok())
                .unwrap_or(0);
            Some((season_no, chapter_no))
        }
        None => None,
    };
    Some(ParsedUrl {
        kind_path,
        slug,
        episode,
    })
}

fn clean_title(raw: &str) -> String {
    SITE_SUFFIX_RE
        .replace(&net::clean_title(raw), "")
        .trim()
        .to_string()
}

fn unwrap_next_image(raw: &str, base: &str) -> String {
    let abs = net::absolute_url(raw, base);
    if abs.is_empty() {
        return abs;
    }
    if let Ok(parsed) = Url::parse(&abs) {
        if parsed.path() == "/_next/image" {
            if let Some((_, inner)) = parsed.query_pairs().find(|(k, _)| k == "url") {
                let unwrapped = net::absolute_url(inner.as_ref(), base);
                if !unwrapped.is_empty() {
                    return unwrapped;
                }
            }
        }
    }
    abs
}

fn parse_json_u32(v: &Value) -> Option<u32> {
    if let Some(n) = v.as_u64() {
        return u32::try_from(n).ok();
    }
    let s = v.as_str()?.trim();
    if let Ok(n) = s.parse::<u32>() {
        return Some(n);
    }
    let digits: String = s.chars().take_while(|c| c.is_ascii_digit()).collect();
    if digits.is_empty() {
        None
    } else {
        digits.parse::<u32>().ok()
    }
}

fn parse_year_field(v: &Value) -> Option<String> {
    if let Some(n) = v.as_u64() {
        if (1900..=2099).contains(&n) {
            return Some(n.to_string());
        }
    }
    let s = v.as_str()?.trim();
    YEAR_RE.captures(s).map(|c| c[1].to_string())
}

fn parse_rate_field(v: &Value) -> Option<String> {
    let raw = match v.as_str() {
        Some(s) => s.trim().to_string(),
        None => format!("{:.1}", v.as_f64()?),
    };
    let parsed = raw.parse::<f64>().ok()?;
    if parsed <= 0.0 {
        return None;
    }
    let formatted = format!("{parsed:.1}");
    Some(
        formatted
            .strip_suffix(".0")
            .unwrap_or(&formatted)
            .to_string(),
    )
}

fn pick_poster(obj: &Value) -> String {
    for key in ["cover_image", "thumb_image", "slider_image"] {
        if let Some(raw) = obj[key].as_str().map(str::trim).filter(|s| !s.is_empty()) {
            let abs = unwrap_next_image(raw, BASE);
            if !abs.is_empty() {
                return abs;
            }
        }
    }
    String::new()
}

fn item_from_json(obj: &Value) -> Option<MediaItem> {
    let slug = obj["slug"].as_str()?.trim();
    let title = obj["title"].as_str()?.trim();
    if slug.is_empty() || title.is_empty() {
        return None;
    }
    let kind = obj["type"].as_str().unwrap_or("SERIES");
    let original_title = obj["original_title"]
        .as_str()
        .map(str::trim)
        .filter(|o| !o.is_empty() && !o.eq_ignore_ascii_case(title))
        .map(str::to_string);
    let description = obj["plot"]
        .as_str()
        .map(str::trim)
        .filter(|p| !p.is_empty())
        .map(str::to_string);

    Some(MediaItem {
        title: title.to_string(),
        original_title,
        url: item_url(kind, slug),
        poster: pick_poster(obj),
        year: parse_year_field(&obj["publish_year"]),
        rating: parse_rate_field(&obj["rate"]),
        description,
        media_type: content_type_to_media_type(kind),
        provider_id: ID.into(),
        provider_name: NAME.into(),
        ..Default::default()
    })
}

fn parse_json_list(json: &str) -> Vec<MediaItem> {
    let Ok(root) = serde_json::from_str::<Value>(json) else {
        return Vec::new();
    };
    let entries = root
        .as_array()
        .or_else(|| root["data"].as_array())
        .into_iter()
        .flatten();
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for entry in entries {
        if let Some(item) = item_from_json(entry) {
            if seen.insert(item.url.to_ascii_lowercase()) {
                out.push(item);
            }
        }
    }
    out
}

fn parse_html_cards(html: &str, base: &str) -> Vec<MediaItem> {
    let d = doc(html);
    let mut out = Vec::new();
    let mut seen = HashSet::new();

    for a in d.select(&sel(
        "a[href^='/dizi/'], a[href^='/anime/'], a[href^='/film/'], a[href^='/program/'], \
         a[href*='diziasya.com/dizi/'], a[href*='diziasya.com/anime/'], \
         a[href*='diziasya.com/film/'], a[href*='diziasya.com/program/']",
    )) {
        let abs = net::absolute_url(&attr(&a, "href"), base);
        let Some(parsed) = parse_content_url(&abs) else {
            continue;
        };
        let canonical = item_url(path_to_api_type(&parsed.kind_path), &parsed.slug);
        if !seen.insert(canonical.to_ascii_lowercase()) {
            continue;
        }
        let img = first(&a, "img");
        let mut raw_title = img.map(|i| attr(&i, "alt")).unwrap_or_default();
        if raw_title.is_empty() {
            raw_title = attr(&a, "title");
        }
        if raw_title.is_empty() {
            raw_title = text_of(&a);
        }
        let title = clean_title(&raw_title);
        let poster = img
            .map(|i| {
                let raw = net::get_image_src(&i, base);
                unwrap_next_image(&raw, base)
            })
            .unwrap_or_default();
        if title.is_empty() || poster.is_empty() {
            continue;
        }
        let media_type = if parsed.kind_path == "film" {
            MediaType::Movie
        } else {
            MediaType::Series
        };
        out.push(MediaItem {
            title,
            url: canonical,
            poster,
            media_type,
            provider_id: ID.into(),
            provider_name: NAME.into(),
            ..Default::default()
        });
        if out.len() >= 24 {
            break;
        }
    }
    out
}

fn parse_details_json(json: &str, requested_url: &str) -> Option<MediaItem> {
    let root: Value = serde_json::from_str(json).ok()?;
    let mut item = item_from_json(&root)?;
    let kind = root["type"].as_str().unwrap_or("SERIES");
    let slug = root["slug"].as_str().unwrap_or("").trim();

    let mut episodes = Vec::new();
    let mut seen_ep = HashSet::new();

    if let Some(seasons) = root["seasons"].as_array() {
        for season in seasons {
            let raw_season_no = parse_json_u32(&season["number"]).unwrap_or(1);
            let display_season = raw_season_no.max(1);
            if let Some(chapters) = season["chapters"].as_array() {
                for chapter in chapters {
                    let Some(ep_no) = parse_json_u32(&chapter["number"]).filter(|n| *n >= 1) else {
                        continue;
                    };
                    if !seen_ep.insert((display_season, ep_no)) {
                        continue;
                    }
                    let ch_title = chapter["title"].as_str().unwrap_or("").trim();
                    let ep_title = if ch_title.is_empty() {
                        format!("{display_season}. Sezon {ep_no}. Bölüm")
                    } else {
                        format!("{display_season}. Sezon {ep_no}. Bölüm - {ch_title}")
                    };
                    episodes.push(EpisodeItem {
                        title: ep_title,
                        url: episode_url(kind, slug, raw_season_no, ep_no),
                        season: display_season,
                        episode: ep_no,
                    });
                }
            }
        }
    }
    episodes.sort_by_key(|e| (e.season, e.episode));
    item.episodes = episodes;

    if item.url.is_empty() {
        item.url = requested_url.to_string();
    }
    Some(item)
}

fn parse_details_html(html: &str, url: &str) -> Option<MediaItem> {
    let d = doc(html);
    let raw_title = doc_first(&d, "h1")
        .map(|h| text_of(&h))
        .filter(|t| !t.trim().is_empty())
        .or_else(|| {
            doc_first(&d, "meta[property='og:title']")
                .map(|m| attr(&m, "content"))
                .filter(|t| !t.trim().is_empty())
        })?;
    let title = clean_title(&raw_title);
    if title.is_empty() {
        return None;
    }

    let poster = doc_first(&d, "meta[property='og:image']")
        .map(|m| unwrap_next_image(&attr(&m, "content"), url))
        .unwrap_or_default();
    let description = doc_first(&d, "meta[name='description']")
        .map(|m| {
            net::decode_entities(&attr(&m, "content"))
                .trim()
                .to_string()
        })
        .filter(|s| !s.is_empty());

    let parsed_req = parse_content_url(url);
    let media_type = match parsed_req.as_ref().map(|p| p.kind_path.as_str()) {
        Some("film") => MediaType::Movie,
        _ => MediaType::Series,
    };

    let mut episodes = Vec::new();
    let mut seen = HashSet::new();
    for a in d.select(&sel("a[href*='bolum-']")) {
        let href = net::absolute_url(&attr(&a, "href"), url);
        if !is_diziasya_host(&href) {
            continue;
        }
        let Some(p) = parse_content_url(&href) else {
            continue;
        };
        let Some((s_raw, ep)) = p.episode else {
            continue;
        };
        if ep == 0 {
            continue;
        }
        if let Some(ref req) = parsed_req {
            if !p.slug.eq_ignore_ascii_case(&req.slug) {
                continue;
            }
        }
        let season = s_raw.max(1);
        if !seen.insert((season, ep)) {
            continue;
        }
        episodes.push(EpisodeItem {
            title: format!("{season}. Sezon {ep}. Bölüm"),
            url: href,
            season,
            episode: ep,
        });
    }
    episodes.sort_by_key(|e| (e.season, e.episode));

    Some(MediaItem {
        title,
        url: url.to_string(),
        poster,
        description,
        media_type,
        provider_id: ID.into(),
        provider_name: NAME.into(),
        episodes,
        ..Default::default()
    })
}

fn source_priority(embed_url: &str, name: &str) -> u8 {
    let u = embed_url.to_ascii_lowercase();
    let n = name.to_ascii_lowercase();
    if u.contains("vidmoly") || n.contains("vidmoly") {
        0
    } else if u.contains("ok.ru") || u.contains("odnoklassniki") || n.contains("okru") {
        1
    } else if u.contains("sibnet")
        || u.contains("mail.ru")
        || u.contains("vk.com")
        || u.contains("vudeo")
        || u.contains("uqload")
        || u.contains("voe.")
    {
        2
    } else if u.contains("streamtape")
        || u.contains("morencius")
        || u.contains("lplaygo")
        || u.contains("duskandducats")
        || u.contains("dzyedge")
        || u.contains("abyssplayer")
    {
        3
    } else if u.contains("video.diziasya.com") {
        9
    } else if u.contains("uns.bio") || u.contains("p2pplay") || u.contains("rpmplay") {
        8
    } else {
        5
    }
}

fn normalize_label(raw_name: &str, embed_url: &str, idx: usize) -> String {
    let lower = embed_url.to_ascii_lowercase();
    if lower.contains("vidmoly") {
        return "VidMoly".into();
    }
    if lower.contains("ok.ru") || lower.contains("odnoklassniki") {
        return "OkRu".into();
    }
    let trimmed = raw_name.trim();
    if !trimmed.is_empty() {
        trimmed.to_string()
    } else {
        format!("Kaynak {}", idx + 1)
    }
}

fn extract_sources_array(arr: &[Value]) -> Vec<(String, String)> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for entry in arr {
        let Some(raw_url) = entry["url"]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        else {
            continue;
        };
        let raw_name = entry["name"].as_str().unwrap_or("");
        let abs = net::absolute_url(raw_url, BASE);
        if abs.is_empty() || net::is_youtube_url(&abs) || !seen.insert(abs.to_ascii_lowercase()) {
            continue;
        }
        let label = normalize_label(raw_name, &abs, out.len());
        out.push((abs, label));
    }
    out.sort_by_key(|(u, label)| source_priority(u, label));
    out
}

fn parse_chapter_sources_json(json: &str) -> Vec<(String, String)> {
    let Ok(root) = serde_json::from_str::<Value>(json) else {
        return Vec::new();
    };
    let arr = root["chapter"]["chapterContent"]["sources"]
        .as_array()
        .or_else(|| root["chapterContent"]["sources"].as_array())
        .or_else(|| root["movie_content"]["sources"].as_array())
        .or_else(|| root["sources"].as_array());
    match arr {
        Some(list) => extract_sources_array(list),
        None => Vec::new(),
    }
}

fn parse_html_sources(html: &str, page_url: &str) -> Vec<(String, String)> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();

    for caps in RSC_SOURCE_RE.captures_iter(html) {
        let name = caps[1].trim();
        let raw_url = caps[2].replace("\\/", "/");
        let abs = net::absolute_url(&raw_url, page_url);
        if abs.is_empty() || net::is_youtube_url(&abs) || !seen.insert(abs.to_ascii_lowercase()) {
            continue;
        }
        let label = normalize_label(name, &abs, out.len());
        out.push((abs, label));
    }

    for caps in RSC_SOURCE_URL_FIRST_RE.captures_iter(html) {
        let raw_url = caps[1].replace("\\/", "/");
        let host = caps[2].trim();
        let abs = net::absolute_url(&raw_url, page_url);
        if abs.is_empty() || net::is_youtube_url(&abs) || !seen.insert(abs.to_ascii_lowercase()) {
            continue;
        }
        let label = normalize_label(host, &abs, out.len());
        out.push((abs, label));
    }

    let d = doc(html);
    for ifr in d.select(&sel("iframe")) {
        let raw = iframe_src(&ifr);
        let abs = net::absolute_url(&raw, page_url);
        if abs.is_empty() || net::is_youtube_url(&abs) || !seen.insert(abs.to_ascii_lowercase()) {
            continue;
        }
        let label = normalize_label("", &abs, out.len());
        out.push((abs, label));
    }

    out.sort_by_key(|(u, label)| source_priority(u, label));
    out
}

async fn api_get(path: &str) -> Option<String> {
    net::get_with_headers(
        &format!("{API_BASE}{path}"),
        API_HEADERS,
        Some(&format!("{BASE}/")),
    )
    .await
}

fn first_episode_from_details_json(json: &str) -> Option<(String, u32, u32)> {
    let root: Value = serde_json::from_str(json).ok()?;
    let kind = root["type"].as_str().unwrap_or("SERIES").to_string();
    let seasons = root["seasons"].as_array()?;
    let mut best: Option<(u32, u32)> = None;
    for s in seasons {
        let s_no = parse_json_u32(&s["number"]).unwrap_or(1);
        if let Some(chapters) = s["chapters"].as_array() {
            for ch in chapters {
                let Some(ep_no) = parse_json_u32(&ch["number"]).filter(|n| *n >= 1) else {
                    continue;
                };
                best = match best {
                    Some(cur) if cur <= (s_no, ep_no) => Some(cur),
                    _ => Some((s_no, ep_no)),
                };
            }
        }
    }
    best.map(|(s, e)| (kind, s, e))
}

#[async_trait::async_trait]
impl MediaProvider for DiziasyaProvider {
    fn id(&self) -> &'static str {
        ID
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
        let q = query.trim();
        if q.is_empty() {
            return Vec::new();
        }
        if let Some(json) = api_get(&format!("/contents/instant-search?q={}", enc(q))).await {
            let items = parse_json_list(&json);
            if !items.is_empty() {
                return items;
            }
        }
        if let Some(html) = net::get_html(
            &format!("{BASE}/arama?q={}", enc(q)),
            Some(&format!("{BASE}/")),
        )
        .await
        {
            return parse_html_cards(&html, BASE);
        }
        Vec::new()
    }

    async fn get_popular(&self) -> Vec<MediaItem> {
        let (top_json, new_json) = tokio::join!(
            api_get("/contents/top-contents"),
            api_get("/contents/new-contents?take=24&page=1"),
        );

        let mut merged = Vec::new();
        let mut seen = HashSet::new();
        for body in [top_json, new_json].into_iter().flatten() {
            for item in parse_json_list(&body) {
                if seen.insert(item.url.to_ascii_lowercase()) {
                    merged.push(item);
                    if merged.len() >= 24 {
                        break;
                    }
                }
            }
            if merged.len() >= 24 {
                break;
            }
        }
        if !merged.is_empty() {
            return merged;
        }

        for path in ["/diziler", "/son-eklenenler", "/"] {
            if let Some(html) =
                net::get_html(&format!("{BASE}{path}"), Some(&format!("{BASE}/"))).await
            {
                let items = parse_html_cards(&html, BASE);
                if !items.is_empty() {
                    return items;
                }
            }
        }
        Vec::new()
    }

    async fn get_details(&self, url: &str) -> Option<MediaItem> {
        if let Some(parsed) = parse_content_url(url) {
            if let Some(json) = api_get(&format!("/contents/{}", enc(&parsed.slug))).await {
                if let Some(details) = parse_details_json(&json, url) {
                    return Some(details);
                }
            }
        }
        let html = net::get_html(url, Some(&format!("{BASE}/"))).await?;
        parse_details_html(&html, url)
    }

    async fn extract_stream(&self, url: &str) -> Option<StreamResult> {
        let parsed = parse_content_url(url);
        let mut embeds: Vec<(String, String)> = Vec::new();
        let mut target_url = url.to_string();

        if let Some(ref p) = parsed {
            if let Some((season_no, chapter_no)) = p.episode {
                let api_type = path_to_api_type(&p.kind_path);
                let path = format!(
                    "/chapters/show?contentSlug={}&chapterNo={chapter_no}&seasonNo={season_no}&contentType={api_type}",
                    enc(&p.slug)
                );
                if let Some(json) = api_get(&path).await {
                    embeds = parse_chapter_sources_json(&json);
                }
            } else if p.kind_path == "film" {
                if let Some(json) = api_get(&format!("/contents/{}", enc(&p.slug))).await {
                    embeds = parse_chapter_sources_json(&json);
                }
            } else if let Some(details_json) = api_get(&format!("/contents/{}", enc(&p.slug))).await
            {
                if let Some((kind, season_no, chapter_no)) =
                    first_episode_from_details_json(&details_json)
                {
                    target_url = episode_url(&kind, &p.slug, season_no, chapter_no);
                    let path = format!(
                        "/chapters/show?contentSlug={}&chapterNo={chapter_no}&seasonNo={season_no}&contentType={kind}",
                        enc(&p.slug)
                    );
                    if let Some(json) = api_get(&path).await {
                        embeds = parse_chapter_sources_json(&json);
                    }
                }
            }
        }

        if embeds.is_empty() {
            if let Some(html) = net::get_html(&target_url, Some(&format!("{BASE}/"))).await {
                embeds = parse_html_sources(&html, &target_url);
            }
        }

        if embeds.is_empty() {
            return None;
        }

        let referer = target_url.as_str();
        let tasks = embeds.into_iter().take(5).map(|(embed, label)| async move {
            let is_okru = {
                let lower = embed.to_ascii_lowercase();
                lower.contains("ok.ru") || lower.contains("odnoklassniki")
            };
            let attempts = if is_okru { 2 } else { 1 };
            let mut resolved = None;
            for attempt in 0..attempts {
                if attempt > 0 {
                    tokio::time::sleep(Duration::from_millis(500)).await;
                }
                resolved = tokio::time::timeout(
                    Duration::from_secs(10),
                    net::resolve_embed(&embed, referer),
                )
                .await
                .ok()
                .flatten()
                .filter(|r| !r.stream_url.is_empty());
                if resolved.is_some() {
                    break;
                }
            }
            let res = resolved?;
            let mut variant = variant_from(res, &label);
            if variant.referer.is_empty() {
                variant.referer = embed;
            }
            Some(variant)
        });

        let variants: Vec<StreamVariant> = join_all(tasks).await.into_iter().flatten().collect();
        build_result(variants)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::providers::common::fixture_support::*;

    #[test]
    fn parses_content_and_episode_urls() {
        assert_eq!(
            parse_content_url("https://diziasya.com/dizi/our-blues"),
            Some(ParsedUrl {
                kind_path: "dizi".into(),
                slug: "our-blues".into(),
                episode: None,
            })
        );
        assert_eq!(
            parse_content_url("https://diziasya.com/dizi/our-blues/sezon-1-bolum-15"),
            Some(ParsedUrl {
                kind_path: "dizi".into(),
                slug: "our-blues".into(),
                episode: Some((1, 15)),
            })
        );
        assert_eq!(
            parse_content_url("https://diziasya.com/anime/solo-leveling/sezon-2-bolum-3/"),
            Some(ParsedUrl {
                kind_path: "anime".into(),
                slug: "solo-leveling".into(),
                episode: Some((2, 3)),
            })
        );
        assert_eq!(
            parse_content_url("https://diziasya.com/film/again-1997"),
            Some(ParsedUrl {
                kind_path: "film".into(),
                slug: "again-1997".into(),
                episode: None,
            })
        );
        assert_eq!(
            parse_content_url("https://diziasya.com/dizi/special/bolum-1"),
            Some(ParsedUrl {
                kind_path: "dizi".into(),
                slug: "special".into(),
                episode: Some((0, 1)),
            })
        );
        assert_eq!(
            parse_content_url("https://example.com/dizi/our-blues"),
            None
        );
    }

    #[test]
    fn parses_instant_search_and_new_contents_json() {
        let search_json = r#"[
            {
                "id": "1",
                "title": "Welcome Back, First Love.",
                "original_title": "おかえり、初恋。",
                "slug": "welcome-back-first-love",
                "type": "SERIES",
                "cover_image": "https://api.diziasya.com/v2/images/posters/72dffaf04703cef1481b.webp",
                "rate": "10.00",
                "publish_year": "2026"
            },
            {
                "id": "2",
                "title": "Solo Leveling",
                "original_title": "나 혼자만 레벨업",
                "slug": "solo-leveling",
                "type": "ANIME",
                "cover_image": "https://pub-bf3eef1e30be4acfbce23813331496bb.r2.dev/solo.webp",
                "rate": "8.3",
                "publish_year": "2024"
            },
            {
                "id": "3",
                "title": "Again 1997",
                "original_title": "어게인 1997",
                "slug": "again-1997",
                "type": "MOVIE",
                "cover_image": "https://api.diziasya.com/v2/images/posters/again.webp",
                "rate": "7.3",
                "publish_year": "2024"
            }
        ]"#;

        let items = parse_json_list(search_json);
        assert_cards(&items, 3);
        assert_eq!(
            items[0].url,
            "https://diziasya.com/dizi/welcome-back-first-love"
        );
        assert_eq!(items[0].media_type, MediaType::Series);
        assert_eq!(items[0].rating.as_deref(), Some("10"));
        assert_eq!(items[0].year.as_deref(), Some("2026"));
        assert_eq!(items[0].provider_id, "diziasya");
        assert_eq!(items[0].provider_name, "DiziAsya");

        assert_eq!(items[1].url, "https://diziasya.com/anime/solo-leveling");
        assert_eq!(items[1].media_type, MediaType::Series);
        assert_eq!(items[1].rating.as_deref(), Some("8.3"));

        assert_eq!(items[2].url, "https://diziasya.com/film/again-1997");
        assert_eq!(items[2].media_type, MediaType::Movie);

        let wrapped = r#"{"data":[{"title":"Our Blues","slug":"our-blues","type":"SERIES","cover_image":"https://api.diziasya.com/v2/images/posters/ob.webp"}]}"#;
        let latest = parse_json_list(wrapped);
        assert_cards(&latest, 1);
        assert_eq!(latest[0].url, "https://diziasya.com/dizi/our-blues");
    }

    #[test]
    fn parses_ssr_html_cards_and_unwraps_next_image() {
        let html = r#"
        <a href="/dizi/our-blues">
            <img alt="Our Blues" src="/_next/image?url=https%3A%2F%2Fapi.diziasya.com%2Fv2%2Fimages%2Fposters%2Faac235a59e1b397a7d3a.webp&amp;w=640&amp;q=75" />
        </a>
        <a href="/dizi/our-blues/sezon-1-bolum-15">
            <img alt="Our Blues" src="/_next/image?url=https%3A%2F%2Fapi.diziasya.com%2Fv2%2Fimages%2Fposters%2Faac235a59e1b397a7d3a.webp&amp;w=640&amp;q=75" />
        </a>
        <a href="/film/again-1997">
            <img alt="Again 1997" src="https://api.diziasya.com/v2/images/posters/again.webp" />
        </a>
        "#;

        let cards = parse_html_cards(html, BASE);
        assert_cards(&cards, 2);
        assert_eq!(cards.len(), 2);
        assert_eq!(cards[0].url, "https://diziasya.com/dizi/our-blues");
        assert_eq!(
            cards[0].poster,
            "https://api.diziasya.com/v2/images/posters/aac235a59e1b397a7d3a.webp"
        );
        assert_eq!(cards[1].url, "https://diziasya.com/film/again-1997");
        assert_eq!(cards[1].media_type, MediaType::Movie);
    }

    #[test]
    fn parses_multi_season_details_json() {
        let json = r#"{
            "type": "SERIES",
            "title": "Good Partner",
            "original_title": "굿파트너",
            "plot": "Yıldız avukat Cha Eun Gyeong ve çaylak Han Yu Ri.",
            "cover_image": "https://pub-bf3eef1e30be4acfbce23813331496bb.r2.dev/gp.webp",
            "slug": "good-partner",
            "publish_year": "2024",
            "rate": "10",
            "seasons": [
                {
                    "number": 2,
                    "chapters": [
                        {"number": "2", "title": ""},
                        {"number": "1", "title": "Yeni Başlangıç"}
                    ]
                },
                {
                    "number": 1,
                    "chapters": [
                        {"number": "2", "title": ""},
                        {"number": "1", "title": ""}
                    ]
                }
            ]
        }"#;

        let item = parse_details_json(json, "https://diziasya.com/dizi/good-partner").unwrap();
        assert_eq!(item.title, "Good Partner");
        assert_eq!(item.original_title.as_deref(), Some("굿파트너"));
        assert_eq!(item.year.as_deref(), Some("2024"));
        assert_episodes(&item.episodes);
        assert_eq!(item.episodes.len(), 4);
        assert_eq!((item.episodes[0].season, item.episodes[0].episode), (1, 1));
        assert_eq!(
            item.episodes[0].url,
            "https://diziasya.com/dizi/good-partner/sezon-1-bolum-1"
        );
        assert_eq!((item.episodes[2].season, item.episodes[2].episode), (2, 1));
        assert!(item.episodes[2].title.contains("Yeni Başlangıç"));
    }

    #[test]
    fn parses_and_prioritizes_chapter_and_rsc_sources() {
        let chapter_json = r#"{
            "chapter": {
                "chapterContent": {
                    "sources": [
                        {"position": 0, "name": "Klaus", "url": "https://video.diziasya.com/embed?i=abc"},
                        {"position": 1, "name": "Turbo", "url": "https://duskandducats.com/miom"},
                        {"position": 2, "name": "OKRU", "url": "//ok.ru/videoembed/17353582054056?nochat=1"},
                        {"position": 3, "name": "Vidmoly", "url": "https://vidmoly.org/embed-m2bwbkjjbtj0.html"},
                        {"position": 4, "name": "YouTube", "url": "https://www.youtube.com/embed/abc"}
                    ]
                }
            }
        }"#;

        let sources = parse_chapter_sources_json(chapter_json);
        assert_eq!(sources.len(), 4);
        assert_eq!(sources[0].0, "https://vidmoly.org/embed-m2bwbkjjbtj0.html");
        assert_eq!(sources[0].1, "VidMoly");
        assert_eq!(
            sources[1].0,
            "https://ok.ru/videoembed/17353582054056?nochat=1"
        );
        assert_eq!(sources[1].1, "OkRu");
        assert_eq!(sources[3].0, "https://video.diziasya.com/embed?i=abc");

        let rsc_html = r#"<script>self.__next_f.push([1,"\"chapterContent\":{\"sources\":[{\"name\":\"OKRU\",\"url\":\"https://ok.ru/videoembed/17353582054056?nochat=1\",\"host\":\"ok.ru\"},{\"name\":\"Vidmoly\",\"url\":\"https://vidmoly.org/embed-4tcowfyom45g.html\",\"host\":\"vidmoly.org\"}]}"])</script>"#;
        let rsc_sources = parse_html_sources(
            rsc_html,
            "https://diziasya.com/dizi/our-blues/sezon-1-bolum-1",
        );
        assert_eq!(rsc_sources.len(), 2);
        assert_eq!(
            rsc_sources[0].0,
            "https://vidmoly.org/embed-4tcowfyom45g.html"
        );
        assert_eq!(
            rsc_sources[1].0,
            "https://ok.ru/videoembed/17353582054056?nochat=1"
        );
    }

    #[tokio::test]
    #[ignore = "canlı site"]
    async fn live_diziasya_popular_search_details_and_hls_playback() {
        use crate::sites::SendSite;
        use reqwest::header::REFERER;

        let p = DiziasyaProvider;

        let popular = p.get_popular().await;
        assert_cards(&popular, 10);
        println!("popular count: {}", popular.len());

        let found = p.search("our blues").await;
        assert_cards(&found, 1);
        let target = found
            .iter()
            .find(|i| i.url.ends_with("/dizi/our-blues"))
            .unwrap_or(&found[0]);
        println!("search hit: {} -> {}", target.title, target.url);

        let details = p.get_details(&target.url).await.expect("ayrıntı yok");
        assert_episodes(&details.episodes);
        println!(
            "details: {} ({} episodes)",
            details.title,
            details.episodes.len()
        );

        let res = p
            .extract_stream(&details.episodes[0].url)
            .await
            .expect("akış yok");
        assert!(!res.sources.is_empty(), "boş sources");
        println!("stream: {} (hls={})", res.stream_url, res.is_hls);
        println!("sources: {:#?}", res.sources);

        let mut req = net::client().get(&res.stream_url);
        if !res.referer.is_empty() {
            req = req.header(REFERER, &res.referer);
        }
        let resp = req.send_site().await.expect("stream isteği başarısız");
        assert_eq!(
            resp.status(),
            reqwest::StatusCode::OK,
            "stream HTTP {}: {}",
            resp.status(),
            res.stream_url
        );

        let body = resp.text().await.expect("playlist okunamadı");
        assert!(
            body.trim_start().starts_with("#EXTM3U"),
            "HTTP 200 yanıtı #EXTM3U değil: {}",
            &body[..body.len().min(200)]
        );
        println!("verified HTTP 200 #EXTM3U ({} bytes)", body.len());
    }
}
