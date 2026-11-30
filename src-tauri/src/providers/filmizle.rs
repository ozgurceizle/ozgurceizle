use std::collections::HashSet;

use futures::future::join_all;
use once_cell::sync::Lazy;
use regex::Regex;

use super::common::*;
use super::trait_def::MediaProvider;
use crate::models::{EpisodeItem, MediaItem, MediaType, StreamResult, StreamVariant};
use crate::net;

const BASE_URL: &str = "https://filmizle.ink";
const NAME: &str = "Filmizle";

static SKIP_PATH: Lazy<Regex> = Lazy::new(|| {
    Regex::new(
        r"(?i)/(?:haber|tur|yapim|etiket|kategori|category|page|wp-[a-z]+|yil|uye-ol|iletisim)/",
    )
    .unwrap()
});
static SERIES_HINT: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"(?i)(?:-dizi\b|-sezon\b|/dizi/|-s\d+/?$|\b\d+\s*\.?\s*sezon\b)").unwrap()
});
static DASH_SPLIT: Lazy<Regex> = Lazy::new(|| Regex::new(r"\s+[–—-]\s+").unwrap());
static RATING: Lazy<Regex> = Lazy::new(|| Regex::new(r"([0-9]+(?:\.[0-9])?)").unwrap());
static YEAR: Lazy<Regex> = Lazy::new(|| Regex::new(r"\b(19|20)\d{2}\b").unwrap());
static SEASON: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?i)(\d+)\s*\.?\s*sezon|\bs(\d+)\b").unwrap());
static TRAILING_NUM: Lazy<Regex> = Lazy::new(|| Regex::new(r"/(\d+)/?$").unwrap());
static TRAILING_SEG: Lazy<Regex> = Lazy::new(|| Regex::new(r"/\d+$").unwrap());
static KNOWN_EMBED: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?i)hotstream|vidmixi|rapidvid|vidrame|vidload|fireplayer").unwrap());
static WS: Lazy<Regex> = Lazy::new(|| Regex::new(r"\s+").unwrap());

pub struct FilmizleProvider;

fn base_slash() -> String {
    format!("{BASE_URL}/")
}

fn parse_cards(html: &str, force_series: bool) -> Vec<MediaItem> {
    let d = doc(html);
    let base = base_slash();
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for card in d.select(&sel("a.v100-card[href], div.v50-card, div.movie-preview")) {
        let link = if card.value().name().eq_ignore_ascii_case("a") {
            Some(card)
        } else {
            first(&card, "a[href]")
        };
        let Some(link) = link else { continue };
        let href = net::absolute_url(&attr(&link, "href"), &base);
        if href.is_empty()
            || href.trim_end_matches('/').eq_ignore_ascii_case(BASE_URL)
            || SKIP_PATH.is_match(&href)
            || !seen.insert(href.to_lowercase())
        {
            continue;
        }

        let img = first(&card, "img");
        let poster = image_of(img, &base);
        let mut raw_title = first(&card, ".v100-title, .movie-title, h2, h3, [class*='title']")
            .map(|n| text_of(&n))
            .unwrap_or_default();
        if raw_title.trim().is_empty() {
            raw_title = img.map(|i| attr(&i, "alt")).unwrap_or_default();
        }
        if raw_title.trim().is_empty() {
            raw_title = attr(&link, "title");
        }
        let clean = net::clean_title(&raw_title);
        if clean.is_empty() {
            continue;
        }
        let parts: Vec<&str> = DASH_SPLIT.split(&clean).collect();
        let mut main_title = net::clean_title(parts[0]);
        if main_title.is_empty() {
            main_title = clean.clone();
        }
        let original_title = (parts.len() > 1)
            .then(|| net::clean_title(&parts[1..].join(" - ")))
            .filter(|s| !s.is_empty());

        let rating_text = first(&card, ".v100-imdb-tag, .v50-imdb-tag")
            .map(|n| text_of(&n))
            .unwrap_or_default();
        let rating = RATING.captures(&rating_text).map(|c| c[1].to_string());
        let year_text = first(&card, ".v100-year")
            .map(|n| text_of(&n))
            .unwrap_or_default();
        let year = YEAR
            .find(&format!("{year_text} {raw_title} {href}"))
            .map(|m| m.as_str().to_string());
        let is_series = force_series || SERIES_HINT.is_match(&format!("{href} {raw_title}"));

        out.push(MediaItem {
            title: main_title,
            original_title,
            url: href,
            poster,
            rating,
            year,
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

fn parse_episodes(html: &str, page_url: &str, raw_title: &str) -> Vec<EpisodeItem> {
    let d = doc(html);
    let Some(container) = doc_first(&d, "div.p-v12-ep-list") else {
        return Vec::new();
    };
    let mut season = 1u32;
    if let Some(c) = SEASON.captures(&format!("{raw_title} {page_url}")) {
        if let Some(v) = c
            .get(1)
            .or_else(|| c.get(2))
            .and_then(|m| m.as_str().parse().ok())
        {
            if v > 0 {
                season = v;
            }
        }
    }
    let base_root = format!(
        "{}/",
        TRAILING_SEG.replace(page_url.trim_end_matches('/'), "")
    );
    let mut seen = HashSet::new();
    seen.insert(base_root.to_lowercase());
    let mut eps = vec![EpisodeItem {
        title: format!("{season}. Sezon 1. Bölüm"),
        url: base_root,
        season,
        episode: 1,
    }];
    for a in container.select(&sel("a[href]")) {
        let href = net::absolute_url(&attr(&a, "href"), page_url);
        if href.is_empty() || !seen.insert(href.to_lowercase()) {
            continue;
        }
        let ep = TRAILING_NUM
            .captures(&href)
            .and_then(|c| c[1].parse().ok())
            .or_else(|| text_of(&a).trim().parse().ok())
            .unwrap_or(1u32);
        eps.push(EpisodeItem {
            title: format!("{season}. Sezon {ep}. Bölüm"),
            url: href,
            season,
            episode: ep,
        });
    }
    eps.sort_by_key(|e| (e.season, e.episode));
    eps
}

/// The site menu links to `/Kategori/dizi-izle/` on every page (relative);
/// only a series page's breadcrumb links to it with the full address.
fn in_series_category(lower_html: &str) -> bool {
    static CRUMB: Lazy<Regex> =
        Lazy::new(|| Regex::new(r#"href="https?://[^"/]+/kategori/dizi-izle/""#).unwrap());
    CRUMB.is_match(lower_html)
}

fn parse_details(html: &str, url: &str) -> MediaItem {
    let (h1, og_title, og_image, desc) = {
        let d = doc(html);
        (
            doc_first(&d, "h1").map(|h| text_of(&h)).unwrap_or_default(),
            doc_first(&d, "meta[property='og:title']")
                .map(|m| attr(&m, "content"))
                .unwrap_or_default(),
            doc_first(&d, "meta[property='og:image']")
                .map(|m| attr(&m, "content"))
                .unwrap_or_default(),
            doc_first(&d, "meta[name='description']")
                .map(|m| attr(&m, "content"))
                .unwrap_or_default(),
        )
    };
    let mut title = net::clean_title(if h1.trim().is_empty() { &og_title } else { &h1 });
    if title.is_empty() {
        title = "İçerik".into();
    }
    let lower = html.to_lowercase();
    let is_series = SERIES_HINT.is_match(&format!("{url} {h1}"))
        || in_series_category(&lower)
        || lower.contains("/tur/yerli-diziler/");
    let episodes = if is_series {
        parse_episodes(html, url, if h1.is_empty() { &title } else { &h1 })
    } else {
        Vec::new()
    };
    let description = net::decode_entities(WS.replace_all(&desc, " ").trim());
    MediaItem {
        url: url.into(),
        title,
        poster: net::absolute_url(&og_image, url),
        description: (!description.is_empty()).then_some(description),
        year: YEAR
            .find(&format!("{h1} {url}"))
            .map(|m| m.as_str().to_string()),
        provider_name: NAME.into(),
        media_type: if is_series {
            MediaType::Series
        } else {
            MediaType::Movie
        },
        episodes,
        ..Default::default()
    }
}

fn iframe_urls(html: &str, page_url: &str) -> Vec<String> {
    let d = doc(html);
    let mut out = Vec::new();
    for ifr in d.select(&sel("iframe")) {
        let mut raw = String::new();
        for a in ["data-litespeed-src", "data-src", "src"] {
            let v = attr(&ifr, a);
            if !v.is_empty() && !v.eq_ignore_ascii_case("about:blank") {
                raw = v;
                break;
            }
        }
        let abs = net::absolute_url(&raw, page_url);
        if abs.is_empty()
            || net::is_youtube_url(&abs)
            || abs.to_lowercase().contains("facebook.com")
        {
            continue;
        }
        out.push(abs);
    }
    out
}

fn part_urls(html: &str, url: &str) -> Vec<String> {
    let d = doc(html);
    let mut seen = HashSet::new();
    d.select(&sel("div.p-v12-ep-list a[href]"))
        .map(|a| net::absolute_url(&attr(&a, "href"), url))
        .filter(|h| !h.is_empty() && !h.eq_ignore_ascii_case(url) && seen.insert(h.to_lowercase()))
        .take(2)
        .collect()
}

#[async_trait::async_trait]
impl MediaProvider for FilmizleProvider {
    fn id(&self) -> &'static str {
        "filmizle"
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
        match net::get_html(
            &format!("{BASE_URL}/?s={}", enc(query)),
            Some(&base_slash()),
        )
        .await
        {
            Some(h) => parse_cards(&h, false),
            None => Vec::new(),
        }
    }

    async fn get_popular(&self) -> Vec<MediaItem> {
        let base = base_slash();
        let series_url = format!("{BASE_URL}/Kategori/dizi-izle/");
        let (home, series) = tokio::join!(
            net::get_html(&base, None),
            net::get_html(&series_url, Some(&base))
        );
        let mut seen = HashSet::new();
        let home_cards: Vec<MediaItem> = home
            .map(|h| parse_cards(&h, false))
            .unwrap_or_default()
            .into_iter()
            .filter(|i| seen.insert(i.url.to_lowercase()))
            .collect();
        let series_cards: Vec<MediaItem> = series
            .map(|h| parse_cards(&h, true))
            .unwrap_or_default()
            .into_iter()
            .filter(|i| seen.insert(i.url.to_lowercase()))
            .collect();

        let mut combined: Vec<MediaItem> = home_cards.iter().take(20).cloned().collect();
        combined.extend(series_cards.into_iter().take(8));
        if combined.len() < 28 {
            let need = 28 - combined.len();
            combined.extend(home_cards.into_iter().skip(20).take(need));
        }
        combined
    }

    async fn get_details(&self, url: &str) -> Option<MediaItem> {
        let html = net::get_html(url, Some(&base_slash())).await?;
        Some(parse_details(&html, url))
    }

    async fn extract_stream(&self, url: &str) -> Option<StreamResult> {
        let base = base_slash();
        let html = net::get_html(url, Some(&base)).await?;

        let mut candidates: Vec<(String, String)> = Vec::new();
        let mut seen = HashSet::new();
        let mut collect = |urls: Vec<String>, prefix: &str, out: &mut Vec<(String, String)>| {
            for u in urls {
                if !seen.insert(u.to_lowercase()) {
                    continue;
                }
                let idx = out.len() + 1;
                let label = if idx == 1 {
                    prefix.to_string()
                } else {
                    format!("{prefix} #{idx}")
                };
                out.push((u, label));
            }
        };
        collect(iframe_urls(&html, url), "Filmizle", &mut candidates);

        let is_series = SERIES_HINT.is_match(url) || in_series_category(&html.to_lowercase());
        if !is_series {
            let parts = part_urls(&html, url);
            let fetched = join_all(parts.iter().map(|p| net::get_html(p, Some(url)))).await;
            for (p, h) in parts.iter().zip(fetched) {
                if let Some(h) = h {
                    collect(iframe_urls(&h, p), "Alternatif Kaynak", &mut candidates);
                }
            }
        }
        if candidates.is_empty() {
            return None;
        }

        candidates.sort_by_key(|(u, _)| if KNOWN_EMBED.is_match(u) { 0 } else { 1 });
        let base_ref = base.as_str();
        let tasks = candidates
            .into_iter()
            .take(4)
            .map(|(embed, label)| async move {
                let r = net::resolve_embed(&embed, base_ref).await?;
                let mut v = variant_from(r, &label);
                if v.referer.trim().is_empty() {
                    v.referer = embed.clone();
                }
                if v.quality.trim().is_empty() {
                    v.quality = "1080p HLS".into();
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

    const HOME: &str = include_str!("../../tests/fixtures/filmizle/home.html");
    const SERIES_LIST: &str = include_str!("../../tests/fixtures/filmizle/series_list.html");
    const SERIES: &str = include_str!("../../tests/fixtures/filmizle/series.html");
    const MOVIE: &str = include_str!("../../tests/fixtures/filmizle/movie.html");
    const SERIES_URL: &str =
        "https://filmizle.ink/yuzuklerin-efendisi-guc-yuzukleri-the-rings-of-power-3-sezon-2026-s3.html/";
    const MOVIE_URL: &str = "https://filmizle.ink/f1-the-movie-2025-izle.html/";

    #[test]
    fn listings() {
        assert_cards(&parse_cards(HOME, false), 5);
        let series = parse_cards(SERIES_LIST, true);
        assert_cards(&series, 5);
        assert_eq!(count_of(&series, MediaType::Series), series.len());
    }

    #[test]
    fn series_page() {
        let item = parse_details(SERIES, SERIES_URL);
        assert_eq!(item.media_type, MediaType::Series);
        assert!(
            item.title.contains("Yüzüklerin Efendisi"),
            "title: {:?}",
            item.title
        );
        assert_episodes(&item.episodes);
        assert!(item.episodes.iter().all(|e| e.season == 3));
    }

    #[test]
    fn movie_page() {
        let item = parse_details(MOVIE, MOVIE_URL);
        assert!(item.title.contains("F1"), "title: {:?}", item.title);
        assert!(is_abs_url(&item.poster));
        assert!(
            !iframe_urls(MOVIE, MOVIE_URL).is_empty(),
            "no player iframe"
        );
    }

    /// Broken against the current site: `parse_details` calls a page a series
    /// when its HTML contains `/kategori/dizi-izle/`, and the site menu on
    /// every page links to `/Kategori/dizi-izle/`, so films come out as series.
    #[test]
    fn movie_page_is_a_film() {
        assert_eq!(parse_details(MOVIE, MOVIE_URL).media_type, MediaType::Movie);
    }
}
