//! FilmEkseni: film ve dizi.
//!
//! - Arama: `/api/search?q=` JSON döner (film `slug`, dizi `dizi/<slug>`).
//! - Oynatıcı: sayfadaki `videoPlayerData(JSON.parse('…'))` dil başına
//!   (`tr`, `en`, `dual`) bağlantı listesi verir. Her bağlantının base64
//!   `template`'i bir iframe'dir; `{url}` yerine `link` konunca oynatıcı adresi
//!   (eksenload) çıkar. O sayfa JW Player'dır, genel çözücü açar.
//! - Bölümler: `/dizi/<slug>/sezon-N/bolum-M`.

use std::collections::HashSet;

use base64::Engine;
use once_cell::sync::Lazy;
use regex::Regex;
use serde_json::Value;

use super::common::*;
use super::trait_def::MediaProvider;
use crate::models::{EpisodeItem, MediaItem, MediaType, StreamResult};
use crate::net;

const BASE: &str = "https://filmekseni.pro";
const NAME: &str = "FilmEkseni";

static PLAYER_DATA: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"videoPlayerData\(\s*JSON\.parse\('((?:[^'\\]|\\.)*)'\)").unwrap());
static EP_NUMS: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)/sezon-(\d+)/bolum-(\d+)/?$").unwrap());
static IFRAME_SRC: Lazy<Regex> =
    Lazy::new(|| Regex::new(r#"(?i)(?:data-src|src)\s*=\s*["']([^"']+)["']"#).unwrap());

pub struct FilmekseniProvider;

fn item(url: String, title: String, poster: String, kind: MediaType) -> MediaItem {
    MediaItem {
        url,
        title,
        poster,
        provider_name: NAME.into(),
        media_type: kind,
        ..Default::default()
    }
}

fn kind_of(url: &str) -> MediaType {
    if url.contains("/dizi/") {
        MediaType::Series
    } else {
        MediaType::Movie
    }
}

/// `/api/search` cevabı.
fn parse_search(json: &str) -> Vec<MediaItem> {
    let Ok(v) = crate::net::parse_json(json) else {
        return Vec::new();
    };
    v["data"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|r| {
            let slug = r["slug"].as_str()?.trim_matches('/');
            let title = net::clean_title(r["title"].as_str()?);
            if slug.is_empty() || title.is_empty() {
                return None;
            }
            let series = r["contentableType"]
                .as_str()
                .is_some_and(|t| t.contains("Series"))
                || slug.starts_with("dizi/");
            let url = format!("{BASE}/{slug}/");
            let mut it = item(
                url,
                title,
                r["posterUrl"].as_str().unwrap_or("").to_string(),
                if series {
                    MediaType::Series
                } else {
                    MediaType::Movie
                },
            );
            it.year = match &r["releaseYear"] {
                Value::String(s) if !s.is_empty() => Some(s.clone()),
                Value::Number(n) => Some(n.to_string()),
                _ => None,
            };
            it.rating = r["imdbRating"].as_f64().map(|x| format!("{x:.1}"));
            Some(it)
        })
        .collect()
}

/// Ana sayfadaki afiş kartları.
fn parse_popular(html: &str) -> Vec<MediaItem> {
    let d = doc(html);
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for a in d.select(&sel("a[href][class*='group/poster']")) {
        let href = net::absolute_url(&attr(&a, "href"), BASE);
        if !href.starts_with(BASE) || EP_NUMS.is_match(&href) || !seen.insert(href.clone()) {
            continue;
        }
        let img = first(&a, "img");
        let raw = first(&a, "h3")
            .map(|h| text_of(&h))
            .filter(|t| !t.is_empty())
            .or_else(|| img.map(|i| attr(&i, "alt")))
            .unwrap_or_default();
        let title = net::clean_title(&raw);
        if title.is_empty() {
            continue;
        }
        let poster = image_of(img, BASE);
        let kind = kind_of(&href);
        let mut it = item(href, title, poster, kind);
        it.year =
            first(&a, "span[class*='text-gray-300']").and_then(|s| net::extract_year(&text_of(&s)));
        out.push(it);
    }
    out
}

fn parse_details(html: &str, url: &str) -> MediaItem {
    let d = doc(html);
    let title = doc_first(&d, "h1")
        .map(|h| net::clean_title(&text_of(&h)))
        .filter(|t| !t.is_empty())
        .unwrap_or_else(|| NAME.into());
    let mut it = item(url.into(), title, String::new(), kind_of(url));
    // Sayfada og:image yok; afiş ve tarih JSON-LD'de (bölüm sayfasında o da yok).
    let ld = d
        .select(&sel("script[type='application/ld+json']"))
        .filter_map(|s| serde_json::from_str::<Value>(&s.inner_html()).ok())
        .find(|v| v["image"].is_string() || v["dateCreated"].is_string())
        .unwrap_or(Value::Null);
    it.poster = doc_first(&d, "meta[property='og:image']")
        .map(|og| attr(&og, "content"))
        .filter(|p| !p.is_empty())
        .or_else(|| ld["image"].as_str().map(String::from))
        .or_else(|| doc_first(&d, "img[src*='/uploads/posters/']").map(|i| attr(&i, "src")))
        .map(|p| net::absolute_url(&p, url))
        .unwrap_or_default();
    it.year = ld["dateCreated"].as_str().and_then(net::extract_year);
    // "Özet" kutusu gerçek konu; meta description site reklam metni.
    it.description = doc_first(&d, "div[x-ref='content']")
        .map(|c| text_of(&c))
        .filter(|t| !t.is_empty())
        .or_else(|| {
            doc_first(&d, "meta[name='description']")
                .map(|m| net::decode_entities(&attr(&m, "content")))
                .filter(|t| !t.is_empty())
        });
    let mut seen = HashSet::new();
    for a in d.select(&sel("a[href*='/sezon-'][href*='/bolum-']")) {
        let href = net::absolute_url(&attr(&a, "href"), url);
        let Some(m) = EP_NUMS.captures(&href) else {
            continue;
        };
        if !seen.insert(href.clone()) {
            continue;
        }
        let season: u32 = m[1].parse().unwrap_or(1);
        let episode: u32 = m[2].parse().unwrap_or(1);
        it.episodes.push(EpisodeItem {
            title: format!("{season}. Sezon {episode}. Bölüm"),
            url: href,
            season,
            episode,
        });
    }
    it.episodes.sort_by_key(|e| (e.season, e.episode));
    it
}

/// Tek tırnaklı bir JS dizgesinin içini çözer (`"`, `\\`, `\/`, `\'`).
fn js_unquote(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut chars = raw.chars();
    while let Some(c) = chars.next() {
        if c != '\\' {
            out.push(c);
            continue;
        }
        match chars.next() {
            Some('u') => {
                let hex: String = chars.by_ref().take(4).collect();
                if let Some(ch) = u32::from_str_radix(&hex, 16).ok().and_then(char::from_u32) {
                    out.push(ch);
                }
            }
            Some('n') => out.push('\n'),
            Some('t') => out.push('\t'),
            Some(other) => out.push(other),
            None => {}
        }
    }
    out
}

fn lang_label(key: &str) -> &'static str {
    match key {
        "tr" => "Türkçe Dublaj",
        "en" => "Altyazılı",
        "dual" => "Dublaj + Altyazı",
        _ => "Kaynak",
    }
}

/// `(oynatıcı adresi, etiket)` listesi; dublaj önce gelir.
fn player_candidates(html: &str, page: &str) -> Vec<(String, String)> {
    let Some(raw) = PLAYER_DATA.captures(html).map(|c| c[1].to_string()) else {
        return Vec::new();
    };
    let Ok(Value::Object(langs)) = serde_json::from_str::<Value>(&js_unquote(&raw)) else {
        return Vec::new();
    };
    let mut keys: Vec<&String> = langs.keys().collect();
    keys.sort_by_key(|k| match k.as_str() {
        "tr" => 0,
        "dual" => 1,
        "en" => 2,
        _ => 3,
    });
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for key in keys {
        for v in langs[key.as_str()].as_array().into_iter().flatten() {
            let Some(link) = v["link"].as_str().filter(|l| !l.is_empty()) else {
                continue;
            };
            let Some(template) = v["template"]
                .as_str()
                .and_then(|t| base64::engine::general_purpose::STANDARD.decode(t).ok())
                .and_then(|b| String::from_utf8(b).ok())
            else {
                continue;
            };
            let filled = template
                .replace("{url}", link)
                .replace("{slug}", v["service_slug"].as_str().unwrap_or(""));
            let Some(src) = IFRAME_SRC.captures(&filled).map(|c| c[1].to_string()) else {
                continue;
            };
            let quality = v["quality"].as_str().unwrap_or("").trim();
            let label = if quality.is_empty() {
                lang_label(key).to_string()
            } else {
                format!("{} · {quality}", lang_label(key))
            };
            push_embed(&mut out, &mut seen, &src, page, label);
        }
    }
    out
}

#[async_trait::async_trait]
impl MediaProvider for FilmekseniProvider {
    fn id(&self) -> &'static str {
        "filmekseni"
    }
    fn name(&self) -> &'static str {
        NAME
    }
    fn priority(&self) -> u8 {
        2
    }
    fn supports_series(&self) -> bool {
        true
    }

    async fn search(&self, query: &str) -> Vec<MediaItem> {
        let query = query.trim();
        if query.is_empty() {
            return Vec::new();
        }
        let url = format!("{BASE}/api/search?q={}", enc(query));
        match net::get_html(&url, Some(BASE)).await {
            Some(j) => parse_search(&j),
            None => Vec::new(),
        }
    }

    async fn get_popular(&self) -> Vec<MediaItem> {
        // Ana sayfada neredeyse yalnızca film var; diziler kendi listesinden gelir.
        let home_url = format!("{BASE}/");
        let series_url = format!("{BASE}/diziler/");
        let (home, series) = tokio::join!(
            net::get_html(&home_url, None),
            net::get_html(&series_url, Some(BASE))
        );
        let mut seen = HashSet::new();
        home.as_deref()
            .map(parse_popular)
            .unwrap_or_default()
            .into_iter()
            .chain(series.as_deref().map(parse_popular).unwrap_or_default())
            .filter(|i| seen.insert(i.url.clone()))
            .collect()
    }

    async fn get_details(&self, url: &str) -> Option<MediaItem> {
        let html = net::get_html(url, Some(BASE)).await?;
        Some(parse_details(&html, url))
    }

    async fn extract_stream(&self, url: &str) -> Option<StreamResult> {
        let mut page = url.to_string();
        let mut html = net::get_html(&page, Some(BASE)).await?;
        let mut candidates = player_candidates(&html, &page);
        if candidates.is_empty()
            && kind_of(url) == MediaType::Series
            && !crate::matching::is_episode_url(url)
        {
            // Dizi sayfası verildiyse ilk bölüme geç.
            let first_ep = parse_details(&html, url).episodes.into_iter().next()?;
            page = first_ep.url;
            html = net::get_html(&page, Some(url)).await?;
            candidates = player_candidates(&html, &page);
        }
        resolve_candidates(candidates, &page, 6).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const TEMPLATE: &str = "PGlmcmFtZSBjbGFzcz0ie3NsdWd9IiBkYXRhLXNyYz0iLy9la3NlbmxvYWQudG9wL2VwbGF5ZXIve3VybH0iIHNjcm9sbGluZz0ibm8iIGFsbG93ZnVsbHNjcmVlbj0idHJ1ZSI+PC9pZnJhbWU+";

    #[test]
    fn search_json() {
        let json = r#"{"data":[
            {"id":"264","title":"Batman","slug":"hd-batman-izle","contentableType":"App\\Models\\Movie","posterUrl":"https:\/\/filmekseni.pro\/p\/batman.webp","releaseYear":"1989","imdbRating":7.5},
            {"id":"16182","title":"Moon Knight","slug":"dizi\/moon-knight","contentableType":"App\\Models\\TVSeries","posterUrl":"https:\/\/filmekseni.pro\/p\/mk.webp","releaseYear":"2022","imdbRating":7.3},
            {"id":"1","title":"","slug":"bos"}]}"#;
        let items = parse_search(json);
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].url, "https://filmekseni.pro/hd-batman-izle/");
        assert_eq!(items[0].media_type, MediaType::Movie);
        assert_eq!(items[0].year.as_deref(), Some("1989"));
        assert_eq!(items[0].rating.as_deref(), Some("7.5"));
        assert_eq!(items[1].url, "https://filmekseni.pro/dizi/moon-knight/");
        assert_eq!(items[1].media_type, MediaType::Series);
        assert!(parse_search("<html>").is_empty());
    }

    #[test]
    fn player_data_from_page() {
        let html = format!(
            r#"<div x-data="videoPlayerData(JSON.parse('{{"en":[{{"link":"abc123","service_slug":"vip","quality":"HD","template":"{TEMPLATE}","slug":"dizi\\\/x\\\/sezon-1\\\/bolum-1"}}],"tr":[{{"link":"dub9","service_slug":"vip","quality":"","template":"{TEMPLATE}"}}]}}'), 'en', [])">"#
        );
        let c = player_candidates(&html, "https://filmekseni.pro/film/");
        assert_eq!(
            c,
            vec![
                (
                    "https://eksenload.top/eplayer/dub9".to_string(),
                    "Türkçe Dublaj".to_string()
                ),
                (
                    "https://eksenload.top/eplayer/abc123".to_string(),
                    "Altyazılı · HD".to_string()
                ),
            ]
        );
        assert!(player_candidates("<p>yok</p>", BASE).is_empty());
    }

    #[test]
    fn details_and_cards() {
        let html = r#"<html><head><meta property="og:image" content="/p/mk.webp"></head><body>
            <h1>Moon Knight</h1>
            <a href="https://filmekseni.pro/dizi/moon-knight/sezon-1/bolum-2">2</a>
            <a href="https://filmekseni.pro/dizi/moon-knight/sezon-1/bolum-1">1</a>
            <a href="https://filmekseni.pro/dizi/moon-knight/sezon-1/bolum-1">1</a>
            <a href="https://filmekseni.pro/clayface/" class="group/poster block"><img src="https://filmekseni.pro/p/c.webp" alt="Clayface"><h3> Clayface </h3><span class="text-gray-300 text-sm">2026</span></a>
            <a href="https://filmekseni.pro/dizi/moon-knight/" class="group/poster block"><img src="https://filmekseni.pro/p/m.webp" alt="Moon Knight"></a>
            </body></html>"#;
        let it = parse_details(html, "https://filmekseni.pro/dizi/moon-knight/");
        assert_eq!(it.title, "Moon Knight");
        assert_eq!(it.media_type, MediaType::Series);
        assert_eq!(it.poster, "https://filmekseni.pro/p/mk.webp");
        assert_eq!(it.episodes.len(), 2);
        assert_eq!(it.episodes[0].episode, 1);
        let cards = parse_popular(html);
        assert_eq!(cards.len(), 2);
        assert_eq!(cards[0].title, "Clayface");
        assert_eq!(cards[0].year.as_deref(), Some("2026"));
        assert_eq!(cards[1].year, None);
        assert_eq!(cards[0].media_type, MediaType::Movie);
        assert_eq!(cards[1].media_type, MediaType::Series);
    }

    #[test]
    fn details_without_og_image() {
        let html = r#"<html><head><meta name="description" content="Batman izle ⭐️ reklam">
            <script type="application/ld+json">{"@type":"Movie","name":"Batman izle","image":"https://filmekseni.pro/uploads/posters/webp/batman.webp","dateCreated":"1989-06-21"}</script>
            </head><body><h1>Batman</h1>
            <div x-ref="content" class="text-gray-300"> Gotham City&#039;de Bruce Wayne iki hayat sürer. </div>
            </body></html>"#;
        let it = parse_details(html, "https://filmekseni.pro/hd-batman-izle/");
        assert_eq!(it.title, "Batman");
        assert_eq!(it.media_type, MediaType::Movie);
        assert_eq!(
            it.poster,
            "https://filmekseni.pro/uploads/posters/webp/batman.webp"
        );
        assert_eq!(it.year.as_deref(), Some("1989"));
        assert_eq!(
            it.description.as_deref(),
            Some("Gotham City'de Bruce Wayne iki hayat sürer.")
        );
    }

    #[tokio::test]
    #[ignore = "canlı site"]
    async fn live_search_and_play() {
        let found = FilmekseniProvider.search("moon knight").await;
        assert!(!found.is_empty());
        let popular = FilmekseniProvider.get_popular().await;
        let series = popular
            .iter()
            .filter(|i| i.media_type == MediaType::Series)
            .count();
        println!("popüler: {} (dizi {series})", popular.len());
        assert!(popular.len() >= 30 && series >= 10);
        let film = FilmekseniProvider
            .get_details("https://filmekseni.pro/hd-batman-izle/")
            .await
            .expect("detay yok");
        assert!(film.poster.ends_with("batman.webp"), "{}", film.poster);
        assert_eq!(film.year.as_deref(), Some("1989"));
        let show = FilmekseniProvider
            .get_details("https://filmekseni.pro/dizi/fhd-squid-game-izle/")
            .await
            .expect("dizi yok");
        assert!(show.episodes.len() >= 22 && show.episodes.iter().any(|e| e.season == 3));
        let res = FilmekseniProvider
            .extract_stream("https://filmekseni.pro/dizi/moon-knight/sezon-1/bolum-1")
            .await
            .expect("akış yok");
        println!("{:#?}", res.sources);
        let playlist = net::get_html(&res.stream_url, Some(&res.referer))
            .await
            .expect("çalma listesi yok");
        assert!(playlist.starts_with("#EXTM3U"));
        // Film sayfası: tek akışta Türkçe ve orijinal ses.
        let film = FilmekseniProvider
            .extract_stream("https://filmekseni.pro/ev-ajani-2/")
            .await
            .expect("film akışı yok");
        assert!(film.sources[0].label.starts_with("Dublaj + Altyazı"));
    }
}
