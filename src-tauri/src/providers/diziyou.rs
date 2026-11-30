use std::collections::HashSet;

use futures::future::join_all;
use once_cell::sync::Lazy;
use regex::Regex;

use super::common::*;
use super::trait_def::MediaProvider;
use crate::models::{EpisodeItem, MediaItem, MediaType, StreamResult, StreamVariant};
use crate::net;

const BASE_URL: &str = "https://www.diziyou.love";
const NAME: &str = "DiziYou";

static SKIP_PATH: Lazy<Regex> = Lazy::new(|| {
    Regex::new(
        r"(?i)/(uye-ol|iletisim|feed|comments|search|category|kategori|tur|tag|wp-[a-z]+|xmlrpc)",
    )
    .unwrap()
});
static EP_IN_URL: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)sezon-\d+-bolum").unwrap());
static EP_NUMS: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)-(\d+)-sezon-(\d+)-bolum").unwrap());
static SEASON_SUFFIX: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)\s+\d+\.\s*Sezon.*$").unwrap());
static PLAYER_URL: Lazy<Regex> =
    Lazy::new(|| Regex::new(r#"(?i)https?://[^\s"'<>]+/player/[^\s"'<>]+"#).unwrap());

const PLAYER_IFRAME: &str =
    "iframe#diziyouPlayer, iframe[src*='/player/'], iframe[data-src*='/player/']";

pub struct DiziyouProvider;

fn series_item(url: String, title: String, poster: String) -> MediaItem {
    MediaItem {
        url,
        title,
        poster,
        provider_name: NAME.into(),
        media_type: MediaType::Series,
        ..Default::default()
    }
}

fn parse_search(html: &str) -> Vec<MediaItem> {
    let d = doc(html);
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for el in d.select(&sel("[id='list-series']")) {
        let link = first(&el, "[id='categorytitle'] a[href], .cat-img a[href]");
        let href = net::absolute_url(
            &link.map(|l| attr(&l, "href")).unwrap_or_default(),
            BASE_URL,
        );
        if href.is_empty() || SKIP_PATH.is_match(&href) || seen.contains(&href) {
            continue;
        }
        let raw = first(&el, "[id='categorytitle']")
            .or(link)
            .map(|n| text_of(&n))
            .unwrap_or_default();
        let title = net::clean_title(&raw);
        if title.is_empty() {
            continue;
        }
        let poster = image_of(first(&el, ".cat-img img"), BASE_URL);
        seen.insert(href.clone());
        out.push(series_item(href, title, poster));
    }
    out
}

fn parse_popular(html: &str) -> Vec<MediaItem> {
    let d = doc(html);
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for a in d.select(&sel("a[href]")) {
        let Some(img) = first(&a, ".cat-img-main img") else {
            continue;
        };
        let href = net::absolute_url(&attr(&a, "href"), BASE_URL);
        if href.is_empty()
            || SKIP_PATH.is_match(&href)
            || EP_IN_URL.is_match(&href)
            || seen.contains(&href)
        {
            continue;
        }
        let raw = first(&a, ".cat-title-main")
            .map(|n| text_of(&n))
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| {
                let t = attr(&a, "title");
                if t.is_empty() {
                    attr(&img, "alt")
                } else {
                    t
                }
            });
        let title = net::clean_title(&raw);
        let poster = net::get_image_src(&img, BASE_URL);
        if title.is_empty() || poster.is_empty() {
            continue;
        }
        seen.insert(href.clone());
        out.push(series_item(href, title, poster));
    }
    out
}

fn parse_details(html: &str, url: &str) -> MediaItem {
    let d = doc(html);
    let raw = doc_first(&d, "[id='categorytitle']")
        .or_else(|| doc_first(&d, "h1"))
        .map(|n| text_of(&n))
        .unwrap_or_else(|| "Dizi".into());
    let title = net::clean_title(&SEASON_SUFFIX.replace(&raw, ""));
    let mut item = series_item(url.into(), title, String::new());
    if let Some(og) = doc_first(&d, "meta[property='og:image']") {
        item.poster = net::absolute_url(&attr(&og, "content"), url);
    }

    let mut seen = HashSet::new();
    for a in d.select(&sel("a[href*='sezon-'][href*='-bolum']")) {
        let href = net::absolute_url(&attr(&a, "href"), url);
        let Some(m) = EP_NUMS.captures(&href) else {
            continue;
        };
        if !seen.insert(href.clone()) {
            continue;
        }
        let s: u32 = m[1].parse().unwrap_or(1);
        let e: u32 = m[2].parse().unwrap_or(1);
        item.episodes.push(EpisodeItem {
            title: format!("{s}. Sezon {e}. Bölüm"),
            url: href,
            season: s,
            episode: e,
        });
    }
    item.episodes.sort_by_key(|e| (e.season, e.episode));
    item
}

/// Returns `(player iframe src, first episode href)`.
fn find_player(html: &str, page_url: &str) -> (Option<String>, Option<String>) {
    let d = doc(html);
    let iframe = doc_first(&d, PLAYER_IFRAME)
        .map(|i| net::absolute_url(&iframe_src(&i), page_url))
        .filter(|s| !s.is_empty());
    let first_ep = doc_first(&d, "a[href*='sezon-'][href*='-bolum']")
        .map(|a| net::absolute_url(&attr(&a, "href"), page_url))
        .filter(|s| !s.is_empty());
    (iframe, first_ep)
}

#[async_trait::async_trait]
impl MediaProvider for DiziyouProvider {
    fn id(&self) -> &'static str {
        "diziyou"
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
        match net::get_html(&format!("{BASE_URL}/?s={}", enc(query)), Some(BASE_URL)).await {
            Some(h) => parse_search(&h),
            None => Vec::new(),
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
        let mut target_url = url.to_string();
        let (mut iframe, first_ep) = find_player(&html, url);
        if iframe.is_none() {
            if let Some(ep) = first_ep {
                html = net::get_html(&ep, Some(url)).await?;
                iframe = find_player(&html, &ep).0;
                target_url = ep;
            }
        }
        let main_embed = iframe?;

        let mut candidates = Vec::new();
        let mut seen = HashSet::new();
        push_embed(
            &mut candidates,
            &mut seen,
            &main_embed,
            &target_url,
            "Türkçe Altyazılı (DiziYou)",
        );
        for m in PLAYER_URL.find_iter(&html) {
            let raw = m.as_str();
            let lower = raw.to_ascii_lowercase();
            let label = if lower.contains("dublaj") || lower.contains("_tr") {
                "Türkçe Dublaj (DiziYou)".to_string()
            } else {
                format!("Alternatif {}", candidates.len() + 1)
            };
            push_embed(&mut candidates, &mut seen, raw, &target_url, label);
        }

        let target_ref = target_url.as_str();
        let tasks = candidates
            .into_iter()
            .take(3)
            .map(|(embed, label)| async move {
                let embed_html = net::get_html(&embed, Some(target_ref)).await?;
                let stream = net::extract_be_player_from_html(&embed_html, &embed)?;
                let label = if stream.subtitles.is_empty() && label.contains("Altyazılı") {
                    "DiziYou Player".to_string()
                } else {
                    label
                };
                let mut v = variant_from(stream, &label);
                v.quality = "1080p HLS (DiziYou)".into();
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

    const HOME: &str = include_str!("../../tests/fixtures/diziyou/home.html");
    const SERIES: &str = include_str!("../../tests/fixtures/diziyou/series.html");
    const EPISODE: &str = include_str!("../../tests/fixtures/diziyou/episode.html");
    const SERIES_URL: &str = "https://www.diziyou.love/the-law-of-beasts/";
    const EPISODE_URL: &str = "https://www.diziyou.love/the-law-of-beasts-1-sezon-1-bolum/";

    #[test]
    fn home_cards() {
        let cards = parse_popular(HOME);
        assert_cards(&cards, 5);
        assert!(
            cards.iter().any(|c| c.url == SERIES_URL),
            "the saved series is not on the home page"
        );
    }

    #[test]
    fn series_page() {
        let item = parse_details(SERIES, SERIES_URL);
        // The page has no og:image any more, so the poster stays empty.
        assert_eq!(item.title, "The Law of Beasts");
        assert_episodes(&item.episodes);
    }

    #[test]
    fn episode_player() {
        let (player, _) = find_player(EPISODE, EPISODE_URL);
        assert!(
            player.as_deref().is_some_and(is_abs_url),
            "no player iframe"
        );
    }
}
