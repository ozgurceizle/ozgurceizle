//! BelgeselX: Türkçe dublaj belgesel dizileri.
//!
//! - Sitenin kendi araması Google'a gider; arama burada site haritasındaki
//!   dizi adresleri (`/belgeseldizi/<ad>`) üzerinde yapılır, en iyi
//!   eşleşmelerin sayfası okunup ad ve afiş alınır.
//! - Popüler liste ana sayfa ile "Haftanın Trendleri" sayfasının birleşimidir.
//! - Dizi sayfasında `meta description` 155 harfte kesilir; tam özet
//!   `<!-- Açıklama Kısmı -->` yorumundan sonraki paragraftadır.
//! - Bölüm sayfası her bölüm için `diziGetir('<id>','<k1>','<k2>','<k3>',…)`
//!   çağırır; `k` değerleri `srcMap` ile `/video/data/<ad>.php?id=&sira=`
//!   oynatıcılarına çevrilir. Bunlardan biri JW Player `sources` listesi
//!   (doğrudan MP4, Referer gönderilmemeli), ötekiler Drive/OK.ru gömmesidir.

use std::collections::{HashMap, HashSet};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use futures::future::join_all;
use once_cell::sync::Lazy;
use regex::Regex;

use super::common::*;
use super::trait_def::MediaProvider;
use crate::models::{EpisodeItem, MediaItem, MediaType, StreamResult, StreamVariant};
use crate::net;

const BASE: &str = "https://belgeselx.com";
const NAME: &str = "BelgeselX";
const SITEMAP_TTL: Duration = Duration::from_secs(6 * 60 * 60);
const SEARCH_PAGES: usize = 8;

static SERIES_LOC: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"<loc>\s*(https://[^<\s]+/belgeseldizi/([a-z0-9-]+))\s*</loc>").unwrap()
});
static EP_SE: Lazy<Regex> = Lazy::new(|| Regex::new(r"S(\d+)\s*·\s*B(\d+)").unwrap());
static BOLUM_ID: Lazy<Regex> = Lazy::new(|| Regex::new(r"[?&]bolum=(\d+)").unwrap());
static DIZI_GETIR: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"diziGetir\('(\d+)'\s*,\s*'(\d*)'\s*,\s*'(\d*)'\s*,\s*'(\d*)'").unwrap()
});
static SRC_MAP: Lazy<Regex> = Lazy::new(|| Regex::new(r"var\s+srcMap\s*=\s*\{([^}]*)\}").unwrap());
static SRC_PAIR: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"'(\d+)'\s*:\s*'([A-Za-z0-9_-]+)'").unwrap());
static JW_SOURCE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(
        r#"\{\s*file\s*:\s*"([^"]+)"\s*,\s*label\s*:\s*"([^"]*)"\s*,\s*type\s*:\s*"([^"]*)""#,
    )
    .unwrap()
});
static FULL_DESC: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?s)<!--\s*Açıklama Kısmı\s*-->\s*<p[^>]*>(.*?)</p>").unwrap());
static HTML_TAG: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?s)<[^>]*>").unwrap());
static IFRAME: Lazy<Regex> =
    Lazy::new(|| Regex::new(r#"(?i)<iframe[^>]*\ssrc\s*=\s*["']([^"']+)["']"#).unwrap());

/// Site haritasındaki dizi adları ve ne zaman okundukları.
type SlugCache = Option<(Instant, Vec<String>)>;
static SITEMAP: Lazy<Mutex<SlugCache>> = Lazy::new(|| Mutex::new(None));

pub struct BelgeselxProvider;

/// Türkçe büyük harfli başlığı ("TARİHE YAKINDAN BAKIŞ") başlık düzenine çevirir.
fn title_case(raw: &str) -> String {
    let raw = net::decode_entities(raw);
    let lower: String = raw
        .chars()
        .map(|c| match c {
            'I' => "ı".to_string(),
            'İ' => "i".to_string(),
            c => c.to_lowercase().collect(),
        })
        .collect();
    lower
        .split_whitespace()
        .map(|w| {
            let mut cs = w.chars();
            match cs.next() {
                Some('i') => format!("İ{}", cs.as_str()),
                Some('ı') => format!("I{}", cs.as_str()),
                Some(c) => c.to_uppercase().collect::<String>() + cs.as_str(),
                None => String::new(),
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

/// Aramada karşılaştırma için: küçük harf, Türkçe harfler ASCII.
fn fold(s: &str) -> String {
    s.chars()
        .flat_map(|c| match c {
            'ç' | 'Ç' => vec!['c'],
            'ğ' | 'Ğ' => vec!['g'],
            'ı' | 'I' | 'İ' | 'i' => vec!['i'],
            'ö' | 'Ö' => vec!['o'],
            'ş' | 'Ş' => vec!['s'],
            'ü' | 'Ü' => vec!['u'],
            c if c.is_alphanumeric() => c.to_lowercase().collect(),
            _ => vec![' '],
        })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn parse_sitemap(xml: &str) -> Vec<String> {
    let mut seen = HashSet::new();
    SERIES_LOC
        .captures_iter(xml)
        .filter(|c| seen.insert(c[2].to_string()))
        .map(|c| c[2].to_string())
        .collect()
}

/// Sorgunun bütün kelimelerini içeren adlar; tam eşleşme ve kısa ad önce.
fn rank_slugs(slugs: &[String], query: &str) -> Vec<String> {
    let q = fold(query);
    let words: Vec<&str> = q.split(' ').filter(|w| !w.is_empty()).collect();
    if words.is_empty() {
        return Vec::new();
    }
    let mut hits: Vec<(u8, usize, &String)> = slugs
        .iter()
        .filter_map(|s| {
            let name = s.replace('-', " ");
            let toks: Vec<&str> = name.split(' ').collect();
            if !words.iter().all(|w| toks.iter().any(|t| t.starts_with(w))) {
                return None;
            }
            let exact = if name == q {
                0
            } else if name.starts_with(&q) {
                1
            } else {
                2
            };
            Some((exact, name.len(), s))
        })
        .collect();
    hits.sort();
    hits.into_iter().map(|(_, _, s)| s.clone()).collect()
}

async fn sitemap_slugs() -> Vec<String> {
    if let Ok(g) = SITEMAP.lock() {
        if let Some((at, list)) = g.as_ref() {
            if at.elapsed() < SITEMAP_TTL {
                return list.clone();
            }
        }
    }
    let Some(xml) = net::get_html(&format!("{BASE}/sitemap.xml"), None).await else {
        return Vec::new();
    };
    let list = parse_sitemap(&xml);
    if !list.is_empty() {
        if let Ok(mut g) = SITEMAP.lock() {
            *g = Some((Instant::now(), list.clone()));
        }
    }
    list
}

fn series_item(url: String, title: String, poster: String) -> MediaItem {
    MediaItem {
        url,
        title,
        poster,
        media_type: MediaType::Series,
        provider_name: NAME.into(),
        ..Default::default()
    }
}

fn parse_popular(html: &str) -> Vec<MediaItem> {
    let d = doc(html);
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for a in d.select(&sel("a[href*='/belgeseldizi/']")) {
        let href = net::absolute_url(&attr(&a, "href"), BASE);
        let Some(img) = first(&a, "img") else {
            continue;
        };
        if !seen.insert(href.clone()) {
            continue;
        }
        let title = title_case(&attr(&img, "alt"));
        if title.is_empty() {
            continue;
        }
        let poster = net::get_image_src(&img, BASE);
        out.push(series_item(href, title, poster));
    }
    out
}

fn parse_details(html: &str, url: &str) -> MediaItem {
    let d = doc(html);
    let title = doc_first(&d, "h1")
        .map(|h| title_case(&text_of(&h)))
        .filter(|t| !t.is_empty())
        .unwrap_or_else(|| NAME.into());
    let mut item = series_item(url.into(), title, String::new());
    if let Some(og) = doc_first(&d, "meta[property='og:image']") {
        item.poster = net::absolute_url(&attr(&og, "content"), url);
    }
    if let Some(desc) = doc_first(&d, "meta[name='description']") {
        let t = attr(&desc, "content");
        if !t.is_empty() {
            item.description = Some(net::decode_entities(&t));
        }
    }
    if let Some(full) = full_description(html) {
        let short = item.description.as_deref().map_or(0, |s| s.chars().count());
        if full.chars().count() > short {
            item.description = Some(full);
        }
    }
    let mut seen = HashSet::new();
    for a in d.select(&sel("a.px-ep-card[href*='bolum=']")) {
        let href = net::absolute_url(&attr(&a, "href"), url);
        let text = text_of(&a);
        let Some(m) = EP_SE.captures(&text) else {
            continue;
        };
        let season: u32 = m[1].parse().unwrap_or(1);
        let episode: u32 = m[2].parse().unwrap_or(1);
        if season == 0 || episode == 0 || !seen.insert((season, episode)) {
            continue;
        }
        let name = first(&a, ".px-ep-title")
            .map(|t| text_of(&t))
            .filter(|t| !t.is_empty())
            .unwrap_or_else(|| format!("{season}. Sezon {episode}. Bölüm"));
        item.episodes.push(EpisodeItem {
            title: name,
            url: href,
            season,
            episode,
        });
    }
    item.episodes.sort_by_key(|e| (e.season, e.episode));
    item
}

/// Sayfadaki kesilmemiş özet.
fn full_description(html: &str) -> Option<String> {
    let raw = FULL_DESC.captures(html)?.get(1)?.as_str();
    let text = net::decode_entities(&HTML_TAG.replace_all(raw, " "));
    let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
    (!text.is_empty()).then_some(text)
}

/// Sırayı koruyarak birleştirir; aynı dizi bir kez.
fn merge_cards(lists: Vec<Vec<MediaItem>>) -> Vec<MediaItem> {
    let mut seen = HashSet::new();
    lists
        .into_iter()
        .flatten()
        .filter(|i| seen.insert(i.url.trim_end_matches('/').to_ascii_lowercase()))
        .collect()
}

/// Bölüm sayfasından oynatıcı adresleri (sırayla 1, 2, 3).
fn player_urls(html: &str, page: &str) -> Vec<String> {
    let mut map: HashMap<String, String> = [
        ("0", "new5"),
        ("2", "new1"),
        ("5", "new4"),
        ("3", "new2"),
        ("4", "new3"),
        ("6", "new6"),
    ]
    .into_iter()
    .map(|(k, v)| (k.to_string(), v.to_string()))
    .collect();
    if let Some(m) = SRC_MAP.captures(html) {
        for p in SRC_PAIR.captures_iter(&m[1]) {
            map.insert(p[1].to_string(), p[2].to_string());
        }
    }
    let wanted = BOLUM_ID.captures(page).map(|c| c[1].to_string());
    let call = DIZI_GETIR
        .captures_iter(html)
        .find(|c| wanted.as_deref().is_none_or(|w| w == &c[1]));
    let Some(c) = call else {
        return Vec::new();
    };
    let id = c[1].to_string();
    (1..=3)
        .map(|sira| {
            let file = map
                .get(&c[sira + 1])
                .cloned()
                .unwrap_or_else(|| "default".into());
            format!("{BASE}/video/data/{file}.php?id={id}&sira={sira}")
        })
        .collect()
}

/// JW Player `sources` listesi; Referer'sız açılmalı (Google 403 verir).
fn jw_sources(html: &str) -> Vec<StreamVariant> {
    JW_SOURCE
        .captures_iter(html)
        .filter(|c| c[1].starts_with("http"))
        .map(|c| {
            let label = c[2].trim().to_string();
            let is_hls = c[3].contains("mpegurl") || c[1].contains(".m3u8");
            StreamVariant {
                label: if label.is_empty() {
                    "BelgeselX".into()
                } else {
                    format!("BelgeselX · {label}")
                },
                quality: if label.is_empty() {
                    "MP4".into()
                } else {
                    label
                },
                is_hls,
                referer: String::new(),
                subtitles: Vec::new(),
                stream_url: c[1].to_string(),
            }
        })
        .collect()
}

async fn resolve_player(url: String, page: String) -> Vec<StreamVariant> {
    let Some(html) = net::get_html(&url, Some(&page)).await else {
        return Vec::new();
    };
    let direct = jw_sources(&html);
    if !direct.is_empty() {
        return direct;
    }
    let Some(src) = IFRAME.captures(&html).map(|c| c[1].to_string()) else {
        return Vec::new();
    };
    let src = net::absolute_url(&src, &url);
    net::resolve_embed(&src, &url)
        .await
        .map(|r| vec![variant_from(r, "Gömülü")])
        .unwrap_or_default()
}

#[async_trait::async_trait]
impl MediaProvider for BelgeselxProvider {
    fn id(&self) -> &'static str {
        "belgeselx"
    }
    fn name(&self) -> &'static str {
        NAME
    }
    fn priority(&self) -> u8 {
        3
    }
    fn supports_series(&self) -> bool {
        true
    }

    async fn search(&self, query: &str) -> Vec<MediaItem> {
        let slugs = sitemap_slugs().await;
        let tasks = rank_slugs(&slugs, query)
            .into_iter()
            .take(SEARCH_PAGES)
            .map(|slug| async move {
                let url = format!("{BASE}/belgeseldizi/{slug}");
                let html = net::get_html(&url, Some(BASE)).await?;
                let mut it = parse_details(&html, &url);
                it.episodes.clear();
                Some(it)
            });
        join_all(tasks).await.into_iter().flatten().collect()
    }

    async fn get_popular(&self) -> Vec<MediaItem> {
        let home = format!("{BASE}/");
        let trends = format!("{BASE}/haftanin-trendleri");
        let (home, trends) = tokio::join!(
            net::get_html(&home, None),
            net::get_html(&trends, Some(BASE))
        );
        merge_cards(
            [home, trends]
                .into_iter()
                .flatten()
                .map(|h| parse_popular(&h))
                .collect(),
        )
    }

    async fn get_details(&self, url: &str) -> Option<MediaItem> {
        let html = net::get_html(url, Some(BASE)).await?;
        Some(parse_details(&html, url))
    }

    async fn extract_stream(&self, url: &str) -> Option<StreamResult> {
        let mut page = url.to_string();
        let mut html = net::get_html(&page, Some(BASE)).await?;
        if !BOLUM_ID.is_match(&page) {
            // Dizi sayfası: ilk bölüme geç.
            let first_ep = parse_details(&html, url).episodes.into_iter().next()?;
            page = first_ep.url;
            html = net::get_html(&page, Some(url)).await?;
        }
        let tasks = player_urls(&html, &page)
            .into_iter()
            .map(|u| resolve_player(u, page.clone()));
        let mut variants: Vec<StreamVariant> =
            join_all(tasks).await.into_iter().flatten().collect();
        // Referer'sız MP4'ler önce: sonucun ana Referer'ı boş kalmalı, yoksa
        // ötekilerin Referer'ı bunlara da yazılır ve Google 403 verir.
        variants.sort_by_key(|v| !v.referer.is_empty());
        build_result(variants)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn turkish_title_case() {
        assert_eq!(title_case("TARİHE YAKINDAN BAKIŞ"), "Tarihe Yakından Bakış");
        assert_eq!(title_case("İSTANBUL &amp; IŞIK"), "İstanbul & Işık");
        assert_eq!(fold("Işık Çağı: Ötesi"), "isik cagi otesi");
    }

    #[test]
    fn sitemap_search() {
        let xml =
            "<url><loc>https://belgeselx.com/belgeseldizi/cosmos-bir-uzay-seruveni</loc></url>\
                   <url><loc>https://belgeselx.com/belgeseldizi/cosmos</loc></url>\
                   <url><loc>https://belgeselx.com/belgeseldizi/antik-uzaylilar</loc></url>\
                   <url><loc>https://belgeselx.com/konu/uzay</loc></url>";
        let slugs = parse_sitemap(xml);
        assert_eq!(slugs.len(), 3);
        assert_eq!(
            rank_slugs(&slugs, "Cosmos"),
            vec!["cosmos", "cosmos-bir-uzay-seruveni"]
        );
        assert_eq!(
            rank_slugs(&slugs, "uzay"),
            vec!["antik-uzaylilar", "cosmos-bir-uzay-seruveni"]
        );
        assert_eq!(
            rank_slugs(&slugs, "Antik Uzaylılar"),
            vec!["antik-uzaylilar"]
        );
        assert!(rank_slugs(&slugs, "  ").is_empty());
    }

    #[test]
    fn series_page() {
        let html = r#"<html><head><meta property="og:image" content="https://belgeselx.com/upload/a.jpg"></head><body>
            <h1 class="px-hero-title">ASTRO ARAŞTIRMALAR</h1>
            <a class="px-ep-card" href="https://belgeselx.com/belgesel/astro?bolum=2"><span class="px-ep-title">İkinci</span><span class="px-ep-s">S1 · B2</span></a>
            <a class="px-ep-card" href="https://belgeselx.com/belgesel/astro?bolum=1"><span class="px-ep-title">Birinci</span><span class="px-ep-s">S1 · B1</span></a>
            <a class="px-today-card" href="https://belgeselx.com/belgeseldizi/astro"><img src="https://belgeselx.com/upload/b.jpg" alt="ASTRO ARAŞTIRMALAR"></a>
            </body></html>"#;
        let it = parse_details(html, "https://belgeselx.com/belgeseldizi/astro");
        assert_eq!(it.title, "Astro Araştırmalar");
        assert_eq!(it.poster, "https://belgeselx.com/upload/a.jpg");
        assert_eq!(it.episodes.len(), 2);
        assert_eq!(it.episodes[0].title, "Birinci");
        assert_eq!(
            it.episodes[0].url,
            "https://belgeselx.com/belgesel/astro?bolum=1"
        );
        let cards = parse_popular(html);
        assert_eq!(cards.len(), 1);
        assert_eq!(cards[0].poster, "https://belgeselx.com/upload/b.jpg");
        let merged = merge_cards(vec![cards.clone(), cards]);
        assert_eq!(merged.len(), 1);
    }

    /// Canlı dizi sayfasının özet bölümü: meta kesik, paragraf tam.
    #[test]
    fn full_description_beats_truncated_meta() {
        let html = r#"<html><head><meta name="description" content="Efsanevi bilim insanı Carl Sagan&#039;ın unutulmaz eserinin modern bir uyarlaması, ünlü astrofizikç" /></head><body>
            <h1>COSMOS : BİR UZAY SERÜVENİ</h1>
            <div class="px-imdb-genres" id="js-imdb-genres" style="display:none; margin-bottom: 8px;"></div>
            <!-- Açıklama Kısmı -->
            <p style="margin-top: 15px; line-height: 1.7;">Efsanevi bilim insanı Carl Sagan'ın unutulmaz eserinin modern bir uyarlaması, ünlü astrofizikçi Neil deGrasse Tyson'ın sunumuyla
               ekranlara<br>geliyor. Türkçe dublaj &amp; 1080p.</p>
            </body></html>"#;
        let it = parse_details(
            html,
            "https://belgeselx.com/belgeseldizi/cosmos-bir-uzay-seruveni",
        );
        assert_eq!(
            it.description.as_deref(),
            Some("Efsanevi bilim insanı Carl Sagan'ın unutulmaz eserinin modern bir uyarlaması, ünlü astrofizikçi Neil deGrasse Tyson'ın sunumuyla ekranlara geliyor. Türkçe dublaj & 1080p.")
        );
        // Paragraf yoksa meta kalır.
        let only_meta = r#"<html><head><meta name="description" content="Kısa özet"></head><body><h1>X</h1></body></html>"#;
        assert_eq!(
            parse_details(only_meta, "https://belgeselx.com/belgeseldizi/x")
                .description
                .as_deref(),
            Some("Kısa özet")
        );
    }

    #[test]
    fn episode_players() {
        let html = r#"<script>var srcMap = { '0':'new5','5':'new4','4':'new3' };
            diziGetir('997','2','2','2','x');
            diziGetir('998','0','5','4','Samanyolu','1','Mart','1','1');</script>"#;
        let urls = player_urls(html, "https://belgeselx.com/belgesel/cosmos?bolum=998");
        assert_eq!(
            urls,
            vec![
                "https://belgeselx.com/video/data/new5.php?id=998&sira=1",
                "https://belgeselx.com/video/data/new4.php?id=998&sira=2",
                "https://belgeselx.com/video/data/new3.php?id=998&sira=3",
            ]
        );
        let jw = r#"sources: [  {file:"https://belgeselx.com/video/belgeselx3.php?cid=pw/AB", label: "1080p", type: "video/mp4",}  ,
            {file:"https://belgeselx.com/video/belgeselx2.php?cid=pw/AB", label: "720p", type: "video/mp4",} ]"#;
        let v = jw_sources(jw);
        assert_eq!(v.len(), 2);
        assert_eq!(v[0].label, "BelgeselX · 1080p");
        assert!(!v[0].is_hls);
        assert!(v[0].referer.is_empty());
    }

    #[tokio::test]
    #[ignore = "canlı site"]
    async fn live_cosmos() {
        let started = std::time::Instant::now();
        let popular = BelgeselxProvider.get_popular().await;
        println!("popüler: {} ({:?})", popular.len(), started.elapsed());
        assert!(popular.len() >= 25, "popüler az: {}", popular.len());
        assert!(popular.iter().all(|i| i.poster.starts_with("https://")));
        let found = BelgeselxProvider.search("cosmos").await;
        assert!(!found.is_empty());
        let detail = BelgeselxProvider
            .get_details("https://belgeselx.com/belgeseldizi/cosmos-bir-uzay-seruveni")
            .await
            .expect("detay yok");
        let summary = detail.description.unwrap_or_default();
        println!(
            "bölüm: {}, özet: {} harf",
            detail.episodes.len(),
            summary.chars().count()
        );
        assert!(detail.episodes.len() >= 13);
        assert!(summary.chars().count() > 300);
        let res = BelgeselxProvider
            .extract_stream("https://belgeselx.com/belgesel/cosmos-bir-uzay-seruveni?bolum=998")
            .await
            .expect("akış yok");
        println!("{:#?}", res.sources);
    }
}
