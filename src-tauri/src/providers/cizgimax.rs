//! Çizgimax (cizgimax.online) — cartoons and anime, as series. Episode pages
//! hide their servers in `JSON.parse(atob("…"))`; VidMoly entries
//! (`/oynat/?t=…` redirecting to vidmoly) play, Google Drive / Dzen do not.

use std::collections::HashSet;
use std::time::Duration;

use base64::Engine;
use futures::future::join_all;
use once_cell::sync::Lazy;
use regex::Regex;
use serde_json::Value;

use crate::models::{EpisodeItem, MediaItem, MediaType, StreamResult, StreamVariant};
use crate::net;
use crate::providers::common::{attr, build_result, doc, doc_first, enc, first, sel, text_of, variant_from};
use crate::providers::trait_def::MediaProvider;

pub struct CizgimaxProvider;

const BASE: &str = "https://cizgimax.online";
const NAME: &str = "Çizgimax";

static EP_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"/([a-z0-9-]+?)-(\d+)-sezon-(\d+)-bolum-izle/?$").unwrap());
static SERVERS_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r#"var\s+servers\s*=\s*JSON\.parse\(atob\("([^"]+)"\)\)"#).unwrap());

/// Series URL for a card that may link to a single episode.
fn series_url(href: &str) -> Option<String> {
    if href.contains("/diziler/") {
        return Some(href.to_string());
    }
    let caps = EP_RE.captures(href)?;
    Some(format!("{BASE}/diziler/{}-izle/", &caps[1]))
}

fn parse_cards(html: &str) -> Vec<MediaItem> {
    let d = doc(html);
    let mut seen = HashSet::new();
    d.select(&sel(".film-item[data-anime-name]"))
        .filter_map(|card| {
            let a = first(&card, "a[href]")?;
            let url = series_url(&net::absolute_url(&attr(&a, "href"), BASE))?;
            if !seen.insert(url.clone()) {
                return None;
            }
            let title = net::clean_title(&attr(&card, "data-anime-name"));
            let original = first(&card, "a.film-name")
                .map(|n| attr(&n, "data-alt-title"))
                .filter(|t| !t.is_empty());
            let poster = first(&card, "img").map(|i| net::get_image_src(&i, BASE)).unwrap_or_default();
            (!title.is_empty()).then(|| MediaItem {
                title,
                original_title: original,
                url,
                poster,
                media_type: MediaType::Series,
                provider_name: NAME.into(),
                ..Default::default()
            })
        })
        .collect()
}

fn parse_details(html: &str, url: &str) -> MediaItem {
    let d = doc(html);
    let title = doc_first(&d, "h1").map(|h| net::clean_title(&text_of(&h))).unwrap_or_default();
    let meta = |css: &str| doc_first(&d, css).map(|m| attr(&m, "content")).filter(|s| !s.is_empty());
    let mut seen = HashSet::new();
    let mut episodes: Vec<EpisodeItem> = d
        .select(&sel("a[href*='-sezon-'][href*='-bolum-izle']"))
        .filter_map(|a| {
            let href = net::absolute_url(&attr(&a, "href"), BASE);
            let caps = EP_RE.captures(&href)?;
            if !seen.insert(href.clone()) {
                return None;
            }
            let season: u32 = caps[2].parse().ok()?;
            let episode: u32 = caps[3].parse().ok()?;
            Some(EpisodeItem { title: format!("{season}. Sezon {episode}. Bölüm"), url: href, season, episode })
        })
        .collect();
    episodes.sort_by_key(|e| (e.season, e.episode));
    MediaItem {
        title: if title.is_empty() { "Çizgi film".into() } else { title },
        url: url.to_string(),
        poster: meta("meta[property='og:image']").unwrap_or_default(),
        description: meta("meta[name=description]").map(|s| net::decode_entities(&s)),
        media_type: MediaType::Series,
        provider_name: NAME.into(),
        episodes,
        ..Default::default()
    }
}

/// Playable `(url, label)` servers of an episode page (VidMoly-style iframes only).
fn servers(html: &str) -> Vec<(String, String)> {
    let Some(raw) = SERVERS_RE.captures(html).map(|c| c[1].replace("\\/", "/")) else { return Vec::new() };
    let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(raw.as_bytes()) else { return Vec::new() };
    let Ok(Value::Array(list)) = serde_json::from_slice::<Value>(&bytes) else { return Vec::new() };
    list.iter()
        .filter(|s| s["type"].as_str() == Some("iframe"))
        .filter_map(|s| {
            let src = net::absolute_url(s["src"].as_str()?, BASE);
            let lower = src.to_lowercase();
            if src.is_empty() || lower.contains("drive.google") {
                return None;
            }
            let label = s["label"].as_str().unwrap_or("Kaynak").to_string();
            Some((src, label))
        })
        .collect()
}

#[async_trait::async_trait]
impl MediaProvider for CizgimaxProvider {
    fn id(&self) -> &'static str {
        "cizgimax"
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
        net::get_html(&format!("{BASE}/ara/?q={}", enc(q)), Some(BASE))
            .await
            .map(|h| parse_cards(&h))
            .unwrap_or_default()
    }

    async fn get_popular(&self) -> Vec<MediaItem> {
        net::get_html(&format!("{BASE}/"), None)
            .await
            .map(|h| parse_cards(&h).into_iter().take(60).collect())
            .unwrap_or_default()
    }

    async fn get_details(&self, url: &str) -> Option<MediaItem> {
        let html = net::get_html(url, Some(BASE)).await?;
        Some(parse_details(&html, url))
    }

    async fn extract_stream(&self, url: &str) -> Option<StreamResult> {
        let mut page = url.to_string();
        let mut html = net::get_html(&page, Some(BASE)).await?;
        if page.contains("/diziler/") {
            page = parse_details(&html, &page).episodes.into_iter().next()?.url;
            html = net::get_html(&page, Some(url)).await?;
        }
        let page_ref = page.as_str();
        let tasks = servers(&html).into_iter().take(4).map(|(src, label)| async move {
            // `/oynat/?t=…` redirects to the real player; resolve from its final URL.
            let resp = net::client().get(&src).header("Referer", page_ref).send().await.ok()?;
            let embed = resp.url().to_string();
            if embed.contains("drive.google") || embed.starts_with(BASE) {
                return None;
            }
            let res = tokio::time::timeout(Duration::from_secs(8), net::resolve_embed(&embed, page_ref))
                .await
                .ok()??;
            Some(variant_from(res, &label))
        });
        let variants: Vec<StreamVariant> = join_all(tasks).await.into_iter().flatten().collect();
        build_result(variants)
    }
}
