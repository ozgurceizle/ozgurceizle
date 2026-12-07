use std::collections::HashSet;
use std::time::Duration;

use futures::future::join_all;
use once_cell::sync::Lazy;
use regex::Regex;
use scraper::{ElementRef, Html, Selector};
use serde_json::Value;

use crate::models::{MediaItem, MediaType, StreamResult, StreamVariant};
use crate::net;
use crate::providers::common;
use crate::providers::trait_def::MediaProvider;
use crate::sites;

pub struct FilmmakinesiProvider;

pub const BASE_URL: &str = "https://filmmakinesi.to";
pub const CF_HOST: &str = "filmmakinesi.to";

static SKIP_PATH_RE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(
        r"(?i)/(?:kategori|category|tur|yil|ulke|oyuncu|yonetmen|etiket|tag|page|arama|search|iletisim|hakkimizda|gizlilik|dmca|feed|wp-|giris|kayit|liste|imdb|fragmanlar)\b",
    )
    .unwrap()
});
static WS_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"\s+").unwrap());
static TRAILING_IZLE_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?i)\s+(?:HD\s+|Film\s+)?[iİıI]zle\s*$").unwrap());

fn clean_site_title(raw: &str) -> String {
    let cleaned = net::clean_title(raw);
    TRAILING_IZLE_RE.replace(&cleaned, "").trim().to_string()
}

type EmbedList = Vec<(String, String)>;

static POST_ID_RE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(
        r#"(?i)(?:data-post_id\s*=\s*["'](\d+)["']|\bvar\s+POST(?:_ID)?\s*=\s*['"]?(\d+)['"]?|name\s*=\s*["']post_id["'][^>]*value\s*=\s*["'](\d+)["'])"#,
    )
    .unwrap()
});
static SEL_CARD: Lazy<Selector> = Lazy::new(|| {
    Selector::parse(
        "article.item, div.item-relative, section.film-list article, div.film-k, article",
    )
    .unwrap()
});
static SEL_LINK: Lazy<Selector> = Lazy::new(|| Selector::parse("a[href]").unwrap());
static SEL_CARD_TITLE: Lazy<Selector> =
    Lazy::new(|| Selector::parse("h6, h3, h2, .title, .film-title, .item-title").unwrap());
static SEL_CARD_YEAR: Lazy<Selector> =
    Lazy::new(|| Selector::parse(".year, .tarih, .film-yil, .item-year").unwrap());
static SEL_IMDB: Lazy<Selector> =
    Lazy::new(|| Selector::parse(".imdb, .puan, .imdb-rating, .rating").unwrap());
static SEL_IMG: Lazy<Selector> = Lazy::new(|| Selector::parse("img").unwrap());
static SEL_H1: Lazy<Selector> = Lazy::new(|| Selector::parse("h1, .film-title").unwrap());
static SEL_DETAIL_POSTER: Lazy<Selector> = Lazy::new(|| {
    Selector::parse(".film-poster img, .poster img, .film-afis img, article img").unwrap()
});
static SEL_DETAIL_DESC: Lazy<Selector> = Lazy::new(|| {
    Selector::parse(".film-ozet, .film-konu, .synopsis, div.description p, .film-detail p").unwrap()
});
static SEL_OG_IMG: Lazy<Selector> =
    Lazy::new(|| Selector::parse(r#"meta[property="og:image"]"#).unwrap());
static SEL_META_DESC: Lazy<Selector> =
    Lazy::new(|| Selector::parse(r#"meta[name="description"]"#).unwrap());
static SEL_DETAIL_YEAR: Lazy<Selector> =
    Lazy::new(|| Selector::parse(r#".film-yil, a[href*="/yil/"], .tarih"#).unwrap());
static SEL_IFRAME: Lazy<Selector> = Lazy::new(|| Selector::parse("iframe").unwrap());
static SEL_DATA_IFRAME: Lazy<Selector> = Lazy::new(|| {
    Selector::parse("[data-video_url], [data-iframe], [data-video-src], button[data-src]").unwrap()
});
static SEL_PART_LINK: Lazy<Selector> = Lazy::new(|| {
    Selector::parse(
        r#".video-parts a[href], .parts a[href], .part-list a[href], a[href*="?part="], a[href*="/dublaj"], a[href*="/altyazi"]"#,
    )
    .unwrap()
});

fn guess_label(raw: &str, idx: usize) -> String {
    let lower = raw.to_ascii_lowercase();
    if lower.contains("dual") {
        "Dual (TR+EN)".to_string()
    } else if lower.contains("dublaj") {
        "Türkçe Dublaj".to_string()
    } else if lower.contains("altyaz") {
        "Türkçe Altyazılı".to_string()
    } else if lower.contains("closeload") {
        if idx == 0 {
            "CloseLoad".to_string()
        } else {
            format!("CloseLoad #{}", idx + 1)
        }
    } else {
        let cleaned = WS_RE.replace_all(raw.trim(), " ").trim().to_string();
        if !cleaned.is_empty() && cleaned.len() <= 32 {
            cleaned
        } else if idx == 0 {
            "FilmMakinesi".to_string()
        } else {
            format!("Alternatif #{}", idx + 1)
        }
    }
}

fn element_hint(el: &ElementRef<'_>) -> String {
    let mut parts = Vec::new();
    for attr_name in ["title", "data-label", "data-lang", "aria-label"] {
        let v = common::attr(el, attr_name);
        if !v.is_empty() {
            parts.push(v);
        }
    }
    let text = common::text_of(el);
    if !text.is_empty() {
        parts.push(text);
    }
    parts.join(" ")
}

impl FilmmakinesiProvider {
    pub fn parse_cards(&self, html: &str) -> Vec<MediaItem> {
        let mut results = Vec::new();
        if html.trim().is_empty() {
            return results;
        }

        let doc = Html::parse_document(html);
        let mut seen = HashSet::new();

        for card in doc.select(&SEL_CARD) {
            let Some(a) = card.select(&SEL_LINK).next() else {
                continue;
            };
            let href = net::absolute_url(a.value().attr("href").unwrap_or(""), BASE_URL);
            if href.is_empty()
                || href.trim_end_matches('/') == BASE_URL
                || SKIP_PATH_RE.is_match(&href)
                || !seen.insert(href.to_ascii_lowercase())
            {
                continue;
            }

            let img = card.select(&SEL_IMG).next();
            let poster = img
                .as_ref()
                .map(|i| net::get_image_src(i, BASE_URL))
                .unwrap_or_default();

            let raw_title = card
                .select(&SEL_CARD_TITLE)
                .next()
                .map(|e| common::text_of(&e))
                .filter(|s| !s.is_empty())
                .or_else(|| {
                    a.value()
                        .attr("data-title")
                        .map(|s| s.trim().to_string())
                        .filter(|s| !s.is_empty())
                })
                .or_else(|| {
                    a.value()
                        .attr("title")
                        .map(|s| s.trim().to_string())
                        .filter(|s| !s.is_empty())
                })
                .or_else(|| {
                    img.as_ref()
                        .and_then(|i| i.value().attr("alt"))
                        .map(|s| s.trim().to_string())
                        .filter(|s| !s.is_empty())
                })
                .unwrap_or_default();

            let title = clean_site_title(&raw_title);
            if title.is_empty() {
                continue;
            }

            let year = card
                .select(&SEL_CARD_YEAR)
                .next()
                .and_then(|e| net::extract_year(&common::text_of(&e)))
                .or_else(|| net::extract_year(&raw_title))
                .or_else(|| net::extract_year(&href));
            let rating = card
                .select(&SEL_IMDB)
                .next()
                .map(|e| common::text_of(&e))
                .filter(|s| s.chars().any(|c| c.is_ascii_digit()))
                .or_else(|| {
                    a.value()
                        .attr("data-score")
                        .map(|s| s.trim().to_string())
                        .filter(|s| s.chars().any(|c| c.is_ascii_digit()))
                });

            results.push(MediaItem {
                title,
                original_title: None,
                url: href,
                poster,
                year,
                rating,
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

    pub fn parse_details(&self, html: &str, url: &str) -> MediaItem {
        let doc = Html::parse_document(html);

        let raw_h1 = doc
            .select(&SEL_H1)
            .next()
            .map(|n| common::text_of(&n))
            .unwrap_or_default();
        let mut title = clean_site_title(&raw_h1);
        if title.is_empty() {
            title = "Film".to_string();
        }

        let poster = doc
            .select(&SEL_DETAIL_POSTER)
            .next()
            .map(|img| net::get_image_src(&img, url))
            .filter(|s| !s.is_empty())
            .or_else(|| {
                doc.select(&SEL_OG_IMG)
                    .next()
                    .and_then(|m| m.value().attr("content"))
                    .map(|c| net::absolute_url(c, url))
                    .filter(|s| !s.is_empty())
            })
            .unwrap_or_default();

        let description = doc
            .select(&SEL_DETAIL_DESC)
            .next()
            .map(|n| {
                net::decode_entities(&common::text_of(&n))
                    .trim()
                    .to_string()
            })
            .filter(|s| !s.is_empty())
            .or_else(|| {
                doc.select(&SEL_META_DESC)
                    .next()
                    .and_then(|m| m.value().attr("content"))
                    .map(|c| {
                        net::decode_entities(WS_RE.replace_all(c, " ").trim())
                            .trim()
                            .to_string()
                    })
                    .filter(|s| !s.is_empty())
            });

        let year = doc
            .select(&SEL_DETAIL_YEAR)
            .next()
            .and_then(|e| net::extract_year(&common::text_of(&e)))
            .or_else(|| net::extract_year(&raw_h1))
            .or_else(|| net::extract_year(url));

        let rating = doc
            .select(&SEL_IMDB)
            .next()
            .map(|e| common::text_of(&e))
            .filter(|s| s.chars().any(|c| c.is_ascii_digit()));

        MediaItem {
            title,
            original_title: None,
            url: url.to_string(),
            poster,
            year,
            rating,
            description,
            media_type: MediaType::Movie,
            provider_id: self.id().to_string(),
            provider_name: self.name().to_string(),
            episodes: Vec::new(),
            alternate_matches: Vec::new(),
            tmdb_id: None,
        }
    }

    pub fn extract_post_id(html: &str) -> Option<String> {
        let caps = POST_ID_RE.captures(html)?;
        caps.get(1)
            .or_else(|| caps.get(2))
            .or_else(|| caps.get(3))
            .map(|m| m.as_str().to_string())
    }

    /// Parses the JSON response from `POST /ajax/uyekontrol/` and collects embed URLs.
    pub fn parse_uyekontrol_embeds(body: &str, page_url: &str) -> EmbedList {
        let mut embeds: EmbedList = Vec::new();
        let mut seen: HashSet<String> = HashSet::new();
        let Ok(Value::Object(map)) = serde_json::from_str::<Value>(body.trim()) else {
            return embeds;
        };

        let priority_keys = [
            "oynatici_sekmeler",
            "oynatici_link",
            "ti_video_tabs",
            "ti_video_link",
            "xpart_video_tabs",
            "xpart_video_link",
        ];

        let mut fragments: Vec<String> = Vec::new();
        for key in priority_keys {
            if let Some(s) = map.get(key).and_then(|v| v.as_str()) {
                if !s.trim().is_empty() {
                    fragments.push(s.replace("\\/", "/"));
                }
            }
        }
        for (k, v) in &map {
            if priority_keys.contains(&k.as_str()) {
                continue;
            }
            if let Some(s) = v.as_str() {
                if s.contains("data-video_url") || s.contains("<iframe") {
                    fragments.push(s.replace("\\/", "/"));
                }
            }
        }

        for frag in fragments {
            let (found, _) = Self::collect_embeds_and_parts(&frag, page_url);
            for (u, label) in found {
                if seen.insert(u.to_ascii_lowercase()) {
                    embeds.push((u, label));
                }
            }
        }

        embeds
    }

    /// Collects direct embed URLs (`<iframe>`, `[data-video_url]`, `[data-iframe]`, `[data-video-src]`)
    /// and same-site alternate part page URLs (`(part_url, label)`).
    pub fn collect_embeds_and_parts(html: &str, page_url: &str) -> (EmbedList, EmbedList) {
        let doc = Html::parse_document(html);
        let mut embeds: EmbedList = Vec::new();
        let mut seen_embeds: HashSet<String> = HashSet::new();
        let mut parts: EmbedList = Vec::new();
        let mut seen_parts: HashSet<String> = HashSet::new();
        seen_parts.insert(page_url.trim_end_matches('/').to_ascii_lowercase());

        for ifr in doc.select(&SEL_IFRAME) {
            let raw = common::iframe_src(&ifr);
            if raw.is_empty() {
                continue;
            }
            let hint = format!("{} {raw}", element_hint(&ifr));
            let label = guess_label(&hint, embeds.len());
            common::push_embed(&mut embeds, &mut seen_embeds, &raw, page_url, label);
        }

        for el in doc.select(&SEL_DATA_IFRAME) {
            let raw = [
                "data-video_url",
                "data-iframe",
                "data-video-src",
                "data-src",
            ]
            .iter()
            .map(|a| common::attr(&el, a))
            .find(|v| !v.is_empty() && !v.eq_ignore_ascii_case("about:blank"))
            .unwrap_or_default();
            if raw.is_empty() {
                continue;
            }
            let hint = format!("{} {raw}", element_hint(&el));
            let label = guess_label(&hint, embeds.len());
            common::push_embed(&mut embeds, &mut seen_embeds, &raw, page_url, label);
        }

        for a in doc.select(&SEL_PART_LINK) {
            let abs = net::absolute_url(a.value().attr("href").unwrap_or(""), page_url);
            if abs.is_empty() || !sites::same_site(&abs, BASE_URL) {
                continue;
            }
            let norm = abs.trim_end_matches('/').to_ascii_lowercase();
            if !seen_parts.insert(norm) {
                continue;
            }
            let label = guess_label(&element_hint(&a), parts.len() + embeds.len());
            parts.push((abs, label));
        }

        (embeds, parts)
    }
}

#[async_trait::async_trait]
impl MediaProvider for FilmmakinesiProvider {
    fn id(&self) -> &'static str {
        "filmmakinesi"
    }

    fn name(&self) -> &'static str {
        "FilmMakinesi"
    }

    fn priority(&self) -> u8 {
        2
    }

    fn supports_series(&self) -> bool {
        false
    }

    async fn search(&self, query: &str) -> Vec<MediaItem> {
        let q = query.trim();
        if q.is_empty() {
            return Vec::new();
        }

        let primary_url = format!("{BASE_URL}/arama/?s={}", common::enc(q));
        if let Some(html) = net::get_html(&primary_url, Some(BASE_URL)).await {
            let items = self.parse_cards(&html);
            if !items.is_empty() {
                return items;
            }
        }

        let fallback_url = format!("{BASE_URL}/?s={}", common::enc(q));
        let Some(html) = net::get_html(&fallback_url, Some(BASE_URL)).await else {
            return Vec::new();
        };
        self.parse_cards(&html)
    }

    async fn get_popular(&self) -> Vec<MediaItem> {
        let Some(html) = net::get_html(BASE_URL, None).await else {
            return Vec::new();
        };
        self.parse_cards(&html)
    }

    async fn get_details(&self, url: &str) -> Option<MediaItem> {
        let html = net::get_html(url, Some(BASE_URL)).await?;
        Some(self.parse_details(&html, url))
    }

    async fn extract_stream(&self, url: &str) -> Option<StreamResult> {
        let html = net::get_html(url, Some(BASE_URL)).await?;
        let (mut candidates, part_links) = Self::collect_embeds_and_parts(&html, url);
        let mut seen_embeds: HashSet<String> = candidates
            .iter()
            .map(|(u, _)| u.to_ascii_lowercase())
            .collect();

        // FilmMakinesi loads real player embeds dynamically via POST /ajax/uyekontrol/
        if let Some(post_id) = Self::extract_post_id(&html) {
            let ajax_url = format!("{BASE_URL}/ajax/uyekontrol/");
            let form = [
                ("post_id", post_id.as_str()),
                ("bolum_id", "0"),
                ("watchingtimetotal", "0"),
                ("bs", "0"),
            ];
            let headers = [
                ("X-Fm-Onarim", "onalma"),
                ("X-Requested-With", "XMLHttpRequest"),
            ];
            if let Some(body) =
                net::post_form_with_headers(&ajax_url, &form, &headers, Some(url)).await
            {
                for (embed_url, label) in Self::parse_uyekontrol_embeds(&body, url) {
                    if seen_embeds.insert(embed_url.to_ascii_lowercase()) {
                        candidates.push((embed_url, label));
                    }
                }
            }
        }

        if !part_links.is_empty() {
            let part_tasks = part_links
                .into_iter()
                .take(3)
                .map(|(part_url, part_label)| {
                    let ref_url = url.to_string();
                    async move {
                        let part_html = net::get_html(&part_url, Some(&ref_url)).await?;
                        let (part_embeds, _) =
                            Self::collect_embeds_and_parts(&part_html, &part_url);
                        Some((part_embeds, part_label))
                    }
                });

            for (part_embeds, part_label) in join_all(part_tasks).await.into_iter().flatten() {
                for (embed_url, _) in part_embeds {
                    if seen_embeds.insert(embed_url.to_ascii_lowercase()) {
                        candidates.push((embed_url, part_label.clone()));
                    }
                }
            }
        }

        if candidates.is_empty() {
            return None;
        }

        let tasks = candidates.into_iter().take(6).map(|(embed_url, label)| {
            let ref_url = url.to_string();
            async move {
                let resolved = tokio::time::timeout(
                    Duration::from_secs(12),
                    net::resolve_embed(&embed_url, &ref_url),
                )
                .await
                .ok()??;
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
            }
        });

        let variants: Vec<StreamVariant> = join_all(tasks).await.into_iter().flatten().collect();
        common::build_result(variants)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_movie_cards_and_skips_navigation() {
        let html = r#"
        <section class="film-list">
            <article class="item">
                <a href="/film/the-matrix-izle/" title="The Matrix İzle">
                    <img data-src="https://filmmakinesi.to/wp-content/uploads/matrix.jpg" alt="The Matrix">
                </a>
                <h6>The Matrix</h6>
                <span class="year">1999</span>
                <span class="imdb">8.7</span>
            </article>
            <article class="item">
                <a href="/kategori/bilim-kurgu/">
                    <img src="/cat.jpg" alt="Bilim Kurgu">
                </a>
            </article>
        </section>"#;

        let cards = FilmmakinesiProvider.parse_cards(html);
        assert_eq!(cards.len(), 1, "{cards:?}");
        assert_eq!(cards[0].title, "The Matrix");
        assert_eq!(
            cards[0].url,
            "https://filmmakinesi.to/film/the-matrix-izle/"
        );
        assert_eq!(cards[0].year.as_deref(), Some("1999"));
        assert_eq!(cards[0].rating.as_deref(), Some("8.7"));
        assert_eq!(
            cards[0].poster,
            "https://filmmakinesi.to/wp-content/uploads/matrix.jpg"
        );
    }

    #[test]
    fn parses_details_page() {
        let html = r#"
        <html>
        <head>
            <meta property="og:image" content="https://filmmakinesi.to/img/inception.jpg">
        </head>
        <body>
            <h1>Inception Türkçe Dublaj İzle</h1>
            <div class="film-ozet">Rüyaların içine sızan bir hırsızın hikayesi.</div>
            <a href="/yil/2010/">2010</a>
            <span class="imdb">8.8</span>
        </body>
        </html>"#;

        let details = FilmmakinesiProvider
            .parse_details(html, "https://filmmakinesi.to/film/inception-izle/");
        assert_eq!(details.title, "Inception");
        assert_eq!(details.year.as_deref(), Some("2010"));
        assert_eq!(details.rating.as_deref(), Some("8.8"));
        assert_eq!(
            details.description.as_deref(),
            Some("Rüyaların içine sızan bir hırsızın hikayesi.")
        );
        assert_eq!(details.poster, "https://filmmakinesi.to/img/inception.jpg");
    }

    #[test]
    fn collects_closeload_iframe_and_alternate_parts() {
        let html = r#"
        <div class="video-parts">
            <a href="https://filmmakinesi.to/film/inception-izle/">Türkçe Dublaj</a>
            <a href="https://filmmakinesi.to/film/inception-izle/?part=2">Türkçe Altyazılı</a>
        </div>
        <button data-iframe="https://closeload.top/embed/alt456">Dual</button>
        <iframe data-src="https://closeload.top/embed/abc123"></iframe>"#;

        let (embeds, parts) = FilmmakinesiProvider::collect_embeds_and_parts(
            html,
            "https://filmmakinesi.to/film/inception-izle/",
        );
        assert_eq!(embeds.len(), 2, "{embeds:?}");
        assert_eq!(embeds[0].0, "https://closeload.top/embed/abc123");
        assert_eq!(embeds[0].1, "CloseLoad");
        assert_eq!(embeds[1].0, "https://closeload.top/embed/alt456");
        assert_eq!(embeds[1].1, "Dual (TR+EN)");

        assert_eq!(parts.len(), 1, "{parts:?}");
        assert_eq!(
            parts[0].0,
            "https://filmmakinesi.to/film/inception-izle/?part=2"
        );
        assert_eq!(parts[0].1, "Türkçe Altyazılı");
    }

    #[test]
    fn parses_data_title_cards_and_uyekontrol_ajax() {
        let search_html = r#"
        <div class="item-relative">
            <a class="item" href="/film/matrix-resurrections-izle-2021-fm8/" data-title="Matrix Resurrections" data-score="5.6">
                <img data-src="https://filmmakinesi.to/poster/m4.jpg" alt="">
            </a>
        </div>"#;
        let cards = FilmmakinesiProvider.parse_cards(search_html);
        assert_eq!(cards.len(), 1);
        assert_eq!(cards[0].title, "Matrix Resurrections");
        assert_eq!(cards[0].rating.as_deref(), Some("5.6"));
        assert_eq!(cards[0].year.as_deref(), Some("2021"));

        let page_html = r#"<div data-post_id="12787"><iframe data-src=""></iframe></div>"#;
        assert_eq!(
            FilmmakinesiProvider::extract_post_id(page_html).as_deref(),
            Some("12787")
        );

        let ajax_json = r#"{
            "oynatici_link": "<iframe data-src=\"https:\/\/closeload.filmmakinesi.to\/embed\/abc123\"><\/iframe>",
            "oynatici_sekmeler": "<a class=\"btn\" data-video_url=\"https:\/\/rapid.filmmakinesi.to\/embed\/xyz789\">DUAL Close<\/a>"
        }"#;
        let embeds = FilmmakinesiProvider::parse_uyekontrol_embeds(
            ajax_json,
            "https://filmmakinesi.to/film/matrix-resurrections-izle-2021-fm8/",
        );
        assert_eq!(embeds.len(), 2, "{embeds:?}");
        assert_eq!(embeds[0].0, "https://rapid.filmmakinesi.to/embed/xyz789");
        assert_eq!(embeds[0].1, "Dual (TR+EN)");
        assert_eq!(
            embeds[1].0,
            "https://closeload.filmmakinesi.to/embed/abc123"
        );
    }
}
