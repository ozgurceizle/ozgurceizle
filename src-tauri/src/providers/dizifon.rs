use std::collections::HashSet;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

use futures::future::join_all;
use once_cell::sync::Lazy;
use regex::Regex;
use url::Url;

use super::common::*;
use super::trait_def::MediaProvider;
use crate::models::{EpisodeItem, MediaItem, MediaType, StreamResult, StreamVariant};
use crate::net;

const NAME: &str = "DiziFon";
const MIRRORS: [&str; 2] = ["https://www.dizifon.cc", "https://dizifon.cc"];
static ACTIVE_MIRROR: AtomicUsize = AtomicUsize::new(0);

static YEAR: Lazy<Regex> = Lazy::new(|| Regex::new(r"\b((?:19|20)\d{2})\b").unwrap());
static SITE_SUFFIX: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)\s*\|\s*Dizifon.*$").unwrap());
static SEASON: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?i)(\d+)\s*\.?\s*(?:sezon|season)").unwrap());
static URL_EP: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?i)-(\d+)(?:-(\d+))?-bolum/?(?:#.*)?$").unwrap());
static TEXT_EP: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"(?i)(\d+)\s*(?:-\s*(\d+))?\s*\.?\s*(?:bölüm|bolum|episode)").unwrap()
});
static PLAIN_EP_LABEL: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)^\d+\s*\.?\s*Bölüm$").unwrap());

const EP_LINKS: &str = "a[href*='-bolum'], a[href*='/bolum/']";

pub struct DizifonProvider;

fn active_base() -> &'static str {
    MIRRORS[ACTIVE_MIRROR.load(Ordering::Relaxed) % MIRRORS.len()]
}

fn is_dizifon_host(url: &str) -> bool {
    Url::parse(url)
        .ok()
        .and_then(|u| u.host_str().map(|h| h.to_lowercase().contains("dizifon.")))
        .unwrap_or(false)
}

fn clean(raw: &str) -> String {
    SITE_SUFFIX
        .replace(&net::clean_title(raw), "")
        .trim()
        .to_string()
}

async fn fetch_with_mirror(path: &str) -> Option<(String, &'static str)> {
    let primary_idx = ACTIVE_MIRROR.load(Ordering::Relaxed) % MIRRORS.len();
    let order =
        std::iter::once(primary_idx).chain((0..MIRRORS.len()).filter(move |i| *i != primary_idx));
    for idx in order {
        let base = MIRRORS[idx];
        if let Some(h) = net::get_html(&format!("{base}{path}"), Some(&format!("{base}/"))).await {
            if !h.is_empty() {
                ACTIVE_MIRROR.store(idx, Ordering::Relaxed);
                return Some((h, base));
            }
        }
    }
    None
}

fn parse_cards(html: &str, base: &str) -> Vec<MediaItem> {
    let d = doc(html);
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for a in d.select(&sel("a[href*='/dizi/']")) {
        let href = net::absolute_url(&attr(&a, "href"), base);
        if href.is_empty() || !is_dizifon_host(&href) || !seen.insert(href.to_lowercase()) {
            continue;
        }
        let img = first(&a, "img");
        let mut raw = attr(&a, "title");
        if raw.is_empty() {
            raw = img.map(|i| attr(&i, "alt")).unwrap_or_default();
        }
        if raw.is_empty() {
            raw = text_of(&a);
        }
        let title = clean(&raw);
        let poster = image_of(img, base);
        if title.is_empty() || poster.is_empty() {
            continue;
        }
        let year = YEAR
            .captures(&format!("{title} {href}"))
            .map(|c| c[1].to_string());
        out.push(MediaItem {
            url: href,
            title,
            poster,
            year,
            provider_name: NAME.into(),
            media_type: MediaType::Series,
            ..Default::default()
        });
        if out.len() >= 24 {
            break;
        }
    }
    out
}

fn parse_season_episode(text: &str, url: &str) -> (u32, u32, u32) {
    let combined = format!("{text} {url}");
    let season = SEASON
        .captures(&combined)
        .and_then(|c| c[1].parse().ok())
        .filter(|v| *v > 0)
        .unwrap_or(1);
    let (mut ep, mut range_end) = (1u32, 0u32);
    let num = |c: &regex::Captures, i: usize| c.get(i).and_then(|m| m.as_str().parse::<u32>().ok());
    if let Some(c) = URL_EP.captures(url).filter(|c| num(c, 1).unwrap_or(0) > 0) {
        ep = num(&c, 1).unwrap_or(1);
        range_end = num(&c, 2).filter(|r| *r > ep).unwrap_or(0);
    } else if let Some(c) = TEXT_EP
        .captures(&combined)
        .filter(|c| num(c, 1).unwrap_or(0) > 0)
    {
        ep = num(&c, 1).unwrap_or(1);
        range_end = num(&c, 2).filter(|r| *r > ep).unwrap_or(0);
    }
    (season, ep, range_end)
}

fn parse_details(html: &str, url: &str) -> MediaItem {
    let d = doc(html);
    let mut raw_title = doc_first(&d, "h1").map(|h| text_of(&h)).unwrap_or_default();
    if raw_title.trim().is_empty() {
        raw_title = doc_first(&d, "meta[property='og:title']")
            .map(|m| attr(&m, "content"))
            .unwrap_or_default();
    }
    let title = clean(if raw_title.trim().is_empty() {
        "Dizi"
    } else {
        &raw_title
    });
    let mut poster = net::absolute_url(
        &doc_first(&d, "meta[property='og:image']")
            .map(|m| attr(&m, "content"))
            .unwrap_or_default(),
        url,
    );
    if poster.is_empty() {
        poster = image_of(doc_first(&d, "div[class*='poster'] img"), url);
    }
    let desc = doc_first(&d, "meta[name='description']")
        .map(|m| attr(&m, "content"))
        .or_else(|| {
            doc_first(
                &d,
                "div[class*='story'], div[class*='content'], div[class*='synopsis']",
            )
            .map(|n| text_of(&n))
        })
        .unwrap_or_default();
    let desc = net::decode_entities(&desc).trim().to_string();
    let year = YEAR
        .captures(&format!("{title} {url}"))
        .map(|c| c[1].to_string());

    let mut episodes = Vec::new();
    let mut seen = HashSet::new();
    for a in d.select(&sel(EP_LINKS)) {
        let href = net::absolute_url(&attr(&a, "href"), url);
        if href.is_empty() || !is_dizifon_host(&href) || !seen.insert(href.to_lowercase()) {
            continue;
        }
        let text = net::decode_entities(&text_of(&a));
        let (s, e, r) = parse_season_episode(text.trim(), &href);
        episodes.push(EpisodeItem {
            title: if r > e {
                format!("{s}. Sezon {e}-{r}. Bölüm")
            } else {
                format!("{s}. Sezon {e}. Bölüm")
            },
            url: href,
            season: s,
            episode: e,
        });
    }
    episodes.sort_by_key(|e| (e.season, e.episode));

    MediaItem {
        url: url.into(),
        title,
        poster,
        description: (!desc.is_empty()).then_some(desc),
        year,
        provider_name: NAME.into(),
        media_type: MediaType::Series,
        episodes,
        ..Default::default()
    }
}

fn first_episode_link(html: &str, page_url: &str) -> Option<String> {
    let d = doc(html);
    d.select(&sel(EP_LINKS))
        .map(|a| net::absolute_url(&attr(&a, "href"), page_url))
        .find(|c| !c.is_empty() && is_dizifon_host(c))
}

fn collect_page_embeds(
    html: &str,
    page_url: &str,
    out: &mut Vec<(String, String)>,
    seen: &mut HashSet<String>,
    prefix: Option<&str>,
) {
    let d = doc(html);
    for ifr in d.select(&sel("iframe")) {
        let mut raw = attr(&ifr, "vdo-src");
        if raw.is_empty() {
            raw = iframe_src(&ifr);
        }
        let abs = net::absolute_url(&raw, page_url);
        let lower = abs.to_lowercase();
        if abs.is_empty()
            || lower.contains("youtube")
            || lower.contains("youtu.be")
            || !seen.insert(lower.clone())
        {
            continue;
        }
        let label = match prefix.filter(|p| !p.trim().is_empty()) {
            Some(p) => p.to_string(),
            None if lower.contains("ok.ru") || lower.contains("odnoklassniki") => "OkRu".into(),
            None if lower.contains("vidmoly") => "VidMoly".into(),
            None => format!("Kaynak {}", out.len() + 1),
        };
        out.push((abs, label));
    }
}

fn part_links(html: &str, target_url: &str) -> Vec<(String, String)> {
    let d = doc(html);
    let mut out = Vec::new();
    for p in d.select(&sel("a.partsec[href]")) {
        let url = net::absolute_url(&attr(&p, "href"), target_url);
        let label = net::decode_entities(&text_of(&p)).trim().to_string();
        if url.is_empty()
            || url.eq_ignore_ascii_case(target_url)
            || !is_dizifon_host(&url)
            || PLAIN_EP_LABEL.is_match(&label)
        {
            continue;
        }
        out.push((
            url,
            if label.is_empty() {
                "Alternatif".into()
            } else {
                label
            },
        ));
    }
    out
}

#[async_trait::async_trait]
impl MediaProvider for DizifonProvider {
    fn id(&self) -> &'static str {
        "dizifon"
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
        if query.trim().is_empty() {
            return Vec::new();
        }
        match fetch_with_mirror(&format!("/?s={}", enc(query.trim()))).await {
            Some((h, base)) => parse_cards(&h, base),
            None => Vec::new(),
        }
    }

    async fn get_popular(&self) -> Vec<MediaItem> {
        match fetch_with_mirror("/").await {
            Some((h, base)) => parse_cards(&h, base),
            None => Vec::new(),
        }
    }

    async fn get_details(&self, url: &str) -> Option<MediaItem> {
        let html = net::get_html(url, Some(&format!("{}/", active_base()))).await?;
        Some(parse_details(&html, url))
    }

    async fn extract_stream(&self, url: &str) -> Option<StreamResult> {
        let mut target_url = url.to_string();
        let mut html = net::get_html(&target_url, Some(&format!("{}/", active_base()))).await?;

        if target_url.to_lowercase().contains("/dizi/") {
            if let Some(cand) = first_episode_link(&html, &target_url) {
                if let Some(ep_html) = net::get_html(&cand, Some(&target_url)).await {
                    if !ep_html.is_empty() {
                        target_url = cand;
                        html = ep_html;
                    }
                }
            }
        }

        let mut embeds = Vec::new();
        let mut seen = HashSet::new();
        collect_page_embeds(&html, &target_url, &mut embeds, &mut seen, None);

        let extra: Vec<(String, String)> =
            part_links(&html, &target_url).into_iter().take(3).collect();
        if !extra.is_empty() {
            let target_ref = target_url.as_str();
            let pages = join_all(
                extra
                    .iter()
                    .map(|(u, _)| net::get_html(u, Some(target_ref))),
            )
            .await;
            for ((u, label), h) in extra.iter().zip(pages) {
                if let Some(h) = h {
                    collect_page_embeds(&h, u, &mut embeds, &mut seen, Some(label));
                }
            }
        }
        if embeds.is_empty() {
            return None;
        }

        let target_ref = target_url.as_str();
        let tasks = embeds.into_iter().take(4).map(|(embed, label)| async move {
            // ok.ru answers an empty player now and then under load: one quiet retry.
            let mut resolved = None;
            for attempt in 0..2 {
                if attempt > 0 {
                    tokio::time::sleep(Duration::from_millis(600)).await;
                }
                resolved = tokio::time::timeout(
                    Duration::from_secs(8),
                    net::resolve_embed(&embed, target_ref),
                )
                .await
                .ok()
                .flatten()
                .filter(|r| !r.stream_url.is_empty());
                if resolved.is_some() {
                    break;
                }
            }
            let r = resolved?;
            let mut v = variant_from(r, &label);
            if v.referer.is_empty() {
                v.referer = embed.clone();
            }
            Some(v)
        });
        let variants: Vec<StreamVariant> = join_all(tasks).await.into_iter().flatten().collect();
        build_result(variants)
    }
}

/// Parsers run on saved pages (`cargo run --example fixturegrab` refreshes them).
#[cfg(test)]
mod fixture_tests {
    use super::*;
    use crate::providers::common::fixture_support::*;

    const HOME: &str = include_str!("../../tests/fixtures/dizifon/home.html");
    const SERIES: &str = include_str!("../../tests/fixtures/dizifon/series.html");
    const EPISODE: &str = include_str!("../../tests/fixtures/dizifon/episode.html");
    const SERIES_URL: &str = "https://www.dizifon.cc/dizi/the-melody-of-love-2026-cin/";
    const EPISODE_URL: &str = "https://www.dizifon.cc/bolum/the-melody-of-love-2026-cin-1-3-bolum/";

    #[test]
    fn home_cards() {
        let cards = parse_cards(HOME, MIRRORS[0]);
        assert_cards(&cards, 5);
        assert!(
            cards.iter().any(|c| c.url == SERIES_URL),
            "the saved series is not on the home page"
        );
    }

    #[test]
    fn series_page() {
        let item = parse_details(SERIES, SERIES_URL);
        assert!(
            item.title.contains("The Melody of Love"),
            "title: {:?}",
            item.title
        );
        assert!(is_abs_url(&item.poster));
        assert_episodes(&item.episodes);
    }

    #[test]
    fn episode_embeds() {
        let mut embeds = Vec::new();
        let mut seen = HashSet::new();
        collect_page_embeds(EPISODE, EPISODE_URL, &mut embeds, &mut seen, None);
        assert!(!embeds.is_empty(), "no player iframe");
        assert!(embeds.iter().all(|(u, _)| is_abs_url(u)));
    }
}
