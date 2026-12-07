use std::collections::HashSet;
use std::time::Duration;

use futures::future::join_all;
use once_cell::sync::Lazy;
use regex::Regex;
use scraper::{ElementRef, Html, Selector};
use serde_json::Value;

use crate::models::{EpisodeItem, MediaItem, MediaType, StreamResult, StreamVariant};
use crate::net;
use crate::providers::common;
use crate::providers::trait_def::MediaProvider;

pub struct HdfilmcehennemiProvider;

pub const BASE_URL: &str = "https://www.hdfilmcehennemi.nl";
pub const CF_HOST: &str = "hdfilmcehennemi.nl";

static EPISODE_URL_RE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"(?i)(?:/|-)(\d+)[.-]?sezon[-/](\d+)[.-]?bolum|/sezon-(\d+)/bolum-(\d+)").unwrap()
});
static EPISODE_TEXT_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?i)(\d+)\.\s*sezon\s*(\d+)\.\s*b[öo]l[üu]m").unwrap());
static IFRAME_SRC_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r#"(?i)<iframe[^>]+(?:data-src|src)\s*=\s*["']([^"']+)["']"#).unwrap());
static SKIP_PATH_RE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(
        r"(?i)/(?:tur|kategori|yil|ulke|oyuncu|yonetmen|etiket|page|arama|search|iletisim|hakkimizda|gizlilik|dmca|feed|wp-|giris|kayit|uyelik|liste|imdb)\b",
    )
    .unwrap()
});
static WS_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"\s+").unwrap());
static TRAILING_IZLE_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?i)\s+(?:HD\s+|Film\s+|Dizi\s+)?[iİıI]zle\s*$").unwrap());

fn clean_site_title(raw: &str) -> String {
    let cleaned = net::clean_title(raw);
    TRAILING_IZLE_RE.replace(&cleaned, "").trim().to_string()
}

type EmbedList = Vec<(String, String)>;

static SEL_POSTER_CARD: Lazy<Selector> = Lazy::new(|| {
    Selector::parse(
        "a.search-result, a.poster, div.poster a[href], article.poster a[href], .posters a[href]",
    )
    .unwrap()
});
static SEL_POSTER_TITLE: Lazy<Selector> = Lazy::new(|| {
    Selector::parse(".search-result-title, .poster-title, strong.poster-title, h2, h3, .title")
        .unwrap()
});
static SEL_POSTER_YEAR: Lazy<Selector> =
    Lazy::new(|| Selector::parse(".poster-year, .year, .poster-meta .year").unwrap());
static SEL_IMDB: Lazy<Selector> =
    Lazy::new(|| Selector::parse(".imdb, .poster-imdb, .rating").unwrap());
static SEL_IMG: Lazy<Selector> = Lazy::new(|| Selector::parse("img").unwrap());
static SEL_H1: Lazy<Selector> =
    Lazy::new(|| Selector::parse("h1.section-title, h1.film-title, h1").unwrap());
static SEL_DETAIL_POSTER: Lazy<Selector> = Lazy::new(|| {
    Selector::parse(
        "aside.post-info-poster img, .post-poster img, .post-info-poster img, .poster img",
    )
    .unwrap()
});
static SEL_DETAIL_DESC: Lazy<Selector> = Lazy::new(|| {
    Selector::parse(
        "article.post-info-content p, .post-info-content p, .film-ozet, .post-description p",
    )
    .unwrap()
});
static SEL_OG_IMG: Lazy<Selector> =
    Lazy::new(|| Selector::parse(r#"meta[property="og:image"]"#).unwrap());
static SEL_META_DESC: Lazy<Selector> =
    Lazy::new(|| Selector::parse(r#"meta[name="description"]"#).unwrap());
static SEL_DETAIL_YEAR: Lazy<Selector> =
    Lazy::new(|| Selector::parse(r#".post-info-year, a[href*="/yil/"]"#).unwrap());
static SEL_EP_LINK: Lazy<Selector> = Lazy::new(|| {
    Selector::parse(
        r#".seasons-list a[href], .episodes-list a[href], a[href*="sezon"][href*="bolum"], a[href*="/sezon-"]"#,
    )
    .unwrap()
});
static SEL_DATA_VIDEO: Lazy<Selector> = Lazy::new(|| Selector::parse("[data-video]").unwrap());
static SEL_IFRAME: Lazy<Selector> = Lazy::new(|| Selector::parse("iframe").unwrap());

fn parse_season_episode(href: &str, text: &str) -> Option<(u32, u32)> {
    if let Some(c) = EPISODE_URL_RE.captures(href) {
        let s = c
            .get(1)
            .or_else(|| c.get(3))
            .and_then(|m| m.as_str().parse::<u32>().ok())?;
        let e = c
            .get(2)
            .or_else(|| c.get(4))
            .and_then(|m| m.as_str().parse::<u32>().ok())?;
        return Some((s.max(1), e.max(1)));
    }
    if let Some(c) = EPISODE_TEXT_RE.captures(text) {
        let s = c[1].parse::<u32>().ok()?;
        let e = c[2].parse::<u32>().ok()?;
        return Some((s.max(1), e.max(1)));
    }
    None
}

fn label_from_hint(raw: &str, fallback_idx: usize) -> String {
    let lower = raw.to_ascii_lowercase();
    if lower.contains("dual") {
        "Dual (TR+EN)".to_string()
    } else if lower.contains("dublaj") || lower == "tr" {
        "Türkçe Dublaj".to_string()
    } else if lower.contains("altyaz") || lower == "en" || lower == "sub" {
        "Türkçe Altyazılı".to_string()
    } else {
        let cleaned = WS_RE.replace_all(raw.trim(), " ").trim().to_string();
        if !cleaned.is_empty() && cleaned.len() <= 32 {
            cleaned
        } else if fallback_idx == 0 {
            "HDFilmCehennemi".to_string()
        } else {
            format!("Alternatif #{}", fallback_idx + 1)
        }
    }
}

fn is_series_hint(href: &str, text: &str, kind: &str) -> bool {
    let h = href.to_ascii_lowercase();
    let t = text.to_ascii_lowercase();
    let k = kind.to_ascii_lowercase();
    h.contains("/dizi/")
        || h.contains("/diziler/")
        || k.contains("dizi")
        || k.contains("series")
        || k.contains("tv")
        || t.contains("sezon")
}

impl HdfilmcehennemiProvider {
    pub fn parse_cards(&self, html: &str) -> Vec<MediaItem> {
        let mut results = Vec::new();
        if html.trim().is_empty() {
            return results;
        }

        let doc = Html::parse_document(html);
        let mut seen = HashSet::new();

        for a in doc.select(&SEL_POSTER_CARD) {
            let href = net::absolute_url(a.value().attr("href").unwrap_or(""), BASE_URL);
            if href.is_empty()
                || href.trim_end_matches('/') == BASE_URL
                || SKIP_PATH_RE.is_match(&href)
                || !seen.insert(href.to_ascii_lowercase())
            {
                continue;
            }

            let img = a.select(&SEL_IMG).next();
            let poster = img
                .as_ref()
                .map(|i| net::get_image_src(i, BASE_URL))
                .unwrap_or_default();

            let raw_title = a
                .select(&SEL_POSTER_TITLE)
                .next()
                .map(|e| common::text_of(&e))
                .filter(|s| !s.is_empty())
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

            let card_text = common::text_of(&a);
            let year = a
                .select(&SEL_POSTER_YEAR)
                .next()
                .and_then(|e| net::extract_year(&common::text_of(&e)))
                .or_else(|| net::extract_year(&raw_title))
                .or_else(|| net::extract_year(&card_text));
            let rating = a
                .select(&SEL_IMDB)
                .next()
                .map(|e| common::text_of(&e))
                .filter(|s| s.chars().any(|c| c.is_ascii_digit()));

            let media_type = if is_series_hint(&href, &card_text, "") {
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
                rating,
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

    pub fn parse_search_response(&self, body: &str) -> Vec<MediaItem> {
        let trimmed = body.trim();
        if trimmed.is_empty() {
            return Vec::new();
        }
        if trimmed.starts_with('<') {
            return self.parse_cards(trimmed);
        }

        let Ok(root) = serde_json::from_str::<Value>(trimmed) else {
            return self.parse_cards(trimmed);
        };

        // Some endpoints wrap HTML cards in `{ "html": "..." }` or `{ "results": "<a>...</a>" }`
        if let Some(html_str) = root
            .get("html")
            .or_else(|| root.get("results"))
            .or_else(|| root.get("result"))
            .and_then(|v| v.as_str())
        {
            if html_str.contains('<') {
                return self.parse_cards(html_str);
            }
        }

        let arr = root
            .as_array()
            .or_else(|| root.get("results").and_then(|v| v.as_array()))
            .or_else(|| root.get("result").and_then(|v| v.as_array()))
            .or_else(|| root.get("data").and_then(|v| v.as_array()));

        let Some(items) = arr else {
            return Vec::new();
        };

        let mut results = Vec::new();
        let mut seen = HashSet::new();

        for item in items {
            // Array of HTML strings
            if let Some(html_item) = item.as_str() {
                if html_item.contains('<') {
                    for card in self.parse_cards(html_item) {
                        if seen.insert(card.url.to_ascii_lowercase()) {
                            results.push(card);
                        }
                    }
                }
                continue;
            }

            let Some(obj) = item.as_object() else {
                continue;
            };

            let raw_title = obj
                .get("title")
                .or_else(|| obj.get("name"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let title = clean_site_title(raw_title);
            if title.is_empty() {
                continue;
            }

            let raw_url = obj
                .get("url")
                .or_else(|| obj.get("link"))
                .or_else(|| obj.get("slug"))
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim();
            if raw_url.is_empty() {
                continue;
            }
            let href = if raw_url.starts_with("http") || raw_url.starts_with('/') {
                net::absolute_url(raw_url, BASE_URL)
            } else {
                format!("{BASE_URL}/{}/", raw_url.trim_matches('/'))
            };
            if href.is_empty() || !seen.insert(href.to_ascii_lowercase()) {
                continue;
            }

            let poster = obj
                .get("poster")
                .or_else(|| obj.get("image"))
                .or_else(|| obj.get("img"))
                .and_then(|v| v.as_str())
                .map(|p| {
                    if p.starts_with("http") || p.starts_with('/') {
                        net::absolute_url(p, BASE_URL)
                    } else {
                        format!("{BASE_URL}/uploads/poster/{p}")
                    }
                })
                .unwrap_or_default();

            let year = obj
                .get("year")
                .or_else(|| obj.get("release_year"))
                .and_then(|v| match v {
                    Value::Number(n) => Some(n.to_string()),
                    Value::String(s) => net::extract_year(s),
                    _ => None,
                });

            let rating = obj
                .get("imdb")
                .or_else(|| obj.get("rating"))
                .and_then(|v| match v {
                    Value::Number(n) => Some(n.to_string()),
                    Value::String(s) if !s.trim().is_empty() => Some(s.trim().to_string()),
                    _ => None,
                });

            let kind = obj
                .get("type")
                .or_else(|| obj.get("post_type"))
                .and_then(|v| v.as_str())
                .unwrap_or("");

            let media_type = if is_series_hint(&href, "", kind) {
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
                rating,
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

    pub fn parse_details(&self, html: &str, url: &str) -> MediaItem {
        let doc = Html::parse_document(html);

        let raw_h1 = doc
            .select(&SEL_H1)
            .next()
            .map(|n| common::text_of(&n))
            .unwrap_or_default();
        let mut title = clean_site_title(&raw_h1);
        if title.is_empty() {
            title = "İçerik".to_string();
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

        let episodes = Self::parse_episodes_from_doc(&doc, url);
        let is_series = !episodes.is_empty() || is_series_hint(url, "", "");

        MediaItem {
            title,
            original_title: None,
            url: url.to_string(),
            poster,
            year,
            rating,
            description,
            media_type: if is_series {
                MediaType::Series
            } else {
                MediaType::Movie
            },
            provider_id: self.id().to_string(),
            provider_name: self.name().to_string(),
            episodes,
            alternate_matches: Vec::new(),
            tmdb_id: None,
        }
    }

    fn parse_episodes_from_doc(doc: &Html, page_url: &str) -> Vec<EpisodeItem> {
        let mut episodes = Vec::new();
        let mut seen = HashSet::new();

        for a in doc.select(&SEL_EP_LINK) {
            let href = net::absolute_url(a.value().attr("href").unwrap_or(""), page_url);
            if href.is_empty() {
                continue;
            }
            let text = common::text_of(&a);
            let Some((season, episode)) = parse_season_episode(&href, &text) else {
                continue;
            };
            if !seen.insert(href.to_ascii_lowercase()) {
                continue;
            }
            episodes.push(EpisodeItem {
                title: format!("{season}. Sezon {episode}. Bölüm"),
                url: href,
                season,
                episode,
            });
        }

        episodes.sort_by_key(|ep| (ep.season, ep.episode));
        episodes
    }

    /// Collects `(video_id, label)` from `[data-video]` tabs and direct `(embed_url, label)`
    /// from `<iframe>` tags on the page.
    pub fn collect_video_sources(html: &str, page_url: &str) -> (EmbedList, EmbedList) {
        let doc = Html::parse_document(html);
        let mut video_ids: EmbedList = Vec::new();
        let mut seen_ids: HashSet<String> = HashSet::new();
        let mut direct_embeds: EmbedList = Vec::new();
        let mut seen_embeds: HashSet<String> = HashSet::new();

        for el in doc.select(&SEL_DATA_VIDEO) {
            // Skip honeypot decoy buttons (aria-hidden="true" or inert)
            if el
                .value()
                .attr("aria-hidden")
                .is_some_and(|v| v.eq_ignore_ascii_case("true"))
                || el.value().attr("inert").is_some()
            {
                continue;
            }
            let vid = common::attr(&el, "data-video");
            if vid.is_empty() || !seen_ids.insert(vid.clone()) {
                continue;
            }
            let hint = Self::element_label_hint(&el);
            let label = label_from_hint(&hint, video_ids.len());
            video_ids.push((vid, label));
        }

        for ifr in doc.select(&SEL_IFRAME) {
            let raw = common::iframe_src(&ifr);
            if raw.is_empty() {
                continue;
            }
            let label = label_from_hint(&Self::element_label_hint(&ifr), direct_embeds.len());
            common::push_embed(&mut direct_embeds, &mut seen_embeds, &raw, page_url, label);
        }

        (video_ids, direct_embeds)
    }

    fn element_label_hint(el: &ElementRef<'_>) -> String {
        let mut parts = Vec::new();
        for attr_name in ["data-lang", "data-label", "title", "aria-label"] {
            let v = common::attr(el, attr_name);
            if !v.is_empty() {
                parts.push(v);
            }
        }
        let txt = common::text_of(el);
        if !txt.is_empty() {
            parts.push(txt);
        }
        parts.join(" ")
    }

    /// Extracts an embed iframe URL from the `/video/<id>/` AJAX response (JSON or HTML).
    pub fn parse_video_ajax_embed(body: &str, page_url: &str) -> Option<String> {
        let trimmed = body.trim();
        if trimmed.is_empty() {
            return None;
        }

        let html_fragment = if trimmed.starts_with('{') {
            if let Ok(val) = serde_json::from_str::<Value>(trimmed) {
                val.pointer("/data/html")
                    .or_else(|| val.get("html"))
                    .or_else(|| val.get("data"))
                    .and_then(|v| v.as_str())
                    .map(|s| s.replace("\\/", "/"))
                    .unwrap_or_else(|| trimmed.to_string())
            } else {
                trimmed.to_string()
            }
        } else {
            trimmed.to_string()
        };

        if let Some(caps) = IFRAME_SRC_RE.captures(&html_fragment) {
            let abs = net::absolute_url(&caps[1], page_url);
            if !abs.is_empty() && !net::is_youtube_url(&abs) {
                return Some(abs);
            }
        }

        let doc = Html::parse_document(&html_fragment);
        for ifr in doc.select(&SEL_IFRAME) {
            let raw = common::iframe_src(&ifr);
            let abs = net::absolute_url(&raw, page_url);
            if !abs.is_empty() && !net::is_youtube_url(&abs) {
                return Some(abs);
            }
        }

        None
    }
}

#[async_trait::async_trait]
impl MediaProvider for HdfilmcehennemiProvider {
    fn id(&self) -> &'static str {
        "hdfilmcehennemi"
    }

    fn name(&self) -> &'static str {
        "HDFilmCehennemi"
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

        let headers = [
            ("Content-Type", "application/json"),
            ("X-Requested-With", "fetch"),
        ];
        let search_api = format!("{BASE_URL}/search?q={}", common::enc(q));
        if let Some(body) = net::get_with_headers(&search_api, &headers, Some(BASE_URL)).await {
            let items = self.parse_search_response(&body);
            if !items.is_empty() {
                return items;
            }
        }

        Vec::new()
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
        let mut html = net::get_html(url, Some(BASE_URL)).await?;
        let mut active_url = url.to_string();

        let (mut video_ids, mut direct_embeds) = Self::collect_video_sources(&html, &active_url);

        // If a series root page has no video player, navigate to its first episode.
        if video_ids.is_empty() && direct_embeds.is_empty() {
            let first_ep = {
                let doc = Html::parse_document(&html);
                Self::parse_episodes_from_doc(&doc, &active_url)
                    .into_iter()
                    .next()
                    .map(|e| e.url)
            };
            if let Some(ep_url) = first_ep {
                if let Some(ep_html) = net::get_html(&ep_url, Some(url)).await {
                    html = ep_html;
                    active_url = ep_url;
                    let res = Self::collect_video_sources(&html, &active_url);
                    video_ids = res.0;
                    direct_embeds = res.1;
                }
            }
        }

        let mut candidates: Vec<(String, String)> = Vec::new();
        let mut seen_embeds: HashSet<String> = HashSet::new();

        // Resolve `[data-video]` tabs via `/video/<id>/` AJAX
        if !video_ids.is_empty() {
            let ajax_headers = [
                ("Content-Type", "application/json"),
                ("X-Requested-With", "fetch"),
            ];
            let ajax_tasks = video_ids.into_iter().take(6).map(|(vid, label)| {
                let ref_url = active_url.clone();
                async move {
                    let api_url = format!("{BASE_URL}/video/{}/", common::enc(&vid));
                    let body =
                        net::get_with_headers(&api_url, &ajax_headers, Some(&ref_url)).await?;
                    let embed = Self::parse_video_ajax_embed(&body, &ref_url)?;
                    Some((embed, label))
                }
            });
            for (embed, label) in join_all(ajax_tasks).await.into_iter().flatten() {
                if seen_embeds.insert(embed.to_ascii_lowercase()) {
                    candidates.push((embed, label));
                }
            }
        }

        for (embed, label) in direct_embeds {
            if seen_embeds.insert(embed.to_ascii_lowercase()) {
                candidates.push((embed, label));
            }
        }

        if candidates.is_empty() {
            return None;
        }

        let tasks = candidates.into_iter().take(6).map(|(embed_url, label)| {
            let ref_url = active_url.clone();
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
    fn parses_poster_cards_movies_and_series() {
        let html = r#"
        <div class="posters">
            <a class="poster" href="/inception-izle-1/" title="Inception">
                <img data-src="/uploads/poster/inception.jpg" alt="Inception Film Afişi">
                <strong class="poster-title">Inception</strong>
                <span class="poster-year">2010</span>
                <span class="imdb">8.8</span>
            </a>
            <a class="poster" href="/dizi/breaking-bad-izle/" title="Breaking Bad">
                <img src="https://www.hdfilmcehennemi.nl/uploads/poster/bb.jpg" alt="Breaking Bad">
                <strong class="poster-title">Breaking Bad</strong>
                <span class="poster-year">2008</span>
            </a>
            <a class="poster" href="/tur/aksiyon/">
                <img src="/x.jpg" alt="Aksiyon">
            </a>
        </div>"#;

        let items = HdfilmcehennemiProvider.parse_cards(html);
        assert_eq!(items.len(), 2, "{items:?}");
        assert_eq!(items[0].title, "Inception");
        assert_eq!(items[0].media_type, MediaType::Movie);
        assert_eq!(items[0].year.as_deref(), Some("2010"));
        assert_eq!(items[0].rating.as_deref(), Some("8.8"));
        assert_eq!(
            items[0].poster,
            "https://www.hdfilmcehennemi.nl/uploads/poster/inception.jpg"
        );
        assert_eq!(items[1].title, "Breaking Bad");
        assert_eq!(items[1].media_type, MediaType::Series);
    }

    #[test]
    fn parses_search_json_and_html_wrapper() {
        let json = r#"{
            "result": [
                {"title": "Interstellar", "slug": "interstellar-izle", "poster": "interstellar.jpg", "year": 2014, "imdb": "8.7", "type": "film"},
                {"title": "Dark", "url": "/dizi/dark-izle/", "poster": "/uploads/poster/dark.jpg", "year": "2017", "type": "dizi"}
            ]
        }"#;
        let items = HdfilmcehennemiProvider.parse_search_response(json);
        assert_eq!(items.len(), 2, "{items:?}");
        assert_eq!(items[0].title, "Interstellar");
        assert_eq!(
            items[0].url,
            "https://www.hdfilmcehennemi.nl/interstellar-izle/"
        );
        assert_eq!(items[0].media_type, MediaType::Movie);
        assert_eq!(items[1].title, "Dark");
        assert_eq!(items[1].media_type, MediaType::Series);

        let wrapped = r#"{"query":"matrix","results":["<a href=\"https://www.hdfilmcehennemi.nl/the-matrix-resurrections-hdf-16/\" class=\"search-result\"><img src=\"/p.jpg\" alt=\"The Matrix Resurrections\" /><div class=\"search-result-content\"><div class=\"meta\"><span class=\"year\">2021</span></div></div></a>"]}"#;
        let wrapped_items = HdfilmcehennemiProvider.parse_search_response(wrapped);
        assert_eq!(wrapped_items.len(), 1);
        assert_eq!(wrapped_items[0].title, "The Matrix Resurrections");
        assert_eq!(wrapped_items[0].year.as_deref(), Some("2021"));
    }

    #[test]
    fn parses_details_and_episodes() {
        let html = r#"
        <html>
        <head>
            <meta property="og:image" content="https://www.hdfilmcehennemi.nl/uploads/poster/dark.jpg">
            <meta name="description" content="Karanlık bir kasaba hikayesi.">
        </head>
        <body>
            <h1 class="section-title">Dark İzle</h1>
            <article class="post-info-content"><p>Winden kasabasında kaybolan çocuklar.</p></article>
            <div class="seasons-list">
                <a href="/dizi/dark-1-sezon-2-bolum-izle/">1. Sezon 2. Bölüm</a>
                <a href="/dizi/dark-1-sezon-1-bolum-izle/">1. Sezon 1. Bölüm</a>
            </div>
        </body>
        </html>"#;

        let item = HdfilmcehennemiProvider
            .parse_details(html, "https://www.hdfilmcehennemi.nl/dizi/dark-izle/");
        assert_eq!(item.title, "Dark");
        assert_eq!(item.media_type, MediaType::Series);
        assert_eq!(
            item.description.as_deref(),
            Some("Winden kasabasında kaybolan çocuklar.")
        );
        assert_eq!(item.episodes.len(), 2);
        assert_eq!(item.episodes[0].season, 1);
        assert_eq!(item.episodes[0].episode, 1);
        assert_eq!(item.episodes[1].episode, 2);
    }

    #[test]
    fn collects_video_tabs_and_parses_ajax_iframe() {
        let html = r#"
        <div class="alternatives">
            <button class="alternative-link" data-video="995115" aria-hidden="true" tabindex="-1" inert="">Decoy</button>
            <button data-video="98765" data-lang="tr">Türkçe Dublaj</button>
            <button data-video="98766" data-lang="en">Türkçe Altyazılı</button>
        </div>
        <iframe data-src="https://www.hdfilmcehennemi.nl/rplayer/abc123"></iframe>"#;

        let (ids, embeds) = HdfilmcehennemiProvider::collect_video_sources(
            html,
            "https://www.hdfilmcehennemi.nl/inception-izle/",
        );
        assert_eq!(ids.len(), 2);
        assert_eq!(ids[0].0, "98765");
        assert_eq!(ids[0].1, "Türkçe Dublaj");
        assert_eq!(ids[1].0, "98766");
        assert_eq!(ids[1].1, "Türkçe Altyazılı");
        assert_eq!(embeds.len(), 1);
        assert_eq!(embeds[0].0, "https://www.hdfilmcehennemi.nl/rplayer/abc123");

        let ajax = r#"{"data":{"html":"<iframe src=\"https:\/\/www.hdfilmcehennemi.nl\/rplayer\/xyz999\" allowfullscreen><\/iframe>"}}"#;
        let parsed = HdfilmcehennemiProvider::parse_video_ajax_embed(
            ajax,
            "https://www.hdfilmcehennemi.nl/inception-izle/",
        );
        assert_eq!(
            parsed.as_deref(),
            Some("https://www.hdfilmcehennemi.nl/rplayer/xyz999")
        );
    }
}
