use std::collections::HashSet;

use futures::future::join_all;
use once_cell::sync::Lazy;
use regex::Regex;
use scraper::{ElementRef, Html, Selector};

use crate::models::{MediaItem, MediaType, StreamResult, StreamVariant, SubtitleTrack};
use crate::net;
use crate::providers::trait_def::MediaProvider;

pub struct KultfilmlerProvider;

const BASE_URL: &str = "https://kultfilmler.net";

static SKIP_PATH_RE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(
        r"(?i)/(?:category|tag|page|wp-[a-z]+|author|tur|yil|liste|film-arsivi|oyuncular|yonetmenler|ulkeler|dizi-kategori|hakkimizda|feed|comments)\b",
    )
    .unwrap()
});
static FIREPLAYER_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?i)/video/[a-f0-9]{24,40}").unwrap());

static SEL_MCARD: Lazy<Selector> = Lazy::new(|| Selector::parse("a.mcard[href]").unwrap());
static SEL_H3: Lazy<Selector> = Lazy::new(|| Selector::parse("h3").unwrap());
static SEL_IMG: Lazy<Selector> = Lazy::new(|| Selector::parse("img").unwrap());
static SEL_H1: Lazy<Selector> = Lazy::new(|| Selector::parse("h1").unwrap());
static SEL_OG_IMG: Lazy<Selector> =
    Lazy::new(|| Selector::parse(r#"meta[property="og:image"]"#).unwrap());
static SEL_META_DESC: Lazy<Selector> =
    Lazy::new(|| Selector::parse(r#"meta[name="description"]"#).unwrap());
static SEL_IFRAME: Lazy<Selector> = Lazy::new(|| Selector::parse("iframe").unwrap());

impl KultfilmlerProvider {
    fn parse_cards(&self, html: &str) -> Vec<MediaItem> {
        let mut results = Vec::new();
        if html.trim().is_empty() {
            return results;
        }

        let doc = Html::parse_document(html);
        let mut seen = HashSet::new();

        for a in doc.select(&SEL_MCARD) {
            let href = net::absolute_url(a.value().attr("href").unwrap_or(""), BASE_URL);
            if href.is_empty()
                || SKIP_PATH_RE.is_match(&href)
                || !seen.insert(href.to_ascii_lowercase())
            {
                continue;
            }

            let h3_text = a
                .select(&SEL_H3)
                .next()
                .map(|n| n.text().collect::<String>())
                .unwrap_or_default();
            let img = a.select(&SEL_IMG).next();
            let raw_title = if !h3_text.trim().is_empty() {
                h3_text
            } else {
                img.and_then(|i| i.value().attr("alt"))
                    .unwrap_or("")
                    .to_string()
            };

            let title = net::clean_title(&raw_title);
            if title.is_empty() {
                continue;
            }

            let poster = img
                .map(|i| net::get_image_src(&i, BASE_URL))
                .unwrap_or_default();
            let year = net::extract_year(&raw_title);
            let media_type = if href.contains("/dizi/") {
                MediaType::Series
            } else {
                MediaType::Movie
            };

            results.push(MediaItem {
                title,
                original_title: None,
                url: href,
                poster,
                year,
                rating: None,
                description: None,
                media_type,
                provider_id: self.id().to_string(),
                provider_name: self.name().to_string(),
                episodes: Vec::new(),
                alternate_matches: Vec::new(),
                tmdb_id: None,
            });
        }

        results
    }

    fn guess_embed_label(ifr: &ElementRef<'_>, embed_url: &str, index: usize) -> String {
        let title_attr = ifr.value().attr("title").unwrap_or("");
        let parent_text = ifr
            .parent()
            .and_then(ElementRef::wrap)
            .map(|p| p.text().collect::<String>())
            .unwrap_or_default();
        let combined = format!("{title_attr} {parent_text}").to_lowercase();

        if combined.contains("dublaj") {
            "Türkçe Dublaj".to_string()
        } else if combined.contains("altyaz") {
            "Türkçe Altyazılı".to_string()
        } else if FIREPLAYER_RE.is_match(embed_url) {
            if index == 1 {
                "FirePlayer".to_string()
            } else {
                format!("FirePlayer {index}")
            }
        } else if index == 1 {
            "Varsayılan".to_string()
        } else {
            format!("Alternatif {index}")
        }
    }

    fn collect_embed_candidates(html: &str, page_url: &str) -> Vec<(String, String)> {
        let doc = Html::parse_document(html);
        let mut candidates = Vec::new();
        let mut seen = HashSet::new();
        let mut idx = 0usize;

        for ifr in doc.select(&SEL_IFRAME) {
            let raw_src = ifr
                .value()
                .attr("data-litespeed-src")
                .filter(|s| !s.trim().is_empty() && !s.eq_ignore_ascii_case("about:blank"))
                .or_else(|| {
                    ifr.value()
                        .attr("data-src")
                        .filter(|s| !s.trim().is_empty() && !s.eq_ignore_ascii_case("about:blank"))
                })
                .or_else(|| ifr.value().attr("src"))
                .unwrap_or("");

            let embed_url = net::absolute_url(raw_src, page_url);
            if embed_url.is_empty()
                || net::is_youtube_url(&embed_url)
                || !seen.insert(embed_url.to_ascii_lowercase())
            {
                continue;
            }

            idx += 1;
            let label = Self::guess_embed_label(&ifr, &embed_url, idx);
            candidates.push((embed_url, label));
        }

        candidates
    }
}

#[async_trait::async_trait]
impl MediaProvider for KultfilmlerProvider {
    fn id(&self) -> &'static str {
        "kultfilmler"
    }

    fn name(&self) -> &'static str {
        "KültFilmler"
    }

    fn priority(&self) -> u8 {
        1
    }

    fn supports_series(&self) -> bool {
        false
    }

    async fn search(&self, query: &str) -> Vec<MediaItem> {
        let q = query.trim();
        if q.is_empty() {
            return Vec::new();
        }
        let search_url = format!("{BASE_URL}/?s={}", urlencoding::encode(q));
        let Some(html) = net::get_html(&search_url, Some(BASE_URL)).await else {
            return Vec::new();
        };
        self.parse_cards(&html)
    }

    async fn get_popular(&self) -> Vec<MediaItem> {
        let Some(html) = net::get_html(&format!("{BASE_URL}/"), None).await else {
            return Vec::new();
        };
        self.parse_cards(&html)
    }

    async fn get_details(&self, url: &str) -> Option<MediaItem> {
        let html = net::get_html(url, Some(BASE_URL)).await?;
        let doc = Html::parse_document(&html);

        let raw_h1 = doc
            .select(&SEL_H1)
            .next()
            .map(|n| n.text().collect::<String>())
            .unwrap_or_default();
        let mut title = net::clean_title(&raw_h1);
        if title.is_empty() {
            title = "Film".to_string();
        }

        let poster = doc
            .select(&SEL_OG_IMG)
            .next()
            .and_then(|m| m.value().attr("content"))
            .map(|c| net::absolute_url(c, url))
            .unwrap_or_default();

        let desc = doc
            .select(&SEL_META_DESC)
            .next()
            .and_then(|m| m.value().attr("content"))
            .map(|c| net::decode_entities(c).trim().to_string())
            .filter(|s| !s.is_empty());

        let year = net::extract_year(&raw_h1).or_else(|| net::extract_year(url));

        Some(MediaItem {
            title,
            original_title: None,
            url: url.to_string(),
            poster,
            year,
            rating: None,
            description: desc,
            media_type: MediaType::Movie,
            provider_id: self.id().to_string(),
            provider_name: self.name().to_string(),
            episodes: Vec::new(),
            alternate_matches: Vec::new(),
            tmdb_id: None,
        })
    }

    async fn extract_stream(&self, url: &str) -> Option<StreamResult> {
        let html = net::get_html(url, Some(BASE_URL)).await?;
        let candidates = Self::collect_embed_candidates(&html, url);
        if candidates.is_empty() {
            return None;
        }

        let tasks = candidates
            .into_iter()
            .take(4)
            .map(|(embed_url, label)| async move {
                let resolved = net::resolve_embed(&embed_url, url).await?;
                if resolved.stream_url.is_empty() {
                    return None;
                }
                Some(StreamVariant {
                    label,
                    stream_url: resolved.stream_url,
                    referer: if resolved.referer.trim().is_empty() {
                        embed_url
                    } else {
                        resolved.referer
                    },
                    quality: if resolved.quality.trim().is_empty() {
                        "1080p HLS".to_string()
                    } else {
                        resolved.quality
                    },
                    is_hls: resolved.is_hls,
                    subtitles: resolved.subtitles,
                })
            });

        let resolved_list = join_all(tasks).await;
        let mut variants = Vec::new();
        let mut seen_urls = HashSet::new();

        for v in resolved_list.into_iter().flatten() {
            if !v.stream_url.is_empty() && seen_urls.insert(v.stream_url.to_ascii_lowercase()) {
                variants.push(v);
            }
        }

        if variants.is_empty() {
            return None;
        }

        let all_subs_raw: Vec<SubtitleTrack> = variants
            .iter()
            .flat_map(|v| v.subtitles.iter().cloned())
            .collect();
        let all_subs = net::normalize_subtitles(all_subs_raw);
        let primary = &variants[0];

        Some(StreamResult {
            stream_url: primary.stream_url.clone(),
            referer: primary.referer.clone(),
            quality: primary.quality.clone(),
            is_hls: primary.is_hls,
            subtitles: if !primary.subtitles.is_empty() {
                primary.subtitles.clone()
            } else {
                all_subs
            },
            sources: variants,
        })
    }
}

/// Parsers run on saved pages (`cargo run --example fixturegrab` refreshes them).
#[cfg(test)]
mod fixture_tests {
    use super::*;
    use crate::providers::common::fixture_support::*;

    const HOME: &str = include_str!("../../tests/fixtures/kultfilmler/home.html");
    const MOVIE: &str = include_str!("../../tests/fixtures/kultfilmler/movie.html");
    const MOVIE_URL: &str = "https://kultfilmler.net/underground-yeralti-izle/";

    #[test]
    fn home_cards() {
        let cards = KultfilmlerProvider.parse_cards(HOME);
        assert_cards(&cards, 5);
        assert!(
            cards.iter().any(|c| c.url == MOVIE_URL),
            "the saved film is not on the home page"
        );
    }

    #[test]
    fn movie_page() {
        let d = Html::parse_document(MOVIE);
        let h1 = d
            .select(&SEL_H1)
            .next()
            .map(|n| n.text().collect::<String>())
            .unwrap_or_default();
        assert!(net::clean_title(&h1).contains("Underground"), "h1: {h1:?}");
        let og = d
            .select(&SEL_OG_IMG)
            .next()
            .and_then(|m| m.value().attr("content"))
            .unwrap_or("");
        assert!(is_abs_url(og), "og:image: {og:?}");
        let embeds = KultfilmlerProvider::collect_embed_candidates(MOVIE, MOVIE_URL);
        assert!(!embeds.is_empty(), "no player iframe");
        assert!(embeds.iter().all(|(u, l)| is_abs_url(u) && !l.is_empty()));
    }
}
