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
static SEL_CARD_YEAR: Lazy<Selector> = Lazy::new(|| Selector::parse(".pyear").unwrap());
static SEL_CARD_SCORE: Lazy<Selector> = Lazy::new(|| Selector::parse(".mscore b").unwrap());
static SEL_DESC: Lazy<Selector> = Lazy::new(|| Selector::parse("p#desc").unwrap());
static SEL_YEAR_LINK: Lazy<Selector> =
    Lazy::new(|| Selector::parse(r#".info a[href*="/yapim/"]"#).unwrap());
static SEL_SCORE: Lazy<Selector> = Lazy::new(|| Selector::parse(".info .imdb .score").unwrap());
static SEL_SRCDATA: Lazy<Selector> = Lazy::new(|| Selector::parse("script#kf-srcdata").unwrap());
static IFRAME_SRC_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r#"(?i)<iframe[^>]+src\s*=\s*["']([^"']+)["']"#).unwrap());

fn text_of(el: &ElementRef<'_>) -> String {
    el.text()
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

/// sonfilmizle oynatıcısı akışı oturum çerezine ve tarayıcının video isteği
/// başlıklarına bağlıyor; vekil bunları gönderemediğinden filmin yerine 11 KB'lık
/// "indirilemez.mp4" geliyor. Sahte akış sunmamak için bu kaynak atlanır.
fn is_unplayable(embed_url: &str) -> bool {
    embed_url.contains("sonfilmizle.com/player/")
}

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
            let year = a
                .select(&SEL_CARD_YEAR)
                .next()
                .and_then(|n| net::extract_year(&text_of(&n)))
                .or_else(|| net::extract_year(&raw_title));
            let rating = a
                .select(&SEL_CARD_SCORE)
                .next()
                .map(|n| text_of(&n))
                .filter(|r| r.parse::<f32>().is_ok());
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

    /// `kf-srcdata` girdisinin etiketi: dil, varsa sitenin kendi adı dışındaki sunucu adı.
    fn source_label(lang: &str, name: &str, index: usize) -> String {
        let lower = lang.to_lowercase();
        let language = if lower.contains("dublaj") {
            "Türkçe Dublaj"
        } else if lower.contains("altyaz") {
            "Türkçe Altyazılı"
        } else {
            ""
        };
        let name = name.trim();
        let server = if name.is_empty() || name.eq_ignore_ascii_case("kult") {
            ""
        } else {
            name
        };
        match (language.is_empty(), server.is_empty()) {
            (false, false) => format!("{language} · {server}"),
            (false, true) => language.to_string(),
            (true, false) => server.to_string(),
            (true, true) if index == 1 => "Varsayılan".to_string(),
            (true, true) => format!("Alternatif {index}"),
        }
    }

    fn parse_details(&self, html: &str, url: &str) -> MediaItem {
        let doc = Html::parse_document(html);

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

        // Gövdedeki özet tam; meta description kırpılmış hâli.
        let desc = doc
            .select(&SEL_DESC)
            .next()
            .map(|n| text_of(&n))
            .filter(|s| !s.is_empty())
            .or_else(|| {
                doc.select(&SEL_META_DESC)
                    .next()
                    .and_then(|m| m.value().attr("content"))
                    .map(|c| net::decode_entities(c).trim().to_string())
                    .filter(|s| !s.is_empty())
            });

        let year = doc
            .select(&SEL_YEAR_LINK)
            .next()
            .and_then(|n| net::extract_year(&text_of(&n)))
            .or_else(|| net::extract_year(&raw_h1))
            .or_else(|| net::extract_year(url));
        let rating = doc
            .select(&SEL_SCORE)
            .next()
            .map(|n| text_of(&n))
            .filter(|r| r.parse::<f32>().is_ok());

        MediaItem {
            title,
            original_title: None,
            url: url.to_string(),
            poster,
            year,
            rating,
            description: desc,
            media_type: MediaType::Movie,
            provider_id: self.id().to_string(),
            provider_name: self.name().to_string(),
            episodes: Vec::new(),
            alternate_matches: Vec::new(),
            tmdb_id: None,
        }
    }

    fn collect_embed_candidates(html: &str, page_url: &str) -> Vec<(String, String)> {
        let doc = Html::parse_document(html);
        let mut candidates = Vec::new();
        let mut seen = HashSet::new();
        let mut idx = 0usize;

        // Kaynak düğmelerinin verisi: sayfada yalnız ilk kaynağın iframe'i durur,
        // ötekiler (dublaj/altyazılı, yedek sunucu) bu listeden yüklenir.
        let srcdata = doc
            .select(&SEL_SRCDATA)
            .next()
            .map(|n| n.text().collect::<String>())
            .and_then(|json| serde_json::from_str::<serde_json::Value>(json.trim()).ok());
        for src in srcdata
            .as_ref()
            .and_then(|v| v.as_array())
            .into_iter()
            .flatten()
        {
            let Some(raw_src) = src["html"]
                .as_str()
                .and_then(|h| IFRAME_SRC_RE.captures(h))
                .map(|c| c[1].to_string())
            else {
                continue;
            };
            let embed_url = net::absolute_url(&raw_src, page_url);
            if embed_url.is_empty()
                || net::is_youtube_url(&embed_url)
                || !seen.insert(embed_url.to_ascii_lowercase())
            {
                continue;
            }
            idx += 1;
            let label = Self::source_label(
                src["langLabel"].as_str().unwrap_or(""),
                src["name"].as_str().unwrap_or(""),
                idx,
            );
            candidates.push((embed_url, label));
        }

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
        Some(self.parse_details(&html, url))
    }

    async fn extract_stream(&self, url: &str) -> Option<StreamResult> {
        let html = net::get_html(url, Some(BASE_URL)).await?;
        let mut candidates = Self::collect_embed_candidates(&html, url);
        candidates.retain(|(embed_url, _)| !is_unplayable(embed_url));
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
        let it = KultfilmlerProvider.parse_details(MOVIE, MOVIE_URL);
        assert!(it.title.contains("Underground"), "başlık: {:?}", it.title);
        assert!(is_abs_url(&it.poster), "og:image: {:?}", it.poster);
        assert_eq!(it.year.as_deref(), Some("1995"));
        assert_eq!(it.rating.as_deref(), Some("8.1"));
        let desc = it.description.expect("özet yok");
        assert!(
            desc.starts_with("Karaborsacılar") && desc.len() > 200,
            "{desc}"
        );
        let embeds = KultfilmlerProvider::collect_embed_candidates(MOVIE, MOVIE_URL);
        assert_eq!(embeds.len(), 1, "{embeds:?}");
        assert!(embeds.iter().all(|(u, l)| is_abs_url(u) && !l.is_empty()));
    }

    #[test]
    fn sources_from_srcdata() {
        // Sayfada yalnız ilk kaynağın iframe'i var; ikincisi düğme verisinde.
        let html = r#"<div class="kf-embed"><iframe src="https://a.example/video/1"></iframe></div>
            <script id="kf-srcdata" type="application/json">[
            {"name":"KULT","langLabel":"Altyazılı","html":"\u003Ciframe src=\"https:\/\/a.example\/video\/1\" width=\"100%\"\u003E\u003C\/iframe\u003E"},
            {"name":"Yedek","langLabel":"Dublaj","html":"\u003Ciframe src=\"https:\/\/b.example\/video\/2\"\u003E\u003C\/iframe\u003E"},
            {"name":"Bozuk","langLabel":"","html":""}]</script>"#;
        let embeds = KultfilmlerProvider::collect_embed_candidates(html, MOVIE_URL);
        assert_eq!(
            embeds,
            vec![
                (
                    "https://a.example/video/1".to_string(),
                    "Türkçe Altyazılı".to_string()
                ),
                (
                    "https://b.example/video/2".to_string(),
                    "Türkçe Dublaj · Yedek".to_string()
                ),
            ]
        );
        assert!(is_unplayable(
            "https://sonfilmizle.com/player/player.php?v=abc"
        ));
        assert!(!is_unplayable("https://vidpapi.xyz/video/abc"));
        // "Çok yakında" sayfası: kaynak yok, boş liste.
        assert!(KultfilmlerProvider::collect_embed_candidates(
            r#"<div class="player" id="player"><div class="kf-soon"></div></div>"#,
            MOVIE_URL
        )
        .is_empty());
    }

    #[test]
    fn home_cards_have_year_and_rating() {
        let cards = KultfilmlerProvider.parse_cards(HOME);
        assert!(
            cards.iter().all(|c| c.year.is_some()),
            "kartlarda yıl eksik"
        );
        assert!(cards.iter().any(|c| c.rating.is_some()));
    }

    #[tokio::test]
    #[ignore = "canlı site"]
    async fn live_search_details_and_stream() {
        let p = KultfilmlerProvider;
        let popular = p.get_popular().await;
        assert!(popular.len() >= 10, "popüler: {}", popular.len());
        let found = p.search("underground").await;
        assert!(found.iter().any(|i| i.url == MOVIE_URL), "{found:?}");
        let info = p.get_details(MOVIE_URL).await.expect("ayrıntı yok");
        assert_eq!(info.year.as_deref(), Some("1995"));
        // FirePlayer kaynağı oynar; sonfilmizle kaynağı olan film akış vermez.
        let fire = p.extract_stream(MOVIE_URL).await.expect("akış yok");
        assert!(fire.is_hls && fire.stream_url.contains(".m3u8"));
        assert_eq!(fire.sources[0].label, "Türkçe Altyazılı");
        for url in [MOVIE_URL, popular[0].url.as_str()] {
            let started = std::time::Instant::now();
            let Some(res) = p.extract_stream(url).await else {
                println!("{url}: akış yok ({:?})", started.elapsed());
                continue;
            };
            println!(
                "{url}: {} kaynak, {:?}",
                res.sources.len(),
                started.elapsed()
            );
            for s in &res.sources {
                let resp = net::stream_client()
                    .get(&s.stream_url)
                    .header("Referer", &s.referer)
                    .header("Range", "bytes=0-1023")
                    .send()
                    .await;
                let status = resp.as_ref().map(|r| r.status().as_u16()).unwrap_or(0);
                let len = resp.ok().and_then(|r| r.content_length()).unwrap_or(0);
                println!(
                    "{} | {} | hls={} | alt yazı={} | HTTP {status} ({len} bayt) | {}",
                    s.label,
                    s.quality,
                    s.is_hls,
                    s.subtitles.len(),
                    s.stream_url
                );
            }
        }
    }
}
