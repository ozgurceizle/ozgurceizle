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

// jetfilmizle.eu artık buraya yönleniyor; JetPlayer POST'u yönlendirmeyle çalışmaz.
const BASE_URL: &str = "https://jetfilmizle.uk";
/// Dil başına en fazla bu kadar çalışan kaynak listelenir.
const MAX_PER_LANGUAGE: usize = 4;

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

static SEL_CARD_YEAR: Lazy<Selector> = Lazy::new(|| Selector::parse(".fc-year").unwrap());
static SEL_CARD_IMDB: Lazy<Selector> = Lazy::new(|| Selector::parse(".fc-rating--imdb").unwrap());
static SEL_CARD_DESC: Lazy<Selector> = Lazy::new(|| Selector::parse(".fc-desc").unwrap());
static SEL_CARD_ORIG: Lazy<Selector> = Lazy::new(|| Selector::parse(".fc-orig").unwrap());
static SEL_ORIGINAL_NAME: Lazy<Selector> =
    Lazy::new(|| Selector::parse("h1 .original-name").unwrap());
static SEL_DESCRIPTION: Lazy<Selector> =
    Lazy::new(|| Selector::parse(".film-description .description-text").unwrap());
static SEL_OG_DESC: Lazy<Selector> =
    Lazy::new(|| Selector::parse(r#"meta[property="og:description"]"#).unwrap());
static SEL_PLAYER_DATA: Lazy<Selector> =
    Lazy::new(|| Selector::parse("[data-film-year], [data-film-poster]").unwrap());
static SEL_SOURCE_BTN: Lazy<Selector> =
    Lazy::new(|| Selector::parse("[data-source-index][data-player-type]").unwrap());

static IFRAME_SRC_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r#"(?i)<iframe[^>]+src=['"]([^'"]+)['"]"#).unwrap());
static FILM_PATH_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"/film/[^/?#]+/?$").unwrap());

/// JetPlayer'daki bir kaynak düğmesi.
#[derive(Debug, Clone, PartialEq, Eq)]
struct PlayerSource {
    player_type: String,
    index: u32,
    name: String,
}

fn text_of(el: &scraper::ElementRef<'_>) -> String {
    el.text()
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn language_label(player_type: &str) -> &'static str {
    match player_type {
        "dublaj" => "Türkçe Dublaj",
        "altyazili" => "Türkçe Altyazılı",
        _ => "Alternatif",
    }
}

/// Eski alan adlarıyla (.eu, .app) kayıtlı adresleri güncel siteye taşır.
fn on_base(url: &str) -> String {
    match url::Url::parse(url) {
        Ok(u) if u.host_str().is_some_and(|h| h.contains("jetfilmizle.")) => {
            format!("{BASE_URL}{}", u.path())
        }
        _ => url.to_string(),
    }
}

/// Sayfadaki kaynak düğmeleri; düğme yoksa her dilin ilk kaynağı denenir.
fn player_sources(doc: &Html) -> Vec<PlayerSource> {
    let mut seen = HashSet::new();
    let mut out: Vec<PlayerSource> = doc
        .select(&SEL_SOURCE_BTN)
        .filter_map(|b| {
            let player_type = b.value().attr("data-player-type")?.trim().to_string();
            let index: u32 = b.value().attr("data-source-index")?.trim().parse().ok()?;
            if player_type.is_empty() || !seen.insert((player_type.clone(), index)) {
                return None;
            }
            Some(PlayerSource {
                player_type,
                index,
                name: text_of(&b),
            })
        })
        .collect();
    if out.is_empty() {
        out = ["dublaj", "altyazili", "genel"]
            .iter()
            .map(|t| PlayerSource {
                player_type: t.to_string(),
                index: 0,
                name: String::new(),
            })
            .collect();
    }
    out
}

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
            // `/film/<ad>/fragman` gibi alt sayfalar film değildir.
            if href.is_empty()
                || !FILM_PATH_RE.is_match(&href)
                || seen.contains(&href.to_ascii_lowercase())
            {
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

            let part = |sel: &Selector| {
                a.select(sel)
                    .next()
                    .map(|n| text_of(&n))
                    .filter(|t| !t.is_empty())
            };
            let year = part(&SEL_CARD_YEAR)
                .and_then(|t| net::extract_year(&t))
                .or_else(|| net::extract_year(&raw_title));
            let original_title = part(&SEL_CARD_ORIG).filter(|t| *t != title);
            results.push(MediaItem {
                title,
                original_title,
                url: href,
                poster,
                year,
                rating: part(&SEL_CARD_IMDB).filter(|r| r.parse::<f32>().is_ok()),
                description: part(&SEL_CARD_DESC),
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

    fn parse_details(&self, html: &str, url: &str) -> MediaItem {
        let doc = Html::parse_document(html);
        let content = |sel: &Selector| {
            doc.select(sel)
                .next()
                .and_then(|m| m.value().attr("content"))
                .map(|c| net::decode_entities(c).trim().to_string())
                .filter(|s| !s.is_empty())
        };

        let h1 = doc.select(&SEL_H1).next();
        let original_title = doc
            .select(&SEL_ORIGINAL_NAME)
            .next()
            .map(|n| text_of(&n))
            .filter(|t| !t.is_empty());
        // h1: "Gece Devriyesi izle (2025) <span>Night Patrol</span>"
        let raw_h1 = h1.map(|n| text_of(&n)).unwrap_or_default();
        let mut title = net::clean_title(&raw_h1);
        if title.is_empty() {
            title = "Film".to_string();
        }

        let player = doc.select(&SEL_PLAYER_DATA).next();
        let data = |name: &str| {
            player
                .and_then(|p| p.value().attr(name))
                .map(str::trim)
                .filter(|v| !v.is_empty())
        };
        // og:image yatay kapak görseli; afiş oynatıcı kutusunda (küçük boyu) duruyor.
        let poster = data("data-film-poster")
            .map(|p| net::absolute_url(&p.replace("-poster-tiny.", "-poster-medium."), url))
            .filter(|p| !p.is_empty())
            .or_else(|| content(&SEL_OG_IMG).map(|c| net::absolute_url(&c, url)))
            .unwrap_or_default();

        // meta description SEO kalıbı; gerçek özet sayfa gövdesinde.
        let description = doc
            .select(&SEL_DESCRIPTION)
            .next()
            .map(|n| text_of(&n))
            .filter(|t| !t.is_empty())
            .or_else(|| content(&SEL_OG_DESC))
            .or_else(|| content(&SEL_META_DESC));

        let year = data("data-film-year")
            .and_then(net::extract_year)
            .or_else(|| net::extract_year(&raw_h1))
            .or_else(|| net::extract_year(url));

        MediaItem {
            title,
            original_title,
            url: url.to_string(),
            poster,
            year,
            rating: data("data-film-rating")
                .filter(|r| r.parse::<f32>().is_ok_and(|v| v > 0.0))
                .map(str::to_string),
            description,
            media_type: MediaType::Movie,
            provider_id: self.id().to_string(),
            provider_name: self.name().to_string(),
            episodes: Vec::new(),
            alternate_matches: Vec::new(),
            tmdb_id: None,
        }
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
            // Sitenin kendi kaynak adı ("Vip", "OPlay") varsa ek gerekmez.
            && !label.contains(" · ")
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

    /// Bir kaynak düğmesinin gömme adresini JetPlayer'dan alır.
    async fn jetplayer_embed(
        film_id: &str,
        source: &PlayerSource,
        page_url: &str,
    ) -> Option<String> {
        let index = source.index.to_string();
        let form = [
            ("film_id", film_id),
            ("source_index", index.as_str()),
            ("player_type", source.player_type.as_str()),
        ];
        let body = tokio::time::timeout(
            Duration::from_secs(8),
            net::post_form(&jetplayer_api_url(), &form, Some(page_url)),
        )
        .await
        .ok()??;
        let embed_url = net::absolute_url(&IFRAME_SRC_RE.captures(&body)?[1], BASE_URL);
        (!embed_url.is_empty() && !net::is_youtube_url(&embed_url)).then_some(embed_url)
    }

    /// Bütün düğmeleri aynı anda sorar, çıkan gömmeleri aynı anda çözer.
    async fn resolve_jetplayer(
        film_id: &str,
        sources: Vec<PlayerSource>,
        page_url: &str,
    ) -> Vec<StreamVariant> {
        let embeds = join_all(
            sources
                .iter()
                .take(16)
                .map(|s| Self::jetplayer_embed(film_id, s, page_url)),
        )
        .await;

        let mut seen_embeds = HashSet::new();
        let tasks = sources
            .iter()
            .zip(embeds)
            .filter_map(|(source, embed)| {
                let embed = embed?;
                if !seen_embeds.insert(embed.to_ascii_lowercase()) {
                    return None;
                }
                let language = language_label(&source.player_type);
                let label = if source.name.is_empty() {
                    language.to_string()
                } else {
                    format!("{language} · {}", source.name)
                };
                let player_type = source.player_type.clone();
                Some(async move {
                    let variant = tokio::time::timeout(
                        Duration::from_secs(12),
                        Self::resolve_embed_variant(&embed, label, BASE_URL),
                    )
                    .await
                    .ok()??;
                    Some((player_type, variant))
                })
            })
            .collect::<Vec<_>>();

        let mut per_language: std::collections::HashMap<String, usize> = Default::default();
        let mut found = Vec::new();
        for (player_type, variant) in join_all(tasks).await.into_iter().flatten() {
            let count = per_language.entry(player_type).or_default();
            if *count < MAX_PER_LANGUAGE {
                *count += 1;
                found.push(variant);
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
        let url = on_base(url);
        let html = net::get_html(&url, Some(BASE_URL)).await?;
        Some(self.parse_details(&html, &url))
    }

    async fn extract_stream(&self, url: &str) -> Option<StreamResult> {
        let url = on_base(url);
        let url = url.as_str();
        let html = net::get_html(url, Some(BASE_URL)).await?;

        let (film_id, sources, fallback_iframes) = {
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
            (film_id, player_sources(&doc), iframes)
        };

        let mut variants = Vec::new();
        let mut seen_urls = HashSet::new();

        if !film_id.is_empty() {
            for v in Self::resolve_jetplayer(&film_id, sources, url).await {
                if !v.stream_url.is_empty() && seen_urls.insert(v.stream_url.to_ascii_lowercase()) {
                    variants.push(v);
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
        assert!(cards.iter().all(|c| !c.url.ends_with("/fragman")));
        let with_year = cards.iter().filter(|c| c.year.is_some()).count();
        assert_eq!(with_year, cards.len(), "kartlarda yıl eksik");
        assert!(cards.iter().any(|c| c.rating.is_some()));
        assert!(cards.iter().any(|c| c.description.is_some()));
    }

    #[test]
    fn movie_page() {
        let it = JetfilmProvider.parse_details(MOVIE, "https://jetfilmizle.uk/film/ali-g-who-iz-i");
        assert!(it.title.contains("Ali G"), "başlık: {:?}", it.title);
        assert_eq!(it.year.as_deref(), Some("2026"));
        assert_eq!(it.rating.as_deref(), Some("6.1"));
        assert!(it.poster.ends_with("ali-g-who-iz-i-poster-medium.webp"));
        let desc = it.description.expect("özet yok");
        assert!(desc.len() > 80 && !desc.contains("1080p izle"), "{desc}");

        let d = Html::parse_document(MOVIE);
        let film_id = d
            .select(&SEL_FILM_ID)
            .next()
            .and_then(|e| e.value().attr("value"))
            .unwrap_or("");
        assert!(!film_id.trim().is_empty(), "no film_id input");
        let sources = player_sources(&d);
        assert!(sources.len() >= 2, "{sources:?}");
        assert!(sources
            .iter()
            .all(|s| !s.name.is_empty() && !s.player_type.is_empty()));
        assert_eq!(sources[0].index, 0);
    }

    #[test]
    fn sources_without_buttons_and_old_domains() {
        let d = Html::parse_document("<input name=\"film_id\" value=\"1\">");
        let types: Vec<_> = player_sources(&d)
            .into_iter()
            .map(|s| s.player_type)
            .collect();
        assert_eq!(types, ["dublaj", "altyazili", "genel"]);
        assert_eq!(jetplayer_api_url(), "https://jetfilmizle.uk/jetplayer");
        assert_eq!(
            on_base("https://jetfilmizle.eu/film/ali-g-who-iz-i"),
            "https://jetfilmizle.uk/film/ali-g-who-iz-i"
        );
        assert_eq!(
            on_base("https://ornek.com/film/x"),
            "https://ornek.com/film/x"
        );
    }

    /// Canlı: eski alan adıyla verilen film iki dilde, adlı kaynaklarla açılıyor.
    #[tokio::test]
    #[ignore = "canlı site"]
    async fn live_movie_plays() {
        let p = JetfilmProvider;
        let popular = p.get_popular().await;
        assert!(popular.len() >= 20, "popüler: {}", popular.len());
        let found = p.search("batman").await;
        assert!(found.iter().any(|i| i.title.contains("Batman")));
        let started = std::time::Instant::now();
        let res = p
            .extract_stream("https://jetfilmizle.eu/film/gece-devriyesi")
            .await
            .expect("akış yok");
        println!("{} kaynak, {:?}", res.sources.len(), started.elapsed());
        for s in &res.sources {
            let status = net::stream_client()
                .get(&s.stream_url)
                .header("Referer", &s.referer)
                .header("Range", "bytes=0-1023")
                .send()
                .await
                .map(|r| r.status().as_u16())
                .unwrap_or(0);
            println!(
                "{} | {} | hls={} | alt yazı={} | HTTP {status}",
                s.label,
                s.quality,
                s.is_hls,
                s.subtitles.len()
            );
        }
        assert!(res.sources.iter().any(|s| s.label.contains("Dublaj")));
        assert!(res.sources.iter().any(|s| s.label.contains("Altyazılı")));
    }
}
