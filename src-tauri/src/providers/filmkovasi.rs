use std::collections::HashSet;

use futures::future::join_all;
use once_cell::sync::Lazy;
use regex::Regex;
use scraper::{Html, Selector};

use crate::models::{MediaItem, MediaType, StreamResult, StreamVariant, SubtitleTrack};
use crate::net;
use crate::providers::trait_def::MediaProvider;

/// Film Kovası (filmkovasi.co): DRFilm ile aynı WordPress teması ("filmplus").
/// Fark: oynatıcı adresleri sayfada `atob("…")` ile gizli bir JSON listesinde
/// durur, iframe'ler `about:blank` + `data-fku` ile gelir.
pub struct FilmkovasiProvider;

const BASE_URL: &str = "https://filmkovasi.co";

static SKIP_PATH_RE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(
        r"(?i)/(?:tur|kategori|category|yil|oyuncu|yonetmen|etiket|page|wp-[a-z]+|iletisim|uye-ol|kaydol|feed)/",
    )
    .unwrap()
});
static SEZON_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)\b\d+\s*\.?\s*sezon\b").unwrap());
static SPLIT_DASH_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"\s+[–—-]\s+").unwrap());
static RATING_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"([0-9]+(?:\.[0-9])?)").unwrap());
static BASLIK_COMMENT_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?i)<!--\s*baslik\s*:\s*([^-]+?)-->").unwrap());
static WS_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"\s+").unwrap());
// "The Batman (2022) İzle": `clean_title` büyük İ ile yazılan "İzle"yi tanımıyor.
static IZLE_TAIL_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"\s+(?:\((?:19|20)\d{2}\)\s*)?[İIiı]zle\s*$").unwrap());
static YEAR_TAIL_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"\s*\((?:19|20)\d{2}\)\s*$").unwrap());
static SEL_YEAR_LINK: Lazy<Selector> =
    Lazy::new(|| Selector::parse(r#"a[href*="/yil/"]"#).unwrap());

/// Başlığın sonundaki "(2022) İzle" / "(2022)" ekini atar.
fn tidy_title(raw: &str) -> String {
    let cleaned = net::clean_title(raw);
    let cut = IZLE_TAIL_RE.replace(&cleaned, "");
    let cut = YEAR_TAIL_RE.replace(&cut, "");
    let cut = cut.trim();
    if cut.is_empty() {
        cleaned
    } else {
        cut.to_string()
    }
}

/// Arama sonuçlarındaki `?utm_source=…` ekini atar; adres ana sayfadakiyle aynı olur.
fn strip_tracking(href: String) -> String {
    match href.split_once('?') {
        Some((path, query)) if query.contains("utm_") => path.to_string(),
        _ => href,
    }
}

static SEL_LISTMOVIE: Lazy<Selector> = Lazy::new(|| Selector::parse("div.listmovie").unwrap());
static SEL_TITLE_LINK_1: Lazy<Selector> =
    Lazy::new(|| Selector::parse("div.film-ismi a[href]").unwrap());
static SEL_TITLE_LINK_2: Lazy<Selector> =
    Lazy::new(|| Selector::parse("div.poster a[href]").unwrap());
static SEL_ANY_LINK: Lazy<Selector> = Lazy::new(|| Selector::parse("a[href]").unwrap());
static SEL_POSTER_IMG: Lazy<Selector> = Lazy::new(|| Selector::parse("div.poster img").unwrap());
static SEL_IMG: Lazy<Selector> = Lazy::new(|| Selector::parse("img").unwrap());
static SEL_FILM_YIL: Lazy<Selector> = Lazy::new(|| Selector::parse("div.film-yil").unwrap());
static SEL_RATING: Lazy<Selector> = Lazy::new(|| Selector::parse(".imdb, .rating").unwrap());

static SEL_H1: Lazy<Selector> = Lazy::new(|| Selector::parse("h1").unwrap());
static SEL_BOLUM_ISMI: Lazy<Selector> = Lazy::new(|| Selector::parse("div.bolum-ismi").unwrap());
static SEL_FILM_AFIS_IMG: Lazy<Selector> =
    Lazy::new(|| Selector::parse("div.film-afis img").unwrap());
static SEL_OG_IMG: Lazy<Selector> =
    Lazy::new(|| Selector::parse(r#"meta[property="og:image"]"#).unwrap());
static SEL_META_DESC: Lazy<Selector> =
    Lazy::new(|| Selector::parse(r#"meta[name="description"]"#).unwrap());

static SEL_VIDEO_IFRAMES: Lazy<Selector> = Lazy::new(|| {
    Selector::parse("div.video-container iframe, div.filmalani iframe, iframe").unwrap()
});
static SEL_CURRENT_DIL: Lazy<Selector> =
    Lazy::new(|| Selector::parse("div.sources span.current_dil").unwrap());
static SEL_PART_LINKS: Lazy<Selector> =
    Lazy::new(|| Selector::parse("div.sources a[href], a.post-page-numbers[href]").unwrap());

impl FilmkovasiProvider {
    fn parse_cards(&self, html: &str) -> Vec<MediaItem> {
        let mut items = Vec::new();
        if html.trim().is_empty() {
            return items;
        }

        let doc = Html::parse_document(html);
        let mut seen = HashSet::new();
        let base_slash = format!("{BASE_URL}/");

        for card in doc.select(&SEL_LISTMOVIE) {
            let Some(title_link) = card
                .select(&SEL_TITLE_LINK_1)
                .next()
                .or_else(|| card.select(&SEL_TITLE_LINK_2).next())
                .or_else(|| card.select(&SEL_ANY_LINK).next())
            else {
                continue;
            };

            let href = strip_tracking(net::absolute_url(
                title_link.value().attr("href").unwrap_or(""),
                &base_slash,
            ));
            if href.is_empty()
                || SKIP_PATH_RE.is_match(&href)
                || !seen.insert(href.to_ascii_lowercase())
            {
                continue;
            }

            let mut raw_title = title_link.text().collect::<String>();
            if raw_title.trim().is_empty() {
                raw_title = title_link.value().attr("title").unwrap_or("").to_string();
            }

            let img = card
                .select(&SEL_POSTER_IMG)
                .next()
                .or_else(|| card.select(&SEL_IMG).next());
            if raw_title.trim().is_empty() {
                raw_title = img
                    .and_then(|i| i.value().attr("alt"))
                    .unwrap_or("")
                    .to_string();
            }

            if SEZON_RE.is_match(&format!("{raw_title} {href}")) {
                continue;
            }

            let decoded_title = tidy_title(&raw_title);
            if decoded_title.is_empty() {
                continue;
            }

            let parts: Vec<&str> = SPLIT_DASH_RE.split(&decoded_title).collect();
            let mut main_title = net::clean_title(parts[0]);
            if main_title.is_empty() {
                main_title = decoded_title.clone();
            }
            let original_title = if parts.len() > 1 {
                let joined = parts[1..].join(" - ");
                let cleaned = net::clean_title(&joined);
                if cleaned.is_empty() {
                    None
                } else {
                    Some(cleaned)
                }
            } else {
                None
            };

            let poster = img
                .map(|i| net::get_image_src(&i, &base_slash))
                .unwrap_or_default();

            let year_text = card
                .select(&SEL_FILM_YIL)
                .next()
                .map(|n| n.text().collect::<String>())
                .unwrap_or_default();
            let year = net::extract_year(&format!("{year_text} {raw_title}"));

            let rating_text = card
                .select(&SEL_RATING)
                .next()
                .map(|n| n.text().collect::<String>())
                .unwrap_or_default();
            let rating = RATING_RE.captures(&rating_text).map(|c| c[1].to_string());

            items.push(MediaItem {
                title: main_title,
                original_title,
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

        items
    }

    fn detect_page_source_label(
        page_html: &str,
        page_doc: &Html,
        fallback_label: Option<&str>,
        index: usize,
    ) -> String {
        let mut raw = BASLIK_COMMENT_RE
            .captures(page_html)
            .map(|c| c[1].to_string())
            .unwrap_or_default();

        if raw.trim().is_empty() {
            raw = page_doc
                .select(&SEL_CURRENT_DIL)
                .next()
                .map(|n| n.text().collect::<String>())
                .unwrap_or_default();
        }
        if raw.trim().is_empty() {
            raw = fallback_label.unwrap_or("").to_string();
        }

        let cleaned = net::decode_entities(WS_RE.replace_all(&raw, " ").trim());
        let trimmed = cleaned.trim();
        if trimmed.is_empty() {
            return if index == 1 {
                "Film Kovası".to_string()
            } else {
                format!("Alternatif {index}")
            };
        }

        let lower = trimmed.to_lowercase();
        if lower.contains("dual") {
            "Dual (TR+EN)".to_string()
        } else if lower == "türkçe" || lower == "turkce" || lower.contains("dublaj") {
            "Türkçe Dublaj".to_string()
        } else if lower.contains("altyaz") {
            "Türkçe Altyazılı".to_string()
        } else {
            trimmed.to_string()
        }
    }

    fn collect_embeds_from_page(
        page_html: &str,
        page_url: &str,
        fallback_label: Option<&str>,
        candidates: &mut Vec<(String, String)>,
        seen_embeds: &mut HashSet<String>,
    ) {
        let page_doc = Html::parse_document(page_html);
        let page_label = Self::detect_page_source_label(
            page_html,
            &page_doc,
            fallback_label,
            candidates.len() + 1,
        );

        for ifr in page_doc.select(&SEL_VIDEO_IFRAMES) {
            let class_attr = ifr.value().attr("class").unwrap_or("").to_ascii_lowercase();
            if class_attr.contains("trailer") {
                continue;
            }

            let raw_src = ifr
                .value()
                .attr("data-litespeed-src")
                .filter(|s| !s.trim().is_empty() && !s.eq_ignore_ascii_case("about:blank"))
                .or_else(|| {
                    ifr.value()
                        .attr("data-src")
                        .filter(|s| !s.trim().is_empty() && !s.eq_ignore_ascii_case("about:blank"))
                })
                .or_else(|| {
                    ifr.value()
                        .attr("src")
                        .filter(|s| !s.trim().is_empty() && !s.eq_ignore_ascii_case("about:blank"))
                })
                .unwrap_or("");

            let embed_url = net::absolute_url(raw_src, page_url);
            let lower = embed_url.to_ascii_lowercase();
            if embed_url.is_empty()
                || net::is_youtube_url(&embed_url)
                || lower.contains("facebook.com")
                || !seen_embeds.insert(lower)
            {
                continue;
            }

            candidates.push((embed_url, page_label.clone()));
        }

        // iframe'ler about:blank; gerçek adresler sayfadaki atob("…") JSON listesinde.
        for embed_url in Self::hidden_embeds(page_html, page_url) {
            let lower = embed_url.to_ascii_lowercase();
            if net::is_youtube_url(&embed_url)
                || lower.contains("facebook.com")
                || !seen_embeds.insert(lower)
            {
                continue;
            }
            candidates.push((embed_url, page_label.clone()));
        }
    }

    /// `atob("WyJodHRwczov…")` → `["https://…", …]`.
    fn hidden_embeds(page_html: &str, page_url: &str) -> Vec<String> {
        use base64::Engine;
        static ATOB_RE: Lazy<Regex> =
            Lazy::new(|| Regex::new(r#"atob\(\s*"([A-Za-z0-9+/=]{16,})"\s*\)"#).unwrap());
        let mut out = Vec::new();
        for cap in ATOB_RE.captures_iter(page_html) {
            let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(&cap[1]) else {
                continue;
            };
            let Ok(list) = serde_json::from_slice::<Vec<String>>(&bytes) else {
                continue;
            };
            for raw in list {
                let raw = raw.trim();
                let fixed = if raw.starts_with("//") {
                    format!("https:{raw}")
                } else {
                    raw.to_string()
                };
                let url = net::absolute_url(&fixed, page_url);
                if !url.is_empty() {
                    out.push(url);
                }
            }
        }
        out
    }
}

#[async_trait::async_trait]
impl MediaProvider for FilmkovasiProvider {
    fn id(&self) -> &'static str {
        "filmkovasi"
    }

    fn name(&self) -> &'static str {
        "Film Kovası"
    }

    fn priority(&self) -> u8 {
        // Oynatıcıların yarısı ok.ru (çoğu çalışıyor), gerisi fragman ya da
        // desteklenmeyen sunucu: diğer kaynaklarda yoksa devreye girsin.
        6
    }

    fn supports_series(&self) -> bool {
        false
    }

    async fn search(&self, query: &str) -> Vec<MediaItem> {
        let q = query.trim();
        if q.is_empty() {
            return Vec::new();
        }
        let base_slash = format!("{BASE_URL}/");
        let search_url = format!("{BASE_URL}/?s={}", urlencoding::encode(q));
        let Some(html) = net::get_html(&search_url, Some(&base_slash)).await else {
            return Vec::new();
        };
        self.parse_cards(&html)
    }

    async fn get_popular(&self) -> Vec<MediaItem> {
        let Some(html) = net::get_html(&format!("{BASE_URL}/"), None).await else {
            return Vec::new();
        };
        self.parse_cards(&html).into_iter().take(28).collect()
    }

    async fn get_details(&self, url: &str) -> Option<MediaItem> {
        let base_slash = format!("{BASE_URL}/");
        let html = net::get_html(url, Some(&base_slash)).await?;
        let doc = Html::parse_document(&html);

        let raw_h1 = doc
            .select(&SEL_H1)
            .next()
            .map(|n| n.text().collect::<String>())
            .unwrap_or_default();
        let clean_h1 = tidy_title(&raw_h1);
        let parts: Vec<&str> = SPLIT_DASH_RE.split(&clean_h1).collect();
        let mut title = net::clean_title(parts[0]);
        if title.is_empty() {
            title = if clean_h1.is_empty() {
                "Film".to_string()
            } else {
                clean_h1.clone()
            };
        }

        let orig_node_text = doc
            .select(&SEL_BOLUM_ISMI)
            .next()
            .map(|n| n.text().collect::<String>())
            .unwrap_or_default();
        let original_title = if !orig_node_text.trim().is_empty() {
            // Çoğu sayfada bu alan Türkçe adın aynısı; o zaman özgün ad yok.
            let c = tidy_title(&orig_node_text);
            if c.is_empty() || c.eq_ignore_ascii_case(&title) {
                None
            } else {
                Some(c)
            }
        } else if parts.len() > 1 {
            let c = net::clean_title(&parts[1..].join(" - "));
            if c.is_empty() {
                None
            } else {
                Some(c)
            }
        } else {
            None
        };

        let poster = doc
            .select(&SEL_FILM_AFIS_IMG)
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
            .select(&SEL_META_DESC)
            .next()
            .and_then(|m| m.value().attr("content"))
            .map(|c| {
                net::decode_entities(WS_RE.replace_all(c, " ").trim())
                    .trim()
                    .to_string()
            })
            .filter(|s| !s.is_empty());

        // Başlıkta yıl yoksa künyedeki "Yapım Yılı" bağlantısı (/yil/2025/).
        let year = net::extract_year(&format!("{raw_h1} {url}")).or_else(|| {
            doc.select(&SEL_YEAR_LINK)
                .next()
                .and_then(|a| net::extract_year(&a.text().collect::<String>()))
        });

        Some(MediaItem {
            title,
            original_title,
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
        let base_slash = format!("{BASE_URL}/");
        let html = net::get_html(url, Some(&base_slash)).await?;

        let mut candidates = Vec::new();
        let mut seen_embeds = HashSet::new();
        let mut part_targets = Vec::new();

        {
            let doc = Html::parse_document(&html);
            Self::collect_embeds_from_page(&html, url, None, &mut candidates, &mut seen_embeds);

            let mut seen_pages = HashSet::new();
            seen_pages.insert(url.to_ascii_lowercase());

            for a in doc.select(&SEL_PART_LINKS) {
                let part_url = net::absolute_url(a.value().attr("href").unwrap_or(""), url);
                if part_url.is_empty() || !seen_pages.insert(part_url.to_ascii_lowercase()) {
                    continue;
                }
                let raw_lbl = a.text().collect::<String>();
                let label_text = net::decode_entities(WS_RE.replace_all(&raw_lbl, " ").trim())
                    .trim()
                    .to_string();
                if label_text.to_lowercase().contains("fragman") {
                    continue;
                }
                part_targets.push((part_url, label_text));
            }
        }

        if !part_targets.is_empty() {
            let part_tasks = part_targets
                .into_iter()
                .take(4)
                .map(|(part_url, label)| async move {
                    let part_html = net::get_html(&part_url, Some(url)).await?;
                    Some((part_url, label, part_html))
                });

            for res in join_all(part_tasks).await.into_iter().flatten() {
                Self::collect_embeds_from_page(
                    &res.2,
                    &res.0,
                    Some(&res.1),
                    &mut candidates,
                    &mut seen_embeds,
                );
            }
        }

        if candidates.is_empty() {
            return None;
        }

        let resolve_tasks = candidates.into_iter().take(6).map(|(embed_url, label)| {
            let ref_base = base_slash.clone();
            async move {
                let resolved = net::resolve_embed(&embed_url, &ref_base).await?;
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

        let mut variants = Vec::new();
        let mut seen_streams = HashSet::new();
        for v in join_all(resolve_tasks).await.into_iter().flatten() {
            if !v.stream_url.is_empty() && seen_streams.insert(v.stream_url.to_ascii_lowercase()) {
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

    #[test]
    fn titles_and_tracking_are_cleaned() {
        assert_eq!(tidy_title("The Batman (2022) İzle"), "The Batman");
        assert_eq!(
            tidy_title("Batman: Kara Şövalye Dönüyor 2.Bölüm (2013) İzle"),
            "Batman: Kara Şövalye Dönüyor 2.Bölüm"
        );
        assert_eq!(
            tidy_title("Kutsal Damacana 5: Zombi"),
            "Kutsal Damacana 5: Zombi"
        );
        assert_eq!(
            tidy_title("Kötü Kız Kardeş (Bad Sister)"),
            "Kötü Kız Kardeş (Bad Sister)"
        );
        assert_eq!(
            strip_tracking(
                "https://filmkovasi.co/batman/?utm_source=google&utm_medium=organic".into()
            ),
            "https://filmkovasi.co/batman/"
        );
        assert_eq!(
            strip_tracking("https://filmkovasi.co/?s=batman".into()),
            "https://filmkovasi.co/?s=batman"
        );

        let html = r#"<div class="listmovie"><div class="movie-box">
            <div class="film-yil"><i class="fas fa-calendar-alt"></i> 2022</div>
            <div class="poster"><a href="https://filmkovasi.co/the-batman-2022-izle-2/?utm_source=google&#038;utm_medium=organic">
            <img src="data:image/svg+xml;base64,AAAA" data-src="https://filmkovasi.co/wp-content/uploads/b.jpg" alt="The Batman (2022) İzle"></a></div>
            <div class="film-ismi"><a href="https://filmkovasi.co/the-batman-2022-izle-2/?utm_source=google&#038;utm_medium=organic">The Batman (2022) İzle</a></div>
            </div></div>"#;
        let cards = FilmkovasiProvider.parse_cards(html);
        assert_eq!(cards.len(), 1);
        assert_eq!(cards[0].title, "The Batman");
        assert_eq!(
            cards[0].url,
            "https://filmkovasi.co/the-batman-2022-izle-2/"
        );
        assert_eq!(cards[0].year.as_deref(), Some("2022"));
        assert_eq!(
            cards[0].poster,
            "https://filmkovasi.co/wp-content/uploads/b.jpg"
        );
    }

    #[test]
    fn hidden_embeds_are_decoded() {
        let html = r#"<script>(function(){var d=atob("WyJodHRwczpcL1wvb2Rub2tsYXNzbmlraS5ydVwvdmlkZW9lbWJlZFwvMTAxOTEwNTY4MDAzMzc/bm9jaGF0PTEiXQ==");})()</script>
            <script>var e=atob("WyJcL1wvb2Rub2tsYXNzbmlraS5ydVwvdmlkZW9lbWJlZFwvNzUxNzU0NzY2MTkwNT9ub2NoYXQ9MSJd");</script>"#;
        let urls = FilmkovasiProvider::hidden_embeds(html, "https://filmkovasi.co/film-izle/");
        assert_eq!(
            urls,
            vec![
                "https://odnoklassniki.ru/videoembed/10191056800337?nochat=1".to_string(),
                "https://odnoklassniki.ru/videoembed/7517547661905?nochat=1".to_string(),
            ]
        );
    }

    /// Akış adresinin durum kodu; gövde HLS listesi mi, onu da yazar.
    async fn stream_status(s: &StreamResult) -> u16 {
        let Ok(mut r) = net::client()
            .get(&s.stream_url)
            .header(reqwest::header::REFERER, &s.referer)
            .header(reqwest::header::RANGE, "bytes=0-2047")
            .send()
            .await
        else {
            return 0;
        };
        let status = r.status().as_u16();
        let kind = r
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .to_string();
        let head = r.chunk().await.ok().flatten();
        let head = head.map(|b| b.starts_with(b"#EXTM3U"));
        println!("  içerik: {kind} | m3u={head:?} | is_hls={}", s.is_hls);
        status
    }

    #[tokio::test]
    #[ignore = "canlı site"]
    async fn live_popular_search_details_and_stream() {
        let p = FilmkovasiProvider;

        let t = std::time::Instant::now();
        let popular = p.get_popular().await;
        println!(
            "popular: {} ({} ms), yıl: {}, puan: {}, dizi: {}",
            popular.len(),
            t.elapsed().as_millis(),
            popular.iter().filter(|i| i.year.is_some()).count(),
            popular.iter().filter(|i| i.rating.is_some()).count(),
            popular
                .iter()
                .filter(|i| i.media_type == MediaType::Series)
                .count()
        );

        for q in ["batman"] {
            let t = std::time::Instant::now();
            let found = p.search(q).await;
            println!(
                "search({q}): {} ({} ms) ilk: {:?}",
                found.len(),
                t.elapsed().as_millis(),
                found
                    .first()
                    .map(|i| (&i.title, &i.url, &i.year, &i.rating))
            );
            assert!(!found.is_empty(), "search({q}) boş");
        }
        assert!(popular.len() >= 10, "popular: {}", popular.len());

        let mut played = None;
        for item in popular.iter().take(6) {
            let t = std::time::Instant::now();
            let Some(d) = p.get_details(&item.url).await else {
                println!("details yok: {}", item.url);
                continue;
            };
            println!(
                "details: {} | orj {:?} | {:?} | puan {:?} | afiş {} | özet {} | bölüm {} ({} ms)",
                d.title,
                d.original_title,
                d.year,
                d.rating,
                d.poster,
                d.description.as_deref().map(str::len).unwrap_or(0),
                d.episodes.len(),
                t.elapsed().as_millis()
            );
            let target = d.episodes.first().map(|e| e.url.clone()).unwrap_or(d.url);
            let t = std::time::Instant::now();
            let Some(s) = p.extract_stream(&target).await else {
                println!("akış yok: {target} ({} ms)", t.elapsed().as_millis());
                continue;
            };
            println!("akış: {target} ({} ms)", t.elapsed().as_millis());
            for v in &s.sources {
                println!(
                    "  {} | {} | hls={} | altyazı {} | {}",
                    v.label,
                    v.quality,
                    v.is_hls,
                    v.subtitles.len(),
                    v.stream_url
                );
            }
            let status = stream_status(&s).await;
            println!("  durum: {status}");
            if matches!(status, 200 | 206) {
                played = Some(target);
                break;
            }
        }
        assert!(played.is_some(), "hiçbir akış 200/206 dönmedi");

        // Çok kaynaklı bir film: kaynak adları ve çözülebilenler.
        let found = p.search("the batman").await;
        if let Some(item) = found.iter().find(|i| i.url.contains("the-batman-2022")) {
            let t = std::time::Instant::now();
            let s = p.extract_stream(&item.url).await;
            println!("{} ({} ms)", item.url, t.elapsed().as_millis());
            for v in s.iter().flat_map(|s| &s.sources) {
                println!("  {} | {} | hls={}", v.label, v.quality, v.is_hls);
            }
        }
    }
}
