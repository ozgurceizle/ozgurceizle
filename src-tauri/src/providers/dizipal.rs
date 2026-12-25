//! DiziPal (dizipal3010.com; older domains redirect here) — films, series,
//! anime. Pages embed `…/embed-{id}.html`; that page asks its own
//! `/dl?op=get_stream` endpoint (same-origin only) for the HLS master and
//! names a Turkish VTT subtitle next to it.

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
use crate::net::ProviderRequest;
use crate::providers::common::{
    attr, build_result, doc, doc_first, enc, first, iframe_src, sel, text_of, variant_from,
};
use crate::providers::trait_def::MediaProvider;

pub struct DizipalProvider;

const BASE: &str = "https://dizipal3010.com";
const NAME: &str = "DiziPal";
const MAX_SEASONS: usize = 30;

static EP_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)-(\d+)-sezon-(\d+)-bolum").unwrap());
static STREAM_CALL_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r#"fetch\(\s*'(/dl\?op=get_stream[^']+)'"#).unwrap());
static SUB_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r#""subtitle"\s*:\s*"([^"]+)""#).unwrap());
static SUB_ITEM_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"\[([^\]]+)\]([^,\[]+)").unwrap());

fn kind_of(url: &str) -> MediaType {
    if url.contains("/dizi/") || url.contains("/anime/") {
        MediaType::Series
    } else {
        MediaType::Movie
    }
}

fn parse_cards(html: &str) -> Vec<MediaItem> {
    let d = doc(html);
    let mut seen = HashSet::new();
    d.select(&sel(".post-item > a[href]"))
        .filter_map(|a| {
            let url = net::absolute_url(&attr(&a, "href"), BASE);
            if url.is_empty()
                || url.contains("/bolum/")
                || url.contains("/kategori/")
                || !seen.insert(url.clone())
            {
                return None;
            }
            let title = net::clean_title(&net::decode_entities(&attr(&a, "title")));
            let poster = first(&a, ".poster img")
                .map(|i| {
                    let lazy = attr(&i, "data-src");
                    if lazy.is_empty() {
                        net::get_image_src(&i, BASE)
                    } else {
                        net::absolute_url(&lazy, BASE)
                    }
                })
                .unwrap_or_default();
            (!title.is_empty()).then(|| MediaItem {
                media_type: kind_of(&url),
                title,
                url,
                poster,
                provider_name: NAME.into(),
                ..Default::default()
            })
        })
        .collect()
}

struct Details {
    item: MediaItem,
    season_urls: Vec<String>,
}

fn parse_details(html: &str, url: &str) -> Details {
    let d = doc(html);
    let title = doc_first(&d, "h1")
        .map(|h| net::clean_title(&text_of(&h)))
        .unwrap_or_default();
    let meta = |css: &str| {
        doc_first(&d, css)
            .map(|m| attr(&m, "content"))
            .filter(|s| !s.is_empty())
    };
    let episodes = parse_episodes(&d);
    let mut seen = HashSet::new();
    let season_urls = d
        .select(&sel("a[href*='?sezon=']"))
        .map(|a| net::absolute_url(&attr(&a, "href"), url))
        .filter(|u| !u.is_empty() && seen.insert(u.clone()))
        .take(MAX_SEASONS)
        .collect();
    Details {
        item: MediaItem {
            title: if title.is_empty() {
                "İçerik".into()
            } else {
                title
            },
            url: url.to_string(),
            poster: meta("meta[property='og:image']").unwrap_or_default(),
            description: meta("meta[name=description]").map(|s| net::decode_entities(&s)),
            media_type: kind_of(url),
            provider_name: NAME.into(),
            episodes,
            ..Default::default()
        },
        season_urls,
    }
}

fn parse_episodes(d: &scraper::Html) -> Vec<EpisodeItem> {
    d.select(&sel(".episode-item a[href]"))
        .filter_map(|a| {
            let href = net::absolute_url(&attr(&a, "href"), BASE);
            let caps = EP_RE.captures(&href)?;
            let season: u32 = caps[1].parse().ok()?;
            let episode: u32 = caps[2].parse().ok()?;
            Some(EpisodeItem {
                title: format!("{season}. Sezon {episode}. Bölüm"),
                url: href,
                season,
                episode,
            })
        })
        .collect()
}

fn page_embed(html: &str, page: &str) -> Option<String> {
    let d = doc(html);
    d.select(&sel(".responsive-player iframe, iframe[src*='embed-']"))
        .map(|f| net::absolute_url(&iframe_src(&f), page))
        .find(|u| !u.is_empty())
}

fn subtitles_of(embed_html: &str, embed: &str) -> Vec<SubtitleTrack> {
    let Some(raw) = SUB_RE.captures(embed_html).map(|c| c[1].to_string()) else {
        return Vec::new();
    };
    let tracks = SUB_ITEM_RE
        .captures_iter(&raw)
        .map(|c| {
            let label = c[1].trim().to_string();
            let lang = if label.to_lowercase().starts_with("t") {
                "tr"
            } else {
                ""
            };
            SubtitleTrack {
                file: net::absolute_url(c[2].trim(), embed),
                label: if label.eq_ignore_ascii_case("turkce") {
                    "Türkçe".into()
                } else {
                    label
                },
                language: lang.into(),
                default: false,
            }
        })
        .collect();
    net::normalize_subtitles(tracks)
}

/// The embed page's same-origin stream call, made the way its own script does.
async fn resolve_embed_page(embed: &str, page: &str) -> Option<StreamVariant> {
    let html = net::get_html(embed, Some(page)).await?;
    let call = STREAM_CALL_RE.captures(&html)?[1].to_string();
    let api = net::absolute_url(&call, embed);
    let origin = url::Url::parse(embed).ok()?.origin().ascii_serialization();
    let json: Value = net::client()
        .get(&api)
        .header("Referer", embed)
        .header("Origin", &origin)
        .header("Sec-Fetch-Site", "same-origin")
        .header("Sec-Fetch-Mode", "cors")
        .header("Accept", "application/json")
        .send_site()
        .await
        .ok()?
        .json()
        .await
        .ok()?;
    let stream = json["url"]
        .as_str()
        .filter(|u| u.starts_with("http"))?
        .to_string();
    Some(StreamVariant {
        label: "DiziPal".into(),
        is_hls: true,
        quality: "HD".into(),
        referer: embed.to_string(),
        subtitles: subtitles_of(&html, embed),
        stream_url: stream,
    })
}

#[async_trait::async_trait]
impl MediaProvider for DizipalProvider {
    fn id(&self) -> &'static str {
        "dizipal"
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
        let q = query.trim();
        if q.is_empty() {
            return Vec::new();
        }
        net::get_html(&format!("{BASE}/?s={}", enc(q)), Some(BASE))
            .await
            .map(|h| parse_cards(&h))
            .unwrap_or_default()
    }

    async fn get_popular(&self) -> Vec<MediaItem> {
        net::get_html(&format!("{BASE}/"), None)
            .await
            .map(|h| parse_cards(&h).into_iter().take(80).collect())
            .unwrap_or_default()
    }

    async fn get_details(&self, url: &str) -> Option<MediaItem> {
        let html = net::get_html(url, Some(BASE)).await?;
        let Details {
            mut item,
            season_urls,
        } = parse_details(&html, url);
        if item.media_type == MediaType::Series && season_urls.len() > 1 {
            // Each season lists its own episodes on `?sezon=N`.
            let pages = join_all(season_urls.iter().map(|u| net::get_html(u, Some(url)))).await;
            let mut seen: HashSet<String> = item.episodes.iter().map(|e| e.url.clone()).collect();
            for html in pages.into_iter().flatten() {
                for ep in parse_episodes(&doc(&html)) {
                    if seen.insert(ep.url.clone()) {
                        item.episodes.push(ep);
                    }
                }
            }
            item.episodes.sort_by_key(|e| (e.season, e.episode));
        }
        Some(item)
    }

    async fn extract_stream(&self, url: &str) -> Option<StreamResult> {
        let mut page = url.to_string();
        let mut html = net::get_html(&page, Some(BASE)).await?;
        if kind_of(&page) == MediaType::Series {
            let first_ep = parse_details(&html, &page)
                .item
                .episodes
                .into_iter()
                .next()?;
            page = first_ep.url;
            html = net::get_html(&page, Some(url)).await?;
        }
        let embed = page_embed(&html, &page)?;
        if let Ok(Some(v)) =
            tokio::time::timeout(Duration::from_secs(8), resolve_embed_page(&embed, &page)).await
        {
            return build_result(vec![v]);
        }
        let res = tokio::time::timeout(Duration::from_secs(8), net::resolve_embed(&embed, &page))
            .await
            .ok()??;
        build_result(vec![variant_from(res, NAME)])
    }
}

/// Parsers run on saved pages (`cargo run --example fixturegrab` refreshes them).
#[cfg(test)]
mod fixture_tests {
    use super::*;
    use crate::providers::common::fixture_support::*;

    const HOME: &str = include_str!("../../tests/fixtures/dizipal/home.html");
    const SERIES: &str = include_str!("../../tests/fixtures/dizipal/series.html");
    const EPISODE: &str = include_str!("../../tests/fixtures/dizipal/episode.html");
    const SERIES_URL: &str = "https://dizipal3010.com/dizi/widows-bay/";
    const EPISODE_URL: &str = "https://dizipal3010.com/bolum/widows-bay-1-sezon-1-bolum-izle/";

    #[test]
    fn home_cards() {
        let cards = parse_cards(HOME);
        assert_cards(&cards, 5);
        assert!(count_of(&cards, MediaType::Series) >= 5);
        assert!(
            cards.iter().any(|c| c.url == SERIES_URL),
            "the saved series is not on the home page"
        );
    }

    #[test]
    fn series_page() {
        let Details { item, .. } = parse_details(SERIES, SERIES_URL);
        assert!(item.title.contains("Widow"), "title: {:?}", item.title);
        assert_eq!(item.media_type, MediaType::Series);
        assert_episodes(&item.episodes);
    }

    #[test]
    fn episode_embed() {
        assert!(
            page_embed(EPISODE, EPISODE_URL)
                .as_deref()
                .is_some_and(is_abs_url),
            "no player iframe"
        );
    }

    #[tokio::test]
    #[ignore = "canlı site"]
    async fn live_popular_search_details_and_stream() {
        let p = DizipalProvider;
        let popular = p.get_popular().await;
        assert_cards(&popular, 10);
        println!("popular: {}", popular.len());

        let found = p.search("dark").await;
        assert!(!found.is_empty(), "arama boş");
        println!("search: {} sonuç, ilk {}", found.len(), found[0].url);

        let series = popular
            .iter()
            .find(|i| i.media_type == MediaType::Series)
            .expect("dizi yok");
        let details = p.get_details(&series.url).await.expect("ayrıntı yok");
        assert_episodes(&details.episodes);
        println!(
            "details: {} ({} bölüm)",
            details.title,
            details.episodes.len()
        );

        let res = p
            .extract_stream(&details.episodes[0].url)
            .await
            .expect("akış yok");
        let resp = net::client()
            .get(&res.stream_url)
            .header("Referer", &res.referer)
            .send()
            .await
            .expect("akış isteği başarısız");
        let status = resp.status().as_u16();
        let body = resp.text().await.unwrap_or_default();
        println!(
            "stream: HTTP {status} altyazı={} m3u8={}",
            res.subtitles.len(),
            body.contains("#EXTM3U")
        );
        assert_eq!(status, 200);
        assert!(body.contains("#EXTM3U"));
    }
}
