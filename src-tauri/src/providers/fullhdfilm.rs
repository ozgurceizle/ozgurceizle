use std::collections::HashSet;
use std::time::Duration;

use futures::future::join_all;
use once_cell::sync::Lazy;
use regex::Regex;
use scraper::{Html, Selector};
use serde_json::Value;

use crate::models::{MediaItem, MediaType, StreamResult, StreamVariant, SubtitleTrack};
use crate::net;
use crate::providers::trait_def::MediaProvider;

pub struct FullhdfilmProvider;

const BASE_URL: &str = "https://www.fullhdfilmizlesene.now";

static SEL_FILM_LINK: Lazy<Selector> =
    Lazy::new(|| Selector::parse(r#"a[href*="/film/"]"#).unwrap());
static SEL_IMG: Lazy<Selector> = Lazy::new(|| Selector::parse("img").unwrap());
static SEL_FILM_CARD: Lazy<Selector> = Lazy::new(|| Selector::parse("li.film").unwrap());
static SEL_FILM_TITLE: Lazy<Selector> = Lazy::new(|| Selector::parse(".film-title").unwrap());
static SEL_FILM_YEAR: Lazy<Selector> = Lazy::new(|| Selector::parse(".film-yil").unwrap());
static SEL_IMDB: Lazy<Selector> = Lazy::new(|| Selector::parse(".imdb").unwrap());
static SEL_H1: Lazy<Selector> = Lazy::new(|| Selector::parse("h1").unwrap());
static SEL_OZET: Lazy<Selector> = Lazy::new(|| Selector::parse("p.film-ozet").unwrap());
static SEL_AFIS_IMG: Lazy<Selector> = Lazy::new(|| Selector::parse("div.afis img").unwrap());
static SEL_OG_IMG: Lazy<Selector> =
    Lazy::new(|| Selector::parse(r#"meta[property="og:image"]"#).unwrap());
static SEL_META_DESC: Lazy<Selector> =
    Lazy::new(|| Selector::parse(r#"meta[name="description"]"#).unwrap());

static SCX_START_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"\bscx\s*=\s*\{").unwrap());

impl FullhdfilmProvider {
    fn parse_cards(&self, html: &str) -> Vec<MediaItem> {
        let mut results = Vec::new();
        if html.trim().is_empty() {
            return results;
        }

        let doc = Html::parse_document(html);
        let mut seen = HashSet::new();

        // Cards are `<li class="film">` with link, title and <img> as siblings;
        // fall back to film links that wrap their own <img>.
        let cards: Vec<scraper::ElementRef> = {
            let li: Vec<_> = doc.select(&SEL_FILM_CARD).collect();
            if li.is_empty() {
                doc.select(&SEL_FILM_LINK).collect()
            } else {
                li
            }
        };

        for card in cards {
            let link = if card.value().name() == "a" {
                Some(card)
            } else {
                card.select(&SEL_FILM_LINK).next()
            };
            let Some(a) = link else { continue };
            let href = net::absolute_url(a.value().attr("href").unwrap_or(""), BASE_URL);
            if href.is_empty()
                || !href.contains("/film/")
                || !seen.insert(href.to_ascii_lowercase())
            {
                continue;
            }

            let Some(img) = card.select(&SEL_IMG).next() else {
                continue;
            };
            let poster = net::get_image_src(&img, BASE_URL);
            let raw_title = card
                .select(&SEL_FILM_TITLE)
                .next()
                .map(|e| e.text().collect::<String>().trim().to_string())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| {
                    img.value()
                        .attr("alt")
                        .or_else(|| a.value().attr("title"))
                        .unwrap_or("")
                        .to_string()
                });
            let title = net::clean_title(&raw_title);
            if title.is_empty() || poster.is_empty() {
                continue;
            }

            let year = card
                .select(&SEL_FILM_YEAR)
                .next()
                .and_then(|e| net::extract_year(&e.text().collect::<String>()))
                .or_else(|| net::extract_year(&raw_title));
            let rating = card
                .select(&SEL_IMDB)
                .next()
                .map(|e| e.text().collect::<String>().trim().to_string())
                .filter(|s| s.chars().any(|c| c.is_ascii_digit()));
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

    fn extract_scx_json(html: &str) -> Option<&str> {
        let m = SCX_START_RE.find(html)?;
        let brace_start = html[m.start()..].find('{')? + m.start();
        let bytes = html.as_bytes();
        let mut depth = 0usize;
        let mut in_str = false;
        let mut quote = b'"';
        let mut escaped = false;

        for (offset, &b) in bytes[brace_start..].iter().enumerate() {
            if in_str {
                if escaped {
                    escaped = false;
                } else if b == b'\\' {
                    escaped = true;
                } else if b == quote {
                    in_str = false;
                }
                continue;
            }
            match b {
                b'"' | b'\'' => {
                    in_str = true;
                    quote = b;
                }
                b'{' => depth += 1,
                b'}' => {
                    depth = depth.saturating_sub(1);
                    if depth == 0 {
                        return Some(&html[brace_start..=brace_start + offset]);
                    }
                }
                _ => {}
            }
        }
        None
    }

    fn push_scx_token(
        token: &str,
        group_key: &str,
        idx: usize,
        page_url: &str,
        target: &mut Vec<(String, String)>,
        seen_embeds: &mut HashSet<String>,
    ) {
        let trimmed = token.trim();
        if trimmed.is_empty() {
            return;
        }
        let Some(decoded) = net::decode_rot13_base64(trimmed) else {
            return;
        };
        let abs = net::absolute_url(&decoded, page_url);
        if abs.is_empty()
            || net::is_youtube_url(&abs)
            || !seen_embeds.insert(abs.to_ascii_lowercase())
        {
            return;
        }

        let label = match group_key.to_ascii_lowercase().as_str() {
            "t" => {
                if idx == 0 {
                    "Türkçe Dublaj (RapidVid)".to_string()
                } else {
                    format!("Türkçe Dublaj #{}", idx + 1)
                }
            }
            "a" => {
                if idx == 0 {
                    "Türkçe Altyazılı (RapidVid)".to_string()
                } else {
                    format!("Türkçe Altyazılı #{}", idx + 1)
                }
            }
            "p" => {
                if idx == 0 {
                    "FullHD Player".to_string()
                } else {
                    format!("FullHD Alternatif #{}", idx + 1)
                }
            }
            "d" => {
                if idx == 0 {
                    "Dual (TR+EN)".to_string()
                } else {
                    format!("Dual #{}", idx + 1)
                }
            }
            _ => format!("Kaynak {}", target.len() + 1),
        };
        target.push((abs, label));
    }

    fn extract_scx_embeds(html: &str, page_url: &str) -> Vec<(String, String)> {
        let Some(scx_json) = Self::extract_scx_json(html) else {
            return Vec::new();
        };

        let mut target: Vec<(String, String)> = Vec::new();
        let mut seen_embeds: HashSet<String> = HashSet::new();

        if let Ok(Value::Object(root_map)) = serde_json::from_str::<Value>(scx_json) {
            let mut entries: Vec<(&String, &Value)> = root_map.iter().collect();
            entries
                .sort_by_key(|(_, v)| v.get("order").and_then(|o| o.as_i64()).unwrap_or(i64::MAX));

            for (key, val) in entries {
                match val {
                    Value::Object(sub_map) => {
                        if let Some(Value::Object(sx_map)) = sub_map.get("sx") {
                            for (sx_key, sx_val) in sx_map {
                                if let Some(arr) = sx_val.as_array() {
                                    for (idx, item) in arr.iter().enumerate() {
                                        if let Some(tok) = item.as_str() {
                                            Self::push_scx_token(
                                                tok,
                                                sx_key,
                                                idx,
                                                page_url,
                                                &mut target,
                                                &mut seen_embeds,
                                            );
                                        }
                                    }
                                }
                            }
                        }
                        for (sub_key, sub_val) in sub_map {
                            if let Some(arr) = sub_val.as_array() {
                                for (idx, item) in arr.iter().enumerate() {
                                    if let Some(tok) = item.as_str() {
                                        Self::push_scx_token(
                                            tok,
                                            sub_key,
                                            idx,
                                            page_url,
                                            &mut target,
                                            &mut seen_embeds,
                                        );
                                    }
                                }
                            }
                        }
                    }
                    Value::Array(arr) => {
                        for (idx, item) in arr.iter().enumerate() {
                            if let Some(tok) = item.as_str() {
                                Self::push_scx_token(
                                    tok,
                                    key,
                                    idx,
                                    page_url,
                                    &mut target,
                                    &mut seen_embeds,
                                );
                            }
                        }
                    }
                    _ => {}
                }
            }
            if !target.is_empty() {
                return target;
            }
        }

        // Regex fallback if scx is not strict JSON
        for key in ["t", "a", "d", "p"] {
            let pat = format!(r#""{key}"\s*:\s*\[\s*"([^"]+)""#);
            if let Ok(re) = Regex::new(&pat) {
                if let Some(c) = re.captures(scx_json) {
                    Self::push_scx_token(&c[1], key, 0, page_url, &mut target, &mut seen_embeds);
                }
            }
        }

        target
    }
}

#[async_trait::async_trait]
impl MediaProvider for FullhdfilmProvider {
    fn id(&self) -> &'static str {
        "fullhdfilm"
    }

    fn name(&self) -> &'static str {
        "FullHDFilm"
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
        let search_url = format!("{BASE_URL}/arama/{}", urlencoding::encode(q));
        let Some(html) = net::get_html(&search_url, Some(BASE_URL)).await else {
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

        let description = doc
            .select(&SEL_OZET)
            .next()
            .map(|n| {
                net::decode_entities(&n.text().collect::<String>())
                    .trim()
                    .to_string()
            })
            .filter(|s| !s.is_empty())
            .or_else(|| {
                doc.select(&SEL_META_DESC)
                    .next()
                    .and_then(|m| m.value().attr("content"))
                    .map(|c| net::decode_entities(c).trim().to_string())
                    .filter(|s| !s.is_empty())
            });

        let poster = doc
            .select(&SEL_AFIS_IMG)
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
        let candidates = Self::extract_scx_embeds(&html, url);
        if candidates.is_empty() {
            return None;
        }

        let tasks = candidates
            .into_iter()
            .take(4)
            .map(|(embed_url, label)| async move {
                let resolved = tokio::time::timeout(
                    Duration::from_secs(8),
                    net::resolve_embed(&embed_url, url),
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

#[cfg(test)]
mod tests {
    use super::*;
    use base64::engine::general_purpose::STANDARD;
    use base64::Engine;

    fn encode_rot13_base64(plain: &str) -> String {
        let b64 = STANDARD.encode(plain.as_bytes());
        b64.chars()
            .map(|c| match c {
                'a'..='m' | 'A'..='M' => ((c as u8) + 13) as char,
                'n'..='z' | 'N'..='Z' => ((c as u8) - 13) as char,
                _ => c,
            })
            .collect()
    }

    #[test]
    fn parses_nested_sx_and_direct_scx_embeds() {
        let dub_tok = encode_rot13_base64("https://rapidvid.org/vx/abc123");
        let sub_tok = encode_rot13_base64("https://rapidvid.org/vx/xyz789");
        let direct_tok = encode_rot13_base64("https://rapidvid.org/vx/direct456");

        let html = format!(
            r#"<script>var scx = {{
                "alt": {{"sx": {{"a": ["{sub_tok}"]}}, "order": 2}},
                "atom": {{"tt": "QXRvbQ==", "sx": {{"p": [], "t": ["{dub_tok}"]}}, "order": 1}},
                "legacy": {{"d": ["{direct_tok}"]}}
            }};</script>"#
        );

        let embeds = FullhdfilmProvider::extract_scx_embeds(
            &html,
            "https://www.fullhdfilmizlesene.now/film/test/",
        );
        assert_eq!(embeds.len(), 3, "{embeds:?}");
        assert_eq!(embeds[0].0, "https://rapidvid.org/vx/abc123");
        assert!(embeds[0].1.contains("Dublaj"));
        assert_eq!(embeds[1].0, "https://rapidvid.org/vx/xyz789");
        assert!(embeds[1].1.contains("Altyazılı"));
        assert_eq!(embeds[2].0, "https://rapidvid.org/vx/direct456");
        assert!(embeds[2].1.contains("Dual"));
    }

    #[test]
    fn parses_film_cards() {
        let html = r#"
        <ul>
            <li class="film">
                <a href="/film/interstellar-izle-1/">
                    <img data-src="https://cdn.example/interstellar.jpg" alt="Interstellar Film Afişi">
                </a>
                <span class="film-title">Interstellar</span>
                <span class="film-yil">2014</span>
                <span class="imdb">8.7</span>
            </li>
        </ul>"#;

        let cards = FullhdfilmProvider.parse_cards(html);
        assert_eq!(cards.len(), 1);
        assert_eq!(cards[0].title, "Interstellar");
        assert_eq!(
            cards[0].url,
            "https://www.fullhdfilmizlesene.now/film/interstellar-izle-1/"
        );
        assert_eq!(cards[0].year.as_deref(), Some("2014"));
        assert_eq!(cards[0].rating.as_deref(), Some("8.7"));
        assert_eq!(cards[0].poster, "https://cdn.example/interstellar.jpg");
    }
}
