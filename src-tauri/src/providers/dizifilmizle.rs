//! dizifilmizle.to — films and series (a Next.js site). Search is a JSON API;
//! pages carry their data as escaped JSON in the React payload. Films list
//! `parts` with VidMixi embeds, episodes `embed_player_url_1/2`; the universal
//! resolver decrypts VidMixi's bePlayer config (dual audio + TR/EN subtitles).

use std::collections::{HashMap, HashSet};
use std::time::Duration;

use futures::future::join_all;
use once_cell::sync::Lazy;
use regex::Regex;
use serde_json::Value;

use crate::models::{EpisodeItem, MediaItem, MediaType, StreamResult, StreamVariant};
use crate::net;
use crate::net::ProviderRequest;
use crate::providers::common::{
    attr, build_result, doc, doc_first, enc, sel, text_of, variant_from,
};
use crate::providers::trait_def::MediaProvider;

pub struct DizifilmizleProvider;

const BASE: &str = "https://dizifilmizle.to";
const NAME: &str = "DiziFilmizle";

static PART_RE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r#""title":"([^"]*)","url":"(https?://[^"]+)","language":"([^"]*)""#).unwrap()
});
static SEASON_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r#""id":(\d+),"series_id":\d+,"season_number":(\d+)"#).unwrap());
static EPISODE_RE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r#""season_id":(\d+),"episode_number":(\d+),.*?"embed_player_url_1":(null|"[^"]*"),"embed_player_url_2":(null|"[^"]*")"#)
        .unwrap()
});
static EP_URL_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"/sezon-(\d+)/bolum-(\d+)").unwrap());
static LD_RE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r#"(?s)<script[^>]*application/ld\+json[^>]*>(.*?)</script>"#).unwrap()
});

fn kind_of(url: &str) -> MediaType {
    if url.contains("/dizi/") {
        MediaType::Series
    } else {
        MediaType::Movie
    }
}

fn parse_home(html: &str) -> Vec<MediaItem> {
    let d = doc(html);
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for a in d.select(&sel("a.media-card__link[href]")) {
        let url = net::absolute_url(&attr(&a, "href"), BASE);
        if !(url.contains("/film/") || url.contains("/dizi/")) || !seen.insert(url.clone()) {
            continue;
        }
        let title = net::clean_title(&attr(&a, "aria-label"));
        // The poster is the link's next sibling block.
        let poster = a
            .parent()
            .and_then(scraper::ElementRef::wrap)
            .and_then(|card| card.select(&sel("img")).next())
            .map(|i| net::get_image_src(&i, BASE))
            .unwrap_or_default();
        if !title.is_empty() {
            out.push(MediaItem {
                media_type: kind_of(&url),
                title,
                url,
                poster,
                provider_name: NAME.into(),
                ..Default::default()
            });
        }
    }
    out
}

fn parse_search(json: &Value) -> Vec<MediaItem> {
    json["results"]
        .as_array()
        .map(|list| {
            list.iter()
                .filter_map(|r| {
                    let slug = r["slug"].as_str()?;
                    let series = r["content_type"].as_str() == Some("series");
                    let url = format!("{BASE}/{}/{slug}", if series { "dizi" } else { "film" });
                    Some(MediaItem {
                        title: net::clean_title(r["title"].as_str().unwrap_or(slug)),
                        original_title: r["original_title"].as_str().map(str::to_string),
                        url,
                        poster: r["poster_url"].as_str().unwrap_or_default().to_string(),
                        year: r["year"]
                            .as_i64()
                            .map(|y| y.to_string())
                            .or_else(|| r["year"].as_str().map(str::to_string)),
                        media_type: if series {
                            MediaType::Series
                        } else {
                            MediaType::Movie
                        },
                        provider_name: NAME.into(),
                        ..Default::default()
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

/// The React payload with its JSON quotes unescaped.
fn payload(html: &str) -> String {
    html.replace("\\\"", "\"").replace("\\u0026", "&")
}

fn parse_details(html: &str, url: &str) -> MediaItem {
    let d = doc(html);
    let title = doc_first(&d, "h1")
        .map(|h| net::clean_title(&text_of(&h)))
        .unwrap_or_default();
    let meta = |css: &str| {
        doc_first(&d, css)
            .map(|m| attr(&m, "content"))
            .filter(|s| !s.is_empty())
    };
    let mut episodes = Vec::new();
    let mut seen = HashSet::new();
    // Series pages list every season and episode in their JSON-LD.
    for caps in LD_RE.captures_iter(html) {
        let Ok(ld) = serde_json::from_str::<Value>(caps[1].trim()) else {
            continue;
        };
        for season in ld["containsSeason"].as_array().into_iter().flatten() {
            let s = season["seasonNumber"].as_u64().unwrap_or(0) as u32;
            for ep in season["episode"].as_array().into_iter().flatten() {
                let Some(u) = ep["url"].as_str() else {
                    continue;
                };
                let e = ep["episodeNumber"].as_u64().unwrap_or(0) as u32;
                if seen.insert(u.to_string()) {
                    episodes.push(EpisodeItem {
                        title: format!("{s}. Sezon {e}. Bölüm"),
                        url: u.to_string(),
                        season: s,
                        episode: e,
                    });
                }
            }
        }
    }
    MediaItem {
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
    }
}

/// `(embed, label)` pairs for a film page or for one episode page.
fn embeds_of(html: &str, url: &str) -> Vec<(String, String)> {
    let data = payload(html);
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    if let Some(ep) = EP_URL_RE.captures(url) {
        let (want_s, want_e) = (ep[1].to_string(), ep[2].to_string());
        let seasons: HashMap<String, String> = SEASON_RE
            .captures_iter(&data)
            .map(|c| (c[1].to_string(), c[2].to_string()))
            .collect();
        for c in EPISODE_RE.captures_iter(&data) {
            if seasons.get(&c[1]).map(String::as_str) != Some(want_s.as_str()) || c[2] != *want_e {
                continue;
            }
            for (i, raw) in [&c[3], &c[4]].into_iter().enumerate() {
                let u = raw.trim_matches('"');
                if u.starts_with("http") && seen.insert(u.to_string()) {
                    out.push((u.to_string(), format!("Kaynak {}", i + 1)));
                }
            }
            break;
        }
    } else {
        for c in PART_RE.captures_iter(&data) {
            let u = c[2].to_string();
            if seen.insert(u.clone()) {
                let label = if c[3].is_empty() {
                    c[1].to_string()
                } else {
                    c[3].to_string()
                };
                out.push((u, label));
            }
        }
    }
    out
}

#[async_trait::async_trait]
impl MediaProvider for DizifilmizleProvider {
    fn id(&self) -> &'static str {
        "dizifilmizle"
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
        let resp = net::client()
            .get(format!("{BASE}/api/search?q={}", enc(q)))
            .header("Referer", BASE)
            .header("Accept", "application/json")
            .send_site()
            .await;
        match resp {
            Ok(r) => r
                .json::<Value>()
                .await
                .map(|j| parse_search(&j))
                .unwrap_or_default(),
            Err(_) => Vec::new(),
        }
    }

    async fn get_popular(&self) -> Vec<MediaItem> {
        net::get_html(&format!("{BASE}/"), None)
            .await
            .map(|h| parse_home(&h).into_iter().take(80).collect())
            .unwrap_or_default()
    }

    async fn get_details(&self, url: &str) -> Option<MediaItem> {
        let html = net::get_html(url, Some(BASE)).await?;
        Some(parse_details(&html, url))
    }

    async fn extract_stream(&self, url: &str) -> Option<StreamResult> {
        let mut page = url.to_string();
        let mut html = net::get_html(&page, Some(BASE)).await?;
        if kind_of(&page) == MediaType::Series && !EP_URL_RE.is_match(&page) {
            let mut eps = parse_details(&html, &page).episodes;
            eps.sort_by_key(|e| (e.season, e.episode));
            page = eps.into_iter().next()?.url;
            html = net::get_html(&page, Some(url)).await?;
        }
        let page_ref = page.as_str();
        let tasks = embeds_of(&html, &page)
            .into_iter()
            .take(3)
            .map(|(embed, label)| async move {
                let res = tokio::time::timeout(
                    Duration::from_secs(8),
                    net::resolve_embed(&embed, page_ref),
                )
                .await
                .ok()??;
                Some(variant_from(res, &label))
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

    const HOME: &str = include_str!("../../tests/fixtures/dizifilmizle/home.html");
    const SERIES: &str = include_str!("../../tests/fixtures/dizifilmizle/series.html");
    const MOVIE: &str = include_str!("../../tests/fixtures/dizifilmizle/movie.html");
    const EPISODE: &str = include_str!("../../tests/fixtures/dizifilmizle/episode.html");
    const SERIES_URL: &str = "https://dizifilmizle.to/dizi/dokuzdan-altiya";
    const MOVIE_URL: &str = "https://dizifilmizle.to/film/predator-vahsi-topraklar-izle14";
    const EPISODE_URL: &str = "https://dizifilmizle.to/dizi/dokuzdan-altiya/sezon-1/bolum-1";

    #[test]
    fn home_cards() {
        let cards = parse_home(HOME);
        assert_cards(&cards, 5);
        assert!(
            cards.iter().any(|c| c.url == SERIES_URL),
            "the saved series is not on the home page"
        );
    }

    #[test]
    fn series_page() {
        let item = parse_details(SERIES, SERIES_URL);
        assert_eq!(item.title, "Dokuzdan Altıya");
        assert_episodes(&item.episodes);
    }

    #[test]
    fn movie_and_episode_embeds() {
        let item = parse_details(MOVIE, MOVIE_URL);
        assert!(item.title.contains("Predator"), "title: {:?}", item.title);
        assert!(!embeds_of(MOVIE, MOVIE_URL).is_empty(), "no film sources");
        let eps = embeds_of(EPISODE, EPISODE_URL);
        assert!(!eps.is_empty(), "no episode sources");
        assert!(eps.iter().all(|(u, _)| is_abs_url(u)));
    }
}
