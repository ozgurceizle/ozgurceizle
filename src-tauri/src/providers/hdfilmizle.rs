use std::collections::HashSet;
use std::time::Duration;

use futures::future::join_all;
use once_cell::sync::Lazy;
use regex::Regex;
use serde_json::Value;

use super::common::*;
use super::trait_def::MediaProvider;
use crate::models::{EpisodeItem, MediaItem, MediaType, StreamResult, StreamVariant};
use crate::net;

const BASE_URL: &str = "https://www.hdfilmizle.live";
const NAME: &str = "HDFilmizle";

static SKIP_POPULAR: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?i)/(sezon-\d+|page|tur|kategori)/").unwrap());
static EP_PATH: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)/sezon-(\d+)/bolum-(\d+)").unwrap());
static EP_ABS: Lazy<Regex> =
    Lazy::new(|| Regex::new(r#"https?://[^\s"'<>]+/sezon-\d+/bolum-\d+/?"#).unwrap());
static EP_HREF: Lazy<Regex> =
    Lazy::new(|| Regex::new(r#"(?i)href=["']([^"']*/sezon-\d+/bolum-\d+/?)["']"#).unwrap());
static PARTS: Lazy<Regex> = Lazy::new(|| Regex::new(r"let\s+parts\s*=\s*(\[[\s\S]*?\]);").unwrap());
static SRC_ATTR: Lazy<Regex> = Lazy::new(|| Regex::new(r#"(?i)src=["']([^"']+)["']"#).unwrap());
static AP_PARAM: Lazy<Regex> = Lazy::new(|| Regex::new(r"[?&]ap=1\b").unwrap());

pub struct HdfilmizleProvider;

fn parse_search_json(json: &str) -> Vec<MediaItem> {
    let Ok(root) = serde_json::from_str::<Value>(json) else {
        return Vec::new();
    };
    let rows: Vec<&Value> = match &root {
        Value::Array(a) => a.iter().collect(),
        Value::Object(o) => o.values().collect(),
        _ => Vec::new(),
    };
    let get = |row: &Value, k: &str| {
        row.get(k)
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string()
    };
    let mut out = Vec::new();
    for row in rows {
        let slug = get(row, "slug").trim_matches('/').to_string();
        let name = net::clean_title(&get(row, "name"));
        if slug.is_empty() || name.is_empty() {
            continue;
        }
        let typ = get(row, "type").to_lowercase();
        let is_series = typ.contains("dizi") || typ.contains("series");
        out.push(MediaItem {
            url: if is_series {
                format!("{BASE_URL}/dizi/{slug}/")
            } else {
                format!("{BASE_URL}/{slug}/")
            },
            title: name,
            poster: net::absolute_url(&get(row, "thumb_url"), &format!("{BASE_URL}/")),
            provider_name: NAME.into(),
            media_type: if is_series {
                MediaType::Series
            } else {
                MediaType::Movie
            },
            ..Default::default()
        });
    }
    out
}

fn parse_popular(html: &str) -> Vec<MediaItem> {
    let d = doc(html);
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for a in d.select(&sel("a[href]")) {
        let Some(img) = first(&a, "img[data-src*='/poster/'], img[src*='/poster/']") else {
            continue;
        };
        let href = net::absolute_url(&attr(&a, "href"), BASE_URL);
        if href.is_empty() || seen.contains(&href) || SKIP_POPULAR.is_match(&href) {
            continue;
        }
        let mut raw = attr(&img, "alt");
        if raw.is_empty() {
            raw = attr(&a, "title");
        }
        if raw.is_empty() {
            raw = text_of(&a);
        }
        let title = net::clean_title(&raw);
        let poster = net::get_image_src(&img, BASE_URL);
        if title.is_empty() || poster.is_empty() {
            continue;
        }
        seen.insert(href.clone());
        out.push(MediaItem {
            media_type: if href.contains("/dizi/") {
                MediaType::Series
            } else {
                MediaType::Movie
            },
            url: href,
            title,
            poster,
            provider_name: NAME.into(),
            ..Default::default()
        });
    }
    out
}

fn parse_details(html: &str, url: &str) -> MediaItem {
    let d = doc(html);
    let title = net::clean_title(
        &doc_first(&d, "h1")
            .map(|h| text_of(&h))
            .unwrap_or_else(|| "İçerik".into()),
    );
    let is_series = url.contains("/dizi/");
    let mut item = MediaItem {
        url: url.into(),
        title,
        provider_name: NAME.into(),
        media_type: if is_series {
            MediaType::Series
        } else {
            MediaType::Movie
        },
        ..Default::default()
    };
    if let Some(og) = doc_first(&d, "meta[property='og:image']") {
        item.poster = net::absolute_url(&attr(&og, "content"), url);
    }
    if !is_series {
        return item;
    }

    let mut seen = HashSet::new();
    let mut add = |raw: &str, eps: &mut Vec<EpisodeItem>| {
        let abs = net::absolute_url(raw, url);
        let Some(m) = EP_PATH.captures(&abs) else {
            return;
        };
        if !seen.insert(abs.clone()) {
            return;
        }
        let s: u32 = m[1].parse().unwrap_or(1);
        let e: u32 = m[2].parse().unwrap_or(1);
        eps.push(EpisodeItem {
            title: format!("{s}. Sezon {e}. Bölüm"),
            url: abs,
            season: s,
            episode: e,
        });
    };
    let mut eps = Vec::new();
    for a in d.select(&sel("a[href*='/sezon-'][href*='/bolum-']")) {
        add(&attr(&a, "href"), &mut eps);
    }
    for m in EP_ABS.find_iter(html) {
        add(&m.as_str().replace("\\/", "/"), &mut eps);
    }
    eps.sort_by_key(|e| (e.season, e.episode));
    item.episodes = eps;
    item
}

fn extract_embeds(html: &str, page_url: &str) -> Vec<(String, String)> {
    let mut items: Vec<(String, String, u8)> = Vec::new();
    let mut seen = HashSet::new();

    if let Some(pm) = PARTS.captures(html) {
        if let Ok(Value::Array(parts)) = serde_json::from_str::<Value>(&pm[1]) {
            let mut idx = 0;
            for part in parts {
                let g = |k: &str| {
                    part.get(k)
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .trim()
                        .to_string()
                };
                let data = g("data");
                let name = g("name");
                let lang = g("lang").to_lowercase();
                let Some(sm) = SRC_ATTR.captures(&data) else {
                    continue;
                };
                let abs = AP_PARAM
                    .replace_all(&net::absolute_url(&sm[1], page_url), "")
                    .into_owned();
                if abs.is_empty()
                    || abs.to_lowercase().contains("youtube")
                    || !seen.insert(abs.to_lowercase())
                {
                    continue;
                }
                idx += 1;
                let nl = name.to_lowercase();
                let (label, rank) = if lang == "dual" || nl.contains("dual") {
                    (
                        if name.is_empty() {
                            "Dual (TR+EN)".into()
                        } else {
                            format!("Dual (TR+EN) - {name}")
                        },
                        0,
                    )
                } else if lang == "tr" || lang == "dublaj" || nl.contains("dublaj") {
                    (
                        if name.is_empty() {
                            "Türkçe Dublaj".into()
                        } else {
                            format!("Türkçe Dublaj ({name})")
                        },
                        1,
                    )
                } else if matches!(lang.as_str(), "en" | "sub" | "altyazi" | "altyazili")
                    || nl.contains("altyaz")
                {
                    (
                        if name.is_empty() {
                            "Türkçe Altyazılı".into()
                        } else {
                            format!("Türkçe Altyazılı ({name})")
                        },
                        1,
                    )
                } else if !name.is_empty() {
                    (name.clone(), 2)
                } else if abs.to_lowercase().contains("vidrame") {
                    (format!("Vidrame {idx}"), 2)
                } else {
                    (format!("Kaynak {idx}"), 2)
                };
                items.push((abs, label, rank));
            }
        }
    }

    let d = doc(html);
    let mut f_idx = 0;
    for ifr in d.select(&sel("iframe[data-src], iframe[src]")) {
        let abs = AP_PARAM
            .replace_all(&net::absolute_url(&iframe_src(&ifr), page_url), "")
            .into_owned();
        if abs.is_empty()
            || abs.to_lowercase().contains("youtube")
            || abs.contains("${")
            || !seen.insert(abs.to_lowercase())
        {
            continue;
        }
        f_idx += 1;
        let label = if abs.to_lowercase().contains("vidrame") {
            "Vidrame".to_string()
        } else {
            format!("Alternatif {f_idx}")
        };
        items.push((abs, label, 3));
    }

    items.sort_by_key(|x| x.2);
    items.into_iter().map(|(u, l, _)| (u, l)).collect()
}

#[async_trait::async_trait]
impl MediaProvider for HdfilmizleProvider {
    fn id(&self) -> &'static str {
        "hdfilmizle"
    }
    fn name(&self) -> &'static str {
        NAME
    }
    fn priority(&self) -> u8 {
        2
    }
    fn supports_series(&self) -> bool {
        true
    }

    async fn search(&self, query: &str) -> Vec<MediaItem> {
        let form = [("query", query)];
        match net::post_form(
            &format!("{BASE_URL}/search/"),
            &form,
            Some(&format!("{BASE_URL}/")),
        )
        .await
        {
            Some(j) if !j.trim_start().starts_with('<') => parse_search_json(&j),
            _ => Vec::new(),
        }
    }

    async fn get_popular(&self) -> Vec<MediaItem> {
        match net::get_html(&format!("{BASE_URL}/"), None).await {
            Some(h) => parse_popular(&h),
            None => Vec::new(),
        }
    }

    async fn get_details(&self, url: &str) -> Option<MediaItem> {
        let html = net::get_html(url, Some(BASE_URL)).await?;
        Some(parse_details(&html, url))
    }

    async fn extract_stream(&self, url: &str) -> Option<StreamResult> {
        let mut html = net::get_html(url, Some(BASE_URL)).await?;
        let mut page_url = url.to_string();
        let mut embeds = extract_embeds(&html, &page_url);

        if embeds.is_empty() && url.contains("/dizi/") {
            if let Some(m) = EP_HREF.captures(&html) {
                page_url = net::absolute_url(&m[1], url);
                html = net::get_html(&page_url, Some(url)).await?;
                embeds = extract_embeds(&html, &page_url);
            }
        }
        if embeds.is_empty() {
            return None;
        }

        let page_ref = page_url.as_str();
        let tasks = embeds.into_iter().take(4).map(|(embed, label)| async move {
            let fut = async {
                let embed_html = net::get_html(&embed, Some(page_ref)).await?;
                net::extract_be_player_from_html(&embed_html, &embed)
            };
            let res = tokio::time::timeout(Duration::from_secs(8), fut)
                .await
                .ok()??;
            Some(variant_from(res, &label))
        });
        let variants: Vec<StreamVariant> = join_all(tasks).await.into_iter().flatten().collect();
        build_result(variants)
    }
}
