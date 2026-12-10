use std::collections::HashSet;
use std::time::Duration;

use futures::future::join_all;
use once_cell::sync::Lazy;
use regex::Regex;
use scraper::{Html, Selector};

use crate::models::{MediaItem, MediaType, StreamResult, StreamVariant, SubtitleTrack};
use crate::net;
use crate::providers::trait_def::MediaProvider;

pub struct JetfilmProvider;

const BASE_URL: &str = "https://jetfilmizle.eu";

static SEL_FILM_LINK: Lazy<Selector> =
    Lazy::new(|| Selector::parse(r#"a[href*="/film/"]"#).unwrap());
static SEL_IMG: Lazy<Selector> = Lazy::new(|| Selector::parse("img").unwrap());
static SEL_TITLE_NODE: Lazy<Selector> =
    Lazy::new(|| Selector::parse(".film-title, h3, h2").unwrap());
static SEL_H1: Lazy<Selector> = Lazy::new(|| Selector::parse("h1").unwrap());
static SEL_OG_IMG: Lazy<Selector> =
    Lazy::new(|| Selector::parse(r#"meta[property="og:image"]"#).unwrap());
static SEL_META_DESC: Lazy<Selector> =
    Lazy::new(|| Selector::parse(r#"meta[name="description"]"#).unwrap());
static SEL_FILM_ID: Lazy<Selector> =
    Lazy::new(|| Selector::parse(r#"input[name="film_id"]"#).unwrap());
static SEL_IFRAME: Lazy<Selector> =
    Lazy::new(|| Selector::parse("iframe[src], iframe[data-src]").unwrap());

static IFRAME_SRC_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r#"(?i)<iframe[^>]+src=['"]([^'"]+)['"]"#).unwrap());

fn jetplayer_api_url() -> String {
    format!("{BASE_URL}/jetplayer")
}

impl JetfilmProvider {
    fn parse_cards(&self, html: &str) -> Vec<MediaItem> {
        let mut results = Vec::new();
        if html.trim().is_empty() {
            return results;
        }

        let doc = Html::parse_document(html);
        let mut seen = HashSet::new();

        for a in doc.select(&SEL_FILM_LINK) {
            let href = net::absolute_url(a.value().attr("href").unwrap_or(""), BASE_URL);
            if href.is_empty() || seen.contains(&href.to_ascii_lowercase()) {
                continue;
            }
            // The "Yakında / Vizyonda" carousel lists films that only have a
            // trailer on JetFilm; they never play, so they are not offered.
            let is_upcoming = a
                .ancestors()
                .filter_map(scraper::ElementRef::wrap)
                .any(|el| {
                    el.value()
                        .attr("class")
                        .is_some_and(|c| c.contains("upcoming-film") || c.contains("up-card"))
                });
            if is_upcoming {
                continue;
            }
            seen.insert(href.to_ascii_lowercase());

            let Some(img) = a.select(&SEL_IMG).next() else {
                continue;
            };
            let title_node_text = a
                .select(&SEL_TITLE_NODE)
                .next()
                .map(|n| n.text().collect::<String>())
                .unwrap_or_default();
            let raw_title = if !title_node_text.trim().is_empty() {
                title_node_text
            } else {
                img.value()
                    .attr("alt")
                    .or_else(|| a.value().attr("title"))
                    .unwrap_or("")
                    .to_string()
            };

            let title = net::clean_title(&raw_title);
            let poster = net::get_image_src(&img, BASE_URL);
            if title.is_empty() || poster.is_empty() {
                continue;
            }

            let year = net::extract_year(&raw_title);
            results.push(MediaItem {
                title,
                original_title: None,
                url: href,
                poster,
                year,
                rating: None,
                description: None,
                media_type: MediaType::Movie,
                provider_id: self.id().to_string(),
                provider_name: self.name().to_string(),
                episodes: Vec::new(),
                alternate_matches: Vec::new(),
                tmdb_id: None,
            });
        }

        results
    }

    async fn resolve_embed_variant(
        embed_url: &str,
        label: String,
        referer: &str,
    ) -> Option<StreamVariant> {
        let stream = net::resolve_embed(embed_url, referer).await?;
        if stream.stream_url.is_empty() {
            return None;
        }

        let final_label = if embed_url.to_ascii_lowercase().contains("videopark.top")
            && !label.contains("VideoPark")
        {
            format!("{label} (VideoPark)")
        } else {
            label
        };

        Some(StreamVariant {
            label: final_label,
            stream_url: stream.stream_url,
            referer: if stream.referer.trim().is_empty() {
                embed_url.to_string()
            } else {
                stream.referer
            },
            quality: if stream.quality.trim().is_empty() {
                "1080p HLS".to_string()
            } else {
                stream.quality
            },
            is_hls: stream.is_hls,
            subtitles: stream.subtitles,
        })
    }

    async fn resolve_jetplayer_type(
        film_id: &str,
        player_type: &str,
        base_label: &str,
        page_url: &str,
    ) -> Vec<StreamVariant> {
        let mut found = Vec::new();
        let mut seen_embeds = HashSet::new();
        let api_url = jetplayer_api_url();

        // Sayfa dil başına 6 kaynağa kadar düğme gösterir.
        for idx in 0..6 {
            let idx_str = idx.to_string();
            let form = [
                ("film_id", film_id),
                ("source_index", idx_str.as_str()),
                ("player_type", player_type),
            ];

            let Ok(Some(res_text)) = tokio::time::timeout(
                Duration::from_secs(6),
                net::post_form(&api_url, &form, Some(page_url)),
            )
            .await
            else {
                break;
            };

            if res_text.trim().is_empty() {
                break;
            }

            let Some(caps) = IFRAME_SRC_RE.captures(&res_text) else {
                continue;
            };
            let embed_url = net::absolute_url(&caps[1], BASE_URL);
            if embed_url.is_empty()
                || net::is_youtube_url(&embed_url)
                || !seen_embeds.insert(embed_url.to_ascii_lowercase())
            {
                continue;
            }

            let label = if found.is_empty() {
                base_label.to_string()
            } else {
                format!("{base_label} #{}", found.len() + 1)
            };

            if let Ok(Some(variant)) = tokio::time::timeout(
                Duration::from_secs(7),
                Self::resolve_embed_variant(&embed_url, label, BASE_URL),
            )
            .await
            {
                found.push(variant);
                if found.len() >= 2 {
                    break;
                }
            }
        }

        found
    }
}

#[async_trait::async_trait]
impl MediaProvider for JetfilmProvider {
    fn id(&self) -> &'static str {
        "jetfilm"
    }

    fn name(&self) -> &'static str {
        "JetFilm"
    }

    fn priority(&self) -> u8 {
        3
    }

    fn supports_series(&self) -> bool {
        false
    }

    async fn search(&self, query: &str) -> Vec<MediaItem> {
        let q = query.trim();
        if q.is_empty() {
            return Vec::new();
        }
        let encoded = urlencoding::encode(q);

        if let Some(html) =
            net::get_html(&format!("{BASE_URL}/arama?q={encoded}"), Some(BASE_URL)).await
        {
            let items = self.parse_cards(&html);
            if !items.is_empty() {
                return items;
            }
        }

        if let Some(html) = net::get_html(&format!("{BASE_URL}/?s={encoded}"), Some(BASE_URL)).await
        {
            return self.parse_cards(&html);
        }

        Vec::new()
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

        let description = doc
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
            description,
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

        let (film_id, fallback_iframes) = {
            let doc = Html::parse_document(&html);
            let film_id = doc
                .select(&SEL_FILM_ID)
                .next()
                .and_then(|el| el.value().attr("value"))
                .unwrap_or("")
                .trim()
                .to_string();

            let mut iframes = Vec::new();
            let mut seen = HashSet::new();
            for ifr in doc.select(&SEL_IFRAME) {
                let raw_src = ifr
                    .value()
                    .attr("data-src")
                    .filter(|s| !s.trim().is_empty())
                    .or_else(|| ifr.value().attr("src"))
                    .unwrap_or("");
                let embed_url = net::absolute_url(raw_src, url);
                if embed_url.is_empty()
                    || net::is_youtube_url(&embed_url)
                    || !seen.insert(embed_url.to_ascii_lowercase())
                {
                    continue;
                }
                iframes.push(embed_url);
            }
            (film_id, iframes)
        };

        let mut variants = Vec::new();
        let mut seen_urls = HashSet::new();

        if !film_id.is_empty() {
            let player_types = [
                ("dublaj", "Türkçe Dublaj"),
                ("altyazili", "Türkçe Altyazılı"),
                ("genel", "Alternatif"),
            ];
            let tasks = player_types
                .iter()
                .map(|&(key, label)| Self::resolve_jetplayer_type(&film_id, key, label, url));

            for list in join_all(tasks).await {
                for v in list {
                    if !v.stream_url.is_empty()
                        && seen_urls.insert(v.stream_url.to_ascii_lowercase())
                    {
                        variants.push(v);
                    }
                }
            }
        }

        // Fallback to static iframes if jetplayer found nothing
        if variants.is_empty() && !fallback_iframes.is_empty() {
            let tasks = fallback_iframes
                .into_iter()
                .take(4)
                .enumerate()
                .map(|(i, embed_url)| {
                    let label = if i == 0 {
                        "Varsayılan".to_string()
                    } else {
                        format!("Alternatif {}", i + 1)
                    };
                    async move { Self::resolve_embed_variant(&embed_url, label, url).await }
                });

            for v in join_all(tasks).await.into_iter().flatten() {
                if !v.stream_url.is_empty() && seen_urls.insert(v.stream_url.to_ascii_lowercase()) {
                    variants.push(v);
                }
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

    const HOME: &str = include_str!("../../tests/fixtures/jetfilm/home.html");
    const MOVIE: &str = include_str!("../../tests/fixtures/jetfilm/movie.html");

    #[test]
    fn home_cards() {
        let cards = JetfilmProvider.parse_cards(HOME);
        assert_cards(&cards, 5);
        assert!(cards.iter().all(|c| !c.poster.is_empty()));
        assert!(cards
            .iter()
            .any(|c| c.url == "https://jetfilmizle.app/film/ali-g-who-iz-i"));
    }

    /// `get_details` reads the h1 and `extract_stream` the hidden `film_id`.
    #[test]
    fn movie_page() {
        let d = Html::parse_document(MOVIE);
        let h1 = d
            .select(&SEL_H1)
            .next()
            .map(|n| n.text().collect::<String>())
            .unwrap_or_default();
        assert!(net::clean_title(&h1).contains("Ali G"), "h1: {h1:?}");
        let film_id = d
            .select(&SEL_FILM_ID)
            .next()
            .and_then(|e| e.value().attr("value"))
            .unwrap_or("");
        assert!(!film_id.trim().is_empty(), "no film_id input");
    }

    #[test]
    fn jetplayer_uses_current_domain() {
        assert_eq!(jetplayer_api_url(), "https://jetfilmizle.eu/jetplayer");
    }

    /// Canlı: JetPlayer'ın PlayerX oynatıcısı (JW Player öğesi) açılıyor.
    #[tokio::test]
    #[ignore]
    async fn live_movie_plays() {
        let res = JetfilmProvider
            .extract_stream("https://jetfilmizle.eu/film/ali-g-who-iz-i")
            .await
            .expect("akış yok");
        assert!(!res.sources.is_empty());
        println!("{:#?}", res.sources);
    }
}
