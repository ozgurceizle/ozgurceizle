//! dizirella.one — series only. Every season and episode is on the series
//! page; episodes embed "Katre Player" (ksdpictures.site), whose page carries
//! the HLS masters (dub / original audio) and VTT subtitles as plain JSON.

use std::collections::HashSet;
use std::time::Duration;

use futures::future::join_all;
use once_cell::sync::Lazy;
use regex::Regex;
use serde_json::Value;

use crate::models::{
    EpisodeItem, MediaItem, MediaType, StreamResult, StreamVariant, SubtitleTrack,
};
use crate::net;
use crate::providers::common::{
    attr, build_result, doc, doc_first, enc, first, iframe_src, sel, text_of, variant_from,
};
use crate::providers::trait_def::MediaProvider;

pub struct DizirellaProvider;

const BASE: &str = "https://dizirella.one";
const NAME: &str = "Dizirella";

static RATING_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"\b(\d{1,2}\.\d)\b").unwrap());
static EP_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?i)(\d+)\.\s*Sezon\s*(\d+)\.\s*B[öo]l[üu]m").unwrap());

/// Extract a JSON array following `"key":` while respecting nested brackets and strings.
fn extract_json_array(html: &str, key: &str) -> Option<Value> {
    let needle = format!("\"{key}\"");
    let pos = html.find(&needle)?;
    let rest = &html[pos + needle.len()..];
    let colon = rest.find(':')?;
    let after = rest[colon + 1..].trim_start();
    if !after.starts_with('[') {
        return None;
    }
    let mut depth = 0usize;
    let mut in_str = false;
    let mut escape = false;
    for (idx, ch) in after.char_indices() {
        if in_str {
            if escape {
                escape = false;
            } else if ch == '\\' {
                escape = true;
            } else if ch == '"' {
                in_str = false;
            }
            continue;
        }
        match ch {
            '"' => in_str = true,
            '[' => depth += 1,
            ']' => {
                depth = depth.saturating_sub(1);
                if depth == 0 {
                    return serde_json::from_str::<Value>(&after[..=idx]).ok();
                }
            }
            _ => {}
        }
    }
    None
}

fn series_item(url: String, title: String, poster: String, year: Option<String>) -> MediaItem {
    MediaItem {
        title,
        url,
        poster,
        year,
        media_type: MediaType::Series,
        provider_name: NAME.into(),
        ..Default::default()
    }
}

fn parse_search(html: &str) -> Vec<MediaItem> {
    let d = doc(html);
    let mut seen = HashSet::new();
    d.select(&sel(".single-item"))
        .filter_map(|card| {
            let a = first(&card, ".categorytitle a[href]")?;
            let url = net::absolute_url(&attr(&a, "href"), BASE);
            if !url.contains("/dizi/") || !seen.insert(url.clone()) {
                return None;
            }
            let title = net::clean_title(&text_of(&a));
            let poster = first(&card, ".cat-img img")
                .map(|i| net::get_image_src(&i, BASE))
                .unwrap_or_default();
            let year = net::extract_year(&text_of(&card));
            (!title.is_empty()).then(|| series_item(url, title, poster, year))
        })
        .collect()
}

fn parse_archive(html: &str) -> Vec<MediaItem> {
    let d = doc(html);
    let mut seen = HashSet::new();
    d.select(&sel("a.r-card[href]"))
        .filter_map(|a| {
            let url = net::absolute_url(&attr(&a, "href"), BASE);
            if !url.contains("/dizi/") || !seen.insert(url.clone()) {
                return None;
            }
            let title = first(&a, ".r-cap-t")
                .map(|t| net::clean_title(&text_of(&t)))
                .unwrap_or_default();
            let poster = first(&a, ".r-poster img")
                .map(|i| net::get_image_src(&i, BASE))
                .unwrap_or_default();
            let year = first(&a, ".r-cap-s").and_then(|y| net::extract_year(&text_of(&y)));
            (!title.is_empty()).then(|| series_item(url, title, poster, year))
        })
        .collect()
}

fn parse_details(html: &str, url: &str) -> MediaItem {
    let d = doc(html);
    let title = doc_first(&d, "h1")
        .map(|h| net::clean_title(&text_of(&h)))
        .unwrap_or_default();
    let poster = doc_first(&d, ".r-dposter img")
        .map(|i| net::get_image_src(&i, BASE))
        .unwrap_or_default();
    let description = doc_first(&d, "meta[name=description]")
        .map(|m| net::decode_entities(&attr(&m, "content")))
        .filter(|s| !s.is_empty());
    let year = doc_first(&d, "a.r-chip-yil")
        .and_then(|n| net::extract_year(&text_of(&n)))
        .or_else(|| doc_first(&d, ".r-meta").and_then(|n| net::extract_year(&text_of(&n))));
    let rating = doc_first(&d, ".r-meta .r-imdb")
        .and_then(|n| RATING_RE.captures(&text_of(&n)).map(|c| c[1].to_string()))
        .filter(|r| r != "0.0");
    let mut seen = HashSet::new();
    let episodes = d
        .select(&sel(".bolumust a[href]"))
        .filter_map(|a| {
            let href = net::absolute_url(&attr(&a, "href"), BASE);
            let label = first(&a, ".r-sr")
                .map(|s| text_of(&s))
                .unwrap_or_else(|| text_of(&a));
            let caps = EP_RE.captures(&label)?;
            if !seen.insert(href.clone()) {
                return None;
            }
            let season: u32 = caps[1].parse().ok()?;
            let episode: u32 = caps[2].parse().ok()?;
            Some(EpisodeItem {
                title: format!("{season}. Sezon {episode}. Bölüm"),
                url: href,
                season,
                episode,
            })
        })
        .collect();
    MediaItem {
        title: if title.is_empty() {
            "Dizi".into()
        } else {
            title.trim_end_matches(" izle").to_string()
        },
        url: url.to_string(),
        poster,
        description,
        year,
        rating,
        media_type: MediaType::Series,
        provider_name: NAME.into(),
        episodes,
        ..Default::default()
    }
}

fn page_embeds(html: &str, page: &str) -> Vec<String> {
    let d = doc(html);
    let mut seen = HashSet::new();
    d.select(&sel(".video-container iframe, .dizialani iframe"))
        .map(|f| net::absolute_url(&iframe_src(&f), page))
        .filter(|u| !u.is_empty() && seen.insert(u.clone()))
        .collect()
}

/// Katre Player page → one variant per audio (dub / original), shared subtitles.
fn katre_variants(html: &str, embed: &str) -> Vec<StreamVariant> {
    let subtitles: Vec<SubtitleTrack> = extract_json_array(html, "subtitles")
        .and_then(|v| v.as_array().cloned())
        .unwrap_or_default()
        .iter()
        .filter_map(|s| {
            let file = s["url"].as_str()?.to_string();
            Some(SubtitleTrack {
                file,
                label: s["label"].as_str().unwrap_or("Altyazı").to_string(),
                language: s["lang"].as_str().unwrap_or("").to_string(),
                default: false,
            })
        })
        .collect();
    let subtitles = net::normalize_subtitles(subtitles);
    extract_json_array(html, "sources")
        .and_then(|v| v.as_array().cloned())
        .unwrap_or_default()
        .iter()
        .filter_map(|s| {
            let master = s["master"].as_str()?.to_string();
            let label = match s["kind"].as_str() {
                Some("dub") => "Türkçe Dublaj".to_string(),
                Some("orig") => "Orijinal + Altyazı".to_string(),
                _ => s["title"].as_str().unwrap_or("Kaynak").to_string(),
            };
            Some(StreamVariant {
                label,
                stream_url: master,
                referer: embed.to_string(),
                quality: "1080p HLS".into(),
                is_hls: true,
                subtitles: subtitles.clone(),
            })
        })
        .collect()
}

#[async_trait::async_trait]
impl MediaProvider for DizirellaProvider {
    fn id(&self) -> &'static str {
        "dizirella"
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
        net::get_html(&format!("{BASE}/?s={}", enc(q)), Some(BASE))
            .await
            .map(|h| parse_search(&h))
            .unwrap_or_default()
    }

    async fn get_popular(&self) -> Vec<MediaItem> {
        net::get_html(&format!("{BASE}/dizi-arsivi/"), Some(BASE))
            .await
            .map(|h| parse_archive(&h))
            .unwrap_or_default()
    }

    async fn get_details(&self, url: &str) -> Option<MediaItem> {
        let html = net::get_html(url, Some(BASE)).await?;
        Some(parse_details(&html, url))
    }

    async fn extract_stream(&self, url: &str) -> Option<StreamResult> {
        let mut page = url.to_string();
        let mut html = net::get_html(&page, Some(BASE)).await?;
        // A series URL plays its first episode.
        if page.contains("/dizi/") {
            let first_ep = parse_details(&html, &page).episodes.into_iter().next()?;
            page = first_ep.url;
            html = net::get_html(&page, Some(url)).await?;
        }
        let embeds = page_embeds(&html, &page);
        let page_ref = page.as_str();
        let tasks = embeds.into_iter().take(4).map(|embed| async move {
            if embed.contains("ksdpictures") {
                let body = net::get_html(&embed, Some(page_ref)).await?;
                Some(katre_variants(&body, &embed))
            } else {
                let res = tokio::time::timeout(
                    Duration::from_secs(8),
                    net::resolve_embed(&embed, page_ref),
                )
                .await
                .ok()??;
                Some(vec![variant_from(res, "Alternatif")])
            }
        });
        let variants: Vec<StreamVariant> = join_all(tasks)
            .await
            .into_iter()
            .flatten()
            .flatten()
            .collect();
        build_result(variants)
    }
}

/// Parsers run on saved pages (`cargo run --example fixturegrab` refreshes them).
#[cfg(test)]
mod fixture_tests {
    use super::*;
    use crate::providers::common::fixture_support::*;

    const ARCHIVE: &str = include_str!("../../tests/fixtures/dizirella/archive.html");
    const SERIES: &str = include_str!("../../tests/fixtures/dizirella/series.html");
    const EPISODE: &str = include_str!("../../tests/fixtures/dizirella/episode.html");
    const SERIES_URL: &str = "https://dizirella.one/dizi/the-melody-of-love/";
    const EPISODE_URL: &str = "https://dizirella.one/the-melody-of-love-1-sezon-1-bolum/";

    #[test]
    fn archive_cards() {
        let cards = parse_archive(ARCHIVE);
        assert_cards(&cards, 5);
        assert!(
            cards.iter().any(|c| c.url == SERIES_URL),
            "the saved series is not in the archive"
        );
    }

    #[test]
    fn series_page() {
        let item = parse_details(SERIES, SERIES_URL);
        assert_eq!(item.title, "The Melody of Love");
        assert!(is_abs_url(&item.poster));
        assert!(item.year.is_some(), "no year");
        assert_episodes(&item.episodes);
    }

    #[test]
    fn episode_embeds() {
        let embeds = page_embeds(EPISODE, EPISODE_URL);
        assert!(!embeds.is_empty(), "no player iframe");
        assert!(embeds.iter().all(|u| is_abs_url(u)));
    }

    #[tokio::test]
    #[ignore = "canlı site"]
    async fn live_dizirella() {
        let p = DizirellaProvider;
        let t = std::time::Instant::now();
        let popular = p.get_popular().await;
        println!("popüler: {} ({:?})", popular.len(), t.elapsed());
        assert_cards(&popular, 5);

        let t = std::time::Instant::now();
        let found = p.search("love").await;
        println!("arama: {} ({:?})", found.len(), t.elapsed());
        assert_cards(&found, 1);

        let t = std::time::Instant::now();
        let item = p.get_details(&found[0].url).await.expect("ayrıntı yok");
        let seasons: HashSet<u32> = item.episodes.iter().map(|e| e.season).collect();
        println!(
            "{}: {} bölüm, {} sezon, yıl {:?}, afiş {} ({:?})",
            item.title,
            item.episodes.len(),
            seasons.len(),
            item.year,
            item.poster,
            t.elapsed()
        );
        assert_episodes(&item.episodes);

        let t = std::time::Instant::now();
        let res = p
            .extract_stream(&item.episodes[0].url)
            .await
            .expect("akış yok");
        println!("akış: {} kaynak ({:?})", res.sources.len(), t.elapsed());
        for v in &res.sources {
            let status = net::client()
                .get(&v.stream_url)
                .header(reqwest::header::REFERER, &v.referer)
                .send()
                .await
                .map(|r| r.status().as_u16())
                .unwrap_or(0);
            println!(
                "  {} [{}] alt yazı {} → HTTP {status} {}",
                v.label,
                v.quality,
                v.subtitles.len(),
                v.stream_url
            );
            assert!(is_abs_url(&v.stream_url));
        }
    }
}
