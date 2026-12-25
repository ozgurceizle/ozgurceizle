//! AniKare (`animeizle.net`): Türkçe altyazılı anime dizi ve filmleri.
//!
//! Site bir Next.js App Router uygulamasıdır; tüm katalog, arama, bölüm ve
//! oynatıcı verileri sunucu tarafından HTML + RSC (`self.__next_f.push`) içine
//! gömülü gelir:
//!
//! - Popüler: `/animeler/` (`li.bw-card`), yedek olarak `/` (`li.card`).
//! - Arama: `/ara/?q=<sorgu>` (`li.card`; `/anime/<slug>/` dizi, `/film/<slug>/` film).
//! - Ayrıntı: `/anime/<slug>/` veya `/film/<slug>/`; tüm sezon ve bölümler RSC
//!   içindeki `episodeNumbers` / `seasons` nesnesinden (HTML `a.ep-tile` yedekli)
//!   alınır.
//! - Oynatma: `/anime/<slug>/sezon-<s>/bolum-<e>/` veya `/film/<slug>/`
//!   sayfasındaki RSC `list` dizisi; Tau Video gömmeleri `/api/video/<id>` ile
//!   doğrudan MP4'e çözülür, `/api/oynat/...` akışları doğrudan kullanılır,
//!   diğer gömmeler (OK.ru / Odnoklassniki, Sibnet, Vidmoly…) genel çözücüye gider.

use std::collections::HashSet;

use futures::future::join_all;
use once_cell::sync::Lazy;
use regex::Regex;
use serde_json::Value;

use super::common::*;
use super::trait_def::MediaProvider;
use crate::models::{EpisodeItem, MediaItem, MediaType, StreamResult, StreamVariant};
use crate::net;

const ID: &str = "animeizle";
const BASE: &str = "https://animeizle.net";
const NAME: &str = "AniKare";
const TAU: &str = "https://tau-video.xyz";
/// Sitenin kendi akışlarından (`/api/oynat/`) en çok bu kadarı sunulur.
const MAX_OWN: usize = 8;

static EP_PATH_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?i)/sezon-(\d+)/bolum-(\d+)/?").unwrap());
static ANIME_SLUG_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)/anime/([^/?#]+)").unwrap());
static TAU_ID_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?i)tau-video\.[a-z]+/embed/([A-Za-z0-9]+)").unwrap());

pub struct AnimeizleProvider;

#[derive(Debug, Clone, PartialEq, Eq)]
struct RawSource {
    fansub: String,
    tur: String,
    ad: String,
    url: String,
    kind: String,
    quality: String,
}

fn is_film_url(url: &str) -> bool {
    url.to_ascii_lowercase().contains("/film/")
}

fn is_media_path(url: &str) -> bool {
    let lower = url.to_ascii_lowercase();
    lower.contains("/anime/") || lower.contains("/film/")
}

fn is_episode_url(url: &str) -> bool {
    EP_PATH_RE.is_match(url)
}

fn anime_slug(url: &str) -> Option<String> {
    ANIME_SLUG_RE
        .captures(url)
        .and_then(|c| c.get(1))
        .map(|m| m.as_str().to_string())
        .filter(|s| !s.is_empty())
}

/// Strips `/sezon-<s>/bolum-<e>/` from an episode URL to obtain the series page URL.
fn canonical_detail_url(url: &str) -> String {
    let stripped = if let Some(m) = EP_PATH_RE.find(url) {
        &url[..m.start()]
    } else {
        url.split(['?', '#']).next().unwrap_or(url)
    };
    let trimmed = stripped.trim_end_matches('/');
    if trimmed.is_empty() {
        String::new()
    } else {
        format!("{trimmed}/")
    }
}

fn normalize_score(raw: &str) -> Option<String> {
    let cleaned: String = raw
        .trim()
        .replace(',', ".")
        .chars()
        .filter(|c| c.is_ascii_digit() || *c == '.')
        .collect();
    let val: f64 = cleaned.parse().ok()?;
    if val > 0.0 && val <= 10.0 {
        Some(format!("{val:.1}"))
    } else {
        None
    }
}

fn parse_quality_height(q: &str) -> u32 {
    let digits: String = q.chars().filter(|c| c.is_ascii_digit()).collect();
    digits.parse().unwrap_or(0)
}

fn clean_str(v: &Value) -> Option<String> {
    v.as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != "$undefined")
        .map(str::to_string)
}

fn truncate_label(raw: &str, max_chars: usize) -> String {
    let trimmed = raw.trim();
    if trimmed.chars().count() <= max_chars {
        trimmed.to_string()
    } else {
        let mut s: String = trimmed.chars().take(max_chars.saturating_sub(1)).collect();
        s.push('…');
        s
    }
}

/// Extracts and concatenates all decoded Next.js RSC flight chunks (`self.__next_f.push([1,"..."])`).
fn extract_rsc_payload(html: &str) -> String {
    const MARKER: &str = "self.__next_f.push([1,";
    let mut out = String::new();
    let bytes = html.as_bytes();
    let mut pos = 0;

    while let Some(rel) = html[pos..].find(MARKER) {
        let mut i = pos + rel + MARKER.len();
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        if i >= bytes.len() || bytes[i] != b'"' {
            pos = i;
            continue;
        }
        let start = i;
        i += 1;
        let mut escaped = false;
        while i < bytes.len() {
            let b = bytes[i];
            if escaped {
                escaped = false;
            } else if b == b'\\' {
                escaped = true;
            } else if b == b'"' {
                break;
            }
            i += 1;
        }
        if i < bytes.len() && bytes[i] == b'"' {
            let literal = &html[start..=i];
            if let Ok(decoded) = serde_json::from_str::<String>(literal) {
                out.push_str(&decoded);
            }
            pos = i + 1;
        } else {
            break;
        }
    }
    out
}

/// Finds all balanced JSON objects or arrays immediately following `key_marker` inside `text`.
fn extract_json_values_after(text: &str, key_marker: &str) -> Vec<Value> {
    let mut out = Vec::new();
    let bytes = text.as_bytes();
    let mut pos = 0;

    while let Some(rel) = text[pos..].find(key_marker) {
        let mut start = pos + rel + key_marker.len();
        while start < bytes.len() && bytes[start].is_ascii_whitespace() {
            start += 1;
        }
        if start >= bytes.len() {
            break;
        }
        let opener = bytes[start];
        let closer = match opener {
            b'{' => b'}',
            b'[' => b']',
            _ => {
                pos = start;
                continue;
            }
        };

        let mut depth: usize = 0;
        let mut in_str = false;
        let mut escaped = false;
        let mut end = None;

        for (offset, &b) in bytes[start..].iter().enumerate() {
            if in_str {
                if escaped {
                    escaped = false;
                } else if b == b'\\' {
                    escaped = true;
                } else if b == b'"' {
                    in_str = false;
                }
            } else if b == b'"' {
                in_str = true;
            } else if b == opener {
                depth += 1;
            } else if b == closer {
                depth = depth.saturating_sub(1);
                if depth == 0 {
                    end = Some(start + offset);
                    break;
                }
            }
        }

        if let Some(end_idx) = end {
            if let Ok(val) = serde_json::from_str::<Value>(&text[start..=end_idx]) {
                out.push(val);
            }
            pos = end_idx + 1;
        } else {
            pos = start + 1;
        }
    }
    out
}

/// Parses `/animeler/` browse cards (`li.bw-card`).
fn parse_catalog_cards(html: &str) -> Vec<MediaItem> {
    let d = doc(html);
    let card_sel = sel("li.bw-card");
    let mut seen = HashSet::new();
    let mut items = Vec::new();

    for card in d.select(&card_sel) {
        let Some(link) = first(&card, "a.bw-card-a").or_else(|| first(&card, "a[href]")) else {
            continue;
        };
        let raw_href = attr(&link, "href");
        let abs = net::absolute_url(&raw_href, BASE);
        if abs.is_empty() || !is_media_path(&abs) {
            continue;
        }
        let url = canonical_detail_url(&abs);
        if url.is_empty() || !seen.insert(url.to_ascii_lowercase()) {
            continue;
        }

        let title = first(&card, ".bw-title")
            .map(|e| text_of(&e))
            .filter(|t| !t.is_empty())
            .or_else(|| {
                first(&card, "img")
                    .map(|img| net::clean_title(&attr(&img, "alt")))
                    .filter(|t| !t.is_empty())
            })
            .unwrap_or_default();
        if title.is_empty() {
            continue;
        }

        let poster = image_of(first(&card, "img"), BASE);
        let rating = first(&card, ".bw-score").and_then(|e| normalize_score(&text_of(&e)));
        let year = first(&card, ".bw-sub").and_then(|e| net::extract_year(&text_of(&e)));
        let media_type = if is_film_url(&url) {
            MediaType::Movie
        } else {
            MediaType::Series
        };

        items.push(MediaItem {
            title,
            url,
            poster,
            year,
            rating,
            media_type,
            provider_id: ID.into(),
            provider_name: NAME.into(),
            ..Default::default()
        });
    }
    items
}

/// Parses `/ara/?q=...` search results and `/` homepage cards (`li.card`).
fn parse_grid_cards(html: &str) -> Vec<MediaItem> {
    let d = doc(html);
    let card_sel = sel("li.card");
    let mut seen = HashSet::new();
    let mut items = Vec::new();

    for card in d.select(&card_sel) {
        let Some(link) = first(&card, "a.card-open").or_else(|| first(&card, "a[href]")) else {
            continue;
        };
        let raw_href = attr(&link, "href");
        let abs = net::absolute_url(&raw_href, BASE);
        if abs.is_empty() || !is_media_path(&abs) {
            continue;
        }
        let url = canonical_detail_url(&abs);
        if url.is_empty() || !seen.insert(url.to_ascii_lowercase()) {
            continue;
        }

        let title = first(&card, ".card-title")
            .map(|e| text_of(&e))
            .filter(|t| !t.is_empty())
            .or_else(|| {
                first(&card, "img")
                    .map(|img| net::clean_title(&attr(&img, "alt")))
                    .filter(|t| !t.is_empty())
            })
            .unwrap_or_default();
        if title.is_empty() {
            continue;
        }

        let poster = image_of(first(&card, "img"), BASE);
        let rating = first(&card, ".b-score").and_then(|e| normalize_score(&text_of(&e)));
        let media_type = if is_film_url(&url) {
            MediaType::Movie
        } else {
            MediaType::Series
        };

        items.push(MediaItem {
            title,
            url,
            poster,
            rating,
            media_type,
            provider_id: ID.into(),
            provider_name: NAME.into(),
            ..Default::default()
        });
    }
    items
}

fn parse_episodes_from_rsc(rsc: &str, slug: &str) -> Vec<EpisodeItem> {
    let mut seen = HashSet::new();
    let mut eps = Vec::new();

    // Primary: `"episodeNumbers":{"1":[1,2,...],"2":[1,2,...]}`
    for obj in extract_json_values_after(rsc, "\"episodeNumbers\":") {
        let Some(map) = obj.as_object() else {
            continue;
        };
        for (season_key, list) in map {
            let Ok(season) = season_key.parse::<u32>() else {
                continue;
            };
            if season == 0 {
                continue;
            }
            for ep_val in list.as_array().into_iter().flatten() {
                let Some(ep) = ep_val.as_u64().filter(|&n| n >= 1) else {
                    continue;
                };
                let episode = ep as u32;
                if seen.insert((season, episode)) {
                    eps.push(EpisodeItem {
                        title: format!("{season}. Sezon {episode}. Bölüm"),
                        url: format!("{BASE}/anime/{slug}/sezon-{season}/bolum-{episode}/"),
                        season,
                        episode,
                    });
                }
            }
        }
        if !eps.is_empty() {
            break;
        }
    }

    // Secondary: `"seasons":[{"n":1,"eps":[1,2,...]}]`
    if eps.is_empty() {
        for arr in extract_json_values_after(rsc, "\"seasons\":") {
            let Some(list) = arr.as_array() else {
                continue;
            };
            for entry in list {
                let Some(season) = entry["n"].as_u64().filter(|&n| n >= 1) else {
                    continue;
                };
                let season = season as u32;
                for ep_val in entry["eps"].as_array().into_iter().flatten() {
                    let Some(ep) = ep_val.as_u64().filter(|&n| n >= 1) else {
                        continue;
                    };
                    let episode = ep as u32;
                    if seen.insert((season, episode)) {
                        eps.push(EpisodeItem {
                            title: format!("{season}. Sezon {episode}. Bölüm"),
                            url: format!("{BASE}/anime/{slug}/sezon-{season}/bolum-{episode}/"),
                            season,
                            episode,
                        });
                    }
                }
            }
            if !eps.is_empty() {
                break;
            }
        }
    }

    eps.sort_by_key(|e| (e.season, e.episode));
    eps
}

fn parse_episodes_from_html(d: &scraper::Html) -> Vec<EpisodeItem> {
    let ep_sel = sel("a.ep-tile[href]");
    let mut seen = HashSet::new();
    let mut eps = Vec::new();

    for a in d.select(&ep_sel) {
        let href = net::absolute_url(&attr(&a, "href"), BASE);
        if !is_episode_url(&href) {
            continue;
        }
        let label = text_of(&a);
        let (season, episode) = net::parse_episode_numbers(&label, &href);
        if season >= 1 && episode >= 1 && seen.insert((season, episode)) {
            eps.push(EpisodeItem {
                title: format!("{season}. Sezon {episode}. Bölüm"),
                url: href,
                season,
                episode,
            });
        }
    }
    eps.sort_by_key(|e| (e.season, e.episode));
    eps
}

fn parse_details(html: &str, page_url: &str) -> Option<MediaItem> {
    let url = canonical_detail_url(page_url);
    if url.is_empty() {
        return None;
    }

    let d = doc(html);
    let rsc = extract_rsc_payload(html);
    let rsc_item = extract_json_values_after(&rsc, "\"item\":")
        .into_iter()
        .find(|v| v.get("slug").is_some() || v.get("description").is_some());

    let mut title = doc_first(&d, "h1.hero-title")
        .or_else(|| doc_first(&d, "h1"))
        .map(|e| text_of(&e))
        .filter(|t| !t.is_empty())
        .or_else(|| rsc_item.as_ref().and_then(|v| clean_str(&v["name"])))
        .unwrap_or_default();
    title = title.trim().to_string();
    if title.is_empty() {
        return None;
    }

    let original_title = rsc_item
        .as_ref()
        .and_then(|v| clean_str(&v["alt"]))
        .filter(|alt| !alt.eq_ignore_ascii_case(&title));

    let mut poster = image_of(doc_first(&d, ".detail-poster img"), BASE);
    if poster.is_empty() {
        if let Some(p) = rsc_item
            .as_ref()
            .and_then(|v| clean_str(&v["artwork"]["poster"]))
        {
            poster = net::absolute_url(&p, BASE);
        }
    }

    let description = doc_first(&d, "p.hero-desc")
        .map(|e| text_of(&e))
        .filter(|t| !t.is_empty())
        .or_else(|| rsc_item.as_ref().and_then(|v| clean_str(&v["description"])));

    let rating = doc_first(&d, ".facts .fact.score")
        .and_then(|e| normalize_score(&text_of(&e)))
        .or_else(|| {
            rsc_item
                .as_ref()
                .and_then(|v| v["score"].as_f64())
                .filter(|&s| s > 0.0 && s <= 10.0)
                .map(|s| format!("{s:.1}"))
        });

    let fact_sel = sel(".facts .fact");
    let year = d
        .select(&fact_sel)
        .find_map(|e| net::extract_year(&text_of(&e)))
        .or_else(|| {
            rsc_item
                .as_ref()
                .and_then(|v| v["year"].as_u64())
                .map(|y| y.to_string())
        });

    let rsc_is_movie = rsc_item
        .as_ref()
        .and_then(|v| v["format"].as_str())
        .is_some_and(|f| f.eq_ignore_ascii_case("movie"));
    let is_movie = is_film_url(&url) || rsc_is_movie;

    let episodes = if is_movie {
        Vec::new()
    } else {
        let slug = anime_slug(&url)
            .or_else(|| rsc_item.as_ref().and_then(|v| clean_str(&v["slug"])))
            .unwrap_or_default();
        let mut eps = if !slug.is_empty() {
            parse_episodes_from_rsc(&rsc, &slug)
        } else {
            Vec::new()
        };
        if eps.is_empty() {
            eps = parse_episodes_from_html(&d);
        }
        eps
    };

    Some(MediaItem {
        title,
        original_title,
        url,
        poster,
        year,
        rating,
        description,
        media_type: if is_movie {
            MediaType::Movie
        } else {
            MediaType::Series
        },
        provider_id: ID.into(),
        provider_name: NAME.into(),
        episodes,
        ..Default::default()
    })
}

/// Parses video source candidates from the episode or movie page's RSC `"list"` array.
fn parse_player_sources(html: &str) -> Vec<RawSource> {
    let rsc = extract_rsc_payload(html);
    let mut sources = Vec::new();

    for arr in extract_json_values_after(&rsc, "\"list\":") {
        let Some(groups) = arr.as_array() else {
            continue;
        };
        if !groups.iter().any(|g| g.get("videolar").is_some()) {
            continue;
        }
        for group in groups {
            let fansub = clean_str(&group["fansub"])
                .or_else(|| clean_str(&group["ad"]))
                .unwrap_or_default();
            let tur = clean_str(&group["tur"]).unwrap_or_default();
            for video in group["videolar"].as_array().into_iter().flatten() {
                let Some(url) = clean_str(&video["url"]) else {
                    continue;
                };
                if net::is_youtube_url(&url) {
                    continue;
                }
                let ad = clean_str(&video["ad"]).unwrap_or_default();
                let kind = clean_str(&video["type"])
                    .unwrap_or_else(|| "embed".into())
                    .to_ascii_lowercase();
                let quality = clean_str(&video["kalite"]).unwrap_or_default();
                sources.push(RawSource {
                    fansub: fansub.clone(),
                    tur: tur.clone(),
                    ad,
                    url,
                    kind,
                    quality,
                });
            }
        }
        if !sources.is_empty() {
            break;
        }
    }

    // Fallback: inspect raw <iframe> elements if RSC payload lacked `list`.
    if sources.is_empty() {
        let d = doc(html);
        for frame in d.select(&sel("iframe")) {
            let src = iframe_src(&frame);
            if !src.is_empty() && !net::is_youtube_url(&src) {
                sources.push(RawSource {
                    fansub: String::new(),
                    tur: String::new(),
                    ad: NAME.into(),
                    url: src,
                    kind: "embed".into(),
                    quality: String::new(),
                });
            }
        }
    }

    sources
}

fn format_source_label(host_or_ad: &str, fansub: &str, tur: &str) -> String {
    let mut base = if fansub.is_empty() || fansub.eq_ignore_ascii_case(host_or_ad) {
        if host_or_ad.is_empty() {
            NAME.to_string()
        } else {
            host_or_ad.to_string()
        }
    } else {
        let short = truncate_label(fansub, 32);
        if host_or_ad.is_empty() {
            short
        } else {
            format!("{host_or_ad} · {short}")
        }
    };
    if tur.eq_ignore_ascii_case("dublaj") {
        base.push_str(" (Dublaj)");
    }
    base
}

/// Tau Video `/api/video/<id>` response → top two MP4 qualities.
fn parse_tau(json: &str, label: &str) -> Vec<StreamVariant> {
    let Ok(v) = crate::net::parse_json(json) else {
        return Vec::new();
    };
    let mut urls: Vec<(u32, String, String)> = v["urls"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|u| {
            let url = u["url"].as_str()?.trim().to_string();
            if !url.starts_with("http") {
                return None;
            }
            let q = u["label"].as_str().unwrap_or("").trim().to_string();
            let height = parse_quality_height(&q);
            Some((height, q, url))
        })
        .collect();
    urls.sort_by_key(|a| std::cmp::Reverse(a.0));
    urls.truncate(2);
    urls.into_iter()
        .map(|(_, q, url)| StreamVariant {
            label: if q.is_empty() {
                label.to_string()
            } else {
                format!("{label} · {q}")
            },
            quality: if q.is_empty() { "MP4".into() } else { q },
            is_hls: false,
            referer: format!("{TAU}/"),
            subtitles: Vec::new(),
            stream_url: url,
        })
        .collect()
}

/// Kendi akışlarını fansublara yayar: önce her fansubun en yüksek kalitesi,
/// sonra ikinci kaliteler. Böylece ilk fansubun 1080p/720p/480p kopyaları
/// öteki çevirilerin yerini kaplamaz.
fn spread_own(mut own: Vec<(u32, String, StreamVariant)>) -> Vec<StreamVariant> {
    own.sort_by_key(|(h, _, v)| (std::cmp::Reverse(*h), v.is_hls));
    let mut seen = HashSet::new();
    let mut rank: std::collections::HashMap<String, usize> = std::collections::HashMap::new();
    let mut ranked: Vec<(usize, StreamVariant)> = own
        .into_iter()
        .filter(|(_, _, v)| seen.insert((v.label.clone(), v.is_hls)))
        .map(|(_, group, v)| {
            let n = rank.entry(group).or_insert(0);
            *n += 1;
            (*n, v)
        })
        .collect();
    // Kararlı sıralama: aynı sıradakiler kalite düzenini korur.
    ranked.sort_by_key(|(n, _)| *n);
    ranked.into_iter().take(MAX_OWN).map(|(_, v)| v).collect()
}

fn embed_host_priority(url: &str) -> u8 {
    let l = url.to_ascii_lowercase();
    if l.contains("ok.ru") || l.contains("odnoklassniki.ru") {
        0
    } else if l.contains("sibnet.ru") {
        1
    } else if l.contains("vidmoly") {
        2
    } else if l.contains("uqload") {
        3
    } else {
        4
    }
}

async fn resolve_tau(embed: String, id: String, label: String) -> Vec<StreamVariant> {
    let api_url = format!("{TAU}/api/video/{id}");
    match net::get_html(&api_url, Some(&embed)).await {
        Some(json) => parse_tau(&json, &label),
        None => Vec::new(),
    }
}

#[async_trait::async_trait]
impl MediaProvider for AnimeizleProvider {
    fn id(&self) -> &'static str {
        ID
    }
    fn name(&self) -> &'static str {
        NAME
    }
    fn priority(&self) -> u8 {
        3
    }
    fn supports_series(&self) -> bool {
        true
    }

    async fn search(&self, query: &str) -> Vec<MediaItem> {
        let q = query.trim();
        if q.is_empty() {
            return Vec::new();
        }
        let url = format!("{BASE}/ara/?q={}", enc(q));
        match net::get_html(&url, Some(BASE)).await {
            Some(html) => parse_grid_cards(&html),
            None => Vec::new(),
        }
    }

    async fn get_popular(&self) -> Vec<MediaItem> {
        if let Some(html) = net::get_html(&format!("{BASE}/animeler/"), Some(BASE)).await {
            let items = parse_catalog_cards(&html);
            if !items.is_empty() {
                return items;
            }
        }
        match net::get_html(&format!("{BASE}/"), Some(BASE)).await {
            Some(html) => parse_grid_cards(&html),
            None => Vec::new(),
        }
    }

    async fn get_details(&self, url: &str) -> Option<MediaItem> {
        let detail_url = canonical_detail_url(url);
        if detail_url.is_empty() {
            return None;
        }
        let html = net::get_html(&detail_url, Some(BASE)).await?;
        parse_details(&html, &detail_url)
    }

    async fn extract_stream(&self, url: &str) -> Option<StreamResult> {
        let mut page_url = url.trim().to_string();
        if !is_film_url(&page_url) && !is_episode_url(&page_url) {
            if let Some(details) = self.get_details(&page_url).await {
                if let Some(ep) = details.episodes.into_iter().next() {
                    page_url = ep.url;
                } else {
                    page_url = format!("{}/sezon-1/bolum-1/", page_url.trim_end_matches('/'));
                }
            }
        }

        let html = net::get_html(&page_url, Some(BASE)).await?;
        let raw_sources = parse_player_sources(&html);
        if raw_sources.is_empty() {
            return None;
        }

        let mut tau_embeds: Vec<(String, String, String)> = Vec::new();
        let mut seen_tau = HashSet::new();

        // (yükseklik, fansub grubu, akış)
        let mut direct_own: Vec<(u32, String, StreamVariant)> = Vec::new();

        let mut other_embeds: Vec<(u8, String, String)> = Vec::new();
        let mut seen_embeds = HashSet::new();

        let mut direct_third_party: Vec<(u32, StreamVariant)> = Vec::new();

        for src in raw_sources {
            if let Some(caps) = TAU_ID_RE.captures(&src.url) {
                let id = caps[1].to_string();
                if seen_tau.insert(id.to_ascii_lowercase()) {
                    let abs = net::absolute_url(&src.url, BASE);
                    let label = format_source_label("Tau Video", &src.fansub, &src.tur);
                    tau_embeds.push((abs, id, label));
                }
                continue;
            }

            if src.kind == "file" || src.kind == "hls" {
                let abs = net::absolute_url(&src.url, BASE);
                if abs.is_empty() {
                    continue;
                }
                let is_hls = src.kind == "hls";
                let height = parse_quality_height(&src.quality);
                let quality = if !src.quality.is_empty() {
                    src.quality.clone()
                } else if is_hls {
                    "HLS".into()
                } else {
                    "MP4".into()
                };
                let label_base = format_source_label(NAME, &src.fansub, &src.tur);
                let label = format!("{label_base} · {quality}");
                let variant = StreamVariant {
                    label,
                    stream_url: abs.clone(),
                    referer: page_url.clone(),
                    quality,
                    is_hls,
                    subtitles: Vec::new(),
                };
                if src.url.starts_with("/api/oynat/") {
                    direct_own.push((height, label_base, variant));
                } else if !abs.to_ascii_lowercase().contains("player.animeniz.com") {
                    direct_third_party.push((height, variant));
                }
                continue;
            }

            let abs = net::absolute_url(&src.url, BASE);
            if abs.is_empty() || !seen_embeds.insert(abs.to_ascii_lowercase()) {
                continue;
            }
            let prio = embed_host_priority(&abs);
            let label = format_source_label(&src.ad, &src.fansub, &src.tur);
            other_embeds.push((prio, abs, label));
        }

        let own_variants = spread_own(direct_own);

        other_embeds.sort_by_key(|(prio, _, _)| *prio);

        let tau_tasks = tau_embeds
            .into_iter()
            .take(3)
            .map(|(embed, id, label)| resolve_tau(embed, id, label));
        let embed_tasks = other_embeds.into_iter().take(3).map(|(_, embed, label)| {
            let referer = page_url.clone();
            async move {
                net::resolve_embed(&embed, &referer)
                    .await
                    .map(|r| variant_from(r, &label))
            }
        });

        let (tau_results, embed_results) = tokio::join!(join_all(tau_tasks), join_all(embed_tasks));

        let mut variants: Vec<StreamVariant> = tau_results.into_iter().flatten().collect();
        variants.extend(own_variants);
        variants.extend(embed_results.into_iter().flatten());

        if variants.is_empty() {
            direct_third_party.sort_by_key(|(h, _)| std::cmp::Reverse(*h));
            variants.extend(direct_third_party.into_iter().take(2).map(|(_, v)| v));
        }

        build_result(variants)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn urls_and_scores() {
        assert_eq!(
            canonical_detail_url("https://animeizle.net/anime/made-in-abyss/sezon-1/bolum-3/"),
            "https://animeizle.net/anime/made-in-abyss/"
        );
        assert_eq!(
            canonical_detail_url("https://animeizle.net/film/kimi-no-na-wa"),
            "https://animeizle.net/film/kimi-no-na-wa/"
        );
        assert_eq!(
            anime_slug("https://animeizle.net/anime/made-in-abyss/"),
            Some("made-in-abyss".into())
        );
        assert!(is_film_url("https://animeizle.net/film/kimi-no-na-wa/"));
        assert!(!is_film_url("https://animeizle.net/anime/made-in-abyss/"));
        assert!(is_episode_url(
            "https://animeizle.net/anime/made-in-abyss/sezon-2/bolum-12/"
        ));
        assert_eq!(normalize_score("9,0"), Some("9.0".into()));
        assert_eq!(normalize_score("8,4"), Some("8.4".into()));
        assert_eq!(normalize_score("9"), Some("9.0".into()));
        assert_eq!(normalize_score("0"), None);
    }

    #[test]
    fn parses_catalog_and_search_cards() {
        let catalog_html = r#"
        <ul class="bw-grid">
          <li class="bw-card">
            <a class="bw-card-a" href="/anime/sousou-no-frieren/">
              <img src="/gorsel/frieren.webp?w=480" alt="Sousou no Frieren afişi"/>
              <span class="bw-score">9</span>
              <span class="bw-title">Sousou no Frieren</span>
              <span class="bw-sub">2023 · Aksiyon</span>
            </a>
          </li>
          <li class="bw-card">
            <a class="bw-card-a" href="/film/kimi-no-na-wa/">
              <img src="/gorsel/kimi.webp?w=480" alt="Kimi no Na wa. afişi"/>
              <span class="bw-score">8,5</span>
              <span class="bw-title">Kimi no Na wa.</span>
              <span class="bw-sub">2016 · Dram</span>
            </a>
          </li>
          <li class="bw-card">
            <a class="bw-card-a" href="/manga/berserk/">
              <span class="bw-title">Berserk</span>
            </a>
          </li>
        </ul>"#;

        let items = parse_catalog_cards(catalog_html);
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].title, "Sousou no Frieren");
        assert_eq!(
            items[0].url,
            "https://animeizle.net/anime/sousou-no-frieren/"
        );
        assert_eq!(items[0].year.as_deref(), Some("2023"));
        assert_eq!(items[0].rating.as_deref(), Some("9.0"));
        assert_eq!(items[0].media_type, MediaType::Series);
        assert_eq!(items[1].media_type, MediaType::Movie);
        assert_eq!(items[1].rating.as_deref(), Some("8.5"));

        let search_html = r#"
        <ul class="grid-list">
          <li class="card">
            <a class="card-open" href="/anime/made-in-abyss/sezon-1/bolum-5/">
              <img src="/gorsel/mia.webp?w=480" alt="Made in Abyss afişi"/>
              <span class="badge b-score"><span title="AniList puanı">8,4</span></span>
              <span class="card-title">Made in Abyss</span>
            </a>
          </li>
          <li class="card">
            <a class="card-open" href="/anime/made-in-abyss/">
              <img src="/gorsel/mia.webp?w=480" alt="Made in Abyss afişi"/>
              <span class="card-title">Made in Abyss</span>
            </a>
          </li>
        </ul>"#;
        let search_items = parse_grid_cards(search_html);
        assert_eq!(search_items.len(), 1);
        assert_eq!(
            search_items[0].url,
            "https://animeizle.net/anime/made-in-abyss/"
        );
        assert_eq!(search_items[0].rating.as_deref(), Some("8.4"));
    }

    #[test]
    fn parses_rsc_details_and_episodes() {
        let rsc_chunk = r#"1:["$","$L42",null,{"item":{"id":"1755","slug":"made-in-abyss","name":"Made in Abyss","alt":"メイドインアビス","year":2017,"score":8.4,"description":"Derin çukur hikayesi.","format":"TV","episodeNumbers":{"1":[1,2,3],"2":[1,2]}}}]"#;
        let escaped = serde_json::to_string(rsc_chunk).unwrap();
        let html = format!(
            r#"<html><body>
            <div class="detail-poster"><img src="/gorsel/mia.webp?w=480" alt="Made in Abyss"/></div>
            <h1 class="hero-title">Made in Abyss</h1>
            <div class="facts"><span class="fact score">8,4</span><span class="fact">2017</span></div>
            <p class="hero-desc">Derin çukur hikayesi.</p>
            <script>self.__next_f.push([1,{escaped}])</script>
            </body></html>"#
        );

        let item = parse_details(&html, "https://animeizle.net/anime/made-in-abyss/").unwrap();
        assert_eq!(item.title, "Made in Abyss");
        assert_eq!(item.original_title.as_deref(), Some("メイドインアビス"));
        assert_eq!(item.year.as_deref(), Some("2017"));
        assert_eq!(item.rating.as_deref(), Some("8.4"));
        assert_eq!(item.media_type, MediaType::Series);
        assert_eq!(item.episodes.len(), 5);
        assert_eq!(
            item.episodes[0].url,
            "https://animeizle.net/anime/made-in-abyss/sezon-1/bolum-1/"
        );
        assert_eq!((item.episodes[4].season, item.episodes[4].episode), (2, 2));
    }

    #[test]
    fn parses_player_sources_and_tau() {
        let rsc_chunk = r#"2:{"episodeKey":"1:1","list":[
            {"fansub":"Dazed","tur":"altyazi","videolar":[
                {"ad":"Premium Kaynak 2","url":"https://tau-video.xyz/embed/6330906bdd931ae1fbad712a?vid=386209","type":"embed","kalite":"$undefined"},
                {"ad":"OK","url":"https://odnoklassniki.ru/videoembed/297801616062","type":"embed","kalite":"$undefined"}
            ]},
            {"fansub":"Saga","tur":"altyazi","videolar":[
                {"ad":"Premium Kaynak 1 1080p","url":"/api/oynat/TOKEN123/","type":"hls","kalite":"1080p"}
            ]}
        ]}"#;
        let escaped = serde_json::to_string(rsc_chunk).unwrap();
        let html = format!("<script>self.__next_f.push([1,{escaped}])</script>");

        let sources = parse_player_sources(&html);
        assert_eq!(sources.len(), 3);
        assert_eq!(sources[0].fansub, "Dazed");
        assert!(TAU_ID_RE.is_match(&sources[0].url));
        assert_eq!(
            sources[1].url,
            "https://odnoklassniki.ru/videoembed/297801616062"
        );
        assert_eq!(sources[2].kind, "hls");
        assert_eq!(sources[2].quality, "1080p");

        let tau_json = r#"{"urls":[
            {"label":"480p","url":"https://cdn.example/480.mp4"},
            {"label":"1080p","url":"https://cdn.example/1080.mp4"},
            {"label":"720p","url":"https://cdn.example/720.mp4"}
        ]}"#;
        let variants = parse_tau(tau_json, "Tau Video · Dazed");
        assert_eq!(variants.len(), 2);
        assert_eq!(variants[0].quality, "1080p");
        assert_eq!(variants[0].stream_url, "https://cdn.example/1080.mp4");
        assert_eq!(variants[1].quality, "720p");
        assert!(!variants[0].is_hls);
    }

    #[test]
    fn own_streams_spread_over_fansubs() {
        let v = |group: &str, q: &str, hls: bool| {
            (
                parse_quality_height(q),
                group.to_string(),
                StreamVariant {
                    label: format!("{group} · {q}"),
                    stream_url: format!("https://animeizle.net/api/oynat/{group}{q}/"),
                    quality: q.into(),
                    is_hls: hls,
                    ..Default::default()
                },
            )
        };
        let own = vec![
            v("A", "1080p", false),
            v("A", "720p", false),
            v("A", "480p", false),
            v("A", "1080p", false), // aynı etiketli kopya
            v("B", "720p", true),
            v("C", "1080p", false),
        ];
        let labels: Vec<String> = spread_own(own).into_iter().map(|x| x.label).collect();
        assert_eq!(
            labels,
            ["A · 1080p", "C · 1080p", "B · 720p", "A · 720p", "A · 480p"]
        );
    }

    #[tokio::test]
    #[ignore = "live site"]
    async fn live_fansub_variants() {
        let res = AnimeizleProvider
            .extract_stream("https://animeizle.net/anime/sousou-no-frieren/sezon-1/bolum-1/")
            .await
            .expect("akış yok");
        for s in &res.sources {
            println!("{} | hls={} | {}", s.label, s.is_hls, s.quality);
        }
        let fansubs: HashSet<&str> = res
            .sources
            .iter()
            .filter_map(|s| s.label.split(" · ").nth(1))
            .collect();
        assert!(fansubs.len() >= 4, "{fansubs:?}");
    }

    #[tokio::test]
    #[ignore = "live site"]
    async fn live_animeizle_end_to_end() {
        use crate::net::ProviderRequest;

        let p = AnimeizleProvider;

        // 1. Popular
        let popular = p.get_popular().await;
        println!("popular count: {}", popular.len());
        fixture_support::assert_cards(&popular, 10);

        // 2. Search
        let found = p.search("made in abyss").await;
        println!("search count: {}", found.len());
        assert!(!found.is_empty(), "search returned no results");
        fixture_support::assert_has_title(&found, "made in abyss");
        let target = found
            .iter()
            .find(|i| i.url.contains("/anime/made-in-abyss"))
            .unwrap_or(&found[0])
            .clone();

        // 3. Details
        let details = p.get_details(&target.url).await.expect("missing details");
        println!(
            "details: {} ({:?}, rating={:?}, eps={})",
            details.title,
            details.year,
            details.rating,
            details.episodes.len()
        );
        assert_eq!(details.media_type, MediaType::Series);
        fixture_support::assert_episodes(&details.episodes);
        assert!(
            details.episodes.len() >= 12,
            "expected >=12 episodes, got {}",
            details.episodes.len()
        );

        // 4. Stream extraction
        let ep_url = &details.episodes[0].url;
        let stream = p.extract_stream(ep_url).await.expect("missing stream");
        println!(
            "primary stream: {} (hls={}, quality={}, sources={})",
            stream.stream_url,
            stream.is_hls,
            stream.quality,
            stream.sources.len()
        );
        assert!(!stream.stream_url.is_empty());
        assert!(!stream.sources.is_empty());

        // 5. Playback probe (HTTP 200/206)
        let mut req = net::client().get(&stream.stream_url);
        if !stream.referer.is_empty() {
            req = req.header("Referer", &stream.referer);
        }
        if !stream.is_hls {
            req = req.header("Range", "bytes=0-1023");
        }
        let resp = req.send_site().await.expect("playback request failed");
        let status = resp.status().as_u16();
        let content_type = resp
            .headers()
            .get("content-type")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .to_string();
        let body = resp.bytes().await.expect("failed to read playback bytes");
        println!(
            "probe: status={status} content-type={content_type:?} bytes={}",
            body.len()
        );
        assert!(
            status == 200 || status == 206,
            "unexpected playback HTTP status {status}"
        );
        assert!(!body.is_empty(), "empty playback body");
        if stream.is_hls {
            let text = String::from_utf8_lossy(&body);
            assert!(text.starts_with("#EXTM3U"), "HLS missing #EXTM3U header");
        }
    }
}
