//! SinemaIzle: film ve dizi.
//!
//! - Arama: `/arama?q=` sayfası (diziler ve filmler ayrı ızgaralarda).
//! - Oynatıcı: sayfadaki `bx(JSON.parse('[{"i":…,"s":"…"}]'))` her kaynak için
//!   bir kimlik ve imza verir. Bunlar oturum çereziyle ve sayfanın CSRF
//!   belirteciyle `/px`'e gönderilince `{"u": "<gömme adresi>"}` döner
//!   (vidmixi gibi), genel çözücü açar. Çerezler `net`teki kapsamlı depoda
//!   bu site için tutulur.
//! - Bölümler: `/dizi/<ad>/sezon-N/bolum-M`.

use std::collections::HashSet;

use once_cell::sync::Lazy;
use regex::Regex;
use reqwest::header::{ACCEPT, REFERER};
use serde_json::Value;

use super::common::*;
use super::trait_def::MediaProvider;
use crate::models::{EpisodeItem, MediaItem, MediaType, StreamResult};
use crate::net;
use crate::net::ProviderRequest;

const BASE: &str = "https://sinemaizle.org";
const NAME: &str = "SinemaIzle";

static BX_DATA: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"bx\(JSON\.parse\('((?:[^'\\]|\\.)*)'\)").unwrap());
static CSRF: Lazy<Regex> =
    Lazy::new(|| Regex::new(r#"name="csrf-token"\s+content="([^"]+)""#).unwrap());
static EP_NUMS: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)/sezon-(\d+)/bolum-(\d+)/?$").unwrap());
static YEAR_ONLY: Lazy<Regex> = Lazy::new(|| Regex::new(r"^(?:19|20)\d{2}$").unwrap());
static SCORE_ONLY: Lazy<Regex> = Lazy::new(|| Regex::new(r"^\d{1,2}(?:\.\d)?$").unwrap());
// og:title: "Başlangıç - Inception (2010) | HD Film izle"
static OG_ORIGINAL: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"^.+? - (.+?) \((?:19|20)\d{2}\)").unwrap());

pub struct SinemaizleProvider;

fn kind_of(url: &str) -> MediaType {
    if url.contains("/dizi/") {
        MediaType::Series
    } else {
        MediaType::Movie
    }
}

fn item(url: String, title: String, poster: String) -> MediaItem {
    MediaItem {
        media_type: kind_of(&url),
        url,
        title,
        poster,
        provider_name: NAME.into(),
        ..Default::default()
    }
}

/// Afişli film/dizi kartları (arama ve liste sayfaları aynı yapıda).
fn parse_cards(html: &str) -> Vec<MediaItem> {
    let d = doc(html);
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for a in d.select(&sel("a[href*='/film/'], a[href*='/dizi/']")) {
        let href = net::absolute_url(&attr(&a, "href"), BASE);
        if !href.starts_with(BASE) || EP_NUMS.is_match(&href) || href.contains('#') {
            continue;
        }
        let Some(img) = first(&a, "img") else {
            continue;
        };
        let raw = first(&a, "p")
            .map(|p| text_of(&p))
            .filter(|t| !t.is_empty())
            .unwrap_or_else(|| attr(&img, "alt"));
        let title = net::clean_title(&raw);
        if title.is_empty() || !seen.insert(href.clone()) {
            continue;
        }
        let poster = net::get_image_src(&img, BASE);
        let mut it = item(href, title, poster);
        // Yıl ve IMDb puanı sınıfsız span'lerde: "2010", "8.8".
        for span in a.select(&sel("span")) {
            let t = text_of(&span);
            if it.year.is_none() && YEAR_ONLY.is_match(&t) {
                it.year = Some(t);
            } else if it.rating.is_none() && SCORE_ONLY.is_match(&t) {
                it.rating = Some(t);
            }
        }
        out.push(it);
    }
    out
}

fn parse_details(html: &str, url: &str) -> MediaItem {
    let d = doc(html);
    // h1: "<a>Başlangıç</a> <span>(2010)</span>"
    let h1 = doc_first(&d, "h1").map(|h| text_of(&h)).unwrap_or_default();
    let year = net::extract_year(&h1);
    let title = doc_first(&d, "h1 a")
        .map(|a| text_of(&a))
        .or_else(|| {
            let cut = year.as_ref().and_then(|y| h1.rfind(&format!("({y})")));
            Some(h1[..cut.unwrap_or(h1.len())].to_string())
        })
        .map(|t| net::clean_title(&t))
        .filter(|t| !t.is_empty())
        .unwrap_or_else(|| NAME.into());
    let mut it = item(url.into(), title, String::new());
    it.year = year;
    it.original_title = doc_first(&d, "meta[property='og:title']")
        .map(|m| net::decode_entities(&attr(&m, "content")))
        .and_then(|t| Some(OG_ORIGINAL.captures(&t)?[1].trim().to_string()))
        .filter(|t| !t.is_empty() && *t != it.title);
    if let Some(og) = doc_first(&d, "meta[property='og:image']") {
        it.poster = net::absolute_url(&attr(&og, "content"), url);
    }
    if let Some(desc) = doc_first(&d, "meta[name='description']") {
        let t = attr(&desc, "content");
        if !t.is_empty() {
            it.description = Some(net::decode_entities(&t));
        }
    }
    let mut seen = HashSet::new();
    for a in d.select(&sel("a[href*='/sezon-'][href*='/bolum-']")) {
        let href = net::absolute_url(&attr(&a, "href"), url);
        let Some(m) = EP_NUMS.captures(&href) else {
            continue;
        };
        let season: u32 = m[1].parse().unwrap_or(1);
        let episode: u32 = m[2].parse().unwrap_or(1);
        if !seen.insert((season, episode)) {
            continue;
        }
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

/// `(kimlik, imza)` çiftleri ve CSRF belirteci.
fn player_keys(html: &str) -> (Vec<(u64, String)>, Option<String>) {
    let csrf = CSRF.captures(html).map(|c| c[1].to_string());
    let Some(raw) = BX_DATA.captures(html).map(|c| c[1].to_string()) else {
        return (Vec::new(), csrf);
    };
    let json = net::decode_js_escapes(&raw);
    let keys = crate::net::parse_json(&json)
        .ok()
        .and_then(|v| v.as_array().cloned())
        .unwrap_or_default()
        .iter()
        .filter_map(|k| Some((k["i"].as_u64()?, k["s"].as_str()?.to_string())))
        .collect();
    (keys, csrf)
}

/// `/px` cevabındaki gömme adresi.
fn embed_from_px(json: &str) -> Option<String> {
    let v: Value = crate::net::parse_json(json).ok()?;
    let u = v["u"].as_str()?.trim();
    u.starts_with("http").then(|| u.to_string())
}

async fn ask_px(page: &str, csrf: &str, id: u64, sig: &str) -> Option<String> {
    let res = net::client()
        .post(format!("{BASE}/px"))
        .header("X-CSRF-TOKEN", csrf)
        .header("X-Requested-With", "XMLHttpRequest")
        .header(ACCEPT, "application/json")
        .header(REFERER, page)
        .form(&[("i", id.to_string()), ("s", sig.to_string())])
        .send_site()
        .await
        .ok()?;
    if !res.status().is_success() {
        return None;
    }
    embed_from_px(&res.text().await.ok()?)
}

#[async_trait::async_trait]
impl MediaProvider for SinemaizleProvider {
    fn id(&self) -> &'static str {
        "sinemaizle"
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
        match net::get_html(&format!("{BASE}/arama?q={}", enc(query)), Some(BASE)).await {
            Some(h) => parse_cards(&h),
            None => Vec::new(),
        }
    }

    async fn get_popular(&self) -> Vec<MediaItem> {
        match net::get_html(&format!("{BASE}/film"), None).await {
            Some(h) => parse_cards(&h),
            None => Vec::new(),
        }
    }

    async fn get_details(&self, url: &str) -> Option<MediaItem> {
        let html = net::get_html(url, Some(BASE)).await?;
        Some(parse_details(&html, url))
    }

    async fn extract_stream(&self, url: &str) -> Option<StreamResult> {
        let mut page = url.to_string();
        let mut html = net::get_html(&page, Some(BASE)).await?;
        if kind_of(url) == MediaType::Series && !EP_NUMS.is_match(url) {
            let first_ep = parse_details(&html, url).episodes.into_iter().next()?;
            page = first_ep.url;
            html = net::get_html(&page, Some(url)).await?;
        }
        let (keys, csrf) = player_keys(&html);
        let csrf = csrf?;
        let mut candidates = Vec::new();
        let mut seen = HashSet::new();
        // Kaynaklar aynı oturumda tek tek soruluyor.
        for (id, sig) in keys.into_iter().take(4) {
            if let Some(embed) = ask_px(&page, &csrf, id, &sig).await {
                push_embed(&mut candidates, &mut seen, &embed, &page, NAME);
            }
        }
        resolve_candidates(candidates, &page, 4).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keys_from_page() {
        let html = r#"<meta name="csrf-token" content="tok123">
            <div x-data="bx(JSON.parse('[{"i":13202,"s":"249534.0a97de"},{"i":7,"s":"1.ff"}]'))">"#;
        let (keys, csrf) = player_keys(html);
        assert_eq!(csrf.as_deref(), Some("tok123"));
        assert_eq!(
            keys,
            vec![
                (13202, "249534.0a97de".to_string()),
                (7, "1.ff".to_string())
            ]
        );
        assert!(player_keys("<p>yok</p>").0.is_empty());
        assert_eq!(
            embed_from_px(r#"{"u":"https:\/\/vidmixi.com\/embed\/abc","pr":[]}"#).as_deref(),
            Some("https://vidmixi.com/embed/abc")
        );
        assert!(embed_from_px(r#"{"message":""}"#).is_none());
    }

    #[test]
    fn cards_and_details() {
        let html = r#"<html><head><meta property="og:image" content="https://img.sinemaizle.org/p.webp"></head><body>
            <h1><a href="https://sinemaizle.org/dizi/breaking-bad">Breaking Bad</a> <span> (2008)</span></h1>
            <a href="https://sinemaizle.org/dizi/breaking-bad" class="group block"><img src="https://img.sinemaizle.org/dizi/poster/bb.webp" alt="Breaking Bad"><span><svg></svg> 9.5 </span><p>Breaking Bad</p><span>2008</span><span>1080p</span></a>
            <a href="https://sinemaizle.org/film/baslangic-izle" class="group block"><img src="https://img.sinemaizle.org/film/b.webp" alt="Başlangıç"></a>
            <a href="https://sinemaizle.org/film/baslangic-izle">Başlangıç</a>
            <a href="https://sinemaizle.org/dizi/breaking-bad/sezon-1/bolum-2">2</a>
            <a href="https://sinemaizle.org/dizi/breaking-bad/sezon-1/bolum-1">1</a>
            <a href="https://sinemaizle.org/dizi/breaking-bad/sezon-2/bolum-1">1</a>
            </body></html>"#;
        let cards = parse_cards(html);
        assert_eq!(cards.len(), 2);
        assert_eq!(cards[0].media_type, MediaType::Series);
        assert_eq!(cards[0].year.as_deref(), Some("2008"));
        assert_eq!(cards[0].rating.as_deref(), Some("9.5"));
        assert_eq!(cards[1].year, None);
        assert_eq!(cards[1].title, "Başlangıç");
        assert_eq!(cards[1].media_type, MediaType::Movie);
        let it = parse_details(html, "https://sinemaizle.org/dizi/breaking-bad");
        assert_eq!(it.title, "Breaking Bad");
        assert_eq!(it.year.as_deref(), Some("2008"));
        assert_eq!(it.original_title, None);
        let movie = parse_details(
            r#"<meta property="og:title" content="Başlangıç - Inception (2010) | HD Film izle">
               <h1>Başlangıç (2010)</h1>"#,
            "https://sinemaizle.org/film/baslangic-izle",
        );
        assert_eq!(movie.title, "Başlangıç");
        assert_eq!(movie.original_title.as_deref(), Some("Inception"));
        assert_eq!(it.episodes.len(), 3);
        assert_eq!((it.episodes[2].season, it.episodes[2].episode), (2, 1));
    }

    #[tokio::test]
    #[ignore = "canlı site"]
    async fn live_movie_and_episode() {
        let found = SinemaizleProvider.search("inception").await;
        assert!(!found.is_empty());
        assert!(found[0].year.is_some() && found[0].rating.is_some());
        let popular = SinemaizleProvider.get_popular().await;
        assert!(popular.len() >= 20, "popüler: {}", popular.len());
        let info = SinemaizleProvider
            .get_details("https://sinemaizle.org/film/baslangic-izle")
            .await
            .expect("ayrıntı yok");
        assert_eq!(
            (info.title.as_str(), info.year.as_deref()),
            ("Başlangıç", Some("2010"))
        );
        for url in [
            "https://sinemaizle.org/film/baslangic-izle",
            "https://sinemaizle.org/dizi/breaking-bad/sezon-1/bolum-1",
        ] {
            let res = SinemaizleProvider
                .extract_stream(url)
                .await
                .expect("akış yok");
            println!("{url}: {:#?}", res.sources);
        }
    }
}
