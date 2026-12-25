use std::collections::HashSet;

use futures::future::join_all;
use once_cell::sync::Lazy;
use regex::Regex;
use scraper::{Html, Selector};

use crate::models::{MediaItem, MediaType, StreamResult, StreamVariant, SubtitleTrack};
use crate::net;
use crate::providers::trait_def::MediaProvider;

pub struct DrfilmProvider;

const BASE_URL: &str = "https://drfilmizle.com";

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
static TRAILING_YEAR_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"\s*(\()?((?:19|20)\d{2})\)?\s*$").unwrap());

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
static SEL_SYNOPSIS: Lazy<Selector> = Lazy::new(|| Selector::parse("#film-aciklama").unwrap());
static SEL_YEAR_LINK: Lazy<Selector> =
    Lazy::new(|| Selector::parse(r#"#filmbilgileri a[href*="/yil/"]"#).unwrap());

static SEL_VIDEO_IFRAMES: Lazy<Selector> = Lazy::new(|| {
    Selector::parse("div.video-container iframe, div.filmalani iframe, iframe").unwrap()
});
static SEL_CURRENT_DIL: Lazy<Selector> =
    Lazy::new(|| Selector::parse("div.sources span.current_dil").unwrap());
static SEL_PART_LINKS: Lazy<Selector> =
    Lazy::new(|| Selector::parse("div.sources a[href], a.post-page-numbers[href]").unwrap());

/// Başlığın sonundaki yapım yılını atar ("Odyssey (2026)", "The Batman 2022").
/// Parantezsiz yıl yalnızca bilinen yapım yılıyla aynıysa atılır; "Blade Runner 2049" kalır.
fn strip_year(title: &str, known_year: Option<&str>) -> String {
    let Some(c) = TRAILING_YEAR_RE.captures(title) else {
        return title.to_string();
    };
    let rest = title[..c.get(0).map_or(title.len(), |m| m.start())].trim();
    if rest.is_empty() || (c.get(1).is_none() && known_year != Some(&c[2])) {
        return title.to_string();
    }
    rest.to_string()
}

/// Detay başlığı Türkçe adın ardına orijinal adı da ekler; orijinal ad ayrı alanda durur.
fn strip_original(title: &str, original: &str) -> String {
    let (t, o) = (title.to_lowercase(), original.trim().to_lowercase());
    if o.is_empty() {
        return title.to_string();
    }
    for suffix in [format!("({o})"), o] {
        if t.len() > suffix.len() && t.ends_with(&suffix) {
            // Küçük harfe çevirmek bayt uzunluğunu değiştirebilir; karakter sayısıyla kes.
            let keep = title.chars().count().saturating_sub(suffix.chars().count());
            let cut: String = title.chars().take(keep).collect();
            let cut = cut.trim().trim_end_matches(['-', '–', '—', ':']).trim();
            if !cut.is_empty() {
                return cut.to_string();
            }
        }
    }
    title.to_string()
}

impl DrfilmProvider {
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

            let href =
                net::absolute_url(title_link.value().attr("href").unwrap_or(""), &base_slash);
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

            let year_text = card
                .select(&SEL_FILM_YIL)
                .next()
                .map(|n| n.text().collect::<String>())
                .unwrap_or_default();
            let year = net::extract_year(&format!("{year_text} {raw_title}"));

            let decoded_title = strip_year(&net::clean_title(&raw_title), year.as_deref());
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
                "DRFilm".to_string()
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
    }
}

#[async_trait::async_trait]
impl MediaProvider for DrfilmProvider {
    fn id(&self) -> &'static str {
        "drfilm"
    }

    fn name(&self) -> &'static str {
        "DRFilm"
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
        let year = doc
            .select(&SEL_YEAR_LINK)
            .next()
            .and_then(|a| net::extract_year(&a.text().collect::<String>()))
            .or_else(|| net::extract_year(&format!("{raw_h1} {url}")));
        let orig_node_text = doc
            .select(&SEL_BOLUM_ISMI)
            .next()
            .map(|n| n.text().collect::<String>())
            .unwrap_or_default();
        let clean_h1 = strip_original(
            &strip_year(&net::clean_title(&raw_h1), year.as_deref()),
            &net::clean_title(&orig_node_text),
        );
        let parts: Vec<&str> = SPLIT_DASH_RE.split(&clean_h1).collect();
        let mut title = net::clean_title(parts[0]);
        if title.is_empty() {
            title = if clean_h1.is_empty() {
                "Film".to_string()
            } else {
                clean_h1.clone()
            };
        }

        let original_title = if !orig_node_text.trim().is_empty() {
            let c = net::clean_title(&orig_node_text);
            if c.is_empty() {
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

        // Film özeti `#film-aciklama` içinde; meta description sitenin reklam metni.
        let description = doc
            .select(&SEL_SYNOPSIS)
            .next()
            .map(|n| {
                let text = n.text().collect::<String>();
                WS_RE.replace_all(text.trim(), " ").into_owned()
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

/// Parsers run on saved pages (`cargo run --example fixturegrab` refreshes them).
#[cfg(test)]
mod fixture_tests {
    use super::*;
    use crate::providers::common::fixture_support::*;

    const HOME: &str = include_str!("../../tests/fixtures/drfilm/home.html");
    const MOVIE: &str = include_str!("../../tests/fixtures/drfilm/movie.html");
    const MOVIE_URL: &str = "https://drfilmizle.com/filmlers/vahsinin-kalbi-izle-s2/";

    #[test]
    fn home_cards() {
        let cards = DrfilmProvider.parse_cards(HOME);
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
        assert!(
            net::clean_title(&h1).contains("Vahşinin Kalbi"),
            "h1: {h1:?}"
        );
        let mut embeds = Vec::new();
        let mut seen = HashSet::new();
        DrfilmProvider::collect_embeds_from_page(MOVIE, MOVIE_URL, None, &mut embeds, &mut seen);
        assert!(!embeds.is_empty(), "no player iframe");
        assert!(embeds.iter().all(|(u, l)| is_abs_url(u) && !l.is_empty()));
    }
    #[test]
    fn titles_without_year_and_original() {
        assert_eq!(strip_year("Odyssey (2026)", None), "Odyssey");
        assert_eq!(strip_year("The Batman 2022", Some("2022")), "The Batman");
        assert_eq!(
            strip_year("Blade Runner 2049", Some("2017")),
            "Blade Runner 2049"
        );
        assert_eq!(strip_year("2012", Some("2012")), "2012");
        assert_eq!(
            strip_original("Vahşinin Kalbi Heart of the Beast", "Heart of the Beast"),
            "Vahşinin Kalbi"
        );
        assert_eq!(
            strip_original(
                "Örümcek-Adam: Yepyeni Bir Gün – Spider-Man: Brand New Day",
                "Spider-Man: Brand New Day"
            ),
            "Örümcek-Adam: Yepyeni Bir Gün"
        );
        assert_eq!(
            strip_original("Kardeş Kardeş (Steps)", "Steps"),
            "Kardeş Kardeş"
        );
        assert_eq!(strip_original("Odyssey", "Odyssey"), "Odyssey");
        assert_eq!(strip_original("Odyssey", ""), "Odyssey");
    }

    #[test]
    fn card_titles_drop_the_year() {
        let html = r#"<div class="listmovie"><div class="movie-box">
            <div class="film-yil"> 2022 </div>
            <div class="poster"><a href="https://drfilmizle.com/filmizle/the-batman-izle/"><img class="lazy" data-src="https://drfilmizle.com/b.jpg" alt="The Batman 2022"></a></div>
            <div class="film-ismi"><a href="https://drfilmizle.com/filmizle/the-batman-izle/">The Batman 2022</a></div>
            </div></div>
            <div class="listmovie"><div class="movie-box">
            <div class="film-yil"> 2026 </div>
            <div class="film-ismi"><a href="/filmizle/orumcek-adam-izle/">Örümcek-Adam: Yepyeni Bir Gün &#8211; Spider-Man: Brand New Day (2026)</a></div>
            </div></div>"#;
        let cards = DrfilmProvider.parse_cards(html);
        assert_eq!(cards.len(), 2);
        assert_eq!(cards[0].title, "The Batman");
        assert_eq!(cards[0].year.as_deref(), Some("2022"));
        assert_eq!(cards[0].poster, "https://drfilmizle.com/b.jpg");
        assert_eq!(cards[1].title, "Örümcek-Adam: Yepyeni Bir Gün");
        assert_eq!(
            cards[1].original_title.as_deref(),
            Some("Spider-Man: Brand New Day")
        );
        assert_eq!(
            cards[1].url,
            "https://drfilmizle.com/filmizle/orumcek-adam-izle/"
        );
    }

    #[tokio::test]
    #[ignore = "canlı site"]
    async fn live_search_and_play() {
        let p = DrfilmProvider;
        let popular = p.get_popular().await;
        assert!(popular.len() >= 20, "popüler: {}", popular.len());
        let found = p.search("batman").await;
        let film = found
            .iter()
            .find(|i| i.url.ends_with("/the-batman-izle/"))
            .expect("arama sonucu yok");
        assert_eq!(film.title, "The Batman");
        let d = p.get_details(&film.url).await.expect("detay yok");
        println!("{} | {:?} | {:?}", d.title, d.original_title, d.year);
        assert_eq!(d.year.as_deref(), Some("2022"));
        assert!(is_abs_url(&d.poster));
        assert!(d
            .description
            .is_some_and(|t| !t.contains("Full HD kalitede")));
        // İki dilli sayfa: dublaj ve altyazılı ayrı kaynak.
        let s = p
            .extract_stream("https://drfilmizle.com/filmizle/odyssey-izle-s2/")
            .await
            .expect("akış yok");
        println!("{:#?}", s.sources);
        assert!(s.sources.len() >= 2);
        assert_eq!(s.sources[0].label, "Türkçe Dublaj");
        let body = net::get_html(&s.stream_url, Some(&s.referer))
            .await
            .expect("çalma listesi yok");
        assert!(body.starts_with("#EXTM3U"));
    }
}
